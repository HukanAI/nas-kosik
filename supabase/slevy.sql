-- Hlídač slev: databáze pro Supabase.
-- Vlož celé do SQL Editoru a spusť. Skript lze spustit opakovaně, data zůstanou.
--
-- Každý telefon má vlastní náhodný klíč, který si vytvoří sám, a pod ním vlastní
-- seznam. Telefony o sobě nevědí. Tabulky nejsou zvenku přístupné, aplikace volá
-- jen funkce níže. Společné jsou pouze výsledky hledání z Kupi.cz.

create table if not exists public.slevy_devices (
  id         uuid primary key default gen_random_uuid(),
  key_hash   text not null unique,              -- klíč samotný se neukládá
  push       jsonb,                             -- adresa pro upozornění
  hidden     text[] not null default '{}',      -- obchody, které telefon nechce vidět
  searches   int not null default 0,
  search_day date not null default current_date,
  last_seen  timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.slevy_results (
  query      text primary key,
  offers     jsonb not null default '[]',
  checked_at timestamptz,                       -- poslední úspěšné hledání
  tried_at   timestamptz not null default now(),
  error      text
);

create table if not exists public.slevy_watches (
  id         uuid primary key,
  device_id  uuid not null references public.slevy_devices(id) on delete cascade,
  term       text not null check (char_length(term) between 2 and 60),
  exclude    text not null default '' check (char_length(exclude) <= 200),
  loose      boolean not null default false,    -- true = i podobné zboží
  known      jsonb,                             -- {číslo akce: kdy ji telefon poprvé dostal}; null = ještě nehledáno
  created_at timestamptz not null default now()
);
create index if not exists slevy_watches_device_idx on public.slevy_watches (device_id, created_at);

create table if not exists public.slevy_config (
  id          boolean primary key default true check (id),
  cron_secret text not null default md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text),
  url         text,
  vapid       jsonb
);
insert into public.slevy_config default values on conflict do nothing;

alter table public.slevy_devices enable row level security;
alter table public.slevy_results enable row level security;
alter table public.slevy_watches enable row level security;
alter table public.slevy_config  enable row level security;
revoke all on public.slevy_devices, public.slevy_results, public.slevy_watches, public.slevy_config
  from public, anon, authenticated;

-- ---------- pomocné funkce ----------

create or replace function public.slevy_today()
returns date language sql stable set search_path = '' as $$
  select (now() at time zone 'Europe/Prague')::date
$$;

-- "Máslo 1,5%" -> "maslo 1 5"
create or replace function public.slevy_norm(p text)
returns text language sql immutable set search_path = '' as $$
  select trim(regexp_replace(translate(lower(coalesce(p, '')),
    'áäčďéěëíľĺňóôöřŕšťúůüýž', 'aacdeeeillnooorrstuuuyz'), '[^a-z0-9]+', ' ', 'g'))
$$;

-- Slova se smějí lišit jen poslední samohláskou nebo jedním písmenem navíc: rohlík najde rohlíky,
-- okurka okurky, ale máslo nenajde máslový. Slova do 3 písmen musí sedět přesně (jar není jarní).
create or replace function public.slevy_has_word(p_text text, p_word text)
returns boolean language sql immutable set search_path = '' as $$
  select case when char_length(p_word) <= 3
    then position(' ' || p_word || ' ' in ' ' || p_text || ' ') > 0
    else (' ' || p_text || ' ') ~ (' ' || regexp_replace(p_word, '[aeiouy]$', '') || '[a-z0-9]? ') end
$$;

create or replace function public.slevy_query(p_term text)
returns text language sql immutable set search_path = '' as $$
  select lower(trim(regexp_replace(coalesce(p_term, ''), '\s+', ' ', 'g')))
$$;

-- Platné akce pro dané zboží; "exact" říká, že název odpovídá hledanému.
create or replace function public.slevy_offers(p_term text, p_exclude text, p_hidden text[])
returns table (id text, offer jsonb, exact boolean)
language sql stable security definer set search_path = '' as $$
  select o->>'id', o,
    not exists (
      select 1 from unnest(string_to_array(public.slevy_norm(p_term), ' ')) w
      where w <> '' and not public.slevy_has_word(t.text, w))
  from public.slevy_results r
  cross join lateral jsonb_array_elements(r.offers) o
  cross join lateral (select public.slevy_norm((o->>'name') || ' ' || coalesce(o->>'note', '')) as text) t
  where r.query = public.slevy_query(p_term)
    and coalesce((o->>'to')::date, 'infinity'::date) >= public.slevy_today()
    and not (o->>'shop' = any(p_hidden))
    and not exists (
      select 1 from unnest(string_to_array(public.slevy_norm(p_exclude), ' ')) w
      where w <> '' and public.slevy_has_word(t.text, w))
$$;

create or replace function public.slevy_device(p_key text)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v_id uuid;
begin
  select id into v_id from public.slevy_devices
  where key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex');
  if v_id is null then raise exception 'bad_key'; end if;
  return v_id;
end $$;

-- Zapíše akce, které telefon ještě nezná. První nález se za novinku nepovažuje.
create or replace function public.slevy_learn(p_watch uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare w record;
begin
  select x.*, d.hidden into w from public.slevy_watches x
  join public.slevy_devices d on d.id = x.device_id where x.id = p_watch;
  if not exists (select 1 from public.slevy_results
                 where query = public.slevy_query(w.term) and checked_at is not null) then
    return;
  end if;
  update public.slevy_watches set known = coalesce((
      select jsonb_object_agg(k.key, k.value) from jsonb_each(coalesce(w.known, '{}')) k
      where (k.value #>> '{}')::timestamptz > now() - interval '90 days'
         or exists (select 1 from public.slevy_offers(w.term, '', '{}') o where o.id = k.key)
    ), '{}') || coalesce((
      select jsonb_object_agg(o.id, case when w.known is null then '2000-01-01T00:00:00Z'::timestamptz else now() end)
      from public.slevy_offers(w.term, w.exclude, w.hidden) o
      where (o.exact or w.loose) and not coalesce(w.known, '{}') ? o.id
    ), '{}')
  where id = p_watch;
end $$;

-- ---------- funkce pro aplikaci ----------

create or replace function public.slevy_get(p_key text)
returns json language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_watch uuid;
begin
  if coalesce(p_key, '') !~ '^[0-9a-f]{64}$' then raise exception 'bad_key'; end if;
  begin
    v_id := public.slevy_device(p_key);
    update public.slevy_devices set last_seen = now() where id = v_id;
  exception when raise_exception then
    -- Nový telefon se zapíše sám. Strop chrání databázi, protože adresa aplikace je veřejná.
    delete from public.slevy_devices d where d.last_seen < now() - interval '1 day'
      and not exists (select 1 from public.slevy_watches w where w.device_id = d.id);
    if (select count(*) from public.slevy_devices) >= 100 then raise exception 'full'; end if;
    insert into public.slevy_devices (key_hash)
    values (encode(sha256(convert_to(p_key, 'UTF8')), 'hex'))
    on conflict (key_hash) do update set last_seen = now() returning id into v_id;
  end;
  for v_watch in select id from public.slevy_watches where device_id = v_id loop
    perform public.slevy_learn(v_watch);
  end loop;
  return (select json_build_object(
    'push', d.push is not null,
    'hidden', d.hidden,
    'shops', coalesce((select json_agg(s order by s) from (
      select distinct o->>'shop' as s from public.slevy_results r, jsonb_array_elements(r.offers) o
      where r.query in (select public.slevy_query(w.term) from public.slevy_watches w where w.device_id = v_id)
      union select unnest(d.hidden)) x), '[]'),
    'watches', coalesce((select json_agg(json_build_object(
        'id', w.id, 'term', w.term, 'exclude', w.exclude, 'loose', w.loose,
        'checked_at', r.checked_at, 'failed', r.error is not null,
        'offers', coalesce((
          select json_agg(o.offer || jsonb_build_object('exact', o.exact,
            'new', coalesce((w.known->>o.id)::timestamptz > now() - interval '24 hours', false)))
          from public.slevy_offers(w.term, w.exclude, d.hidden) o where o.exact or w.loose), '[]')
      ) order by w.created_at, w.id)
      from public.slevy_watches w
      left join public.slevy_results r on r.query = public.slevy_query(w.term)
      where w.device_id = v_id), '[]'))
    from public.slevy_devices d where d.id = v_id);
end $$;

create or replace function public.slevy_save_watch(p_key text, p_id uuid, p_term text, p_exclude text, p_loose boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_id uuid := public.slevy_device(p_key);
begin
  if char_length(public.slevy_norm(p_term)) < 2 then raise exception 'bad_query'; end if;
  if (select count(*) from public.slevy_watches where device_id = v_id and id <> p_id) >= 40 then
    raise exception 'full';
  end if;
  insert into public.slevy_watches as w (id, device_id, term, exclude, loose)
  values (p_id, v_id, trim(p_term), trim(coalesce(p_exclude, '')), coalesce(p_loose, false))
  on conflict (id) do update set
    term = excluded.term, exclude = excluded.exclude, loose = excluded.loose,
    known = null -- po úpravě se současné akce neberou jako novinky
  where w.device_id = v_id;
  if found then perform public.slevy_learn(p_id); end if;
end $$;

create or replace function public.slevy_delete_watch(p_key text, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_id uuid := public.slevy_device(p_key);
begin
  delete from public.slevy_watches where id = p_id and device_id = v_id;
end $$;

create or replace function public.slevy_set_hidden(p_key text, p_shops text[])
returns void language plpgsql security definer set search_path = '' as $$
declare v_id uuid := public.slevy_device(p_key);
begin
  if cardinality(p_shops) > 100 or char_length(array_to_string(p_shops, '')) > 5000 then
    raise exception 'bad_shop';
  end if;
  update public.slevy_devices set hidden = coalesce(p_shops, '{}') where id = v_id;
  -- Akce ze znovu zapnutého obchodu nejsou novinky.
  update public.slevy_watches set known = null where device_id = v_id;
  perform public.slevy_learn(w.id) from public.slevy_watches w where w.device_id = v_id;
end $$;

create or replace function public.slevy_set_push(p_key text, p_push jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_id uuid := public.slevy_device(p_key);
begin
  if p_push is not null and (char_length(p_push::text) > 2000 or p_push->>'endpoint' is null
    or p_push #>> '{keys,p256dh}' is null or p_push #>> '{keys,auth}' is null) then
    raise exception 'bad_push';
  end if;
  update public.slevy_devices set push = p_push where id = v_id;
end $$;

-- Smaže tento telefon i s jeho seznamem.
create or replace function public.slevy_forget(p_key text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.slevy_devices where id = public.slevy_device(p_key);
end $$;

-- ---------- funkce jen pro server ----------

create or replace function public.slevy_check(p_key text)
returns void language plpgsql security definer set search_path = '' as $$
begin perform public.slevy_device(p_key); end $$;

create or replace function public.slevy_test_push(p_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  select push into v from public.slevy_devices where id = public.slevy_device(p_key);
  if v is null then raise exception 'no_push'; end if;
  return v;
end $$;

-- Řekne, jestli stačí nedávný výsledek, nebo se má hledat na Kupi.cz.
create or replace function public.slevy_search_begin(p_key text, p_query text, p_url text)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := public.slevy_device(p_key);
  v_query text := public.slevy_query(p_query);
begin
  if char_length(public.slevy_norm(v_query)) < 2 or char_length(v_query) > 60 then raise exception 'bad_query'; end if;
  update public.slevy_config set url = p_url where url is distinct from p_url;
  if exists (select 1 from public.slevy_results where query = v_query and error is null
             and checked_at > now() - interval '3 hours') then
    return json_build_object('fetch', false, 'query', v_query);
  end if;
  update public.slevy_devices set
    searches = case when search_day = current_date then searches else 0 end + 1, search_day = current_date
  where id = v_id;
  if (select searches from public.slevy_devices where id = v_id) > 60
    or (select sum(searches) from public.slevy_devices where search_day = current_date) > 500 then
    raise exception 'limit';
  end if;
  return json_build_object('fetch', true, 'query', v_query);
end $$;

create or replace function public.slevy_search_result(p_key text, p_query text)
returns json language plpgsql security definer set search_path = '' as $$
declare v_id uuid := public.slevy_device(p_key);
begin
  return json_build_object(
    'checked_at', (select checked_at from public.slevy_results where query = public.slevy_query(p_query)),
    'offers', coalesce((select json_agg(o.offer || jsonb_build_object('exact', o.exact))
      from public.slevy_devices d, public.slevy_offers(p_query, '', d.hidden) o where d.id = v_id), '[]'));
end $$;

create or replace function public.slevy_store(p_query text, p_offers jsonb, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.slevy_results as r (query, offers, checked_at, error)
  values (p_query, coalesce(p_offers, '[]'), case when p_error is null then now() end, p_error)
  on conflict (query) do update set
    offers = case when p_error is null then excluded.offers else r.offers end,
    checked_at = coalesce(excluded.checked_at, r.checked_at),
    tried_at = now(), error = p_error;
end $$;

-- Hlídané zboží, které dnes ještě nikdo neprověřil.
create or replace function public.slevy_stale(p_limit int)
returns json language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(q), '[]') from (
    select distinct public.slevy_query(w.term) as q
    from public.slevy_watches w
    join public.slevy_devices d on d.id = w.device_id
    left join public.slevy_results r on r.query = public.slevy_query(w.term)
    where (d.push is not null or d.last_seen > now() - interval '30 days')
      and (r.query is null or r.checked_at is null
           or r.checked_at < (public.slevy_today() + time '04:00') at time zone 'Europe/Prague')
      and (r.query is null or r.error is null or r.tried_at < now() - interval '25 minutes')
    order by q limit p_limit) x
$$;

-- Telefony s novými akcemi, které jim ještě nikdo neoznámil.
create or replace function public.slevy_fresh()
returns json language plpgsql security definer set search_path = '' as $$
begin
  perform public.slevy_learn(id) from public.slevy_watches where known is null;
  return (
    with found as (
      select d.id, d.push, w.id as watch, w.term, o.id as offer_id, o.offer
      from public.slevy_devices d
      join public.slevy_watches w on w.device_id = d.id
      cross join lateral public.slevy_offers(w.term, w.exclude, d.hidden) o
      where d.push is not null and w.known is not null and (o.exact or w.loose) and not w.known ? o.id
    ), once as ( -- stejná akce může patřit ke dvěma hlídaným položkám
      select distinct on (id, offer_id) * from found order by id, offer_id
    )
    select coalesce(json_agg(json_build_object('id', x.id, 'sub', x.push,
      'fresh', (select json_agg(json_build_object('term', f.term, 'name', f.offer->'name',
                  'shop', f.offer->'shop', 'price', f.offer->'price')
                  order by (f.offer->>'percent')::numeric desc nulls last, f.offer_id) from once f where f.id = x.id),
      'seen', (select json_agg(json_build_object('watch', f.watch, 'offer', f.offer_id)) from found f where f.id = x.id)
    )), '[]') from (select distinct id, push from found) x);
end $$;

create or replace function public.slevy_pushed(p_device uuid, p_status int, p_seen jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_status in (404, 410) then -- telefon upozornění zrušil nebo aplikaci smazal
    update public.slevy_devices set push = null where id = p_device;
  elsif p_status between 200 and 299 then
    update public.slevy_watches w set known = w.known || s.add
    from (select (x->>'watch')::uuid as watch, jsonb_object_agg(x->>'offer', now()) as add
          from jsonb_array_elements(p_seen) x group by 1) s
    where w.id = s.watch and w.device_id = p_device and w.known is not null;
  end if;
end $$;

-- Klíče pro upozornění: platí první uložené.
create or replace function public.slevy_vapid(p_new jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  update public.slevy_config set vapid = p_new where vapid is null;
  return (select vapid from public.slevy_config);
end $$;

create or replace function public.slevy_check_cron(p_secret text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.slevy_config where cron_secret = p_secret) then raise exception 'bad_secret'; end if;
end $$;

-- ---------- oprávnění ----------

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname as name from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname like 'slevy\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
    if f.name in ('slevy_get', 'slevy_save_watch', 'slevy_delete_watch', 'slevy_set_hidden', 'slevy_set_push', 'slevy_forget') then
      execute format('grant execute on function %s to anon, authenticated', f.sig);
    end if;
  end loop;
end $$;

-- ---------- denní kontrola ----------
-- Od 5:00 do 7:50 světového času každých 10 minut (u nás v zimě 6:00 až 8:50, v létě o hodinu
-- později). Každé spuštění prověří několik položek; když je hotovo, další už nic nedělají.

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.slevy_tick()
returns void language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  select * into c from public.slevy_config;
  delete from public.slevy_results r where r.tried_at < now() - interval '14 days'
    and not exists (select 1 from public.slevy_watches w where public.slevy_query(w.term) = r.query);
  if c.url is null then return; end if; -- adresu doplní první hledání v aplikaci
  perform net.http_post(url := c.url, timeout_milliseconds := 140000,
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := jsonb_build_object('action', 'daily', 'secret', c.cron_secret));
end $$;
revoke all on function public.slevy_tick() from public, anon, authenticated;

select cron.schedule('slevy-denne', '*/10 5-7 * * *', 'select public.slevy_tick()');

notify pgrst, 'reload schema';
select 'Databáze je připravená.' as vysledek;
