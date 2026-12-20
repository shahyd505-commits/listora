// Listora push notifications.
// When one partner changes a list, send a push notification to the other partner's phones.
const functions = require('firebase-functions/v1');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');
initializeApp();
const db = getFirestore();

const money = (h, n) => {
  const s = h.currency || 'MVR';
  const v = Number(n || 0).toFixed(2);
  return s.length > 1 ? `${s} ${v}` : s + v;
};

async function send(hid, actor, build, kind) {
  if (!actor) return;
  const snap = await db.doc(`households/${hid}`).get();
  const h = snap.data();
  if (!h || !(h.members || []).includes(actor)) return;
  const who = (h.names && h.names[actor]) || 'Your partner';
  const listName = async id => {
    if (!id) return 'a list';
    const l = await db.doc(`households/${hid}/lists/${id}`).get();
    return (l.exists && l.data().name) || 'a list';
  };
  const body = await build({ who, h, listName });
  if (!body) return;
  for (const m of (h.members || []).filter(x => x !== actor)) {
    const prefs = (h.pushPrefs && h.pushPrefs[m]) || {};
    if (kind === 'tick' && prefs.ticks === false) continue;
    const tokens = (h.push && h.push[m]) || [];
    if (!tokens.length) continue;
    const res = await getMessaging().sendEachForMulticast({
      tokens,
      data: { title: 'Listora', body, kind },
      webpush: { headers: { Urgency: 'high', TTL: '86400' } }
    });
    // Forget tokens for phones that uninstalled or turned notifications off.
    const dead = [];
    res.responses.forEach((r, i) => {
      const code = r.error && r.error.code;
      if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') dead.push(tokens[i]);
    });
    functions.logger.info('push sent', { ok: res.successCount, failed: res.failureCount, errors: res.responses.filter(r => r.error).map(r => r.error.code) });
    if (dead.length) await snap.ref.update({ [`push.${m}`]: FieldValue.arrayRemove(...dead) });
  }
}

exports.itemChanged = functions.region('asia-southeast1').firestore.document('households/{hid}/items/{id}').onWrite(async (ch, ctx) => {
  const before = ch.before.exists ? ch.before.data() : null;
  const after = ch.after.exists ? ch.after.data() : null;
  const hid = ctx.params.hid;
  if (!after) return; // deletions (clearing the cart) don't notify
  if (!before) {
    return send(hid, after.by, async ({ who, listName }) => `${who} added ${after.name}${after.qty ? ' (' + after.qty + ')' : ''} to ${await listName(after.list)}`, 'add');
  }
  if (after.done && !before.done) {
    return send(hid, after.doneBy, async ({ who }) => `${who} got ${after.name}`, 'tick');
  }
  if (after.editedAt && after.editedAt !== before.editedAt) {
    return send(hid, after.editedBy, async ({ who }) => `${who} changed ${after.name}`, 'edit');
  }
});

exports.listChanged = functions.region('asia-southeast1').firestore.document('households/{hid}/lists/{id}').onWrite(async (ch, ctx) => {
  const before = ch.before.exists ? ch.before.data() : null;
  const after = ch.after.exists ? ch.after.data() : null;
  if (!after) return;
  if (!before) return send(ctx.params.hid, after.by, async ({ who }) => `${who} created the list ${after.name}`, 'list');
  if (after.editedAt && after.editedAt !== before.editedAt) return send(ctx.params.hid, after.editedBy, async ({ who }) => `${who} updated the list ${after.name}`, 'list');
});

exports.tripSaved = functions.region('asia-southeast1').firestore.document('households/{hid}/trips/{id}').onCreate(async (snap, ctx) => {
  const t = snap.data();
  return send(ctx.params.hid, t.by, async ({ who, h }) => `${who} finished shopping${t.store ? ' at ' + t.store : ''}: ${money(h, t.total)}`, 'trip');
});
