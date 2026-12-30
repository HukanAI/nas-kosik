-- Náš košík: databáze pro Supabase.
-- Vlož celé do SQL Editoru a spusť. Výsledkem je tajný kód do aplikace.
-- Skript lze spustit opakovaně: data ani kód se nezmění a kód se znovu zobrazí.
--
-- Tabulky nejsou zvenku přístupné. Aplikace volá jen funkce níže
-- a každá z nich nejdřív ověří tajný kód.

create table if not exists public.lists (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique,
  stores     text[] not null default '{}',
  created_at timestamptz not null default now()
);

create table if not exists public.items (
  id         uuid primary key,
  list_id    uuid not null references public.lists(id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 120),
  qty        numeric(10,3) not null check (qty > 0),
  unit       text not null check (unit in ('ks','kg','g','l','bal')),
  price      numeric(10,2) check (price >= 0),   -- za 1 ks / balení / kg / l, u "g" za 1 kg
  store      text not null default '' check (char_length(store) <= 40),
  note       text not null default '' check (char_length(note) <= 300),
  done       boolean not null default false,
  done_at    timestamptz,
  created_at timestamptz not null default now()
);

-- Ručně opravené skupiny zboží: název bez diakritiky -> skupina.
alter table public.lists add column if not exists categories jsonb not null default '{}'::jsonb;

create index if not exists items_list_idx on public.items (list_id, created_at);

alter table public.lists enable row level security;
alter table public.items enable row level security;
revoke all on public.lists, public.items from public, anon, authenticated;

-- Vnitřní funkce: kód -> id seznamu. Zvenku ji volat nejde.
create or replace function public.kosik_list_id(p_code text)
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v_id uuid;
begin
  select id into v_id from public.lists
  where code = regexp_replace(lower(coalesce(p_code, '')), '[^a-z0-9]', '', 'g');
  if v_id is null then
    raise exception 'bad_code';
  end if;
  return v_id;
end $$;

create or replace function public.kosik_get(p_code text)
returns json language plpgsql stable security definer set search_path = '' as $$
declare v_list uuid := public.kosik_list_id(p_code);
begin
  return json_build_object(
    'stores', (select stores from public.lists where id = v_list),
    'categories', (select categories from public.lists where id = v_list),
    'items', coalesce((
      select json_agg(json_build_object(
        'id', i.id, 'name', i.name, 'qty', i.qty, 'unit', i.unit, 'price', i.price,
        'store', i.store, 'note', i.note, 'done', i.done, 'done_at', i.done_at
      ) order by i.created_at, i.id)
      from public.items i where i.list_id = v_list), '[]'::json)
  );
end $$;

create or replace function public.kosik_save_item(
  p_code text, p_id uuid, p_name text, p_qty numeric, p_unit text,
  p_price numeric, p_store text, p_note text
) returns void language plpgsql security definer set search_path = '' as $$
declare v_list uuid := public.kosik_list_id(p_code);
begin
  insert into public.items as i (id, list_id, name, qty, unit, price, store, note)
  values (p_id, v_list, trim(p_name), p_qty, p_unit, p_price, trim(p_store), trim(p_note))
  on conflict (id) do update set
    name = excluded.name, qty = excluded.qty, unit = excluded.unit,
    price = excluded.price, store = excluded.store, note = excluded.note
  where i.list_id = v_list;
end $$;

create or replace function public.kosik_set_done(p_code text, p_id uuid, p_done boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_list uuid := public.kosik_list_id(p_code);
begin
  update public.items
  set done = p_done, done_at = case when p_done then now() end
  where id = p_id and list_id = v_list;
end $$;

create or replace function public.kosik_delete_item(p_code text, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_list uuid := public.kosik_list_id(p_code);
begin
  delete from public.items where id = p_id and list_id = v_list;
end $$;

-- Smaže jen koupené položky, které uživatel opravdu viděl na obrazovce.
create or replace function public.kosik_clear_done(p_code text, p_ids uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare v_list uuid := public.kosik_list_id(p_code);
begin
  delete from public.items where list_id = v_list and done and id = any(p_ids);
end $$;

create or replace function public.kosik_add_store(p_code text, p_store text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_list uuid := public.kosik_list_id(p_code);
  v_store text := trim(p_store);
begin
  if char_length(v_store) not between 1 and 40 then
    raise exception 'bad_store';
  end if;
  update public.lists set stores = array_append(stores, v_store)
  where id = v_list
    and cardinality(stores) < 50
    and not exists (select 1 from unnest(stores) s where lower(s) = lower(v_store));
end $$;

create or replace function public.kosik_remove_store(p_code text, p_store text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_list uuid := public.kosik_list_id(p_code);
begin
  update public.lists set stores = array_remove(stores, p_store) where id = v_list;
end $$;

-- Zapamatuje skupinu pro zboží daného názvu; prázdná skupina vrátí automatiku.
create or replace function public.kosik_set_category(p_code text, p_name text, p_category text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_list uuid := public.kosik_list_id(p_code);
begin
  if coalesce(p_name, '') = '' or char_length(p_name) > 240 or char_length(p_category) > 20 then
    raise exception 'bad_category';
  end if;
  update public.lists set categories = case
    when coalesce(p_category, '') = '' then categories - p_name
    else categories || jsonb_build_object(p_name, p_category)
  end
  where id = v_list;
end $$;

revoke all on function public.kosik_list_id(text) from public, anon, authenticated;

revoke all on function
  public.kosik_get(text),
  public.kosik_save_item(text, uuid, text, numeric, text, numeric, text, text),
  public.kosik_set_done(text, uuid, boolean),
  public.kosik_delete_item(text, uuid),
  public.kosik_clear_done(text, uuid[]),
  public.kosik_add_store(text, text),
  public.kosik_remove_store(text, text),
  public.kosik_set_category(text, text, text)
from public;

grant execute on function
  public.kosik_get(text),
  public.kosik_save_item(text, uuid, text, numeric, text, numeric, text, text),
  public.kosik_set_done(text, uuid, boolean),
  public.kosik_delete_item(text, uuid),
  public.kosik_clear_done(text, uuid[]),
  public.kosik_add_store(text, text),
  public.kosik_remove_store(text, text),
  public.kosik_set_category(text, text, text)
to anon, authenticated;

-- Při prvním spuštění založí seznam s náhodným kódem.
insert into public.lists (code, stores)
select substr(md5(gen_random_uuid()::text), 1, 16),
       array['Lidl','Penny','Kaufland','Albert','Tesco']
where not exists (select 1 from public.lists);

notify pgrst, 'reload schema';

-- Tajný kód do aplikace:
select regexp_replace(code, '(.{4})(?=.)', '\1-', 'g') as tajny_kod from public.lists;
