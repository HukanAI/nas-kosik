// Hlídač slev: serverová funkce pro Supabase Edge Functions (název "slevy").
// Hledá akce na Kupi.cz, jednou denně prověří hlídané zboží a posílá upozornění.
// Nemá žádné ruční nastavení: klíče k upozorněním si vytvoří sama a uloží do databáze.

const env = (name: string) => Deno.env.get(name) || '';
const DB_URL = env('SUPABASE_URL');

// Karviná. Čísla jsou z cookies webu Kupi.cz po výběru města.
const LOCALITY = 'user_locality=9413381; user_slocality=9270869';
const SITE = 'https://www.kupi.cz';
const MAX_PAGES = 3;
const PAUSE_MS = 1000; // šetrnost ke Kupi.cz
const BATCH = 8; // kolik zboží prověří jedno spuštění denní kontroly

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// ---------- databáze ----------

function serviceKey() {
  try {
    const keys = JSON.parse(env('SUPABASE_SECRET_KEYS'));
    const key = keys.default || Object.values(keys)[0];
    if (key) return key as string;
  } catch { /* starší projekty mají jen service_role */ }
  return env('SUPABASE_SERVICE_ROLE_KEY');
}

async function rpc(name: string, args: Record<string, unknown> = {}) {
  const key = serviceKey();
  const headers: Record<string, string> = { 'Content-Type': 'application/json', apikey: key };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  const res = await fetch(`${DB_URL}/rest/v1/rpc/slevy_${name}`, { method: 'POST', headers, body: JSON.stringify(args) });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(body?.message || `databáze ${res.status}`);
  return body;
}

// ---------- čtení Kupi.cz ----------

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–' };
function clean(html = '') {
  return html.replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, e) => {
      if (e[0] !== '#') return ENTITIES[e] ?? all;
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/\s+/g, ' ').trim();
}
const pick = (html: string, re: RegExp) => clean(html.match(re)?.[1]);
const number = (text: string) => {
  const n = parseFloat(text.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

export function pragueToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(now); // RRRR-MM-DD
}
function addDays(day: string, n: number) {
  return new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
}

// "do neděle 3. 1.", "so 2. 1. – út 5. 1.", "zítra končí" -> datum od a do
export function parseValidity(text: string, today: string) {
  if (/dnes/i.test(text)) return { from: null, to: today };
  if (/zítra kon/i.test(text)) return { from: null, to: addDays(today, 1) };
  const year = Number(today.slice(0, 4));
  const days = [...text.matchAll(/(\d{1,2})\.\s*(\d{1,2})\./g)].map(([, d, m]) => {
    // Rok na webu chybí, takže se bere ten, který je dnešku nejblíž.
    const options = [year - 1, year, year + 1].map((y) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`);
    const away = (day: string) => Math.abs(Date.parse(day) - Date.parse(today));
    return options.filter((day) => away(day) >= 0).sort((a, b) => away(a) - away(b))[0] ?? null;
  });
  if (days.length > 1) return { from: days[0], to: days[1] };
  if (days.length && /^\s*od\b/i.test(text)) return { from: days[0], to: null };
  return { from: null, to: days[0] ?? null };
}

// "9,16 Kč / 100 g" -> 91.6 Kč za kg, aby šly porovnat různě velká balení
export function parseUnitPrice(text: string) {
  const m = text.match(/([\d\s]+(?:,\d+)?)\s*Kč\s*\/\s*([\d.,]+)?\s*(\S+)/);
  if (!m) return null;
  const price = number(m[1]);
  const amount = m[2] ? number(m[2]) : 1;
  if (price === null || !amount) return null;
  const [unit, factor] = ({ g: ['kg', 1000], ml: ['l', 1000] } as Record<string, [string, number]>)[m[3]] || [m[3], 1];
  return { value: Math.round((price / amount) * factor * 100) / 100, unit };
}

export function parseOffers(html: string, today: string) {
  const offers = new Map<string, Record<string, unknown>>();
  let broken = 0;
  for (const block of html.split(/<div class="group_discounts\b/).slice(1)) {
    const heading = block.match(/<h2>([\s\S]*?)<\/h2>/)?.[1] || '';
    const name = pick(heading, /<strong>([\s\S]*?)<\/strong>/);
    const usual = number(pick(block, /class="avg_price">[\s\S]*?<span>([\s\S]*?)<\/span>/));
    for (const row of block.split(/<div class="discount_row\b/).slice(1)) {
      const id = row.match(/data-discount="(\d+)"/)?.[1];
      const price = number(pick(row, /discount_price_value">([\s\S]*?)<\/strong>/));
      const shop = pick(row, /discounts_shop_name">\s*<a[^>]*>([\s\S]*?)<\/a>/);
      if (!id || !name || !shop || !price) { broken += 1; continue; }
      // Bez poboček v okolí jde o e-shop (Košík.cz je uvádí také). Doporučené akce jsou v seznamu dvakrát.
      if (offers.has(id) || !/class="discounts_markets"/.test(row) || /\.cz$/i.test(shop)) continue;
      const valid = pick(row, /class="discounts_validity[^"]*">([\s\S]*?)<\/div>/);
      const unit = parseUnitPrice(pick(row, /class="price_per_unit">([\s\S]*?)<\/span>/));
      const link = row.match(/href="(\/letak\/[^"]+)"/)?.[1] || block.match(/href="(\/sleva\/[^"]+)"/)?.[1] || '';
      offers.set(id, {
        id, name, shop, price,
        amount: pick(row, /class="discount_amount">([\s\S]*?)<\/div>/).replace(/^\/\s*/, ''),
        unit_price: unit?.value ?? null,
        unit: unit?.unit ?? null,
        usual: usual || null,
        percent: number(pick(row, /class="discount_percentage">([\s\S]*?)<\/div>/).replace(/[^\d]/g, '')),
        club: pick(row, /class="discounts_club[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span)>/),
        note: pick(row, /class="discount_note">([\s\S]*?)<\/div>/),
        valid, ...parseValidity(valid, today),
        link: link && SITE + clean(link),
      });
    }
  }
  return { offers: [...offers.values()], broken };
}

export async function searchKupi(query: string) {
  const all = new Map<unknown, Record<string, unknown>>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    if (page > 1) await sleep(PAUSE_MS);
    const params = new URLSearchParams({ f: query, vse: '0' });
    if (page > 1) params.set('page', String(page));
    const res = await fetch(`${SITE}/hledej?${params}`, {
      headers: { Cookie: LOCALITY, 'User-Agent': 'Mozilla/5.0 (compatible; HlidacSlev/1.0)', 'Accept-Language': 'cs' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`Kupi.cz ${res.status}`);
    const html = await res.text();
    // Kdyby web změnil podobu nebo zapomněl město, je lepší chyba než tiché "nic není ve slevě".
    if (!/v lokalitě(?:&nbsp;|\s)*<a[^>]*>\s*Karviná/.test(html)) throw new Error('Kupi.cz: jiná stránka nebo jiné město');
    const { offers, broken } = parseOffers(html, pragueToday());
    const rows = html.split('class="discount_row').length - 1;
    if (rows && broken === rows) throw new Error('Kupi.cz: změnila se podoba stránky');
    offers.forEach((o) => all.set(o.id, o));
    if (!new RegExp(`[?&]page=${page + 1}\\b`).test(html)) break;
  }
  return [...all.values()];
}

// ---------- upozornění (Web Push, RFC 8291 a 8292) ----------

const utf8 = new TextEncoder();
const b64 = (data: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(data)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
function join(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
async function hkdf(salt: Uint8Array, secret: Uint8Array, info: Uint8Array, length: number) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}
const EC = { name: 'ECDH', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', namedCurve: 'P-256' };

type Vapid = { public: string; private: JsonWebKey };
type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };

async function vapidKeys(): Promise<Vapid> {
  const pair = await crypto.subtle.generateKey(SIGN, true, ['sign', 'verify']) as CryptoKeyPair;
  // Databáze si nechá první uložené klíče a vždy vrátí ty platné.
  return await rpc('vapid', {
    p_new: {
      public: b64(await crypto.subtle.exportKey('raw', pair.publicKey)),
      private: await crypto.subtle.exportKey('jwk', pair.privateKey),
    },
  });
}

export async function encryptPush(sub: Subscription, message: string) {
  const theirs = unb64(sub.keys.p256dh);
  const pair = await crypto.subtle.generateKey(EC, true, ['deriveBits']) as CryptoKeyPair;
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const theirKey = await crypto.subtle.importKey('raw', theirs, EC, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirKey }, pair.privateKey, 256));
  const ikm = await hkdf(unb64(sub.keys.auth), shared, join(utf8.encode('WebPush: info\0'), theirs, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, utf8.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, utf8.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, join(utf8.encode(message), new Uint8Array([2])));
  return join(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, new Uint8Array(body));
}

export async function vapidHeader(endpoint: string, vapid: Vapid) {
  const part = (value: unknown) => b64(utf8.encode(JSON.stringify(value)));
  const data = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
    aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: DB_URL,
  })}`;
  const key = await crypto.subtle.importKey('jwk', vapid.private, SIGN, false, ['sign']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8.encode(data));
  return `vapid t=${data}.${b64(signature)}, k=${vapid.public}`;
}

// Funkce posílá zprávy jen známým službám, ne na libovolnou adresu.
export function pushHostAllowed(endpoint: string) {
  try {
    const { protocol, hostname } = new URL(endpoint);
    return protocol === 'https:'
      && /^(fcm\.googleapis\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*notify\.windows\.com)$/.test(hostname);
  } catch { return false; }
}

async function sendPush(sub: Subscription, vapid: Vapid, message: unknown) {
  if (!pushHostAllowed(sub.endpoint)) return 410;
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidHeader(sub.endpoint, vapid),
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '43200',
    },
    body: await encryptPush(sub, JSON.stringify(message)),
    signal: AbortSignal.timeout(10000),
  });
  await res.body?.cancel();
  return res.status;
}

type Fresh = { term: string; name: string; shop: string; price: number };
export function pushMessage(fresh: Fresh[]) {
  const n = fresh.length;
  const kc = (price: number) => `${price.toLocaleString('cs-CZ', { minimumFractionDigits: price % 1 ? 2 : 0, maximumFractionDigits: 2 })} Kč`;
  const lines = fresh.slice(0, 4).map((o) => `${o.name}: ${kc(o.price)}, ${o.shop}`);
  if (n > 4) lines.push(`a další (${n - 4})`);
  return { title: n === 1 ? 'Nová sleva' : n < 5 ? `${n} nové slevy` : `${n} nových slev`, body: lines.join('\n').slice(0, 900) };
}

// ---------- denní kontrola ----------

async function refresh(query: string) {
  try {
    const offers = await searchKupi(query);
    await rpc('store', { p_query: query, p_offers: offers, p_error: null });
    return true;
  } catch (e) {
    console.error('hledání selhalo', (e as Error).message);
    await rpc('store', { p_query: query, p_offers: null, p_error: (e as Error).message.slice(0, 200) });
    return false;
  }
}

async function daily() {
  const queries: string[] = await rpc('stale', { p_limit: BATCH });
  let failed = 0;
  for (const query of queries) {
    if (!await refresh(query)) failed += 1;
    await sleep(PAUSE_MS);
  }
  // Upozornění až po prověření všeho, aby na telefon přišla jedna zpráva a ne několik.
  if ((await rpc('stale', { p_limit: 1 })).length) return { checked: queries.length, failed, sent: 0 };
  const devices: { id: string; sub: Subscription; fresh: Fresh[]; seen: unknown }[] = await rpc('fresh');
  let sent = 0;
  if (devices.length) {
    const vapid = await vapidKeys();
    for (const device of devices) {
      let status = 0;
      try { status = await sendPush(device.sub, vapid, pushMessage(device.fresh)); } catch (e) { console.error('upozornění', (e as Error).message); }
      if (status >= 200 && status < 300) sent += 1;
      else console.error('upozornění neodešlo, stav', status);
      // Při dočasné chybě zůstane sleva neoznámená a zkusí se to při dalším spuštění.
      if (status) await rpc('pushed', { p_device: device.id, p_status: status, p_seen: device.seen });
    }
  }
  return { checked: queries.length, failed, sent };
}

// ---------- požadavky ----------

async function handle(body: Record<string, unknown>) {
  const key = String(body.key ?? '');
  switch (body.action) {
    case 'search': {
      const query = String(body.query ?? '');
      const plan = await rpc('search_begin', { p_key: key, p_query: query, p_url: `${DB_URL}/functions/v1/slevy` });
      if (plan.fetch && !await refresh(plan.query)) throw new Error('source');
      return await rpc('search_result', { p_key: key, p_query: query });
    }
    case 'vapid':
      await rpc('check', { p_key: key });
      return { key: (await vapidKeys()).public };
    case 'test': {
      const sub = await rpc('test_push', { p_key: key });
      const status = await sendPush(sub, await vapidKeys(), { title: 'Hlídač slev', body: 'Upozornění fungují.' });
      if (status < 200 || status >= 300) throw new Error('push');
      return { ok: true };
    }
    case 'daily':
      await rpc('check_cron', { p_secret: String(body.secret ?? '') });
      return await daily();
    default:
      throw new Error('bad_action');
  }
}

const KNOWN = ['bad_key', 'bad_query', 'bad_action', 'bad_secret', 'limit', 'source', 'push', 'no_push'];

Deno.serve(async (req: Request) => {
  const reply = (status: number, data: unknown) => new Response(JSON.stringify(data), {
    status, headers: { ...CORS, 'Content-Type': 'application/json' },
  });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'bad_action' });
  try {
    return reply(200, await handle(await req.json()));
  } catch (e) {
    const message = (e as Error).message;
    if (!KNOWN.includes(message)) console.error(message);
    return reply(message === 'source' ? 502 : 400, { error: KNOWN.includes(message) ? message : 'server' });
  }
});
