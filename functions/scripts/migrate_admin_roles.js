/**
 * One-off migration, step 1 of making a missing admin role fail closed.
 *
 * Today an admins/{uid} doc WITHOUT a `role` field is treated as 'director'
 * (full access) by firestore.rules, the Cloud Functions and the admin panel.
 * This script finds those role-less admin docs and (with --apply) writes
 * role: 'director' on them, so nothing changes for anyone today but the
 * implicit default can later be removed safely.
 *
 * Run from the functions/ folder (credentials as for the other scripts):
 *   DRY RUN (default, lists role-less admins, writes nothing):
 *     node scripts/migrate_admin_roles.js
 *   APPLY:
 *     node scripts/migrate_admin_roles.js --apply
 *
 * REVIEW the dry-run list first. If someone on it should NOT be a director,
 * set their role by hand in the console (director, hr, finance, marketing,
 * support) before applying. Only `role` and `roleMigratedAt` are written.
 * Re-running is safe. Step 2 (later, separate change): remove the
 * `|| 'director'` defaults in firestore.rules, functions/index.js and
 * mednu-admin/js/app.js together, then deploy rules + functions + hosting.
 */
const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');

const APPLY = process.argv.includes('--apply');
const VALID = ['director', 'hr', 'finance', 'marketing', 'support'];

(function init() {
  const keyPath = path.join(__dirname, '..', 'service-account.json');
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && fs.existsSync(keyPath)) {
    admin.initializeApp({ credential: admin.credential.cert(require(keyPath)) });
  } else {
    admin.initializeApp();
  }
})();

(async () => {
  const db = admin.firestore();
  const snap = await db.collection('admins').get();
  const missing = [];
  const invalid = [];
  snap.forEach((d) => {
    const role = d.get('role');
    if (role === undefined || role === null || role === '') missing.push(d);
    else if (!VALID.includes(role)) invalid.push({ id: d.id, role });
  });
  console.log(`admins total: ${snap.size}; without role: ${missing.length}; unknown role value: ${invalid.length}`);
  missing.forEach((d) => console.log(`  no role -> would set 'director': ${d.id} ${d.get('email') || ''}`));
  invalid.forEach((x) => console.log(`  UNKNOWN role '${x.role}' on ${x.id} (fix by hand; not touched)`));
  if (!APPLY) { console.log('Dry run only. Re-run with --apply to write.'); return; }
  for (const d of missing) {
    await d.ref.update({ role: 'director', roleMigratedAt: admin.firestore.FieldValue.serverTimestamp() });
  }
  console.log(`Applied to ${missing.length} admin doc(s).`);
})().catch((e) => { console.error(e); process.exit(1); });
