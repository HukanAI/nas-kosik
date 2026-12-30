'use strict';

const CONFIG = window.KOSIK_CONFIG || {};
const { CATEGORIES, categorize, normalize } = window.KosikCategories;
const POLL_MS = 4000;
const CODE_KEY = 'kosik-kod';
const FILTER_KEY = 'kosik-filtr';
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
let state = { stores: [], items: [] };
let loaded = false;
let pending = 0;   // rozpracované zápisy
let version = 0;   // zvýší se každým zápisem, aby starší načtení nepřepsalo novější stav
let editingId = null;
let formStore = '';
let categoryTouched = false; // skupinu ve formuláři vybral člověk
let toastTimer;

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
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* chybová stránka mimo JSON */ }
  if (!res.ok) throw new Error(body?.message === 'bad_code' ? 'bad_code' : `server ${res.status}`);
  return body;
}

function setOffline(on) { $('offline').hidden = !on; }

function errorText(err) {
  return err.message === 'offline' ? 'Není připojení, změna se neuložila.' : 'Změnu se nepodařilo uložit. Zkus to znovu.';
}

async function refresh() {
  if (!code || pending) return;
  const startedAt = version;
  const startedCode = code;
  try {
    const next = await rpc('get');
    if (startedAt !== version || startedCode !== code) return;
    setOffline(false);
    if (!loaded || JSON.stringify(next) !== JSON.stringify(state)) {
      state = next;
      loaded = true;
      render();
    }
  } catch (err) {
    if (startedCode !== code) return;
    if (err.message === 'bad_code') return logout('Kód už neplatí. Zadej ho prosím znovu.');
    setOffline(true);
    if (!loaded) render();
  }
}

// Změnu ukáže hned; když se neuloží, vrátí ji zpět.
async function mutate(name, args, apply, undo) {
  version++;
  pending++;
  apply();
  render();
  try {
    await rpc(name, args);
    setOffline(false);
    return true;
  } catch (err) {
    undo();
    render();
    if (err.message === 'offline') setOffline(true);
    toast(errorText(err));
    return false;
  } finally {
    version++;
    pending--;
    refresh();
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

function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4000);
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
  if (loaded && filter && !stores.includes(filter)) filter = null;
  renderFilters(stores);

  const visible = state.items.filter((i) => filter === null || i.store === filter);
  const open = visible.filter((i) => !i.done);
  const done = visible.filter((i) => i.done).sort((a, b) => (b.done_at || '').localeCompare(a.done_at || ''));
  const list = $('list');
  list.replaceChildren();

  if (!loaded) {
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
  const before = { done: item.done, done_at: item.done_at };
  const done = !item.done;
  mutate('set_done', { p_id: id, p_done: done },
    () => patch(id, { done, done_at: done ? new Date().toISOString() : null }),
    () => patch(id, before));
}

function patch(id, changes) {
  state.items = state.items.map((i) => (i.id === id ? { ...i, ...changes } : i));
}

function removeItems(ids) {
  const removed = state.items.filter((i) => ids.includes(i.id));
  return {
    apply: () => { state.items = state.items.filter((i) => !ids.includes(i.id)); },
    undo: () => { state.items = [...state.items, ...removed]; },
  };
}

function clearDone(ids) {
  if (!confirm(`Smazat koupené položky (${ids.length})?`)) return;
  const { apply, undo } = removeItems(ids);
  mutate('clear_done', { p_ids: ids }, apply, undo);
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

async function saveCategory(name, category) {
  const key = normalize(name);
  const before = state.categories;
  if (!before || !key || (before[key] || '') === category) return;
  const { [key]: _, ...rest } = before;
  await mutate('set_category', { p_name: key, p_category: category },
    () => { state.categories = category ? { ...rest, [key]: category } : rest; },
    () => { state.categories = before; });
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

async function submitItem(event) {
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
  const before = state.items.find((i) => i.id === item.id);
  const wasEditing = Boolean(editingId);
  const category = categoryTouched ? $('f-category').value : null;
  $('f-save').disabled = true;
  setStatus('item-status', 'Ukládám…');
  const ok = await mutate('save_item', {
    p_id: item.id, p_name: item.name, p_qty: item.qty, p_unit: item.unit,
    p_price: item.price, p_store: item.store, p_note: item.note,
  },
  () => { if (before) patch(item.id, item); else state.items = [...state.items, { ...item, done: false, done_at: null }]; },
  () => { if (before) patch(item.id, before); else state.items = state.items.filter((i) => i.id !== item.id); });
  if (ok && category !== null) await saveCategory(item.name, category);
  $('f-save').disabled = false;

  if (!ok) return setStatus('item-status', 'Neuloženo. Zkontroluj připojení a zkus to znovu.', true);
  if (wasEditing) return $('item-dialog').close();
  // Po přidání zůstane formulář otevřený, ať jde rychle psát další položky.
  $('f-name').value = '';
  $('f-qty').value = '1';
  $('f-unit').value = 'ks';
  $('f-price').value = '';
  $('f-note').value = '';
  updatePriceLabel();
  updateCategory(true);
  setStatus('item-status', `Přidáno: ${item.name}`);
  $('f-name').focus();
}

function deleteItem() {
  const item = state.items.find((i) => i.id === editingId);
  if (item && !confirm(`Smazat „${item.name}“?`)) return;
  $('item-dialog').close();
  if (!item) return;
  const { apply, undo } = removeItems([item.id]);
  mutate('delete_item', { p_id: item.id }, apply, undo);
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
  const before = state.stores;
  mutate('remove_store', { p_store: store },
    () => { state.stores = before.filter((s) => s !== store); },
    () => { state.stores = before; });
}

async function addStore(event) {
  event.preventDefault();
  const name = $('store-name').value.trim();
  if (!name) return;
  if (state.stores.some((s) => s.toLowerCase() === name.toLowerCase())) {
    return setStatus('settings-status', `${name} už v seznamu je.`, true);
  }
  const before = state.stores;
  const ok = await mutate('add_store', { p_store: name },
    () => { state.stores = [...before, name]; },
    () => { state.stores = before; });
  if (ok) $('store-name').value = '';
  setStatus('settings-status', ok ? `Přidáno: ${name}` : 'Obchod se neuložil.', !ok);
}

// ---------- přihlášení ----------

const cleanCode = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

function showApp() {
  $('login').hidden = true;
  $('app').hidden = false;
  render();
  refresh();
}

function logout(message = '') {
  localStorage.removeItem(CODE_KEY);
  code = '';
  loaded = false;
  version++;
  state = { stores: [], items: [] };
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
    state = data;
    loaded = true;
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
$('logout').onclick = () => { if (confirm('Odhlásit? Pro návrat budeš potřebovat tajný kód.')) logout(); };
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();

if (!CONFIG.url || !CONFIG.key) {
  $('login').hidden = false;
  $('login-form').hidden = true;
  $('login-text').textContent = 'Aplikace ještě není propojená s databází. Doplň údaje do config.js.';
} else {
  if (code) showApp(); else $('login').hidden = false;
  setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  window.addEventListener('online', refresh);
  window.addEventListener('offline', () => setOffline(true));
}
