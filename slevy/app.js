'use strict';

const CONFIG = window.KOSIK_CONFIG || {};
const KEY = 'slevy-telefon';
const DATA_KEY = 'slevy-data';
const SHOWN = 4; // kolik akcí ukázat, než se seznam rozbalí
const ICON = { edit: 'M4 20h4L19 9l-4-4L4 16v4z' };
const ERRORS = {
  offline: 'Nejde se připojit. Zkontroluj internet.',
  source: 'Kupi.cz teď neodpovídá správně. Zkus to za chvíli.',
  limit: 'Dnes už bylo hledání moc. Zkus to zítra.',
  full: 'Víc už se nevejde. Něco nejdřív smaž.',
  bad_query: 'Napiš aspoň dvě písmena.',
  push: 'Zkušební upozornění se nepodařilo odeslat.',
  no_push: 'Upozornění na tomto telefonu nejsou zapnutá.',
};

const $ = (id) => document.getElementById(id);
const readJson = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };

// Náhodný klíč odděluje tento telefon od ostatních. Nikde se nezadává ani neukazuje.
let deviceKey = localStorage.getItem(KEY);
if (!deviceKey) {
  deviceKey = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  localStorage.setItem(KEY, deviceKey);
}

let data = readJson(DATA_KEY) || { watches: [], shops: [], hidden: [], push: false };
let loaded = false;
let problem = '';
let filter = null; // obchod, null = vše
let found = null; // výsledek ručního hledání: { term, offers, loose, busy, error }
let editing = null;
let toastTimer;
const expanded = new Set();

// ---------- komunikace ----------

async function post(path, body, timeout) {
  const headers = { 'Content-Type': 'application/json', apikey: CONFIG.key };
  if (CONFIG.key.startsWith('eyJ')) headers.Authorization = `Bearer ${CONFIG.key}`;
  let res;
  let answer;
  try {
    res = await fetch(`${CONFIG.url.replace(/\/+$/, '')}${path}`, {
      method: 'POST', headers, cache: 'no-store', body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
    });
    const text = await res.text();
    answer = text ? JSON.parse(text) : null;
  } catch { throw new Error('offline'); }
  if (!res.ok) throw new Error(answer?.error || answer?.message || 'server');
  return answer;
}
const rpc = (name, args = {}) => post(`/rest/v1/rpc/slevy_${name}`, { p_key: deviceKey, ...args }, 12000);
const server = (action, args = {}) => post('/functions/v1/slevy', { action, key: deviceKey, ...args }, 60000);
const explain = (err) => ERRORS[err.message] || 'Server neodpovídá správně. Zkus to za chvíli.';

async function load() {
  try {
    data = await rpc('get');
    loaded = true;
    problem = '';
    try { localStorage.setItem(DATA_KEY, JSON.stringify(data)); } catch { /* plné úložiště */ }
  } catch (err) {
    problem = `${explain(err)}${data.watches.length ? ' Vidíš poslední uložené slevy.' : ''}`;
  }
  render();
}

// Hledání zboží, které ještě nikdo neprověřil, nebo se to naposledy nepovedlo.
async function searchMissing() {
  for (const w of data.watches.filter((x) => !x.checked_at)) {
    try { await server('search', { query: w.term }); } catch { return; }
  }
}

// ---------- zobrazení ----------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.includes('-') || k === 'role') node.setAttribute(k, v); else node[k] = v;
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== ''));
  return node;
}
function icon(path) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', path);
  svg.append(p);
  return svg;
}
function button(text, onclick, className = '') {
  return el('button', { type: 'button', textContent: text, className, onclick });
}
function money(n) {
  return `${n.toLocaleString('cs-CZ', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })} Kč`;
}
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date());
const day = (iso) => `${Number(iso.slice(8))}. ${Number(iso.slice(5, 7))}.`;

function validity(o) {
  const now = today();
  if (o.from && o.from > now) return `od ${day(o.from)}${o.to ? ` do ${day(o.to)}` : ''}`;
  if (!o.to) return 'konec akce neuveden';
  return o.to === now ? 'dnes končí' : `do ${day(o.to)}`;
}

// Od nejlevnější podle ceny za kg, litr nebo kus. Porovnává se jen nejčastější jednotka,
// ostatní akce jsou až za nimi podle ceny.
function sorted(offers) {
  const count = {};
  for (const o of offers) if (o.unit) count[o.unit] = (count[o.unit] || 0) + 1;
  const main = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
  const rank = (o) => (o.unit && o.unit === main ? 0 : 1);
  return [...offers].sort((a, b) => rank(a) - rank(b)
    || (rank(a) ? a.price - b.price : a.unit_price - b.unit_price) || a.price - b.price);
}

// Uložená data mohou být starší, proto se konec akce hlídá i tady.
const visible = (offers) => sorted(offers.filter((o) => (!o.to || o.to >= today()) && (filter === null || o.shop === filter)));

function offerRow(o) {
  const link = el('a', { className: 'offer', href: o.link || 'https://www.kupi.cz/', target: '_blank', rel: 'noopener noreferrer' },
    el('span', { className: 'info' },
      el('span', { className: 'shop' }, o.shop, o.new ? el('span', { className: 'badge', textContent: 'Nové' }) : ''),
      el('span', { className: 'meta', textContent: [o.name, o.amount].filter(Boolean).join(' · ') }),
      el('span', { className: 'meta', textContent: [validity(o), o.note].filter(Boolean).join(' · ') }),
      o.club ? el('span', { className: 'club', textContent: o.club }) : ''),
    el('span', { className: 'price' },
      el('strong', { textContent: money(o.price) }),
      o.unit_price ? el('small', { textContent: `${money(o.unit_price)}/${o.unit}` }) : '',
      o.percent ? el('small', { textContent: `sleva ${o.percent} %` }) : ''));
  return el('li', {}, link);
}

function offerCards(offers, id, emptyText) {
  if (!offers.length) return el('div', { className: 'cards' }, el('p', { className: 'none', textContent: emptyText }));
  const all = expanded.has(id) || offers.length <= SHOWN + 1;
  return el('div', { className: 'cards' },
    el('ul', {}, ...(all ? offers : offers.slice(0, SHOWN)).map(offerRow)),
    all ? '' : button(`Ukázat všech ${offers.length}`, () => { expanded.add(id); render(); }, 'more'));
}

function watchGroup(w) {
  const offers = visible(w.offers);
  const edit = el('button', { type: 'button', className: 'icon', 'aria-label': `Upravit ${w.term}`, onclick: () => openWatch(w) }, icon(ICON.edit));
  let empty = filter ? `V obchodě ${filter} teď ve slevě není.` : 'Teď není nikde ve slevě. Hlídám dál.';
  if (!w.checked_at) empty = w.failed ? 'Hledání se nepovedlo, zkusí se to znovu.' : 'Ještě se hledá…';
  return el('section', {},
    el('div', { className: 'group-head' },
      el('h2', { textContent: w.term }),
      offers.length ? el('span', { textContent: `od ${money(Math.min(...offers.map((o) => o.price)))}` }) : '', edit),
    offerCards(offers, w.id, empty));
}

function renderFilters(offers) {
  const shops = [...new Set(offers.map((o) => o.shop))].sort((a, b) => a.localeCompare(b, 'cs'));
  if (filter !== null && !shops.includes(filter)) filter = null;
  const scroll = $('filters').scrollLeft;
  $('filters').hidden = shops.length < 2;
  $('filters').replaceChildren(...[null, ...shops].map((s) => {
    const b = button(s ?? 'Vše', () => { filter = s; render(); window.scrollTo(0, 0); });
    b.setAttribute('aria-pressed', String(filter === s));
    return b;
  }));
  $('filters').scrollLeft = scroll;
}

function foundOffers() {
  return found.offers.filter((o) => found.loose || o.exact);
}

function renderFound() {
  if (found.busy) return [el('p', { className: 'empty', textContent: `Hledám slevy na „${found.term}“…` })];
  if (found.error) return [el('p', { className: 'empty', textContent: found.error }), button('Zkusit znovu', () => search(found.term), 'wide')];
  const watched = data.watches.find((w) => w.term.toLowerCase() === found.term.toLowerCase());
  const similar = found.offers.filter((o) => !o.exact).length;
  return [
    watched ? '' : button(`Hlídat „${found.term}“`, () => openWatch(null, found.term, found.loose), 'primary wide'),
    el('div', { className: 'group-head' }, el('h2', { textContent: watched ? 'Nalezené slevy (už hlídáš)' : 'Nalezené slevy' })),
    offerCards(visible(foundOffers()), 'found', 'Přesně tohle teď ve slevě není.'),
    similar ? button(found.loose ? 'Skrýt podobné zboží' : `Ukázat i podobné zboží (${similar})`,
      () => { found.loose = !found.loose; render(); }, 'wide') : '',
  ].filter(Boolean);
}

const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function hint() {
  if (ios && !standalone) {
    return el('div', { className: 'hint' }, el('p', { textContent: 'Nejdřív si aplikaci přidej na plochu: Sdílet > Přidat na plochu. Jen tak ti budou chodit upozornění, a seznam ze Safari se do ní nepřenese.' }));
  }
  if (loaded && !data.push && data.watches.length && pushSupported && Notification.permission !== 'denied') {
    return el('div', { className: 'hint' },
      el('p', { textContent: 'Chceš dostat zprávu, když se objeví nová sleva?' }),
      button('Zapnout upozornění', async (e) => {
        e.target.disabled = true;
        try { await enablePush(); toast('Upozornění jsou zapnutá.'); } catch (err) { toast(err.message); }
        render();
      }, 'primary'));
  }
  return '';
}

function render() {
  $('back').hidden = !found;
  $('title').textContent = found ? `„${found.term}“` : 'Hlídač slev';
  $('notice').hidden = !problem;
  $('notice').textContent = problem;
  renderFilters(found ? (found.busy || found.error ? [] : foundOffers()) : data.watches.flatMap((w) => w.offers));
  const content = found ? renderFound()
    : data.watches.length ? [hint(), ...data.watches.map(watchGroup)]
      : [hint(), el('p', { className: 'empty', textContent: loaded || problem ? 'Zatím nic nehlídáš. Napiš dolů zboží a podívej se, kde je ve slevě.' : 'Načítám…' })];
  $('list').replaceChildren(...content.filter(Boolean));
  renderSettings();
}

function toast(text, undo) {
  clearTimeout(toastTimer);
  $('toast').replaceChildren(el('span', { textContent: text }),
    undo ? button('Vrátit zpět', () => { $('toast').hidden = true; undo(); }) : '');
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 8000);
}
function setStatus(id, text, bad = false) {
  $(id).textContent = text;
  $(id).classList.toggle('bad', bad);
}

// ---------- hledání a hlídané zboží ----------

async function search(term) {
  const mine = { term, offers: [], loose: false, busy: true, error: '' };
  // Při dalším hledání se historie nehromadí, takže tlačítko zpět vede rovnou na seznam.
  if (!found) history.pushState({ found: true }, '');
  found = mine;
  filter = null;
  expanded.delete('found');
  render();
  window.scrollTo(0, 0);
  try {
    if (!loaded) await load(); // první spuštění: telefon se nejdřív musí zapsat
    const result = await server('search', { query: term });
    mine.offers = result.offers;
    mine.loose = !result.offers.some((o) => o.exact);
  } catch (err) {
    mine.error = explain(err);
  }
  mine.busy = false;
  if (found === mine) render(); // mezitím mohlo začít jiné hledání
}

function closeFound() {
  found = null;
  filter = null;
  $('search').value = '';
  render();
  window.scrollTo(0, 0);
}

function openWatch(watch, term = '', loose = false) {
  editing = watch;
  $('watch-title').textContent = watch ? 'Upravit hlídané zboží' : 'Hlídat zboží';
  $('f-save').textContent = watch ? 'Uložit' : 'Hlídat';
  $('f-delete').hidden = !watch;
  $('f-term').value = watch ? watch.term : term;
  $('f-exclude').value = watch ? watch.exclude : '';
  $('f-loose').checked = watch ? watch.loose : loose;
  setStatus('watch-status', '');
  $('watch-dialog').showModal();
}

const saveArgs = (w) => ({ p_id: w.id, p_term: w.term, p_exclude: w.exclude, p_loose: w.loose });

async function submitWatch(event) {
  event.preventDefault();
  const term = $('f-term').value.trim().replace(/\s+/g, ' ');
  if (term.length < 2) {
    setStatus('watch-status', ERRORS.bad_query, true);
    return $('f-term').focus();
  }
  const watch = { id: editing?.id || crypto.randomUUID(), term, exclude: $('f-exclude').value.trim(), loose: $('f-loose').checked };
  const adding = !editing;
  $('f-save').disabled = true;
  try {
    setStatus('watch-status', 'Ukládám…');
    await rpc('save_watch', saveArgs(watch));
    if (term.toLowerCase() !== (editing?.term ?? found?.term ?? '').toLowerCase()) {
      setStatus('watch-status', 'Hledám slevy…');
      await server('search', { query: term }).catch(() => {}); // když se nepovede, dožene to denní kontrola
    }
    await load();
    $('watch-dialog').close();
    if (found) history.back();
    toast(adding ? `Hlídám: ${term}` : `Uloženo: ${term}`);
  } catch (err) {
    setStatus('watch-status', explain(err), true);
  } finally {
    $('f-save').disabled = false;
  }
}

async function deleteWatch() {
  const watch = editing;
  $('f-delete').disabled = true;
  try {
    await rpc('delete_watch', { p_id: watch.id });
    $('watch-dialog').close();
    await load();
    toast(`Už nehlídám: ${watch.term}`, async () => {
      try { await rpc('save_watch', saveArgs(watch)); await load(); } catch (err) { toast(explain(err)); }
    });
  } catch (err) {
    setStatus('watch-status', explain(err), true);
  } finally {
    $('f-delete').disabled = false;
  }
}

// ---------- upozornění ----------

async function subscribe() {
  const { key } = await server('vapid');
  const reg = await navigator.serviceWorker.ready;
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  let sub = await reg.pushManager.getSubscription();
  const current = sub?.options?.applicationServerKey;
  if (current && String(new Uint8Array(current)) !== String(raw)) { await sub.unsubscribe(); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
  await rpc('set_push', { p_push: sub.toJSON() });
  data.push = true;
}

async function enablePush() {
  // Dotaz musí přijít hned po klepnutí, jinak ho iPhone nezobrazí.
  if (await Notification.requestPermission() !== 'granted') {
    throw new Error('Upozornění nejsou povolená. Povol je v nastavení telefonu.');
  }
  try { await subscribe(); } catch (err) {
    throw new Error(ERRORS[err.message] || 'Upozornění se nepodařilo zapnout. Zkus to znovu.');
  }
}

async function disablePush() {
  await rpc('set_push', { p_push: null });
  data.push = false;
  const reg = await navigator.serviceWorker.ready;
  await (await reg.pushManager.getSubscription())?.unsubscribe();
}

// Telefon může adresu pro upozornění časem vyměnit, proto se po otevření ověří.
async function renewPush() {
  if (!pushSupported || Notification.permission !== 'granted' || !loaded || !data.push) return;
  try { await subscribe(); } catch { /* zkusí se při dalším otevření */ }
}

async function togglePush() {
  $('push-toggle').disabled = true;
  setStatus('settings-status', '');
  try {
    if (data.push) await disablePush(); else await enablePush();
    setStatus('settings-status', data.push ? 'Upozornění jsou zapnutá.' : 'Upozornění jsou vypnutá.');
  } catch (err) {
    setStatus('settings-status', ERRORS[err.message] || err.message, true);
  }
  $('push-toggle').disabled = false;
  render();
}

async function testPush() {
  $('push-test').disabled = true;
  try { await server('test'); setStatus('settings-status', 'Odesláno, za chvíli by mělo přijít.'); } catch (err) {
    setStatus('settings-status', explain(err), true);
  }
  $('push-test').disabled = false;
}

// ---------- nastavení ----------

function renderSettings() {
  $('push-toggle').hidden = !pushSupported;
  $('push-toggle').textContent = data.push ? 'Vypnout upozornění' : 'Zapnout upozornění';
  $('push-toggle').className = data.push ? '' : 'primary';
  $('push-test').hidden = !data.push;
  $('push-info').textContent = pushSupported ? 'Slevy se prověřují každé ráno. Když přibude nová, přijde jedna zpráva.'
    : ios && !standalone ? 'Na iPhonu fungují až po přidání aplikace na plochu.' : 'Tento prohlížeč upozornění neumí.';
  $('shops').replaceChildren(...data.shops.map((s) => {
    const input = el('input', { type: 'checkbox', checked: !data.hidden.includes(s) });
    input.onchange = () => toggleShop(s, input.checked);
    return el('li', {}, el('label', { className: 'switch' }, input, el('span', { textContent: s })));
  }));
  if (!data.shops.length) $('shops').replaceChildren(el('li', { className: 'muted', textContent: 'Objeví se, až začneš něco hlídat.' }));
}

async function toggleShop(shop, on) {
  const before = data.hidden;
  data.hidden = on ? before.filter((s) => s !== shop) : [...before, shop];
  try { await rpc('set_hidden', { p_shops: data.hidden }); await load(); } catch (err) {
    data.hidden = before;
    setStatus('settings-status', explain(err), true);
    renderSettings();
  }
}

async function forget() {
  if (!confirm('Smazat celý seznam hlídaného zboží z tohoto telefonu? Nejde to vrátit.')) return;
  try {
    if (data.push) await disablePush();
    await rpc('forget');
    localStorage.removeItem(DATA_KEY);
    localStorage.removeItem(KEY);
    location.reload();
  } catch (err) { setStatus('settings-status', explain(err), true); }
}

// ---------- start ----------

$('search-form').onsubmit = (event) => {
  event.preventDefault();
  const term = $('search').value.trim().replace(/\s+/g, ' ');
  if (term.length < 2) return toast(ERRORS.bad_query);
  $('search').blur();
  search(term);
};
$('back').onclick = () => history.back();
window.onpopstate = () => { if (found) closeFound(); };
$('watch-form').onsubmit = submitWatch;
$('f-delete').onclick = deleteWatch;
$('open-settings').onclick = () => { setStatus('settings-status', ''); $('settings-dialog').showModal(); };
$('push-toggle').onclick = togglePush;
$('push-test').onclick = testPush;
$('forget').onclick = forget;
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
document.addEventListener('visibilitychange', () => { if (!document.hidden && !found) load(); });
window.addEventListener('online', load);

for (const a of document.querySelectorAll('.apps a')) {
  a.onclick = (event) => { event.preventDefault(); if (!a.hasAttribute('aria-current')) location.replace(a.href); };
}
// Offline režim i upozornění má na starosti společný ../sw.js.
if ('serviceWorker' in navigator) {
  const updating = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.register('../sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updating && !found && !document.querySelector('dialog[open]')) location.reload();
  });
}
navigator.storage?.persist?.().catch(() => {});

render();
if (!CONFIG.url || !CONFIG.key) {
  problem = 'Aplikace ještě není propojená s databází. Doplň config.js podle návodu.';
  render();
} else {
  load().then(renewPush).then(searchMissing).then(() => { if (loaded && data.watches.some((w) => !w.checked_at)) load(); });
}
