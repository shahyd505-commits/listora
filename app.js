import { firebaseConfig, vapidKey } from './firebase-config.js';
import { initializeApp } from './vendor/firebase-app.js';
import { getAuth, signInAnonymously, onAuthStateChanged } from './vendor/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, collection, getDoc, setDoc, updateDoc, onSnapshot, writeBatch,
  arrayUnion, arrayRemove, deleteField, serverTimestamp
} from './vendor/firebase-firestore.js';
import { getMessaging, getToken, deleteToken, isSupported as pushSupported } from './vendor/firebase-messaging.js';

/* ================= helpers ================= */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} }
};
const ALPHA = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const newCode = () => { const a = new Uint32Array(10); crypto.getRandomValues(a); return [...a].map(n => ALPHA[n % ALPHA.length]).join(''); };
const cleanCode = s => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0');
const showCode = c => c ? c.slice(0, 5) + '-' + c.slice(5) : '';
const parsePrice = s => { const t = String(s ?? '').replace(/[^\d.,]/g, '').replace(',', '.'); if (!t) return null; const n = Math.round(parseFloat(t) * 100) / 100; return isFinite(n) && n >= 0 ? n : null; };
const qtyNum = s => { const m = String(s || '').match(/^\s*(\d+(?:[.,]\d+)?)/); const n = m ? parseFloat(m[1].replace(',', '.')) : 1; return n > 0 && n < 10000 ? n : 1; };
const lineTotal = i => (typeof i.price === 'number' ? i.price * qtyNum(i.qty) : 0);
const keyOf = n => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ');
const pid = n => 'p:' + keyOf(n).replace(/\//g, '|').slice(0, 120);
const fmtDate = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const fmtDateY = t => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const monthKey = t => { const d = new Date(t); return d.getFullYear() * 12 + d.getMonth(); };

const CATS = [
  ['Produce', '#3f9a5b', 'apple|banana|orange|lemon|lime|grape|berr|mango|melon|tomato|potato|onion|garlic|carrot|lettuce|spinach|cucumber|pepper|avocado|herb|coriander|ginger|fruit|veg|cabbage|broccoli|chil|pumpkin|coconut|papaya|salad'],
  ['Dairy & eggs', '#4a7fd1', 'milk|cheese|yogurt|yoghurt|butter|cream|egg|curd'],
  ['Meat & fish', '#c8453a', 'chicken|beef|mutton|lamb|fish|tuna|prawn|shrimp|meat|sausage|mince|salmon'],
  ['Bakery', '#c98a2b', 'bread|bun|roti|bagel|croissant|cake|tortilla|flour|muffin'],
  ['Pantry', '#8a6a4f', 'rice|pasta|spaghetti|noodle|oil|sugar|salt|spice|sauce|ketchup|bean|lentil|dhal|dal|cereal|oat|tea|coffee|honey|jam|vinegar|masala|curry'],
  ['Frozen', '#3aa3b8', 'frozen|ice cream|ice'],
  ['Drinks', '#7d5bc4', 'water|juice|soda|coke|drink|cola|milo'],
  ['Snacks', '#d4639a', 'chips|crisps|chocolate|biscuit|cookie|snack|nut|popcorn|candy'],
  ['Household', '#5d6b78', 'soap|detergent|tissue|toilet|paper|towel|bag|bin|cleaner|bleach|dish|sponge|foil|batter|bulb|softener'],
  ['Personal care', '#b5579b', 'shampoo|conditioner|toothpaste|toothbrush|deodorant|razor|lotion|pads|medicine|vitamin|plaster|sunscreen'],
  ['Other', '#8a8a8a', '']
];
const CATRE = CATS.map(c => c[2] ? new RegExp('\\b(' + c[2] + ')', 'i') : null);
const EXTRA_COLORS = ['#e07a2e', '#2e9e8f', '#9c5bd1', '#d1495b', '#5a8f29', '#3f6fb5'];
const aisles = () => {
  const custom = (house?.aisles || []).map((n, i) => [n, EXTRA_COLORS[i % EXTRA_COLORS.length], '']);
  return [...CATS.slice(0, -1), ...custom, CATS[CATS.length - 1]];
};
const guess = n => { const c = catalog.get(pid(n)); if (c?.cat) return c.cat; for (let i = 0; i < CATS.length; i++) if (CATRE[i] && CATRE[i].test(n)) return CATS[i][0]; return 'Other'; };

const CURRENCIES = ['MVR', 'Rf', '$', '₹', 'Rs', '€', '£', 'AED'];
const ACCENTS = [['tomato', '#e2412b', 'Tomato'], ['mango', '#d96a0b', 'Mango'], ['leaf', '#23794a', 'Leaf'], ['ocean', '#1d64c4', 'Ocean'], ['grape', '#7a3bbd', 'Grape'], ['charcoal', '#2b2b31', 'Charcoal']];

/* ================= state ================= */
let fs = null, fapp = null, pushActive = false, pushChecked = false, me = null, hid = store.get('listora-hid'), house = null;
let lists = [], items = [], trips = [], catalog = new Map();
let cur = store.get('listora-cur'), filter = 'all', q = '', pq = '', view = 'list';
let listsReady = false, rulesBroken = false, unsubs = [];
let prefs = { theme: 'auto', accent: 'tomato', sort: 'aisle', showPrices: true, notify: false, notifyTicks: true, textSize: 'medium' };
try { Object.assign(prefs, JSON.parse(store.get('listora-prefs') || '{}')); } catch {}
const savePrefs = () => { store.set('listora-prefs', JSON.stringify(prefs)); applyLook(); };
function applyLook() {
  const r = document.documentElement;
  if (prefs.theme === 'auto') delete r.dataset.theme; else r.dataset.theme = prefs.theme;
  r.style.zoom = ({ small: .86, medium: .93, large: 1 })[prefs.textSize] || .93;
  if (prefs.accent && prefs.accent !== 'tomato') r.dataset.accent = prefs.accent; else delete r.dataset.accent;
  const c = (ACCENTS.find(a => a[0] === prefs.accent) || ACCENTS[0])[1];
  document.querySelector('meta[name=theme-color]').setAttribute('content', c);
}
applyLook();

const sym = () => house?.currency || 'MVR';
const money = n => { const s = sym(); const v = (n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); return s.length > 1 ? `${s} ${v}` : s + v; };

/* ================= service worker ================= */
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(e => console.log('SW failed', e));

/* ================= people ================= */
const nameOf = id => house?.names?.[id] || '';
const partnerId = () => (house?.members || []).find(m => m !== me) || null;
const who = id => id === me ? 'You' : (nameOf(id) || 'Your partner');
const initials = id => { const n = nameOf(id); if (!n) return id === me ? 'Me' : '?'; return n.trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase(); };

/* ================= screens ================= */
function showStart(html) {
  document.querySelectorAll('.view').forEach(v => v.hidden = true);
  $('#startView').hidden = false; $('#dock').hidden = true; document.body.classList.remove('has-dock');
  $('#peopleBtn').hidden = true; $('#bellBtn').hidden = true; $('#listHead').hidden = true; $('#subHead').hidden = true; $('#title').textContent = 'Listora';
  $('#startCard').innerHTML = html;
}
function setView(v) {
  view = v; window.scrollTo(0, 0); render();
}

/* ================= render: shell ================= */
function render() {
  if (!house) return;
  $('#startView').hidden = true; $('#dock').hidden = false; document.body.classList.add('has-dock');
  $('#peopleBtn').hidden = false; $('#bellBtn').hidden = false;
  { const n = unreadCount(); $('#bellCount').hidden = !n; $('#bellCount').textContent = n > 9 ? '9+' : n; $('#bellBtn').setAttribute('aria-label', n ? `Notifications, ${n} new` : 'Notifications'); }
  document.querySelectorAll('.view').forEach(el => el.hidden = el.id !== 'view-' + view);
  document.querySelectorAll('#dock button').forEach(b => b.setAttribute('aria-current', b.dataset.view === view));
  const p = partnerId();
  $('#peopleBtn').innerHTML = `<span class="av me">${esc(initials(me))}</span>` + (p ? `<span class="av">${esc(initials(p))}</span>` : `<span class="av open">+</span>`);
  $('#listHead').hidden = view !== 'list';
  $('#subHead').hidden = view === 'list';
  $('#title').textContent = { list: 'Listora', prices: 'Prices', history: 'History', settings: 'Settings' }[view];
  $('#rulesNote').hidden = !rulesBroken;
  $('#net').hidden = navigator.onLine;
  // Don't redraw a section while someone is typing in it (the partner's changes would wipe the field).
  const typing = document.activeElement?.closest?.('#settings') && /INPUT|TEXTAREA/.test(document.activeElement.tagName);
  if (view === 'settings' && typing) return;
  ({ list: renderList, prices: renderPrices, history: renderHistory, settings: renderSettings })[view]();
}

/* ================= render: list ================= */
function rowHTML(i) {
  const meta = [i.note, (i.done && i.doneBy ? 'Got by ' + who(i.doneBy) : 'Added by ' + who(i.by))].filter(Boolean).map(esc).join(' · ');
  let amt = '';
  if (prefs.showPrices) {
    if (typeof i.price === 'number') {
      const n = qtyNum(i.qty), c = catalog.get(pid(i.name));
      let tr = '';
      if (c && typeof c.last === 'number' && c.last !== i.price) { const d = i.price - c.last; tr = `<small class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲' : '▼'} ${esc(money(Math.abs(d)))}</small>`; }
      amt = `<span class="amt">${esc(money(lineTotal(i)))}${n !== 1 ? `<small class="mute">${n} × ${esc(money(i.price))}</small>` : ''}${tr}</span>`;
    } else amt = `<span class="amt"><span class="nop">No price</span></span>`;
  }
  return `<div class="row ${i.done ? 'done' : ''}">
   <button class="tick" type="button" data-tick="${esc(i.id)}" aria-label="${i.done ? 'Put back on list' : 'Mark as got'}: ${esc(i.name)}"><span></span></button>
   <button class="body" type="button" data-edit="${esc(i.id)}"><div class="nm">${esc(i.name)}${i.qty ? `<span class="q">${esc(i.qty)}</span>` : ''}${i.urgent && !i.done ? '<span class="urg">Need soon</span>' : ''}</div><div class="meta">${meta}</div></button>
   ${amt}<span class="av sm ${i.by === me ? 'me' : ''}" title="${esc(who(i.by))}">${esc(initials(i.by))}</span>
  </div>`;
}
function renderList() {
  const el = $('#list');
  $('#tabs').innerHTML = lists.map(l => `<button class="tab" type="button" data-list="${esc(l.id)}" aria-current="${l.id === cur}">${esc(l.name)}</button>`).join('') + `<button class="tab new" type="button" id="newList">+ New list</button>`;
  $('#waiting').hidden = !!partnerId();
  if (listsReady && itemsReady && !awayShown) { const t = awaySummary(); awayShown = true; $('#away').hidden = !t; $('#awayTxt').textContent = t; if (!store.get(seenKey())) markSeen(); }
  $('#price').hidden = !prefs.showPrices; $('#sum').hidden = !prefs.showPrices;
  $('#add').style.gridTemplateColumns = prefs.showPrices ? '' : 'minmax(0,1fr) 80px auto';
  if (!listsReady) { $('#progtxt').textContent = 'Loading…'; return; }
  if (!lists.length) {
    $('#sum').hidden = true; $('#budgetRow').hidden = true; $('#progtxt').textContent = 'No lists yet'; $('#fill').style.width = '0';
    $('#add').hidden = true; $('.tools').hidden = true;
    el.innerHTML = `<div class="empty"><b>Start your first shared list</b>Pick one to begin, or make your own.<div class="starts">${['Groceries', 'Household', 'Pharmacy'].map(n => `<button type="button" class="ghost" data-start="${n}">${n}</button>`).join('')}<button type="button" class="pri" id="startOwn">Name my own</button></div></div>`;
    return;
  }
  $('#add').hidden = false; $('.tools').hidden = false;
  if (!lists.some(l => l.id === cur)) cur = lists[0].id;
  store.set('listora-cur', cur);
  $('#tabs').innerHTML = lists.map(l => `<button class="tab" type="button" data-list="${esc(l.id)}" aria-current="${l.id === cur}">${esc(l.name)}</button>`).join('') + `<button class="tab new" type="button" id="newList">+ New list</button>`;
  const list = lists.find(l => l.id === cur);
  const all = items.filter(i => i.list === cur);
  const got = all.filter(i => i.done);
  const total = all.reduce((s, i) => s + lineTotal(i), 0), inCart = got.reduce((s, i) => s + lineTotal(i), 0);
  $('#sumLeft').textContent = money(total - inCart); $('#sumCart').textContent = money(inCart); $('#sumAll').textContent = money(total);
  $('#fill').style.width = (all.length ? got.length / all.length * 100 : 0) + '%';
  const unpriced = all.filter(i => typeof i.price !== 'number').length;
  $('#progtxt').textContent = all.length ? `${got.length} of ${all.length} in the cart` + (prefs.showPrices && unpriced ? ` · ${unpriced} without price` : '') : 'Nothing on this list yet';
  const b = list?.budget;
  $('#budgetRow').hidden = !(prefs.showPrices && b > 0);
  if (b > 0) {
    $('#bfill').style.width = Math.min(100, total / b * 100) + '%';
    $('#budgetRow').classList.toggle('over', total > b);
    $('#budgetTxt').textContent = total > b ? `${money(total - b)} over the ${money(b)} budget` : `${money(b - total)} left of ${money(b)} budget`;
  }
  // chips
  const p = partnerId();
  const opts = [['all', 'Everything'], ['urgent', 'Need soon'], ['mine', 'Added by me']];
  if (p) opts.push(['partner', 'Added by ' + who(p)]);
  if (prefs.showPrices) opts.push(['noprice', 'No price']);
  if (!opts.some(o => o[0] === filter)) filter = 'all';
  $('#chips').innerHTML = opts.map(([k, l]) => `<button type="button" class="chip" data-f="${k}" aria-pressed="${k === filter}">${esc(l)}</button>`).join('');
  // rows
  const ql = q.trim().toLowerCase();
  const vis = all.filter(i => (!ql || (i.name + ' ' + (i.note || '')).toLowerCase().includes(ql))
    && (filter === 'all' || (filter === 'urgent' && i.urgent && !i.done) || (filter === 'mine' && i.by === me) || (filter === 'partner' && i.by === p) || (filter === 'noprice' && typeof i.price !== 'number')));
  const todo = vis.filter(i => !i.done), done = vis.filter(i => i.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  const sub = g => prefs.showPrices ? `<span class="r">${esc(money(g.reduce((s, i) => s + lineTotal(i), 0)))}</span>` : '';
  let h = '';
  if (prefs.sort === 'aisle') {
    const known = new Set(aisles().map(a => a[0]));
    for (const [c, col] of aisles()) {
      const g = todo.filter(i => (known.has(i.cat) ? i.cat : 'Other') === c).sort((a, b) => (b.urgent ? 1 : 0) - (a.urgent ? 1 : 0) || (a.at || 0) - (b.at || 0));
      if (g.length) h += `<h2><span class="dot" style="background:${col}"></span>${esc(c)} <span class="n">${g.length}</span>${sub(g)}</h2><div class="rows">${g.map(rowHTML).join('')}</div>`;
    }
  } else if (todo.length) {
    const g = [...todo].sort(prefs.sort === 'az' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => (b.at || 0) - (a.at || 0));
    h += `<h2>To buy <span class="n">${g.length}</span>${sub(g)}</h2><div class="rows">${g.map(rowHTML).join('')}</div>`;
  }
  if (!todo.length) h += `<div class="empty"><b>${all.length && !ql && filter === 'all' ? 'All done. Nice teamwork.' : ql || filter !== 'all' ? 'Nothing matches' : 'Add the first item above'}</b>${all.length ? '' : (p ? who(p) + ' will see it straight away.' : 'Invite your partner to share it.')}</div>`;
  if (done.length) h += `<div class="cart"><h2>In the cart <span class="n">${done.length}</span>${sub(done)}</h2><div class="acts2"><button type="button" class="pri" id="finish">Finish shopping</button></div></div><div class="rows">${done.map(rowHTML).join('')}</div>`;
  el.innerHTML = h;
  $('#known').innerHTML = [...catalog.values()].sort((a, b) => (b.n || 0) - (a.n || 0)).slice(0, 300).map(c => `<option value="${esc(c.name)}"></option>`).join('');
}

/* ================= render: prices ================= */
function spark(h) {
  if (!h || h.length < 2) return '';
  const ps = h.map(x => x.p), lo = Math.min(...ps), hi = Math.max(...ps), w = 64, ht = 24;
  const pts = ps.map((p, i) => `${(i / (ps.length - 1) * (w - 4) + 2).toFixed(1)},${(hi === lo ? ht / 2 : ht - 3 - (p - lo) / (hi - lo) * (ht - 6)).toFixed(1)}`);
  return `<svg class="spark" viewBox="0 0 ${w} ${ht}" aria-hidden="true"><path d="M${pts.join('L')}"/></svg>`;
}
function trend(c) {
  const h = c.history || []; if (h.length < 2) return '';
  const a = h[h.length - 2].p, b = h[h.length - 1].p; if (a === b || !a) return '<small class="mute">same as before</small>';
  const pc = Math.round((b - a) / a * 100);
  return `<small class="${b > a ? 'up' : 'down'}">${b > a ? '▲' : '▼'} ${Math.abs(pc)}%</small>`;
}
function renderPrices() {
  $('#subHead').textContent = 'Every price you pay is saved when you finish shopping.';
  const ql = pq.trim().toLowerCase();
  const all = [...catalog.values()].filter(c => typeof c.last === 'number');
  const vis = all.filter(c => !ql || c.name.toLowerCase().includes(ql)).sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
  if (rulesBroken) { $('#prices').innerHTML = `<div class="empty"><b>Prices need a quick setup</b>Update your Firebase rules in Settings to start saving price history.</div>`; return; }
  if (!all.length) { $('#prices').innerHTML = `<div class="empty"><b>No prices saved yet</b>Add prices to items, tick them into the cart, then tap Finish shopping. Each product's price history builds up here.</div>`; return; }
  const risers = all.filter(c => (c.history || []).length > 1 && c.history.at(-1).p > c.history.at(-2).p).length;
  $('#prices').innerHTML = `<div class="stats"><div class="stat"><b>${all.length}</b><span>products tracked</span></div><div class="stat"><b>${risers}</b><span>went up last time</span></div><div class="stat"><b>${all.reduce((s, c) => s + (c.history || []).length, 0)}</b><span>prices saved</span></div></div>
   <h2>Products <span class="n">${vis.length}</span></h2>
   <div class="rows">${vis.map(c => `<button type="button" class="lrow" data-prod="${esc(pid(c.name))}"><span class="grow"><span class="t">${esc(c.name)}</span><br><span class="meta">${esc(fmtDate(c.lastAt))}${c.lastStore ? ' · ' + esc(c.lastStore) : ''} · bought ${c.n || 1}×</span></span>${spark(c.history)}<span class="amt">${esc(money(c.last))}${trend(c)}</span></button>`).join('') || '<p class="empty">Nothing matches</p>'}</div>`;
}
function productDlg(key) {
  const c = catalog.get(key); if (!c) return;
  const h = c.history || [], ps = h.map(x => x.p), hi = Math.max(...ps, 0.01);
  const avg = ps.reduce((s, p) => s + p, 0) / (ps.length || 1);
  openDlg(`<h3>${esc(c.name)}</h3>
   <div class="stats" style="margin:0"><div class="stat"><b>${esc(money(c.last))}</b><span>last paid</span></div><div class="stat"><b>${esc(money(Math.min(...ps)))}</b><span>lowest</span></div><div class="stat"><b>${esc(money(Math.max(...ps)))}</b><span>highest</span></div></div>
   <p class="mute" style="margin:0">Average ${esc(money(avg))} over ${h.length} purchase${h.length > 1 ? 's' : ''}.</p>
   <h4>Price history</h4>
   <div class="hist">${h.slice().reverse().map(x => `<div><span>${esc(fmtDateY(x.at))}${x.s ? ` <span class="mute">· ${esc(x.s)}</span>` : ''}</span><span class="bar"><i style="width:${(x.p / hi * 100).toFixed(1)}%"></i></span><b>${esc(money(x.p))}</b></div>`).join('')}</div>
   <div class="acts"><button type="button" class="ghost danger" id="p-del">Forget</button><div><button type="button" class="ghost" id="p-close">Close</button><button class="pri">Add to list</button></div></div>`,
    () => { if (!cur) { toast('Make a list first'); return; } addItem(c.name, '', c.last); toast(`Added ${c.name} to ${lists.find(l => l.id === cur)?.name || 'the list'}`); },
    () => {
      $('#p-close').onclick = () => dlg.close();
      let armed = false;
      $('#p-del').onclick = () => { if (!armed) { armed = true; $('#p-del').textContent = 'Tap again to forget'; return; } dlg.close(); const keep = { ...c }; fire(deleteDocAt('catalog', key)); toast('Forgot ' + c.name, () => fire(setDoc(doc(fs, 'households', hid, 'catalog', key), keep))); };
    });
}

/* ================= render: history ================= */
function renderHistory() {
  $('#subHead').textContent = 'Every finished shopping trip, saved for both of you.';
  if (rulesBroken) { $('#history').innerHTML = `<div class="empty"><b>History needs a quick setup</b>Update your Firebase rules in Settings to start saving trips.</div>`; return; }
  if (!trips.length) { $('#history').innerHTML = `<div class="empty"><b>No trips yet</b>When you're done shopping, tap Finish shopping on your list. The trip, its items and total are saved here.</div>`; return; }
  const now = new Date(), mk = monthKey(now);
  const thisM = trips.filter(t => monthKey(t.at) === mk);
  const spentM = thisM.reduce((s, t) => s + (t.total || 0), 0);
  const avg = trips.reduce((s, t) => s + (t.total || 0), 0) / trips.length;
  const months = [];
  for (let k = mk - 5; k <= mk; k++) { const y = Math.floor(k / 12), m = k % 12; months.push({ k, label: new Date(y, m, 1).toLocaleDateString(undefined, { month: 'short' }), sum: trips.filter(t => monthKey(t.at) === k).reduce((s, t) => s + (t.total || 0), 0) }); }
  const mx = Math.max(...months.map(m => m.sum), 0.01);
  const sorted = [...trips].sort((a, b) => b.at - a.at);
  $('#history').innerHTML = `<div class="stats"><div class="stat"><b>${esc(money(spentM))}</b><span>spent this month</span></div><div class="stat"><b>${thisM.length}</b><span>trips this month</span></div><div class="stat"><b>${esc(money(avg))}</b><span>average trip</span></div></div>
   <h2>Last 6 months</h2>
   <div class="card months" style="margin:0">${months.map(m => `<div class="mrow"><span>${esc(m.label)}</span><span class="bar"><i style="width:${(m.sum / mx * 100).toFixed(1)}%"></i></span><b>${esc(money(m.sum))}</b></div>`).join('')}</div>
   <h2>Trips <span class="n">${trips.length}</span></h2>
   <div class="rows">${sorted.map(t => `<button type="button" class="lrow" data-trip="${esc(t.id)}"><span class="grow"><span class="t">${esc(fmtDateY(t.at))}${t.store ? ' · ' + esc(t.store) : ''}</span><br><span class="meta">${esc(t.listName || 'List')} · ${(n => n + (n === 1 ? ' item' : ' items'))(t.count || (t.items || []).length)} · ${esc(who(t.by))}</span></span><span class="amt">${esc(money(t.total))}</span></button>`).join('')}</div>`;
}
function tripDlg(id) {
  const t = trips.find(x => x.id === id); if (!t) return;
  const its = t.items || [];
  openDlg(`<h3>${esc(fmtDateY(t.at))}</h3>
   <p class="mute" style="margin:0">${t.store ? esc(t.store) + ' · ' : ''}${esc(t.listName || '')} · finished by ${esc(who(t.by))}</p>
   <div class="rows">${its.map(i => `<div class="row"><span class="body" style="cursor:default;padding-inline-start:10px"><span class="nm">${esc(i.name)}${i.qty ? `<span class="q">${esc(i.qty)}</span>` : ''}</span></span><span class="amt">${typeof i.price === 'number' ? esc(money(lineTotal(i))) : '<span class="nop">No price</span>'}</span></div>`).join('')}</div>
   <p style="margin:0;text-align:end;font-size:20px"><b>Total ${esc(money(t.total))}</b></p>
   <div class="acts"><button type="button" class="ghost danger" id="t-del">Delete</button><div><button type="button" class="ghost" id="t-close">Close</button><button class="pri">Shop again</button></div></div>`,
    () => {
      if (!cur) { toast('Make a list first'); return; }
      let n = 0;
      for (const i of its) if (!items.some(x => x.list === cur && !x.done && keyOf(x.name) === keyOf(i.name))) { addItem(i.name, i.qty, catalog.get(pid(i.name))?.last ?? i.price ?? null, true); n++; }
      view = 'list'; render(); toast(n ? `Added ${n} item${n > 1 ? 's' : ''} to your list` : 'Those are already on your list');
    },
    () => {
      $('#t-close').onclick = () => dlg.close();
      let armed = false;
      $('#t-del').onclick = () => { if (!armed) { armed = true; $('#t-del').textContent = 'Tap again to delete'; return; } dlg.close(); const keep = { ...t }; delete keep.id; fire(deleteDocAt('trips', id)); toast('Trip deleted', () => fire(setDoc(doc(fs, 'households', hid, 'trips', id), keep))); };
    });
}

/* ================= render: settings ================= */
let rulesText = '';
function renderSettings() {
  $('#subHead').textContent = 'Shared settings change for both of you. Look and sorting are just for this phone.';
  const p = partnerId();
  const cs = sym(), custom = !CURRENCIES.includes(cs);
  $('#settings').innerHTML = `
  ${rulesBroken ? `<div class="card" style="border-color:var(--sun)"><h3>One-time Firebase update</h3>
    <p>Price history and saved trips need updated rules. In the Firebase console, open <b>Firestore Database › Rules</b>, replace everything with the text below and tap <b>Publish</b>. Then reopen Listora.</p>
    <button type="button" class="pri" id="copyRules">Copy rules</button><pre class="rules" id="rulesPre">${esc(rulesText || 'Loading…')}</pre></div>` : ''}
  <div class="card"><h3>You and your partner</h3>
    <label class="field"><span>Your name</span><input id="s-name" value="${esc(nameOf(me))}" maxlength="30"></label>
    <p>${p ? `${esc(nameOf(p) || 'Your partner')} is connected. Everything syncs between your two phones.` : 'Your partner hasn\'t joined yet. Send them this code or the invite link.'}</p>
    <div class="code">${esc(showCode(hid))}</div>
    <button type="button" class="ghost" id="s-share">${p ? 'Share code again' : 'Share invite link'}</button>
    ${p ? `<button type="button" class="ghost danger" id="s-kick">Remove ${esc(nameOf(p) || 'partner')}</button>` : ''}
    <button type="button" class="ghost danger" id="s-leave">Leave this shared space</button>
  </div>
  <div class="card"><h3>Money <span class="mute" style="font-weight:400;font-size:14px">· shared</span></h3>
    <div class="field"><span>Currency</span><div class="seg" id="s-cur">${CURRENCIES.map(c => `<button type="button" data-cur="${esc(c)}" aria-pressed="${c === cs}">${esc(c)}</button>`).join('')}</div></div>
    <label class="field"><span>Or type your own</span><input id="s-curx" maxlength="6" value="${custom ? esc(cs) : ''}" placeholder="e.g. SGD"></label>
    <label class="chk"><input type="checkbox" id="s-prices" ${prefs.showPrices ? 'checked' : ''}>Show prices and totals on this phone</label>
  </div>
  <div class="card"><h3>Notifications</h3>
    <label class="chk"><input type="checkbox" id="s-notify" ${prefs.notify && notifPerm() === 'granted' ? 'checked' : ''}>Notify me when ${esc(p ? (nameOf(p) || 'my partner') : 'my partner')} changes a list</label>
    <label class="chk"><input type="checkbox" id="s-ticks" ${prefs.notifyTicks ? 'checked' : ''}>Include items ticked off in the shop</label>
    <p class="mute" style="font-size:14px">${notifPerm() === 'denied' ? 'Notifications are blocked for Listora. Turn them on in Chrome: ⋮ › Settings › Site settings › Notifications.' : notifPerm() === 'unsupported' ? 'This browser can\'t show notifications. Install Listora from Chrome to get them.' : (pushActive ? 'Push is on: this phone is notified even when Listora is closed.' : vapidKey ? 'Turn this on to get notified even when Listora is closed.' : 'You get a phone notification while Listora is open or was used recently.') + ' When you open the app, a summary shows what changed while you were away.'}</p>
    <button type="button" class="ghost" id="s-testnote">Send a test notification</button>
  </div>
  <div class="card"><h3>Look</h3>
    <div class="field"><span>Colour</span><div class="seg">${ACCENTS.map(([k, c, l]) => `<button type="button" class="sw" data-accent="${k}" style="background:${c}" aria-label="${l}" aria-pressed="${prefs.accent === k}"></button>`).join('')}</div></div>
    <div class="field"><span>Theme</span><div class="seg">${[['auto', 'Match phone'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => `<button type="button" data-theme-set="${k}" aria-pressed="${prefs.theme === k}">${l}</button>`).join('')}</div></div>
    <div class="field"><span>Text size</span><div class="seg">${[['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']].map(([k, l]) => `<button type="button" data-text-size="${k}" aria-pressed="${prefs.textSize === k}">${l}</button>`).join('')}</div></div>
    <div class="field"><span>Sort items</span><div class="seg">${[['aisle', 'By aisle'], ['new', 'Newest first'], ['az', 'A to Z']].map(([k, l]) => `<button type="button" data-sort="${k}" aria-pressed="${prefs.sort === k}">${l}</button>`).join('')}</div></div>
  </div>
  <div class="card"><h3>Your aisles <span class="mute" style="font-weight:400;font-size:14px">· shared</span></h3>
    <p class="mute">Add your own sections, like "Baby" or "Pet food". They appear after the built-in ones.</p>
    <div class="tags">${(house.aisles || []).map(a => `<span class="tag">${esc(a)}<button type="button" data-rm-aisle="${esc(a)}" aria-label="Remove ${esc(a)}">×</button></span>`).join('') || '<span class="mute">None yet</span>'}</div>
    <div class="two"><input id="s-aisle" maxlength="24" placeholder="New aisle"><button type="button" class="ghost" id="s-addaisle">Add aisle</button></div>
  </div>
  <div class="card"><h3>Your shops <span class="mute" style="font-weight:400;font-size:14px">· shared</span></h3>
    <p class="mute">Pick a shop when you finish shopping, so you can compare prices later.</p>
    <div class="tags">${(house.stores || []).map(a => `<span class="tag">${esc(a)}<button type="button" data-rm-store="${esc(a)}" aria-label="Remove ${esc(a)}">×</button></span>`).join('') || '<span class="mute">None yet</span>'}</div>
    <div class="two"><input id="s-store" maxlength="30" placeholder="New shop"><button type="button" class="ghost" id="s-addstore">Add shop</button></div>
  </div>
  <p class="foot">Listora · prices are saved when you tap Finish shopping</p>`;
  if (rulesBroken && !rulesText) fetch('firestore.rules').then(r => r.ok ? r.text() : '').then(t => { rulesText = t || 'Open firestore.rules in your GitHub repo.'; const pre = $('#rulesPre'); if (pre) pre.textContent = rulesText; }).catch(() => {});
  // wiring
  $('#s-name').onchange = e => { const n = e.target.value.trim().slice(0, 30); if (n && n !== nameOf(me)) { store.set('listora-name', n); fire(updateDoc(hRef(), { ['names.' + me]: n })); toast('Name saved'); } };
  $('#s-share').onclick = shareInvite;
  const arm = (btn, label, go) => { if (!btn) return; let a = false; btn.onclick = () => { if (!a) { a = true; btn.textContent = label; return; } go(); }; };
  arm($('#s-kick'), 'Tap again to remove them', () => fire(updateDoc(hRef(), { members: arrayRemove(p), ['names.' + p]: deleteField(), ['push.' + p]: deleteField(), ['pushPrefs.' + p]: deleteField() })));
  arm($('#s-leave'), 'Tap again. You will need the code to come back', () => { fire(updateDoc(doc(fs, 'households', hid), { members: arrayRemove(me), ['names.' + me]: deleteField(), ['push.' + me]: deleteField(), ['pushPrefs.' + me]: deleteField() })); store.set('listora-token', null); pushActive = false; leaveLocal(); });
  $('#s-curx').onchange = e => { const v = e.target.value.trim().slice(0, 6); if (v) fire(updateDoc(hRef(), { currency: v })); };
  $('#s-prices').onchange = e => { prefs.showPrices = e.target.checked; savePrefs(); };
  $('#s-notify').onchange = async e => {
    if (e.target.checked) { const ok = await askNotify(); prefs.notify = ok; if (!ok) e.target.checked = false; else await enablePush(); } else { prefs.notify = false; await disablePush(); }
    savePrefs(); render();
  };
  $('#s-ticks').onchange = e => { prefs.notifyTicks = e.target.checked; savePrefs(); if (pushActive) fire(updateDoc(hRef(), { ['pushPrefs.' + me]: { ticks: prefs.notifyTicks } })); };
  $('#s-testnote').onclick = async () => { if (await askNotify()) { prefs.notify = true; savePrefs(); notify('Listora', 'Notifications are working. You\'ll hear about your partner\'s changes.', true); render(); } else toast('Notifications are not allowed'); };
  const addTo = (field, input) => { const v = $(input).value.trim(); if (!v) return; if ((house[field] || []).some(x => x.toLowerCase() === v.toLowerCase())) { toast('Already there'); return; } fire(updateDoc(hRef(), { [field]: arrayUnion(v) })); $(input).value = ''; };
  $('#s-addaisle').onclick = () => addTo('aisles', '#s-aisle');
  $('#s-addstore').onclick = () => addTo('stores', '#s-store');
  $('#copyRules') && ($('#copyRules').onclick = async () => { try { await navigator.clipboard.writeText(rulesText); toast('Rules copied'); } catch { toast('Select the text and copy it'); } });
}

/* ================= toast + writes ================= */
let undoFn = null, tt = 0;
function toast(msg, fn) { $('#toastMsg').textContent = msg; undoFn = fn || null; $('#undo').hidden = !fn; $('#toast').hidden = false; clearTimeout(tt); tt = setTimeout(() => { $('#toast').hidden = true; undoFn = null; }, 6000); }
$('#undo').addEventListener('click', () => { const f = undoFn; undoFn = null; $('#toast').hidden = true; f && f(); });
const fail = e => { console.log('Listora write failed', e); toast(e?.code === 'permission-denied' ? (rulesBroken ? 'That needs the Firebase rules update in Settings.' : 'Not allowed. You may have been removed from this list space.') : 'Could not save that change.'); };
// Writes resolve only when the server confirms, so never wait on them: the screen updates from the local cache at once, also offline.
const fire = p => { p.catch(fail); };
const hRef = () => doc(fs, 'households', hid);
const itemRef = id => doc(fs, 'households', hid, 'items', id);
const listRef = id => doc(fs, 'households', hid, 'lists', id);
const deleteDocAt = (col, id) => { const b = writeBatch(fs); b.delete(doc(fs, 'households', hid, col, id)); return b.commit(); };
const strip = o => { const r = {}; for (const k in o) if (o[k] !== undefined && k !== 'id') r[k] = o[k]; return r; };

function addItem(name, qty, price, quiet) {
  fire(setDoc(itemRef(uid()), { list: cur, name, qty: qty || '', price: typeof price === 'number' ? price : null, cat: guess(name), note: '', urgent: false, done: false, by: me, at: Date.now() }));
}
function createList(name) {
  name = (name || '').trim().slice(0, 40); if (!name) return;
  const id = uid(); cur = id;
  fire(setDoc(listRef(id), { name, at: Date.now(), by: me }));
}
function delItems(arr, msg) {
  if (!arr.length) return;
  const b = writeBatch(fs); arr.forEach(i => b.delete(itemRef(i.id))); fire(b.commit());
  toast(msg, () => { const r = writeBatch(fs); arr.forEach(i => r.set(itemRef(i.id), strip(i))); fire(r.commit()); });
}

/* ================= dialogs ================= */
const dlg = $('#dlg'), df = $('#dform');
function openDlg(html, onSubmit, wire) {
  df.innerHTML = html;
  df.onsubmit = e => { e.preventDefault(); if (onSubmit() !== false) dlg.close(); };
  wire && wire();
  dlg.showModal();
}
function editItem(id) {
  const i = items.find(x => x.id === id); if (!i) return;
  const c = catalog.get(pid(i.name));
  const known = new Set(aisles().map(a => a[0]));
  openDlg(`<h3>Edit item</h3>
   <label>Item<input id="e-name" value="${esc(i.name)}" maxlength="80" required></label>
   <div class="two"><label>Quantity<input id="e-qty" value="${esc(i.qty || '')}" maxlength="20" placeholder="e.g. 2 or 1 kg"></label>
   <label>Price each<input id="e-price" value="${typeof i.price === 'number' ? i.price : ''}" inputmode="decimal" placeholder="${c?.last != null ? esc(c.last) : '0.00'}"></label></div>
   ${c?.last != null ? `<p class="mute" style="margin:0;font-size:14px">Last paid ${esc(money(c.last))} on ${esc(fmtDate(c.lastAt))}${c.lastStore ? ' at ' + esc(c.lastStore) : ''}. <button type="button" class="link" id="e-hist">Price history</button></p>` : ''}
   <label>Aisle<select id="e-cat">${aisles().map(a => `<option ${a[0] === (known.has(i.cat) ? i.cat : 'Other') ? 'selected' : ''}>${esc(a[0])}</option>`).join('')}</select></label>
   <label>Note<input id="e-note" value="${esc(i.note || '')}" maxlength="120" placeholder="Brand, size, where to find it"></label>
   <label class="chk"><input type="checkbox" id="e-urg" ${i.urgent ? 'checked' : ''}>Need it soon</label>
   <div class="acts"><button type="button" class="ghost danger" id="e-del">Delete</button><div><button type="button" class="ghost" id="e-cancel">Cancel</button><button class="pri">Save</button></div></div>`,
    () => {
      const name = $('#e-name').value.trim(); if (!name) return false;
      fire(updateDoc(itemRef(id), { name, qty: $('#e-qty').value.trim(), price: parsePrice($('#e-price').value), cat: $('#e-cat').value, note: $('#e-note').value.trim(), urgent: $('#e-urg').checked, editedBy: me, editedAt: Date.now() }));
    }, () => {
      $('#e-cancel').onclick = () => dlg.close();
      $('#e-del').onclick = () => { dlg.close(); delItems([i], 'Deleted ' + i.name); };
      $('#e-hist') && ($('#e-hist').onclick = () => { dlg.close(); productDlg(pid(i.name)); });
    });
}
function editList(id) {
  const l = lists.find(x => x.id === id); if (!l) return;
  const its = items.filter(i => i.list === id);
  openDlg(`<h3>List settings</h3>
   <label>Name<input id="l-name" value="${esc(l.name)}" maxlength="40" required></label>
   <label>Budget (${esc(sym())}, optional)<input id="l-budget" inputmode="decimal" value="${l.budget > 0 ? l.budget : ''}" placeholder="e.g. 500"></label>
   <div class="acts"><button type="button" class="ghost danger" id="l-del">Delete list</button><div><button type="button" class="ghost" id="l-cancel">Cancel</button><button class="pri">Save</button></div></div>`,
    () => { const name = $('#l-name').value.trim(); if (!name) return false; fire(updateDoc(listRef(id), { name, budget: parsePrice($('#l-budget').value) || null, editedBy: me, editedAt: Date.now() })); },
    () => {
      $('#l-cancel').onclick = () => dlg.close();
      let armed = false;
      $('#l-del').onclick = () => {
        if (!armed) { armed = true; $('#l-del').textContent = its.length ? `Tap again: deletes ${its.length} item${its.length > 1 ? 's' : ''} too` : 'Tap again to delete'; return; }
        dlg.close();
        const b = writeBatch(fs); its.forEach(i => b.delete(itemRef(i.id))); b.delete(listRef(id)); fire(b.commit());
        cur = null;
        toast('Deleted ' + l.name, () => { const r = writeBatch(fs); r.set(listRef(id), strip(l)); its.forEach(i => r.set(itemRef(i.id), strip(i))); fire(r.commit()); cur = id; });
      };
    });
}
function newList() {
  openDlg(`<h3>New list</h3><label>Name<input id="n-name" maxlength="40" placeholder="e.g. Weekend BBQ" required></label>
   <label>Budget (${esc(sym())}, optional)<input id="n-budget" inputmode="decimal" placeholder="e.g. 500"></label>
   <div class="acts"><div><button type="button" class="ghost" id="n-cancel">Cancel</button><button class="pri">Create</button></div></div>`,
    () => { const v = $('#n-name').value.trim(); if (!v) return false; const b = parsePrice($('#n-budget').value); createList(v); if (b) fire(updateDoc(listRef(cur), { budget: b })); },
    () => { $('#n-cancel').onclick = () => dlg.close(); });
}
function finishDlg() {
  const done = items.filter(i => i.list === cur && i.done); if (!done.length) return;
  const total = done.reduce((s, i) => s + lineTotal(i), 0);
  const unp = done.filter(i => typeof i.price !== 'number').length;
  const stores = house.stores || [];
  let pick = store.get('listora-store') || '';
  openDlg(`<h3>Finish shopping</h3>
   <p style="margin:0;font-size:28px;font-weight:800">${esc(money(total))}</p>
   <p class="mute" style="margin:0">${done.length} item${done.length > 1 ? 's' : ''} in the cart${unp ? ` · ${unp} without a price` : ''}</p>
   ${rulesBroken ? '<p class="note warn" style="margin:0">Saving trips needs the Firebase rules update in Settings. You can still clear the cart.</p>' : ''}
   <label>Shop (optional)<input id="f-store" list="f-stores" maxlength="30" value="${esc(pick)}" placeholder="Where did you shop?"></label>
   <datalist id="f-stores">${stores.map(s => `<option value="${esc(s)}"></option>`).join('')}</datalist>
   ${stores.length ? `<div class="seg">${stores.map(s => `<button type="button" data-pick="${esc(s)}" aria-pressed="${s === pick}">${esc(s)}</button>`).join('')}</div>` : ''}
   <div class="acts"><button type="button" class="ghost" id="f-clear">Clear without saving</button><div><button class="pri" ${rulesBroken ? 'disabled' : ''}>Save trip</button></div></div>`,
    () => {
      const s = $('#f-store').value.trim().slice(0, 30);
      store.set('listora-store', s);
      const at = Date.now(), list = lists.find(l => l.id === cur);
      const b = writeBatch(fs);
      b.set(doc(fs, 'households', hid, 'trips', uid()), { at, by: me, list: cur, listName: list?.name || '', store: s, total: Math.round(total * 100) / 100, count: done.length, items: done.map(i => ({ name: i.name, qty: i.qty || '', price: typeof i.price === 'number' ? i.price : null, cat: i.cat || 'Other' })) });
      const seen = new Set();
      for (const i of done) {
        const k = pid(i.name); if (seen.has(k)) continue; seen.add(k);
        const old = catalog.get(k) || {};
        const rec = { name: i.name, cat: i.cat || old.cat || 'Other', n: (old.n || 0) + 1, history: old.history || [] };
        if (typeof i.price === 'number') { rec.last = i.price; rec.lastAt = at; rec.lastStore = s; rec.history = [...rec.history, { p: i.price, at, s }].slice(-40); }
        else { if (old.last != null) { rec.last = old.last; rec.lastAt = old.lastAt; rec.lastStore = old.lastStore || ''; } }
        b.set(doc(fs, 'households', hid, 'catalog', k), rec);
      }
      done.forEach(i => b.delete(itemRef(i.id)));
      if (s && !stores.some(x => x.toLowerCase() === s.toLowerCase())) b.update(hRef(), { stores: arrayUnion(s) });
      fire(b.commit());
      toast(`Trip saved: ${money(total)}`);
    },
    () => {
      $('#f-clear').onclick = () => { dlg.close(); delItems(done, `Cleared ${done.length} item${done.length > 1 ? 's' : ''}`); };
      df.querySelectorAll('[data-pick]').forEach(btn => btn.onclick = () => { $('#f-store').value = btn.dataset.pick; df.querySelectorAll('[data-pick]').forEach(x => x.setAttribute('aria-pressed', x === btn)); });
    });
}
const inviteLink = () => location.origin + location.pathname + '#join-' + hid;
async function shareInvite() {
  const text = `Join our shared shopping list on Listora. Open this link, or enter code ${showCode(hid)}:`;
  try { if (navigator.share) { await navigator.share({ title: 'Listora', text, url: inviteLink() }); return; } } catch (e) { if (e?.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text + ' ' + inviteLink()); toast('Invite link copied'); } catch { toast('Code: ' + showCode(hid)); }
}

/* ================= notifications + what's new ================= */
const notifPerm = () => ('Notification' in window ? Notification.permission : 'unsupported');
async function askNotify() {
  if (!('Notification' in window)) return false;
  if (Notification.permission === 'granted') return true;
  try { return (await Notification.requestPermission()) === 'granted'; } catch { return false; }
}
async function notify(title, body, force) {
  if (!force && document.visibilityState === 'visible') { toast(body); return; }
  if (notifPerm() !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const opt = { body, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag: 'listora', renotify: true };
    if (reg) await reg.showNotification(title, opt); else new Notification(title, opt);
  } catch (e) { console.log('notify failed', e); }
}
// Real push (works when the app is closed): register this phone with Firebase Cloud Messaging.
async function enablePush() {
  try {
    if (!vapidKey || !(await pushSupported()) || !('serviceWorker' in navigator)) return false;
    const reg = await navigator.serviceWorker.ready;
    const token = await getToken(getMessaging(fapp), { vapidKey, serviceWorkerRegistration: reg });
    if (!token) return false;
    const old = store.get('listora-token');
    const upd = { ['push.' + me]: arrayUnion(token), ['pushPrefs.' + me]: { ticks: !!prefs.notifyTicks } };
    fire(updateDoc(hRef(), upd));
    if (old && old !== token) fire(updateDoc(hRef(), { ['push.' + me]: arrayRemove(old) }));
    store.set('listora-token', token); pushActive = true; return true;
  } catch (e) { console.log('push setup failed', e); return false; }
}
async function disablePush() {
  const t = store.get('listora-token'); pushActive = false;
  if (t && hid) fire(updateDoc(hRef(), { ['push.' + me]: arrayRemove(t) }));
  store.set('listora-token', null);
  try { await deleteToken(getMessaging(fapp)); } catch {}
}
let primed = {}, pending = [], pendTimer = 0;
const recent = t => typeof t === 'number' && Date.now() - t < 10 * 60 * 1000;
const listName = id => lists.find(l => l.id === id)?.name || 'a list';
// Collect the partner's changes from live updates, then send one grouped notification.
function watch(kind, s) {
  if (!primed[kind]) { if (!s.metadata.fromCache) primed[kind] = true; return; }
  if (s.metadata.hasPendingWrites) return;
  const p = partnerId(); if (!p || !prefs.notify && document.visibilityState !== 'visible') return;
  for (const ch of s.docChanges()) {
    const d = ch.doc.data();
    if (kind === 'items') {
      if (ch.type === 'added' && d.by === p && recent(d.at)) pending.push(['add', d.list, d.name]);
      else if (ch.type === 'modified' && d.done && d.doneBy === p && recent(d.doneAt)) { if (prefs.notifyTicks) pending.push(['tick', d.list, d.name]); }
      else if (ch.type === 'modified' && d.editedBy === p && recent(d.editedAt)) pending.push(['edit', d.list, d.name]);
    } else if (kind === 'lists') {
      if (ch.type === 'added' && d.by === p && recent(d.at)) pending.push(['newlist', ch.doc.id, d.name]);
      else if (ch.type === 'modified' && d.editedBy === p && recent(d.editedAt)) pending.push(['editlist', ch.doc.id, d.name]);
    } else if (kind === 'trips') {
      if (ch.type === 'added' && d.by === p && recent(d.at)) pending.push(['trip', d.list, `${money(d.total)}${d.store ? ' at ' + d.store : ''}`]);
    }
  }
  if (pending.length) { clearTimeout(pendTimer); pendTimer = setTimeout(flush, 2500); }
}
const joinNames = a => a.length <= 3 ? a.join(', ') : `${a.slice(0, 3).join(', ')} and ${a.length - 3} more`;
function summarize(evts) {
  const p = who(partnerId()), out = [], by = (k) => evts.filter(e => e[0] === k);
  const grp = (k, verb) => { const g = by(k); const lists = [...new Set(g.map(e => e[1]))]; for (const l of lists) { const n = g.filter(e => e[1] === l).map(e => e[2]); out.push(`${verb} ${joinNames(n)}${k === 'tick' ? ' from' : k === 'add' ? ' to' : ' on'} ${listName(l)}`); } };
  by('newlist').forEach(e => out.push(`created the list ${e[2]}`));
  grp('add', 'added'); grp('edit', 'changed'); grp('tick', 'got');
  by('editlist').forEach(e => out.push(`updated the list ${e[2]}`));
  by('trip').forEach(e => out.push(`finished shopping: ${e[2]}`));
  return out.length ? `${p} ${out.join('; ')}` : '';
}
function flush() {
  const evts = pending; pending = [];
  const body = summarize(evts); if (!body) return;
  if (document.visibilityState === 'visible') toast(body); else if (prefs.notify && !pushActive) notify('Listora', body);
}
// "While you were away" summary, from what the partner did since this phone last looked.
const seenKey = () => 'listora-seen-' + hid;
function awaySummary() {
  const p = partnerId(); const since = +store.get(seenKey()) || 0; if (!p || !since) return '';
  const evts = [];
  lists.forEach(l => { if (l.by === p && l.at > since) evts.push(['newlist', l.id, l.name]); });
  items.forEach(i => {
    if (i.by === p && i.at > since) evts.push(['add', i.list, i.name]);
    else if (i.done && i.doneBy === p && i.doneAt > since) evts.push(['tick', i.list, i.name]);
    else if (i.editedBy === p && i.editedAt > since) evts.push(['edit', i.list, i.name]);
  });
  trips.forEach(t => { if (t.by === p && t.at > since) evts.push(['trip', t.list, `${money(t.total)}${t.store ? ' at ' + t.store : ''}`]); });
  return summarize(evts);
}
const markSeen = () => { if (hid && house) store.set(seenKey(), String(Date.now())); };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') markSeen(); else { awayShown = false; render(); } });
let awayShown = false, itemsReady = false;

/* ================= notification panel ================= */
// Built from the shared data itself (who added, got, changed, created, finished), so it costs no extra storage.
function activity() {
  const ev = [];
  for (const i of items) {
    if (i.at) ev.push({ t: i.at, by: i.by, list: i.list, text: `added ${i.name}${i.qty ? ' (' + i.qty + ')' : ''} to ${listName(i.list)}` });
    if (i.done && i.doneAt) ev.push({ t: i.doneAt, by: i.doneBy, list: i.list, text: `got ${i.name}` });
    if (i.editedAt && i.editedAt - (i.at || 0) > 5000) ev.push({ t: i.editedAt, by: i.editedBy, list: i.list, text: `changed ${i.name}` });
  }
  for (const l of lists) {
    if (l.at) ev.push({ t: l.at, by: l.by, list: l.id, text: `created the list ${l.name}` });
    if (l.editedAt) ev.push({ t: l.editedAt, by: l.editedBy, list: l.id, text: `updated the list ${l.name}` });
  }
  for (const t of trips) ev.push({ t: t.at, by: t.by, trip: t.id, text: `finished shopping${t.store ? ' at ' + t.store : ''}: ${money(t.total)}, ${t.count || (t.items || []).length} items` });
  const cutoff = Date.now() - 30 * 864e5;
  return ev.filter(e => e.t > cutoff && e.by).sort((a, b) => b.t - a.t).slice(0, 80);
}
const readKey = () => 'listora-read-' + hid;
function unreadCount() {
  const p = partnerId(); if (!p) return 0;
  const since = +store.get(readKey()) || 0;
  if (!since) { store.set(readKey(), String(Date.now())); return 0; }
  return activity().filter(e => e.by === p && e.t > since).length;
}
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60); if (h < 24) return h + ' h ago';
  return new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
function dayLabel(t) {
  const d = new Date(t), n = new Date(); const k = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = (k(n) - k(d)) / 864e5;
  return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
}
function feedDlg() {
  const since = +store.get(readKey()) || 0, p = partnerId();
  const ev = activity(); let day = '', h = '';
  for (const [n, e] of ev.entries()) {
    const dl = dayLabel(e.t); if (dl !== day) { day = dl; h += `<h4 class="mute">${esc(dl)}</h4>`; }
    const isNew = e.by === p && e.t > since;
    h += `<button type="button" class="fe ${isNew ? 'new' : ''}" data-fe="${n}"><span class="av sm ${e.by === me ? 'me' : ''}">${esc(initials(e.by))}</span><span class="tx"><b>${esc(who(e.by))}</b> ${esc(e.text)}<small>${esc(ago(e.t))}</small></span>${isNew ? '<span class="dotn" aria-label="new"></span>' : ''}</button>`;
  }
  openDlg(`<h3>Notifications</h3>
   ${ev.length ? `<div class="feed">${h}</div>` : '<p class="mute" style="margin:0">Nothing yet. When either of you adds, gets or changes something, it shows up here.</p>'}
   <div class="acts"><div><button class="pri">Done</button></div></div>`, () => {}, () => {
    df.querySelectorAll('[data-fe]').forEach(b => b.onclick = () => {
      const e = ev[+b.dataset.fe]; dlg.close();
      if (e.trip) { view = 'history'; render(); tripDlg(e.trip); }
      else if (e.list && lists.some(l => l.id === e.list)) { cur = e.list; filter = 'all'; view = 'list'; render(); }
    });
  });
  store.set(readKey(), String(Date.now())); render();
}

/* ================= onboarding ================= */
function leaveLocal(msg) {
  unsubs.forEach(u => u()); unsubs = [];
  hid = null; house = null; pushChecked = false; itemsReady = false; awayShown = false; lists = []; items = []; trips = []; catalog = new Map(); listsReady = false; cur = null; view = 'list'; rulesBroken = false;
  store.set('listora-hid', null); store.set('listora-cur', null);
  onboarding(msg);
}
function onboarding(msg, code) {
  const saved = store.get('listora-name') || '';
  code = code || (location.hash.startsWith('#join-') ? cleanCode(location.hash.slice(6)) : '');
  showStart(`<h2>Shop together</h2>
   <p class="mute">One shared list for the two of you, with prices, totals and a history of every trip. Add something on your phone and it appears on theirs straight away.</p>
   ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
   <label class="field"><span>Your name</span><input id="o-name" value="${esc(saved)}" maxlength="30" placeholder="So your partner knows who added what" autocomplete="given-name"></label>
   ${code ? '' : `<button type="button" class="pri" id="o-new">Start a new shared list</button><div class="or mute" style="text-align:center;font-size:14px">or join your partner</div>`}
   <input id="o-code" class="code-in" value="${esc(showCode(code))}" placeholder="Partner's code, like ABCDE-FGH23" maxlength="11" autocomplete="off" autocapitalize="characters" aria-label="Partner's invite code">
   <button type="button" class="${code ? 'pri' : 'ghost'}" id="o-join">Join</button>
   <p class="err" id="o-err"></p>`);
  const err = t => { $('#o-err').textContent = t; };
  const nm = () => { const n = $('#o-name').value.trim().slice(0, 30); if (!n) { err('Add your name first.'); $('#o-name').focus(); return null; } store.set('listora-name', n); return n; };
  $('#o-new')?.addEventListener('click', async e => {
    const n = nm(); if (!n || !me) return; e.target.disabled = true; err('');
    const c = newCode();
    try { await setDoc(doc(fs, 'households', c), { members: [me], names: { [me]: n }, currency: 'MVR', createdAt: serverTimestamp() }); enter(c); }
    catch (x) { console.log(x); e.target.disabled = false; err(navigator.onLine ? 'Could not create it. Try again.' : 'You need to be online to start.'); }
  });
  $('#o-join').addEventListener('click', async e => {
    const n = nm(); if (!n || !me) return;
    const c = cleanCode($('#o-code').value);
    if (c.length !== 10) { err('The code has 10 letters and numbers.'); return; }
    e.target.disabled = true; err('');
    try {
      const s = await getDoc(doc(fs, 'households', c));
      if (!s.exists()) throw { code: 'not-found' };
      if (!(s.data().members || []).includes(me)) await updateDoc(doc(fs, 'households', c), { members: arrayUnion(me), ['names.' + me]: n });
      enter(c);
    } catch (x) { console.log(x); e.target.disabled = false; err(!navigator.onLine ? 'You need to be online to join.' : 'That code didn\'t work. Check it, or the list may already have two people.'); }
  });
}
function enter(code) {
  hid = code; store.set('listora-hid', code);
  if (location.hash) history.replaceState(null, '', location.pathname);
  subscribe();
}

/* ================= live data ================= */
function subscribe() {
  unsubs.forEach(u => u()); unsubs = []; primed = {};
  showStart('<p class="mute">Opening your lists…</p>');
  const denied = e => { console.log(e); if (e?.code === 'permission-denied') leaveLocal('You are no longer part of that shared list. Join again with a code, or start a new one.'); };
  const optional = e => { console.log(e); if (e?.code === 'permission-denied') { rulesBroken = true; render(); } };
  unsubs.push(onSnapshot(hRef(), s => {
    if (!s.exists()) { if (!s.metadata.fromCache) leaveLocal('That shared list no longer exists.'); return; }
    house = s.data();
    if (!pushChecked && prefs.notify && notifPerm() === 'granted' && (house.members || []).includes(me)) { pushChecked = true; enablePush(); }
    if (!(house.members || []).includes(me) && !s.metadata.fromCache) { leaveLocal('You were removed from that shared list.'); return; }
    render();
  }, denied));
  unsubs.push(onSnapshot(collection(fs, 'households', hid, 'lists'), s => {
    lists = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.at || 0) - (b.at || 0));
    watch('lists', s);
    if (lists.length || !s.metadata.fromCache) listsReady = true;
    render();
  }, denied));
  unsubs.push(onSnapshot(collection(fs, 'households', hid, 'items'), s => { items = s.docs.map(d => ({ id: d.id, ...d.data() })); if (!s.metadata.fromCache) itemsReady = true; watch('items', s); render(); }, denied));
  unsubs.push(onSnapshot(collection(fs, 'households', hid, 'catalog'), s => { catalog = new Map(s.docs.map(d => [d.id, d.data()])); rulesBroken = false; render(); }, optional));
  unsubs.push(onSnapshot(collection(fs, 'households', hid, 'trips'), s => { trips = s.docs.map(d => ({ id: d.id, ...d.data() })); watch('trips', s); render(); }, optional));
}

/* ================= events ================= */
let priceTouched = false;
$('#price').addEventListener('input', () => { priceTouched = true; });
$('#name').addEventListener('input', () => {
  const c = catalog.get(pid($('#name').value));
  if (c && c.last != null && prefs.showPrices) {
    $('#hint').hidden = false; $('#hint').textContent = `Last paid ${money(c.last)} on ${fmtDate(c.lastAt)}${c.lastStore ? ' at ' + c.lastStore : ''}`;
    if (!priceTouched) $('#price').value = c.last;
  } else { $('#hint').hidden = true; if (!priceTouched) $('#price').value = ''; }
});
$('#add').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('#name').value.trim(); if (!name || !cur) return;
  const qty = $('#qty').value.trim(), price = parsePrice($('#price').value);
  $('#name').value = ''; $('#qty').value = ''; $('#price').value = ''; $('#hint').hidden = true; priceTouched = false; $('#name').focus();
  if (items.some(i => i.list === cur && !i.done && keyOf(i.name) === keyOf(name))) { toast(name + ' is already on the list'); return; }
  addItem(name, qty, price);
});
$('#q').addEventListener('input', e => { q = e.target.value; render(); });
$('#pq').addEventListener('input', e => { pq = e.target.value; render(); });
$('#peopleBtn').addEventListener('click', () => setView('settings'));
$('#bellBtn').addEventListener('click', () => feedDlg());
document.addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t || !house) return;
  if (t.dataset.view) return setView(t.dataset.view);
  if (t.dataset.list) { if (t.dataset.list === cur) editList(cur); else { cur = t.dataset.list; filter = 'all'; render(); } return; }
  if (t.id === 'newList' || t.id === 'startOwn') return newList();
  if (t.id === 'inviteNow') return shareInvite();
  if (t.id === 'awayOk') { $('#away').hidden = true; markSeen(); return; }
  if (t.id === 'finish') return finishDlg();
  if (t.dataset.start) return createList(t.dataset.start);
  if (t.dataset.f) { filter = t.dataset.f; render(); return; }
  if (t.dataset.edit) return editItem(t.dataset.edit);
  if (t.dataset.prod) return productDlg(t.dataset.prod);
  if (t.dataset.trip) return tripDlg(t.dataset.trip);
  if (t.dataset.cur) { fire(updateDoc(hRef(), { currency: t.dataset.cur })); return; }
  if (t.dataset.accent) { prefs.accent = t.dataset.accent; savePrefs(); render(); return; }
  if (t.dataset.themeSet) { prefs.theme = t.dataset.themeSet; savePrefs(); render(); return; }
  if (t.dataset.textSize) { prefs.textSize = t.dataset.textSize; savePrefs(); render(); return; }
  if (t.dataset.sort) { prefs.sort = t.dataset.sort; savePrefs(); render(); return; }
  if (t.dataset.rmAisle) { fire(updateDoc(hRef(), { aisles: arrayRemove(t.dataset.rmAisle) })); return; }
  if (t.dataset.rmStore) { fire(updateDoc(hRef(), { stores: arrayRemove(t.dataset.rmStore) })); return; }
  if (t.dataset.tick) {
    const i = items.find(x => x.id === t.dataset.tick); if (!i) return;
    fire(updateDoc(itemRef(i.id), !i.done ? { done: true, doneBy: me, doneAt: Date.now() } : { done: false, doneBy: null, doneAt: null }));
  }
});
addEventListener('online', render); addEventListener('offline', render);

/* ================= boot ================= */
if (!firebaseConfig || !firebaseConfig.apiKey) {
  showStart(`<h2>Almost ready</h2><p>Listora needs its free Firebase database connected before it can sync. Add your Firebase settings to <code>firebase-config.js</code>. The README explains how.</p>`);
} else {
  try {
    const app = initializeApp(firebaseConfig); fapp = app;
    fs = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
    const auth = getAuth(app);
    onAuthStateChanged(auth, u => {
      if (!u) { signInAnonymously(auth).catch(e => { console.log(e); showStart(`<h2>Can't connect</h2><p>${navigator.onLine ? 'Sign-in failed. Check that Anonymous sign-in is turned on in Firebase.' : 'Connect to the internet the first time you open Listora.'}</p>`); }); return; }
      if (me === u.uid) return;
      me = u.uid;
      const code = location.hash.startsWith('#join-') ? cleanCode(location.hash.slice(6)) : '';
      if (hid && (!code || code === hid)) subscribe(); else onboarding('', code);
    });
  } catch (e) {
    console.log(e);
    showStart(`<h2>Something went wrong</h2><p>Listora couldn't start. Check the settings in firebase-config.js.</p>`);
  }
}
