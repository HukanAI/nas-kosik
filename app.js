'use strict';

const CONFIG = window.KOSIK_CONFIG || {};
const { CATEGORIES, categorize, normalize } = window.KosikCategories;
const POLL_MS = 4000;
const CODE_KEY = 'kosik-kod';
const FILTER_KEY = 'kosik-filtr';
const DATA_KEY = 'kosik-data';
const QUEUE_KEY = 'kosik-fronta';
const AWAKE_KEY = 'kosik-displej';
const AWAKE_IDLE_MS = 15 * 60 * 1000;
const UNDO_MS = 8000;
const ANYWHERE = 'Kdekoliv';
const UNIT_LABEL = { ks: 'ks', bal: 'bal.', kg: 'kg', g: 'g', l: 'l' };
const PRICE_LABEL = { ks: 'Kč za 1 ks', bal: 'Kč za 1 bal.', kg: 'Kč za 1 kg', g: 'Kč za 1 kg', l: 'Kč za 1 l' };
const ICON = {
  check: 'M5 12l5 5L19 7',
  edit: 'M4 20h4L19 9l-4-4L4 16v4z',
  remove: 'M6 6l12 12M18 6L6 18',
};

const $ = (id) => document.getElementById(id);
let code = localStorage.getItem(CODE_KEY) || '';
let filter = localStorage.getItem(FILTER_KEY); // null = vše, '' = kdekoliv
// base = poslední známý stav databáze, queue = změny, které v ní ještě nejsou.
// Na obrazovce je state = base + queue. Obojí je uložené v telefonu, takže přežije
// ztrátu signálu i zavření aplikace.
let base = readJson(DATA_KEY);
let queue = readJson(QUEUE_KEY) || [];
let syncing = false;
let syncAgain = false;
let offline = false;
let editingId = null;
let formStore = '';
let categoryTouched = false; // skupinu ve formuláři vybral člověk
let toastTimer;

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

// ---------- změny ----------

// Co která změna udělá se seznamem. Odpovídá funkcím v supabase/schema.sql.
const CHANGES = {
  save_item(s, a) {
    const data = {
      id: a.p_id, name: a.p_name, qty: a.p_qty, unit: a.p_unit, price: a.p_price, store: a.p_store, note: a.p_note,
    };
    const exists = s.items.some((i) => i.id === a.p_id);
    return {
      ...s,
      items: exists ? s.items.map((i) => (i.id === a.p_id ? { ...i, ...data } : i))
        : [...s.items, { ...data, done: false, done_at: null }],
    };
  },
  set_done: (s, a, at) => ({
    ...s, items: s.items.map((i) => (i.id === a.p_id ? { ...i, done: a.p_done, done_at: a.p_done ? at : null } : i)),
  }),
  delete_item: (s, a) => ({ ...s, items: s.items.filter((i) => i.id !== a.p_id) }),
  clear_done: (s, a) => ({ ...s, items: s.items.filter((i) => !(i.done && a.p_ids.includes(i.id))) }),
  add_store: (s, a) => (s.stores.some((x) => x.toLowerCase() === a.p_store.toLowerCase()) ? s
    : { ...s, stores: [...s.stores, a.p_store] }),
  remove_store: (s, a) => ({ ...s, stores: s.stores.filter((x) => x !== a.p_store) }),
  set_category(s, a) {
    const { [a.p_name]: _, ...rest } = s.categories || {};
    return { ...s, categories: a.p_category ? { ...rest, [a.p_name]: a.p_category } : rest };
  },
};

function applyChange(s, change) { return CHANGES[change.name](s, change.args, change.at); }

function derive() { return queue.reduce(applyChange, base || { stores: [], items: [] }); }

let state = derive(); // až tady, protože potřebuje CHANGES

function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* plné úložiště: jede se dál z paměti */ }
}

// Změny se ukážou hned a odešlou se na pozadí, případně až bude signál.
function commit(...changes) {
  const at = new Date().toISOString();
  queue.push(...changes.map(([name, args]) => ({ name, args, at })));
  store(QUEUE_KEY, queue);
  state = derive();
  render();
  sync();
}

// ---------- komunikace ----------

async function rpc(name, args = {}, withCode = code) {
  const headers = { 'Content-Type': 'application/json', apikey: CONFIG.key };
  // Starší klíče Supabase (JWT) patří i do Authorization, nové "sb_publishable_" ne.
  if (CONFIG.key.startsWith('eyJ')) headers.Authorization = `Bearer ${CONFIG.key}`;
  let res;
  try {
    res = await fetch(`${CONFIG.url.replace(/\/+$/, '')}/rest/v1/rpc/kosik_${name}`, {
      method: 'POST', headers, cache: 'no-store',
      body: JSON.stringify({ p_code: withCode, ...args }),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Error('offline');
  }
  let body = null;
  try {
    const text = await res.text();
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new Error('offline'); // přerušené spojení nebo přihlašovací stránka cizí wifi
  }
  if (!res.ok) {
    const err = new Error(body?.message === 'bad_code' ? 'bad_code' : `server ${res.status}`);
    // Databáze změnu odmítla kvůli obsahu, opakování by nepomohlo. Jiné chyby jsou dočasné.
    err.rejected = err.message !== 'bad_code' && /^(22|23|P0)/.test(body?.code || '');
    throw err;
  }
  return body;
}

function setOffline(on) {
  offline = on;
  renderOffline();
}

function renderOffline() {
  $('offline').hidden = !offline;
  if (!offline) return;
  const time = base?.at ? new Date(base.at).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  $('offline').textContent = [
    'Bez připojení.',
    queue.length ? `Neodeslané změny: ${queue.length}, odešlou se samy.` : 'Odškrtávat můžeš dál, změny se odešlou později.',
    time && `Seznam z ${time}.`,
  ].filter(Boolean).join(' ');
}

function setBase(next) {
  base = next;
  store(DATA_KEY, base);
}

// Odešle čekající změny v pořadí, jak vznikly, a pak načte aktuální seznam.
// Změna zmizí z fronty až po potvrzení, její opakované odeslání ničemu nevadí.
async function sync() {
  if (!code) return;
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  const startedCode = code;
  try {
    do {
      syncAgain = false;
      while (queue.length) {
        const change = queue[0];
        let rejected = false;
        try {
          await rpc(change.name, change.args);
        } catch (err) {
          if (!err.rejected) throw err;
          rejected = true;
        }
        if (startedCode !== code) return;
        if (rejected) toast('Jednu změnu databáze odmítla, neuložila se.');
        else if (base) setBase(applyChange(base, change));
        queue.shift();
        store(QUEUE_KEY, queue);
        renderOffline();
      }
      const next = await rpc('get');
      if (startedCode !== code) return;
      if (!Array.isArray(next?.items)) throw new Error('offline');
      const first = !base;
      setBase({ ...next, at: Date.now() });
      setOffline(false);
      const nextState = derive();
      const changed = first || JSON.stringify({ ...nextState, at: 0 }) !== JSON.stringify({ ...state, at: 0 });
      state = nextState;
      if (changed) render();
    } while (syncAgain && queue.length);
  } catch (err) {
    if (startedCode !== code) return;
    // Neodeslané změny zůstanou v telefonu a po zadání nového kódu se odešlou.
    if (err.message === 'bad_code') return logout('Kód už neplatí. Zadej ho prosím znovu.');
    setOffline(true);
    if (!base) render();
  } finally {
    syncing = false;
  }
}

// ---------- pomocné ----------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('aria-')) node.setAttribute(k, v); else node[k] = v;
  }
  node.append(...children.filter((c) => c != null));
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

function hideToast() {
  clearTimeout(toastTimer);
  $('toast').hidden = true;
}

// undo = změny, které akci vrátí; když jsou zadané, hláška nabídne "Vrátit zpět".
function toast(text, undo) {
  const parts = [el('span', { textContent: text })];
  if (undo) {
    const b = el('button', { type: 'button', textContent: 'Vrátit zpět' });
    b.onclick = () => { hideToast(); commit(...undo); };
    parts.push(b);
  }
  $('toast').replaceChildren(...parts);
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undo ? UNDO_MS : 4000);
}

const money = (n) => `${n.toLocaleString('cs-CZ', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })} Kč`;
const number = (n) => n.toLocaleString('cs-CZ', { maximumFractionDigits: 3 });
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const lineTotal = (i) => (i.price == null ? null : round2(i.price * (i.unit === 'g' ? i.qty / 1000 : i.qty)));
const sum = (items) => round2(items.reduce((s, i) => s + (lineTotal(i) || 0), 0));

function parseNumber(text) {
  const clean = text.replace(/\s/g, '').replace(',', '.');
  return /^(\d+\.?\d*|\.\d+)$/.test(clean) ? Number(clean) : NaN;
}

// Obchody z nastavení a k nim případné další, které už jsou jen u položek.
function allStores() {
  const result = [...state.stores];
  for (const i of state.items) if (i.store && !result.includes(i.store)) result.push(i.store);
  return result;
}

// Ruční oprava má přednost před automatikou.
function categoryOf(name) {
  const learned = state.categories?.[normalize(name)];
  return CATEGORIES.some(([id]) => id === learned) ? learned : categorize(name);
}

// ---------- vykreslení ----------

function render() {
  const stores = allStores();
  if (base && filter && !stores.includes(filter)) filter = null;
  renderFilters(stores);

  const visible = state.items.filter((i) => filter === null || i.store === filter);
  const open = visible.filter((i) => !i.done);
  const done = visible.filter((i) => i.done).sort((a, b) => (b.done_at || '').localeCompare(a.done_at || ''));
  const list = $('list');
  list.replaceChildren();

  if (!base) {
    list.append(el('p', { className: 'empty', textContent: $('offline').hidden ? 'Načítám…' : 'Seznam se nepodařilo načíst. Zkouším to znovu.' }));
  } else if (!visible.length) {
    list.append(el('p', { className: 'empty', textContent: filter === null ? 'Seznam je prázdný. Přidej první položku.' : `Pro ${filter || 'nákup kdekoliv'} tu nic není.` }));
  }

  for (const store of [...stores, '']) {
    const items = open.filter((i) => i.store === store);
    if (!items.length) continue;
    list.append(groupHead(store || ANYWHERE, sum(items) ? money(sum(items)) : ''), groupedCards(items));
  }

  if (done.length) {
    const clear = el('button', { type: 'button', className: 'danger clear', textContent: `Smazat koupené (${done.length})` });
    clear.onclick = () => clearDone(done.map((i) => i.id));
    list.append(groupHead('Koupeno', sum(done) ? money(sum(done)) : ''), cards(done, filter === null), clear);
  }

  renderTotal(open);
  renderOffline();
  if ($('settings-dialog').open) renderStores();
}

function groupHead(title, right) {
  return el('div', { className: 'group-head' }, el('h2', { textContent: title }), el('span', { textContent: right }));
}

// Položky jednoho obchodu rozdělené do skupin zboží.
function groupedCards(items) {
  const byCategory = new Map();
  for (const i of items) {
    const id = categoryOf(i.name);
    byCategory.set(id, [...(byCategory.get(id) || []), i]);
  }
  return el('div', { className: 'cards' }, ...CATEGORIES.filter(([id]) => byCategory.has(id)).flatMap(([id, title]) => [
    el('h3', { className: 'category', textContent: title }),
    el('ul', {}, ...rows(byCategory.get(id))),
  ]));
}

function cards(items, showStore) {
  return el('ul', { className: 'cards' }, ...rows(items, showStore));
}

function rows(items, showStore = false) {
  return items.map((i) => {
    const unit = i.unit === 'g' ? 'kg' : UNIT_LABEL[i.unit];
    const meta = [
      `${number(i.qty)} ${UNIT_LABEL[i.unit]}`,
      i.price == null ? null : `${money(i.price)} za 1 ${unit}`,
      showStore ? i.store || ANYWHERE : null,
    ].filter(Boolean).join(' · ');
    const total = lineTotal(i);
    const check = el('button', { type: 'button', className: 'check', role: 'checkbox', 'aria-checked': String(i.done) },
      el('span', { className: 'box' }, icon(ICON.check)),
      el('span', { className: 'info' },
        el('span', { className: 'name', textContent: i.name }),
        el('span', { className: 'meta', textContent: meta }),
        i.note ? el('span', { className: 'note', textContent: i.note }) : null),
      total == null ? null : el('span', { className: 'sum', textContent: money(total) }));
    check.onclick = () => toggle(i.id);
    const edit = el('button', { type: 'button', className: 'icon edit', 'aria-label': `Upravit ${i.name}` }, icon(ICON.edit));
    edit.onclick = () => openItem(i);
    return el('li', { className: i.done ? 'done' : '' }, check, edit);
  });
}

function chip(text, pressed, onclick) {
  const b = el('button', { type: 'button', textContent: text, 'aria-pressed': String(pressed) });
  b.onclick = onclick;
  return b;
}

function renderFilters(stores) {
  const count = (s) => state.items.filter((i) => !i.done && (s === null || i.store === s)).length;
  const options = [null, ...stores];
  if (filter === '' || state.items.some((i) => !i.store)) options.push('');
  const scroll = $('filters').scrollLeft;
  $('filters').replaceChildren(...options.map((s) => {
    const n = count(s);
    const label = s === null ? 'Vše' : s || ANYWHERE;
    return chip(n ? `${label} ${n}` : label, filter === s, () => {
      filter = s;
      if (s === null) localStorage.removeItem(FILTER_KEY); else localStorage.setItem(FILTER_KEY, s);
      render();
      window.scrollTo(0, 0);
    });
  }));
  $('filters').scrollLeft = scroll;
}

function renderTotal(open) {
  const unpriced = open.filter((i) => i.price == null).length;
  $('total').replaceChildren(
    el('small', { textContent: 'Zbývá koupit' }),
    el('strong', { textContent: money(sum(open)) }),
    unpriced ? el('small', { textContent: `bez ceny: ${unpriced}` }) : '');
}

// ---------- akce ----------

function toggle(id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return;
  const change = (done) => ['set_done', { p_id: id, p_done: done }];
  commit(change(!item.done));
  toast(item.done ? `Zpět v seznamu: ${item.name}` : `Koupeno: ${item.name}`, [change(item.done)]);
}

const saveArgs = (i) => ({
  p_id: i.id, p_name: i.name, p_qty: i.qty, p_unit: i.unit, p_price: i.price, p_store: i.store, p_note: i.note,
});

// Změny, které smazané položky vrátí i s odškrtnutím.
const restore = (items) => items.flatMap((i) => [
  ['save_item', saveArgs(i)],
  ...(i.done ? [['set_done', { p_id: i.id, p_done: true }]] : []),
]);

function clearDone(ids) {
  if (!confirm(`Smazat koupené položky (${ids.length})?`)) return;
  const items = state.items.filter((i) => i.done && ids.includes(i.id));
  commit(['clear_done', { p_ids: ids }]);
  toast(`Smazáno položek: ${items.length}`, restore(items));
}

// ---------- formulář položky ----------

function openItem(item) {
  editingId = item ? item.id : null;
  $('item-title').textContent = item ? 'Upravit položku' : 'Přidat položku';
  $('f-save').textContent = item ? 'Uložit' : 'Přidat';
  $('f-delete').hidden = !item;
  $('f-name').value = item ? item.name : '';
  $('f-qty').value = item ? String(item.qty).replace('.', ',') : '1';
  $('f-unit').value = item ? item.unit : 'ks';
  $('f-price').value = item && item.price != null ? String(item.price).replace('.', ',') : '';
  $('f-note').value = item ? item.note : '';
  if (item) formStore = item.store;
  else if (filter !== null) formStore = filter;
  else if (formStore && !allStores().includes(formStore)) formStore = '';
  setStatus('item-status', '');
  updatePriceLabel();
  updateCategory(true);
  renderFormStores();
  $('item-dialog').showModal();
  if (!item) $('f-name').focus();
}

function renderFormStores() {
  $('f-stores').replaceChildren(...[...allStores(), ''].map((s) =>
    chip(s || ANYWHERE, formStore === s, () => { formStore = s; renderFormStores(); })));
}

// Nabídka skupin. První volba je automatika a rovnou ukazuje, co by vybrala.
// Než se v Supabase spustí nový schema.sql, nejde opravu uložit, a pole je proto skryté.
function updateCategory(reset = false) {
  const select = $('f-category');
  const name = $('f-name').value.trim();
  const learned = state.categories?.[normalize(name)] || '';
  $('category-field').hidden = !state.categories;
  if (reset) categoryTouched = false;
  const value = categoryTouched ? select.value : learned;
  const auto = CATEGORIES.find(([id]) => id === categorize(name))[1];
  select.replaceChildren(new Option(name ? `Automaticky: ${auto}` : 'Automaticky podle názvu', ''),
    ...CATEGORIES.map(([id, title]) => new Option(title, id)));
  select.value = value;
}

function categoryChange(name, category) {
  const key = normalize(name);
  if (category === null || !state.categories || !key || (state.categories[key] || '') === category) return [];
  return [['set_category', { p_name: key, p_category: category }]];
}

function updatePriceLabel() { $('f-price-label').textContent = PRICE_LABEL[$('f-unit').value]; }

function setStatus(id, text, bad = false) {
  $(id).textContent = text;
  $(id).classList.toggle('bad', bad);
}

function invalid(field, text) {
  setStatus('item-status', text, true);
  $(field).focus();
}

function submitItem(event) {
  event.preventDefault();
  const name = $('f-name').value.trim();
  const qty = parseNumber($('f-qty').value);
  const priceText = $('f-price').value.trim();
  const price = priceText ? parseNumber(priceText) : null;
  if (!name) return invalid('f-name', 'Napiš, co se má koupit.');
  if (!(qty >= 0.001 && qty < 1e6)) return invalid('f-qty', 'Množství musí být číslo větší než nula.');
  if (price !== null && !(price >= 0 && price < 1e7)) return invalid('f-price', 'Cena musí být číslo, např. 24,90.');

  const item = {
    id: editingId || crypto.randomUUID(), name,
    qty: Math.round(qty * 1000) / 1000, unit: $('f-unit').value,
    price: price === null ? null : round2(price), store: formStore, note: $('f-note').value.trim(),
  };
  const wasEditing = Boolean(editingId);
  const category = categoryTouched ? $('f-category').value : null;
  commit(['save_item', saveArgs(item)], ...categoryChange(item.name, category));
  if (wasEditing) return $('item-dialog').close();
  // Po přidání zůstane formulář otevřený, ať jde rychle psát další položky.
  $('f-name').value = '';
  $('f-qty').value = '1';
  $('f-unit').value = 'ks';
  $('f-price').value = '';
  $('f-note').value = '';
  updatePriceLabel();
  updateCategory(true);
  setStatus('item-status', `Přidáno: ${item.name}${offline ? ' (odešle se po připojení)' : ''}`);
  $('f-name').focus();
}

function deleteItem() {
  const item = state.items.find((i) => i.id === editingId);
  $('item-dialog').close();
  if (!item) return;
  commit(['delete_item', { p_id: item.id }]);
  toast(`Smazáno: ${item.name}`, restore([item]));
}

// ---------- nastavení ----------

function renderStores() {
  $('stores').replaceChildren(...state.stores.map((s) => {
    const b = el('button', { type: 'button', className: 'icon danger', 'aria-label': `Odebrat ${s}` }, icon(ICON.remove));
    b.onclick = () => removeStore(s);
    return el('li', {}, el('span', { textContent: s }), b);
  }));
}

function removeStore(store) {
  if (state.items.some((i) => i.store === store)) {
    return setStatus('settings-status', `${store} má v seznamu položky, nejdřív je smaž nebo přesuň.`, true);
  }
  if (!confirm(`Odebrat obchod ${store}?`)) return;
  setStatus('settings-status', '');
  commit(['remove_store', { p_store: store }]);
}

function addStore(event) {
  event.preventDefault();
  const name = $('store-name').value.trim();
  if (!name) return;
  if (state.stores.some((s) => s.toLowerCase() === name.toLowerCase())) {
    return setStatus('settings-status', `${name} už v seznamu je.`, true);
  }
  commit(['add_store', { p_store: name }]);
  $('store-name').value = '';
  setStatus('settings-status', `Přidáno: ${name}`);
}

// ---------- nezhasínající displej ----------

let awake = localStorage.getItem(AWAKE_KEY) === '1';
let awakeLock = null;
let awakePending = false;
let awakeTimer;

function renderAwake() {
  $('awake').setAttribute('aria-pressed', String(awake));
}

// Telefon zámek sám ruší při přepnutí jinam, proto se po návratu žádá znovu.
// Po 15 minutách bez dotyku se displej uvolní, aby zapomenutý telefon nevybil baterii.
async function holdAwake() {
  clearTimeout(awakeTimer);
  if (!awake || !code || document.hidden || !navigator.wakeLock) return;
  awakeTimer = setTimeout(releaseAwake, AWAKE_IDLE_MS);
  if (awakePending || (awakeLock && !awakeLock.released)) return;
  awakePending = true;
  try {
    awakeLock = await navigator.wakeLock.request('screen');
    if (!awake) releaseAwake();
  } catch {
    awakeLock = null; // např. úsporný režim; zkusí se znovu při dalším dotyku
  } finally {
    awakePending = false;
  }
}

function releaseAwake() {
  clearTimeout(awakeTimer);
  awakeLock?.release().catch(() => {});
  awakeLock = null;
}

async function toggleAwake() {
  awake = !awake;
  localStorage.setItem(AWAKE_KEY, awake ? '1' : '0');
  renderAwake();
  if (!awake) {
    releaseAwake();
    return toast('Displej bude zhasínat jako obvykle.');
  }
  await holdAwake();
  toast(awakeLock ? 'Displej nebude během nákupu zhasínat.' : 'Telefon to teď nepovolil, možná kvůli úspornému režimu.');
}

// ---------- přihlášení ----------

const cleanCode = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

function showApp() {
  $('login').hidden = true;
  $('app').hidden = false;
  render();
  sync();
  holdAwake();
}

function logout(message = '') {
  localStorage.removeItem(CODE_KEY);
  code = '';
  localStorage.removeItem(DATA_KEY);
  base = null;
  state = derive();
  offline = false;
  hideToast();
  releaseAwake();
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  $('app').hidden = true;
  $('login').hidden = false;
  $('login-error').textContent = message;
}

async function login(event) {
  event.preventDefault();
  const entered = cleanCode($('code').value);
  const button = event.submitter || $('login-form').querySelector('button');
  $('login-error').textContent = '';
  button.disabled = true;
  try {
    const data = await rpc('get', {}, entered);
    code = entered;
    localStorage.setItem(CODE_KEY, code);
    setBase({ ...data, at: Date.now() });
    state = derive();
    $('code').value = '';
    showApp();
  } catch (err) {
    $('login-error').textContent = err.message === 'bad_code' ? 'Tento kód neplatí. Zkontroluj ho.'
      : err.message === 'offline' ? 'Nejde se připojit. Zkontroluj internet.'
        : 'Databáze neodpovídá správně. Zkus to za chvíli.';
  } finally {
    button.disabled = false;
  }
}

// ---------- start ----------

// Přepínání mezi košíkem a slevami nehromadí historii, takže zpět vede rovnou z aplikace.
for (const a of document.querySelectorAll('.apps a')) {
  a.onclick = (event) => { event.preventDefault(); if (!a.hasAttribute('aria-current')) location.replace(a.href); };
}

$('login-form').onsubmit = login;
$('item-form').onsubmit = submitItem;
$('store-form').onsubmit = addStore;
$('f-delete').onclick = deleteItem;
$('f-unit').onchange = updatePriceLabel;
$('f-name').oninput = () => updateCategory();
$('f-category').onchange = () => { categoryTouched = true; };
$('add').onclick = () => openItem(null);
$('open-settings').onclick = () => {
  setStatus('settings-status', '');
  $('show-code').textContent = code.replace(/(.{4})(?=.)/g, '$1-');
  renderStores();
  $('settings-dialog').showModal();
};
$('logout').onclick = () => {
  const unsent = queue.length ? ` Neodeslané změny (${queue.length}) se ztratí.` : '';
  if (!confirm(`Odhlásit? Pro návrat budeš potřebovat tajný kód.${unsent}`)) return;
  queue = [];
  localStorage.removeItem(QUEUE_KEY);
  logout();
};
$('awake').hidden = !navigator.wakeLock;
$('awake').onclick = toggleAwake;
renderAwake();
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();

if (!CONFIG.url || !CONFIG.key) {
  $('login').hidden = false;
  $('login-form').hidden = true;
  $('login-text').textContent = 'Aplikace ještě není propojená s databází. Doplň údaje do config.js.';
} else {
  if (code) showApp(); else $('login').hidden = false;
  setInterval(() => { if (!document.hidden) sync(); }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    sync();
    holdAwake();
  });
  document.addEventListener('pointerdown', holdAwake);
  window.addEventListener('online', sync);
  window.addEventListener('offline', () => setOffline(true));
}

if ('serviceWorker' in navigator) {
  const updating = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // Nová verze aplikace se použije hned, pokud zrovna nikdo nic nevyplňuje.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updating && code && !document.querySelector('dialog[open]')) location.reload();
  });
}
