import { firebaseConfig } from './firebase-config.js';
import { initializeApp } from './vendor/firebase-app.js';
import { getAuth, signInAnonymously, onAuthStateChanged } from './vendor/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, collection, getDoc, setDoc, updateDoc, onSnapshot, writeBatch,
  arrayUnion, arrayRemove, deleteField, serverTimestamp
} from './vendor/firebase-firestore.js';

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} }
};
// Invite codes: 10 characters, no look-alikes (0/O, 1/I/L).
const ALPHA = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const newCode = () => { const a = new Uint32Array(10); crypto.getRandomValues(a); return [...a].map(n => ALPHA[n % ALPHA.length]).join(''); };
const cleanCode = s => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[O]/g, '0');
const showCode = c => c ? c.slice(0, 5) + '-' + c.slice(5) : '';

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
const guess = n => { for (let i = 0; i < CATS.length; i++) if (CATRE[i] && CATRE[i].test(n)) return CATS[i][0]; return 'Other'; };

/* ---------- state ---------- */
let fs = null, me = null, hid = store.get('listora-hid'), house = null;
let lists = [], items = [], cur = store.get('listora-cur'), filter = 'all', q = '';
let listsReady = false, unsubs = [];

/* ---------- service worker ---------- */
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(e => console.log('SW failed', e));
}

/* ---------- views ---------- */
function showStart(html) {
  $('#appView').hidden = true; $('#startView').hidden = false;
  $('#settingsBtn').hidden = true; $('#tabs').innerHTML = ''; $('#progRow').hidden = true;
  $('#startCard').innerHTML = html;
}
function showApp() {
  $('#appView').hidden = false; $('#startView').hidden = true;
  $('#settingsBtn').hidden = false; $('#progRow').hidden = false;
}

/* ---------- people ---------- */
const names = () => house?.names || {};
const nameOf = id => names()[id] || '';
const partnerId = () => (house?.members || []).find(m => m !== me) || null;
const who = id => id === me ? 'You' : (nameOf(id) || 'Your partner');
const initials = id => { const n = nameOf(id); if (!n) return id === me ? 'Me' : '?'; return n.trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase(); };

/* ---------- render ---------- */
function renderHeader() {
  $('#tabs').innerHTML = lists.map(l => `<button class="tab" type="button" data-list="${esc(l.id)}" aria-current="${l.id === cur}">${esc(l.name)}</button>`).join('')
    + `<button class="tab new" type="button" id="newList">+ New list</button>`;
  const p = partnerId();
  $('#settingsBtn').innerHTML = `<span class="av me">${esc(initials(me))}</span>` + (p ? `<span class="av">${esc(initials(p))}</span>` : `<span class="av empty">+</span>`);
  $('#waiting').hidden = !!p;
}
function renderChips() {
  const p = partnerId();
  const opts = [['all', 'Everything'], ['urgent', 'Need soon'], ['mine', 'Added by me']];
  if (p) opts.push(['partner', 'Added by ' + who(p)]);
  if (!opts.some(o => o[0] === filter)) filter = 'all';
  $('#chips').innerHTML = opts.map(([k, l]) => `<button type="button" class="chip" data-f="${k}" aria-pressed="${k === filter}">${esc(l)}</button>`).join('');
}
function rowHTML(i) {
  const meta = [i.note, (i.done && i.doneBy ? 'Got by ' + who(i.doneBy) : 'Added by ' + who(i.by))].filter(Boolean).map(esc).join(' · ');
  return `<div class="row ${i.done ? 'done' : ''}">
   <button class="tick" type="button" data-tick="${esc(i.id)}" aria-label="${i.done ? 'Put back on list' : 'Mark as got'}: ${esc(i.name)}"><span></span></button>
   <button class="body" type="button" data-edit="${esc(i.id)}"><div class="nm">${esc(i.name)}${i.qty ? `<span class="q">${esc(i.qty)}</span>` : ''}${i.urgent && !i.done ? '<span class="urg">Need soon</span>' : ''}</div><div class="meta">${meta}</div></button>
   <span class="av sm ${i.by === me ? 'me' : ''}" title="${esc(who(i.by))}">${esc(initials(i.by))}</span>
  </div>`;
}
function render() {
  if (!house) return;
  showApp();
  if (!listsReady) { renderHeader(); $('#progtxt').textContent = 'Loading…'; return; }
  const el = $('#list');
  if (!lists.length) {
    renderHeader();
    $('#progtxt').textContent = 'No lists yet'; $('#fill').style.width = '0'; $('#chips').innerHTML = '';
    $('#add').hidden = true; $('.tools').hidden = true;
    el.innerHTML = `<div class="empty"><b>Start your first shared list</b>Pick one to begin, or make your own.<div class="starts">${['Groceries', 'Household', 'Pharmacy'].map(n => `<button type="button" class="ghost" data-start="${n}">${n}</button>`).join('')}<button type="button" class="pri" id="startOwn">Name my own</button></div></div>`;
    return;
  }
  $('#add').hidden = false; $('.tools').hidden = false;
  if (!lists.some(l => l.id === cur)) cur = lists[0].id;
  store.set('listora-cur', cur);
  renderHeader(); renderChips();
  const all = items.filter(i => i.list === cur);
  const got = all.filter(i => i.done).length;
  $('#fill').style.width = (all.length ? got / all.length * 100 : 0) + '%';
  $('#progtxt').textContent = all.length ? `${got} of ${all.length} in the cart` : 'Nothing on this list yet';
  const ql = q.trim().toLowerCase(), p = partnerId();
  const vis = all.filter(i => (!ql || (i.name + ' ' + (i.note || '')).toLowerCase().includes(ql))
    && (filter === 'all' || (filter === 'urgent' && i.urgent && !i.done) || (filter === 'mine' && i.by === me) || (filter === 'partner' && i.by === p)));
  const todo = vis.filter(i => !i.done), done = vis.filter(i => i.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  let h = '';
  for (const [c, col] of CATS) {
    const g = todo.filter(i => (i.cat || 'Other') === c).sort((a, b) => (b.urgent ? 1 : 0) - (a.urgent ? 1 : 0) || (a.at || 0) - (b.at || 0));
    if (!g.length) continue;
    h += `<h2><span class="dot" style="background:${col}"></span>${esc(c)} <span class="n">${g.length}</span></h2><div class="rows">${g.map(rowHTML).join('')}</div>`;
  }
  if (!todo.length) h += `<div class="empty"><b>${all.length && !ql && filter === 'all' ? 'All done. Nice teamwork.' : ql || filter !== 'all' ? 'Nothing matches' : 'Add the first item above'}</b>${all.length ? '' : (p ? who(p) + ' will see it straight away.' : 'Invite your partner to share it.')}</div>`;
  if (done.length) h += `<div class="cart"><h2>In the cart <span class="n">${done.length}</span></h2><button type="button" class="ghost" id="clearCart">Clear cart</button></div><div class="rows">${done.map(rowHTML).join('')}</div>`;
  el.innerHTML = h;
}

/* ---------- toast + undo ---------- */
let undoFn = null, tt = 0;
function toast(msg, fn) { $('#toastMsg').textContent = msg; undoFn = fn || null; $('#undo').hidden = !fn; $('#toast').hidden = false; clearTimeout(tt); tt = setTimeout(() => { $('#toast').hidden = true; undoFn = null; }, 6000); }
$('#undo').addEventListener('click', () => { const f = undoFn; undoFn = null; $('#toast').hidden = true; f && f(); });
const fail = e => { console.log('Listora write failed', e); toast(e?.code === 'permission-denied' ? 'Not allowed. You may have been removed from this list space.' : 'Could not save that change.'); };
// Writes resolve only once the server confirms, so never wait on them: the screen updates from the local cache at once, also offline.
const fire = p => { p.catch(fail); };

/* ---------- data paths ---------- */
const hRef = () => doc(fs, 'households', hid);
const itemRef = id => doc(fs, 'households', hid, 'items', id);
const listRef = id => doc(fs, 'households', hid, 'lists', id);
const strip = o => { const r = {}; for (const k in o) if (o[k] !== undefined && k !== 'id') r[k] = o[k]; return r; };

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

/* ---------- dialogs ---------- */
const dlg = $('#dlg'), df = $('#dform');
function openDlg(html, onSubmit, wire) {
  df.innerHTML = html;
  df.onsubmit = e => { e.preventDefault(); if (onSubmit() !== false) dlg.close(); };
  wire && wire();
  dlg.showModal();
}
function editItem(id) {
  const i = items.find(x => x.id === id); if (!i) return;
  openDlg(`<h3>Edit item</h3>
   <label>Item<input id="e-name" value="${esc(i.name)}" maxlength="80" required></label>
   <label>Quantity<input id="e-qty" value="${esc(i.qty || '')}" maxlength="20" placeholder="e.g. 2, 1 kg, a big one"></label>
   <label>Aisle<select id="e-cat">${CATS.map(c => `<option ${c[0] === (i.cat || 'Other') ? 'selected' : ''}>${esc(c[0])}</option>`).join('')}</select></label>
   <label>Note<input id="e-note" value="${esc(i.note || '')}" maxlength="120" placeholder="Brand, size, where to find it"></label>
   <label class="chk"><input type="checkbox" id="e-urg" ${i.urgent ? 'checked' : ''}>Need it soon</label>
   <div class="acts"><button type="button" class="ghost danger" id="e-del">Delete</button><div><button type="button" class="ghost" id="e-cancel">Cancel</button><button class="pri">Save</button></div></div>`,
    () => {
      const name = $('#e-name').value.trim(); if (!name) return false;
      fire(updateDoc(itemRef(id), { name, qty: $('#e-qty').value.trim(), cat: $('#e-cat').value, note: $('#e-note').value.trim(), urgent: $('#e-urg').checked }));
    }, () => {
      $('#e-cancel').onclick = () => dlg.close();
      $('#e-del').onclick = () => { dlg.close(); delItems([i], 'Deleted ' + i.name); };
    });
}
function editList(id) {
  const l = lists.find(x => x.id === id); if (!l) return;
  const its = items.filter(i => i.list === id);
  openDlg(`<h3>List settings</h3>
   <label>Name<input id="l-name" value="${esc(l.name)}" maxlength="40" required></label>
   <div class="acts"><button type="button" class="ghost danger" id="l-del">Delete list</button><div><button type="button" class="ghost" id="l-cancel">Cancel</button><button class="pri">Save</button></div></div>`,
    () => { const name = $('#l-name').value.trim(); if (!name) return false; fire(updateDoc(listRef(id), { name })); },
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
   <div class="acts"><div><button type="button" class="ghost" id="n-cancel">Cancel</button><button class="pri">Create</button></div></div>`,
    () => { const v = $('#n-name').value.trim(); if (!v) return false; createList(v); },
    () => { $('#n-cancel').onclick = () => dlg.close(); });
}
const inviteLink = () => location.origin + location.pathname + '#join-' + hid;
async function shareInvite() {
  const text = `Join our shared shopping list on Listora. Open this link, or enter code ${showCode(hid)}:`;
  try { if (navigator.share) { await navigator.share({ title: 'Listora', text, url: inviteLink() }); return; } } catch (e) { if (e?.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text + ' ' + inviteLink()); toast('Invite link copied'); } catch { toast('Code: ' + showCode(hid)); }
}
function settings() {
  const p = partnerId();
  openDlg(`<h3>Settings</h3>
   <label>Your name<input id="s-name" value="${esc(nameOf(me))}" maxlength="30" required></label>
   <h4>${p ? 'Your partner' : 'Invite your partner'}</h4>
   ${p ? `<p style="margin:0">${esc(nameOf(p) || 'Your partner')} is connected. Everything syncs between your two phones.</p>`
       : `<p style="margin:0">Send them this code or the invite link. They open Listora, tap Join and enter it.</p>`}
   <div class="code">${esc(showCode(hid))}</div>
   <button type="button" class="ghost" id="s-share">${p ? 'Share code again' : 'Share invite link'}</button>
   ${p ? `<button type="button" class="ghost danger" id="s-kick">Remove ${esc(nameOf(p) || 'partner')}</button>` : ''}
   <button type="button" class="ghost danger" id="s-leave">Leave this shared space</button>
   <div class="acts"><div><button type="button" class="ghost" id="s-cancel">Close</button><button class="pri">Save</button></div></div>`,
    () => { const n = $('#s-name').value.trim().slice(0, 30); if (!n) return false; if (n !== nameOf(me)) { store.set('listora-name', n); fire(updateDoc(hRef(), { ['names.' + me]: n })); } },
    () => {
      $('#s-cancel').onclick = () => dlg.close();
      $('#s-share').onclick = shareInvite;
      const arm = (btn, label, go) => { let a = false; btn.onclick = () => { if (!a) { a = true; btn.textContent = label; return; } dlg.close(); go(); }; };
      if (p) arm($('#s-kick'), 'Tap again to remove them', () => fire(updateDoc(hRef(), { members: arrayRemove(p), ['names.' + p]: deleteField() })));
      arm($('#s-leave'), 'Tap again. You will need the code to come back', () => {
        const old = hid;
        fire(updateDoc(doc(fs, 'households', old), { members: arrayRemove(me), ['names.' + me]: deleteField() }));
        leaveLocal();
      });
    });
}

/* ---------- onboarding ---------- */
function leaveLocal(msg) {
  unsubs.forEach(u => u()); unsubs = [];
  hid = null; house = null; lists = []; items = []; listsReady = false; cur = null;
  store.set('listora-hid', null); store.set('listora-cur', null);
  onboarding(msg);
}
function onboarding(msg, code) {
  const saved = store.get('listora-name') || '';
  code = code || (location.hash.startsWith('#join-') ? cleanCode(location.hash.slice(6)) : '');
  showStart(`<h2>Shop together</h2>
   <p class="mute">One shared list for the two of you. Add something on your phone and it appears on theirs straight away.</p>
   ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
   <label class="mute" style="display:grid;gap:4px">Your name<input id="o-name" value="${esc(saved)}" maxlength="30" placeholder="So your partner knows who added what" autocomplete="given-name"></label>
   ${code ? '' : `<button type="button" class="pri" id="o-new">Start a new shared list</button><div class="or">or join your partner</div>`}
   <input id="o-code" class="code-in" value="${esc(showCode(code))}" placeholder="Partner's code, like ABCDE-FGH23" maxlength="11" autocomplete="off" autocapitalize="characters" aria-label="Partner's invite code">
   <button type="button" class="${code ? 'pri' : 'ghost'}" id="o-join">Join</button>
   <p class="err" id="o-err"></p>`);
  const err = t => { $('#o-err').textContent = t; };
  const nm = () => { const n = $('#o-name').value.trim().slice(0, 30); if (!n) { err('Add your name first.'); $('#o-name').focus(); return null; } store.set('listora-name', n); return n; };
  $('#o-new')?.addEventListener('click', async e => {
    const n = nm(); if (!n || !me) return; e.target.disabled = true; err('');
    const c = newCode();
    try {
      await setDoc(doc(fs, 'households', c), { members: [me], names: { [me]: n }, createdAt: serverTimestamp() });
      enter(c);
    } catch (x) { console.log(x); e.target.disabled = false; err(navigator.onLine ? 'Could not create it. Try again.' : 'You need to be online to start.'); }
  });
  $('#o-join').addEventListener('click', async e => {
    const n = nm(); if (!n || !me) return;
    const c = cleanCode($('#o-code').value);
    if (c.length !== 10) { err('The code has 10 letters and numbers.'); return; }
    e.target.disabled = true; err('');
    try {
      const s = await getDoc(doc(fs, 'households', c));
      if (!s.exists()) throw { code: 'not-found' };
      const d = s.data();
      if (!(d.members || []).includes(me)) {
        await updateDoc(doc(fs, 'households', c), { members: arrayUnion(me), ['names.' + me]: n });
      }
      enter(c);
    } catch (x) {
      console.log(x); e.target.disabled = false;
      err(!navigator.onLine ? 'You need to be online to join.' : 'That code didn\'t work. Check it, or the list may already have two people.');
    }
  });
}
function enter(code) {
  hid = code; store.set('listora-hid', code);
  if (location.hash) history.replaceState(null, '', location.pathname);
  subscribe();
}

/* ---------- live data ---------- */
function subscribe() {
  unsubs.forEach(u => u()); unsubs = [];
  showStart('<p class="mute">Opening your lists…</p>');
  const denied = e => { console.log(e); if (e?.code === 'permission-denied') leaveLocal('You are no longer part of that shared list. Join again with a code, or start a new one.'); };
  unsubs.push(onSnapshot(hRef(), s => {
    if (!s.exists()) { if (!s.metadata.fromCache) leaveLocal('That shared list no longer exists.'); return; }
    house = s.data();
    if (!(house.members || []).includes(me) && !s.metadata.fromCache) { leaveLocal('You were removed from that shared list.'); return; }
    render();
  }, denied));
  unsubs.push(onSnapshot(collection(fs, 'households', hid, 'lists'), s => {
    lists = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.at || 0) - (b.at || 0));
    if (lists.length || !s.metadata.fromCache) listsReady = true;
    render();
  }, denied));
  unsubs.push(onSnapshot(collection(fs, 'households', hid, 'items'), s => {
    items = s.docs.map(d => ({ id: d.id, ...d.data() }));
    render();
  }, denied));
}

/* ---------- events ---------- */
$('#add').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('#name').value.trim(); if (!name || !cur) return;
  const qty = $('#qty').value.trim();
  $('#name').value = ''; $('#qty').value = ''; $('#name').focus();
  if (items.some(i => i.list === cur && !i.done && i.name.toLowerCase() === name.toLowerCase())) { toast(name + ' is already on the list'); return; }
  fire(setDoc(itemRef(uid()), { list: cur, name, qty, cat: guess(name), note: '', urgent: false, done: false, by: me, at: Date.now() }));
});
$('#q').addEventListener('input', e => { q = e.target.value; render(); });
$('#settingsBtn').addEventListener('click', settings);
document.addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t || !house) return;
  if (t.dataset.list) { if (t.dataset.list === cur) editList(cur); else { cur = t.dataset.list; filter = 'all'; render(); } return; }
  if (t.id === 'newList' || t.id === 'startOwn') return newList();
  if (t.id === 'inviteNow') return shareInvite();
  if (t.dataset.start) return createList(t.dataset.start);
  if (t.dataset.f) { filter = t.dataset.f; render(); return; }
  if (t.dataset.edit) return editItem(t.dataset.edit);
  if (t.dataset.tick) {
    const i = items.find(x => x.id === t.dataset.tick); if (!i) return;
    fire(updateDoc(itemRef(i.id), !i.done ? { done: true, doneBy: me, doneAt: Date.now() } : { done: false, doneBy: null, doneAt: null }));
    return;
  }
  if (t.id === 'clearCart') { const d = items.filter(i => i.list === cur && i.done); delItems(d, `Cleared ${d.length} item${d.length > 1 ? 's' : ''}`); }
});
const netState = () => { $('#net').hidden = navigator.onLine; };
addEventListener('online', netState); addEventListener('offline', netState); netState();

/* ---------- boot ---------- */
if (!firebaseConfig || !firebaseConfig.apiKey) {
  showStart(`<h2>Almost ready</h2><p>Listora needs its free Firebase database connected before it can sync. Add your Firebase settings to <code>firebase-config.js</code>. The README explains how.</p>`);
} else {
  try {
    const app = initializeApp(firebaseConfig);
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
