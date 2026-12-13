// ============================================
//   MEDNU ADMIN — MAIN APP LOGIC
//   Fetches real data from Firebase Firestore
// ============================================

// â”€â”€ Security: HTML escaping to prevent XSS â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// ALWAYS call escHtml() before inserting Firestore data into innerHTML.
// Only http(s) URLs may become an href: user-supplied document URLs could otherwise
// carry a javascript: scheme that runs in the admin origin when clicked.
function safeUrl(u) {
  const t = String(u == null ? '' : u).trim();
  return /^https?:\/\//i.test(t) ? t : '#';
}

function escHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

// ── Verification documents: legacy URL OR Storage path ──────────────────────
// New uploads store only the Storage PATH (a tokenised download URL in a
// world-readable profile doc would bypass Storage rules). Legacy entries still
// hold an http(s) URL. docRefOf() normalises both shapes (a bare string, or a
// partner map {url?, storagePath?, ...}) to one string: the URL for legacy
// entries, else the path. '' means "no file".
function docRefOf(d) {
  if (!d) return '';
  if (typeof d === 'string') return d.trim();
  if (typeof d === 'object') {
    const u = String(d.url == null ? '' : d.url).trim();
    if (/^https?:\/\//i.test(u)) return u;
    return String(d.storagePath == null ? '' : d.storagePath).trim();
  }
  return '';
}
function hasDocFile(d) { return docRefOf(d) !== ''; }
// Attribute string for an <a> that views a document (already escaped).
function docLinkAttrs(d) {
  const ref = docRefOf(d);
  if (/^https?:\/\//i.test(ref)) {
    return 'href="' + escHtml(safeUrl(ref)) + '" target="_blank" rel="noopener"';
  }
  return 'href="#" onclick="openStoredDocument(' + escJsAttr(ref) + '); return false;"';
}
// Resolves a fresh download URL through the authenticated SDK (needs Storage
// read permission: admin/owner only) and opens it. The tab is opened
// synchronously so popup blockers allow it, then pointed at the URL.
async function openStoredDocument(path) {
  const p = String(path || '');
  if (!p || p.includes('..') || p.includes('://') || p.startsWith('/')) {
    showToast('Could not open document');
    return;
  }
  let w = null;
  try { w = window.open('about:blank', '_blank'); if (w) w.opener = null; } catch (_) { w = null; }
  try {
    const url = await storage.ref(p).getDownloadURL();
    if (w) w.location.href = url; else window.open(url, '_blank', 'noopener');
  } catch (err) {
    try { if (w) w.close(); } catch (_) {}
    console.error('openStoredDocument:', err);
    showToast('Could not open document: ' + ((err && err.message) || 'unknown error'));
  }
}

// â”€â”€ Rate-limit guard (prevents double-clicking approve/reject) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Safe JS string literal for use INSIDE a double-quoted inline handler attribute:
//   onclick="fn(${escJsAttr(userText)})"   (no surrounding quotes in the template)
// JSON.stringify yields a valid, fully escaped JS string literal; U+2028/2029 and < > &
// are unicode-escaped; escHtml then makes it attribute-safe and the HTML parser decodes it back
// to the exact literal before the JS runs.
function escJsAttr(str) {
  const lit = JSON.stringify(String(str == null ? '' : str))
    .replace(/[<>&\u2028\u2029]/g, c => '\x5cu' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return escHtml(lit);
}

// Cost guard: the Refunds list (plain list, no derived totals) shows only the latest N.
// Settlement totals use a separate listener and are NOT limited.
const REFUNDS_LIST_LIMIT = 500;

const _actionCooldowns = new Set();
function withCooldown(key, fn) {
  if (_actionCooldowns.has(key)) return;
  _actionCooldowns.add(key);
  fn();
  setTimeout(() => _actionCooldowns.delete(key), 3000);
}

// â”€â”€ Global unhandled rejection logger â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Central, never-throwing client error reporter. There is no client-writable log
// collection in firestore.rules (audit_logs / whatsapp_logs are write:false), so
// errors go to console.error as a structured payload plus a throttled toast.
let _errReportBusy = false;
let _errToastAt = 0;
let _errReportCount = 0;
function reportClientError(kind, detail) {
  if (_errReportBusy) return;          // re-entrancy guard: can never loop
  _errReportBusy = true;
  try {
    if (++_errReportCount > 50) return; // hard cap per page load
    const d = detail || {};
    const payload = {
      app: 'mednu-admin', kind: String(kind),
      message: String((d.message != null ? d.message : d) || '').slice(0, 500),
      source: d.source ? String(d.source).slice(0, 200) : undefined,
      line: d.line, col: d.col,
      stack: d.stack ? String(d.stack).slice(0, 1500) : undefined,
      page: String(location.pathname + location.hash).slice(0, 120),
      at: new Date().toISOString(),
    };
    console.error('[MedNU Admin] client error', payload);
    const now = Date.now();
    if (now - _errToastAt > 5000) {       // at most one toast per 5s
      _errToastAt = now;
      try { showToast('Something went wrong. Please retry or reload the page.'); } catch (_) {}
    }
  } catch (_) { /* swallow: the handler must never throw */ }
  finally { _errReportBusy = false; }
}
window.addEventListener('error', ev => {
  try {
    // Resource load failures (img/script) bubble here too; ignore them, only report script errors.
    if (ev && ev.target && ev.target !== window) return;
    const err = ev && ev.error;
    reportClientError('window.onerror', {
      message: (ev && ev.message) || (err && err.message),
      source: ev && ev.filename, line: ev && ev.lineno, col: ev && ev.colno,
      stack: err && err.stack,
    });
  } catch (_) {}
});
window.addEventListener('unhandledrejection', event => {
  console.error('[MedNU Admin] Unhandled promise rejection:', event.reason);
  try {
    const r = event.reason;
    reportClientError('unhandledrejection', { message: r && r.message ? r.message : r, stack: r && r.stack });
  } catch (_) {}
});

// â”€â”€ Admin role verification â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Returns the admin's `role` field from admins/{uid}, or null if the account
// isn't an admin at all. An admin doc with no `role` field set is treated as
// 'director' (full access) so existing accounts keep working until someone
// assigns them a narrower role.
async function verifyAdminRole(uid) {
  try {
    const adminDoc = await db.collection('admins').doc(uid).get();
    if (!adminDoc.exists) return null;
    return adminDoc.data().role || 'director';
  } catch (e) {
    return null;
  }
}

// â”€â”€ Profile-based access control â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// NOTE: this only hides nav/tabs/action buttons in the UI. It is not a
// security boundary by itself -- a signed-in account can still call Firestore
// directly from devtools unless matching Firestore Security Rules restrict
// reads/writes for each role server-side (not present in this repo).
let currentAdminRole = 'director';

// Each list is the `data-tab` values a role may open. The sidebar headings
// (Main / Partner Accounts / Finance / Support / Marketing / Quality Assessment /
// Miscellaneous) are purely visual — access is decided per tab, so a profile
// can open a whole heading or just single subheadings of it.
// `null` = every tab (Director).
const _ACCT_TABS = [
  'acct-doctors', 'acct-nurses', 'acct-lab', 'acct-pharmacy', 'acct-ambulance', 'acct-physio',
  'acct-dietician', 'acct-hospitals', 'acct-care-assistants', 'acct-equipment', 'acct-counsellors',
];
const _FINANCE_TABS   = ['revenue', 'wallet', 'settlements', 'coupons', 'refunds', 'referrals', 'reports', 'bill-discounts'];
const _SUPPORT_TABS   = ['patients', 'appointments', 'calls', 'tickets', 'operation-logs', 'requests', 'order-tracking', 'ambulance-tracking', 'minor-requests'];
const _MARKETING_TABS = ['campaigns', 'banners', 'broadcast', 'web-ads'];
const _QUALITY_TABS   = ['feedback', 'operation-logs', 'quality-reports', 'quality-analytics', 'reviews'];
// Miscellaneous minus "Prescriptions and Reports" + "Health Data" (clinical
// data HR must not see) and "Deletion Requests" (Director only).
const _MISC_HR_TABS   = ['health-articles', 'medicines', 'services', 'nutrition', 'caregivers', 'care-assistants', 'hospitals', 'ambulances', 'equipmentVendors'];

const ROLE_TAB_ACCESS = {
  director:  null,
  // HR: everything except Main, "Prescriptions and Reports" and "Health Data".
  hr:        ['home', ..._ACCT_TABS, ..._FINANCE_TABS, ..._SUPPORT_TABS, ..._MARKETING_TABS, ..._QUALITY_TABS, ..._MISC_HR_TABS],
  // Finance: the Finance heading only.
  finance:   ['home', ..._FINANCE_TABS],
  // Support: the Support heading + Feedback.
  support:   ['home', ..._SUPPORT_TABS, 'feedback'],
  // Marketing: the Marketing heading + Health Articles + Feedback.
  marketing: ['home', ..._MARKETING_TABS, 'coupons', 'health-articles', 'feedback'],
};

const ROLE_LABELS = {
  director:  { name: 'Director',  tag: 'Full access to every section',                           icon: 'ti-crown' },
  hr:        { name: 'HR',        tag: 'Partner accounts, finance, support, marketing & quality', icon: 'ti-users-group' },
  finance:   { name: 'Finance',   tag: 'Revenue, settlements, refunds and financial reports',     icon: 'ti-coin-rupee' },
  support:   { name: 'Support',   tag: 'Patients, tickets, tracking and feedback',                icon: 'ti-headset' },
  marketing: { name: 'Marketing', tag: 'Campaigns, banners, broadcasts, articles and feedback',   icon: 'ti-speakerphone' },
};

function isDirector() { return currentAdminRole === 'director'; }
// Money actions (approve/hold/pay settlements, refunds, settlement batch, manual
// reminders, settlement frequency) are Director/Finance only on the server.
// HR can still VIEW those tabs; the action controls are hidden for them.
function canMoveMoney() { return currentAdminRole === 'director' || currentAdminRole === 'finance'; }
const VIEW_ONLY_HTML = '<span style="color:var(--text-muted,#888);font-size:12px;">View only</span>';

function canAccessTab(tab) {
  // The Director already has the full Overview — "My Dashboard" is for the other profiles.
  if (tab === 'home' && isDirector()) return false;
  const allowed = ROLE_TAB_ACCESS[currentAdminRole];
  if (allowed === null) return true;      // director
  if (!allowed) return false;             // unrecognized role: default-deny
  return allowed.includes(tab);
}

// Only Directors can approve/reject doctors, specialization requests, or
// partner (ambulance/caregiver/pharmacy/lab) registrations, even for roles
// like HR that can otherwise view the Partner Accounts tab.
function canApproveRegistrations() { return isDirector(); }

function applyRoleNavVisibility() {
  document.querySelectorAll('.nav-item[data-tab]').forEach(item => {
    item.style.display = canAccessTab(item.dataset.tab) ? '' : 'none';
  });
  document.querySelectorAll('.nav-section-label').forEach(label => {
    let sib = label.nextElementSibling;
    let anyVisible = false;
    while (sib && !sib.classList.contains('nav-section-label')) {
      if (sib.classList.contains('nav-item') && sib.style.display !== 'none') anyVisible = true;
      sib = sib.nextElementSibling;
    }
    label.style.display = anyVisible ? '' : 'none';
  });
}

// Everyone but the Director lands on the profile-specific "My Dashboard"
// instead of the platform-wide Overview.
function firstAccessibleTab() {
  const items = Array.from(document.querySelectorAll('.nav-item[data-tab]'))
    .filter(el => canAccessTab(el.dataset.tab));
  const item = items.find(el => el.dataset.tab === 'home') || items[0];
  return item ? { tab: item.dataset.tab, title: item.dataset.title } : null;
}

// ---- AUTH GUARD ----
auth.onAuthStateChanged(async user => {
  if (user) {
    // Verify the signed-in user is actually an admin, and which profile they hold
    const role = await verifyAdminRole(user.uid);
    if (!role) {
      showToast('Access denied: not an admin account.');
      await auth.signOut();
      return;
    }
    currentAdminRole = role;
    document.getElementById('login-page').style.display = 'none';
    document.getElementById('app').style.display = 'flex';
    applyRoleNavVisibility();
    initDashboard();
    if (typeof onPanelReady === 'function') onPanelReady();
    initAdminPushNotifications();
    if (!canAccessTab('overview')) {
      const landing = firstAccessibleTab();
      if (landing) switchTab(landing.tab, landing.title);
    }
  } else {
    currentAdminRole = 'director';
    document.getElementById('login-page').style.display = 'flex';
    document.getElementById('app').style.display = 'none';
  }
});

// ---- LOGIN ----
document.getElementById('login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const email = document.getElementById('email').value;
  const pass  = document.getElementById('password').value;
  const err   = document.getElementById('login-error');
  err.style.display = 'none';
  try {
    await auth.signInWithEmailAndPassword(email, pass);
  } catch (ex) {
    err.textContent = 'Invalid email or password.';
    err.style.display = 'block';
  }
});

// ---- LOGOUT ----
document.getElementById('logout-btn').addEventListener('click', () => auth.signOut());

// ---- NAV ----
document.querySelectorAll('.nav-item[data-tab]').forEach(item => {
  item.addEventListener('click', () => {
    switchTab(item.dataset.tab, item.dataset.title, item);
    if (window.innerWidth <= 768 && typeof closeSidebar === 'function') closeSidebar();
  });
});

// ---- COLLAPSIBLE NAV SECTIONS ----
// Deliberately independent of applyRoleNavVisibility()'s item.style.display
// logic above: collapse state is expressed as a `.nav-collapsed` class with
// `display: none !important` in CSS, so a collapsed-but-role-visible item and
// a role-hidden-but-expanded item both resolve correctly without the two
// mechanisms needing to know about each other or run in any particular order.
const NAV_COLLAPSE_STORAGE_KEY = 'mednuAdminCollapsedNavSections';

function _walkNavSectionItems(labelEl, fn) {
  let sib = labelEl.nextElementSibling;
  while (sib && !sib.classList.contains('nav-section-label')) {
    if (sib.classList.contains('nav-item')) fn(sib);
    sib = sib.nextElementSibling;
  }
}

function toggleNavSection(labelEl) {
  const collapsed = labelEl.classList.toggle('collapsed');
  _walkNavSectionItems(labelEl, item => item.classList.toggle('nav-collapsed', collapsed));
  try {
    const stored = JSON.parse(localStorage.getItem(NAV_COLLAPSE_STORAGE_KEY) || '[]');
    const section = labelEl.dataset.section;
    const next = collapsed
      ? [...new Set([...stored, section])]
      : stored.filter(s => s !== section);
    localStorage.setItem(NAV_COLLAPSE_STORAGE_KEY, JSON.stringify(next));
  } catch (e) { /* localStorage unavailable — collapse still works this session */ }
}

function restoreNavCollapseState() {
  let stored = [];
  try { stored = JSON.parse(localStorage.getItem(NAV_COLLAPSE_STORAGE_KEY) || '[]'); } catch (e) { return; }
  document.querySelectorAll('.nav-section-label[data-section]').forEach(label => {
    if (!stored.includes(label.dataset.section)) return;
    label.classList.add('collapsed');
    _walkNavSectionItems(label, item => item.classList.add('nav-collapsed'));
  });
}
restoreNavCollapseState();

// Some nav entries share one tab section (e.g. Nurses / Care Assistants both
// use the caregiver partner table) or have no nav entry of their own.
const TAB_SECTION_ALIAS = { 'care-assistant-partners': 'caregiver-partners' };
const TAB_NAV_ALIAS     = { calls: 'appointments' };

function tabSectionEl(tab) {
  if (tab.startsWith('acct-')) return document.getElementById('tab-accounts');
  return document.getElementById('tab-' + (TAB_SECTION_ALIAS[tab] || tab));
}

function navHeadingOf(item) {
  let el = item && item.previousElementSibling;
  while (el && !el.classList.contains('nav-section-label')) el = el.previousElementSibling;
  const txt = el && el.querySelector('.nav-section-text');
  return txt ? txt.textContent.trim() : '';
}

let _nutritionTabInited = false;

function switchTab(tab, title, navItem) {
  if (!canAccessTab(tab)) {
    showToast('You do not have access to this section.');
    return;
  }
  const section = tabSectionEl(tab);
  if (!section) { showToast('This section is not available.'); return; }
  const navTab = TAB_NAV_ALIAS[tab] || tab;
  const candidates = Array.from(document.querySelectorAll('.nav-item[data-tab="' + navTab + '"]'));
  const active = (navItem && navItem.dataset.tab === navTab && navItem)
    || candidates.find(el => el.style.display !== 'none') || candidates[0] || null;
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  if (active) active.classList.add('active');
  document.querySelectorAll('.tab-section').forEach(s => s.classList.remove('active'));
  section.classList.add('active');
  const pageTitle = title || (active && active.dataset.title) || tab;
  document.getElementById('page-title').textContent = pageTitle;
  const crumb = document.getElementById('page-crumb');
  if (crumb) crumb.textContent = navHeadingOf(active) || 'MedNU';
  const sub = document.getElementById('page-sub');
  if (sub) sub.textContent = new Date().toLocaleDateString('en-IN', { weekday:'long', year:'numeric', month:'long', day:'numeric' });
  const contentEl = document.querySelector('.content');
  if (contentEl) contentEl.scrollTop = 0;

  // Always return to hub when re-entering Services
  if (tab === 'services') {
    _activeServiceCategory = null;
    const hub = document.getElementById('services-hub');
    const catView = document.getElementById('services-cat-view');
    if (hub) hub.style.display = 'block';
    if (catView) catView.style.display = 'none';
  }

  // Initialize nutrition tab when first opened
  if (tab === 'nutrition' && !_nutritionTabInited) {
    _nutritionTabInited = true;
    initNutritionTab();
  }

  // Initialize operation logs when tab is first opened
  if (tab === 'operation-logs') {
    initOperationLogs();
  }

  if (tab === 'reviews') loadReviews();
  if (tab === 'deletion-requests') loadDeletionRequests();

  // Cache-aware (no `force`): repeatedly switching between partner tabs must
  // not re-read the whole ledger every time. The Refresh button forces.
  if (tab === 'ambulance-partners')    loadPartnerEarnings('ambulance');
  if (tab === 'caregiver-partners' || tab === 'care-assistant-partners') loadPartnerEarnings('caregiver');
  if (typeof onPanelTabOpened === 'function') onPanelTabOpened(tab);
  if (tab === 'pharmacy-partners')     loadPartnerEarnings('pharmacy');
  if (tab === 'equipment-partners')    loadPartnerEarnings('equipment');
  if (tab === 'lab-partners')          loadPartnerEarnings('lab');
  if (tab === 'physio-partners')       loadPartnerEarnings('physiotherapy');
  if (tab === 'counselling-partners')  loadPartnerEarnings('counselling');

  if (tab === 'coupons' && !_couponsInited) { _couponsInited = true; loadCoupons(); }
  if (tab === 'campaigns' && !_campaignsInited) {
    _campaignsInited = true;
    if (!_couponsInited) { _couponsInited = true; loadCoupons(); } else { populateCampaignCouponDropdown(); }
    loadCampaigns();
  }
  if (tab === 'settlements' && !_settlementsInited) { _settlementsInited = true; initSettlementDashboardListeners(); }
  if (tab === 'settlements' && typeof loadWeightLossPlans === 'function') loadWeightLossPlans(false);
  if (tab === 'refunds' && !_refundsInited) { _refundsInited = true; loadRefunds(); }
  if (tab === 'reports' || tab === 'quality-reports') loadReportsList();
}

// ---- TOAST ----
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 3000);
}

// ---- PAGINATED RENDER ----
// Large tables cache the FULL matching dataset client-side (needed so
// search/filter works across everything, not just the newest N -- see the
// listeners that populate allDoctors/allPatients/etc., all intentionally
// unbounded). This only caps how many rows get built into one innerHTML
// write at a time; "Load more" reveals more of the already-in-memory list,
// no extra Firestore read. Keyed by a short string per table so one shared
// object covers every paginated table instead of a variable each.
const PAGE_SIZE = 50;
let _pageShown = {};
function pageShown(key) { return _pageShown[key] || PAGE_SIZE; }
function growPage(key) { _pageShown[key] = pageShown(key) + PAGE_SIZE; }
function loadMoreRow(key, total, colspan, reloadFnCall) {
  if (pageShown(key) >= total) return '';
  return `<tr><td colspan="${colspan}" style="text-align:center;padding:14px;border-bottom:none;">
    <button class="btn-outline" onclick="growPage('${key}');${reloadFnCall}">Load more</button>
    <span style="color:var(--text-muted);font-size:12px;margin-left:10px;">Showing ${Math.min(pageShown(key), total)} of ${total}</span>
  </td></tr>`;
}
// Same idea for non-table (card/div-list) containers.
function loadMoreCard(key, total, reloadFnCall) {
  if (pageShown(key) >= total) return '';
  return `<div style="text-align:center;padding:14px;grid-column:1/-1;">
    <button class="btn-outline" onclick="growPage('${key}');${reloadFnCall}">Load more</button>
    <span style="color:var(--text-muted);font-size:12px;margin-left:10px;">Showing ${Math.min(pageShown(key), total)} of ${total}</span>
  </div>`;
}

// ---- SORTABLE COLUMNS ----
// Click a column header to sort a table's currently-filtered list by that
// field; click again to reverse direction. Purely a client-side re-sort of
// the array a table's filter function already produced -- doesn't touch
// what's fetched or cached. Each table passes a small {key: getter} map so
// fields with multiple possible source names (e.g. a doctor's specialty
// being stored as specialty/specialisation/specialization depending on
// when the doc was written) sort correctly instead of comparing undefined.
let _sortState = {};
function sortedBy(list, tableKey, getters) {
  const state = _sortState[tableKey];
  const get = state && getters[state.key];
  if (!get) return list;
  const dir = state.dir === 'desc' ? -1 : 1;
  return [...list].sort((a, b) => {
    const av = get(a), bv = get(b);
    if (av < bv) return -1 * dir;
    if (av > bv) return 1 * dir;
    return 0;
  });
}
function sortHeaderHtml(tableKey, key, label, reloadFnName) {
  const state = _sortState[tableKey];
  const active = state && state.key === key;
  const icon = !active ? 'ti-arrows-sort' : (state.dir === 'asc' ? 'ti-sort-ascending' : 'ti-sort-descending');
  return `<th style="cursor:pointer;user-select:none;white-space:nowrap;" onclick="_toggleSortAndReload('${tableKey}','${key}','${reloadFnName}')">
    ${escHtml(label)} <i class="ti ${icon}" style="font-size:11px;opacity:${active ? '0.9' : '0.4'};margin-left:2px;"></i>
  </th>`;
}
function _toggleSortAndReload(tableKey, key, reloadFnName) {
  const state = _sortState[tableKey];
  if (state && state.key === key) state.dir = state.dir === 'asc' ? 'desc' : 'asc';
  else _sortState[tableKey] = { key, dir: 'asc' };
  window[reloadFnName]();
}

// ---- DEBOUNCE ----
// Used to wrap search/filter handlers so they don't re-filter + re-render a
// full table on every keystroke. Only wraps the expensive call -- any
// synchronous UI feedback (e.g. a clear-button toggle) a caller needs stays
// outside the debounced function.
function debounce(fn, delay) {
  let t;
  return function (...args) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), delay);
  };
}

// ---- CONFIRM DIALOG ----
// Promise-based replacement for the native confirm() -- resolves true/false
// on Confirm/Cancel/Escape/backdrop-click instead of blocking the whole tab.
let _confirmModalActiveResolve = null;
function showConfirm(message, opts) {
  opts = opts || {};
  return new Promise(resolve => {
    _confirmModalActiveResolve = resolve;
    document.getElementById('confirm-modal-title').textContent = opts.title || (opts.danger ? 'Confirm deletion' : 'Confirm');
    document.getElementById('confirm-modal-message').textContent = message;
    const btn = document.getElementById('confirm-modal-confirm-btn');
    btn.textContent = opts.confirmLabel || (opts.danger ? 'Delete' : 'Confirm');
    btn.className = opts.danger ? 'btn-danger-solid' : 'btn-primary';
    document.getElementById('confirm-modal-overlay').style.display = 'block';
    document.getElementById('confirm-modal').style.display = 'flex';
  });
}
function _confirmModalResolve(result) {
  document.getElementById('confirm-modal-overlay').style.display = 'none';
  document.getElementById('confirm-modal').style.display = 'none';
  if (_confirmModalActiveResolve) { _confirmModalActiveResolve(result); _confirmModalActiveResolve = null; }
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && _confirmModalActiveResolve) _confirmModalResolve(false);
});

// ============================================
//   REALTIME PRO — LIVE CLOCK
// ============================================

function initLiveClock() {
  const el = document.getElementById('clock-time');
  if (!el) return;
  const tick = () => {
    const now = new Date();
    const h = String(now.getHours()).padStart(2, '0');
    const m = String(now.getMinutes()).padStart(2, '0');
    const s = String(now.getSeconds()).padStart(2, '0');
    el.textContent = h + ':' + m + ':' + s + ' IST';
  };
  tick();
  setInterval(tick, 1000);
}
initLiveClock();

// ============================================
//   REALTIME PRO — CONNECTION STATUS MONITOR
// ============================================

function initConnectionMonitor() {
  const badge = document.getElementById('conn-status');
  if (!badge) return;

  // Firestore doesn't expose .info/connected (that's Realtime Database).
  // Instead we poll network status and do a lightweight Firestore probe.
  function setOnline() {
    badge.className = 'conn-status online';
    badge.innerHTML = '<span class="conn-dot"></span><span>Live</span>';
  }
  function setOffline() {
    badge.className = 'conn-status offline';
    badge.innerHTML = '<span class="conn-dot"></span><span>Offline</span>';
  }

  window.addEventListener('online',  setOnline);
  window.addEventListener('offline', setOffline);

  // Initial probe — try a lightweight Firestore read to confirm connectivity.
  db.collection('admins').limit(1).get()
    .then(setOnline)
    .catch(setOffline);

  // Re-probe every 30 s to catch silent disconnects.
  setInterval(() => {
    if (!navigator.onLine) { setOffline(); return; }
    db.collection('admins').limit(1).get()
      .then(setOnline)
      .catch(setOffline);
  }, 30000);
}

// ============================================
//   REALTIME PRO — COUNTER ANIMATION
// ============================================

function animateCounter(el, endVal, prefix, suffix, decimals) {
  if (!el) return;
  prefix  = prefix  || '';
  suffix  = suffix  || '';
  decimals = decimals || 0;
  const duration = 700;
  const startVal = parseFloat(el.dataset.currentVal || '0') || 0;
  if (startVal === endVal) return;

  const start = performance.now();
  const step = (now) => {
    const progress = Math.min((now - start) / duration, 1);
    const ease = 1 - Math.pow(1 - progress, 3);
    const current = startVal + (endVal - startVal) * ease;
    el.textContent = prefix + (decimals ? current.toFixed(decimals) : Math.round(current).toLocaleString('en-IN')) + suffix;
    if (progress < 1) {
      requestAnimationFrame(step);
    } else {
      el.textContent = prefix + (decimals ? endVal.toFixed(decimals) : endVal.toLocaleString('en-IN')) + suffix;
      el.dataset.currentVal = endVal;
      el.classList.add('counter-flash');
      setTimeout(() => el.classList.remove('counter-flash'), 400);
    }
  };
  requestAnimationFrame(step);
}

// Flash the parent metric-card when a stat updates
function flashMetricCard(statId) {
  const el = document.getElementById(statId);
  if (!el) return;
  const card = el.closest('.metric-card');
  if (!card) return;
  card.classList.remove('stat-updated');
  void card.offsetWidth;
  card.classList.add('stat-updated');
}

// ============================================
//   REALTIME PRO — SKELETON LOADER HELPERS
// ============================================

function skeletonRows(cols, rows) {
  rows = rows || 5;
  const widths = ['60%', '80%', '50%', '70%', '40%', '90%', '55%', '75%'];
  let html = '';
  for (let i = 0; i < rows; i++) {
    html += '<tr class="skeleton-tr">';
    for (let c = 0; c < cols; c++) {
      const w = widths[(i * cols + c) % widths.length];
      html += '<td><span class="skeleton sk-cell" style="width:' + w + ';height:11px;display:block;"></span></td>';
    }
    html += '</tr>';
  }
  return html;
}

// ============================================
//   REALTIME PRO — REFRESH WITH SPINNER
// ============================================

function refreshDashboard() {
  const icon = document.getElementById('refresh-icon');
  if (icon) {
    icon.style.animation = 'spin 0.7s linear infinite';
    icon.style.display = 'inline-block';
  }
  initDashboard();
  setTimeout(() => {
    if (icon) icon.style.animation = '';
    updateLastRefreshTime();
  }, 1800);
}

function updateLastRefreshTime() {
  const tag = document.getElementById('last-refresh-tag');
  const timeEl = document.getElementById('last-refresh-time');
  const now = new Date();
  const h = String(now.getHours()).padStart(2, '0');
  const m = String(now.getMinutes()).padStart(2, '0');
  const timeStr = 'Updated ' + h + ':' + m;
  if (tag && timeEl) {
    timeEl.textContent = timeStr;
    tag.style.display = 'flex';
    const divLeft = document.getElementById('topbar-div-left');
    if (divLeft) divLeft.style.display = 'block';
  }
  const csTime = document.getElementById('cs-refresh-time');
  if (csTime) csTime.textContent = timeStr;
}

// ============================================
//   REALTIME PRO — LIVE OVERVIEW STRIP
// ============================================

// ── Server-side totals (getAdminAggregates) ─────────────────────────────────
// Totals shown on tiles/badges come from count/sum queries on the server instead
// of downloading whole collections. Every use has a fallback to the previous
// listener, so a missing index or a failed call never shows wrong numbers.
async function adminAgg(section, extra) {
  const res = await functions.httpsCallable('getAdminAggregates')(Object.assign({ section }, extra || {}));
  return (res && res.data) || {};
}
const _aggCache = {};
function adminAggCached(key, section, extraFn, ttlMs) {
  const hit = _aggCache[key];
  if (hit && Date.now() - hit.at < (ttlMs || 20000)) return hit.p;
  const p = adminAgg(section, extraFn ? extraFn() : undefined).catch(err => { console.warn('aggregates ' + section + ' unavailable:', err); return null; });
  _aggCache[key] = { at: Date.now(), p };
  return p;
}
const _thr = {};
// Run fn at most once per ms, with one trailing run so the last change is never missed.
function throttled(key, ms, fn) {
  const st = _thr[key] || (_thr[key] = { at: 0, timer: null });
  const wait = ms - (Date.now() - st.at);
  if (wait > 0) {
    if (!st.timer) st.timer = setTimeout(() => { st.timer = null; throttled(key, ms, fn); }, wait + 50);
    return;
  }
  st.at = Date.now();
  fn();
}
function allNumbers(obj, keys) { return !!obj && keys.every(k => typeof obj[k] === 'number'); }

// Overview: today's appointments, this month's revenue, 6-month revenue.
const _ovServer = { strip: false, revenue: false, summary: false };
function overviewTotals(force) {
  if (force) delete _aggCache.overview;
  return adminAggCached('overview', 'overview', () => {
    const now = new Date();
    const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
    const bounds = [];
    for (let i = 5; i >= -1; i--) bounds.push(new Date(now.getFullYear(), now.getMonth() - i, 1).getTime());
    return { todayStartMs: todayStart.getTime(), monthStartMs: new Date(now.getFullYear(), now.getMonth(), 1).getTime(), monthBoundsMs: bounds };
  }, 20000).then(r => (r && r.totals) || null);
}
function setMonthRevenueTile(total) {
  const el = document.getElementById('stat-revenue');
  if (el) { el.innerHTML = formatCurrency(total); flashMetricCard('stat-revenue'); }
}
function applyOverviewTotals(t) {
  if (!t) return;
  if (_ovServer.strip && typeof t.todayAppointments === 'number') {
    const el = document.getElementById('strip-today-appts'); if (el) el.textContent = t.todayAppointments;
  }
  if (_ovServer.revenue && typeof t.monthRevenue === 'number') setMonthRevenueTile(t.monthRevenue);
  if (_ovServer.summary && Array.isArray(t.monthlyRevenue) && t.monthlyRevenue.every(v => typeof v === 'number')) {
    const monthsArr = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const nowM = new Date().getMonth();
    const vals = t.monthlyRevenue.filter(v => v > 0);
    if (!vals.length) return;
    const total = vals.reduce((a, b) => a + b, 0);
    const best = Math.max(...vals);
    const bestIdx = t.monthlyRevenue.indexOf(best);
    const bestLabel = monthsArr[(nowM - 5 + bestIdx + 12) % 12];
    const setEl = (id, val) => { const e = document.getElementById(id); if (e) e.textContent = val; };
    setEl('rev-total-val', formatCurrency(total));
    setEl('rev-avg-val', formatCurrency(Math.round(total / vals.length)));
    setEl('rev-best-month', bestLabel);
  }
}
let _ovTimer = null;
function ensureOverviewRefresh() {
  if (_ovTimer) return;
  _ovTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (!(_ovServer.strip || _ovServer.revenue || _ovServer.summary)) return;
    overviewTotals(true).then(applyOverviewTotals);
  }, 60000);
}

let _stripUnsubscribes = [];

function loadLiveStrip() {
  _stripUnsubscribes.forEach(u => u && u());
  _stripUnsubscribes = [];
  const el = (id) => document.getElementById(id);

  // strip-open-tickets is kept live by initOverviewRealtime's support_tickets
  // listener (same query) rather than a second listener here.

  _stripUnsubscribes.push(
    db.collection('doctors').where('isOnline', '==', true).onSnapshot(snap => {
      if (el('strip-online-doctors')) el('strip-online-doctors').textContent = snap.size;
    }, err => console.warn('strip online-doctors listener:', err))
  );

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  overviewTotals().then(t => {
    if (t && typeof t.todayAppointments === 'number') {
      _ovServer.strip = true; ensureOverviewRefresh(); applyOverviewTotals(t);
      return;
    }
    _ovServer.strip = false;
    _stripUnsubscribes.push(
      db.collection('appointments').where('createdAt', '>=', todayStart).onSnapshot(snap => {
        if (el('strip-today-appts')) el('strip-today-appts').textContent = snap.size;
      }, err => console.warn('strip today-appts listener:', err))
    );
  });

  _stripUnsubscribes.push(
    db.collection('consultations').where('status', 'in', ['pending', 'ongoing', 'active', 'scheduled_waiting']).onSnapshot(snap => {
      if (el('strip-active-calls')) el('strip-active-calls').textContent = snap.size;
    }, err => console.warn('strip active-calls listener:', err))
  );

  _stripUnsubscribes.push(
    db.collection('doctor_rating_summary').onSnapshot(snap => {
      if (!el('strip-platform-rating') || snap.empty) return;
      let totalRating = 0, totalReviews = 0;
      snap.forEach(d => {
        const dat = d.data();
        if (dat.totalReviews && dat.averageRating) {
          totalRating  += dat.averageRating * dat.totalReviews;
          totalReviews += dat.totalReviews;
        }
      });
      const avg = totalReviews > 0 ? (totalRating / totalReviews).toFixed(1) : '--';
      el('strip-platform-rating').textContent = avg + ' ★';
    }, err => console.warn('strip rating listener:', err))
  );
}

// ============================================
//   OVERVIEW
// ============================================
// ── REALTIME REVENUE LISTENER ─────────────────────────────────────────────────
let _revenueUnsubscribe = null;
function startRealtimeRevenue() {
  if (_revenueUnsubscribe) _revenueUnsubscribe();
  _revenueUnsubscribe = null;
  overviewTotals().then(t => {
    if (t && typeof t.monthRevenue === 'number') {
      _ovServer.revenue = true; ensureOverviewRefresh(); applyOverviewTotals(t);
      return;
    }
    _ovServer.revenue = false;
    startRealtimeRevenueLegacy();
  });
}
function startRealtimeRevenueLegacy() {
  if (_revenueUnsubscribe) _revenueUnsubscribe();
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  _revenueUnsubscribe = db.collection('payments')
    .where('createdAt', '>=', startOfMonth)
    .onSnapshot(snap => {
      let total = 0;
      snap.forEach(doc => {
        const d = doc.data();
        if (!d.status || d.status === 'completed' || d.status === 'success' || d.status === 'paid') {
          total += d.amount || 0;
        }
      });
      setMonthRevenueTile(total);
    }, e => console.warn('revenue listener:', e));
}


// ── SECONDARY METRICS ─────────────────────────────────────────────────────────
// The Overview "secondary metrics" mini-cards (sec-hospitals, sec-ambulances,
// sec-referrals, sec-banners, sec-service-requests) no longer run
// their own one-time fetch — each is now kept live by the same onSnapshot
// listener that already powers its own tab: loadHospitals(), loadAmbulances(),
// initReferralsListener(), loadBannersRealtime(), initMaternityListeners(),
// and initRequestsListener()/updateRequestStats(), all wired in initDashboard().


let _revenueSummaryListener = null;

function updateRevenueSummaryRow() {
  if (_revenueSummaryListener) _revenueSummaryListener();
  _revenueSummaryListener = null;
  overviewTotals().then(t => {
    if (t && Array.isArray(t.monthlyRevenue) && t.monthlyRevenue.every(v => typeof v === 'number')) {
      _ovServer.summary = true; ensureOverviewRefresh(); applyOverviewTotals(t);
      return;
    }
    _ovServer.summary = false;
    updateRevenueSummaryRowLegacy();
  });
}
function updateRevenueSummaryRowLegacy() {
  if (_revenueSummaryListener) _revenueSummaryListener();
  const now = new Date();
  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  _revenueSummaryListener = db.collection('payments').where('createdAt', '>=', sixMonthsAgo)
    .onSnapshot(snap => {
      const monthly = {};
      snap.forEach(doc => {
        const d = doc.data();
        const dt = d.createdAt && d.createdAt.toDate ? d.createdAt.toDate() : new Date(d.createdAt);
        const key = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0');
        monthly[key] = (monthly[key] || 0) + (d.amount || 0);
      });
      const vals = Object.values(monthly);
      if (!vals.length) return;
      const total = vals.reduce((a, b) => a + b, 0);
      const avg   = total / vals.length;
      const best  = Math.max(...vals);
      const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      const bestKey = Object.keys(monthly).find(k => monthly[k] === best) || '';
      const bestLabel = bestKey ? months[parseInt(bestKey.split('-')[1]) - 1] : '--';
      const setEl = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
      setEl('rev-total-val',   formatCurrency(total));
      setEl('rev-avg-val',     formatCurrency(Math.round(avg)));
      setEl('rev-best-month',  bestLabel);
    }, err => console.warn('updateRevenueSummaryRow listener:', err));
}

// ── LIVE ACTIVITY FEED ────────────────────────────────────────────────────────
let _activityItems = [];
let _activityUnsubscribers = [];

function loadLiveActivityFeed() {
  _activityUnsubscribers.forEach(u => u && u());
  _activityUnsubscribers = [];
  _activityItems = [];

  const feedEl = document.getElementById('live-activity-feed');
  if (!feedEl) return;

  function pushActivity(icon, iconBg, iconColor, text, time) {
    _activityItems.unshift({ icon, iconBg, iconColor, text, time });
    _activityItems = _activityItems.slice(0, 15);
    renderActivityFeed();
  }

  function renderActivityFeed() {
    if (!feedEl) return;
    if (!_activityItems.length) {
      feedEl.innerHTML = '<div class="empty-state" style="padding:24px;"><div class="empty-icon"><i class="ti ti-activity"></i></div><p>No recent activity</p></div>';
      return;
    }
    feedEl.innerHTML = _activityItems.map(item => `
      <div class="activity-item" style="animation:row-slide-in 0.3s ease;">
        <div class="activity-dot" style="background:${item.iconBg};width:30px;height:30px;border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:14px;flex-shrink:0;color:${item.iconColor};">
          <i class="ti ${item.icon}"></i>
        </div>
        <div class="activity-body">
          <div class="activity-text">${item.text}</div>
          <div class="activity-time">${item.time}</div>
        </div>
      </div>`).join('');
  }

  // Watch new appointments
  const u1 = db.collection('appointments')
    .orderBy('createdAt', 'desc').limit(5)
    .onSnapshot(snap => {
      snap.docChanges().forEach(ch => {
        if (ch.type === 'added') {
          const d = ch.doc.data();
          pushActivity('ti-calendar-check', '#e8f5e9', '#1e8e3e',
            `New appointment: ${escHtml(d.patientName||'Patient')} &rarr; Dr. ${escHtml(d.doctorName||'Doctor')}`,
            d.createdAt ? timeAgo(d.createdAt) : 'just now');
        }
      });
    }, e => console.warn('activity appointments:', e));
  _activityUnsubscribers.push(u1);

  // Watch new service requests
  const u2 = db.collection('service_requests')
    .orderBy('createdAt', 'desc').limit(5)
    .onSnapshot(snap => {
      snap.docChanges().forEach(ch => {
        if (ch.type === 'added') {
          const d = ch.doc.data();
          pushActivity('ti-clipboard-list', '#e3f2fd', '#1565c0',
            `Service request: ${escHtml(d.patientName||'Patient')} &ndash; ${escHtml(reqTypeLabel(d.type))}`,
            d.createdAt ? timeAgo(d.createdAt) : 'just now');
        }
      });
    }, e => console.warn('activity svc req:', e));
  _activityUnsubscribers.push(u2);

  // Watch new support tickets
  const u3 = db.collection('support_tickets')
    .orderBy('createdAt', 'desc').limit(5)
    .onSnapshot(snap => {
      snap.docChanges().forEach(ch => {
        if (ch.type === 'added') {
          const d = ch.doc.data();
          pushActivity('ti-headset', '#fff3e0', '#e65100',
            `Support ticket: ${escHtml(d.category ? capitalize(d.category) : (d.description || 'New issue'))}`,
            d.createdAt ? timeAgo(d.createdAt) : 'just now');
        }
      });
    }, e => console.warn('activity tickets:', e));
  _activityUnsubscribers.push(u3);

  // Render shimmer while loading
  if (!_activityItems.length) {
    feedEl.innerHTML = `
      <div class="activity-skeleton"><div class="skeleton sk-circle" style="width:30px;height:30px;flex-shrink:0;"></div><div style="flex:1;"><div class="skeleton sk-row" style="width:85%;height:11px;"></div><div class="skeleton sk-row" style="width:50%;height:9px;margin-top:4px;"></div></div></div>
      <div class="activity-skeleton"><div class="skeleton sk-circle" style="width:30px;height:30px;flex-shrink:0;"></div><div style="flex:1;"><div class="skeleton sk-row" style="width:70%;height:11px;"></div><div class="skeleton sk-row" style="width:40%;height:9px;margin-top:4px;"></div></div></div>
      <div class="activity-skeleton"><div class="skeleton sk-circle" style="width:30px;height:30px;flex-shrink:0;"></div><div style="flex:1;"><div class="skeleton sk-row" style="width:80%;height:11px;"></div><div class="skeleton sk-row" style="width:55%;height:9px;margin-top:4px;"></div></div></div>`;
  }
}

function renderPendingList(docs) {
  const el = document.getElementById('pending-doctors-list');
  if (!el) return;
  if (!docs.length) {
    el.innerHTML = `<div class="empty-state" style="padding:24px 0;">
      <div class="empty-icon"><i class="ti ti-circle-check" style="color:#1e8e3e;"></i></div>
      <p style="color:#1e8e3e;font-weight:600;">All clear! No pending approvals</p>
    </div>`;
    return;
  }
  el.innerHTML = docs.map(doc => {
    const d = doc.data();
    const initials = getInitials(d.name || 'DR');
    const color = randomAvatarColor();
    return `
    <div class="pending-item">
      <div class="doc-avatar" style="background:${escHtml(color.bg)};color:${escHtml(color.fg)};width:36px;height:36px;font-size:12px;">${escHtml(initials)}</div>
      <div style="flex:1;min-width:0;">
        <div class="user-name" style="font-size:13px;">${escHtml(d.name || 'Unknown')}</div>
        <div class="user-sub">${escHtml(d.specialty || d.specialisation || 'General')}</div>
      </div>
      <button class="btn btn-approve" style="font-size:11px;padding:5px 10px;" onclick="approveDoctor('${escHtml(doc.id)}', this)">
        <i class="ti ti-check"></i> Approve
      </button>
    </div>`;
  }).join('');
}

// ============================================
//   DOCTORS
// ============================================
let allDoctors = [];
let _selectedDoctorIds = new Set();

function renderDoctorsTable(doctors) {
  const tbody = document.getElementById('doctors-tbody');
  if (!doctors.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="loading">No doctors found</td></tr>';
    return;
  }
  tbody.innerHTML = doctors.slice(0, pageShown('doctors')).map(d => {
    const initials = getInitials(d.name || 'DR');
    const color = randomAvatarColor(d.name);
    const safeStatus = (d.status || 'pending').toLowerCase();
    const isTherapist = d.type === 'therapist';
    const isPending = safeStatus === 'pending';
    const checked = _selectedDoctorIds.has(d.id) ? 'checked' : '';
    return `<tr>
      <td><input type="checkbox" ${isPending ? '' : 'disabled'} ${checked} onchange="toggleDoctorSelect('${escHtml(d.id)}', this.checked)" aria-label="Select ${escHtml(d.name || 'doctor')}" /></td>
      <td><div class="user-cell">
        <div class="doc-avatar" style="background:${escHtml(color.bg)};color:${escHtml(color.fg)};">${escHtml(initials)}</div>
        <div><div class="user-name">${escHtml(d.name || '—')}</div><div class="user-sub">${escHtml(d.email || '')}</div></div>
      </div></td>
      <td><span class="svc-type-badge" style="background:${isTherapist ? '#f3e5f5' : '#e3f2fd'};color:${isTherapist ? '#6a1b9a' : '#1565c0'};">${isTherapist ? 'Therapist' : 'Doctor'}</span></td>
      <td>${escHtml(d.specialty || d.specialisation || d.specialization || '—')}</td>
      <td>${escHtml(d.phone || '—')}</td>
      <td>${escHtml(String(d.consultations || 0))}</td>
      <td>${(d.totalReviews > 0 && d.rating > 0) ? `â­ ${escHtml(d.rating.toFixed(1))} <span style="font-size:11px;color:#9E9E9E;">(${d.totalReviews})</span>` : '<span style="color:#BDBDBD;font-size:12px;">No reviews</span>'}</td>
      <td><span class="pill pill-${escHtml(safeStatus)}">${escHtml(capitalize(d.status || 'Pending'))}</span>${resubmitBadgeHtml(d)}</td>
      <td>
        <button class="${d.hasPendingChanges ? 'btn btn-approve' : 'btn btn-outline'}" onclick="viewDoctor('${escHtml(d.id)}')">${(!d.status || d.status === 'pending') ? 'Review' : (d.hasPendingChanges ? 'Review Edit' : 'View')}</button>
        <button class="btn btn-outline" style="margin-left:4px;" onclick="editDoctorAdmin('${escHtml(d.id)}')" title="Edit" aria-label="Edit">
          <i class="ti ti-edit"></i>
        </button>
      </td>
    </tr>`;
  }).join('') + loadMoreRow('doctors', doctors.length, 9, 'filterDoctorsTable();');
  updateBulkApproveDoctorsButton();
}

const DOCTORS_SORT_GETTERS = {
  name: d => (d.name || '').toLowerCase(),
  specialty: d => (d.specialty || d.specialisation || d.specialization || '').toLowerCase(),
  consultations: d => Number(d.consultations) || 0,
  rating: d => Number(d.rating) || 0,
  status: d => (d.status || 'pending').toLowerCase(),
};
function renderDoctorsTableHead() {
  const row = document.getElementById('doctors-thead-row');
  if (!row) return;
  row.innerHTML =
    '<th style="width:32px;"><input type="checkbox" id="doctors-select-all" onchange="toggleSelectAllDoctors(this.checked)" aria-label="Select all pending doctors" /></th>' +
    sortHeaderHtml('doctors', 'name', 'Doctor', 'filterDoctorsTable') +
    '<th>Type</th>' +
    sortHeaderHtml('doctors', 'specialty', 'Specialisation', 'filterDoctorsTable') +
    '<th>Phone</th>' +
    sortHeaderHtml('doctors', 'consultations', 'Consultations', 'filterDoctorsTable') +
    sortHeaderHtml('doctors', 'rating', 'Rating', 'filterDoctorsTable') +
    sortHeaderHtml('doctors', 'status', 'Status', 'filterDoctorsTable') +
    '<th>Actions</th>';
}
// A rejected/pending partner or doctor can ask for another look from their app
// ("Request re-review" -> `resubmittedAt` + `resubmitNote` on their own profile).
// The status filters get a "Re-review requested" option injected here rather
// than in index.html so every partner table and the Doctors table share it.
function _ensureResubmitFilterOption(selectId) {
  const sel = document.getElementById(selectId);
  if (!sel || Array.from(sel.options).some(o => o.value === 'resubmitted')) return;
  const opt = document.createElement('option');
  opt.value = 'resubmitted';
  opt.textContent = 'Re-review requested';
  sel.appendChild(opt);
}
function resubmitBadgeHtml(p) {
  if (!p || !p.resubmittedAt || (p.status || 'pending') === 'active') return '';
  const note = p.resubmitNote ? ' — ' + String(p.resubmitNote).slice(0, 200) : '';
  return ` <span class="pill pill-pending" title="${escHtml('Partner asked for a re-review' + note)}">Re-review requested</span>`;
}
function filterDoctorsTable() {
  const q           = (document.getElementById('doctor-search')?.value || '').toLowerCase();
  const typeFilter   = document.getElementById('doctor-type-filter')?.value || 'all';
  const statusFilter = document.getElementById('doctor-status-filter')?.value || 'all';

  _ensureResubmitFilterOption('doctor-status-filter');
  let list = allDoctors;
  if (typeFilter !== 'all') list = list.filter(d => (d.type || 'doctor') === typeFilter);
  if (statusFilter === 'resubmitted') list = list.filter(d => d.resubmittedAt && d.status !== 'active');
  else if (statusFilter !== 'all') list = list.filter(d => d.status === statusFilter);
  if (q) {
    list = list.filter(d =>
      (d.name||'').toLowerCase().includes(q) ||
      (d.specialty||d.specialisation||d.specialization||'').toLowerCase().includes(q) ||
      (d.email||'').toLowerCase().includes(q)
    );
  }
  list = sortedBy(list, 'doctors', DOCTORS_SORT_GETTERS);
  renderDoctorsTableHead();
  renderDoctorsTable(list);
}

// ---- Bulk select / approve (pending doctors only) ----
// No Cloud Function exists for this (bulkApproveSettlements is the only
// bulk-capable callable in the app, and its source isn't in this repo) --
// mirrors _doApproveSpecRequest's existing db.batch() pattern instead.
function toggleDoctorSelect(id, checked) {
  if (checked) _selectedDoctorIds.add(id); else _selectedDoctorIds.delete(id);
  updateBulkApproveDoctorsButton();
}
function toggleSelectAllDoctors(checked) {
  _selectedDoctorIds.clear();
  if (checked) allDoctors.filter(d => (d.status || 'pending') === 'pending').forEach(d => _selectedDoctorIds.add(d.id));
  filterDoctorsTable();
}
function updateBulkApproveDoctorsButton() {
  const btn = document.getElementById('bulk-approve-doctors-btn');
  const countEl = document.getElementById('doctors-selected-count');
  if (countEl) countEl.textContent = _selectedDoctorIds.size;
  if (btn) btn.disabled = _selectedDoctorIds.size === 0;
}
async function bulkApproveSelectedDoctors() {
  if (!canApproveRegistrations()) { showToast('Only Directors can approve doctors.'); return; }
  if (!_selectedDoctorIds.size) return;
  const ids = Array.from(_selectedDoctorIds);
  const btn = document.getElementById('bulk-approve-doctors-btn');
  if (btn) btn.disabled = true;
  try {
    const batch = db.batch();
    ids.forEach(id => {
      batch.update(db.collection('doctors').doc(id), {
        status: 'active',
        approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
        resubmittedAt: null, resubmitNote: null,
      });
    });
    await batch.commit();
    showToast(`${ids.length} doctor${ids.length !== 1 ? 's' : ''} approved ✓`);
    _selectedDoctorIds.clear();
    updateBulkApproveDoctorsButton();
  } catch (err) {
    showToast('Bulk approve failed: ' + err.message);
    if (btn) btn.disabled = false;
  }
}

// Add / Edit Doctor / Therapist (admin form)
let _editingDoctorId = null;

const DOCTOR_SPECIALTIES = [
  'General', 'Cardiology', 'Dermatology', 'Gynaecology', 'Paediatrics',
  'ENT', 'Orthopaedics', 'Neurology', 'Ophthalmology', 'Urology',
  'Gastroenterology', 'General Surgery', 'Dental', 'Radiology', 'Oncology',
  'Nephrology', 'Endocrinology', 'Pulmonology', 'Anaesthesiology', 'Rheumatology',
];

const THERAPIST_SPECIALTIES = [
  'Psychiatry', 'Psychology', 'Counselling', 'Pediatric Psychiatry',
];

function onDoctorTypeChange() {
  const type = document.getElementById('dr-type')?.value || 'doctor';
  const specialtyEl = document.getElementById('dr-specialty');
  if (!specialtyEl) return;
  const list = type === 'therapist' ? THERAPIST_SPECIALTIES : DOCTOR_SPECIALTIES;
  const current = specialtyEl.value;
  specialtyEl.innerHTML = list.map(s => `<option value="${escHtml(s)}">${escHtml(s)}</option>`).join('');
  if (list.includes(current)) specialtyEl.value = current;
  try { applyDoctorDocLabels(); } catch (_) { /* labels only; consts may not be initialised yet */ }
}

// ── Qualification documents (Add/Edit Doctor form) ──────────────────────────
// Mirrors the doctor app's self-registration document set (see doctor_register_screen.dart)
// so admin-added and self-registered doctors share the same `documents` map shape,
// which showDoctorModal() already knows how to render.
const DOCTOR_DOC_TYPES = {
  mbbs_degree:       'UG Degree',
  spec_cert:         'PG Degree',
  mbbs_reg_cert:     'Registration - State',
  state_reg_cert_2:  'Registration - State 2 (optional)',
  state_reg_cert_3:  'Registration - State 3 (optional)',
  national_reg_cert: 'Registration - National',
  renewal_cert:      'Renewal Certificate (optional)',
  other_cert:        'Other Certificate (optional)',
  resume:            'Resume (optional)',
  profile_photo:     'Profile Photo',
};

// Dental doctors (BDS/MDS/DCI) use the same storage keys with dental labels.
// Same matching rule as isDentalSpecialty() in mednu_doctor/lib/core/utils/specialty_utils.dart.
const _DENTAL_SPECIALTY_RE = /\b(dental|dentist|dentistry|orthodont|endodont|periodont|prosthodont)/i;
function isDentalSpecialty(s) {
  return typeof s === 'string' && _DENTAL_SPECIALTY_RE.test(s.trim());
}
const DOCTOR_DOC_TYPES_DENTAL = {
  mbbs_degree:       'BDS Degree',
  spec_cert:         'MDS Degree (optional)',
  mbbs_reg_cert:     'State Dental Council Registration',
  state_reg_cert_2:  'State Dental Council Registration 2 (optional)',
  state_reg_cert_3:  'State Dental Council Registration 3 (optional)',
  national_reg_cert: 'Dental Council of India (DCI) Registration',
  renewal_cert:      'Renewal Certificate',
  other_cert:        'Other Certificates (optional)',
  resume:            'Resume (optional)',
  profile_photo:     'Profile Photo',
};
// Relabel the Add/Edit Doctor form tiles for the entered specialty.
function applyDoctorDocLabels() {
  const types = isDentalSpecialty(document.getElementById('dr-specialty')?.value)
    ? DOCTOR_DOC_TYPES_DENTAL : DOCTOR_DOC_TYPES;
  Object.entries(types).forEach(([k, label]) => {
    const el = document.querySelector(`#doc-tile-${k} .doc-upload-label`);
    if (el) el.textContent = label;
  });
}

let _doctorDocFiles = {};     // docType -> pending File selected in this form session
let _existingDoctorDocs = {}; // docType -> already-uploaded URL (populated when editing)

function onDoctorDocSelected(event, docType) {
  const file = event.target.files[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    showToast('File too large — max 5 MB');
    event.target.value = '';
    return;
  }
  _doctorDocFiles[docType] = file;
  const statusEl = document.getElementById(`doc-status-${docType}`);
  const btnEl    = document.getElementById(`doc-btn-${docType}`);
  const tileEl   = document.getElementById(`doc-tile-${docType}`);
  if (statusEl) statusEl.textContent = file.name;
  if (btnEl) btnEl.innerHTML = '<i class="ti ti-replace"></i> Replace';
  if (tileEl) { tileEl.classList.add('doc-selected'); tileEl.classList.remove('doc-uploaded'); }
}

function resetDoctorDocsUI() {
  _doctorDocFiles = {};
  _existingDoctorDocs = {};
  Object.keys(DOCTOR_DOC_TYPES).forEach(docType => {
    const fileInput = document.getElementById(`doc-file-${docType}`);
    const statusEl  = document.getElementById(`doc-status-${docType}`);
    const btnEl     = document.getElementById(`doc-btn-${docType}`);
    const tileEl    = document.getElementById(`doc-tile-${docType}`);
    if (fileInput) fileInput.value = '';
    if (statusEl) statusEl.textContent = 'Not uploaded';
    if (btnEl) btnEl.innerHTML = '<i class="ti ti-upload"></i> Upload';
    if (tileEl) tileEl.classList.remove('doc-selected', 'doc-uploaded');
  });
}

function populateDoctorDocsUI(existingDocs) {
  _existingDoctorDocs = existingDocs || {};
  Object.keys(DOCTOR_DOC_TYPES).forEach(docType => {
    const url      = _existingDoctorDocs[docType];
    const statusEl = document.getElementById(`doc-status-${docType}`);
    const btnEl    = document.getElementById(`doc-btn-${docType}`);
    const tileEl   = document.getElementById(`doc-tile-${docType}`);
    if (!statusEl) return;
    if (url) {
      statusEl.innerHTML = `<a ${docLinkAttrs(url)}>View uploaded file</a>`;
      if (btnEl) btnEl.innerHTML = '<i class="ti ti-replace"></i> Replace';
      if (tileEl) tileEl.classList.add('doc-uploaded');
    } else {
      statusEl.textContent = 'Not uploaded';
      if (btnEl) btnEl.innerHTML = '<i class="ti ti-upload"></i> Upload';
      if (tileEl) tileEl.classList.remove('doc-uploaded');
    }
  });
}

async function uploadDoctorDocuments(docId) {
  const result  = { ..._existingDoctorDocs };
  const entries = Object.entries(_doctorDocFiles);
  if (!entries.length) return result;

  await Promise.all(entries.map(async ([docType, file]) => {
    const safeName    = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `doctor_documents/${docId}/${docType}_${Date.now()}_${safeName}`;
    const ref  = storage.ref(storagePath);
    const task = ref.put(file, { contentType: file.type });
    await new Promise((res, rej) => task.on('state_changed', null, rej, res));
    // Store the PATH, not a tokenised download URL (see docRefOf).
    result[docType] = storagePath;
  }));
  return result;
}

async function saveDoctorAdmin() {
  const name           = document.getElementById('dr-name')?.value.trim();
  const type           = document.getElementById('dr-type')?.value || 'doctor';
  const specialty      = document.getElementById('dr-specialty')?.value;
  const gender         = document.getElementById('dr-gender')?.value;
  const email          = document.getElementById('dr-email')?.value.trim();
  const phone          = document.getElementById('dr-phone')?.value.trim();
  const qualifications = document.getElementById('dr-qualifications')?.value.trim();
  const experienceRaw  = document.getElementById('dr-experience')?.value;
  const feeRaw         = document.getElementById('dr-fee')?.value;
  const isActive       = document.getElementById('dr-active')?.checked !== false;

  if (!name)      { showToast('Name is required'); return; }
  if (!specialty) { showToast('Specialty is required'); return; }
  if (!feeRaw)    { showToast('Consultation fee is required'); return; }

  const btn         = document.getElementById('save-doctor-btn');
  const progressEl  = document.getElementById('doctor-docs-upload-progress');
  btn.disabled = true;

  const docId = _editingDoctorId || db.collection('doctors').doc().id;

  let documents = _existingDoctorDocs;
  if (Object.keys(_doctorDocFiles).length) {
    progressEl.style.display = 'inline-flex';
    try {
      documents = await uploadDoctorDocuments(docId);
    } catch (err) {
      showToast('Document upload failed: ' + err.message);
      progressEl.style.display = 'none';
      btn.disabled = false;
      return;
    }
    progressEl.style.display = 'none';
  }

  const data = {
    name, type, specialty, gender,
    email:          email          || null,
    phone:          phone          || null,
    qualifications: qualifications || null,
    experience:     experienceRaw  ? parseInt(experienceRaw, 10) : null,
    fee:            parseInt(feeRaw, 10),
    status:         isActive ? 'active' : 'suspended',
    documents,
    updatedAt:      firebase.firestore.FieldValue.serverTimestamp(),
    updatedBy:      auth.currentUser?.email || 'admin',
  };

  try {
    if (_editingDoctorId) {
      await db.collection('doctors').doc(_editingDoctorId).update(data);
      showToast('Doctor updated');
    } else {
      data.createdAt          = firebase.firestore.FieldValue.serverTimestamp();
      data.isOnline           = false;
      data.isVerified         = true;
      data.rating             = 0;
      data.totalReviews       = 0;
      data.totalConsultations = 0;
      data.addedByAdmin       = true;
      await db.collection('doctors').doc(docId).set(data);
      showToast(type === 'therapist' ? 'Therapist added' : 'Doctor added');
    }
    cancelDoctorEdit();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

function editDoctorAdmin(id) {
  const d = allDoctors.find(x => x.id === id);
  if (!d) return;
  _editingDoctorId = id;
  _doctorDocFiles = {};
  document.getElementById('dr-name').value           = d.name           || '';
  document.getElementById('dr-type').value           = d.type           || 'doctor';
  onDoctorTypeChange();
  document.getElementById('dr-specialty').value      = d.specialty      || '';
  document.getElementById('dr-gender').value         = d.gender         || 'Male';
  document.getElementById('dr-email').value          = d.email          || '';
  document.getElementById('dr-phone').value          = d.phone          || '';
  document.getElementById('dr-qualifications').value = d.qualifications || '';
  document.getElementById('dr-experience').value     = d.experience != null ? d.experience : '';
  document.getElementById('dr-fee').value            = d.fee != null ? d.fee : '';
  document.getElementById('dr-active').checked       = d.status === 'active';
  populateDoctorDocsUI(d.documents);
  applyDoctorDocLabels();
  document.getElementById('doctor-form-title').textContent = 'Edit Doctor / Therapist';
  document.getElementById('cancel-doctor-btn').style.display = 'inline-flex';
  document.getElementById('dr-name').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function cancelDoctorEdit() {
  _editingDoctorId = null;
  ['dr-name','dr-email','dr-phone','dr-qualifications','dr-experience','dr-fee']
    .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  document.getElementById('dr-type').value = 'doctor';
  onDoctorTypeChange();
  document.getElementById('dr-gender').value = 'Male';
  document.getElementById('dr-active').checked = true;
  resetDoctorDocsUI();
  document.getElementById('doctor-form-title').textContent = 'Add Doctor / Therapist';
  document.getElementById('cancel-doctor-btn').style.display = 'none';
}

async function approveDoctor(id, btn) {
  if (!canApproveRegistrations()) { showToast('Only Directors can approve doctors.'); return; }
  withCooldown(`approve-${id}`, async () => {
    btn.disabled = true; btn.textContent = '...';
    try {
      await db.collection('doctors').doc(id).update({
        status: 'active',
        approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
        resubmittedAt: null, resubmitNote: null,
      });
      showToast('Doctor approved successfully!');
    } catch (err) {
      console.error('approveDoctor error:', err);
      btn.disabled = false; btn.textContent = 'Approve';
      showToast('Failed to approve doctor. Please try again.');
    }
  });
}

async function rejectDoctor(id, btn) {
  if (!canApproveRegistrations()) { showToast('Only Directors can reject doctors.'); return; }
  withCooldown(`reject-${id}`, async () => {
    btn.disabled = true; btn.textContent = '...';
    try {
      await db.collection('doctors').doc(id).update({
        status: 'suspended',
        rejectedAt: firebase.firestore.FieldValue.serverTimestamp(),
        resubmittedAt: null, resubmitNote: null,
      });
      showToast('Doctor rejected.');
    } catch (err) {
      console.error('rejectDoctor error:', err);
      btn.disabled = false; btn.textContent = 'Reject';
      showToast('Failed to reject doctor. Please try again.');
    }
  });
}

function viewDoctor(id) {
  const d = allDoctors.find(x => x.id === id);
  if (!d) return;
  showDoctorModal(d);
}

function showDoctorModal(d) {
  // Remove existing modal if any
  document.getElementById('doctor-modal')?.remove();

  const docs = d.documents || {};
  const docKeys = isDentalSpecialty(d.specialty) ? DOCTOR_DOC_TYPES_DENTAL : DOCTOR_DOC_TYPES;

  const docHtml = Object.entries(docKeys).map(([key, label]) => {
    const url = docs[key];
    return url
      ? `<div style="margin-bottom:10px;">
           <div style="font-size:12px;font-weight:600;color:var(--text-secondary);margin-bottom:4px;">${label}</div>
           <a ${docLinkAttrs(url)} style="display:inline-flex;align-items:center;gap:6px;padding:6px 12px;background:var(--primary-light,#f3e5f5);color:var(--primary,#880E4F);border-radius:8px;font-size:13px;font-weight:600;text-decoration:none;">
             <span> View Document
           </a>
         </div>`
      : `<div style="margin-bottom:10px;">
           <div style="font-size:12px;font-weight:600;color:var(--text-secondary);margin-bottom:4px;">${label}</div>
           <span style="font-size:12px;color:#aaa;font-style:italic;">Not uploaded</span>
         </div>`;
  }).join('');

  // Doctor-added optional "Other documents" (other_doc_1..5, titles in
  // `documentLabels`) — listed after the fixed set, never required.
  const _docLabels = d.documentLabels || {};
  const otherDocHtml = Object.keys(docs).filter(k => /^other_doc_[1-5]$/.test(k) && docs[k]).sort().map(k => {
    const title = String(_docLabels[k] || '').trim() || ('Other document ' + k.slice(-1));
    return `<div style="margin-bottom:10px;">
           <div style="font-size:12px;font-weight:600;color:var(--text-secondary);margin-bottom:4px;overflow-wrap:anywhere;">${escHtml(title)}</div>
           <a ${docLinkAttrs(docs[k])} style="display:inline-flex;align-items:center;gap:6px;padding:6px 12px;background:var(--primary-light,#f3e5f5);color:var(--primary,#880E4F);border-radius:8px;font-size:13px;font-weight:600;text-decoration:none;">
             View Document
           </a>
         </div>`;
  }).join('');
  const docHtmlAll = docHtml + (otherDocHtml
    ? `<div style="font-size:12px;font-weight:800;color:var(--text-secondary);margin:14px 0 8px;">Other documents (optional)</div>` + otherDocHtml
    : '');

  // A rejected (suspended) doctor who asked for a re-review gets the same
  // Approve / Reject actions as a pending application.
  const isPending = !d.status || d.status === 'pending' ||
    (d.status === 'suspended' && !!d.resubmittedAt);

  let resubmitHtml = '';
  if (d.resubmittedAt && d.status !== 'active') {
    resubmitHtml = `
      <div style="margin-bottom:20px;padding:14px 16px;background:#e3f2fd;border:1px solid #90caf9;border-radius:14px;">
        <div style="font-size:14px;font-weight:700;margin-bottom:4px;">Re-review requested${d.resubmittedAt && d.resubmittedAt.toDate ? ' · ' + escHtml(formatDate(d.resubmittedAt)) : ''}</div>
        <div style="font-size:13px;color:#444;overflow-wrap:anywhere;">${d.resubmitNote ? escHtml(d.resubmitNote) : '<span style="color:#888;font-style:italic;">No note provided.</span>'}</div>
      </div>`;
  }

  // An active doctor's own profile edit lands in `pendingChanges` (see
  // _saveProfile in mednu_doctor's doctor_profile_screen.dart) and only goes
  // live when approved here.
  let pendingEditHtml = '';
  const pendingChanges = d.pendingChanges || {};
  if (d.hasPendingChanges && Object.keys(pendingChanges).length > 0) {
    const fmtVal = v => {
      if (v === null || v === undefined || v === '') return '—';
      if (Array.isArray(v)) return v.length ? v.join(', ') : '—';
      if (typeof v === 'object') return JSON.stringify(v);
      return String(v);
    };
    const rows = Object.entries(pendingChanges)
      .filter(([key, newVal]) => fmtVal(d[key]) !== fmtVal(newVal))
      .map(([key, newVal]) => {
        const label = key.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase());
        return `<div style="margin-bottom:8px;">
          <div style="font-size:11px;color:#aaa;font-weight:600;text-transform:uppercase;">${escHtml(label)}</div>
          <div style="font-size:13px;margin-top:2px;overflow-wrap:anywhere;">
            <span style="color:#c62828;text-decoration:line-through;">${escHtml(fmtVal(d[key]))}</span>
            <span style="margin:0 6px;color:#888;">&rarr;</span>
            <span style="color:#2e7d32;font-weight:700;">${escHtml(fmtVal(newVal))}</span>
          </div>
        </div>`;
      }).join('');
    pendingEditHtml = `
      <div style="margin-bottom:20px;padding:16px;background:#fff8e1;border:1px solid #ffe082;border-radius:14px;">
        <div style="font-size:14px;font-weight:700;margin-bottom:6px;">Pending Profile Edit — Awaiting Approval</div>
        <div style="font-size:12px;color:#666;margin-bottom:12px;">Patients still see the crossed-out value until you approve.</div>
        ${rows || '<div style="font-size:12px;color:#888;">No visible differences.</div>'}
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;">
          <button onclick="approveDoctorProfileEdit('${escHtml(d.id)}', this)" style="flex:1;min-width:130px;padding:10px;background:#2e7d32;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">Approve Changes</button>
          <button onclick="rejectDoctorProfileEdit('${escHtml(d.id)}', this)" style="flex:1;min-width:130px;padding:10px;background:#c62828;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">Discard Changes</button>
        </div>
      </div>`;
  }

  const modal = document.createElement('div');
  modal.id = 'doctor-modal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:20px;width:100%;max-width:540px;max-height:90vh;overflow-y:auto;padding:28px;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <h2 style="font-size:18px;font-weight:700;margin:0;">Doctor Profile</h2>
        <button onclick="document.getElementById('doctor-modal').remove()"
          style="border:none;background:none;font-size:22px;cursor:pointer;color:#666;">&times;</button>
      </div>

      <div style="display:flex;align-items:center;gap:14px;padding:16px;background:#f9f9f9;border-radius:14px;margin-bottom:20px;">
        <div style="width:56px;height:56px;border-radius:50%;background:linear-gradient(135deg,#522546,#8B3A6B);display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700;color:#fff;">${escHtml(getInitials(d.name||'DR'))}</div>
        <div>
          <div style="font-size:16px;font-weight:700;">${escHtml(d.name||'—')}</div>
          <div style="font-size:13px;color:#888;">${escHtml(d.specialty||d.specialisation||'—')} &middot; ${escHtml(d.experience||'—')} yrs</div>
          <div style="font-size:12px;color:#aaa;margin-top:2px;">${escHtml(d.phone||'')} ${d.email ? '&middot; '+escHtml(d.email) : ''}</div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:20px;">
        ${[['Reg. Number', d.registrationNumber||'—'],['Qualifications', d.qualifications||'—'],['Fee', d.fee ? '₹'+d.fee : '—'],['Gender', d.gender||'—'],...(partnerFeeAmountFor(d.id) != null ? [['Platform fee', '₹'+partnerFeeAmountFor(d.id)+' (partner-specific)']] : [])].map(([l,v])=>`
          <div style="padding:12px;background:#f9f9f9;border-radius:10px;">
            <div style="font-size:11px;color:#aaa;font-weight:600;text-transform:uppercase;">${escHtml(l)}</div>
            <div style="font-size:14px;font-weight:600;margin-top:2px;">${escHtml(v)}</div>
          </div>`).join('')}
      </div>

      ${resubmitHtml}
      ${pendingEditHtml}

      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:700;margin-bottom:12px;"> Submitted Documents</div>
        ${docHtmlAll}
      </div>

      <div style="display:flex;gap:10px;margin-bottom:8px;">
        ${isPending ? `
          <button onclick="approveFromModal('${d.id}')" style="flex:1;padding:12px;background:#2e7d32;color:#fff;border:none;border-radius:12px;font-size:14px;font-weight:700;cursor:pointer;">✓ Approve Doctor</button>
          <button onclick="rejectFromModal('${d.id}')" style="flex:1;padding:12px;background:#c62828;color:#fff;border:none;border-radius:12px;font-size:14px;font-weight:700;cursor:pointer;">✕ Reject Doctor</button>
        ` : `
          <div style="flex:1;padding:12px;text-align:center;border-radius:12px;font-weight:700;font-size:14px;background:${d.status==='active'?'#e8f5e9':'#fce4ec'};color:${d.status==='active'?'#2e7d32':'#c62828'};">
            Status: ${d.status==='active'?'✓ Approved':'✕ Rejected'}
          </div>
        `}
      </div>
    </div>`;
  document.body.appendChild(modal);
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
}

async function approveDoctorProfileEdit(id, btn) {
  if (!canApproveRegistrations()) { showToast('Only Directors can approve profile edits.'); return; }
  if (!(await showConfirm('Apply these changes to the live profile? Patients will see the updated details immediately.'))) return;
  const original = btn ? btn.textContent : '';
  withCooldown(`doctor-edit-${id}-approve`, async () => {
    if (btn) { btn.disabled = true; btn.textContent = '...'; }
    try {
      const ref  = db.collection('doctors').doc(id);
      const snap = await ref.get();
      const changes = (snap.exists && snap.data().pendingChanges) || {};
      await ref.update(Object.assign({}, changes, {
        pendingChanges: {},
        hasPendingChanges: false,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      }));
      showToast('Profile changes approved ✓');
      document.getElementById('doctor-modal')?.remove();
    } catch (err) {
      console.error('approveDoctorProfileEdit:', err);
      if (btn) { btn.disabled = false; btn.textContent = original; }
      showToast('Failed to approve changes. Please try again.');
    }
  });
}

async function rejectDoctorProfileEdit(id, btn) {
  if (!canApproveRegistrations()) { showToast('Only Directors can reject profile edits.'); return; }
  if (!(await showConfirm("Discard these pending changes? The doctor's live profile will stay as it is.", {danger:true}))) return;
  const original = btn ? btn.textContent : '';
  withCooldown(`doctor-edit-${id}-reject`, async () => {
    if (btn) { btn.disabled = true; btn.textContent = '...'; }
    try {
      await db.collection('doctors').doc(id).update({
        pendingChanges: {},
        hasPendingChanges: false,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
      showToast('Pending changes discarded');
      document.getElementById('doctor-modal')?.remove();
    } catch (err) {
      console.error('rejectDoctorProfileEdit:', err);
      if (btn) { btn.disabled = false; btn.textContent = original; }
      showToast('Failed to discard changes. Please try again.');
    }
  });
}

// Shares the `approve-${id}` / `reject-${id}` cooldown keys with
// approveDoctor()/rejectDoctor() so the modal button and the table-row button
// cannot both fire a write for the same doctor on a fast double-click.
async function approveFromModal(id) {
  if (!canApproveRegistrations()) { showToast('Only Directors can approve doctors.'); return; }
  withCooldown(`approve-${id}`, async () => {
    try {
      await db.collection('doctors').doc(id).update({
        status: 'active',
        approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
        resubmittedAt: null, resubmitNote: null,
      });
      showToast('Doctor approved successfully!');
      document.getElementById('doctor-modal')?.remove();
    } catch (err) {
      console.error('approveFromModal error:', err);
      showToast('Failed to approve doctor. Please try again.');
    }
  });
}

async function rejectFromModal(id) {
  if (!canApproveRegistrations()) { showToast('Only Directors can reject doctors.'); return; }
  if (!(await showConfirm('Are you sure you want to reject this doctor application?', {danger:true}))) return;
  withCooldown(`reject-${id}`, async () => {
    try {
      await db.collection('doctors').doc(id).update({
        status: 'suspended',
        rejectedAt: firebase.firestore.FieldValue.serverTimestamp(),
        resubmittedAt: null, resubmitNote: null,
      });
      showToast('Doctor application rejected.');
      document.getElementById('doctor-modal')?.remove();
    } catch (err) {
      console.error('rejectFromModal error:', err);
      showToast('Failed to reject doctor. Please try again.');
    }
  });
}

// ============================================
//   DOCTOR SPECIALIZATION REQUESTS
// ============================================
let allSpecRequests = [];
let _srListener = null;

function loadSpecRequests() {
  if (_srListener) _srListener();
  _srListener = db.collection('doctor_specialization_requests')
    .orderBy('createdAt', 'desc')
    .onSnapshot(snap => {
      allSpecRequests = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      _updateSrStats();
      filterSpecRequests();
    }, err => console.error('Spec requests load error:', err));
}

function _updateSrStats() {
  const pending  = allSpecRequests.filter(r => r.status === 'pending').length;
  const review   = allSpecRequests.filter(r => r.status === 'under_review').length;
  const approved = allSpecRequests.filter(r => r.status === 'approved').length;
  const rejected = allSpecRequests.filter(r => r.status === 'rejected').length;

  const _srPending  = document.getElementById('sr-count-pending');  if (_srPending)  _srPending.textContent  = pending;
  const _srReview   = document.getElementById('sr-count-review');   if (_srReview)   _srReview.textContent   = review;
  const _srApproved = document.getElementById('sr-count-approved'); if (_srApproved) _srApproved.textContent = approved;
  const _srRejected = document.getElementById('sr-count-rejected'); if (_srRejected) _srRejected.textContent = rejected;

  const actionable = pending + review;
  const badge = document.getElementById('nav-spec-requests-count');
  if (badge) {
    badge.textContent   = actionable;
    badge.style.display = actionable > 0 ? 'inline-flex' : 'none';
  }
}

function filterSpecRequests() {
  const q      = (document.getElementById('sr-search')?.value || '').toLowerCase();
  const status = document.getElementById('sr-status-filter')?.value || 'all';
  let list = [...allSpecRequests];
  if (status !== 'all') list = list.filter(r => r.status === status);
  if (q) list = list.filter(r =>
    (r.doctorName || '').toLowerCase().includes(q) ||
    (r.oldSpecialization || '').toLowerCase().includes(q) ||
    (r.requestedSpecialization || '').toLowerCase().includes(q)
  );
  renderSpecRequestsTable(list);
}

document.getElementById('sr-search')?.addEventListener('input', debounce(filterSpecRequests, 180));
document.getElementById('sr-status-filter')?.addEventListener('change', filterSpecRequests);

function renderSpecRequestsTable(list) {
  const tbody = document.getElementById('sr-tbody');
  if (!tbody) return;
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="loading">No specialization requests found</td></tr>';
    return;
  }

  tbody.innerHTML = list.map(r => {
    const initials = getInitials(r.doctorName || 'DR');
    const color    = randomAvatarColor(r.doctorName);
    const docCount = (r.documents || []).length;
    const date     = r.createdAt?.toDate
      ? r.createdAt.toDate().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
      : '—';

    const statusCfg = {
      pending:      { cls: 'pending',   label: 'Pending' },
      under_review: { cls: 'warning',   label: 'Under Review' },
      approved:     { cls: 'active',    label: 'Approved' },
      rejected:     { cls: 'suspended', label: 'Rejected' },
    };
    const sc = statusCfg[r.status] || statusCfg.pending;

    const isPending = r.status === 'pending' || r.status === 'under_review';

    return `<tr>
      <td><div class="user-cell">
        <div class="doc-avatar" style="background:${color.bg};color:${color.fg};">${initials}</div>
        <div><div class="user-name">${escHtml(r.doctorName || '—')}</div></div>
      </div></td>
      <td><span style="font-size:13px;color:var(--text-secondary);">${escHtml(r.oldSpecialization || '—')}</span></td>
      <td><strong style="color:var(--primary);">${escHtml(r.requestedSpecialization || '—')}</strong></td>
      <td>
        <span style="display:inline-flex;align-items:center;gap:4px;font-size:13px;">
          <span> ${docCount} doc${docCount !== 1 ? 's' : ''}
        </span>
      </td>
      <td style="font-size:12px;color:var(--text-secondary);">${date}</td>
      <td><span class="pill pill-${sc.cls}">${sc.label}</span></td>
      <td>
        <button class="btn btn-outline" onclick="viewSpecRequest('${r.id}')">${isPending ? 'Review' : 'View'}</button>
      </td>
    </tr>`;
  }).join('');
}

function viewSpecRequest(id) {
  const r = allSpecRequests.find(x => x.id === id);
  if (!r) return;

  document.getElementById('sr-modal')?.remove();

  const docHtml = (r.documents || []).map(d => `
    <div style="display:flex;align-items:center;gap:10px;padding:10px;background:#f9f9f9;border-radius:10px;margin-bottom:8px;">
      <span style="font-size:18px;">${(d.name||'').endsWith('.pdf') ? '' : ''}</span>
      <div style="flex:1;min-width:0;">
        <div style="font-size:12px;font-weight:600;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(d.name || 'Document')}</div>
      </div>
      <a href="${escHtml(d.url)}" target="_blank" style="padding:5px 10px;background:var(--primary-light,#f3e5f5);color:var(--primary,#880E4F);border-radius:8px;font-size:12px;font-weight:600;text-decoration:none;white-space:nowrap;">View â†—</a>
    </div>
  `).join('') || '<p style="color:#aaa;font-size:13px;font-style:italic;">No documents uploaded</p>';

  const date = r.createdAt?.toDate
    ? r.createdAt.toDate().toLocaleDateString('en-IN', { weekday:'long', day:'2-digit', month:'long', year:'numeric' })
    : '—';

  const statusColors = {
    pending:      { bg:'#E3F2FD', color:'#1565C0' },
    under_review: { bg:'#FFF8E1', color:'#F57F17' },
    approved:     { bg:'#E8F5E9', color:'#2E7D32' },
    rejected:     { bg:'#FFEBEE', color:'#C62828' },
  };
  const sc = statusColors[r.status] || statusColors.pending;
  const statusLabel = { pending:'Pending Approval', under_review:'Under Review', approved:'Approved', rejected:'Rejected' }[r.status] || 'Pending';

  const isPending = r.status === 'pending' || r.status === 'under_review';
  const remarksHtml = r.adminRemarks
    ? `<div style="margin-top:14px;padding:12px;background:#fff8e1;border-radius:10px;border:1px solid #ffe082;">
         <div style="font-size:11px;font-weight:700;color:#f57f17;text-transform:uppercase;margin-bottom:4px;">Admin Remarks</div>
         <div style="font-size:13px;color:var(--text-primary);">${escHtml(r.adminRemarks)}</div>
       </div>`
    : '';

  const modal = document.createElement('div');
  modal.id = 'sr-modal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:20px;width:100%;max-width:560px;max-height:90vh;overflow-y:auto;padding:28px;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <h2 style="font-size:18px;font-weight:700;margin:0;">Specialization Change Request</h2>
        <button onclick="document.getElementById('sr-modal').remove()" style="border:none;background:none;font-size:22px;cursor:pointer;color:#666;">&times;</button>
      </div>

      <!-- Status badge -->
      <div style="display:inline-flex;align-items:center;gap:8px;padding:8px 16px;border-radius:20px;background:${sc.bg};margin-bottom:20px;">
        <span style="width:8px;height:8px;border-radius:50%;background:${sc.color};display:inline-block;"></span>
        <span style="font-size:13px;font-weight:700;color:${sc.color};">${statusLabel}</span>
      </div>

      <!-- Doctor info -->
      <div style="display:flex;align-items:center;gap:14px;padding:16px;background:#f9f9f9;border-radius:14px;margin-bottom:20px;">
        <div style="width:50px;height:50px;border-radius:50%;background:linear-gradient(135deg,#522546,#8B3A6B);display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:700;color:#fff;">${escHtml(getInitials(r.doctorName||'DR'))}</div>
        <div>
          <div style="font-size:15px;font-weight:700;">${escHtml(r.doctorName || '—')}</div>
          <div style="font-size:12px;color:#888;margin-top:2px;">Submitted: ${date}</div>
        </div>
      </div>

      <!-- Spec change -->
      <div style="display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:12px;margin-bottom:20px;">
        <div style="padding:14px;background:#f9f9f9;border-radius:12px;text-align:center;">
          <div style="font-size:10px;font-weight:700;color:#aaa;text-transform:uppercase;margin-bottom:6px;">Current</div>
          <div style="font-size:14px;font-weight:700;color:var(--text-primary);">${escHtml(r.oldSpecialization || '—')}</div>
        </div>
        <div style="font-size:22px;color:#888;">â†’</div>
        <div style="padding:14px;background:#f3e5f5;border-radius:12px;text-align:center;border:2px solid var(--primary,#880E4F)20;">
          <div style="font-size:10px;font-weight:700;color:var(--primary,#880E4F);text-transform:uppercase;margin-bottom:6px;">Requested</div>
          <div style="font-size:14px;font-weight:700;color:var(--primary,#880E4F);">${escHtml(r.requestedSpecialization || '—')}</div>
        </div>
      </div>

      <!-- Documents -->
      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:700;margin-bottom:12px;"> Supporting Documents (${(r.documents||[]).length})</div>
        ${docHtml}
      </div>

      ${remarksHtml}

      <!-- Action buttons -->
      ${isPending ? `
        <div style="margin-top:20px;">
          <div style="display:flex;gap:10px;margin-bottom:10px;">
            <button onclick="approveSpecRequestFromModal('${r.id}')" style="flex:1;padding:13px;background:#2e7d32;color:#fff;border:none;border-radius:12px;font-size:14px;font-weight:700;cursor:pointer;">✓ Approve & Update Specialization</button>
          </div>
          <div style="display:flex;gap:10px;">
            <button onclick="setSpecRequestUnderReview('${r.id}')" style="flex:1;padding:13px;background:#e65100;color:#fff;border:none;border-radius:12px;font-size:14px;font-weight:700;cursor:pointer;"> Mark Under Review</button>
            <button onclick="promptRejectSpecRequestFromModal('${r.id}')" style="flex:1;padding:13px;background:#c62828;color:#fff;border:none;border-radius:12px;font-size:14px;font-weight:700;cursor:pointer;">✕ Reject</button>
          </div>
        </div>
      ` : ''}
    </div>`;
  document.body.appendChild(modal);
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
}

async function approveSpecRequestFromModal(id) {
  if (!(await showConfirm('Approve this specialization change? This will update the doctor\'s specialization immediately.'))) return;
  document.getElementById('sr-modal')?.remove();
  await _doApproveSpecRequest(id);
}

async function _doApproveSpecRequest(id) {
  if (!canApproveRegistrations()) { showToast('Only Directors can approve specialization requests.'); return; }
  const r = allSpecRequests.find(x => x.id === id);
  if (!r) return;
  try {
    const batch = db.batch();
    // Update the request status
    batch.update(db.collection('doctor_specialization_requests').doc(id), {
      status: 'approved',
      approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    // Update the doctor's actual specialization
    batch.update(db.collection('doctors').doc(r.doctorId), {
      specialty:       r.requestedSpecialization,
      specialisation:  r.requestedSpecialization,
      updatedAt:       firebase.firestore.FieldValue.serverTimestamp(),
    });
    await batch.commit();
    showToast(`Specialization approved! Doctor is now a ${r.requestedSpecialization}.`);
  } catch (err) {
    showToast('Error: ' + err.message);
  }
}

async function setSpecRequestUnderReview(id) {
  document.getElementById('sr-modal')?.remove();
  await db.collection('doctor_specialization_requests').doc(id).update({ status: 'under_review' });
  showToast('Request marked as Under Review.');
}

function promptRejectSpecRequestFromModal(id) {
  document.getElementById('sr-modal')?.remove();
  const r = allSpecRequests.find(x => x.id === id);
  if (!r) return;
  _showRejectDialog(id, r);
}

function _showRejectDialog(id, r) {
  document.getElementById('sr-reject-dialog')?.remove();
  const dialog = document.createElement('div');
  dialog.id = 'sr-reject-dialog';
  dialog.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;';
  dialog.innerHTML = `
    <div style="background:#fff;border-radius:16px;width:100%;max-width:420px;padding:24px;">
      <h3 style="font-size:16px;font-weight:700;margin:0 0 6px;">Reject Specialization Request</h3>
      <p style="font-size:13px;color:#666;margin:0 0 16px;">Please provide a reason. The doctor will be notified.</p>
      <textarea id="sr-reject-reason" placeholder="e.g. Documents are not clear, please resubmit..." rows="4"
        style="width:100%;padding:10px 12px;border:1px solid #e0e0e0;border-radius:10px;font-family:inherit;font-size:13px;resize:none;box-sizing:border-box;"></textarea>
      <div style="display:flex;gap:10px;margin-top:14px;">
        <button onclick="document.getElementById('sr-reject-dialog').remove()"
          style="flex:1;padding:11px;border:1px solid #e0e0e0;background:#fff;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;">Cancel</button>
        <button onclick="_submitRejectSpecRequest('${id}')"
          style="flex:1;padding:11px;background:#c62828;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">Reject Request</button>
      </div>
    </div>`;
  document.body.appendChild(dialog);
}

async function _submitRejectSpecRequest(id) {
  if (!canApproveRegistrations()) { showToast('Only Directors can reject specialization requests.'); return; }
  const reason = (document.getElementById('sr-reject-reason')?.value || '').trim();
  if (!reason) { alert('Please enter a rejection reason.'); return; }
  document.getElementById('sr-reject-dialog')?.remove();
  try {
    await db.collection('doctor_specialization_requests').doc(id).update({
      status: 'rejected',
      adminRemarks: reason,
    });
    showToast('Request rejected. Doctor has been notified.');
  } catch (err) {
    showToast('Error: ' + err.message);
  }
}

// Doctors search & filter
document.getElementById('doctor-search')?.addEventListener('input', debounce(filterDoctorsTable, 180));
document.getElementById('doctor-type-filter')?.addEventListener('change', filterDoctorsTable);
document.getElementById('doctor-status-filter')?.addEventListener('change', filterDoctorsTable);

// Populate the add-doctor specialty dropdown on load
onDoctorTypeChange();

// ============================================
//   PATIENTS  (real-time — reads from 'users' collection)
// ============================================
let allPatients = [];
const PATIENTS_PAGE_LIMIT = 500;
let _patientsListener = null;

function loadPatients() {
  if (_patientsListener) _patientsListener();
  // Latest PATIENTS_PAGE_LIMIT patients only: listening to the whole collection
  // downloads every patient into the browser at scale. Older patients are
  // reachable through the global search (server-side name prefix query).
  // The overview total comes from the getPatientCount function, not this list.
  _patientsListener = db.collection('users')
    .orderBy('createdAt', 'desc')
    .limit(PATIENTS_PAGE_LIMIT)
    .onSnapshot(snap => {
      allPatients = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      filterPatients();
      buildPatientChart(allPatients);
      const tbl = document.getElementById('patients-tbody');
      const wrap = tbl && tbl.closest('table');
      if (wrap) {
        let note = document.getElementById('patients-limit-note');
        if (!note) {
          note = document.createElement('div');
          note.id = 'patients-limit-note';
          note.style.cssText = 'font-size:12px;color:#6b7280;padding:8px 4px;';
          wrap.parentNode.insertBefore(note, wrap);
        }
        note.textContent = snap.size >= PATIENTS_PAGE_LIMIT
          ? 'Showing the latest ' + PATIENTS_PAGE_LIMIT + ' patients. Use the global search to find any other patient.'
          : '';
      }
    }, err => console.error('Patients load error:', err));
}

const PATIENTS_SORT_GETTERS = {
  name: p => (p.name || '').toLowerCase(),
  age: p => calcAge(p.dob) || 0,
  gender: p => (p.gender || '').toLowerCase(),
  joined: p => p.createdAt && p.createdAt.toDate ? p.createdAt.toDate().getTime() : 0,
};
function renderPatientsTableHead() {
  const row = document.getElementById('patients-thead-row');
  if (!row) return;
  row.innerHTML =
    sortHeaderHtml('patients', 'name', 'Patient', 'filterPatients') +
    '<th>Phone</th>' +
    sortHeaderHtml('patients', 'age', 'Age', 'filterPatients') +
    sortHeaderHtml('patients', 'gender', 'Gender', 'filterPatients') +
    '<th>Plan</th>' +
    sortHeaderHtml('patients', 'joined', 'Joined', 'filterPatients');
}
function filterPatients() {
  const q = (document.getElementById('patient-search')?.value || '').toLowerCase();
  let filtered = q
    ? allPatients.filter(p =>
        (p.name  || '').toLowerCase().includes(q) ||
        (p.phone || '').toLowerCase().includes(q) ||
        (p.email || '').toLowerCase().includes(q))
    : allPatients;
  filtered = sortedBy(filtered, 'patients', PATIENTS_SORT_GETTERS);
  renderPatientsTableHead();
  renderPatientsTable(filtered);
}

function calcAge(dob) {
  if (!dob) return '—';
  // supports DD/MM/YYYY or YYYY-MM-DD
  let d;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(dob)) {
    const [dd, mm, yyyy] = dob.split('/');
    d = new Date(`${yyyy}-${mm}-${dd}`);
  } else {
    d = new Date(dob);
  }
  if (isNaN(d)) return '—';
  const diff = Date.now() - d.getTime();
  return Math.floor(diff / (365.25 * 24 * 3600 * 1000)) + ' yrs';
}

function renderPatientsTable(patients) {
  const tbody = document.getElementById('patients-tbody');
  if (!patients.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="loading">No patients found</td></tr>';
    return;
  }
  tbody.innerHTML = patients.slice(0, pageShown('patients')).map(p => {
    const initials = getInitials(p.name || 'PT');
    const color = randomAvatarColor(p.name);
    return `<tr>
      <td><div class="user-cell">
        <div class="doc-avatar" style="background:${color.bg};color:${color.fg};">${initials}</div>
        <div><div class="user-name">${escHtml(p.name || '—')}</div><div class="user-sub">${escHtml(p.email || '')}</div></div>
      </div></td>
      <td>${escHtml(p.phone || '—')}</td>
      <td>${calcAge(p.dob)}</td>
      <td>${escHtml(p.gender || '—')}</td>
      <td>${p.isPremium ? 'â­ Premium' : 'Free'}</td>
      <td>${escHtml(formatDate(p.createdAt))}</td>
    </tr>`;
  }).join('') + loadMoreRow('patients', patients.length, 6, 'filterPatients();');
}

document.getElementById('patient-search')?.addEventListener('input', debounce(filterPatients, 180));

// ============================================
//   REVENUE
// ============================================

function renderPaymentsTable(payments) {
  const tbody = document.getElementById('payments-tbody');
  if (!payments.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="loading">No payments found</td></tr>';
    return;
  }
  // Payment docs written by the app only carry userId/doctorId (no patientName/doctorName),
  // so resolve display names from the already-loaded doctors/patients lists.
  const doctorById  = {}; allDoctors.forEach(d => { doctorById[d.id] = d; });
  const patientById = {}; allPatients.forEach(p => { patientById[p.id] = p; });
  const isPaid = s => !s || s === 'completed' || s === 'success' || s === 'paid';
  tbody.innerHTML = payments.slice(0, 50).map(p => {
    const patientName = p.patientName || patientById[p.userId]?.name || '—';
    const doctorName  = p.doctorName  || doctorById[p.doctorId]?.name  || '—';
    return `<tr>
    <td>${p.paymentId || p.id}</td>
    <td>${escHtml(patientName)}</td>
    <td>${escHtml(doctorName)}</td>
    <td>${formatCurrency(p.amount || 0)}</td>
    <td><span class="pill ${isPaid(p.status) ? 'pill-active' : 'pill-pending'}">${escHtml(capitalize(p.status||'pending'))}</span></td>
    <td>${escHtml(formatDate(p.createdAt))}</td>
  </tr>`;
  }).join('');
}

// ============================================
//   MEDICINES — REALTIME (drives both the Medicines tab and the
//   Overview "top medicines" widget from one live prescriptions listener)
// ============================================
let _prescriptionsListener = null;

function loadMedicines() { initPrescriptionsListener(); }
function loadTopMedicinesOverview() { initPrescriptionsListener(); }

function initPrescriptionsListener() {
  if (_prescriptionsListener) return; // already live — both callers share the one listener
  // Top medicines among the latest 1000 prescriptions (a whole-collection listener would not scale).
  _prescriptionsListener = db.collection('prescriptions').orderBy('createdAt', 'desc').limit(1000).onSnapshot(snap => {
    const medicineCount = {};
    snap.forEach(doc => {
      const meds = doc.data().medicines || [];
      meds.forEach(m => {
        const name = m.medicineName || m.name || m;
        medicineCount[name] = (medicineCount[name] || 0) + 1;
      });
    });
    const sorted = Object.entries(medicineCount).sort((a,b) => b[1]-a[1]);

    renderMedicinesTable(sorted.slice(0, 15));
    buildMedicinesChart(sorted.slice(0, 8));
    renderTopMedicinesOverview(sorted.slice(0, 5));
  }, err => {
    console.error('prescriptions listener error:', err);
    const tbody = document.getElementById('medicines-tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="3" class="loading">Couldn\'t load medicines — try refreshing.</td></tr>';
    const el = document.getElementById('top-medicines-list');
    if (el) el.innerHTML = '<div class="empty-state"><p>Couldn\'t load medicines data</p></div>';
  });
}

function renderTopMedicinesOverview(sorted) {
  const el = document.getElementById('top-medicines-list');
  if (!el) return;
  const colors = ['#522546','#2E7D32','#F57F17','#C62828','#8B3A6B'];
  if (!sorted.length) { el.innerHTML = '<div class="empty-state"><p>No prescription data</p></div>'; return; }
  const max = sorted[0][1];
  el.innerHTML = sorted.map(([name, count], i) => `
    <div class="mini-bar-row">
      <span class="mini-bar-label">${escHtml(name)}</span>
      <div class="mini-bar-wrap"><div class="mini-bar-fill" style="width:${Math.round(count/max*100)}%;background:${colors[i]};"></div></div>
      <span class="mini-bar-count">${count.toLocaleString()}</span>
    </div>`).join('');
}

function renderMedicinesTable(sorted) {
  const tbody = document.getElementById('medicines-tbody');
  if (!sorted.length) { tbody.innerHTML = '<tr><td colspan="3" class="loading">No prescription data</td></tr>'; return; }
  const max = sorted[0][1];
  tbody.innerHTML = sorted.map(([name, count], i) => `<tr>
    <td>${i+1}</td>
    <td>${escHtml(name)}</td>
    <td>
      <div style="display:flex;align-items:center;gap:8px;">
        <div style="flex:1;height:6px;background:var(--border);border-radius:99px;overflow:hidden;">
          <div style="width:${Math.round(count/max*100)}%;height:100%;background:#522546;border-radius:99px;"></div>
        </div>
        <span style="font-size:12px;color:var(--text-muted);min-width:36px;">${count.toLocaleString()}</span>
      </div>
    </td>
  </tr>`).join('');
}

// ============================================
//   PRESCRIPTION LOOKUP
// ============================================

async function lookupPrescription() {
  const input = document.getElementById('rx-lookup-input');
  const statusEl = document.getElementById('rx-lookup-status');
  const resultCard = document.getElementById('rx-result-card');

  const rxId = (input?.value || '').trim().toUpperCase();
  if (!rxId) { if (statusEl) statusEl.textContent = 'Please enter an Rx ID.'; return; }

  if (statusEl) statusEl.innerHTML = '<i class="ti ti-loader-2" style="animation:spin 1s linear infinite;"></i> Searching…';
  if (resultCard) resultCard.style.display = 'none';

  try {
    const snap = await db.collection('prescriptions').where('rxId', '==', rxId).limit(1).get();
    if (snap.empty) {
      if (statusEl) statusEl.innerHTML =
        '<span style="color:var(--danger);"><i class="ti ti-circle-x"></i> No prescription found with Rx ID: <strong>' + escHtml(rxId) + '</strong></span>';
      return;
    }
    if (statusEl) statusEl.innerHTML =
      '<span style="color:var(--success);"><i class="ti ti-circle-check"></i> Prescription found.</span>';
    renderPrescriptionResult(snap.docs[0].data());
  } catch (e) {
    if (statusEl) statusEl.innerHTML = '<span style="color:var(--danger);">Error: ' + escHtml(String(e)) + '</span>';
  }
}

function clearPrescriptionLookup() {
  const input = document.getElementById('rx-lookup-input');
  const statusEl = document.getElementById('rx-lookup-status');
  const resultCard = document.getElementById('rx-result-card');
  if (input) input.value = '';
  if (statusEl) statusEl.textContent = '';
  if (resultCard) resultCard.style.display = 'none';
}

function renderPrescriptionResult(rx) {
  const resultCard = document.getElementById('rx-result-card');
  const rxIdEl = document.getElementById('rx-result-id');
  if (rxIdEl) rxIdEl.textContent = 'Rx  ' + (rx.rxId || '—');

  const pill = document.getElementById('rx-result-status-pill');
  if (pill) {
    pill.className = 'pill ' + (rx.status === 'active' ? 'pill-active' : 'pill-pending');
    pill.textContent = rx.status || 'active';
  }

  setText('rx-doctor-name', 'Dr. ' + (rx.doctorName || '—'));
  setText('rx-doctor-spec', rx.doctorSpecialty || '');
  setText('rx-doctor-reg', rx.doctorRegNo ? 'Reg. No: ' + rx.doctorRegNo : '');
  setText('rx-doctor-hospital', rx.doctorHospital || '');
  setText('rx-patient-name', rx.patientName || '—');
  const info = [rx.patientAge, rx.patientGender].filter(Boolean).join('  •  ');
  setText('rx-patient-info', info);
  setText('rx-patient-phone', rx.patientPhone ? '📞 ' + rx.patientPhone : '');

  const dateEl = document.getElementById('rx-date');
  if (dateEl) dateEl.textContent = rx.createdAt ? formatDate(rx.createdAt) : '—';

  setText('rx-diagnosis', rx.diagnosis || '—');

  const cWrap = document.getElementById('rx-complaints-wrap');
  if (cWrap) { cWrap.style.display = rx.chiefComplaints ? 'block' : 'none'; setText('rx-complaints', rx.chiefComplaints || ''); }

  const tbody = document.getElementById('rx-medicines-tbody');
  if (tbody) {
    const meds = rx.medicines || [];
    if (!meds.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="padding:10px;color:var(--text-muted);">No medicines</td></tr>';
    } else {
      tbody.innerHTML = meds.map((m, i) => {
        const name = (m.medicineName || m.name || '').toUpperCase();
        const strength = m.strength || m.dosage || '';
        const dose = [m.morning && 'M', m.afternoon && 'A', m.night && 'N'].filter(Boolean).join('-') || m.frequency || '';
        const bg = i % 2 === 1 ? 'background:#fafafa;' : '';
        return `<tr style="${bg}">
          <td style="padding:7px 10px;">${i + 1}</td>
          <td style="padding:7px 10px;font-weight:600;">${escHtml(name)}</td>
          <td style="padding:7px 10px;">${escHtml(strength)}</td>
          <td style="padding:7px 10px;">${escHtml(dose)}</td>
          <td style="padding:7px 10px;">${escHtml(m.duration || '')}</td>
          <td style="padding:7px 10px;">${escHtml(m.foodTiming || m.timing || '')}</td>
        </tr>`;
      }).join('');
    }
  }

  const invWrap = document.getElementById('rx-investigations-wrap');
  const invEl = document.getElementById('rx-investigations');
  const invs = rx.investigations || [];
  if (invWrap && invEl) {
    invWrap.style.display = invs.length ? 'block' : 'none';
    invEl.innerHTML = invs.map(inv =>
      `<span style="background:#e0f7fa;color:#00838F;border:1px solid #b2ebf2;border-radius:6px;padding:4px 10px;font-size:12px;font-weight:600;">${escHtml(inv)}</span>`
    ).join('');
  }

  const instrWrap = document.getElementById('rx-instructions-wrap');
  if (instrWrap) { instrWrap.style.display = rx.specialInstructions ? 'block' : 'none'; setText('rx-instructions', rx.specialInstructions || ''); }

  const fuWrap = document.getElementById('rx-followup-wrap');
  if (fuWrap) {
    fuWrap.style.display = rx.followUpRequired ? 'block' : 'none';
    setText('rx-followup-days', rx.followUpDays ? 'Visit after ' + rx.followUpDays + ' days' : '');
  }

  const sigWrap = document.getElementById('rx-signature-wrap');
  const sigImg = document.getElementById('rx-signature-img');
  if (sigWrap && sigImg) {
    if (rx.doctorSignatureUrl) { sigImg.src = rx.doctorSignatureUrl; sigWrap.style.display = 'block'; }
    else { sigWrap.style.display = 'none'; }
  }

  if (resultCard) resultCard.style.display = 'block';
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

// ============================================
//   SUPPORT TICKETS
// ============================================
let allTickets = [];

// Tickets can be raised by a doctor (doctorId/doctorName) or a patient
// (userId/patientName) — both write into the same `support_tickets`
// collection, distinguished by the `role` field (or inferred from which
// id field is present, for tickets written before `role` existed).
function ticketRaisedBy(t) {
  const role = t.role || (t.doctorId ? 'doctor' : (t.userId ? 'patient' : null));
  return { role, name: t.doctorName || t.patientName || 'User', phone: t.phone || '' };
}
function ticketRoleBadge(role) {
  if (role === 'doctor')  return '<span style="display:inline-block;background:#E3F2FD;color:#1565C0;font-size:9px;font-weight:700;padding:2px 6px;border-radius:8px;margin-left:6px;vertical-align:middle;">DOCTOR</span>';
  if (role === 'patient') return '<span style="display:inline-block;background:#E8F5E9;color:#2E7D32;font-size:9px;font-weight:700;padding:2px 6px;border-radius:8px;margin-left:6px;vertical-align:middle;">PATIENT</span>';
  return '';
}


// Renders the Overview "recent tickets" widget from an already-loaded ticket
// list — kept live by being called from loadTicketsRealtime's onSnapshot below,
// rather than running its own one-time fetch.
function renderRecentTickets(openTickets) {
  const el = document.getElementById('recent-tickets');
  if (!el) return;
  if (!openTickets.length) {
    el.innerHTML = '<div class="empty-state" style="padding:24px 0;"><div class="empty-icon"><i class="ti ti-circle-check" style="color:#1e8e3e;"></i></div><p style="color:#1e8e3e;font-weight:600;">No open tickets right now</p></div>';
    return;
  }
  const prioConfig = {
    high:   { bg: 'var(--danger-light)',  fg: 'var(--danger)',  icon: 'ti-alert-circle' },
    medium: { bg: 'var(--warning-light)', fg: 'var(--warning)', icon: 'ti-alert-triangle' },
    low:    { bg: 'var(--info-light)',    fg: 'var(--info)',    icon: 'ti-info-circle' },
  };
  el.innerHTML = openTickets.slice(0, 4).map(t => {
    const cfg = prioConfig[t.priority] || prioConfig.medium;
    const src = ticketRaisedBy(t);
    return `
    <div class="ticket-item">
      <div class="ticket-ico" style="background:${cfg.bg};color:${cfg.fg};">
        <i class="ti ${cfg.icon}"></i>
      </div>
      <div class="ticket-body">
        <div class="ticket-title">${escHtml(t.category ? capitalize(t.category) : (t.description || 'Support request'))}</div>
        <div class="ticket-meta">${escHtml(src.name)}${ticketRoleBadge(src.role)} &middot; ${escHtml(t.priority||'medium')} priority &middot; ${escHtml(formatDate(t.createdAt))}</div>
      </div>
      <span class="pill pill-pending" style="flex-shrink:0;font-size:10px;">Open</span>
    </div>`;
  }).join('');
}
function renderTicketsTable(tickets) {
  const tbody = document.getElementById('tickets-tbody');
  if (!tickets.length) { tbody.innerHTML = '<tr><td colspan="7" class="loading">No tickets found</td></tr>'; return; }
  tbody.innerHTML = tickets.slice(0, pageShown('tickets')).map(t => {
    const prioClass = t.priority === 'high' ? 'suspended' : t.priority === 'medium' ? 'pending' : 'review';
    const statusClass = t.status === 'open' ? 'pending' : 'active';
    const src = ticketRaisedBy(t);
    return `<tr>
      <td>${t.id.slice(0,8)}...</td>
      <td style="max-width:200px;">
        <div style="font-weight:600;">${escHtml(t.category || '—')}</div>
        ${t.description ? `<div style="font-size:11px;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:200px;" title="${escHtml(t.description)}">${escHtml(t.description)}</div>` : ''}
      </td>
      <td>
        <div class="user-name">${escHtml(src.name)}${ticketRoleBadge(src.role)}</div>
        <div class="user-sub">${escHtml(src.phone || '')}</div>
      </td>
      <td><span class="pill pill-${prioClass}">${escHtml(capitalize(t.priority||'low'))}</span></td>
      <td><span class="pill pill-${statusClass}">${escHtml(capitalize(t.status||'open'))}</span></td>
      <td>${escHtml(formatDate(t.createdAt))}</td>
      <td>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          ${t.status === 'open' ? `<button class="btn btn-approve" onclick="resolveTicket('${t.id}', this)">Resolve</button>` : ''}
          <button class="btn btn-outline" onclick="viewTicketDetail('${t.id}')">View</button>
        </div>
      </td>
    </tr>`;
  }).join('') + loadMoreRow('tickets', tickets.length, 7, 'filterTickets();');
}

async function resolveTicket(id, btn) {
  btn.disabled = true; btn.textContent = '...';
  try {
    await db.collection('support_tickets').doc(id).update({
      status: 'resolved',
      resolvedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast('Ticket resolved!');
  } catch (err) {
    console.error('resolveTicket error:', err);
    showToast('Failed to resolve ticket. Please try again.');
    btn.disabled = false; btn.textContent = 'Resolve';
  }
}

function viewTicketDetail(id) {
  const t = allTickets.find(x => x.id === id);
  if (!t) return;

  document.getElementById('ticket-detail-modal')?.remove();

  const src = ticketRaisedBy(t);
  const status = t.status || 'open';
  const prioClass = t.priority === 'high' ? 'suspended' : t.priority === 'medium' ? 'pending' : 'review';

  const modal = document.createElement('div');
  modal.id = 'ticket-detail-modal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:20px;width:100%;max-width:520px;max-height:90vh;overflow-y:auto;padding:28px;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <h2 style="font-size:18px;font-weight:700;margin:0;">Ticket Detail</h2>
        <button onclick="document.getElementById('ticket-detail-modal').remove()" style="border:none;background:none;font-size:22px;cursor:pointer;color:#666;">&times;</button>
      </div>

      <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;flex-wrap:wrap;">
        <span class="pill pill-${prioClass}">${escHtml(capitalize(t.priority||'low'))} priority</span>
        <span class="pill pill-${status === 'open' ? 'pending' : 'active'}">${escHtml(capitalize(status))}</span>
        ${ticketRoleBadge(src.role)}
      </div>

      <div style="padding:12px;background:#f9f9f9;border-radius:12px;margin-bottom:14px;">
        <div style="font-size:11px;font-weight:600;color:#888;margin-bottom:4px;">RAISED BY</div>
        <div style="font-weight:600;font-size:14px;">${escHtml(src.name)}</div>
        <div style="font-size:12px;color:#666;">${escHtml(src.phone || '—')}</div>
      </div>

      <div style="margin-bottom:14px;">
        <div style="font-size:11px;font-weight:600;color:#888;margin-bottom:4px;">CATEGORY</div>
        <div style="font-weight:600;font-size:14px;margin-bottom:10px;">${escHtml(t.category || '—')}</div>
        <div style="font-size:11px;font-weight:600;color:#888;margin-bottom:4px;">DESCRIPTION</div>
        <div style="font-size:13px;line-height:1.6;white-space:pre-wrap;">${escHtml(t.description || '—')}</div>
      </div>

      ${t.attachmentUrl ? `
      <div style="margin-bottom:14px;">
        <div style="font-size:11px;font-weight:600;color:#888;margin-bottom:6px;">ATTACHMENT</div>
        <a href="${escHtml(t.attachmentUrl)}" target="_blank" rel="noopener">
          <img src="${escHtml(t.attachmentUrl)}" style="max-width:100%;border-radius:12px;border:1px solid var(--border);" />
        </a>
      </div>` : ''}

      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:14px;">
        Submitted ${escHtml(formatDate(t.createdAt))}${t.resolvedAt ? ` &middot; Resolved ${escHtml(formatDate(t.resolvedAt))}` : ''}
      </div>

      <div style="margin-bottom:16px;">
        <div style="font-size:11px;font-weight:600;color:#888;margin-bottom:6px;">ADMIN NOTES</div>
        <textarea id="ticket-notes-input" rows="3" style="width:100%;border:1px solid var(--border);border-radius:10px;padding:10px;font-size:13px;font-family:inherit;resize:vertical;" placeholder="Internal notes (not visible to the user)...">${escHtml(t.adminNotes || '')}</textarea>
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-outline" style="flex:1;" onclick="saveTicketAdminNotes('${t.id}', this)">Save Notes</button>
        ${status === 'open' ? `<button class="btn btn-approve" style="flex:1;" onclick="resolveTicket('${t.id}', this);document.getElementById('ticket-detail-modal').remove();">Resolve Ticket</button>` : ''}
        <button class="btn btn-outline" onclick="document.getElementById('ticket-detail-modal').remove()">Close</button>
      </div>
    </div>`;

  document.body.appendChild(modal);
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
}

async function saveTicketAdminNotes(id, btn) {
  const input = document.getElementById('ticket-notes-input');
  if (!input) return;
  btn.disabled = true; btn.textContent = 'Saving...';
  try {
    await db.collection('support_tickets').doc(id).update({
      adminNotes: input.value,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast('Notes saved!');
  } catch (err) {
    showToast('Failed to save notes: ' + err.message);
  } finally {
    btn.disabled = false; btn.textContent = 'Save Notes';
  }
}

function filterTickets() {
  const val = document.getElementById('ticket-filter')?.value || 'all';
  const filtered = val === 'all' ? allTickets : allTickets.filter(t =>
    t.status === val || t.priority === val || ticketRaisedBy(t).role === val
  );
  renderTicketsTable(filtered);
}
document.getElementById('ticket-filter')?.addEventListener('change', filterTickets);

// ============================================
//   REPORTS — REALTIME
// ============================================
// Report list + generator now live in js/panel.js (scoped Finance / Quality
// reports). Kept as a thin shim because several callers invoke it.
function loadReportsList() {
  if (typeof initScopedReports === 'function') initScopedReports();
}

// ============================================
//   CHARTS (Chart.js)
// ============================================
async function buildRevenueChart() {
  const months = getLast6Months();
  const data = await Promise.all(months.map(async m => {
    const start = new Date(m.year, m.month, 1);
    const end   = new Date(m.year, m.month + 1, 1);
    const snap  = await db.collection('payments').where('createdAt', '>=', start).where('createdAt', '<', end).get();
    let total = 0;
    snap.forEach(d => { total += d.data().amount || 0; });
    return total;
  }));

  const ctx = document.getElementById('revenue-chart');
  if (!ctx) return;
  if (window._revChart) window._revChart.destroy();

  // Premium gradient fill for the chart
  const canvas = ctx;
  const gradient = canvas.getContext ? canvas.getContext('2d').createLinearGradient(0, 0, 0, 220) : null;
  if (gradient) {
    gradient.addColorStop(0, 'rgba(82,37,70,0.85)');
    gradient.addColorStop(1, 'rgba(139,58,107,0.4)');
  }

  window._revChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: months.map(m => m.label),
      datasets: [{
        label: 'Revenue',
        data,
        backgroundColor: gradient || 'rgba(82,37,70,0.8)',
        borderRadius: 8,
        borderSkipped: false,
        hoverBackgroundColor: '#522546',
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: ctx => ' ₹' + ctx.parsed.y.toLocaleString('en-IN')
          },
          backgroundColor: '#1A0C17',
          titleColor: '#fff',
          bodyColor: 'rgba(255,255,255,0.85)',
          cornerRadius: 8,
          padding: 10,
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { font: { size: 11, family: 'DM Sans' }, color: '#9E879A' },
          border: { display: false }
        },
        y: {
          ticks: {
            callback: v => '₹' + formatShort(v),
            font: { size: 11, family: 'DM Sans' }, color: '#9E879A'
          },
          grid: { color: 'rgba(228,216,224,0.5)', drawBorder: false },
          border: { display: false }
        }
      },
      animation: { duration: 700, easing: 'easeOutQuart' },
      interaction: { intersect: false, mode: 'index' },
    }
  });
}

function buildPatientChart(patients) {
  const monthly = {};
  patients.forEach(p => {
    if (!p.createdAt) return;
    const d = p.createdAt.toDate ? p.createdAt.toDate() : new Date(p.createdAt);
    const key = d.toLocaleString('default', { month: 'short', year: '2-digit' });
    monthly[key] = (monthly[key] || 0) + 1;
  });
  const labels = Object.keys(monthly).slice(-6);
  const data   = labels.map(l => monthly[l]);
  const ctx = document.getElementById('patient-chart');
  if (!ctx) return;
  if (window._patChart) window._patChart.destroy();
  window._patChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{ label: 'New Patients', data, borderColor: '#1e8e3e', backgroundColor: 'rgba(30,142,62,0.1)', fill: true, tension: 0.4, pointRadius: 4, pointBackgroundColor: '#1e8e3e' }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { x: { grid: { display: false } }, y: { grid: { color: 'rgba(0,0,0,0.05)' } } }
    }
  });
}

function buildRevenueDetailChart(payments) {
  const months = getLast6Months();
  const consultData = [], subscData = [], commData = [];
  months.forEach(m => {
    const mPayments = payments.filter(p => {
      const d = p.createdAt?.toDate ? p.createdAt.toDate() : new Date(p.createdAt || 0);
      return d.getMonth() === m.month && d.getFullYear() === m.year;
    });
    consultData.push(mPayments.filter(p => p.type === 'consultation').reduce((s,p) => s + (p.amount||0), 0));
    subscData.push(mPayments.filter(p => p.type === 'subscription').reduce((s,p) => s + (p.amount||0), 0));
    commData.push(mPayments.filter(p => p.type === 'commission').reduce((s,p) => s + (p.amount||0), 0));
  });
  const ctx = document.getElementById('revenue-detail-chart');
  if (!ctx) return;
  if (window._revDetailChart) window._revDetailChart.destroy();
  window._revDetailChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: months.map(m => m.label),
      datasets: [
        { label: 'Consultations', data: consultData, backgroundColor: '#522546', borderRadius: 4 },
        { label: 'Subscriptions', data: subscData,   backgroundColor: '#1e8e3e', borderRadius: 4 },
        { label: 'Platform fee',  data: commData,     backgroundColor: '#f29900', borderRadius: 4 }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'top', labels: { font: { size: 11 }, boxWidth: 10 } } },
      scales: {
        x: { stacked: true, grid: { display: false } },
        y: { stacked: true, ticks: { callback: v => '₹' + formatShort(v) }, grid: { color: 'rgba(0,0,0,0.05)' } }
      }
    }
  });
}

function buildMedicinesChart(sorted) {
  const ctx = document.getElementById('medicines-chart');
  if (!ctx) return;
  if (window._medChart) window._medChart.destroy();
  window._medChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: sorted.map(([name]) => name),
      datasets: [{ label: 'Prescriptions', data: sorted.map(([,c]) => c), backgroundColor: '#7b61ff', borderRadius: 6 }]
    },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { color: 'rgba(0,0,0,0.05)' } },
        y: { grid: { display: false }, ticks: { font: { size: 11 } } }
      }
    }
  });
}

// ============================================
//   BANNERS
// ============================================
let allBanners = [];
let _editingBannerId = null;

document.getElementById('banner-filter')?.addEventListener('change', e => {
  const val = e.target.value;
  const now = new Date();
  let filtered = allBanners;
  if (val === 'active')    filtered = allBanners.filter(b => isBannerActive(b, now));
  else if (val === 'disabled')   filtered = allBanners.filter(b => !b.isEnabled);
  else if (val === 'scheduled')  filtered = allBanners.filter(b => b.isEnabled && b.startDate && b.startDate.toDate() > now);
  else if (val === 'expired')    filtered = allBanners.filter(b => b.endDate && b.endDate.toDate() < now);
  renderBannersList(filtered);
});

function isBannerActive(b, now = new Date()) {
  if (!b.isEnabled) return false;
  if (b.startDate && b.startDate.toDate() > now) return false;
  if (b.endDate   && b.endDate.toDate()   < now) return false;
  return true;
}

function getBannerStatusBadge(b) {
  const now = new Date();
  if (!b.isEnabled) return '<span class="pill pill-suspended">Disabled</span>';
  if (b.startDate && b.startDate.toDate() > now) return '<span class="pill pill-scheduled">Scheduled</span>';
  if (b.endDate   && b.endDate.toDate()   < now) return '<span class="pill pill-expired">Expired</span>';
  return '<span class="pill pill-active">Active</span>';
}

function renderBannersList(banners) {
  const el = document.getElementById('banners-list');
  if (!banners.length) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon"><i class="ti ti-speakerphone"></i></div><p>No banners yet — create one above.</p></div>';
    return;
  }
  el.innerHTML = banners.map(b => {
    const title = b.title ? escHtml(b.title) : '<em style="color:var(--text-muted)">Untitled Banner</em>';
    const startStr = b.startDate ? formatDate(b.startDate) : null;
    const endStr   = b.endDate   ? formatDate(b.endDate)   : null;
    const dateRange = (startStr || endStr)
      ? `${startStr || 'Anytime'} â†’ ${endStr || 'No end date'}`
      : 'No date restriction';
    const ctaChip = b.ctaText
      ? `<span class="banner-cta-chip">CTA: ${escHtml(b.ctaText)}</span>`
      : '';
    const orderChip = `<span class="banner-cta-chip">Order: ${Number.isFinite(b.order) ? b.order : 0}</span>`;
    const thumb = b.imageUrl
      ? `<img class="banner-thumb" src="${escHtml(b.imageUrl)}" alt="${escHtml(b.title || 'Banner')}" loading="lazy" />`
      : '<div class="banner-thumb-placeholder"><i class="ti ti-photo"></i></div>';
    return `
    <div class="banner-card" id="banner-card-${b.id}">
      ${thumb}
      <div class="banner-info">
        <div class="banner-name">${title}</div>
        <div class="banner-meta">${dateRange}</div>
        ${ctaChip}
        ${orderChip}
        <div style="margin-top:6px;">${getBannerStatusBadge(b)}</div>
      </div>
      <div class="banner-actions">
        <label class="toggle-label" title="${b.isEnabled ? 'Click to disable' : 'Click to enable'}">
          <input type="checkbox" ${b.isEnabled ? 'checked' : ''} onchange="toggleBanner('${b.id}', this.checked)" />
          <span class="toggle-switch"></span>
        </label>
        <button class="btn btn-outline" onclick="editBanner('${b.id}')" title="Edit banner">
          <i class="ti ti-edit"></i>
        </button>
        <button class="btn btn-reject" onclick="deleteBanner('${b.id}', ${escJsAttr(b.storagePath||'')}, this)" title="Delete banner">
          <i class="ti ti-trash"></i>
        </button>
      </div>
    </div>`;
  }).join('');
}

async function toggleBanner(id, enabled) {
  try {
    await db.collection('banners').doc(id).update({
      isEnabled: enabled,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    const banner = allBanners.find(b => b.id === id);
    if (banner) banner.isEnabled = enabled;
    showToast(enabled ? 'Banner enabled ✓' : 'Banner disabled');
    renderBannersList(allBanners);
  } catch (err) {
    showToast('Update failed: ' + err.message);
  }
}

async function deleteBanner(id, storagePath, btn) {
  if (!(await showConfirm('Delete this banner? This cannot be undone.', {danger:true}))) return;
  btn.disabled = true;
  try {
    await db.collection('banners').doc(id).delete();
    if (storagePath) {
      try { await storage.ref(storagePath).delete(); } catch (_) {} // non-fatal
    }
    showToast('Banner deleted');
    allBanners = allBanners.filter(b => b.id !== id);
    renderBannersList(allBanners);
  } catch (err) {
    btn.disabled = false;
    showToast('Delete failed: ' + err.message);
  }
}

function editBanner(id) {
  const banner = allBanners.find(b => b.id === id);
  if (!banner) return;
  _editingBannerId = id;

  document.getElementById('banner-title').value    = banner.title       || '';
  document.getElementById('banner-desc').value     = banner.description || '';
  document.getElementById('banner-cta-text').value = banner.ctaText     || '';
  document.getElementById('banner-cta-url').value  = banner.ctaUrl      || '';
  document.getElementById('banner-order').value    = Number.isFinite(banner.order) ? banner.order : 0;
  document.getElementById('banner-enabled').checked = banner.isEnabled;

  if (banner.startDate) {
    const d = banner.startDate.toDate();
    document.getElementById('banner-start-date').value = toLocalDatetimeString(d);
  }
  if (banner.endDate) {
    const d = banner.endDate.toDate();
    document.getElementById('banner-end-date').value = toLocalDatetimeString(d);
  }
  if (banner.imageUrl) {
    const img = document.getElementById('banner-preview-img');
    img.src = banner.imageUrl;
    img.style.display = 'block';
    document.getElementById('banner-upload-placeholder').style.display = 'none';
    document.getElementById('banner-remove-img').style.display = 'flex';
  }

  document.getElementById('banner-form-title').textContent = 'Edit Banner';
  document.getElementById('publish-banner-btn').innerHTML  = '<i class="ti ti-device-floppy"></i> Save Changes';
  document.getElementById('cancel-banner-btn').style.display = 'inline-flex';

  // Scroll to top of form
  document.getElementById('tab-banners').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelBannerEdit() {
  _editingBannerId = null;
  resetBannerForm();
}

function resetBannerForm() {
  _editingBannerId = null;
  document.getElementById('banner-title').value      = '';
  document.getElementById('banner-desc').value       = '';
  document.getElementById('banner-cta-text').value   = '';
  document.getElementById('banner-cta-url').value    = '';
  document.getElementById('banner-order').value      = '';
  document.getElementById('banner-start-date').value = '';
  document.getElementById('banner-end-date').value   = '';
  document.getElementById('banner-enabled').checked  = true;
  document.getElementById('banner-file-input').value = '';
  document.getElementById('banner-preview-img').style.display        = 'none';
  document.getElementById('banner-upload-placeholder').style.display = 'block';
  document.getElementById('banner-remove-img').style.display         = 'none';
  document.getElementById('banner-form-title').textContent  = 'Create New Banner';
  document.getElementById('publish-banner-btn').innerHTML   = '<i class="ti ti-upload"></i> Publish Banner';
  document.getElementById('cancel-banner-btn').style.display = 'none';
}

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_BANNER_SIZE_MB = 5;

function previewBannerImage(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    showToast('Invalid file type. Please upload JPEG, PNG, WebP, or GIF.');
    event.target.value = '';
    return;
  }
  if (file.size > MAX_BANNER_SIZE_MB * 1024 * 1024) {
    showToast(`Image too large — max ${MAX_BANNER_SIZE_MB} MB`);
    event.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = e => {
    const img = document.getElementById('banner-preview-img');
    img.src = e.target.result;
    img.style.display = 'block';
    document.getElementById('banner-upload-placeholder').style.display = 'none';
    document.getElementById('banner-remove-img').style.display = 'flex';
  };
  reader.readAsDataURL(file);
}

function removeBannerImage(e) {
  e.stopPropagation();
  document.getElementById('banner-file-input').value = '';
  const img = document.getElementById('banner-preview-img');
  img.src = '';
  img.style.display = 'none';
  document.getElementById('banner-upload-placeholder').style.display = 'block';
  document.getElementById('banner-remove-img').style.display = 'none';
}

async function publishBanner() {
  const title      = document.getElementById('banner-title').value.trim();
  const desc       = document.getElementById('banner-desc').value.trim();
  const ctaText    = document.getElementById('banner-cta-text').value.trim();
  const ctaUrl     = document.getElementById('banner-cta-url').value.trim();
  const orderVal   = document.getElementById('banner-order').value.trim();
  const order      = orderVal === '' ? 0 : (parseInt(orderVal, 10) || 0);
  const isEnabled  = document.getElementById('banner-enabled').checked;
  const startVal   = document.getElementById('banner-start-date').value;
  const endVal     = document.getElementById('banner-end-date').value;
  const fileInput  = document.getElementById('banner-file-input');
  const file       = fileInput.files[0];

  const publishBtn  = document.getElementById('publish-banner-btn');
  const progressEl  = document.getElementById('banner-upload-progress');

  if (!_editingBannerId && !file) {
    showToast('Please select a banner image');
    document.getElementById('banner-upload-zone').focus();
    return;
  }
  if (startVal && endVal && new Date(startVal) >= new Date(endVal)) {
    showToast('End date must be after start date');
    return;
  }

  publishBtn.disabled = true;

  let imageUrl    = '';
  let storagePath = '';

  if (_editingBannerId && !file) {
    const existing = allBanners.find(b => b.id === _editingBannerId);
    imageUrl    = existing?.imageUrl    || '';
    storagePath = existing?.storagePath || '';
  }

  if (file) {
    progressEl.style.display = 'flex';
    publishBtn.style.display = 'none';
    const safeName  = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    storagePath     = `banners/${Date.now()}_${safeName}`;
    const fileRef   = storage.ref(storagePath);
    const task      = fileRef.put(file, { contentType: file.type });

    try {
      await new Promise((resolve, reject) => task.on('state_changed', null, reject, resolve));
      imageUrl = await fileRef.getDownloadURL();
    } catch (err) {
      showToast('Upload failed: ' + err.message);
      progressEl.style.display = 'none';
      publishBtn.style.display = 'inline-flex';
      publishBtn.disabled = false;
      return;
    }
    progressEl.style.display = 'none';
    publishBtn.style.display = 'inline-flex';
  }

  const data = {
    title:       title || null,
    description: desc  || null,
    imageUrl,
    storagePath,
    ctaText:  ctaText || null,
    ctaUrl:   ctaUrl  || null,
    order,
    isEnabled,
    startDate: startVal ? firebase.firestore.Timestamp.fromDate(new Date(startVal)) : null,
    endDate:   endVal   ? firebase.firestore.Timestamp.fromDate(new Date(endVal))   : null,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    createdBy: auth.currentUser?.email || 'admin',
  };

  try {
    if (_editingBannerId) {
      await db.collection('banners').doc(_editingBannerId).update(data);
      showToast('Banner updated ✓');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('banners').add(data);
      showToast('Banner published ✓');
    }
    resetBannerForm();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    publishBtn.disabled = false;
  }
}

// Drag-and-drop support on upload zone
(function setupBannerDragDrop() {
  document.addEventListener('DOMContentLoaded', () => {
    const zone = document.getElementById('banner-upload-zone');
    if (!zone) return;
    zone.addEventListener('dragover',  e => { e.preventDefault(); zone.classList.add('drag-over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
    zone.addEventListener('drop', e => {
      e.preventDefault();
      zone.classList.remove('drag-over');
      const file = e.dataTransfer?.files?.[0];
      if (file && file.type.startsWith('image/')) {
        const dt = new DataTransfer();
        dt.items.add(file);
        document.getElementById('banner-file-input').files = dt.files;
        previewBannerImage({ target: { files: dt.files, value: '' } });
      } else {
        showToast('Please drop an image file');
      }
    });
    zone.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        document.getElementById('banner-file-input').click();
      }
    });
  });
})();

// ============================================
//   UTILITIES
// ============================================
function getInitials(name) {
  return name.split(' ').filter(Boolean).map(w => w[0]).join('').slice(0,2).toUpperCase();
}

const avatarColors = [
  { bg: '#F5E6F0', fg: '#522546' }, { bg: '#E8F5E9', fg: '#2E7D32' },
  { bg: '#FFF8E1', fg: '#F57F17' }, { bg: '#FFEBEE', fg: '#C62828' },
  { bg: '#F9EBF5', fg: '#8B3A6B' }, { bg: '#E3F2FD', fg: '#1565C0' }
];
function randomAvatarColor(seed = '') {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % avatarColors.length;
  return avatarColors[Math.abs(h) % avatarColors.length];
}

function capitalize(str) { return str ? str.charAt(0).toUpperCase() + str.slice(1) : ''; }

function formatCurrency(amount) {
  if (amount >= 10000000) return '₹' + (amount / 10000000).toFixed(1) + 'Cr';
  if (amount >= 100000) return '₹' + (amount / 100000).toFixed(1) + 'L';
  if (amount >= 1000) return '₹' + (amount / 1000).toFixed(1) + 'K';
  return '₹' + Math.round(amount);
}

function formatShort(v) {
  if (v >= 100000) return (v/100000).toFixed(0) + 'L';
  if (v >= 1000)   return (v/1000).toFixed(0) + 'K';
  return v;
}

function formatDate(val) {
  if (!val) return '—';
  const d = val.toDate ? val.toDate() : new Date(val);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function getLast6Months() {
  const result = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    result.push({ year: d.getFullYear(), month: d.getMonth(), label: d.toLocaleString('default', { month: 'short' }) });
  }
  return result;
}

// ============================================
//   SERVICE REQUESTS — REALTIME LISTENER
// ============================================

let _allRequests         = [];
let _reqTypeFilter       = 'all';
let _requestsUnsubscribe = null;

const REQ_STATUS_KEYS = ['pending', 'accepted', 'assigned', 'in_progress', 'completed', 'rejected'];
let _reqServerCounts = null;
function initRequestsListener() {
  if (_requestsUnsubscribe) _requestsUnsubscribe();
  _requestsUnsubscribe = null;
  adminAggCached('requests', 'requests', null, 20000).then(r => {
    const c = r && r.counts;
    if (allNumbers(c, REQ_STATUS_KEYS)) {
      _reqServerCounts = c;
      startRequestsListenerBounded();
    } else {
      _reqServerCounts = null;
      startRequestsListenerLegacy();
    }
  });
}

function startRequestsListenerLegacy() {
  if (_requestsUnsubscribe) _requestsUnsubscribe();
  _requestsUnsubscribe = db.collection('service_requests')
    .orderBy('createdAt', 'desc')
    .onSnapshot(snap => {
      _allRequests = [];
      snap.forEach(doc => _allRequests.push({ id: doc.id, ...doc.data() }));
      applyRequestFilters();
      updateRequestStats();
      updateEmergencyRequestsBadge();
    }, err => console.error('Requests listener error:', err));
}

// Bounded: every still-open request (so none is ever hidden) plus the latest 300
// of any status. Totals on the stat tiles come from the server (all requests).
function startRequestsListenerBounded() {
  if (_requestsUnsubscribe) _requestsUnsubscribe();
  const active = new Map(), recent = new Map();
  const rebuild = () => {
    const all = new Map([...recent, ...active]);
    _allRequests = [...all.values()].sort((a, b) => {
      const ta = a.createdAt && a.createdAt.toMillis ? a.createdAt.toMillis() : 0;
      const tb = b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : 0;
      return tb - ta;
    });
    applyRequestFilters();
    updateRequestStats();
    updateEmergencyRequestsBadge();
    throttled('reqCounts', 20000, async () => {
      try {
        const r = await adminAgg('requests');
        if (allNumbers(r.counts, REQ_STATUS_KEYS)) { _reqServerCounts = r.counts; updateRequestStats(); updateEmergencyRequestsBadge(); }
      } catch (e) { console.warn('request counts', e); }
    });
  };
  const u1 = db.collection('service_requests').where('status', 'in', ['pending', 'accepted', 'assigned', 'in_progress'])
    .onSnapshot(snap => { active.clear(); snap.forEach(d => active.set(d.id, { id: d.id, ...d.data() })); rebuild(); },
      err => console.error('Requests (open) listener error:', err));
  const u2 = db.collection('service_requests').orderBy('createdAt', 'desc').limit(300)
    .onSnapshot(snap => { recent.clear(); snap.forEach(d => recent.set(d.id, { id: d.id, ...d.data() })); rebuild(); },
      err => console.error('Requests (recent) listener error:', err));
  _requestsUnsubscribe = () => { u1(); u2(); };
}

function updateRequestStats() {
  const counts = { pending: 0, accepted: 0, in_progress: 0, completed: 0, rejected: 0 };
  if (_reqServerCounts) {
    // Server totals cover every request (accepted includes assigned, as below).
    counts.pending = _reqServerCounts.pending;
    counts.accepted = _reqServerCounts.accepted + _reqServerCounts.assigned;
    counts.in_progress = _reqServerCounts.in_progress;
    counts.completed = _reqServerCounts.completed;
    counts.rejected = _reqServerCounts.rejected;
  } else {
    _allRequests.forEach(r => {
      const s = r.status || 'pending';
      if (s in counts) counts[s]++;
      if (s === 'assigned') counts.accepted++;
    });
  }
  document.getElementById('req-stat-pending').textContent    = counts.pending;
  document.getElementById('req-stat-accepted').textContent   = counts.accepted;
  document.getElementById('req-stat-inprogress').textContent = counts.in_progress;
  document.getElementById('req-stat-completed').textContent  = counts.completed;
  document.getElementById('req-stat-rejected').textContent   = counts.rejected;
  const activeRequests = counts.pending + counts.accepted;
  setText('sec-service-requests', activeRequests);
  setText('strip-emergency-count', activeRequests);
}

function updateEmergencyRequestsBadge() {
  const pending = _reqServerCounts ? _reqServerCounts.pending : _allRequests.filter(r => !r.status || r.status === 'pending').length;
  const badge   = document.getElementById('nav-requests-count');
  if (!badge) return;
  if (pending > 0) {
    badge.textContent  = pending;
    badge.style.display = 'inline-flex';
  } else {
    badge.style.display = 'none';
  }
}

function filterRequests(type, btn) {
  _reqTypeFilter = type;
  document.querySelectorAll('.req-filter-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  applyRequestFilters();
}

function _applyRequestFiltersImpl() {
  const statusFilter = document.getElementById('req-status-filter')?.value || 'all';
  const search       = (document.getElementById('req-search')?.value || '').toLowerCase();

  let filtered = _allRequests;

  if (_reqTypeFilter !== 'all') {
    filtered = filtered.filter(r => r.type === _reqTypeFilter);
  }
  if (statusFilter !== 'all') {
    filtered = filtered.filter(r => (r.status || 'pending') === statusFilter);
  }
  if (search) {
    filtered = filtered.filter(r =>
      (r.patientName || '').toLowerCase().includes(search) ||
      (r.patientPhone || '').toLowerCase().includes(search) ||
      (r.serviceName || '').toLowerCase().includes(search)
    );
  }

  const label = document.getElementById('req-count-label');
  if (label) label.textContent = `${filtered.length} request${filtered.length !== 1 ? 's' : ''}`;

  renderRequestsTable(filtered);
}
const applyRequestFilters = debounce(_applyRequestFiltersImpl, 180);

function renderRequestsTable(requests) {
  const tbody = document.getElementById('requests-tbody');
  if (!tbody) return;

  if (!requests.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="loading">No requests found</td></tr>';
    return;
  }

  tbody.innerHTML = requests.map(r => {
    const status      = r.status || 'pending';
    const typeLabel   = reqTypeLabel(r.type);
    const typeColor   = reqTypeColor(r.type);
    const initials    = getInitials(r.patientName || 'PA');
    const color       = randomAvatarColor(r.patientName);
    const received    = r.createdAt ? formatDate(r.createdAt) : '—';
    const dateTime    = [r.preferredDate, r.preferredTime].filter(Boolean).join(' ') || '—';
    const locData     = r.serviceDetails?.locationData || {};
    const addrText    = locData.formattedAddress || r.address || '—';
    const addrShort   = addrText.length > 35 ? addrText.slice(0, 35) + '…' : addrText;
    const hasGps      = !!(locData.lat && locData.lng);
    const gpsBadge    = hasGps
      ? `<span title="GPS: ${parseFloat(locData.lat).toFixed(5)},${parseFloat(locData.lng).toFixed(5)}" style="display:inline-flex;align-items:center;gap:2px;background:#e8f5e9;color:#2e7d32;font-size:9px;font-weight:700;padding:2px 6px;border-radius:10px;margin-left:4px;vertical-align:middle;">&#x1F4CD; GPS</span>`
      : `<span title="No GPS coordinates" style="display:inline-flex;align-items:center;gap:2px;background:#fff3e0;color:#e65100;font-size:9px;font-weight:700;padding:2px 6px;border-radius:10px;margin-left:4px;vertical-align:middle;">&#x26A0; No GPS</span>`;
    const mapsLink    = hasGps
      ? `<a href="https://www.google.com/maps?q=${parseFloat(locData.lat) || 0},${parseFloat(locData.lng) || 0}" target="_blank" rel="noopener" title="Open in Google Maps" style="margin-left:4px;color:#1a73e8;font-size:12px;">Map</a>`
      : '';
    const address     = `${escHtml(addrShort)}${gpsBadge}${mapsLink}`;
    const isPending   = status === 'pending';
    const isActive    = ['accepted','assigned','in_progress'].includes(status);
    const isDone      = ['completed','cancelled','rejected'].includes(status);

    return `<tr>
      <td>
        <div class="user-cell">
          <div class="doc-avatar" style="background:${color.bg};color:${color.fg};">${initials}</div>
          <div>
            <div class="user-name">${escHtml(r.patientName || '—')}</div>
            <div class="user-sub">${escHtml(r.patientPhone || '')}</div>
          </div>
        </div>
      </td>
      <td style="max-width:160px;word-break:break-word;">${escHtml(r.serviceName || '—')}</td>
      <td><span class="req-type-badge" style="background:${typeColor.bg};color:${typeColor.fg};">${typeLabel}</span></td>
      <td>${dateTime}</td>
      <td style="max-width:140px;font-size:12px;color:var(--text-secondary);">${address}</td>
      <td><span class="pill pill-${statusPillClass(status)}">${escHtml(capitalize(status.replace('_',' ')))}</span></td>
      <td style="font-size:12px;color:var(--text-secondary);">${received}</td>
      <td>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          ${isPending ? `
            <button class="btn btn-approve" onclick="updateRequestStatus('${r.id}','accepted',this)">Accept</button>
            <button class="btn btn-reject" onclick="updateRequestStatus('${r.id}','rejected',this)">Reject</button>
          ` : ''}
          ${isActive ? `
            <button class="btn btn-approve" onclick="updateRequestStatus('${r.id}','completed',this)">Complete</button>
            <button class="btn btn-reject" onclick="updateRequestStatus('${r.id}','cancelled',this)">Cancel</button>
          ` : ''}
          <button class="btn btn-outline" onclick="viewRequestDetail('${r.id}')">View</button>
        </div>
      </td>
    </tr>`;
  }).join('');
}

async function updateRequestStatus(id, newStatus, btn) {
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  try {
    await db.collection('service_requests').doc(id).update({
      status:    newStatus,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast(`Request ${newStatus} ✓`);
  } catch (err) {
    showToast('Update failed: ' + err.message);
    if (btn) { btn.disabled = false; btn.textContent = capitalize(newStatus); }
  }
}

function viewRequestDetail(id) {
  const r = _allRequests.find(x => x.id === id);
  if (!r) return;

  document.getElementById('req-detail-modal')?.remove();

  const details = r.serviceDetails || {};
  const detailRows = Object.entries(details)
    .filter(([k]) => k !== 'locationData') // shown in dedicated location block
    .map(([k, v]) => `<tr><td style="font-weight:600;font-size:12px;color:var(--text-secondary);padding:5px 0;">${escHtml(formatDetailKey(k))}</td><td style="font-size:12px;padding:5px 0 5px 12px;">${escHtml(typeof v === 'object' ? JSON.stringify(v) : v)}</td></tr>`)
    .join('');

  const status = r.status || 'pending';

  const modal = document.createElement('div');
  modal.id = 'req-detail-modal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:20px;width:100%;max-width:520px;max-height:90vh;overflow-y:auto;padding:28px;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <h2 style="font-size:18px;font-weight:700;margin:0;">Request Detail</h2>
        <button onclick="document.getElementById('req-detail-modal').remove()" style="border:none;background:none;font-size:22px;cursor:pointer;color:#666;">&times;</button>
      </div>

      <div style="display:flex;align-items:center;gap:12px;padding:14px;background:#f9f9f9;border-radius:14px;margin-bottom:18px;">
        <div style="width:46px;height:46px;border-radius:50%;background:${reqTypeColor(r.type).bg};display:flex;align-items:center;justify-content:center;font-size:20px;color:${reqTypeColor(r.type).fg};">
          ${reqTypeIcon(r.type)}
        </div>
        <div>
          <div style="font-weight:700;font-size:15px;">${escHtml(r.serviceName || '—')}</div>
          <div style="font-size:12px;color:#888;">${reqTypeLabel(r.type)} &middot; <span class="pill pill-${statusPillClass(status)}" style="font-size:11px;">${escHtml(capitalize(status.replace('_',' ')))}</span></div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:18px;">
        <div style="padding:12px;background:#f9f9f9;border-radius:12px;">
          <div style="font-size:11px;font-weight:600;color:#888;margin-bottom:4px;">PATIENT</div>
          <div style="font-weight:600;font-size:14px;">${escHtml(r.patientName || '—')}</div>
          <div style="font-size:12px;color:#666;">${escHtml(r.patientPhone || '')}</div>
        </div>
        <div style="padding:12px;background:#f9f9f9;border-radius:12px;">
          <div style="font-size:11px;font-weight:600;color:#888;margin-bottom:4px;">PREFERRED SLOT</div>
          <div style="font-weight:600;font-size:14px;">${escHtml(r.preferredDate || '—')}</div>
          <div style="font-size:12px;color:#666;">${escHtml(r.preferredTime || '')}</div>
        </div>
      </div>

      ${buildLocationBlock(r)}

      ${r.notes ? `
      <div style="padding:12px;background:#fffde7;border-radius:12px;margin-bottom:14px;border:1px solid #fff9c4;">
        <div style="font-size:11px;font-weight:600;color:#f9a825;margin-bottom:4px;">NOTES</div>
        <div style="font-size:13px;">${escHtml(r.notes)}</div>
      </div>` : ''}

      ${detailRows ? `
      <div style="margin-bottom:14px;">
        <div style="font-size:12px;font-weight:700;color:var(--text-secondary);margin-bottom:8px;">SERVICE DETAILS</div>
        <table style="width:100%;border-collapse:collapse;">${detailRows}</table>
      </div>` : ''}

      <div style="display:flex;gap:8px;margin-top:20px;flex-wrap:wrap;">
        ${status === 'pending' ? `
          <button class="btn btn-approve" style="flex:1;" onclick="updateRequestStatus('${r.id}','accepted',this);document.getElementById('req-detail-modal').remove();">Accept Request</button>
          <button class="btn btn-reject" onclick="updateRequestStatus('${r.id}','rejected',this);document.getElementById('req-detail-modal').remove();">Reject</button>
        ` : ''}
        ${['accepted','assigned'].includes(status) ? `
          <button class="btn btn-approve" style="flex:1;" onclick="updateRequestStatus('${r.id}','in_progress',this);document.getElementById('req-detail-modal').remove();">Mark In Progress</button>
        ` : ''}
        ${status === 'in_progress' ? `
          <button class="btn btn-approve" style="flex:1;" onclick="updateRequestStatus('${r.id}','completed',this);document.getElementById('req-detail-modal').remove();">Mark Completed</button>
        ` : ''}
        <button class="btn btn-outline" onclick="document.getElementById('req-detail-modal').remove()">Close</button>
      </div>
    </div>`;

  document.body.appendChild(modal);
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
}

// Build precise location block for request detail modal
function buildLocationBlock(r) {
  const loc = r.serviceDetails?.locationData || {};
  const formatted = loc.formattedAddress || r.address || '—';
  // lat/lng are numeric-coerced: they land in hrefs, so a string value must not pass through.
  const lat = Number.isFinite(parseFloat(loc.lat)) ? parseFloat(loc.lat) : null;
  const lng = Number.isFinite(parseFloat(loc.lng)) ? parseFloat(loc.lng) : null;

  const hasPrecise = loc.plotNo || loc.building || loc.street || loc.area;

  const mapsUrl = (lat && lng)
    ? `https://www.google.com/maps?q=${lat},${lng}`
    : (formatted !== '—' ? `https://www.google.com/maps/search/${encodeURIComponent(formatted)}` : null);

  const navUrl = (lat && lng)
    ? `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`
    : null;

  const fields = [
    loc.plotNo    ? ['Plot / House', loc.plotNo]        : null,
    loc.building  ? ['Building', loc.building]           : null,
    loc.street    ? ['Street', loc.street]               : null,
    loc.landmark  ? ['Landmark', 'Near ' + loc.landmark] : null,
    loc.area      ? ['Area', loc.area]                   : null,
    loc.city      ? ['City', loc.city]                   : null,
    loc.pincode   ? ['Pincode', loc.pincode]             : null,
    loc.state     ? ['State', loc.state]                 : null,
    (lat && lng)  ? ['Coordinates', `${parseFloat(lat).toFixed(6)}, ${parseFloat(lng).toFixed(6)}`] : null,
  ].filter(Boolean);

  return `
  <div style="padding:14px;background:#f0f7ff;border:1px solid #d0e4ff;border-radius:12px;margin-bottom:14px;">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
      <div style="font-size:11px;font-weight:700;color:#1a73e8;letter-spacing:0.5px;"> SERVICE LOCATION</div>
      <div style="display:flex;gap:6px;">
        ${navUrl ? `<a href="${escHtml(navUrl)}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:4px;background:#34a853;color:#fff;font-size:11px;font-weight:700;padding:5px 10px;border-radius:8px;text-decoration:none;">
           Navigate
        </a>` : ''}
        ${mapsUrl ? `<a href="${escHtml(mapsUrl)}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:4px;background:#1a73e8;color:#fff;font-size:11px;font-weight:700;padding:5px 10px;border-radius:8px;text-decoration:none;">
           Open in Maps
        </a>` : ''}
      </div>
    </div>
    <div style="font-size:13px;font-weight:600;color:#1a1a1a;margin-bottom:${hasPrecise ? '10' : '0'}px;">${escHtml(formatted)}</div>
    ${hasPrecise ? `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px;">
      ${fields.map(([k, v]) => `
        <div style="padding:8px 10px;background:#fff;border-radius:8px;border:1px solid #d0e4ff;">
          <div style="font-size:10px;font-weight:700;color:#1a73e8;margin-bottom:2px;">${escHtml(k.toUpperCase())}</div>
          <div style="font-size:12px;font-weight:600;color:#222;">${escHtml(v)}</div>
        </div>`).join('')}
    </div>` : ''}
  </div>`;
}

function reqTypeLabel(type) {
  const m = { diagnostics: 'Diagnostics', lab_tests: 'Lab Tests', care_assistant: 'Care Assistant', physiotherapy: 'Physiotherapy', equipment: 'Equipment', caregivers: 'Nurses' };
  return m[type] || capitalize(String(type || 'Service').replace(/[^\w ]/g, ''));
}

function reqTypeColor(type) {
  const m = {
    diagnostics:    { bg: '#e0f7fa', fg: '#0097a7' },
    lab_tests:      { bg: '#e8eaf6', fg: '#3949ab' },
    care_assistant: { bg: '#fff3e0', fg: '#e65100' },
    physiotherapy:  { bg: '#e3f2fd', fg: '#1565c0' },
    equipment:      { bg: '#eceff1', fg: '#37474f' },
    caregivers:     { bg: '#fce4ec', fg: '#c2185b' },
  };
  return m[type] || { bg: '#f3e5f5', fg: '#6a1b9a' };
}

function reqTypeIcon(type) {
  const m = { diagnostics: '', lab_tests: '', care_assistant: '', physiotherapy: '', equipment: '', caregivers: '' };
  return m[type] || '';
}

function statusPillClass(status) {
  const m = { pending: 'pending', accepted: 'active', assigned: 'active', in_progress: 'active', completed: 'success', cancelled: 'inactive', rejected: 'reject' };
  return m[status] || 'pending';
}

function formatDetailKey(k) {
  return k.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());
}

// ============================================
//   NOTIFICATION CENTER
// ============================================

let _notifications       = [];
let _unreadNotifCount    = 0;
let _notifUnsubscribe    = null;
let _seenRequestIds      = new Set(JSON.parse(localStorage.getItem('seenRequests') || '[]'));
let _adminAlertsUnsubscribe = null;

function toggleNotifPanel() {
  const panel = document.getElementById('notif-panel');
  if (!panel) return;
  const isVisible = panel.style.display !== 'none';
  panel.style.display = isVisible ? 'none' : 'block';
}

function openRequestFromNotif(id) {
  document.getElementById('notif-panel').style.display = 'none';
  const n = _notifications.find(x => x.id === id);
  if (n) { n._read = true; _seenRequestIds.add(id); }
  localStorage.setItem('seenRequests', JSON.stringify([..._seenRequestIds]));
  _unreadNotifCount = _notifications.filter(x => !x._read).length;
  updateNotifBadge();
  switchTab('requests', 'Service Requests');
  setTimeout(() => viewRequestDetail(id), 200);
}

function timeAgo(ts) {
  const d   = ts.toDate ? ts.toDate() : new Date(ts);
  const sec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (sec < 60)   return 'just now';
  if (sec < 3600) return Math.floor(sec / 60) + 'm ago';
  if (sec < 86400) return Math.floor(sec / 3600) + 'h ago';
  return Math.floor(sec / 86400) + 'd ago';
}

// Close notif panel when clicking outside
document.addEventListener('click', e => {
  const wrapper = document.getElementById('notif-wrapper');
  if (wrapper && !wrapper.contains(e.target)) {
    const panel = document.getElementById('notif-panel');
    if (panel) panel.style.display = 'none';
  }
});

function toLocalDatetimeString(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// ============================================
//   HOSPITALS
// ============================================
let allHospitals = [];
let _editingHospitalId = null;
let _hospitalsListener = null;
// Set only when the admin picks a real place from the Google Maps search
// below (not on freehand typing) — carries placeId/lat/lng into
// saveHospital() so future duplicate checks can be exact instead of the
// fuzzy name-matching the patient app falls back to for older, freehand
// entries that have no placeId at all.
let _selectedHospitalPlace = null;
let _hospitalPlaceAutocomplete = null;

/// Normalizes a hospital name the same way mednu's
/// NearbyHospitalService._normalize() does, so the fuzzy duplicate-name
/// warning below flags the same near-matches the patient app would merge.
function _normalizeHospitalName(name) {
  return (name || '')
    .toLowerCase()
    .replace(/\b(hospital|medical|centre|center|clinic|care|health|pvt|ltd|private|limited)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function _findDuplicateHospital(placeId, name) {
  const byPlaceId = allHospitals.find(h => h.placeId && h.placeId === placeId);
  if (byPlaceId) return { hospital: byPlaceId, exact: true };
  const norm = _normalizeHospitalName(name);
  if (!norm) return null;
  const byName = allHospitals.find(h => {
    if (_editingHospitalId && h.id === _editingHospitalId) return false;
    const hn = _normalizeHospitalName(h.name);
    return hn && (norm === hn || norm.includes(hn) || hn.includes(norm));
  });
  return byName ? { hospital: byName, exact: false } : null;
}

/// Waits (polling, since the Maps script tag is `async defer`) for
/// `google.maps.places` to be ready, then wires up Place Autocomplete on the
/// "Search Google Maps" field. Safe to call more than once — re-attaching to
/// the same input is a no-op beyond the first successful call.
function initHospitalPlaceAutocomplete(attemptsLeft = 20) {
  if (_hospitalPlaceAutocomplete) return;
  const input = document.getElementById('hosp-place-search');
  if (!input) return;
  if (!(window.google && google.maps && google.maps.places)) {
    if (attemptsLeft <= 0) return;
    setTimeout(() => initHospitalPlaceAutocomplete(attemptsLeft - 1), 300);
    return;
  }

  _hospitalPlaceAutocomplete = new google.maps.places.Autocomplete(input, {
    types: ['establishment'],
    fields: ['place_id', 'name', 'formatted_address', 'formatted_phone_number', 'geometry', 'url'],
  });

  _hospitalPlaceAutocomplete.addListener('place_changed', () => {
    const place = _hospitalPlaceAutocomplete.getPlace();
    const hint = document.getElementById('hosp-place-hint');
    if (!place || !place.place_id) {
      if (hint) { hint.textContent = 'Could not read that place — try selecting a suggestion from the dropdown.'; hint.style.color = 'var(--danger)'; }
      return;
    }

    const dup = _findDuplicateHospital(place.place_id, place.name || '');
    if (dup && dup.exact) {
      _selectedHospitalPlace = null;
      if (hint) {
        hint.style.color = 'var(--danger)';
        hint.textContent = `Already in your catalog as "${dup.hospital.name}" — edit that entry instead of adding a duplicate.`;
      }
      return;
    }

    _selectedHospitalPlace = {
      placeId: place.place_id,
      lat: place.geometry && place.geometry.location ? place.geometry.location.lat() : null,
      lng: place.geometry && place.geometry.location ? place.geometry.location.lng() : null,
    };

    document.getElementById('hosp-name').value = place.name || '';
    document.getElementById('hosp-address').value = place.formatted_address || '';
    const phoneEl = document.getElementById('hosp-phone');
    if (phoneEl && !phoneEl.value && place.formatted_phone_number) phoneEl.value = place.formatted_phone_number;
    const mapsEl = document.getElementById('hosp-maps');
    if (mapsEl && !mapsEl.value && place.url) mapsEl.value = place.url;

    if (hint) {
      if (dup && !dup.exact) {
        hint.style.color = 'var(--warning, #b9720b)';
        hint.textContent = `Heads up: "${dup.hospital.name}" already looks similar in your catalog — double-check this isn't the same hospital before saving.`;
      } else {
        hint.style.color = 'var(--success, #1e8e5a)';
        hint.textContent = `Matched to Google Maps ✓ — name, address${phoneEl && place.formatted_phone_number ? ', phone' : ''} filled in.`;
      }
    }
  });
}

function loadHospitals() {
  if (_hospitalsListener) _hospitalsListener();
  _hospitalsListener = db.collection('hospitals')
    .orderBy('createdAt', 'desc')
    .onSnapshot(snap => {
      allHospitals = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      filterHospitals();
      const enabledCount = allHospitals.filter(h => h.isEnabled).length;
      const badge = document.getElementById('nav-hospital-count');
      if (badge) {
        if (enabledCount > 0) { badge.textContent = enabledCount; badge.style.display = 'inline'; }
        else badge.style.display = 'none';
      }
      setText('sec-hospitals', enabledCount);
    }, err => console.error('Hospitals load error:', err));
}

function _filterHospitalsImpl() {
  const q      = (document.getElementById('hospital-search')?.value || '').toLowerCase();
  const filter = document.getElementById('hospital-type-filter')?.value || 'all';
  let filtered = allHospitals;
  if (q) filtered = filtered.filter(h =>
    (h.name || '').toLowerCase().includes(q) ||
    (h.address || '').toLowerCase().includes(q)
  );
  if (filter === 'emergency') filtered = filtered.filter(h => h.isEmergency);
  else if (filter === 'enabled')   filtered = filtered.filter(h => h.isEnabled);
  else if (filter === 'disabled')  filtered = filtered.filter(h => !h.isEnabled);
  renderHospitalsList(filtered);
}
const filterHospitals = debounce(_filterHospitalsImpl, 180);

function renderHospitalsList(hospitals) {
  const el = document.getElementById('hospitals-list');
  if (!el) return;
  if (!hospitals.length) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon"><i class="ti ti-building-hospital"></i></div><p>No hospitals added yet</p></div>';
    return;
  }
  el.innerHTML = hospitals.map(h => `
    <div class="banner-card" id="hospital-card-${h.id}">
      <div class="banner-thumb-placeholder" style="background:#F5E6F0;color:#522546;font-size:26px;">
        <i class="ti ti-building-hospital"></i>
      </div>
      <div class="banner-info">
        <div class="banner-name">${escHtml(h.name || '—')}</div>
        <div class="banner-meta">${escHtml(h.address || '—')}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
          ${h.phone ? `<span class="banner-cta-chip"><i class="ti ti-phone" style="font-size:11px;"></i> ${escHtml(h.phone)}</span>` : ''}
          ${h.isEmergency ? '<span class="pill pill-suspended"> Emergency</span>' : ''}
          ${h.isEnabled ? '<span class="pill pill-active">Enabled</span>' : '<span class="pill pill-suspended">Disabled</span>'}
        </div>
      </div>
      <div class="banner-actions">
        <label class="toggle-label" title="${h.isEnabled ? 'Click to disable' : 'Click to enable'}">
          <input type="checkbox" ${h.isEnabled ? 'checked' : ''} onchange="toggleHospital('${h.id}', this.checked)" />
          <span class="toggle-switch"></span>
        </label>
        <button class="btn btn-outline" onclick="editHospital('${h.id}')" title="Edit">
          <i class="ti ti-edit"></i>
        </button>
        <button class="btn btn-reject" onclick="deleteHospital('${h.id}', this)" title="Delete">
          <i class="ti ti-trash"></i>
        </button>
      </div>
    </div>`).join('');
}

async function saveHospital() {
  const name      = document.getElementById('hosp-name')?.value.trim();
  const address   = document.getElementById('hosp-address')?.value.trim();
  const phone     = document.getElementById('hosp-phone')?.value.trim();
  const mapsUrl   = document.getElementById('hosp-maps')?.value.trim();
  const isEmergency = document.getElementById('hosp-emergency')?.checked || false;
  const isEnabled   = document.getElementById('hosp-enabled')?.checked !== false;

  if (!name || !address) {
    showToast('Hospital name and address are required');
    return;
  }

  // Exact match (same Google place) always blocks — no override. A fuzzy
  // name-only match (e.g. this was typed freehand, no placeId to compare)
  // only warns, since two genuinely different hospitals can share a common
  // name fragment like "City Hospital".
  const dup = _findDuplicateHospital(_selectedHospitalPlace && _selectedHospitalPlace.placeId, name);
  if (dup && dup.exact) {
    showToast(`Already in your catalog as "${dup.hospital.name}" — edit that entry instead.`);
    return;
  }
  if (dup && !dup.exact &&
      !(await showConfirm(`"${dup.hospital.name}" already looks similar in your catalog. Save "${name}" anyway?`))) {
    return;
  }

  const btn = document.getElementById('save-hospital-btn');
  btn.disabled = true;
  btn.textContent = 'Saving…';

  const data = {
    name, address,
    phone:     phone   || '',
    mapsUrl:   mapsUrl || '',
    isEmergency,
    isEnabled,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
  };
  if (_selectedHospitalPlace) {
    data.placeId = _selectedHospitalPlace.placeId;
    if (_selectedHospitalPlace.lat != null) data.lat = _selectedHospitalPlace.lat;
    if (_selectedHospitalPlace.lng != null) data.lng = _selectedHospitalPlace.lng;
  }

  try {
    if (_editingHospitalId) {
      await db.collection('hospitals').doc(_editingHospitalId).update(data);
      showToast('Hospital updated ✓');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('hospitals').add(data);
      showToast('Hospital added ✓');
    }
    cancelHospitalEdit();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="ti ti-device-floppy"></i> Save Hospital';
  }
}

function editHospital(id) {
  const h = allHospitals.find(x => x.id === id);
  if (!h) return;
  _editingHospitalId = id;
  // Editing doesn't require re-searching — leave _selectedHospitalPlace
  // unset so saveHospital() never sends a placeId key, which means the
  // existing record's placeId (if any) is left exactly as it was.
  _selectedHospitalPlace = null;
  const placeSearchEl = document.getElementById('hosp-place-search');
  if (placeSearchEl) placeSearchEl.value = '';
  const placeHintEl = document.getElementById('hosp-place-hint');
  if (placeHintEl) placeHintEl.textContent = '';
  document.getElementById('hosp-name').value    = h.name    || '';
  document.getElementById('hosp-address').value = h.address || '';
  document.getElementById('hosp-phone').value   = h.phone   || '';
  document.getElementById('hosp-maps').value    = h.mapsUrl || '';
  document.getElementById('hosp-emergency').checked = h.isEmergency || false;
  document.getElementById('hosp-enabled').checked   = h.isEnabled !== false;
  document.getElementById('hospital-form-title').textContent   = 'Edit Hospital';
  document.getElementById('save-hospital-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Changes';
  document.getElementById('cancel-hospital-btn').style.display = 'inline-flex';
  document.getElementById('tab-hospitals').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelHospitalEdit() {
  _editingHospitalId = null;
  _selectedHospitalPlace = null;
  ['hosp-name','hosp-address','hosp-phone','hosp-maps','hosp-place-search'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  const placeHintEl = document.getElementById('hosp-place-hint');
  if (placeHintEl) placeHintEl.textContent = '';
  const emEl = document.getElementById('hosp-emergency');
  if (emEl) emEl.checked = false;
  const enEl = document.getElementById('hosp-enabled');
  if (enEl) enEl.checked = true;
  document.getElementById('hospital-form-title').textContent   = 'Add Hospital';
  document.getElementById('save-hospital-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Hospital';
  document.getElementById('cancel-hospital-btn').style.display = 'none';
}

async function toggleHospital(id, enabled) {
  try {
    await db.collection('hospitals').doc(id).update({
      isEnabled: enabled,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast(enabled ? 'Hospital enabled ✓' : 'Hospital disabled');
  } catch (err) {
    showToast('Update failed: ' + err.message);
  }
}

async function deleteHospital(id, btn) {
  if (!(await showConfirm('Delete this hospital? This cannot be undone.', {danger:true}))) return;
  btn.disabled = true;
  try {
    await db.collection('hospitals').doc(id).delete();
    showToast('Hospital deleted');
  } catch (err) {
    btn.disabled = false;
    showToast('Delete failed: ' + err.message);
  }
}

// ============================================
//   HOSPITAL BILL DISCOUNTS
// ============================================
let allBillDiscounts = [];
let _editingBillDiscountId = null;
let _billDiscountsListener = null;

function loadBillDiscounts() {
  if (_billDiscountsListener) _billDiscountsListener();
  _billDiscountsListener = db.collection('hospital_bill_discounts')
    .orderBy('createdAt', 'desc')
    .onSnapshot(snap => {
      allBillDiscounts = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      filterBillDiscounts();
      const enabledCount = allBillDiscounts.filter(d => d.isEnabled).length;
      const badge = document.getElementById('nav-bill-discount-count');
      if (badge) {
        if (enabledCount > 0) { badge.textContent = enabledCount; badge.style.display = 'inline'; }
        else badge.style.display = 'none';
      }
    }, err => console.error('Bill discounts load error:', err));
}

function _filterBillDiscountsImpl() {
  const q      = (document.getElementById('bill-discount-search')?.value || '').toLowerCase();
  const filter = document.getElementById('bill-discount-filter')?.value || 'all';
  let filtered = allBillDiscounts;
  if (q) filtered = filtered.filter(d => (d.label || '').toLowerCase().includes(q));
  if (filter === 'enabled')       filtered = filtered.filter(d => d.isEnabled);
  else if (filter === 'disabled') filtered = filtered.filter(d => !d.isEnabled);
  renderBillDiscountsList(filtered);
}
const filterBillDiscounts = debounce(_filterBillDiscountsImpl, 180);

function _billDiscountValueLabel(d) {
  return d.type === 'flat' ? `Flat ₹${d.value} off` : `${d.value}% off`;
}

function renderBillDiscountsList(discounts) {
  const el = document.getElementById('bill-discounts-list');
  if (!el) return;
  if (!discounts.length) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon"><i class="ti ti-discount-2"></i></div><p>No discounts added yet</p></div>';
    return;
  }
  el.innerHTML = discounts.map(d => `
    <div class="banner-card" id="bill-discount-card-${d.id}">
      <div class="banner-thumb-placeholder" style="background:#F5E6F0;color:#522546;font-size:26px;">
        <i class="ti ti-discount-2"></i>
      </div>
      <div class="banner-info">
        <div class="banner-name">${escHtml(d.label || '—')}</div>
        <div class="banner-meta">${escHtml(_billDiscountValueLabel(d))}${d.maxDiscountAmount ? ` · capped at ₹${d.maxDiscountAmount}` : ''}${d.minBillAmount ? ` · min bill ₹${d.minBillAmount}` : ''}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
          ${d.isEnabled ? '<span class="pill pill-active">Enabled</span>' : '<span class="pill pill-suspended">Disabled</span>'}
        </div>
      </div>
      <div class="banner-actions">
        <label class="toggle-label" title="${d.isEnabled ? 'Click to disable' : 'Click to enable'}">
          <input type="checkbox" ${d.isEnabled ? 'checked' : ''} onchange="toggleBillDiscount('${d.id}', this.checked)" />
          <span class="toggle-switch"></span>
        </label>
        <button class="btn btn-outline" onclick="editBillDiscount('${d.id}')" title="Edit">
          <i class="ti ti-edit"></i>
        </button>
        <button class="btn btn-reject" onclick="deleteBillDiscount('${d.id}', this)" title="Delete">
          <i class="ti ti-trash"></i>
        </button>
      </div>
    </div>`).join('');
}

async function saveBillDiscount() {
  const label = document.getElementById('bd-label')?.value.trim();
  const type  = document.getElementById('bd-type')?.value || 'percent';
  const value = parseFloat(document.getElementById('bd-value')?.value);
  const maxRaw = document.getElementById('bd-max')?.value;
  const minRaw = document.getElementById('bd-min')?.value;
  const isEnabled = document.getElementById('bd-enabled')?.checked !== false;

  if (!label || isNaN(value) || value <= 0) {
    showToast('Discount label and a value greater than 0 are required');
    return;
  }

  const btn = document.getElementById('save-bill-discount-btn');
  btn.disabled = true;
  btn.textContent = 'Saving…';

  const data = {
    label, type, value,
    maxDiscountAmount: maxRaw ? parseFloat(maxRaw) : null,
    minBillAmount:     minRaw ? parseFloat(minRaw) : null,
    isEnabled,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
  };

  try {
    if (_editingBillDiscountId) {
      await db.collection('hospital_bill_discounts').doc(_editingBillDiscountId).update(data);
      showToast('Discount updated ✓');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('hospital_bill_discounts').add(data);
      showToast('Discount added ✓');
    }
    cancelBillDiscountEdit();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="ti ti-device-floppy"></i> Save Discount';
  }
}

function editBillDiscount(id) {
  const d = allBillDiscounts.find(x => x.id === id);
  if (!d) return;
  _editingBillDiscountId = id;
  document.getElementById('bd-label').value = d.label || '';
  document.getElementById('bd-type').value  = d.type  || 'percent';
  document.getElementById('bd-value').value = d.value ?? '';
  document.getElementById('bd-max').value   = d.maxDiscountAmount ?? '';
  document.getElementById('bd-min').value   = d.minBillAmount ?? '';
  document.getElementById('bd-enabled').checked = d.isEnabled !== false;
  document.getElementById('bill-discount-form-title').textContent = 'Edit Discount';
  document.getElementById('save-bill-discount-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Changes';
  document.getElementById('cancel-bill-discount-btn').style.display = 'inline-flex';
  document.getElementById('tab-bill-discounts').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelBillDiscountEdit() {
  _editingBillDiscountId = null;
  ['bd-label','bd-value','bd-max','bd-min'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  const typeEl = document.getElementById('bd-type');
  if (typeEl) typeEl.value = 'percent';
  const enEl = document.getElementById('bd-enabled');
  if (enEl) enEl.checked = true;
  document.getElementById('bill-discount-form-title').textContent = 'Add Discount';
  document.getElementById('save-bill-discount-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Discount';
  document.getElementById('cancel-bill-discount-btn').style.display = 'none';
}

async function toggleBillDiscount(id, enabled) {
  try {
    await db.collection('hospital_bill_discounts').doc(id).update({
      isEnabled: enabled,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast(enabled ? 'Discount enabled ✓' : 'Discount disabled');
  } catch (err) {
    showToast('Update failed: ' + err.message);
  }
}

async function deleteBillDiscount(id, btn) {
  if (!(await showConfirm('Delete this discount? This cannot be undone.', {danger:true}))) return;
  btn.disabled = true;
  try {
    await db.collection('hospital_bill_discounts').doc(id).delete();
    showToast('Discount deleted');
  } catch (err) {
    btn.disabled = false;
    showToast('Delete failed: ' + err.message);
  }
}

// ============================================
//   AMBULANCES
// ============================================
let allAmbulances = [];
let _editingAmbulanceId = null;
let _ambulancesListener = null;

function loadAmbulances() {
  if (_ambulancesListener) _ambulancesListener();
  _ambulancesListener = db.collection('ambulances')
    .orderBy('createdAt', 'desc')
    .onSnapshot(snap => {
      allAmbulances = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      filterAmbulances();
      const enabledCount = allAmbulances.filter(a => a.isEnabled).length;
      const badge = document.getElementById('nav-ambulance-count');
      if (badge) {
        if (enabledCount > 0) { badge.textContent = enabledCount; badge.style.display = 'inline'; }
        else badge.style.display = 'none';
      }
      setText('sec-ambulances', enabledCount);
    }, err => console.error('Ambulances load error:', err));
}

function filterAmbulances() {
  const filter = document.getElementById('ambulance-type-filter')?.value || 'all';
  const filtered = filter === 'all' ? allAmbulances : allAmbulances.filter(a => a.type === filter);
  renderAmbulancesList(filtered);
}

function renderAmbulancesList(ambulances) {
  const el = document.getElementById('ambulances-list');
  if (!el) return;
  if (!ambulances.length) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon"><i class="ti ti-ambulance"></i></div><p>No ambulance services added yet</p></div>';
    return;
  }
  const typeColors = { Basic: '#d93025', ALS: '#e65100', ICU: '#4a148c' };
  el.innerHTML = ambulances.map(a => {
    const tc = typeColors[a.type] || '#d93025';
    return `
    <div class="banner-card" id="ambulance-card-${a.id}">
      <div class="banner-thumb-placeholder" style="background:${tc}18;color:${tc};font-size:26px;">
        <i class="ti ti-ambulance"></i>
      </div>
      <div class="banner-info">
        <div class="banner-name">${escHtml(a.name || '—')}</div>
        <div class="banner-meta">${escHtml(a.serviceArea || '—')}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
          <span class="pill" style="background:${tc}18;color:${tc};border:1px solid ${tc}44;">${escHtml(a.type || 'Basic')}</span>
          ${a.phone ? `<span class="banner-cta-chip"><i class="ti ti-phone" style="font-size:11px;"></i> ${escHtml(a.phone)}</span>` : ''}
          ${(a.latitude && a.longitude) ? `<span class="banner-cta-chip"><i class="ti ti-map-pin" style="font-size:11px;"></i> ${a.latitude.toFixed(4)}, ${a.longitude.toFixed(4)}</span>` : '<span class="pill pill-pending">No location set</span>'}
          ${a.isAvailable ? '<span class="pill pill-active">Available</span>' : '<span class="pill pill-pending">Busy</span>'}
          ${a.isEnabled ? '' : '<span class="pill pill-suspended">Disabled</span>'}
        </div>
      </div>
      <div class="banner-actions">
        <label class="toggle-label" title="${a.isEnabled ? 'Click to disable' : 'Click to enable'}">
          <input type="checkbox" ${a.isEnabled ? 'checked' : ''} onchange="toggleAmbulance('${a.id}', this.checked)" />
          <span class="toggle-switch"></span>
        </label>
        <button class="btn btn-outline" onclick="editAmbulance('${a.id}')" title="Edit">
          <i class="ti ti-edit"></i>
        </button>
        <button class="btn btn-reject" onclick="deleteAmbulance('${a.id}', this)" title="Delete">
          <i class="ti ti-trash"></i>
        </button>
      </div>
    </div>`;
  }).join('');
}

async function saveAmbulance() {
  const name        = document.getElementById('amb-name')?.value.trim();
  const phone       = document.getElementById('amb-phone')?.value.trim();
  const type        = document.getElementById('amb-type')?.value || 'Basic';
  const serviceArea = document.getElementById('amb-area')?.value.trim();
  const latRaw      = document.getElementById('amb-lat')?.value.trim();
  const lngRaw      = document.getElementById('amb-lng')?.value.trim();
  const isAvailable = document.getElementById('amb-available')?.checked !== false;
  const isEnabled   = document.getElementById('amb-enabled')?.checked !== false;

  if (!name || !phone) {
    showToast('Service name and phone are required');
    return;
  }

  const latitude  = latRaw !== '' ? parseFloat(latRaw) : null;
  const longitude = lngRaw !== '' ? parseFloat(lngRaw) : null;
  if ((latRaw !== '' && Number.isNaN(latitude)) || (lngRaw !== '' && Number.isNaN(longitude))) {
    showToast('Latitude/longitude must be valid numbers');
    return;
  }

  const btn = document.getElementById('save-ambulance-btn');
  btn.disabled = true;
  btn.textContent = 'Saving…';

  const data = {
    name, phone, type,
    serviceArea: serviceArea || '',
    latitude: latitude ?? null,
    longitude: longitude ?? null,
    isAvailable,
    isEnabled,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
  };

  try {
    if (_editingAmbulanceId) {
      await db.collection('ambulances').doc(_editingAmbulanceId).update(data);
      showToast('Ambulance service updated ✓');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('ambulances').add(data);
      showToast('Ambulance service added ✓');
    }
    cancelAmbulanceEdit();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="ti ti-device-floppy"></i> Save Ambulance';
  }
}

function editAmbulance(id) {
  const a = allAmbulances.find(x => x.id === id);
  if (!a) return;
  _editingAmbulanceId = id;
  document.getElementById('amb-name').value  = a.name        || '';
  document.getElementById('amb-phone').value = a.phone       || '';
  document.getElementById('amb-type').value  = a.type        || 'Basic';
  document.getElementById('amb-area').value  = a.serviceArea || '';
  document.getElementById('amb-lat').value   = a.latitude ?? '';
  document.getElementById('amb-lng').value   = a.longitude ?? '';
  document.getElementById('amb-available').checked = a.isAvailable !== false;
  document.getElementById('amb-enabled').checked   = a.isEnabled   !== false;
  document.getElementById('ambulance-form-title').textContent   = 'Edit Ambulance Service';
  document.getElementById('save-ambulance-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Changes';
  document.getElementById('cancel-ambulance-btn').style.display = 'inline-flex';
  document.getElementById('tab-ambulances').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelAmbulanceEdit() {
  _editingAmbulanceId = null;
  ['amb-name','amb-phone','amb-area','amb-lat','amb-lng'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  const typeEl = document.getElementById('amb-type');
  if (typeEl) typeEl.value = 'Basic';
  const avEl = document.getElementById('amb-available');
  if (avEl) avEl.checked = true;
  const enEl = document.getElementById('amb-enabled');
  if (enEl) enEl.checked = true;
  document.getElementById('ambulance-form-title').textContent   = 'Add Ambulance Service';
  document.getElementById('save-ambulance-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Ambulance';
  document.getElementById('cancel-ambulance-btn').style.display = 'none';
}

async function toggleAmbulance(id, enabled) {
  try {
    await db.collection('ambulances').doc(id).update({
      isEnabled: enabled,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast(enabled ? 'Ambulance service enabled ✓' : 'Ambulance service disabled');
  } catch (err) {
    showToast('Update failed: ' + err.message);
  }
}

async function deleteAmbulance(id, btn) {
  if (!(await showConfirm('Delete this ambulance service? This cannot be undone.', {danger:true}))) return;
  btn.disabled = true;
  try {
    await db.collection('ambulances').doc(id).delete();
    showToast('Ambulance service deleted');
  } catch (err) {
    btn.disabled = false;
    showToast('Delete failed: ' + err.message);
  }
}

// ============================================
//   EQUIPMENT VENDORS — FULL CRUD
//   Same shape as Ambulances above. A vendor's own equipment items live in
//   `services` (type == 'equipment') tagged with `sourceVendorId` — see
//   _syncEquipmentFields()/saveService() below, mirroring how pharmacies
//   scope `medicines_catalogue` via `sourcePharmacyId`.
// ============================================

let allEquipmentVendors = [];
let _editingEquipmentVendorId = null;
let _equipmentVendorsListener = null;

function loadEquipmentVendors() {
  if (_equipmentVendorsListener) _equipmentVendorsListener();
  _equipmentVendorsListener = db.collection('equipment_vendors')
    .orderBy('createdAt', 'desc')
    .onSnapshot(snap => {
      allEquipmentVendors = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      renderEquipmentVendorsList(allEquipmentVendors);
      _syncEquipmentVendorDropdown();
      const enabledCount = allEquipmentVendors.filter(v => v.isEnabled).length;
      const badge = document.getElementById('nav-equipment-vendor-count');
      if (badge) {
        if (enabledCount > 0) { badge.textContent = enabledCount; badge.style.display = 'inline'; }
        else badge.style.display = 'none';
      }
    }, err => console.error('Equipment vendors load error:', err));
}

function renderEquipmentVendorsList(vendors) {
  const el = document.getElementById('equipment-vendors-list');
  if (!el) return;
  if (!vendors.length) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon"><i class="ti ti-tools"></i></div><p>No equipment vendors added yet</p></div>';
    return;
  }
  el.innerHTML = vendors.map(v => `
    <div class="banner-card" id="equipment-vendor-card-${v.id}">
      <div class="banner-thumb-placeholder" style="background:#eceff118;color:#37474f;font-size:26px;">
        <i class="ti ti-tools"></i>
      </div>
      <div class="banner-info">
        <div class="banner-name">${escHtml(v.name || '—')}</div>
        <div class="banner-meta">${escHtml(v.city || '—')}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
          ${v.phone ? `<span class="banner-cta-chip"><i class="ti ti-phone" style="font-size:11px;"></i> ${escHtml(v.phone)}</span>` : ''}
          ${(v.lat && v.lng) ? `<span class="banner-cta-chip"><i class="ti ti-map-pin" style="font-size:11px;"></i> ${v.lat.toFixed(4)}, ${v.lng.toFixed(4)}</span>` : '<span class="pill pill-pending">No location set</span>'}
          ${v.isEnabled ? '<span class="pill pill-active">Visible</span>' : '<span class="pill pill-suspended">Hidden</span>'}
        </div>
      </div>
      <div class="banner-actions">
        <label class="toggle-label" title="${v.isEnabled ? 'Click to hide' : 'Click to show'}">
          <input type="checkbox" ${v.isEnabled ? 'checked' : ''} onchange="toggleEquipmentVendor('${v.id}', this.checked)" />
          <span class="toggle-switch"></span>
        </label>
        <button class="btn btn-outline" onclick="editEquipmentVendor('${v.id}')" title="Edit">
          <i class="ti ti-edit"></i>
        </button>
        <button class="btn btn-reject" onclick="deleteEquipmentVendor('${v.id}', this)" title="Delete">
          <i class="ti ti-trash"></i>
        </button>
      </div>
    </div>`).join('');
}

async function saveEquipmentVendor() {
  // Equipment vendors register themselves in the partner app (equipment_profiles);
  // an admin-created vendor would have no account and no items, so no new ones here.
  if (!_editingEquipmentVendorId) { showToast('Equipment vendors register through the partner app. Admin can only edit existing ones.'); return; }
  const name    = document.getElementById('eqv-name')?.value.trim();
  const phone   = document.getElementById('eqv-phone')?.value.trim();
  const city    = document.getElementById('eqv-city')?.value.trim();
  const latRaw  = document.getElementById('eqv-lat')?.value.trim();
  const lngRaw  = document.getElementById('eqv-lng')?.value.trim();
  const isEnabled = document.getElementById('eqv-enabled')?.checked !== false;

  if (!name || !phone) {
    showToast('Vendor name and phone are required');
    return;
  }

  const lat = latRaw !== '' ? parseFloat(latRaw) : null;
  const lng = lngRaw !== '' ? parseFloat(lngRaw) : null;
  if ((latRaw !== '' && Number.isNaN(lat)) || (lngRaw !== '' && Number.isNaN(lng))) {
    showToast('Latitude/longitude must be valid numbers');
    return;
  }

  const btn = document.getElementById('save-equipment-vendor-btn');
  btn.disabled = true;
  btn.textContent = 'Saving…';

  const data = {
    name, phone,
    city: city || '',
    lat: lat ?? null,
    lng: lng ?? null,
    isEnabled,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
  };

  try {
    if (_editingEquipmentVendorId) {
      await db.collection('equipment_vendors').doc(_editingEquipmentVendorId).update(data);
      showToast('Equipment vendor updated ✓');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('equipment_vendors').add(data);
      showToast('Equipment vendor added ✓');
    }
    cancelEquipmentVendorEdit();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="ti ti-device-floppy"></i> Save Vendor';
  }
}

function editEquipmentVendor(id) {
  const v = allEquipmentVendors.find(x => x.id === id);
  if (!v) return;
  _editingEquipmentVendorId = id;
  document.getElementById('eqv-name').value  = v.name  || '';
  document.getElementById('eqv-phone').value = v.phone || '';
  document.getElementById('eqv-city').value  = v.city  || '';
  document.getElementById('eqv-lat').value   = v.lat ?? '';
  document.getElementById('eqv-lng').value   = v.lng ?? '';
  document.getElementById('eqv-enabled').checked = v.isEnabled !== false;
  document.getElementById('equipment-vendor-form-title').textContent = 'Edit Equipment Vendor';
  document.getElementById('save-equipment-vendor-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Changes';
  document.getElementById('cancel-equipment-vendor-btn').style.display = 'inline-flex';
  document.getElementById('tab-equipmentVendors').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelEquipmentVendorEdit() {
  _editingEquipmentVendorId = null;
  ['eqv-name', 'eqv-phone', 'eqv-city', 'eqv-lat', 'eqv-lng'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  const enEl = document.getElementById('eqv-enabled');
  if (enEl) enEl.checked = true;
  document.getElementById('equipment-vendor-form-title').textContent = 'Add Equipment Vendor';
  document.getElementById('save-equipment-vendor-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Vendor';
  document.getElementById('cancel-equipment-vendor-btn').style.display = 'none';
}

async function toggleEquipmentVendor(id, enabled) {
  try {
    await db.collection('equipment_vendors').doc(id).update({
      isEnabled: enabled,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast(enabled ? 'Vendor visible in app ✓' : 'Vendor hidden from app');
  } catch (err) {
    showToast('Update failed: ' + err.message);
  }
}

async function deleteEquipmentVendor(id, btn) {
  if (!(await showConfirm('Delete this equipment vendor? This cannot be undone.', {danger:true}))) return;
  btn.disabled = true;
  try {
    await db.collection('equipment_vendors').doc(id).delete();
    showToast('Equipment vendor deleted');
  } catch (err) {
    btn.disabled = false;
    showToast('Delete failed: ' + err.message);
  }
}

// Keeps the Services form's "Source Vendor" dropdown (equipment-only, see
// _syncEquipmentFields()) in sync with the live vendor list, preserving
// whatever is currently selected.
function _syncEquipmentVendorDropdown() {
  const sel = document.getElementById('svc-vendor');
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML = '<option value="">— No specific vendor —</option>' +
    allEquipmentVendors.map(v => `<option value="${v.id}">${escHtml(v.name || '—')}</option>`).join('');
  sel.value = current;
}

// ============================================
//   HEALTH EDUCATION ARTICLES
// ============================================
let allHealthArticles = [];
let _editingHealthArticleId = null;
let _healthArticlesListener = null;

const HEALTH_ARTICLE_CATEGORY_ICONS = {
  'Heart Health': { icon: 'ti-heart', color: '#522546' },
  'Diabetes': { icon: 'ti-droplet', color: '#b71c1c' },
  'Pregnancy': { icon: 'ti-baby-carriage', color: '#a36bac' },
  'Nutrition': { icon: 'ti-salad', color: '#2e7d32' },
  'Mental Health': { icon: 'ti-brain', color: '#633058' },
  'Fitness': { icon: 'ti-barbell', color: '#1565c0' },
};

function loadHealthArticles() {
  if (_healthArticlesListener) _healthArticlesListener();
  _healthArticlesListener = db.collection('health_articles')
    .orderBy('createdAt', 'desc')
    .onSnapshot(snap => {
      allHealthArticles = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      filterHealthArticles();
      const enabledCount = allHealthArticles.filter(a => a.isEnabled).length;
      const badge = document.getElementById('nav-health-articles-count');
      if (badge) {
        if (enabledCount > 0) { badge.textContent = enabledCount; badge.style.display = 'inline'; }
        else badge.style.display = 'none';
      }
      setText('sec-health-articles', enabledCount);
    }, err => console.error('Health articles load error:', err));
}

function _filterHealthArticlesImpl() {
  const q        = (document.getElementById('health-article-search')?.value || '').toLowerCase();
  const category = document.getElementById('health-article-category-filter')?.value || 'all';
  const status   = document.getElementById('health-article-status-filter')?.value || 'all';
  let filtered = allHealthArticles;
  if (q) filtered = filtered.filter(a =>
    (a.title || '').toLowerCase().includes(q) ||
    (a.author || '').toLowerCase().includes(q)
  );
  if (category !== 'all') filtered = filtered.filter(a => a.category === category);
  if (status === 'featured')   filtered = filtered.filter(a => a.isFeatured);
  else if (status === 'enabled')  filtered = filtered.filter(a => a.isEnabled);
  else if (status === 'disabled') filtered = filtered.filter(a => !a.isEnabled);
  renderHealthArticlesList(filtered);
}
const filterHealthArticles = debounce(_filterHealthArticlesImpl, 180);

function renderHealthArticlesList(articles) {
  const el = document.getElementById('health-articles-list');
  if (!el) return;
  if (!articles.length) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon"><i class="ti ti-books"></i></div><p>No health articles added yet</p></div>';
    return;
  }
  el.innerHTML = articles.map(a => {
    const meta = HEALTH_ARTICLE_CATEGORY_ICONS[a.category] || { icon: 'ti-article', color: '#3f51b5' };
    const thumb = a.imageUrl
      ? `<img class="banner-thumb" src="${escHtml(a.imageUrl)}" alt="" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" />
         <div class="banner-thumb-placeholder" style="display:none;background:${meta.color}18;color:${meta.color};font-size:26px;"><i class="ti ${meta.icon}"></i></div>`
      : `<div class="banner-thumb-placeholder" style="background:${meta.color}18;color:${meta.color};font-size:26px;"><i class="ti ${meta.icon}"></i></div>`;
    return `
    <div class="banner-card" id="health-article-card-${a.id}">
      ${thumb}
      <div class="banner-info">
        <div class="banner-name">${escHtml(a.title || '—')}</div>
        <div class="banner-meta">${escHtml(a.author || '—')}${a.readTime ? ' · ' + escHtml(a.readTime) : ''}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
          <span class="pill" style="background:${meta.color}18;color:${meta.color};border:1px solid ${meta.color}44;">${escHtml(a.category || '—')}</span>
          ${a.isFeatured ? '<span class="pill pill-active"><i class="ti ti-star" style="font-size:11px;"></i> Featured</span>' : ''}
          ${a.isEnabled ? '' : '<span class="pill pill-suspended">Hidden</span>'}
        </div>
      </div>
      <div class="banner-actions">
        <button class="btn btn-outline" onclick="toggleHealthArticleFeatured('${a.id}', ${!a.isFeatured})" title="${a.isFeatured ? 'Unfeature' : 'Feature this article'}">
          <i class="ti ti-star${a.isFeatured ? '-filled' : ''}"></i>
        </button>
        <label class="toggle-label" title="${a.isEnabled ? 'Click to hide' : 'Click to show'}">
          <input type="checkbox" ${a.isEnabled ? 'checked' : ''} onchange="toggleHealthArticleVisibility('${a.id}', this.checked)" />
          <span class="toggle-switch"></span>
        </label>
        <button class="btn btn-outline" onclick="editHealthArticle('${a.id}')" title="Edit">
          <i class="ti ti-edit"></i>
        </button>
        <button class="btn btn-reject" onclick="deleteHealthArticle('${a.id}', this)" title="Delete">
          <i class="ti ti-trash"></i>
        </button>
      </div>
    </div>`;
  }).join('');
}

async function saveHealthArticle() {
  const title    = document.getElementById('ha-title')?.value.trim();
  const category = document.getElementById('ha-category')?.value;
  const author   = document.getElementById('ha-author')?.value.trim();
  const readTime = document.getElementById('ha-readtime')?.value.trim();
  const imageUrl = document.getElementById('ha-image')?.value.trim();
  const summary  = document.getElementById('ha-summary')?.value.trim();
  const content  = document.getElementById('ha-content')?.value.trim();
  const isFeatured = document.getElementById('ha-featured')?.checked || false;
  const isEnabled   = document.getElementById('ha-enabled')?.checked !== false;

  if (!title || !category || !author) {
    showToast('Title, category and author are required');
    return;
  }

  const btn = document.getElementById('save-health-article-btn');
  btn.disabled = true;
  btn.textContent = 'Saving…';

  const data = {
    title, category, author,
    readTime: readTime || '',
    imageUrl: imageUrl || '',
    summary:  summary  || '',
    content:  content  || '',
    isFeatured,
    isEnabled,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
  };

  try {
    if (_editingHealthArticleId) {
      await db.collection('health_articles').doc(_editingHealthArticleId).update(data);
      showToast('Article updated ✓');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      data.views = 0;
      await db.collection('health_articles').add(data);
      showToast('Article added ✓');
    }
    cancelHealthArticleEdit();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="ti ti-device-floppy"></i> Save Article';
  }
}

function editHealthArticle(id) {
  const a = allHealthArticles.find(x => x.id === id);
  if (!a) return;
  _editingHealthArticleId = id;
  document.getElementById('ha-title').value    = a.title    || '';
  document.getElementById('ha-category').value = a.category || 'Heart Health';
  document.getElementById('ha-author').value   = a.author   || '';
  document.getElementById('ha-readtime').value = a.readTime || '';
  document.getElementById('ha-image').value    = a.imageUrl || '';
  document.getElementById('ha-summary').value  = a.summary  || '';
  document.getElementById('ha-content').value  = a.content  || '';
  document.getElementById('ha-featured').checked = a.isFeatured || false;
  document.getElementById('ha-enabled').checked  = a.isEnabled  !== false;
  document.getElementById('health-article-form-title').textContent = 'Edit Health Article';
  document.getElementById('save-health-article-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Changes';
  document.getElementById('cancel-health-article-btn').style.display = 'inline-flex';
  document.getElementById('tab-health-articles').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelHealthArticleEdit() {
  _editingHealthArticleId = null;
  ['ha-title','ha-author','ha-readtime','ha-image','ha-summary','ha-content'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  const catEl = document.getElementById('ha-category');
  if (catEl) catEl.value = 'Heart Health';
  const featEl = document.getElementById('ha-featured');
  if (featEl) featEl.checked = false;
  const enEl = document.getElementById('ha-enabled');
  if (enEl) enEl.checked = true;
  document.getElementById('health-article-form-title').textContent = 'Add Health Article';
  document.getElementById('save-health-article-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Article';
  document.getElementById('cancel-health-article-btn').style.display = 'none';
}

async function toggleHealthArticleVisibility(id, enabled) {
  try {
    await db.collection('health_articles').doc(id).update({
      isEnabled: enabled,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast(enabled ? 'Article shown in app ✓' : 'Article hidden from app');
  } catch (err) {
    showToast('Update failed: ' + err.message);
  }
}

async function toggleHealthArticleFeatured(id, featured) {
  try {
    await db.collection('health_articles').doc(id).update({
      isFeatured: featured,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast(featured ? 'Article featured ✓' : 'Article unfeatured');
  } catch (err) {
    showToast('Update failed: ' + err.message);
  }
}

async function deleteHealthArticle(id, btn) {
  if (!(await showConfirm('Delete this health article? This cannot be undone.', {danger:true}))) return;
  btn.disabled = true;
  try {
    await db.collection('health_articles').doc(id).delete();
    showToast('Article deleted');
  } catch (err) {
    btn.disabled = false;
    showToast('Delete failed: ' + err.message);
  }
}

// ============================================
//   REFERRALS  (realtime, with fraud controls)
// ============================================

let _allReferrals      = [];
let _referralUnsub     = null;
let _refSettingsUnsub  = null;

// ── Realtime config listener ─────────────────────────────
function initReferralSettingsListener() {
  if (_refSettingsUnsub) _refSettingsUnsub();
  _refSettingsUnsub = db.collection('referralConfig').doc('settings')
    .onSnapshot(snap => {
      const d = snap.exists ? snap.data() : {};
      const set = (id, val) => { const el = document.getElementById(id); if (el) el[el.type === 'checkbox' ? 'checked' : 'value'] = val ?? el.defaultValue ?? ''; };
      set('ref-enabled',          d.referralEnabled !== false);
      set('ref-rewards-enabled',  d.rewardsEnabled  !== false);
      set('ref-referrer-reward',  d.referrerReward  ?? 50);
      set('ref-referred-reward',  d.referredReward  ?? 25);
      set('ref-trigger',          d.rewardTriggerCondition ?? 'on_signup');
      set('ref-max-limit',        d.maxReferralLimit ?? 0);
      set('ref-campaign-title',   d.campaignTitle   ?? 'Refer & Earn');
      set('ref-campaign-message', d.campaignMessage ?? '');
      set('ref-banner-text',      d.bannerText      ?? '');
      if (d.offerExpiryDate) {
        const dt  = d.offerExpiryDate.toDate ? d.offerExpiryDate.toDate() : new Date(d.offerExpiryDate);
        const el  = document.getElementById('ref-expiry-date');
        if (el) el.value = dt.toISOString().slice(0, 16);
      }
    }, err => console.error('referralConfig listener error', err));
}

// Keep legacy name so existing callers still work
// ── Save settings ────────────────────────────────────────
async function saveReferralSettings() {
  const btn    = document.getElementById('save-referral-btn');
  const status = document.getElementById('ref-save-status');
  btn.disabled = true;
  btn.innerHTML = '<i class="ti ti-loader"></i> Saving…';
  if (status) status.textContent = '';

  const referrerReward = parseFloat(document.getElementById('ref-referrer-reward').value) || 0;
  const referredReward = parseFloat(document.getElementById('ref-referred-reward').value) || 0;

  if (referrerReward < 0 || referredReward < 0) {
    showToast('Reward amounts must be non-negative.');
    btn.disabled = false;
    btn.innerHTML = '<i class="ti ti-device-floppy"></i> Save Settings';
    return;
  }

  const expiryRaw  = document.getElementById('ref-expiry-date').value;
  const expiryDate = expiryRaw ? firebase.firestore.Timestamp.fromDate(new Date(expiryRaw)) : null;

  const payload = {
    referralEnabled:        document.getElementById('ref-enabled').checked,
    rewardsEnabled:         document.getElementById('ref-rewards-enabled').checked,
    referrerReward,
    referredReward,
    rewardTriggerCondition: document.getElementById('ref-trigger').value,
    maxReferralLimit:       parseInt(document.getElementById('ref-max-limit').value) || 0,
    campaignTitle:          document.getElementById('ref-campaign-title').value.trim(),
    campaignMessage:        document.getElementById('ref-campaign-message').value.trim(),
    bannerText:             document.getElementById('ref-banner-text').value.trim(),
    offerExpiryDate:        expiryDate,
    updatedAt:              firebase.firestore.FieldValue.serverTimestamp(),
    updatedBy:              auth.currentUser?.email || 'admin',
  };

  try {
    await db.collection('referralConfig').doc('settings').set(payload, { merge: true });
    if (status) status.textContent = '✓ Saved ' + new Date().toLocaleTimeString();
    showToast('Referral settings saved ✓');
  } catch (err) {
    showToast('Save failed: ' + escHtml(err.message));
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="ti ti-device-floppy"></i> Save Settings';
  }
}

// ── Realtime referrals listener ───────────────────────────
function initReferralsListener() {
  if (_referralUnsub) _referralUnsub();
  document.getElementById('referrals-tbody').innerHTML =
    '<tr><td colspan="8" class="loading">Loading referrals…</td></tr>';

  _referralUnsub = db.collection('referrals')
    .orderBy('createdAt', 'desc')
    .limit(300)
    .onSnapshot(snap => {
      _allReferrals = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      _updateReferralStats(_allReferrals);
      _renderTopReferrers(_allReferrals);
      filterReferrals();
      setText('sec-referrals', _allReferrals.length);
    }, err => {
      document.getElementById('referrals-tbody').innerHTML =
        `<tr><td colspan="8" style="text-align:center;color:var(--danger);">Failed: ${escHtml(err.message)}</td></tr>`;
    });
}

// Keep legacy names so init block still works
// ── Stats update ─────────────────────────────────────────
function _updateReferralStats(list) {
  let total = 0, rewarded = 0, pending = 0, fraud = 0, totalRewards = 0;
  list.forEach(r => {
    total++;
    if      (r.status === 'rewarded') { rewarded++; totalRewards += (r.referrerRewardAmount||0)+(r.referredRewardAmount||0); }
    else if (r.status === 'pending')  { pending++; }
    else if (r.status === 'fraud')    { fraud++; }
  });
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('ref-stat-total',    total.toLocaleString());
  set('ref-stat-rewarded', rewarded.toLocaleString());
  set('ref-stat-pending',  pending.toLocaleString());
  set('ref-stat-rewards',  '₹' + totalRewards.toLocaleString('en-IN'));
  const fraudEl = document.getElementById('ref-stat-fraud');
  if (fraudEl) fraudEl.textContent = fraud.toLocaleString();
}

// ── Top referrers leaderboard ────────────────────────────
function _renderTopReferrers(list) {
  const tbody = document.getElementById('ref-top-tbody');
  if (!tbody) return;

  // Aggregate by referrer
  const map = {};
  list.forEach(r => {
    if (r.status === 'fraud') return;
    const key  = r.referrerId || '—';
    const name = r.referrerName || ('User …' + key.slice(-4));
    if (!map[key]) map[key] = { name, code: r.referralCode || '—', total: 0, rewarded: 0, earned: 0 };
    map[key].total++;
    if (r.status === 'rewarded') { map[key].rewarded++; map[key].earned += r.referrerRewardAmount || 0; }
  });

  const sorted = Object.values(map).sort((a, b) => b.earned - a.earned).slice(0, 10);
  if (!sorted.length) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);">No data yet.</td></tr>';
    return;
  }
  tbody.innerHTML = sorted.map((u, i) => `
    <tr>
      <td><span style="font-weight:700;color:var(--primary)">#${i+1}</span></td>
      <td>${escHtml(u.name)}</td>
      <td><code>${escHtml(u.code)}</code></td>
      <td>${u.rewarded} / ${u.total}</td>
      <td style="font-weight:700;color:var(--success)">₹${u.earned.toLocaleString('en-IN')}</td>
    </tr>`).join('');
}

// ── Filter & render referral history ─────────────────────
function _filterReferralsImpl() {
  const filter = (document.getElementById('ref-filter')?.value  || 'all');
  const search = (document.getElementById('ref-search')?.value  || '').toLowerCase().trim();

  let filtered = filter === 'all' ? [..._allReferrals] : _allReferrals.filter(r => r.status === filter);
  if (search) {
    filtered = filtered.filter(r =>
      (r.referrerName     || '').toLowerCase().includes(search) ||
      (r.referralCode     || '').toLowerCase().includes(search) ||
      (r.referrerId       || '').toLowerCase().includes(search) ||
      (r.referredUserId   || '').toLowerCase().includes(search)
    );
  }
  renderReferrals(filtered);
}
const filterReferrals = debounce(_filterReferralsImpl, 180);

function renderReferrals(list) {
  const tbody = document.getElementById('referrals-tbody');
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--text-muted);">No referrals found.</td></tr>';
    return;
  }
  tbody.innerHTML = list.map(r => {
    const date = r.createdAt?.toDate
      ? r.createdAt.toDate().toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' })
      : '—';
    const statusBadge = r.status === 'rewarded'
      ? '<span class="badge badge-green">Rewarded</span>'
      : r.status === 'fraud'
      ? '<span class="badge badge-red">Fraud</span>'
      : '<span class="badge badge-yellow">Pending</span>';
    const fraudBtn = r.status !== 'fraud'
      ? `<button class="btn-sm btn-danger" onclick="markReferralFraud('${r.id}')" title="Mark as fraud"></button>`
      : `<button class="btn-sm btn-secondary" onclick="unmarkReferralFraud('${r.id}')" title="Restore">↩</button>`;
    const rewardBtn = r.status === 'pending'
      ? `<button class="btn-sm btn-primary" onclick="manuallyRewardReferral('${r.id}')" title="Manually reward"></button>`
      : '';
    return `<tr>
      <td>${escHtml(r.referrerName || r.referrerId?.slice(0,8) || '—')}</td>
      <td>${escHtml(r.referredUserId?.slice(0,8) || '—')}</td>
      <td><code>${escHtml(r.referralCode || '—')}</code></td>
      <td>₹${(r.referrerRewardAmount || 0).toLocaleString('en-IN')}</td>
      <td>₹${(r.referredRewardAmount || 0).toLocaleString('en-IN')}</td>
      <td>${statusBadge}</td>
      <td>${date}</td>
      <td style="white-space:nowrap">${fraudBtn} ${rewardBtn}</td>
    </tr>`;
  }).join('');
}

// ── Fraud management ──────────────────────────────────────
async function markReferralFraud(referralId) {
  if (!(await showConfirm('Mark this referral as fraud? This will flag it for review.', {danger:true}))) return;
  try {
    await db.collection('referrals').doc(referralId).update({
      status:    'fraud',
      flaggedAt: firebase.firestore.FieldValue.serverTimestamp(),
      flaggedBy: auth.currentUser?.email || 'admin',
    });
    showToast('Referral flagged as fraud.');
  } catch (err) {
    showToast('Error: ' + escHtml(err.message));
  }
}

async function unmarkReferralFraud(referralId) {
  try {
    await db.collection('referrals').doc(referralId).update({ status: 'pending', flaggedAt: null });
    showToast('Referral restored to pending.');
  } catch (err) {
    showToast('Error: ' + escHtml(err.message));
  }
}

// ── Manual reward trigger (admin) ─────────────────────────
async function manuallyRewardReferral(referralId) {
  if (!(await showConfirm('Manually credit rewards for this referral now?'))) return;
  try {
    const snap = await db.collection('referrals').doc(referralId).get();
    if (!snap.exists) { showToast('Referral not found.'); return; }
    const r = snap.data();
    if (r.status !== 'pending') { showToast('Referral is not pending.'); return; }

    const batch = db.batch();

    // Credit referrer
    if ((r.referrerRewardAmount || 0) > 0 && r.referrerId) {
      const refRef = db.collection('users').doc(r.referrerId);
      batch.update(refRef, {
        walletBalance:  firebase.firestore.FieldValue.increment(r.referrerRewardAmount),
        referralPoints: firebase.firestore.FieldValue.increment(1),
      });
      batch.set(refRef.collection('transactions').doc(), {
        title: 'Referral Bonus (Admin)', amount: r.referrerRewardAmount,
        type: 'credit', category: 'referral',
        description: 'Manually credited by admin',
        timestamp: firebase.firestore.FieldValue.serverTimestamp(),
      });
    }

    // Credit referred user
    if ((r.referredRewardAmount || 0) > 0 && r.referredUserId) {
      const newRef = db.collection('users').doc(r.referredUserId);
      batch.update(newRef, { walletBalance: firebase.firestore.FieldValue.increment(r.referredRewardAmount) });
      batch.set(newRef.collection('transactions').doc(), {
        title: 'Welcome Bonus (Admin)', amount: r.referredRewardAmount,
        type: 'credit', category: 'referral',
        description: 'Manually credited by admin',
        timestamp: firebase.firestore.FieldValue.serverTimestamp(),
      });
    }

    // Update referral record
    batch.update(db.collection('referrals').doc(referralId), {
      status:     'rewarded',
      rewardedAt: firebase.firestore.FieldValue.serverTimestamp(),
      rewardedBy: auth.currentUser?.email || 'admin',
    });

    await batch.commit();
    showToast('Rewards credited successfully ✓');
  } catch (err) {
    showToast('Error: ' + escHtml(err.message));
  }
}

// ============================================
//   PATIENT FEEDBACK
// ============================================
let allFeedbacks = [];

function _filterFeedbackImpl() {
  const type   = document.getElementById('fb-type-filter').value;
  const rating = document.getElementById('fb-rating-filter').value;
  const q      = (document.getElementById('fb-search').value || '').toLowerCase();

  let list = [...allFeedbacks];

  if (type !== 'all')   list = list.filter(f => f.type === type);
  if (rating !== 'all') list = list.filter(f => (f.rating || 0) === parseInt(rating));
  if (q) list = list.filter(f =>
    (f.patientName || '').toLowerCase().includes(q) ||
    (f.doctorName  || '').toLowerCase().includes(q) ||
    (f.comment     || '').toLowerCase().includes(q)
  );

  renderFeedbackTable(list);
}
const filterFeedback = debounce(_filterFeedbackImpl, 180);

function renderFeedbackTable(list) {
  const tbody = document.getElementById('feedback-tbody');
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="loading">No feedback found</td></tr>';
    return;
  }

  tbody.innerHTML = list.map(f => {
    // Stars HTML
    const stars = Array.from({ length: 5 }, (_, i) =>
      `<span style="color:${i < (f.rating || 0) ? '#ffa000' : '#ddd'};font-size:13px;">&#9733;</span>`
    ).join('');

    // Feeling badge color
    const feelingColor = {
      'Much Better': '#2e7d32', 'Better': '#66bb6a',
      'Same': '#e65100',        'Worse':  '#b71c1c',
    }[f.feeling] || '#888';
    const feelingHtml = f.feeling
      ? `<span style="background:${feelingColor}20;color:${feelingColor};padding:3px 8px;border-radius:8px;font-size:11px;font-weight:700;">${escHtml(f.feeling)}</span>`
      : '—';

    // Type badge
    const typeHtml = f.type === 'immediate'
      ? '<span class="pill" style="background:#e3f2fd;color:#1565c0;">Immediate</span>'
      : '<span class="pill" style="background:#f3e5f5;color:#7b1fa2;">Follow-up</span>';

    const date = f.createdAt
      ? f.createdAt.toDate().toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' })
      : '—';

    const comment = f.comment
      ? `<span title="${escHtml(f.comment)}" style="cursor:help;">${escHtml(f.comment.length > 35 ? f.comment.slice(0, 35) + '…' : f.comment)}</span>`
      : '<span style="color:#aaa;">—</span>';

    return `<tr>
      <td><div class="user-name">${escHtml(f.patientName || '—')}</div></td>
      <td><div class="user-sub">${escHtml(f.doctorName || '—')}</div></td>
      <td>${typeHtml}</td>
      <td>${f.rating > 0 ? stars : '<span style="color:#aaa;">No rating</span>'}</td>
      <td>${feelingHtml}</td>
      <td>${f.painLevel > 0 ? `<b>${f.painLevel}</b>/10` : '0/10'}</td>
      <td style="max-width:200px;">${comment}</td>
      <td style="white-space:nowrap;">${date}</td>
    </tr>`;
  }).join('');
}

// ============================================
//   MOBILE SIDEBAR TOGGLE
// ============================================

function toggleSidebar() {
  const sidebar  = document.getElementById('sidebar');
  const overlay  = document.getElementById('sidebar-overlay');
  const isOpen   = sidebar.classList.contains('open');
  if (isOpen) {
    sidebar.classList.remove('open');
    overlay.classList.remove('active');
  } else {
    sidebar.classList.add('open');
    overlay.classList.add('active');
  }
}

function closeSidebar() {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebar-overlay').classList.remove('active');
}

// Close sidebar on tab nav click (mobile)
document.querySelectorAll('.nav-item[data-tab]').forEach(item => {
  item.addEventListener('click', () => {
    if (window.innerWidth <= 768) closeSidebar();
  });
});

// ============================================
//   REALTIME OVERVIEW — replace static .get()
// ============================================

let _overviewUnsubscribes = [];

function initOverviewRealtime() {
  _overviewUnsubscribes.forEach(u => u && u());
  _overviewUnsubscribes = [];

  // Doctors count — realtime
  _overviewUnsubscribes.push(
    db.collection('doctors').onSnapshot(snap => {
      // Non-Doctor partners (Lab/Pharmacy/Ambulance/Caregiver) also write a
      // sparse doctors/{uid} base-identity doc — see
      // partner_role_register_screen.dart, which explicitly documents this
      // as "the universal base identity document every role in this app
      // shares". Without this filter, every partner registration was
      // counted, listed, and notified here as if it were a doctor — a Lab
      // signup showed up as "New Doctor Registration" and sat forever in
      // the Pending Doctors widget (its real approval lives on
      // lab_profiles/{uid}, which "Approve" here never touches). A doc
      // reads as an actual doctor iff `roles` is absent/empty (legacy
      // doctor-only accounts predating the `roles` field) or explicitly
      // contains 'doctor' — mirrors AppRoleX.listFrom's own default.
      const isDoctorDoc = (d) => {
        const roles = Array.isArray(d.roles) ? d.roles : null;
        return !roles || roles.length === 0 || roles.includes('doctor');
      };
      const doctorDocs = snap.docs.filter(d => isDoctorDoc(d.data()));

      const el = document.getElementById('stat-doctors');
      if (el) { el.textContent = doctorDocs.length.toLocaleString(); el.classList.add('stat-updated'); setTimeout(() => el.classList.remove('stat-updated'), 500); }
      // Pending list
      // Also surfaces active doctors with a profile edit awaiting approval.
      const pendingDocs = doctorDocs.filter(d => { const x = d.data(); return !x.status || x.status === 'pending' || x.hasPendingChanges === true; }).slice(0, 8);
      renderPendingList(pendingDocs);
      // Notify new doctors
      snap.docChanges().forEach(change => {
        if (change.type === 'added') {
          const d = change.doc.data();
          if (isDoctorDoc(d) && (!d.status || d.status === 'pending')) {
            addSystemNotif('doctor_reg', { id: change.doc.id, name: d.name || 'New doctor', specialty: d.specialty || d.specialisation || d.specialization || '' });
          }
        }
      });
    }, err => console.error('doctors listener', err))
  );

  // Patients count: a server-side count (getPatientCount) refreshed every 60s.
  // Listening to the whole `users` collection would download every patient
  // document into the panel (and re-send on every change) at scale.
  const refreshPatientCount = async () => {
    try {
      const res = await functions.httpsCallable('getPatientCount')();
      const el = document.getElementById('stat-patients');
      if (el && res && res.data && typeof res.data.count === 'number') {
        el.textContent = res.data.count.toLocaleString();
        el.classList.add('stat-updated'); setTimeout(() => el.classList.remove('stat-updated'), 500);
      }
    } catch (err) { console.warn('patient count', err); }
  };
  refreshPatientCount();
  const patientCountTimer = setInterval(refreshPatientCount, 60000);
  _overviewUnsubscribes.push(() => clearInterval(patientCountTimer));

  // Revenue this month -- realtime
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  // Month revenue: server total (kept fresh by ensureOverviewRefresh); legacy listener only as fallback.
  overviewTotals().then(t => {
    if (t && typeof t.monthRevenue === 'number') {
      _ovServer.revenue = true; ensureOverviewRefresh(); applyOverviewTotals(t);
      return;
    }
    _overviewUnsubscribes.push(
      db.collection('payments').where('createdAt', '>=', startOfMonth).onSnapshot(snap => {
        let total = 0;
        snap.forEach(d => {
          const pd = d.data();
          if (!pd.status || pd.status === 'completed' || pd.status === 'success' || pd.status === 'paid') {
            total += pd.amount || 0;
          }
        });
        const el = document.getElementById('stat-revenue');
        if (el) { el.innerHTML = formatCurrency(total); el.classList.add('stat-updated'); setTimeout(() => el.classList.remove('stat-updated'), 500); }
      }, err => console.warn('payments listener:', err))
    );
  });

  // Open tickets count — realtime
  _overviewUnsubscribes.push(
    db.collection('support_tickets').where('status', '==', 'open').onSnapshot(snap => {
      const el = document.getElementById('stat-tickets');
      if (el) { el.textContent = snap.size; el.classList.add('stat-updated'); setTimeout(() => el.classList.remove('stat-updated'), 500); }
      const badge = document.getElementById('nav-ticket-count');
      if (badge) badge.textContent = snap.size;
      const stripEl = document.getElementById('strip-open-tickets');
      if (stripEl) stripEl.textContent = snap.size;
    }, err => console.error('tickets listener', err))
  );
}

// ============================================
//   REALTIME DOCTORS LIST
// ============================================

let _doctorsListener = null;

function loadDoctorsRealtime() {
  if (_doctorsListener) _doctorsListener();
  _doctorsListener = db.collection('doctors').orderBy('createdAt', 'desc').onSnapshot(snap => {
    // Same filter as initOverviewRealtime()'s doctors-count/pending-list
    // listener above (see its own comment for the full "why") — this table
    // had the identical bug: every Lab/Pharmacy/Ambulance/Caregiver/... partner
    // also writes a sparse doctors/{uid} base-identity doc, so without this
    // filter their pending registrations showed up in the Doctors tab tagged
    // "Doctor" (renderDoctorsTable's badge defaults to "Doctor" whenever
    // `type !== 'therapist'`, which is always true for a partner doc — it has
    // no `type` field at all) and "Approve" here never touched their real
    // approval gate on `{role}_profiles/{uid}`.
    const isDoctorDoc = (d) => {
      const roles = Array.isArray(d.roles) ? d.roles : null;
      return !roles || roles.length === 0 || roles.includes('doctor');
    };
    allDoctors = snap.docs
      .filter(doc => isDoctorDoc(doc.data()))
      .map(doc => ({ id: doc.id, ...doc.data() }));
    filterDoctorsTable();
  }, err => console.error('doctors list listener', err));
}

// ============================================
//   REALTIME TICKETS
// ============================================

let _ticketsListener = null;

function loadTicketsRealtime() {
  if (_ticketsListener) _ticketsListener();
  _ticketsListener = db.collection('support_tickets').orderBy('createdAt', 'desc').onSnapshot(snap => {
    allTickets = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    const openCount = allTickets.filter(t => t.status === 'open').length;
    document.getElementById('stat-tickets').textContent = openCount;
    const badge = document.getElementById('nav-ticket-count');
    if (badge) badge.textContent = openCount;
    filterTickets();
    renderRecentTickets(allTickets.filter(t => t.status === 'open'));
    // Notify new open tickets
    snap.docChanges().forEach(change => {
      if (change.type === 'added' && change.doc.data().status === 'open') {
        const t = change.doc.data();
        addSystemNotif('ticket', { id: change.doc.id, title: t.category ? capitalize(t.category) : (t.description || 'Support ticket'), priority: t.priority || 'medium', user: ticketRaisedBy(t).name });
      }
    });
  }, err => console.error('tickets listener', err));
}

// ============================================
//   REALTIME REVENUE
// ============================================

let _revenueListener = null;

function loadRevenueRealtime() {
  if (_revenueListener) _revenueListener();
  // Latest 500 payments only (list + chart); overall totals live on the Settlements tab (server-side).
  _revenueListener = db.collection('payments').orderBy('createdAt', 'desc').limit(500).onSnapshot(snap => {
    const payments = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    renderPaymentsTable(payments);
    buildRevenueDetailChart(payments);
  }, err => console.error('revenue listener', err));
}

// ============================================
//   REALTIME FEEDBACKS
// ============================================

let _feedbacksListener = null;

const FEEDBACK_LIST_LIMIT = 500;
const FEEDBACK_TOTAL_KEYS = ['total', 'immediate', 'followup', 'rated', 'ratingSum'];
let _fbServer = null; // server totals covering every feedback, or null (fallback: loaded list)

function renderFeedbackTotals() {
  let total, immediate, followup, avg;
  if (_fbServer) {
    total = _fbServer.total; immediate = _fbServer.immediate; followup = _fbServer.followup;
    avg = _fbServer.rated > 0 ? (_fbServer.ratingSum / _fbServer.rated).toFixed(1) : '—';
  } else {
    total     = allFeedbacks.length;
    immediate = allFeedbacks.filter(f => f.type === 'immediate').length;
    followup  = allFeedbacks.filter(f => f.type === 'followup').length;
    const ratings = allFeedbacks.map(f => f.rating || 0).filter(r => r > 0);
    avg = ratings.length ? (ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(1) : '—';
  }
    document.getElementById('fb-avg-rating').textContent = avg === '—' ? '—' : `${avg} â­`;
  document.getElementById('fb-total').textContent      = total.toLocaleString();
  document.getElementById('fb-immediate').textContent  = immediate.toLocaleString();
  document.getElementById('fb-followup').textContent   = followup.toLocaleString();
  const badge = document.getElementById('nav-feedback-count');
  if (badge) { badge.textContent = total; badge.style.display = total > 0 ? 'inline' : 'none'; }
}

function loadFeedbacksRealtime() {
  if (_feedbacksListener) _feedbacksListener();
  _feedbacksListener = null;
  adminAggCached('feedback', 'feedback', null, 20000).then(r => {
    const t = r && r.totals;
    _fbServer = allNumbers(t, FEEDBACK_TOTAL_KEYS) ? t : null;
    startFeedbackListener(!!_fbServer);
  });
}

function startFeedbackListener(bounded) {
  if (_feedbacksListener) _feedbacksListener();
  let q = db.collection('feedbacks').orderBy('createdAt', 'desc');
  if (bounded) q = q.limit(FEEDBACK_LIST_LIMIT); // totals come from the server; the table shows the latest ones
  _feedbacksListener = q.onSnapshot(snap => {
    allFeedbacks = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    renderFeedbackTotals();
    renderFeedbackTable(allFeedbacks);
    if (bounded) {
      throttled('fbTotals', 20000, async () => {
        try {
          const r = await adminAgg('feedback');
          if (allNumbers(r.totals, FEEDBACK_TOTAL_KEYS)) { _fbServer = r.totals; renderFeedbackTotals(); }
        } catch (e) { console.warn('feedback totals', e); }
      });
    }
  }, err => console.error('feedbacks listener', err));
}

// ============================================
//   REALTIME BANNERS
// ============================================

let _bannersListener = null;

function loadBannersRealtime() {
  if (_bannersListener) _bannersListener();
  _bannersListener = db.collection('banners').orderBy('createdAt', 'desc').onSnapshot(snap => {
    allBanners = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    renderBannersList(allBanners);
    const activeCount = allBanners.filter(b => isBannerActive(b)).length;
    const badge = document.getElementById('nav-banner-count');
    if (badge) { badge.textContent = activeCount; badge.style.display = activeCount > 0 ? 'inline' : 'none'; }
    setText('sec-banners', activeCount);
  }, err => console.error('banners listener', err));
}

// ============================================
//   PATCH initDashboard — USE REALTIME EVERYWHERE
// ============================================
//   LIVE CALLS — REALTIME DASHBOARD
// ============================================

let _activeCallsListener    = null;
let _completedCallsListener = null;
let _missedCallsListener    = null;
// Tracks elapsed seconds for each active call (keyed by consultationId).
const _callTimers = {};
let _callTickInterval = null;

function initLiveCallsListener() {
  _cleanupCallListeners();

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  // ── Active calls (pending + ongoing + active + scheduled_waiting) ───────────
  _activeCallsListener = db.collection('consultations')
    .where('status', 'in', ['pending', 'ongoing', 'active', 'scheduled_waiting'])
    .onSnapshot(snap => {
      const rows = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      _renderActiveCalls(rows);
      _updateCallsStripBadge(rows.length);
    }, err => console.error('[LiveCalls] active listener error:', err));

  // ── Completed today ────────────────────────────────────────────────────────
  _completedCallsListener = db.collection('consultations')
    .where('status', 'in', ['ended', 'completed'])
    .where('createdAt', '>=', todayStart)
    .orderBy('createdAt', 'desc')
    .limit(50)
    .onSnapshot(snap => {
      const rows = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      _renderCompletedCalls(rows);
      animateCounter(document.getElementById('calls-stat-completed'), rows.length);
      document.getElementById('completed-calls-count').textContent = rows.length + ' sessions';
      _computeAvgDuration(rows);
    }, err => console.error('[LiveCalls] completed listener error:', err));

  // ── Missed / declined today ────────────────────────────────────────────────
  _missedCallsListener = db.collection('consultations')
    .where('status', 'in', ['missed', 'declined', 'expired'])
    .where('createdAt', '>=', todayStart)
    .orderBy('createdAt', 'desc')
    .limit(50)
    .onSnapshot(snap => {
      const rows = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      _renderMissedCalls(rows);
      animateCounter(document.getElementById('calls-stat-missed'), rows.length);
      document.getElementById('missed-calls-count').textContent = rows.length + ' calls';
    }, err => console.error('[LiveCalls] missed listener error:', err));

  // Tick every second to update elapsed duration for active calls.
  _callTickInterval = setInterval(_tickActiveCalls, 1000);
}

function _cleanupCallListeners() {
  if (_activeCallsListener)    { _activeCallsListener();    _activeCallsListener    = null; }
  if (_completedCallsListener) { _completedCallsListener(); _completedCallsListener = null; }
  if (_missedCallsListener)    { _missedCallsListener();    _missedCallsListener    = null; }
  if (_callTickInterval)       { clearInterval(_callTickInterval); _callTickInterval = null; }
}

function _updateCallsStripBadge(count) {
  const el = document.getElementById('strip-active-calls');
  if (el) el.textContent = count;
  animateCounter(document.getElementById('calls-stat-active'), count);

  const badge = document.getElementById('nav-calls-count');
  if (badge) {
    if (count > 0) {
      badge.textContent = count;
      badge.style.display = 'inline-block';
    } else {
      badge.style.display = 'none';
    }
  }
  const updated = document.getElementById('active-calls-updated');
  const now = new Date();
  if (updated) updated.textContent = 'Updated ' + now.getHours() + ':' + String(now.getMinutes()).padStart(2,'0') + ':' + String(now.getSeconds()).padStart(2,'0');
}

function _renderActiveCalls(rows) {
  const tbody = document.getElementById('active-calls-tbody');
  if (!tbody) return;
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:32px;color:var(--text-secondary);">No active calls right now</td></tr>';
    return;
  }

  // Seed timer registry for new calls.
  const now = Date.now();
  rows.forEach(r => {
    if (!_callTimers[r.id]) {
      let startMs = now;
      if (r.startedAt && r.startedAt.toDate) startMs = r.startedAt.toDate().getTime();
      else if (r.createdAt && r.createdAt.toDate) startMs = r.createdAt.toDate().getTime();
      _callTimers[r.id] = startMs;
    }
  });
  // Remove stale entries.
  const activeIds = new Set(rows.map(r => r.id));
  Object.keys(_callTimers).forEach(id => { if (!activeIds.has(id)) delete _callTimers[id]; });

  tbody.innerHTML = rows.map(r => {
    const statusColor = r.status === 'active' ? '#1e8e3e' : r.status === 'ongoing' ? '#0277bd' : r.status === 'scheduled_waiting' ? '#8e44ad' : '#f9a825';
    const statusLabel = r.status === 'active' ? '🟢 In Call' : r.status === 'ongoing' ? '🔵 Joining' : r.status === 'scheduled_waiting' ? '🟣 Waiting for Doctor' : '🟡 Ringing';
    const started = r.startedAt && r.startedAt.toDate
      ? r.startedAt.toDate().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
      : (r.createdAt && r.createdAt.toDate ? r.createdAt.toDate().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—');
    return `<tr data-call-id="${escHtml(r.id)}">
      <td>${escHtml(r.patientName || '—')}</td>
      <td>${escHtml(r.doctorName || '—')}</td>
      <td style="color:var(--text-secondary);font-size:12px;">${escHtml(r.doctorSpecialty || '—')}</td>
      <td>${escHtml(r.consultationType || 'Video')}</td>
      <td>${escHtml(started)}</td>
      <td class="call-duration" data-call-id="${escHtml(r.id)}">—</td>
      <td><span style="background:${statusColor}1a;color:${statusColor};padding:3px 10px;border-radius:12px;font-size:11px;font-weight:700;">${statusLabel}</span></td>
    </tr>`;
  }).join('');
}

function _tickActiveCalls() {
  const now = Date.now();
  document.querySelectorAll('.call-duration[data-call-id]').forEach(el => {
    const id = el.dataset.callId;
    const startMs = _callTimers[id];
    if (!startMs) return;
    const elapsed = Math.floor((now - startMs) / 1000);
    const m = Math.floor(elapsed / 60);
    const s = elapsed % 60;
    el.textContent = m + ':' + String(s).padStart(2, '0');
  });
}

function _renderCompletedCalls(rows) {
  const tbody = document.getElementById('completed-calls-tbody');
  if (!tbody) return;
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--text-secondary);">No completed calls today</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(r => {
    const endedAt = r.endedAt && r.endedAt.toDate
      ? r.endedAt.toDate().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
      : '—';
    let duration = '—';
    if (r.startedAt && r.endedAt && r.startedAt.toDate && r.endedAt.toDate) {
      const secs = Math.round((r.endedAt.toDate() - r.startedAt.toDate()) / 1000);
      duration = Math.floor(secs / 60) + 'm ' + (secs % 60) + 's';
    }
    return `<tr>
      <td>${escHtml(r.patientName || '—')}</td>
      <td>${escHtml(r.doctorName || '—')}</td>
      <td>${escHtml(r.consultationType || 'Video')}</td>
      <td>${escHtml(duration)}</td>
      <td>${escHtml(endedAt)}</td>
      <td><span style="background:#e8f5e9;color:#1e8e3e;padding:3px 10px;border-radius:12px;font-size:11px;font-weight:700;">✓ Completed</span></td>
    </tr>`;
  }).join('');
}

function _renderMissedCalls(rows) {
  const tbody = document.getElementById('missed-calls-tbody');
  if (!tbody) return;
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-secondary);">No missed calls today</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(r => {
    const createdAt = r.createdAt && r.createdAt.toDate
      ? r.createdAt.toDate().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
      : '—';
    const reasonColor = r.status === 'declined' ? '#e65100' : '#b71c1c';
    const reasonLabel = r.status === 'declined' ? 'Declined' : r.status === 'expired' ? 'Expired' : 'Missed';
    return `<tr>
      <td>${escHtml(r.patientName || '—')}</td>
      <td>${escHtml(r.doctorName || '—')}</td>
      <td>${escHtml(r.consultationType || 'Video')}</td>
      <td>${escHtml(createdAt)}</td>
      <td><span style="background:${reasonColor}1a;color:${reasonColor};padding:3px 10px;border-radius:12px;font-size:11px;font-weight:700;">${escHtml(reasonLabel)}</span></td>
    </tr>`;
  }).join('');
}

function _computeAvgDuration(rows) {
  const el = document.getElementById('calls-stat-avg-duration');
  if (!el) return;
  const valid = rows.filter(r => r.startedAt && r.endedAt && r.startedAt.toDate && r.endedAt.toDate);
  if (valid.length === 0) { el.textContent = '—'; return; }
  const totalMins = valid.reduce((sum, r) => {
    return sum + (r.endedAt.toDate() - r.startedAt.toDate()) / 60000;
  }, 0);
  el.textContent = (totalMins / valid.length).toFixed(1);
}

// Wire Live Calls tab initialisation on first navigation to that tab.
let _liveCallsInited = false;
document.addEventListener('DOMContentLoaded', () => {
  document.querySelector('.nav-item[data-tab="calls"]')?.addEventListener('click', () => {
    if (!_liveCallsInited) {
      _liveCallsInited = true;
      initLiveCallsListener();
    }
  });
});

// ============================================

// Start a data listener only if this admin role can open one of the tabs that shows
// it. The panel used to start every listener at login for every role, so Finance,
// Support and Marketing logins hit "Missing or insufficient permissions" (the rules
// correctly refuse those reads) and wasted work. Director has every tab.
const ACCT_ROLE_TABS = ['acct-doctors', 'acct-nurses', 'acct-lab', 'acct-pharmacy', 'acct-ambulance', 'acct-physio',
  'acct-dietician', 'acct-hospitals', 'acct-care-assistants', 'acct-equipment', 'acct-counsellors'];
function onlyForTabs(tabs, fn) {
  if (tabs.some(canAccessTab)) fn();
}

function initDashboard() {
  initOverviewRealtime();
  onlyForTabs(['acct-doctors'], loadDoctorsRealtime);
  onlyForTabs(['patients'], loadPatients);
  onlyForTabs(['revenue'], loadRevenueRealtime);
  onlyForTabs(['medicines'], loadMedicines);
  onlyForTabs(['tickets'], loadTicketsRealtime);
  onlyForTabs(['reports'], loadReportsList);
  onlyForTabs(['banners'], loadBannersRealtime);
  onlyForTabs(['hospitals', 'acct-hospitals'], loadHospitals);
  initHospitalPlaceAutocomplete();
  onlyForTabs(['bill-discounts'], loadBillDiscounts);
  onlyForTabs(['ambulances'], loadAmbulances);
  onlyForTabs(['equipmentVendors', 'acct-equipment'], loadEquipmentVendors);
  onlyForTabs(['health-articles'], loadHealthArticles);
  onlyForTabs(['referrals'], initReferralSettingsListener);
  onlyForTabs(['referrals'], initReferralsListener);
  onlyForTabs(['feedback'], loadFeedbacksRealtime);
  onlyForTabs(['requests'], initRequestsListener);
  initNotificationsListener();
  initAdminAlertsListener();
  onlyForTabs(['services'], initServicesListener);
  onlyForTabs(['medicines'], initMedicinesCatalogueListener);
  onlyForTabs(['appointments'], initAppointmentsListener);
  onlyForTabs(['wallet'], initWalletListener);
  onlyForTabs(['broadcast'], loadBroadcasts);
  onlyForTabs(['acct-doctors'], loadSpecRequests);
  onlyForTabs(['reviews'], loadReviews);
  onlyForTabs(['quality-analytics'], loadQualityAnalytics);
  onlyForTabs(['maternity'], initMaternityListeners);
  loadLiveStrip();
  startRealtimeRevenue();
  initConnectionMonitor();
  updateAdminDisplayName();
  updateLastRefreshTime();
  // Always start the active-calls badge listener regardless of which tab is active,
  // so the strip counter and nav badge update in realtime from the first login.
  initLiveCallsListener();
  _liveCallsInited = true;
  onlyForTabs(['caregivers', 'acct-care-assistants'], initCaregiversListener);
  onlyForTabs(['care-assistants', 'acct-care-assistants'], initCareAssistantsListener);
  buildRevenueChart();
  loadLiveActivityFeed();
  updateRevenueSummaryRow();
  // Partner-account lists need an Accounts tab; the platform-fee card (Director/Finance)
  // is fed by startPlatformFeeCfgListener, which initPartnerListeners also starts.
  if (ACCT_ROLE_TABS.some(canAccessTab)) initPartnerListeners(); else startPlatformFeeCfgListener();
  onlyForTabs(['hospitals', 'acct-hospitals'], initHospitalActivityListeners);
  // Populate the applicable/eligible-services checkbox groups up front so
  // they're ready no matter which tab the admin opens first.
  renderServiceCheckboxes('coupon-services-checks', []);
  renderServiceCheckboxes('campaign-services-checks', []);
  couponDiscountTypeChanged();
  buildSettlementAnalyticsCharts();
}

function updateAdminDisplayName() {
  const user = auth.currentUser;
  if (!user) return;
  const name = (user.displayName || user.email || 'Admin').split('@')[0];
  const el = document.getElementById('admin-name');
  if (el) el.textContent = name;
  const av = document.getElementById('admin-avatar');
  if (av) av.textContent = getInitials(name);
  const roleEl = document.getElementById('admin-role');
  const meta = ROLE_LABELS[currentAdminRole];
  if (roleEl) roleEl.textContent = (meta ? meta.name : currentAdminRole) + ' profile';
}

// ============================================
//   MEDICINES CATALOGUE — FULL CRUD
// ============================================

let _allMedCat         = [];
let _editingMedCatId   = null;
let _medCatListener    = null;

function initMedicinesCatalogueListener() {
  if (_medCatListener) _medCatListener();
  _medCatListener = db.collection('medicines_catalogue')
    .orderBy('createdAt', 'desc')
    .onSnapshot(snap => {
      _allMedCat = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      renderMedCatList();
    }, err => console.error('[MedCat]', err));
}

function renderMedCatList() {
  const tbody = document.getElementById('med-cat-tbody');
  if (!tbody) return;
  const countEl = document.getElementById('med-cat-count-label');
  if (countEl) countEl.textContent = `${_allMedCat.length} medicine${_allMedCat.length !== 1 ? 's' : ''}`;

  if (_allMedCat.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:24px;">No medicines in catalogue yet. Add one above.</td></tr>';
    return;
  }

  tbody.innerHTML = _allMedCat.map(m => `
    <tr>
      <td><strong>${escHtml(m.name || '')}</strong></td>
      <td>${escHtml(m.brand || '')}</td>
      <td>₹${escHtml(String(m.price || 0))}</td>
      <td>₹${escHtml(String(m.mrp || 0))}</td>
      <td>${escHtml(String(m.qty || 1))} ${escHtml(m.unit || 'Tablets')}</td>
      <td>${m.requiresPrescription ? '<span style="color:#e65100;font-weight:700;">Rx</span>' : '—'}</td>
      <td>
        <span style="display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:20px;font-size:11px;font-weight:700;
          background:${m.isActive !== false ? '#e8f5e9' : '#fce4ec'};
          color:${m.isActive !== false ? '#2e7d32' : '#c62828'};">
          ${m.isActive !== false ? 'Active' : 'Hidden'}
        </span>
      </td>
      <td>
        <div style="display:flex;gap:6px;">
          <button onclick="editMedCat('${escHtml(m.id)}')" class="btn btn-sm btn-outline" title="Edit">
            <i class="ti ti-pencil"></i>
          </button>
          <button onclick="toggleMedCatActive('${escHtml(m.id)}', ${m.isActive !== false})" class="btn btn-sm btn-outline" title="${m.isActive !== false ? 'Hide' : 'Show'}">
            <i class="ti ti-${m.isActive !== false ? 'eye-off' : 'eye'}"></i>
          </button>
          <button onclick="deleteMedCat('${escHtml(m.id)}')" class="btn btn-sm btn-outline" style="color:var(--danger);" title="Delete">
            <i class="ti ti-trash"></i>
          </button>
        </div>
      </td>
    </tr>
  `).join('');
}

async function saveMedicineCatalogue() {
  const name  = (document.getElementById('med-cat-name')?.value  || '').trim();
  const brand = (document.getElementById('med-cat-brand')?.value || '').trim();
  const price = parseInt(document.getElementById('med-cat-price')?.value || '0', 10);
  const mrp   = parseInt(document.getElementById('med-cat-mrp')?.value   || '0', 10);
  const qty   = parseInt(document.getElementById('med-cat-qty')?.value   || '1', 10);
  const unit  = document.getElementById('med-cat-unit')?.value  || 'Tablets';
  const rx    = document.getElementById('med-cat-rx')?.checked  || false;
  const active = document.getElementById('med-cat-active')?.checked !== false;

  if (!name || !brand) { showToast('Medicine name and brand are required.'); return; }
  if (!price || price <= 0) { showToast('Enter a valid selling price.'); return; }

  const data = {
    name, brand, price, mrp: mrp || price, qty: qty || 1, unit,
    requiresPrescription: rx,
    isActive: active,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
  };

  const btn = document.querySelector('[onclick="saveMedicineCatalogue()"]');
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="ti ti-loader"></i> Saving…'; }

  try {
    if (_editingMedCatId) {
      await db.collection('medicines_catalogue').doc(_editingMedCatId).update(data);
      showToast('Medicine updated ✓');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('medicines_catalogue').add(data);
      showToast('Medicine added to catalogue ✓');
    }
    cancelMedicineCatalogueEdit();
  } catch (e) {
    showToast('Save failed: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="ti ti-device-floppy"></i> <span id="med-cat-save-label">Add Medicine</span>'; }
  }
}

function editMedCat(id) {
  const m = _allMedCat.find(x => x.id === id);
  if (!m) return;
  _editingMedCatId = id;

  const setVal = (elId, val) => { const el = document.getElementById(elId); if (el) el.value = val ?? ''; };
  setVal('med-cat-name',  m.name  || '');
  setVal('med-cat-brand', m.brand || '');
  setVal('med-cat-price', m.price || 0);
  setVal('med-cat-mrp',   m.mrp   || 0);
  setVal('med-cat-qty',   m.qty   || 1);
  setVal('med-cat-unit',  m.unit  || 'Tablets');

  const rxEl  = document.getElementById('med-cat-rx');
  const actEl = document.getElementById('med-cat-active');
  if (rxEl)  rxEl.checked  = m.requiresPrescription || false;
  if (actEl) actEl.checked = m.isActive !== false;

  const saveLabel = document.getElementById('med-cat-save-label');
  const cancelBtn = document.getElementById('med-cat-cancel');
  if (saveLabel) saveLabel.textContent = 'Update Medicine';
  if (cancelBtn) cancelBtn.style.display = 'inline-flex';

  document.getElementById('med-cat-name')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function cancelMedicineCatalogueEdit() {
  _editingMedCatId = null;
  ['med-cat-name','med-cat-brand','med-cat-price','med-cat-mrp','med-cat-qty'].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = '';
  });
  const unitEl = document.getElementById('med-cat-unit');
  if (unitEl) unitEl.value = 'Tablets';
  const rxEl = document.getElementById('med-cat-rx');
  if (rxEl) rxEl.checked = false;
  const actEl = document.getElementById('med-cat-active');
  if (actEl) actEl.checked = true;
  const saveLabel = document.getElementById('med-cat-save-label');
  if (saveLabel) saveLabel.textContent = 'Add Medicine';
  const cancelBtn = document.getElementById('med-cat-cancel');
  if (cancelBtn) cancelBtn.style.display = 'none';
}

async function toggleMedCatActive(id, currentlyActive) {
  try {
    await db.collection('medicines_catalogue').doc(id).update({
      isActive: !currentlyActive,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast(currentlyActive ? 'Medicine hidden from app' : 'Medicine visible in app ✓');
  } catch (e) { showToast('Update failed: ' + e.message); }
}

async function deleteMedCat(id) {
  if (!(await showConfirm('Delete this medicine from the catalogue? This cannot be undone.', {danger:true}))) return;
  try {
    await db.collection('medicines_catalogue').doc(id).delete();
    showToast('Medicine deleted');
  } catch (e) { showToast('Delete failed: ' + e.message); }
}

// Show/hide equipment-only fields (deposit, buy price) and adjust price
// labelling/unit visibility based on the active service category. Equipment
// rent pricing is always per-day, so the generic Price Unit picker is hidden
// and a dedicated Buy Price field is shown instead.
function _syncEquipmentFields() {
  const isEquipment = _activeServiceCategory === 'equipment';
  const depositGroup  = document.getElementById('svc-deposit-group');
  const buyPriceGroup = document.getElementById('svc-buy-price-group');
  const priceUnitGroup = document.getElementById('svc-price-unit-group');
  const priceLabel    = document.getElementById('svc-price-label');
  const vendorGroup   = document.getElementById('svc-vendor-group');
  if (depositGroup)   depositGroup.style.display   = isEquipment ? 'block' : 'none';
  if (buyPriceGroup)  buyPriceGroup.style.display  = isEquipment ? 'block' : 'none';
  if (priceUnitGroup) priceUnitGroup.style.display = isEquipment ? 'none'  : 'block';
  if (priceLabel)     priceLabel.textContent       = isEquipment ? 'Rent Price / Day (₹)' : 'Price (₹)';
  if (vendorGroup)     vendorGroup.style.display    = isEquipment ? 'block' : 'none';
  if (isEquipment) _syncEquipmentVendorDropdown();
  // Equipment is vendor-only: no admin add/edit form, just a notice.
  const formCard = document.getElementById('service-form-card');
  const eqNotice = document.getElementById('service-equipment-notice');
  if (formCard) formCard.style.display = isEquipment ? 'none' : '';
  if (eqNotice) eqNotice.style.display = isEquipment ? 'block' : 'none';
}

// ============================================
//   SERVICES MANAGEMENT — FULL CRUD
// ============================================

let allServices           = [];
let _editingServiceId     = null;
let _servicesListener     = null;
let _activeServiceCategory = null;

const svcTypeColors = {
  diagnostics:      { bg: '#e0f7fa', fg: '#0097a7', icon: '' },
  lab_tests:        { bg: '#e8eaf6', fg: '#3949ab', icon: '' },
  physiotherapy:    { bg: '#e3f2fd', fg: '#1565c0', icon: '' },
  care_assistant:   { bg: '#fff3e0', fg: '#e65100', icon: '' },
  caregivers:       { bg: '#fce4ec', fg: '#c2185b', icon: '' },
  equipment:        { bg: '#eceff1', fg: '#37474f', icon: '' },
  consultation:     { bg: '#f3e5f5', fg: '#7b1fa2', icon: '' },
  nutrition:        { bg: '#e8f5e9', fg: '#2e7d32', icon: '' },
  counselling:      { bg: '#e0f2f1', fg: '#00695c', icon: ' ' },
  medicine_delivery:{ bg: '#fff8e1', fg: '#f57f17', icon: '' },
};

function svcTypeLabel(type) {
  const m = {
    diagnostics:'Diagnostics', lab_tests:'Lab Tests', physiotherapy:'Physiotherapy',
    care_assistant:'Care Assistant', caregivers:'Nurses', equipment:'Equipment',
    consultation:'Consultation', nutrition:'Dietician', counselling:'Counselling',
    medicine_delivery:'Medicine Delivery',
  };
  return m[type] || capitalize(String(type || 'Service').replace(/[^\w ]/g, ''));
}

function initServicesListener() {
  if (_servicesListener) _servicesListener();
  _servicesListener = db.collection('services').orderBy('createdAt', 'desc').onSnapshot(snap => {
    allServices = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    filterServices();

    // Nav badge
    const enabledCount = allServices.filter(s => s.isEnabled).length;
    const badge = document.getElementById('nav-services-count');
    if (badge) { badge.textContent = enabledCount; badge.style.display = enabledCount > 0 ? 'inline' : 'none'; }

    // Update hub counts per category
    const catKeys = ['diagnostics','lab_tests','physiotherapy','care_assistant','caregivers','equipment','consultation','nutrition','counselling','medicine_delivery'];
    catKeys.forEach(key => {
      const count = allServices.filter(s => s.type === key).length;
      const el = document.getElementById(`hub-count-${key}`);
      if (el) el.textContent = count === 0 ? 'No services' : `${count} service${count !== 1 ? 's' : ''}`;
    });
  }, err => console.error('services listener', err));
}

function _filterServicesImpl() {
  const q      = (document.getElementById('service-search')?.value || '').toLowerCase();
  let filtered = allServices;
  if (_activeServiceCategory) filtered = filtered.filter(s => s.type === _activeServiceCategory);
  if (q) filtered = filtered.filter(s =>
    (s.name || '').toLowerCase().includes(q) ||
    (s.description || '').toLowerCase().includes(q)
  );
  renderServicesList(filtered);

  const countEl = document.getElementById('cat-view-count-label');
  if (countEl && _activeServiceCategory) {
    countEl.textContent = `${filtered.length} service${filtered.length !== 1 ? 's' : ''}`;
  }
}
const filterServices = debounce(_filterServicesImpl, 180);

function openServiceCategory(key) {
  _activeServiceCategory = key;
  cancelServiceEdit();

  const tc    = svcTypeColors[key] || { bg: '#f3e5f5', fg: '#7b1fa2', icon: '' };
  const label = svcTypeLabel(key);

  // Category detail header
  document.getElementById('cat-view-icon-lg').innerHTML =
    `<div style="width:52px;height:52px;border-radius:14px;background:${tc.bg};color:${tc.fg};display:flex;align-items:center;justify-content:center;font-size:26px;">${tc.icon}</div>`;
  document.getElementById('cat-view-name').textContent = label;
  document.getElementById('cat-services-list-title').textContent = label + ' Services';

  // Lock category in form
  document.getElementById('svc-type').value = key;
  document.getElementById('svc-type-display').innerHTML =
    `<span style="font-size:16px;line-height:1;">${tc.icon}</span><span style="color:var(--text-secondary);font-size:13px;">${label} (auto-assigned)</span>`;

  // Show detail, hide hub
  document.getElementById('services-hub').style.display     = 'none';
  document.getElementById('services-cat-view').style.display = 'block';

  // Update topbar page subtitle
  document.getElementById('page-sub').textContent = 'Services › ' + label;

  filterServices();
  _syncEquipmentFields();
}

function backToServicesHub() {
  _activeServiceCategory = null;
  document.getElementById('services-hub').style.display     = 'block';
  document.getElementById('services-cat-view').style.display = 'none';
  document.getElementById('page-sub').textContent =
    new Date().toLocaleDateString('en-IN', { weekday:'long', year:'numeric', month:'long', day:'numeric' });
}

function renderServicesList(services) {
  const el = document.getElementById('services-list');
  if (!el) return;
  if (!services.length) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon"> </div><p>No services added yet — create one above.</p></div>';
    return;
  }
  el.innerHTML = services.slice(0, pageShown('services')).map(s => {
    const tc      = svcTypeColors[s.type] || { bg: '#f3e5f5', fg: '#6a1b9a', icon: '' };
    const priceStr = s.price
      ? `₹${Number(s.price).toLocaleString('en-IN')} <span style="font-size:11px;font-weight:400;color:var(--text-muted);">${s.priceUnit ? '/ '+escHtml(String(s.priceUnit).replace('_',' ')) : ''}</span>`
      : '<span style="color:var(--text-muted);font-size:12px;">Price not set</span>';
    const buyPriceStr = (s.type === 'equipment' && s.purchasePrice)
      ? `<span class="service-price">Buy: ₹${Number(s.purchasePrice).toLocaleString('en-IN')}</span>`
      : '';
    const thumb = s.imageUrl
      ? `<img class="service-thumb" src="${escHtml(s.imageUrl)}" alt="${escHtml(s.name || '')}" loading="lazy" />`
      : `<div class="service-thumb-placeholder" style="background:${tc.bg};color:${tc.fg};">${tc.icon}</div>`;
    return `
    <div class="service-card" id="service-card-${s.id}">
      ${thumb}
      <div class="service-info">
        <div class="service-name">${escHtml(s.name || '—')}</div>
        <div class="service-meta">${escHtml(s.description || '')}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center;">
          <span class="svc-type-badge" style="background:${tc.bg};color:${tc.fg};">${tc.icon} ${svcTypeLabel(s.type)}</span>
          <span class="service-price">${priceStr}</span>
          ${buyPriceStr}
          ${s.duration ? `<span class="banner-cta-chip">â± ${escHtml(s.duration)}</span>` : ''}
          ${s.isFeatured ? '<span class="pill pill-active">â­ Featured</span>' : ''}
          ${s.isEnabled ? '<span class="pill pill-active">Enabled</span>' : '<span class="pill pill-suspended">Disabled</span>'}
        </div>
      </div>
      <div class="service-actions">
        <label class="toggle-label" title="${s.isEnabled ? 'Disable' : 'Enable'}">
          <input type="checkbox" ${s.isEnabled ? 'checked' : ''} onchange="toggleService('${s.id}', this.checked)" />
          <span class="toggle-switch"></span>
        </label>
        ${s.type === 'equipment' ? '' : `<button class="btn btn-outline" onclick="editService('${s.id}')" title="Edit" aria-label="Edit">
          <i class="ti ti-edit"></i>
        </button>
        <button class="btn btn-reject" onclick="deleteService('${s.id}', ${escJsAttr(s.storagePath||'')}, this)" title="Delete" aria-label="Delete">
          <i class="ti ti-trash"></i>
        </button>`}
      </div>
    </div>`;
  }).join('') + loadMoreCard('services', services.length, 'filterServices();');
}

async function saveService() {
  const name        = document.getElementById('svc-name')?.value.trim();
  const type        = document.getElementById('svc-type')?.value;
  const price       = document.getElementById('svc-price')?.value;
  const priceUnit   = document.getElementById('svc-price-unit')?.value;
  const duration    = document.getElementById('svc-duration')?.value.trim();
  const description = document.getElementById('svc-desc')?.value.trim();
  const isEnabled   = document.getElementById('svc-enabled')?.checked !== false;
  const isFeatured  = document.getElementById('svc-featured')?.checked || false;
  const depositRaw  = document.getElementById('svc-deposit')?.value;
  const deposit     = type === 'equipment' && depositRaw ? parseFloat(depositRaw) : null;
  const buyPriceRaw = document.getElementById('svc-buy-price')?.value;
  const purchasePrice = type === 'equipment' && buyPriceRaw ? parseFloat(buyPriceRaw) : null;
  const sourceVendorId = type === 'equipment' ? (document.getElementById('svc-vendor')?.value || null) : null;
  const fileInput   = document.getElementById('service-file-input');
  const file        = fileInput?.files[0];

  if (!name) { showToast('Service name is required'); return; }
  if (!type)  { showToast('Please select a category'); return; }
  if (type === 'equipment') { showToast('Equipment is now uploaded by equipment vendors only'); return; }

  const btn      = document.getElementById('save-service-btn');
  const progress = document.getElementById('service-upload-progress');
  btn.disabled   = true;

  let imageUrl    = '';
  let storagePath = '';

  if (_editingServiceId && !file) {
    const existing = allServices.find(s => s.id === _editingServiceId);
    imageUrl    = existing?.imageUrl    || '';
    storagePath = existing?.storagePath || '';
  }

  if (file) {
    if (file.size > 5 * 1024 * 1024) { showToast('Image too large — max 5 MB'); btn.disabled = false; return; }
    progress.style.display = 'flex';
    btn.style.display = 'none';
    const safeName  = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    storagePath     = `services/${Date.now()}_${safeName}`;
    try {
      const ref  = storage.ref(storagePath);
      const task = ref.put(file, { contentType: file.type });
      await new Promise((res, rej) => task.on('state_changed', null, rej, res));
      imageUrl = await ref.getDownloadURL();
    } catch (err) {
      showToast('Upload failed: ' + err.message);
      progress.style.display = 'none';
      btn.style.display = 'inline-flex';
      btn.disabled = false;
      return;
    }
    progress.style.display = 'none';
    btn.style.display = 'inline-flex';
  }

  const data = {
    name, type,
    price:       price ? parseFloat(price) : null,
    priceUnit:   type === 'equipment' ? 'per_day' : (priceUnit || 'per_session'),
    duration:    duration   || null,
    description: description || null,
    deposit:     deposit,
    purchasePrice: purchasePrice,
    sourceVendorId: sourceVendorId,
    imageUrl, storagePath,
    isEnabled, isFeatured,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    updatedBy: auth.currentUser?.email || 'admin',
  };

  try {
    if (_editingServiceId) {
      await db.collection('services').doc(_editingServiceId).update(data);
      showToast('Service updated ✓');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('services').add(data);
      showToast('Service added ✓');
    }
    cancelServiceEdit();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

function editService(id) {
  const s = allServices.find(x => x.id === id);
  if (!s) return;
  _editingServiceId = id;
  document.getElementById('svc-name').value       = s.name        || '';
  document.getElementById('svc-type').value       = s.type        || _activeServiceCategory || 'diagnostics';
  document.getElementById('svc-price').value      = s.price       || '';
  document.getElementById('svc-price-unit').value = s.priceUnit   || 'per_session';
  document.getElementById('svc-duration').value   = s.duration    || '';
  document.getElementById('svc-desc').value       = s.description || '';
  document.getElementById('svc-enabled').checked  = s.isEnabled   !== false;
  document.getElementById('svc-featured').checked = s.isFeatured  || false;
  const depositInput = document.getElementById('svc-deposit');
  if (depositInput) depositInput.value = s.deposit || '';
  const buyPriceInput = document.getElementById('svc-buy-price');
  if (buyPriceInput) buyPriceInput.value = s.purchasePrice || '';
  _syncEquipmentFields();
  const vendorSelect = document.getElementById('svc-vendor');
  if (vendorSelect) vendorSelect.value = s.sourceVendorId || '';
  if (s.imageUrl) {
    const img = document.getElementById('service-preview-img');
    img.src = s.imageUrl; img.style.display = 'block';
    document.getElementById('service-upload-placeholder').style.display = 'none';
  }
  document.getElementById('service-form-title').textContent = 'Edit Service';
  document.getElementById('save-service-btn').innerHTML     = '<i class="ti ti-device-floppy"></i> Save Changes';
  document.getElementById('cancel-service-btn').style.display = 'inline-flex';
  document.getElementById('services-cat-view').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelServiceEdit() {
  _editingServiceId = null;
  ['svc-name','svc-price','svc-duration','svc-desc','svc-deposit','svc-buy-price','svc-vendor'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  const typeEl = document.getElementById('svc-type');
  if (typeEl) typeEl.value = _activeServiceCategory || 'diagnostics';
  const puEl = document.getElementById('svc-price-unit'); if (puEl) puEl.value = 'per_session';
  const enabledEl = document.getElementById('svc-enabled');   if (enabledEl)  enabledEl.checked  = true;
  const featuredEl = document.getElementById('svc-featured'); if (featuredEl) featuredEl.checked = false;
  const fi = document.getElementById('service-file-input'); if (fi) fi.value = '';
  const pi = document.getElementById('service-preview-img'); if (pi) pi.style.display = 'none';
  const ph = document.getElementById('service-upload-placeholder'); if (ph) ph.style.display = 'block';
  const ft = document.getElementById('service-form-title'); if (ft) ft.textContent = 'Add Service';
  const sb = document.getElementById('save-service-btn');
  if (sb) sb.innerHTML = '<i class="ti ti-device-floppy"></i> Save Service';
  const cb = document.getElementById('cancel-service-btn'); if (cb) cb.style.display = 'none';
}

function previewServiceImage(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) { showToast('Image too large — max 5 MB'); event.target.value = ''; return; }
  const reader = new FileReader();
  reader.onload = e => {
    const img = document.getElementById('service-preview-img');
    img.src = e.target.result; img.style.display = 'block';
    document.getElementById('service-upload-placeholder').style.display = 'none';
  };
  reader.readAsDataURL(file);
}

async function toggleService(id, enabled) {
  try {
    await db.collection('services').doc(id).update({ isEnabled: enabled, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
    showToast(enabled ? 'Service enabled ✓' : 'Service disabled');
  } catch (err) { showToast('Update failed: ' + err.message); }
}

async function deleteService(id, storagePath, btn) {
  if (!(await showConfirm('Delete this service? This cannot be undone.', {danger:true}))) return;
  btn.disabled = true;
  try {
    await db.collection('services').doc(id).delete();
    if (storagePath) { try { await storage.ref(storagePath).delete(); } catch(_) {} }
    showToast('Service deleted');
  } catch (err) { btn.disabled = false; showToast('Delete failed: ' + err.message); }
}

// Drag-and-drop for service image
document.addEventListener('DOMContentLoaded', () => {
  const zone = document.getElementById('service-upload-zone');
  if (!zone) return;
  zone.addEventListener('dragover',  e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault(); zone.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith('image/')) {
      const dt = new DataTransfer(); dt.items.add(file);
      document.getElementById('service-file-input').files = dt.files;
      previewServiceImage({ target: { files: dt.files, value: '' } });
    }
  });
});

// ============================================
//   APPOINTMENTS MANAGEMENT — REALTIME
// ============================================

let _allAppointments     = [];
let _apptListener        = null;

function initAppointmentsListener() {
  if (_apptListener) _apptListener();
  // Latest APPT_LIST_LIMIT appointments only (the whole collection would be
  // downloaded into the browser at scale). Status/today totals and the badge
  // come from the server (getAdminAggregates) and cover every appointment.
  _apptListener = db.collection('appointments').orderBy('createdAt', 'desc').limit(APPT_LIST_LIMIT).onSnapshot(snap => {
    _allAppointments = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    updateApptStats();
    applyApptFilters();
    updateApptBadge();
    refreshApptServerCounts();
  }, err => console.error('appointments listener', err));
}

const APPT_LIST_LIMIT = 500;
let _apptServerCounts = null;
let _apptCountsAt = 0;
let _apptCountsTimer = null;
async function refreshApptServerCounts() {
  // Snapshot events can fire in bursts: call the server at most every 20
  // seconds, with one trailing refresh so the last change is never missed.
  const wait = 20000 - (Date.now() - _apptCountsAt);
  if (wait > 0) {
    if (!_apptCountsTimer) _apptCountsTimer = setTimeout(() => { _apptCountsTimer = null; refreshApptServerCounts(); }, wait + 50);
    return;
  }
  _apptCountsAt = Date.now();
  try {
    const today = new Date().toISOString().slice(0, 10);
    const res = await functions.httpsCallable('getAdminAggregates')({ section: 'appointments', today });
    const c = res && res.data && res.data.counts;
    if (c) { _apptServerCounts = c; updateApptStats(); updateApptBadge(); }
  } catch (err) {
    console.warn('appointment counts (using loaded list instead)', err);
  }
}

function updateApptStats() {
  const today = new Date().toISOString().slice(0, 10);
  const counts = { pending: 0, confirmed: 0, completed: 0, cancelled: 0, today: 0 };
  _allAppointments.forEach(a => {
    const s = a.status || 'pending';
    if (s in counts) counts[s]++;
    if (a.date === today) counts.today++;
  });
  ['pending','confirmed','completed','cancelled','today'].forEach(k => {
    const el = document.getElementById(`appt-stat-${k}`);
    // Server totals cover every appointment; fall back to the loaded list.
    const server = _apptServerCounts && typeof _apptServerCounts[k] === 'number' ? _apptServerCounts[k] : null;
    if (el) el.textContent = server !== null ? server : counts[k];
  });
}

function updateApptBadge() {
  const localPending = _allAppointments.filter(a => !a.status || a.status === 'pending').length;
  const pending = _apptServerCounts && typeof _apptServerCounts.pending === 'number' ? _apptServerCounts.pending : localPending;
  const badge   = document.getElementById('nav-appt-count');
  if (!badge) return;
  badge.textContent   = pending;
  badge.style.display = pending > 0 ? 'inline-flex' : 'none';
}

const APPOINTMENTS_SORT_GETTERS = {
  patient: a => (a.patientName || '').toLowerCase(),
  doctor: a => (a.doctorName || '').toLowerCase(),
  datetime: a => (a.date || '') + (a.time || ''),
  status: a => (a.status || 'pending').toLowerCase(),
  booked: a => a.createdAt && a.createdAt.toDate ? a.createdAt.toDate().getTime() : 0,
};
function renderAppointmentsTableHead() {
  const row = document.getElementById('appointments-thead-row');
  if (!row) return;
  row.innerHTML =
    sortHeaderHtml('appointments', 'patient', 'Patient', 'applyApptFilters') +
    sortHeaderHtml('appointments', 'doctor', 'Doctor', 'applyApptFilters') +
    sortHeaderHtml('appointments', 'datetime', 'Date & Time', 'applyApptFilters') +
    '<th>Type</th>' +
    sortHeaderHtml('appointments', 'status', 'Status', 'applyApptFilters') +
    sortHeaderHtml('appointments', 'booked', 'Booked On', 'applyApptFilters') +
    '<th>Actions</th>';
}
function _applyApptFiltersImpl() {
  const q       = (document.getElementById('appt-search')?.value || '').toLowerCase();
  const status  = document.getElementById('appt-status-filter')?.value || 'all';
  const dateF   = document.getElementById('appt-date-filter')?.value  || 'all';
  const today   = new Date().toISOString().slice(0, 10);
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const monAgo  = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);

  let list = _allAppointments;
  if (status !== 'all') list = list.filter(a => (a.status || 'pending') === status);
  if (dateF === 'today') list = list.filter(a => a.date === today);
  else if (dateF === 'week')  list = list.filter(a => a.date >= weekAgo);
  else if (dateF === 'month') list = list.filter(a => a.date >= monAgo);
  if (q) list = list.filter(a =>
    (a.patientName || '').toLowerCase().includes(q) ||
    (a.doctorName  || '').toLowerCase().includes(q) ||
    (a.patientPhone || '').toLowerCase().includes(q)
  );

  const label = document.getElementById('appt-count-label');
  if (label) label.textContent = `${list.length} appointment${list.length !== 1 ? 's' : ''}`;
  list = sortedBy(list, 'appointments', APPOINTMENTS_SORT_GETTERS);
  renderAppointmentsTableHead();
  renderAppointmentsTable(list);
}
const applyApptFilters = debounce(_applyApptFiltersImpl, 180);

function renderAppointmentsTable(list) {
  const tbody = document.getElementById('appointments-tbody');
  if (!tbody) return;
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="loading">No appointments found</td></tr>';
    return;
  }
  tbody.innerHTML = list.slice(0, pageShown('appointments')).map(a => {
    const status = a.status || 'pending';
    const pillCls = { pending:'pending', confirmed:'confirmed', completed:'completed', cancelled:'suspended', no_show:'no_show' }[status] || 'pending';
    const patColor = randomAvatarColor(a.patientName);
    const typeBadge = a.consultationType === 'Video'
      ? '<span class="pill" style="background:#e3f2fd;color:#1565c0;"> Video</span>'
      : '<span class="pill" style="background:#e8f5e9;color:#2e7d32;"> In-Person</span>';
    const slot = [a.date, a.time].filter(Boolean).map(escHtml).join(' &middot; ') || '—';
    return `<tr>
      <td>
        <div class="user-cell">
          <div class="doc-avatar" style="background:${patColor.bg};color:${patColor.fg};">${escHtml(getInitials(a.patientName||'PT'))}</div>
          <div><div class="user-name">${escHtml(a.patientName||'—')}</div><div class="user-sub">${escHtml(a.patientPhone||'')}</div></div>
        </div>
      </td>
      <td>
        <div class="user-name">${escHtml(a.doctorName||'—')}</div>
        <div class="user-sub">${escHtml(a.doctorSpeciality||'')}</div>
      </td>
      <td><span class="appt-time-badge">${slot}</span></td>
      <td>${typeBadge}</td>
      <td><span class="pill pill-${pillCls}">${escHtml(capitalize(status.replace('_',' ')))}</span></td>
      <td style="font-size:12px;color:var(--text-secondary);">${escHtml(formatDate(a.createdAt))}</td>
      <td>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          ${status === 'pending' ? `
            <button class="btn btn-approve" onclick="updateApptStatus('${a.id}','confirmed',this)">Confirm</button>
            <button class="btn btn-reject"  onclick="updateApptStatus('${a.id}','cancelled',this)">Cancel</button>
          ` : ''}
          ${status === 'confirmed' ? `
            <button class="btn btn-approve" onclick="updateApptStatus('${a.id}','completed',this)">Complete</button>
            <button class="btn btn-reject"  onclick="updateApptStatus('${a.id}','cancelled',this)">Cancel</button>
          ` : ''}
          <button class="btn btn-outline" onclick="viewApptDetail('${a.id}')">View</button>
        </div>
      </td>
    </tr>`;
  }).join('') + loadMoreRow('appointments', list.length, 7, 'applyApptFilters();');
}

async function updateApptStatus(id, newStatus, btn) {
  if (btn) { btn.disabled = true; btn.textContent = '…'; }
  try {
    await db.collection('appointments').doc(id).update({
      status: newStatus,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    // Notify patient
    const appt = _allAppointments.find(a => a.id === id);
    if (appt?.patientId) {
      const msg = {
        confirmed: 'Your appointment has been confirmed!',
        cancelled: 'Your appointment has been cancelled.',
        completed: 'Your appointment is marked as completed.',
      }[newStatus];
      if (msg) {
        // Correct path: patient_notifications/{uid}/items
        db.collection('patient_notifications').doc(appt.patientId).collection('items').add({
          title: 'Appointment Update',
          body: msg,
          type: 'appointment',
          isRead: false,
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
          deliverAt: firebase.firestore.FieldValue.serverTimestamp(),
        }).catch(() => {});
      }
    }
    showToast(`Appointment ${newStatus} ✓`);
  } catch (err) {
    showToast('Update failed: ' + err.message);
    if (btn) { btn.disabled = false; btn.textContent = capitalize(newStatus); }
  }
}

function viewApptDetail(id) {
  const a = _allAppointments.find(x => x.id === id);
  if (!a) return;
  document.getElementById('appt-detail-modal')?.remove();
  const status = a.status || 'pending';
  const pillCls = { pending:'pending', confirmed:'confirmed', completed:'completed', cancelled:'suspended', no_show:'no_show' }[status] || 'pending';
  const modal = document.createElement('div');
  modal.id = 'appt-detail-modal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:20px;width:100%;max-width:500px;max-height:90vh;overflow-y:auto;padding:28px;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <h2 style="font-size:18px;font-weight:700;margin:0;">Appointment Detail</h2>
        <button onclick="document.getElementById('appt-detail-modal').remove()" style="border:none;background:none;font-size:22px;cursor:pointer;color:#666;">&times;</button>
      </div>
      <div style="background:#f9f9f9;border-radius:14px;padding:16px;margin-bottom:18px;">
        <div style="font-size:16px;font-weight:700;">${escHtml(a.patientName||'—')}</div>
        <div style="font-size:13px;color:#888;margin-top:2px;">${escHtml(a.patientPhone||'')}</div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:16px;">
        ${(() => {
          const rows = [['Doctor', a.doctorName||'—'], ['Speciality', a.doctorSpeciality||'—'], ['Date', a.date||'—'], ['Time', a.time||'—'], ['Type', a.consultationType || 'In-Person'], ['Status', capitalize(status)]];
          if (a.rxId) rows.push(['Rx / OP No.', a.rxId]);
          return rows.map(([l,v])=>`
          <div style="padding:10px;background:#f9f9f9;border-radius:10px;">
            <div style="font-size:11px;color:#aaa;font-weight:600;">${escHtml(l.toUpperCase())}</div>
            <div style="font-size:14px;font-weight:600;margin-top:2px;">${escHtml(v)}</div>
          </div>`).join('');
        })()}
      </div>
      ${a.notes ? `<div style="padding:12px;background:#fffde7;border-radius:10px;margin-bottom:16px;"><div style="font-size:11px;font-weight:600;color:#f9a825;margin-bottom:4px;">NOTES</div><div style="font-size:13px;">${escHtml(a.notes)}</div></div>` : ''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${status==='pending' ? `
          <button class="btn btn-approve" style="flex:1;" onclick="updateApptStatus('${a.id}','confirmed',this);document.getElementById('appt-detail-modal').remove();">Confirm</button>
          <button class="btn btn-reject" onclick="updateApptStatus('${a.id}','cancelled',this);document.getElementById('appt-detail-modal').remove();">Cancel</button>
        ` : ''}
        ${status==='confirmed' ? `
          <button class="btn btn-approve" style="flex:1;" onclick="updateApptStatus('${a.id}','completed',this);document.getElementById('appt-detail-modal').remove();">Mark Completed</button>
        ` : ''}
        <button class="btn btn-outline" onclick="document.getElementById('appt-detail-modal').remove()">Close</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
}

// ============================================
//   WALLET & TRANSACTIONS MANAGEMENT
// ============================================

let _allWalletTx   = [];
let _walletListener = null;
let _selectedWalletUser = null;

function initWalletListener() {
  if (_walletListener) _walletListener();
  // Listen to top-level wallet_transactions collection
  _walletListener = db.collection('wallet_transactions').orderBy('createdAt', 'desc').limit(200).onSnapshot(snap => {
    _allWalletTx = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    updateWalletStats();
    filterWalletTx();
    // Badge: pending refunds
    const refunds = _allWalletTx.filter(t => t.type === 'refund' && t.status === 'pending').length;
    const badge = document.getElementById('nav-wallet-count');
    if (badge) { badge.textContent = refunds; badge.style.display = refunds > 0 ? 'inline-flex' : 'none'; }
  }, err => console.error('wallet listener', err));
}

function updateWalletStats() {
  let credits = 0, debits = 0, refunds = 0, referrals = 0;
  _allWalletTx.forEach(t => {
    if (t.type === 'credit')   credits   += t.amount || 0;
    if (t.type === 'debit')    debits    += t.amount || 0;
    if (t.type === 'refund')   refunds   += (t.status === 'pending') ? 1 : 0;
    if (t.type === 'referral') referrals += t.amount || 0;
  });
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('wallet-stat-credits',  formatCurrency(credits));
  set('wallet-stat-debits',   formatCurrency(debits));
  set('wallet-stat-refunds',  refunds.toString());
  set('wallet-stat-referral', formatCurrency(referrals));
}

function _filterWalletTxImpl() {
  const q    = (document.getElementById('wallet-search')?.value || '').toLowerCase();
  const type = document.getElementById('wallet-type-filter')?.value || 'all';
  let list   = _allWalletTx;
  if (type !== 'all') list = list.filter(t => t.type === type);
  if (q) list = list.filter(t =>
    (t.userName  || '').toLowerCase().includes(q) ||
    (t.userPhone || '').toLowerCase().includes(q) ||
    (t.reason    || '').toLowerCase().includes(q)
  );
  renderWalletTable(list);
}
const filterWalletTx = debounce(_filterWalletTxImpl, 180);

function renderWalletTable(list) {
  const tbody = document.getElementById('wallet-tbody');
  if (!tbody) return;
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="loading">No transactions found</td></tr>';
    return;
  }
  const typeClass  = { credit:'wallet-credit', debit:'wallet-debit', refund:'wallet-refund', referral:'wallet-referral' };
  const typeLabel  = { credit:'Credit', debit:'Debit', refund:'Refund', referral:'Referral' };
  const typeSign   = { credit:'+', debit:'-', refund:'+', referral:'+' };
  tbody.innerHTML = list.slice(0, 100).map(t => {
    const tc  = typeClass[t.type]  || 'wallet-credit';
    const tl  = typeLabel[t.type]  || capitalize(t.type||'');
    const sign = typeSign[t.type] || '+';
    return `<tr>
      <td>
        <div class="user-name">${escHtml(t.userName || '—')}</div>
        <div class="user-sub">${escHtml(t.userPhone || t.userId?.slice(0,8) || '')}</div>
      </td>
      <td class="tx-amount-${escHtml(t.type || 'credit')}" style="font-size:15px;">${sign}₹${Number(t.amount||0).toLocaleString('en-IN')}</td>
      <td><span class="pill pill-${tc}">${tl}</span></td>
      <td style="font-size:12px;color:var(--text-secondary);">${escHtml(t.reason || '—')}</td>
      <td style="font-weight:600;">₹${Number(t.balanceAfter||0).toLocaleString('en-IN')}</td>
      <td style="font-size:12px;">${escHtml(formatDate(t.createdAt))}</td>
    </tr>`;
  }).join('');
}

// Search users for wallet credit
let _walletSearchTimeout = null;
function searchWalletUser() {
  const q = (document.getElementById('credit-user-search')?.value || '').trim().toLowerCase();
  const sugBox = document.getElementById('wallet-user-suggestions');
  clearTimeout(_walletSearchTimeout);
  if (!sugBox) return;
  if (!q) { sugBox.innerHTML = ''; _selectedWalletUser = null; return; }
  _walletSearchTimeout = setTimeout(async () => {
    try {
      const snap = await db.collection('users').orderBy('name').startAt(q).endAt(q + 'ï£¿').limit(8).get();
      if (snap.empty) { sugBox.innerHTML = '<div class="wallet-suggestion-item" style="color:var(--text-muted);">No users found</div>'; return; }
      sugBox.innerHTML = snap.docs.map(doc => {
        const u = doc.data();
        return `<div class="wallet-suggestion-item" onclick="selectWalletUser('${doc.id}',${escJsAttr(u.name||'')},${escJsAttr(u.phone||'')})">
          <div class="doc-avatar" style="background:#F5E6F0;color:#522546;width:28px;height:28px;font-size:11px;">${escHtml(getInitials(u.name||'U'))}</div>
          <div><div style="font-weight:600;">${escHtml(u.name||'—')}</div><div style="font-size:11px;color:var(--text-muted);">${escHtml(u.phone||u.email||doc.id)}</div></div>
        </div>`;
      }).join('');
    } catch(err) { sugBox.innerHTML = ''; }
  }, 300);
}

function selectWalletUser(uid, name, phone) {
  _selectedWalletUser = { uid, name, phone };
  const selEl = document.getElementById('wallet-selected-user');
  if (selEl) selEl.innerHTML = `<div class="wallet-user-chip"><div><div class="chip-name">${escHtml(name||uid)}</div><div class="chip-sub">${escHtml(phone||uid)}</div></div></div>`;
  const sugBox = document.getElementById('wallet-user-suggestions');
  if (sugBox) sugBox.innerHTML = '';
  const inp = document.getElementById('credit-user-search');
  if (inp) inp.value = name || uid;
}

async function addWalletCredit() {
  if (!_selectedWalletUser) { showToast('Please select a user first'); return; }
  const amount = parseFloat(document.getElementById('credit-amount')?.value || '0');
  const reason = document.getElementById('credit-reason')?.value.trim() || 'Admin credit';
  if (!amount || amount <= 0) { showToast('Enter a valid amount'); return; }

  try {
    // Get current wallet balance
    const userRef  = db.collection('users').doc(_selectedWalletUser.uid);
    const userSnap = await userRef.get();
    const current  = userSnap.data()?.walletBalance || 0;
    const newBal   = current + amount;

    const txData = {
      userId:       _selectedWalletUser.uid,
      userName:     _selectedWalletUser.name,
      userPhone:    _selectedWalletUser.phone,
      amount,
      type:         'credit',
      category:     'admin_credit',
      title:        reason,
      reason,
      balanceAfter: newBal,
      addedBy:      auth.currentUser?.email || 'admin',
      timestamp:    firebase.firestore.FieldValue.serverTimestamp(),
      createdAt:    firebase.firestore.FieldValue.serverTimestamp(),
    };
    const batch = db.batch();
    // Update user wallet balance
    batch.update(userRef, { walletBalance: newBal, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
    // Write to users/{uid}/transactions (Flutter WalletService reads this)
    const txUserRef = userRef.collection('transactions').doc();
    batch.set(txUserRef, txData);
    // Also write to top-level wallet_transactions for admin view
    const txAdminRef = db.collection('wallet_transactions').doc();
    batch.set(txAdminRef, txData);
    // Add notification for user — correct path: patient_notifications/{uid}/items
    const notifRef = db.collection('patient_notifications').doc(_selectedWalletUser.uid).collection('items').doc();
    batch.set(notifRef, {
      title:     '₹' + amount + ' added to your wallet!',
      body:      reason,
      type:      'wallet',
      isRead:    false,
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      deliverAt: firebase.firestore.FieldValue.serverTimestamp(),
    });

    await batch.commit();
    showToast(`₹${amount} credited to ${_selectedWalletUser.name || 'user'} ✓`);
    // Reset form
    document.getElementById('credit-user-search').value = '';
    document.getElementById('credit-amount').value = '';
    document.getElementById('credit-reason').value = '';
    document.getElementById('wallet-selected-user').innerHTML = 'No user selected';
    _selectedWalletUser = null;
  } catch (err) {
    showToast('Failed: ' + err.message);
  }
}

// ============================================
//   ENHANCED NOTIFICATION CENTER
// ============================================

// Stores all system notifications (all types merged)
let _sysNotifs      = [];
let _sysUnreadCount = 0;
const _seenSysIds   = new Set(JSON.parse(localStorage.getItem('seenSysNotifs') || '[]'));

function addSystemNotif(type, data) {
  const id = `${type}_${data.id}_${Date.now()}`;
  if (_seenSysIds.has(data.id)) return; // Already seen
  const notif = { _id: id, _type: type, _read: false, _ts: Date.now(), ...data };
  _sysNotifs.unshift(notif);
  _sysNotifs = _sysNotifs.slice(0, 50);
  _sysUnreadCount = _sysNotifs.filter(n => !n._read).length;
  updateNotifBadge();
  renderNotifList();
}

function initNotificationsListener() {
  if (_notifUnsubscribe) _notifUnsubscribe();

  // Watch service_requests for new ones
  //
  // 'emergency_doctor' requests are skipped here: onEmergencyDoctorRequest
  // (functions/index.js) writes both this service_requests doc AND a
  // dedicated admin_alerts doc for the same event, and initAdminAlertsListener
  // already renders that as a properly-styled "🚨 Emergency Doctor Request"
  // bell entry — including it here too just duplicated every emergency
  // request as a second, generically-labeled notification.
  _notifUnsubscribe = db.collection('service_requests')
    .orderBy('createdAt', 'desc').limit(50)
    .onSnapshot(snap => {
      snap.docChanges().forEach(change => {
        if (change.type === 'added') {
          const d = change.doc.data();
          if (d.type === 'emergency_doctor') return;
          const id = change.doc.id;
          if (!_seenRequestIds.has(id)) {
            addSvcReqNotif(id, d);
          }
        }
      });
      snap.forEach(doc => {
        const d = doc.data();
        if (d.type === 'emergency_doctor') return;
        if (!_notifications.find(n => n.id === doc.id)) {
          _notifications.unshift({ id: doc.id, ...d, _read: _seenRequestIds.has(doc.id) });
        }
      });
      _notifications = _notifications.slice(0, 50);
      _unreadNotifCount = _notifications.filter(n => !n._read).length;
      updateNotifBadge();
      renderNotifList();
    }, err => console.error('Notif listener error:', err));
}

function addSvcReqNotif(id, d) {
  const notif = {
    id, ...d,
    _read: false,
    _notifType: 'service_request',
  };
  if (!_notifications.find(n => n.id === id)) {
    _notifications.unshift(notif);
    _unreadNotifCount++;
    updateNotifBadge();
    renderNotifList();
  }
}

// ── Critical admin alerts ─────────────────────────────────────────────────
//
// `admin_alerts` (functions/index.js: onSeriousComplaint, onEmergencyDoctorRequest,
// _sendAdminAlert — 9 call sites total: failed/large payments, settlement
// failures, serious complaints, emergency-doctor requests) was write-only
// before this — nothing anywhere in this admin panel ever read the
// collection, so none of it was visible to an admin except by querying
// Firestore directly. Routed into the existing notification bell rather than
// a new tab, since that's already a live, cross-cutting "things that just
// happened" surface (see `initNotificationsListener` above for the
// service_requests equivalent).
//
// The 3 call sites don't share one document shape: `_sendAdminAlert` writes
// `title`/`body` directly, while `onSeriousComplaint`/`onEmergencyDoctorRequest`
// only write structured fields (`type`, `patientName`, `reason`, ...) — this
// derives a human title/subtitle for either shape.
function _describeAdminAlert(a) {
  if (a.title || a.body) {
    return { title: a.title || 'Admin Alert', sub: a.body || '' };
  }
  if (a.type === 'emergency_doctor') {
    return {
      title: '🚨 Emergency Doctor Request',
      sub: `${a.patientName || 'A patient'} needs immediate medical assistance.`,
    };
  }
  if (a.type === 'serious_complaint') {
    return {
      title: '⚠️ Serious Complaint',
      sub: `${a.patientName || 'A patient'} vs Dr. ${a.doctorName || 'Unknown'}: ${a.reason || 'No reason given'}`,
    };
  }
  return {
    title: capitalize((a.type || 'alert').replace(/_/g, ' ')),
    sub: a.data ? Object.entries(a.data).map(([k, v]) => `${k}: ${v}`).join(', ') : '',
  };
}

// ── Browser push (FCM) — the other half of real-time ────────────────────────
// The listeners above (and initNotificationsListener/initAdminAlertsListener
// below) already give every role a live in-tab bell. This adds an OS-level
// notification when the dashboard tab is backgrounded or closed, via the same
// admin_alerts pipeline (_sendAdminAlert/_pushToAllAdmins, functions/index.js)
// which already reads admins/{uid}.fcmToken — this just registers that token.
// Called unconditionally for every profile including Director (see the
// auth-guard call site above); admin_alerts pushes are not role-scoped.
//
// Needs a VAPID key from Firebase Console → Project settings → Cloud Messaging
// → Web Push certificates (generate one, then paste it below) — without it
// this quietly no-ops rather than throwing, so the rest of the dashboard is
// unaffected.
const ADMIN_VAPID_KEY = 'BLmu6pUBnb50n2Mv92hv-vXjvTY6jNMAAyMiritoMgf-OJoeah1QzEJr52PlckIgRedC4Q6TiK-lPHzD8np4jmo';

async function initAdminPushNotifications() {
  if (!ADMIN_VAPID_KEY || ADMIN_VAPID_KEY.startsWith('PASTE_')) {
    console.warn('Admin push notifications disabled: set ADMIN_VAPID_KEY in app.js (Firebase Console → Project settings → Cloud Messaging → Web Push certificates).');
    return;
  }
  if (!('serviceWorker' in navigator) || !firebase.messaging || !firebase.messaging.isSupported()) return;
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return;
    const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    const messaging = firebase.messaging();
    const token = await messaging.getToken({ vapidKey: ADMIN_VAPID_KEY, serviceWorkerRegistration: registration });
    if (token && auth.currentUser) {
      await db.collection('admins').doc(auth.currentUser.uid).update({
        fcmToken: token,
        fcmTokenUpdatedAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
    }
    // Foreground (tab open/focused): the in-tab listeners already cover the
    // underlying data live, so this just surfaces an OS toast alongside it
    // rather than re-deriving anything from the payload.
    messaging.onMessage(payload => {
      showToast(payload.notification?.title || 'New alert');
    });
  } catch (err) {
    console.error('initAdminPushNotifications:', err);
  }
}

function initAdminAlertsListener() {
  if (_adminAlertsUnsubscribe) _adminAlertsUnsubscribe();
  _adminAlertsUnsubscribe = db.collection('admin_alerts')
    .orderBy('createdAt', 'desc')
    .limit(50)
    .onSnapshot(snap => {
      snap.docChanges().forEach(change => {
        if (change.type !== 'added') return;
        const d = change.doc.data();
        if (d.isRead) return; // already handled before this session started listening
        const { title, sub } = _describeAdminAlert(d);
        addSystemNotif('admin_alert', { id: change.doc.id, title, sub, severity: d.severity || 'high', requestId: d.requestId || null });
      });
    }, err => console.error('Admin alerts listener error:', err));
}

function renderNotifList() {
  const list = document.getElementById('notif-list');
  if (!list) return;

  // Merge service request notifs + system notifs
  const merged = [
    ..._sysNotifs.map(n => ({ ...n, _merged: true })),
    ..._notifications.slice(0, 20).map(n => ({ ...n, _merged: false })),
  ]
  .sort((a, b) => (b._ts || 0) - (a._ts || 0))
  .slice(0, 20);

  if (!merged.length) { list.innerHTML = '<div class="notif-empty">No notifications yet</div>'; return; }

  list.innerHTML = merged.map(n => {
    if (n._merged) {
      // System notification (doctor/appointment/ticket)
      const configs = {
        doctor_reg:  { icon: '<i class="ti ti-stethoscope"></i>', bg: '#F5E6F0', fg: '#522546', title: 'New Doctor Registration', sub: escHtml(n.name||'') + ' &ndash; ' + escHtml(n.specialty||'') },
        appointment: { icon: '<i class="ti ti-calendar-check"></i>', bg: '#e8f5e9', fg: '#2e7d32', title: 'New Appointment', sub: escHtml(n.patient||'') + ' with Dr. ' + escHtml(n.doctor||'') },
        ticket:      { icon: '<i class="ti ti-ticket"></i>', bg: '#fff3e0', fg: '#e65100', title: 'New ' + capitalize(n.priority||'medium') + ' Ticket', sub: escHtml(n.user||'') + ': ' + escHtml(n.title||'') },
        admin_alert: { icon: '<i class="ti ti-alert-triangle"></i>', bg: n.severity === 'critical' ? '#fdecea' : '#fff3e0', fg: n.severity === 'critical' ? '#c62828' : '#e65100', title: n.title || 'Admin Alert', sub: escHtml(n.sub||'') },
      };
      const cfg = configs[n._type] || { icon: '<i class="ti ti-bell"></i>', bg: '#f3e5f5', fg: '#7b1fa2', title: 'System Notification', sub: '' };
      return `<div class="notif-item ${!n._read ? 'notif-unread' : ''}" onclick="handleSysNotifClick('${n._id}','${n._type}','${n.id||''}')">
        <div class="notif-icon" style="background:${cfg.bg};color:${cfg.fg};">${cfg.icon}</div>
        <div class="notif-content">
          <div class="notif-title">${escHtml(cfg.title)}</div>
          <div class="notif-sub">${cfg.sub}</div>
          <div class="notif-time">${timeAgo({ toDate: () => new Date(n._ts) })}</div>
        </div>
        ${!n._read ? '<div class="notif-dot"></div>' : ''}
      </div>`;
    } else {
      // Service request notification
      const tc    = reqTypeColor(n.type);
      const icon  = reqTypeIcon(n.type);
      const label = reqTypeLabel(n.type);
      const time  = n.createdAt ? timeAgo(n.createdAt) : '';
      const isUnread = !n._read;
      return `<div class="notif-item ${isUnread ? 'notif-unread' : ''}" onclick="openRequestFromNotif('${n.id}')">
        <div class="notif-icon" style="background:${tc.bg};color:${tc.fg};">${icon}</div>
        <div class="notif-content">
          <div class="notif-title">New ${label} Request</div>
          <div class="notif-sub">${escHtml(n.patientName||'Patient')} &middot; ${escHtml(n.serviceName||label)}</div>
          <div class="notif-time">${time}</div>
        </div>
        ${isUnread ? '<div class="notif-dot"></div>' : ''}
      </div>`;
    }
  }).join('');
}

function handleSysNotifClick(nId, type, docId) {
  const n = _sysNotifs.find(x => x._id === nId);
  if (n) { n._read = true; _seenSysIds.add(docId); }
  localStorage.setItem('seenSysNotifs', JSON.stringify([..._seenSysIds]));
  _sysUnreadCount = _sysNotifs.filter(x => !x._read).length;
  _unreadNotifCount = _notifications.filter(n => !n._read).length + _sysUnreadCount;
  updateNotifBadge();
  document.getElementById('notif-panel').style.display = 'none';
  const tabMap = { doctor_reg: 'doctors', appointment: 'appointments', ticket: 'tickets' };
  if (tabMap[type]) switchTab(tabMap[type], { doctors:'Doctors', appointments:'Appointments', tickets:'Support Tickets' }[type]);

  // Emergency-doctor admin_alerts carry the originating service_requests id
  // (see initNotificationsListener's skip of 'emergency_doctor' there, to
  // avoid a duplicate bell entry) — jump straight to that request's detail,
  // same destination the generic service-request click path used to reach.
  if (type === 'admin_alert' && n?.requestId) {
    switchTab('requests', 'Service Requests');
    setTimeout(() => viewRequestDetail(n.requestId), 200);
  }

  // Unlike tickets/service-requests (dismissed only client-side, per-browser),
  // `admin_alerts` docs carry a real `isRead` field the backend already
  // defined — persist it so a critical alert someone already looked at
  // doesn't reappear as unread for every other admin/session.
  if (type === 'admin_alert' && docId) {
    db.collection('admin_alerts').doc(docId).update({ isRead: true })
      .catch(err => console.error('Failed to mark admin_alerts read:', err));
  }
}

function updateNotifBadge() {
  const badge = document.getElementById('notif-badge');
  if (!badge) return;
  const total = _unreadNotifCount + _sysUnreadCount;
  if (total > 0) { badge.textContent = total > 99 ? '99+' : total; badge.style.display = 'flex'; }
  else badge.style.display = 'none';
}

function markAllNotifsRead() {
  // Same reasoning as the single-click path in handleSysNotifClick — these
  // are the real Firestore isRead flags other admins/sessions also read,
  // not just this browser's local "seen" dismissal.
  const batch = db.batch();
  let hasAlertWrites = false;
  _sysNotifs.forEach(n => {
    if (n._type === 'admin_alert' && n.id && !n._read) {
      batch.update(db.collection('admin_alerts').doc(n.id), { isRead: true });
      hasAlertWrites = true;
    }
  });
  if (hasAlertWrites) batch.commit().catch(err => console.error('Failed to mark admin_alerts read:', err));

  _notifications.forEach(n => { n._read = true; _seenRequestIds.add(n.id); });
  _sysNotifs.forEach(n => { n._read = true; if (n.id) _seenSysIds.add(n.id); });
  localStorage.setItem('seenRequests', JSON.stringify([..._seenRequestIds]));
  localStorage.setItem('seenSysNotifs', JSON.stringify([..._seenSysIds]));
  _unreadNotifCount = 0;
  _sysUnreadCount   = 0;
  updateNotifBadge();
  renderNotifList();
}

// ============================================
//   BROADCAST NOTIFICATIONS
// ============================================

function toggleSpecificUser() {
  const target = document.getElementById('notif-target')?.value;
  const row    = document.getElementById('specific-user-row');
  if (row) row.style.display = target === 'specific_user' ? 'block' : 'none';
}

async function sendBroadcast() {
  const target  = document.getElementById('notif-target')?.value;
  const type    = document.getElementById('notif-type')?.value;
  const title   = document.getElementById('notif-title')?.value.trim();
  const body    = document.getElementById('notif-body')?.value.trim();
  const link    = document.getElementById('notif-link')?.value.trim();
  const userId  = document.getElementById('notif-user-id')?.value.trim();

  if (!title) { showToast('Notification title is required'); return; }
  if (!body)  { showToast('Notification message is required'); return; }
  if (target === 'specific_user' && !userId) { showToast('Enter a user ID or phone'); return; }

  const iconMap = { general:'', offer:'', alert:'âš ï¸', update:'', emergency:'' };

  const broadcastDoc = {
    target, type, title, body,
    link:        link || null,
    icon:        iconMap[type] || '',
    sentBy:      auth.currentUser?.email || 'admin',
    sentAt:      firebase.firestore.FieldValue.serverTimestamp(),
    targetUserId: target === 'specific_user' ? userId : null,
    status:       'sent',
  };

  try {
    // Save to broadcasts collection (Cloud Functions / FCM handler can pick this up)
    await db.collection('broadcasts').add(broadcastDoc);

    const now = firebase.firestore.FieldValue.serverTimestamp();
    const notifData = { title, body, type, link: link||null, isRead: false, createdAt: now, deliverAt: now };

    // Write to patient_notifications/{uid}/items  (correct path Flutter reads from)
    if (target === 'all_patients' || target === 'all_users') {
      const usersSnap = await db.collection('users').limit(500).get();
      const batch = db.batch();
      usersSnap.docs.forEach(doc => {
        const notifRef = db.collection('patient_notifications').doc(doc.id).collection('items').doc();
        batch.set(notifRef, notifData);
      });
      await batch.commit();
    }

    // Write to doctor_notifications/{uid}/items  (correct path Doctor app reads from)
    if (target === 'all_doctors' || target === 'all_users') {
      const docsSnap = await db.collection('doctors').where('status', '==', 'active').limit(200).get();
      const batch = db.batch();
      docsSnap.docs.forEach(doc => {
        const notifRef = db.collection('doctor_notifications').doc(doc.id).collection('items').doc();
        batch.set(notifRef, { title, body, type, link: link||null, isRead: false, createdAt: now });
      });
      await batch.commit();
    }

    // Specific user — write to correct path
    if (target === 'specific_user' && userId) {
      await db.collection('patient_notifications').doc(userId).collection('items').add({
        ...notifData,
      });
    }

    showToast(`Notification sent to ${target.replace('_',' ')} ✓`);
    // Reset form
    ['notif-title','notif-body','notif-link','notif-user-id'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    loadBroadcasts();
  } catch (err) {
    showToast('Send failed: ' + err.message);
  }
}

let _broadcastsListener = null;

function loadBroadcasts() {
  const el = document.getElementById('broadcasts-list');
  if (!el || _broadcastsListener) return; // already live
  _broadcastsListener = db.collection('broadcasts').orderBy('sentAt', 'desc').limit(20).onSnapshot(snap => {
    if (snap.empty) { el.innerHTML = '<div class="empty-state"><div class="empty-icon"><i class="ti ti-speakerphone"></i></div><p>No broadcasts sent yet</p></div>'; return; }
    const iconMap = { general:'', offer:'', alert:'âš ï¸', update:'', emergency:'' };
    const tgLabel = { all_patients:'All Patients', all_doctors:'All Doctors', all_users:'Everyone', specific_user:'Specific User' };
    el.innerHTML = snap.docs.map(doc => {
      const b = doc.data();
      return `<div class="broadcast-item">
        <div class="broadcast-icon" style="background:${b.type==='emergency'?'#FFEBEE':'#F5E6F0'};color:${b.type==='emergency'?'#C62828':'#522546'};">${iconMap[b.type]||''}</div>
        <div class="broadcast-content">
          <div class="broadcast-title">${escHtml(b.title||'—')}</div>
          <div class="broadcast-sub">${escHtml(b.body||'')}</div>
          <div class="broadcast-meta">â†’ ${tgLabel[b.target]||b.target} · ${escHtml(formatDate(b.sentAt))} · by ${escHtml(b.sentBy||'admin')}</div>
        </div>
      </div>`;
    }).join('');
  }, err => { console.error('broadcasts listener error:', err); el.innerHTML = '<div class="empty-state"><p>Could not load broadcasts</p></div>'; });
}

// ============================================
//   MATERNITY CARE MANAGEMENT
// ============================================

let _matProfiles = [];
let _currentAssignProfileId = '';

function initMaternityListeners() {
  // Real-time listener for unresolved alerts — drives the nav badge, the
  // "mat-alerts" count, and the alerts table on the Maternity tab.
  db.collection('pregnancy_alerts')
    .where('isResolved', '==', false)
    .orderBy('reportedAt', 'desc')
    .limit(20)
    .onSnapshot(snap => {
      const count = snap.size;
      const badge = document.getElementById('nav-maternity-alerts');
      if (badge) {
        if (count > 0) { badge.textContent = count; badge.style.display = ''; }
        else badge.style.display = 'none';
      }
      const alertCount = document.getElementById('mat-alerts');
      if (alertCount) alertCount.textContent = count;
      renderMaternityAlerts(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, err => console.error('pregnancy_alerts listener error:', err));

  // Real-time listener for active pregnancy profiles — drives the Maternity
  // tab's total/high-risk counts + list.
  // (Collection is 'pregnancy_profiles' per firestore.rules — not 'maternity_profiles'.)
  db.collection('pregnancy_profiles')
    .where('isActive', '==', true)
    .onSnapshot(snap => {
      setText('mat-total', snap.size);
      setText('mat-highrisk', snap.docs.filter(d => d.data().isHighRisk).length);
      _matProfiles = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      renderMaternityPatients(_matProfiles);
    }, err => console.error('pregnancy_profiles listener error:', err));

  // Real-time listener for upcoming checkups
  db.collection('pregnancy_checkups')
    .where('status', '==', 'upcoming')
    .where('scheduledDate', '>=', new Date())
    .onSnapshot(snap => {
      setText('mat-checkups', snap.size);
    }, err => console.error('pregnancy_checkups listener error:', err));
}

// Alerts are realtime (initMaternityListeners); the Refresh button has nothing to
// re-fetch, but the handler must exist so the click does not throw.
function loadMaternityAlerts() {}

function renderMaternityAlerts(alerts) {
  const tbody = document.getElementById('mat-alerts-body');
  if (!tbody) return;
  if (!alerts.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-row">No active alerts </td></tr>';
    return;
  }
  tbody.innerHTML = alerts.map(a => {
    const sevClass = a.severity === 'critical' ? 'color:#b71c1c;font-weight:700;'
      : a.severity === 'high' ? 'color:#e65100;font-weight:700;' : 'color:#f57f17;';
    return `<tr>
      <td><strong>${escHtml(a.patientName||'—')}</strong></td>
      <td>${escHtml((a.type||'').replace(/_/g,' ').toUpperCase())}</td>
      <td style="${sevClass}">${(a.severity||'').toUpperCase()}</td>
      <td style="max-width:220px;white-space:normal;">${escHtml(a.message||'')}</td>
      <td>${escHtml(formatDate(a.reportedAt))}</td>
      <td>
        <button class="btn-outline" style="padding:4px 10px;font-size:11px;color:#2e7d32;border-color:#2e7d32;"
          onclick="resolveAlert('${a.id}')">Resolve</button>
      </td>
    </tr>`;
  }).join('');
}

// Profiles, alerts and checkups are all kept live by initMaternityListeners()
// (called once from initDashboard) — no manual refetch is needed after a
// write below, the onSnapshot listeners pick it up automatically.
async function resolveAlert(alertId) {
  if (!(await showConfirm('Mark this alert as resolved?'))) return;
  try {
    await db.collection('pregnancy_alerts').doc(alertId).update({
      isResolved: true,
      resolvedBy: 'admin',
      resolvedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    showToast('Alert resolved');
  } catch(e) { showToast('Error: ' + e.message); }
}

function renderMaternityPatients(profiles) {
  const tbody = document.getElementById('mat-patients-body');
  if (!tbody) return;
  if (!profiles.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-row">No active pregnancy profiles</td></tr>';
    return;
  }
  tbody.innerHTML = profiles.map(p => {
    const lmp = p.lmpDate?.toDate ? p.lmpDate.toDate() : new Date();
    const days = Math.floor((Date.now() - lmp.getTime()) / 86400000);
    const week = Math.min(42, Math.max(1, Math.floor(days / 7)));
    const trimester = week <= 13 ? '1st' : week <= 26 ? '2nd' : '3rd';
    const due = p.dueDate?.toDate ? p.dueDate.toDate() : new Date();
    const riskBadge = p.isHighRisk
      ? '<span style="background:#ffebee;color:#b71c1c;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:700;">HIGH RISK</span>'
      : '<span style="background:#e8f5e9;color:#2e7d32;padding:2px 8px;border-radius:10px;font-size:10px;">NORMAL</span>';
    return `<tr>
      <td><strong>${escHtml(p.patientName||p.patientId||'Patient')}</strong></td>
      <td>Week ${week}</td>
      <td>${trimester}</td>
      <td>${due.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'})}</td>
      <td>${escHtml(p.assignedDoctorName||'—')}</td>
      <td>${riskBadge}</td>
      <td>
        <button class="btn-outline" style="padding:4px 10px;font-size:11px;"
          onclick="openAssignDoctorModal('${p.id}',${escJsAttr(p.patientName||p.patientId||'Patient')})">
          Assign Doctor
        </button>
        ${p.isHighRisk ? '' : `<button class="btn-outline" style="padding:4px 10px;font-size:11px;color:#e65100;border-color:#e65100;margin-left:4px;"
          onclick="flagHighRisk('${p.id}')">Flag Risk</button>`}
      </td>
    </tr>`;
  }).join('');
}

function _filterMaternityPatientsImpl() {
  const search = (document.getElementById('mat-search')?.value || '').toLowerCase();
  const risk = document.getElementById('mat-filter-risk')?.value || 'all';
  const filtered = _matProfiles.filter(p => {
    const name = ((p.patientName || '') + ' ' + (p.patientId || '')).toLowerCase();
    const matchSearch = !search || name.includes(search);
    const matchRisk = risk === 'all' || (risk === 'high' && p.isHighRisk) || (risk === 'normal' && !p.isHighRisk);
    return matchSearch && matchRisk;
  });
  renderMaternityPatients(filtered);
}
const filterMaternityPatients = debounce(_filterMaternityPatientsImpl, 180);

async function openAssignDoctorModal(profileId, patientName) {
  _currentAssignProfileId = profileId;
  document.getElementById('assign-patient-name').textContent = 'Patient: ' + patientName;
  const modal = document.getElementById('assign-doctor-modal');
  if (modal) modal.style.display = 'flex';

  const select = document.getElementById('assign-doctor-select');
  select.innerHTML = '<option value="">Loading doctors...</option>';
  try {
    const snap = await db.collection('doctors').where('status', '==', 'active').get();
    select.innerHTML = '<option value="">Select a doctor</option>' +
      snap.docs.map(d => {
        const doc = d.data();
        return `<option value="${d.id}" data-name="${escHtml(doc.name||'Dr.')}">${escHtml(doc.name||'Doctor')} — ${escHtml(doc.specialty||'')}</option>`;
      }).join('');
  } catch(e) {
    select.innerHTML = '<option value="">Error loading doctors</option>';
  }
}

async function confirmAssignDoctor() {
  const select = document.getElementById('assign-doctor-select');
  const doctorId = select.value;
  if (!doctorId) { showToast('Please select a doctor'); return; }
  const doctorName = select.options[select.selectedIndex]?.getAttribute('data-name') || 'Doctor';
  try {
    await db.collection('pregnancy_profiles').doc(_currentAssignProfileId).update({
      assignedDoctorId: doctorId,
      assignedDoctorName: doctorName,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    document.getElementById('assign-doctor-modal').style.display = 'none';
    showToast('Doctor assigned successfully');
  } catch(e) { showToast('Error: ' + e.message); }
}

async function flagHighRisk(profileId) {
  if (!(await showConfirm('Flag this patient as High Risk? This will enable priority monitoring.'))) return;
  try {
    await db.collection('pregnancy_profiles').doc(profileId).update({
      isHighRisk: true,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    showToast('Patient flagged as high risk');
  } catch(e) { showToast('Error: ' + e.message); }
}

// ============================================
//   DOCTOR REVIEWS
// ============================================

let _allReviews = [];

let _reviewsListener = null;

function loadReviews() {
  if (_reviewsListener) { applyReviewsFilter(); return; } // already live
  _reviewsListener = db.collection('doctor_reviews')
    .orderBy('createdAt', 'desc')
    .limit(200)
    .onSnapshot(snap => {

    _allReviews = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));

    // Compute stats
    const total = _allReviews.length;
    const flagged = _allReviews.filter(r => r.isFlagged).length;
    const verified = _allReviews.filter(r => r.isVerified !== false).length;
    const avgRating = total > 0
      ? (_allReviews.reduce((s, r) => s + (r.rating || 0), 0) / total).toFixed(1)
      : '—';

    document.getElementById('stat-total-reviews').textContent   = total.toLocaleString();
    document.getElementById('stat-avg-rating').textContent      = total > 0 ? `${avgRating} â­` : '—';
    document.getElementById('stat-flagged-reviews').textContent = flagged;
    document.getElementById('stat-verified-reviews').textContent = verified.toLocaleString();

    // Update nav badge if flagged reviews exist
    const badge = document.getElementById('nav-reviews-flagged');
    if (flagged > 0) {
      badge.textContent = flagged;
      badge.style.display = 'inline-flex';
    } else {
      badge.style.display = 'none';
    }

    applyReviewsFilter();
  }, err => console.error('Reviews listener error:', err));
}

function _applyReviewsFilterImpl() {
  const statusFilter = document.getElementById('reviews-filter-status')?.value || 'all';
  const ratingFilter = document.getElementById('reviews-filter-rating')?.value || 'all';
  const searchVal    = (document.getElementById('reviews-search')?.value || '').toLowerCase();

  let filtered = [..._allReviews];

  if (statusFilter === 'flagged') filtered = filtered.filter(r => r.isFlagged);
  if (statusFilter === 'clean')   filtered = filtered.filter(r => !r.isFlagged);
  if (ratingFilter !== 'all')     filtered = filtered.filter(r => Math.round(r.rating || 0) === parseInt(ratingFilter));
  if (searchVal) {
    filtered = filtered.filter(r =>
      (r.patientName  || '').toLowerCase().includes(searchVal) ||
      (r.doctorId     || '').toLowerCase().includes(searchVal) ||
      (r.reviewText   || '').toLowerCase().includes(searchVal)
    );
  }

  renderReviewsTable(filtered);
}
const applyReviewsFilter = debounce(_applyReviewsFilterImpl, 180);

function renderReviewsTable(reviews) {
  const tbody = document.getElementById('reviews-tbody');
  if (!reviews.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="loading">No reviews found</td></tr>';
    return;
  }

  tbody.innerHTML = reviews.map(r => {
    const stars = 'â­'.repeat(Math.round(r.rating || 0));
    const ratingNum = (r.rating || 0).toFixed(1);
    const date = r.createdAt?.toDate ? r.createdAt.toDate().toLocaleDateString('en-IN') : '—';
    const text = escHtml((r.reviewText || '').slice(0, 80) + ((r.reviewText || '').length > 80 ? '...' : ''));
    const flagPill = r.isFlagged
      ? '<span class="pill" style="background:#FFEBEE;color:#C62828;">Flagged</span>'
      : '<span class="pill" style="background:#E8F5E9;color:#2E7D32;">Clean</span>';

    return `<tr>
      <td><div class="user-name">${escHtml(r.patientName || '—')}</div></td>
      <td><div class="user-sub" style="font-size:12px;">${escHtml(r.doctorId || '—')}</div></td>
      <td><span title="${ratingNum}">${stars} ${ratingNum}</span></td>
      <td><span title="${escHtml(r.reviewText || '')}">${text || '<em style="color:#9E9E9E;">No text</em>'}</span></td>
      <td>${escHtml(r.consultationType || '—')}</td>
      <td>${date}</td>
      <td>${flagPill}</td>
      <td>
        ${!r.isFlagged
          ? `<button class="btn btn-outline" style="color:#E65100;border-color:#E65100;" onclick="flagReview('${r.id}', this)">
               <i class="ti ti-flag"></i> Flag
             </button>`
          : `<button class="btn btn-approve" onclick="unflagReview('${r.id}', this)">
               <i class="ti ti-flag-off"></i> Unflag
             </button>`
        }
        <button class="btn btn-reject" style="margin-left:4px;" onclick="deleteReview('${r.id}', this)">
          <i class="ti ti-trash"></i> Remove
        </button>
      </td>
    </tr>`;
  }).join('');
}

async function flagReview(reviewId, btn) {
  if (!(await showConfirm('Flag this review as policy violation? It will be hidden from patients.'))) return;
  btn.disabled = true;
  try {
    await db.collection('doctor_reviews').doc(reviewId).update({ isFlagged: true });
    showToast('Review flagged and hidden from patients.');
    loadReviews();
  } catch (e) {
    showToast('Error: ' + e.message);
    btn.disabled = false;
  }
}

async function unflagReview(reviewId, btn) {
  btn.disabled = true;
  try {
    await db.collection('doctor_reviews').doc(reviewId).update({ isFlagged: false });
    showToast('Review unflagged and restored.');
    loadReviews();
  } catch (e) {
    showToast('Error: ' + e.message);
    btn.disabled = false;
  }
}

async function deleteReview(reviewId, btn) {
  if (!(await showConfirm('Permanently delete this review? This cannot be undone.', {danger:true}))) return;
  btn.disabled = true;
  try {
    // Get review data first to update the rating summary
    const reviewDoc = await db.collection('doctor_reviews').doc(reviewId).get();
    if (!reviewDoc.exists) {
      showToast('Review not found.');
      return;
    }
    const review = reviewDoc.data();

    // Delete the review document
    await db.collection('doctor_reviews').doc(reviewId).delete();

    // Remove the appointment_reviews lock so patient can re-review if needed
    if (review.appointmentId) {
      await db.collection('appointment_reviews').doc(review.appointmentId).delete();
    }

    // Recalculate doctor rating summary from remaining reviews
    if (review.doctorId) {
      const remainingSnap = await db.collection('doctor_reviews')
        .where('doctorId', '==', review.doctorId)
        .where('isFlagged', '==', false)
        .get();

      const remaining = remainingSnap.docs.map(d => d.data());
      const newTotal = remaining.length;
      const newAvg = newTotal > 0
        ? remaining.reduce((s, r) => s + (r.rating || 0), 0) / newTotal
        : 0;

      const dist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      remaining.forEach(r => {
        const bucket = Math.round(r.rating || 0);
        if (bucket >= 1 && bucket <= 5) dist[bucket]++;
      });

      await db.collection('doctor_rating_summary').doc(review.doctorId).set({
        averageRating: parseFloat(newAvg.toFixed(2)),
        totalReviews: newTotal,
        ratingDistribution: dist,
        lastUpdated: firebase.firestore.FieldValue.serverTimestamp(),
      });

      // Mirror to doctors document
      await db.collection('doctors').doc(review.doctorId).update({
        rating: parseFloat(newAvg.toFixed(2)),
        totalReviews: newTotal,
      });
    }

    showToast('Review permanently deleted and ratings recalculated.');
    loadReviews();
  } catch (e) {
    showToast('Error: ' + e.message);
    btn.disabled = false;
  }
}

// ============================================
//   WEEKLY QUALITY ANALYTICS
// ============================================

let _qualityReports = [];
let _activeQualityReport = null;
let _qaRatingChart = null;
let _qaTrendChart = null;
let _qaAllDoctors = [];

let _qualityReportsListener = null;

function loadQualityAnalytics() {
  if (_qualityReportsListener) return; // already live
  _qualityReportsListener = db.collection('weekly_quality_reports')
    .orderBy('generatedAt', 'desc')
    .limit(12)
    .onSnapshot(snap => {
      const picker = document.getElementById('quality-week-picker');
      // Keep whatever week the admin currently has open instead of jumping to
      // the newest one whenever a new report streams in.
      const prevSelectedId = picker && picker.value !== '' && _qualityReports[parseInt(picker.value, 10)]
        ? _qualityReports[parseInt(picker.value, 10)].id
        : null;

      _qualityReports = snap.docs.map(d => ({ id: d.id, ...d.data() }));

      if (!picker) return;

      if (_qualityReports.length === 0) {
        picker.innerHTML = '<option value="">No reports yet — click Generate Now</option>';
        renderEmptyQualityState();
        return;
      }

      const reselectIdx = prevSelectedId ? _qualityReports.findIndex(r => r.id === prevSelectedId) : -1;
      const selectedIdx = reselectIdx >= 0 ? reselectIdx : 0;

      picker.innerHTML = _qualityReports.map((r, i) => {
        const label = formatQualityReportLabel(r);
        return '<option value="' + i + '"' + (i === selectedIdx ? ' selected' : '') + '>' + label + '</option>';
      }).join('');

      renderQualityReport(_qualityReports[selectedIdx]);
      buildQualityTrendChart(_qualityReports);
    }, err => console.error('quality analytics listener error:', err));
}

function formatQualityReportLabel(report) {
  const by = report.generatedBy === 'manual' ? ' (manual)' : '';
  if (report.weekStart && report.weekStart.toDate) {
    const ws = report.weekStart.toDate();
    const we = report.weekEnd ? report.weekEnd.toDate() : new Date(ws.getTime() + 6 * 86400000);
    const fmt = d => d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
    return (report.reportId || '') + ' · ' + fmt(ws) + ' — ' + fmt(we) + by;
  }
  return report.reportId || report.id;
}

function onQualityWeekChange() {
  const picker = document.getElementById('quality-week-picker');
  if (!picker) return;
  const idx = parseInt(picker.value, 10);
  if (!isNaN(idx) && _qualityReports[idx]) {
    renderQualityReport(_qualityReports[idx]);
  }
}

function renderQualityReport(report) {
  _activeQualityReport = report;
  const ps = report.platformStats || {};

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setText('qa-avg-rating',     ps.avgRating != null ? ps.avgRating.toFixed(2) : '—');
  setText('qa-satisfaction',   ps.satisfactionPercent != null ? ps.satisfactionPercent + '%' : '—');
  setText('qa-poor-pct',       ps.poorConsultationPercent != null ? ps.poorConsultationPercent + '%' : '—');
  setText('qa-flagged',        ps.flaggedDoctorsCount != null ? ps.flaggedDoctorsCount : '—');
  setText('qa-total-feedback', ps.totalFeedback != null ? ps.totalFeedback.toLocaleString() : '—');
  setText('qa-total-appts',    ps.totalAppointments != null ? ps.totalAppointments.toLocaleString() : '—');
  setText('qa-cancelled',      ps.totalCancelled != null ? ps.totalCancelled.toLocaleString() : '—');
  setText('qa-missed',         ps.totalMissed != null ? ps.totalMissed.toLocaleString() : '—');

  const badge = document.getElementById('nav-quality-flagged');
  if (badge) {
    const flagged = ps.flaggedDoctorsCount || 0;
    badge.textContent = flagged;
    badge.style.display = flagged > 0 ? 'flex' : 'none';
  }

  buildQualityRatingDistChart(report.ratingDistribution || {});
  renderQualityTopPerformers(report.topPerformers || []);
  renderQualityLowPerformers(report.lowPerformers || []);

  _qaAllDoctors = Object.values(report.doctorStats || {});
  filterQualityDoctors();
}

function buildQualityRatingDistChart(dist) {
  const ctx = document.getElementById('qa-rating-dist-chart');
  if (!ctx) return;

  const labels = ['1 Star', '2 Stars', '3 Stars', '4 Stars', '5 Stars'];
  const values = [dist['1'] || 0, dist['2'] || 0, dist['3'] || 0, dist['4'] || 0, dist['5'] || 0];
  const colors = ['#ef5350', '#ff7043', '#ffca28', '#66bb6a', '#42a5f5'];

  if (_qaRatingChart) { _qaRatingChart.destroy(); _qaRatingChart = null; }

  _qaRatingChart = new Chart(ctx, {
    type: 'doughnut',
    data: { labels, datasets: [{ data: values, backgroundColor: colors, borderWidth: 2, borderColor: '#fff' }] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '62%',
      plugins: {
        legend: { position: 'right', labels: { font: { size: 12 }, padding: 10, boxWidth: 14 } },
        tooltip: { callbacks: { label: ctx => ' ' + ctx.label + ': ' + ctx.parsed + ' reviews' } },
      },
    },
  });
}

function buildQualityTrendChart(reports) {
  const ctx = document.getElementById('qa-trend-chart');
  if (!ctx) return;

  const sorted = [...reports].reverse();
  const labels = sorted.map(r => {
    if (r.weekStart && r.weekStart.toDate) {
      return r.weekStart.toDate().toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
    }
    return r.reportId || '';
  });

  const avgRatings    = sorted.map(r => (r.platformStats && r.platformStats.avgRating != null) ? r.platformStats.avgRating : null);
  const satisfactions = sorted.map(r => (r.platformStats && r.platformStats.satisfactionPercent != null) ? r.platformStats.satisfactionPercent : null);

  if (_qaTrendChart) { _qaTrendChart.destroy(); _qaTrendChart = null; }

  _qaTrendChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'Avg Rating', data: avgRatings, borderColor: '#1a73e8', backgroundColor: 'rgba(26,115,232,0.08)', tension: 0.35, fill: true, pointRadius: 4, yAxisID: 'y' },
        { label: 'Satisfaction %', data: satisfactions, borderColor: '#2e7d32', backgroundColor: 'rgba(46,125,50,0.06)', tension: 0.35, fill: false, borderDash: [5, 3], pointRadius: 3, yAxisID: 'y1' },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { position: 'top', labels: { font: { size: 12 } } } },
      scales: {
        y:  { position: 'left',  min: 0, max: 5,   title: { display: true, text: 'Avg Rating' } },
        y1: { position: 'right', min: 0, max: 100, grid: { drawOnChartArea: false }, title: { display: true, text: 'Satisfaction %' } },
      },
    },
  });
}

function renderQualityTopPerformers(doctors) {
  const tbody = document.getElementById('qa-top-performers-tbody');
  if (!tbody) return;

  if (!doctors.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:20px;">No top performers this week — data populates once ratings are submitted</td></tr>';
    return;
  }

  tbody.innerHTML = doctors.map((d, i) => {
    const stars  = renderQualityStarBadge(d.avgRating);
    const sat    = d.satisfactionPercent != null ? d.satisfactionPercent + '%' : '—';
    const feed   = d.feedbackCount || 0;
    const cancel = d.cancellationPercent != null ? d.cancellationPercent + '%' : '—';
    const medal  = i === 0 ? '' : i === 1 ? '' : i === 2 ? '' : '#' + (i + 1);
    return '<tr>'
      + '<td style="font-weight:700;">' + medal + '</td>'
      + '<td>' + escHtml(d.doctorName || '—') + '</td>'
      + '<td style="color:var(--text-secondary);font-size:12px;">' + escHtml(d.specialty || '—') + '</td>'
      + '<td>' + stars + '</td>'
      + '<td><span style="background:#e8f5e9;color:#2e7d32;padding:2px 8px;border-radius:20px;font-size:12px;font-weight:600;">' + sat + '</span></td>'
      + '<td style="text-align:center;">' + feed + '</td>'
      + '<td>' + cancel + '</td>'
      + '</tr>';
  }).join('');
}

function renderQualityLowPerformers(doctors) {
  const tbody = document.getElementById('qa-low-performers-tbody');
  if (!tbody) return;

  if (!doctors.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:20px;">No flagged doctors this week</td></tr>';
    return;
  }

  tbody.innerHTML = doctors.map(d => {
    const stars  = d.avgRating != null ? renderQualityStarBadge(d.avgRating) : '—';
    const sat    = d.satisfactionPercent != null ? d.satisfactionPercent + '%' : '—';
    const poor   = d.poorPercent != null ? d.poorPercent + '%' : '—';
    const cancel = d.cancellationPercent != null ? d.cancellationPercent + '%' : '—';
    const reasons = (d.flagReasons || []).map(r =>
      '<span style="background:#fce8e6;color:#c62828;padding:2px 7px;border-radius:20px;font-size:11px;margin:2px;display:inline-block;">' + escHtml(r) + '</span>'
    ).join('');
    return '<tr>'
      + '<td>' + escHtml(d.doctorName || '—') + '</td>'
      + '<td style="color:var(--text-secondary);font-size:12px;">' + escHtml(d.specialty || '—') + '</td>'
      + '<td>' + stars + '</td>'
      + '<td><span style="background:#fce8e6;color:#c62828;padding:2px 8px;border-radius:20px;font-size:12px;font-weight:600;">' + sat + '</span></td>'
      + '<td>' + poor + '</td>'
      + '<td>' + cancel + '</td>'
      + '<td>' + (reasons || '—') + '</td>'
      + '</tr>';
  }).join('');
}

function _filterQualityDoctorsImpl() {
  const searchEl = document.getElementById('qa-doctor-search');
  const sortEl   = document.getElementById('qa-sort');
  const tbody    = document.getElementById('qa-all-doctors-tbody');
  if (!tbody) return;

  const search  = searchEl ? searchEl.value.toLowerCase() : '';
  const sortVal = sortEl ? sortEl.value : 'rating-desc';

  let list = _qaAllDoctors.filter(d => {
    if (!search) return true;
    return (d.doctorName || '').toLowerCase().includes(search) ||
           (d.specialty || '').toLowerCase().includes(search);
  });

  list.sort((a, b) => {
    if (sortVal === 'rating-desc')       return (b.avgRating || 0) - (a.avgRating || 0);
    if (sortVal === 'rating-asc')        return (a.avgRating || 99) - (b.avgRating || 99);
    if (sortVal === 'satisfaction-desc') return (b.satisfactionPercent || 0) - (a.satisfactionPercent || 0);
    if (sortVal === 'feedback-desc')     return (b.feedbackCount || 0) - (a.feedbackCount || 0);
    return 0;
  });

  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:var(--text-muted);padding:20px;">No doctor data for this period</td></tr>';
    return;
  }

  tbody.innerHTML = list.map(d => {
    const stars  = d.avgRating != null ? renderQualityStarBadge(d.avgRating) : '<span style="color:var(--text-muted);">No ratings</span>';
    const sat    = d.satisfactionPercent != null ? d.satisfactionPercent + '%' : '—';
    const poor   = d.poorPercent != null ? d.poorPercent + '%' : '—';
    const cancel = d.cancellationPercent != null ? d.cancellationPercent + '%' : '—';
    const missed = d.missedAppointments != null ? d.missedAppointments : '—';
    const statusBadge = d.isFlagged
      ? '<span style="background:#fce8e6;color:#c62828;padding:2px 8px;border-radius:20px;font-size:11px;font-weight:600;">Flagged</span>'
      : '<span style="background:#e8f5e9;color:#2e7d32;padding:2px 8px;border-radius:20px;font-size:11px;font-weight:600;">Good</span>';
    return '<tr>'
      + '<td>' + escHtml(d.doctorName || '—') + '</td>'
      + '<td style="color:var(--text-secondary);font-size:12px;">' + escHtml(d.specialty || '—') + '</td>'
      + '<td style="text-align:center;">' + (d.feedbackCount || 0) + '</td>'
      + '<td>' + stars + '</td>'
      + '<td>' + sat + '</td>'
      + '<td style="color:' + (d.poorPercent > 30 ? '#c62828' : 'inherit') + '">' + poor + '</td>'
      + '<td style="text-align:center;">' + (d.totalAppointments || 0) + '</td>'
      + '<td style="color:' + (d.cancellationPercent > 40 ? '#c62828' : 'inherit') + '">' + cancel + '</td>'
      + '<td style="color:' + (d.missedAppointments > 3 ? '#c62828' : 'inherit') + ';text-align:center;">' + missed + '</td>'
      + '<td>' + statusBadge + '</td>'
      + '</tr>';
  }).join('');
}
const filterQualityDoctors = debounce(_filterQualityDoctorsImpl, 180);

function renderQualityStarBadge(rating) {
  if (rating == null) return '—';
  const rounded = Math.round(rating * 2) / 2;
  let stars = '';
  for (let i = 1; i <= 5; i++) {
    if (i <= Math.floor(rounded)) {
      stars += '<i class="ti ti-star-filled" style="color:#f9a825;font-size:13px;"></i>';
    } else if (i - 0.5 === rounded) {
      stars += '<i class="ti ti-star-half-filled" style="color:#f9a825;font-size:13px;"></i>';
    } else {
      stars += '<i class="ti ti-star" style="color:#e0e0e0;font-size:13px;"></i>';
    }
  }
  return '<span style="display:inline-flex;align-items:center;gap:1px;">' + stars
    + ' <span style="font-size:12px;font-weight:700;margin-left:4px;color:var(--text-primary);">'
    + rating.toFixed(1) + '</span></span>';
}

function renderEmptyQualityState() {
  const msg = '<tr><td colspan="10" style="text-align:center;color:var(--text-muted);padding:24px;">No reports yet. Click <strong>Generate Now</strong> to create the first report.</td></tr>';
  ['qa-top-performers-tbody', 'qa-low-performers-tbody', 'qa-all-doctors-tbody'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = msg;
  });
}

async function generateQualityReportNow() {
  const btn = document.getElementById('gen-report-btn');
  if (!btn) return;
  const orig = btn.innerHTML;
  btn.innerHTML = '<i class="ti ti-loader"></i> Generating…';
  btn.disabled = true;

  try {
    await db.collection('report_triggers').add({
      type: 'weekly_quality',
      requestedAt: firebase.firestore.FieldValue.serverTimestamp(),
      requestedBy: (auth.currentUser && auth.currentUser.uid) || 'admin',
      status: 'pending',
    });
    showToast('Report generation triggered — it will appear in the list within a minute.');
    setTimeout(() => loadQualityAnalytics(), 10000);
  } catch (e) {
    showToast('Error triggering report: ' + e.message);
  } finally {
    btn.innerHTML = orig;
    btn.disabled = false;
  }
}

// ============================================
//   NUTRITION MANAGEMENT
// ============================================

let _nutrNutritionists = [];   // cache for client-side search/filter
let _nutrApptUnsub = null;     // realtime listener for appointments

// Called when admin switches to the Nutrition tab
function initNutritionTab() {
  loadNutritionStats();
  loadNutritionistsList();
  loadNutritionAppointments();
  loadMealLogs();
  loadNutritionGoals();
  loadDietPlans();

  // Default the date picker to today
  const dp = document.getElementById('nutr-meal-date');
  if (dp && !dp.value) {
    const today = new Date();
    dp.value = today.toISOString().slice(0, 10);
  }
}

// ── Analytics counters ──────────────────────────────────────────────────────

let _nutrStatsListeners = [];
function loadNutritionStats() {
  if (_nutrStatsListeners.length) return; // already live
  _nutrStatsListeners.push(() => {}); // placeholder: marks the stats as started while the server totals load
  adminAggCached('nutrition', 'nutrition', null, 20000).then(r => {
    const t = r && r.totals;
    if (allNumbers(t, ['nutritionists', 'appointments', 'pending', 'goals'])) {
      const apply = (x) => {
        const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
        set('nutr-stat-nutritionists', x.nutritionists);
        set('nutr-stat-appts', x.appointments);
        set('nutr-stat-pending', x.pending);
        set('nutr-stat-goals', x.goals);
        const badge = document.getElementById('nav-nutrition-count');
        if (badge) {
          if (x.pending > 0) { badge.textContent = x.pending; badge.style.display = 'inline-block'; }
          else { badge.style.display = 'none'; }
        }
      };
      apply(t);
      const timer = setInterval(async () => {
        if (document.visibilityState !== 'visible') return;
        try {
          const rr = await adminAgg('nutrition');
          if (allNumbers(rr.totals, ['nutritionists', 'appointments', 'pending', 'goals'])) apply(rr.totals);
        } catch (e) { console.warn('nutrition totals', e); }
      }, 60000);
      _nutrStatsListeners.push(() => clearInterval(timer));
      return;
    }
    _nutrStatsListeners.push(...startNutritionStatsLegacy());
  });
}

function startNutritionStatsLegacy() {
  return [
    db.collection('nutritionists').onSnapshot(snap => {
      const el = document.getElementById('nutr-stat-nutritionists');
      if (el) el.textContent = snap.size;
    }, err => console.error('[Nutrition] stats nutritionists listener:', err)),
    db.collection('nutrition_appointments').onSnapshot(snap => {
      const el = document.getElementById('nutr-stat-appts');
      if (el) el.textContent = snap.size;
    }, err => console.error('[Nutrition] stats appointments listener:', err)),
    db.collection('nutrition_appointments').where('status', '==', 'pending').onSnapshot(snap => {
      const el = document.getElementById('nutr-stat-pending');
      if (el) el.textContent = snap.size;
      const badge = document.getElementById('nav-nutrition-count');
      if (badge) {
        if (snap.size > 0) { badge.textContent = snap.size; badge.style.display = 'inline-block'; }
        else { badge.style.display = 'none'; }
      }
    }, err => console.error('[Nutrition] stats pending listener:', err)),
    db.collection('nutrition_goals').where('isActive', '==', true).onSnapshot(snap => {
      const el = document.getElementById('nutr-stat-goals');
      if (el) el.textContent = snap.size;
    }, err => console.error('[Nutrition] stats goals listener:', err)),
  ];
}

// ── Sub-tab switcher ────────────────────────────────────────────────────────

function switchNutrTab(tab, btn) {
  document.querySelectorAll('.nutr-subtab').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.nutr-subtab-content').forEach(c => c.style.display = 'none');
  btn.classList.add('active');
  const el = document.getElementById('nutr-tab-' + tab);
  if (el) el.style.display = 'block';
}

// ── Nutritionists ────────────────────────────────────────────────────────────

let _nutritionistsListener = null;
function loadNutritionistsList() {
  const container = document.getElementById('nutr-nutritionists-list');
  if (_nutritionistsListener) return; // already live
  if (container) container.innerHTML = '<div class="loading">Loading nutritionists…</div>';
  _nutritionistsListener = db.collection('nutritionists').orderBy('createdAt', 'desc').onSnapshot(snap => {
    _nutrNutritionists = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderNutritionistsList();
  }, err => {
    // Fallback: listen without ordering if the index isn't ready
    console.warn('[Nutrition] ordered nutritionists listener failed, retrying without ordering:', err.message);
    if (_nutritionistsListener) _nutritionistsListener();
    _nutritionistsListener = db.collection('nutritionists').onSnapshot(snap => {
      _nutrNutritionists = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      renderNutritionistsList();
    }, err2 => {
      if (container) container.innerHTML = '<div class="empty-state">Error loading nutritionists: ' + escHtml(err2.message) + '</div>';
    });
  });
}

function _renderNutritionistsListImpl() {
  const container = document.getElementById('nutr-nutritionists-list');
  if (!container) return;
  const query    = (document.getElementById('nutr-search')?.value || '').toLowerCase();
  const avFilter = document.getElementById('nutr-filter-available')?.value;

  let list = _nutrNutritionists.filter(n => {
    const matchSearch = !query ||
      (n.name || '').toLowerCase().includes(query) ||
      (n.specialization || '').toLowerCase().includes(query) ||
      (n.city || '').toLowerCase().includes(query) ||
      (n.qualification || '').toLowerCase().includes(query);
    const matchAvail = avFilter === '' || String(n.isAvailable) === avFilter;
    return matchSearch && matchAvail;
  });

  if (list.length === 0) {
    container.innerHTML = '<div class="empty-state" style="padding:40px;text-align:center;color:var(--text-muted);">No dieticians found. <a href="#" onclick="openAddNutritionistModal();return false;" style="color:#2e7d32;">Add the first one</a></div>';
    return;
  }

  let html = '';
  list.forEach(n => {
    const initials = (n.name || 'N').charAt(0).toUpperCase();
    const avatarHtml = n.photoUrl
      ? `<img src="${escHtml(n.photoUrl)}" alt="${escHtml(n.name)}" onerror="this.style.display='none'" />`
      : initials;
    const modeIcons = [
      n.isOnlineAvailable   ? '<span title="Online" style="font-size:11px;background:#e8f5e9;color:#2e7d32;padding:2px 7px;border-radius:4px;">Online</span>' : '',
      n.isInPersonAvailable ? '<span title="In-Person" style="font-size:11px;background:#e3f2fd;color:#1565c0;padding:2px 7px;border-radius:4px;">In-Person</span>' : '',
    ].filter(Boolean).join(' ');

    html += `
      <div class="nutr-table-row">
        <div class="nutr-avatar">${avatarHtml}</div>
        <div class="nutr-info">
          <div class="name">${escHtml(n.name || '—')}</div>
          <div class="spec">${escHtml(n.specialization || '—')}</div>
          <div class="meta">${escHtml(n.qualification || '')}${n.city ? ' · ' + escHtml(n.city) : ''}${n.experienceYears ? ' · ' + escHtml(String(n.experienceYears)) + ' yrs exp' : ''}</div>
        </div>
        <div style="flex-shrink:0;">${modeIcons}</div>
        <div class="nutr-rating"><i class="ti ti-star-filled" style="font-size:12px;"></i> ${escHtml(String(n.rating || 0))} <span style="color:var(--text-muted);">(${escHtml(String(n.reviewCount || 0))})</span></div>
        <div class="nutr-fee">₹${escHtml(String(n.consultationFee || 0))}</div>
        <div style="flex-shrink:0;">
          <span class="${n.isAvailable ? 'nutr-badge-available' : 'nutr-badge-unavailable'}">${n.isAvailable ? 'Available' : 'Unavailable'}</span>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0;">
          <button class="btn-icon" title="Edit" aria-label="Edit" onclick="openEditNutritionistModal('${escHtml(n.id)}')"><i class="ti ti-pencil"></i></button>
          <button class="btn-icon btn-icon-danger" title="Delete" aria-label="Delete" onclick="deleteNutritionist(${escJsAttr(n.id)},${escJsAttr(n.name || '')})"><i class="ti ti-trash"></i></button>
        </div>
      </div>`;
  });
  container.innerHTML = html;
}
const renderNutritionistsList = debounce(_renderNutritionistsListImpl, 180);

// ── Add / Edit Nutritionist Modal ─────────────────────────────────────────────

function openAddNutritionistModal() {
  document.getElementById('nutr-modal-title').textContent = 'Add Dietician';
  document.getElementById('nutr-edit-id').value = '';
  ['nutr-f-name','nutr-f-qual','nutr-f-city','nutr-f-clinic','nutr-f-photo','nutr-f-bio','nutr-f-langs','nutr-f-expertise'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  document.getElementById('nutr-f-spec').value = '';
  document.getElementById('nutr-f-exp').value = '';
  document.getElementById('nutr-f-fee').value = '';
  document.getElementById('nutr-f-rating').value = '';
  document.getElementById('nutr-f-reviews').value = '0';
  document.getElementById('nutr-f-available').checked = true;
  document.getElementById('nutr-f-online').checked = true;
  document.getElementById('nutr-f-inperson').checked = false;
  document.querySelectorAll('.nutr-day-check').forEach(cb => cb.checked = false);
  document.getElementById('nutr-modal-overlay').style.display = 'block';
  document.getElementById('nutr-modal').style.display = 'block';
}

function openEditNutritionistModal(id) {
  const n = _nutrNutritionists.find(x => x.id === id);
  if (!n) return;
  document.getElementById('nutr-modal-title').textContent = 'Edit Dietician';
  document.getElementById('nutr-edit-id').value = id;
  document.getElementById('nutr-f-name').value = n.name || '';
  document.getElementById('nutr-f-qual').value = n.qualification || '';
  document.getElementById('nutr-f-spec').value = n.specialization || '';
  document.getElementById('nutr-f-exp').value = n.experienceYears || '';
  document.getElementById('nutr-f-fee').value = n.consultationFee || '';
  document.getElementById('nutr-f-city').value = n.city || '';
  document.getElementById('nutr-f-clinic').value = n.clinicName || '';
  document.getElementById('nutr-f-photo').value = n.photoUrl || '';
  document.getElementById('nutr-f-bio').value = n.bio || '';
  document.getElementById('nutr-f-langs').value = (n.languages || []).join(', ');
  document.getElementById('nutr-f-expertise').value = (n.expertiseAreas || []).join(', ');
  document.getElementById('nutr-f-rating').value = n.rating || 0;
  document.getElementById('nutr-f-reviews').value = n.reviewCount || 0;
  document.getElementById('nutr-f-available').checked = n.isAvailable !== false;
  document.getElementById('nutr-f-online').checked = n.isOnlineAvailable !== false;
  document.getElementById('nutr-f-inperson').checked = !!n.isInPersonAvailable;
  const nDays = n.availableDays || [];
  document.querySelectorAll('.nutr-day-check').forEach(cb => cb.checked = nDays.includes(cb.value));
  document.getElementById('nutr-modal-overlay').style.display = 'block';
  document.getElementById('nutr-modal').style.display = 'block';
}

function closeNutritionistModal() {
  document.getElementById('nutr-modal-overlay').style.display = 'none';
  document.getElementById('nutr-modal').style.display = 'none';
}

async function saveNutritionist() {
  const btn = document.getElementById('nutr-modal-save-btn');
  const name   = document.getElementById('nutr-f-name').value.trim();
  const qual   = document.getElementById('nutr-f-qual').value.trim();
  const spec   = document.getElementById('nutr-f-spec').value;
  const fee    = parseFloat(document.getElementById('nutr-f-fee').value) || 0;

  if (!name || !qual || !spec || fee <= 0) {
    showToast('Please fill in Name, Qualification, Specialization and Consultation Fee.');
    return;
  }

  const toSplit = str => str.split(',').map(s => s.trim()).filter(Boolean);
  const data = {
    name,
    qualification: qual,
    specialization: spec,
    experienceYears: parseInt(document.getElementById('nutr-f-exp').value) || 0,
    consultationFee: fee,
    city: document.getElementById('nutr-f-city').value.trim(),
    clinicName: document.getElementById('nutr-f-clinic').value.trim(),
    photoUrl: document.getElementById('nutr-f-photo').value.trim(),
    bio: document.getElementById('nutr-f-bio').value.trim(),
    languages: toSplit(document.getElementById('nutr-f-langs').value),
    expertiseAreas: toSplit(document.getElementById('nutr-f-expertise').value),
    rating: parseFloat(document.getElementById('nutr-f-rating').value) || 0,
    reviewCount: parseInt(document.getElementById('nutr-f-reviews').value) || 0,
    isAvailable: document.getElementById('nutr-f-available').checked,
    isOnlineAvailable: document.getElementById('nutr-f-online').checked,
    isInPersonAvailable: document.getElementById('nutr-f-inperson').checked,
    availableDays: Array.from(document.querySelectorAll('.nutr-day-check:checked')).map(cb => cb.value),
    slots: {},
  };

  const editId = document.getElementById('nutr-edit-id').value;
  const orig = btn.innerHTML;
  btn.innerHTML = '<i class="ti ti-loader-2"></i> Saving…'; btn.disabled = true;

  try {
    if (editId) {
      await db.collection('nutritionists').doc(editId).update({ ...data, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
      showToast('Dietician updated successfully.');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('nutritionists').add(data);
      showToast('Dietician added successfully.');
    }
    closeNutritionistModal();
  } catch (e) {
    showToast('Error saving dietician: ' + e.message);
  } finally {
    btn.innerHTML = orig; btn.disabled = false;
  }
}

async function deleteNutritionist(id, name) {
  if (!(await showConfirm('Delete dietician “' + name + '”? This cannot be undone.', {danger:true}))) return;
  try {
    await db.collection('nutritionists').doc(id).delete();
    showToast('Dietician deleted.');
  } catch (e) {
    showToast('Error deleting: ' + e.message);
  }
}

// ── Appointments ─────────────────────────────────────────────────────────────

let _nutritionAppointmentsListener = null;
function loadNutritionAppointments() {
  const container = document.getElementById('nutr-appointments-list');
  if (!container) return;
  container.innerHTML = '<div class="loading">Loading appointments…</div>';

  const statusFilter = (document.getElementById('nutr-appt-filter')?.value || '').trim();
  if (_nutritionAppointmentsListener) _nutritionAppointmentsListener();
  let ref = db.collection('nutrition_appointments').limit(200);
  if (statusFilter) ref = db.collection('nutrition_appointments').where('status', '==', statusFilter).limit(200);

  _nutritionAppointmentsListener = ref.onSnapshot(snap => {
    if (snap.empty) {
      container.innerHTML = '<div class="empty-state" style="padding:40px;text-align:center;color:var(--text-muted);">No appointments found.</div>';
      return;
    }

    // Sort newest-first client-side
    const docs = snap.docs.slice().sort((a, b) => {
      const ta = a.data().createdAt?.seconds || 0;
      const tb = b.data().createdAt?.seconds || 0;
      return tb - ta;
    });

    let html = `
      <div class="appt-row-header">
        <span>Patient</span><span>Dietician</span><span>Date</span><span>Time</span><span>Type</span><span>Status</span><span>Actions</span>
      </div>`;
    docs.forEach(doc => {
      const a = doc.data();
      const id = doc.id;
      const statusClass = {pending:'pill-pending',confirmed:'pill-confirmed',completed:'pill-completed',cancelled:'pill-cancelled'}[a.status] || 'pill-pending';

      let actionBtns = '';
      if (a.status === 'pending') {
        actionBtns = `
          <button class="btn-icon" title="Confirm" aria-label="Confirm" style="background:#e8f5e9;color:#2e7d32;border:none;" onclick="updateNutrApptStatus('${escHtml(id)}','confirmed')"><i class="ti ti-check"></i></button>
          <button class="btn-icon btn-icon-danger" title="Cancel" aria-label="Cancel" onclick="updateNutrApptStatus('${escHtml(id)}','cancelled')"><i class="ti ti-x"></i></button>`;
      } else if (a.status === 'confirmed') {
        actionBtns = `
          <button class="btn-icon" title="Mark Completed" aria-label="Mark Completed" style="background:#e3f2fd;color:#1565c0;border:none;" onclick="updateNutrApptStatus('${escHtml(id)}','completed')"><i class="ti ti-circle-check"></i></button>
          <button class="btn-icon btn-icon-danger" title="Cancel" aria-label="Cancel" onclick="updateNutrApptStatus('${escHtml(id)}','cancelled')"><i class="ti ti-x"></i></button>`;
      } else {
        actionBtns = `
          <button class="btn-icon btn-icon-danger" title="Delete" aria-label="Delete" onclick="deleteNutrAppt('${escHtml(id)}')"><i class="ti ti-trash"></i></button>`;
      }

      html += `
        <div class="appt-row">
          <span style="font-weight:600;">${escHtml(a.userName || 'Patient')}</span>
          <span>${escHtml(a.nutritionistName || '—')}</span>
          <span>${escHtml(a.date || '—')}</span>
          <span>${escHtml(a.timeSlot || '—')}</span>
          <span style="font-size:11px;">${escHtml(a.consultationType || '—')}</span>
          <span><span class="pill ${statusClass}">${escHtml(a.status || '—')}</span></span>
          <span style="display:flex;gap:5px;">${actionBtns}</span>
        </div>`;
    });
    container.innerHTML = html;
  }, err => {
    console.error('[Nutrition] loadNutritionAppointments error:', err);
    container.innerHTML = `<div class="empty-state" style="padding:24px;text-align:center;">
      <p style="color:var(--danger);font-weight:600;">Failed to load appointments</p>
      <p style="color:var(--text-muted);font-size:12px;">${escHtml(err.message)}</p>
      <p style="color:var(--text-muted);font-size:11px;">Make sure Firestore rules are deployed: <code>firebase deploy --only firestore:rules</code></p>
    </div>`;
  });
}

async function updateNutrApptStatus(id, status) {
  const labels = { confirmed: 'Confirm', completed: 'Complete', cancelled: 'Cancel' };
  if (!(await showConfirm(`${labels[status] || 'Update'} this appointment?`))) return;
  try {
    await db.collection('nutrition_appointments').doc(id).update({
      status,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast('Appointment ' + status + '.');
  } catch (e) {
    showToast('Error: ' + e.message);
  }
}

async function deleteNutrAppt(id) {
  if (!(await showConfirm('Permanently delete this appointment record?', {danger:true}))) return;
  try {
    await db.collection('nutrition_appointments').doc(id).delete();
    showToast('Appointment deleted.');
  } catch (e) {
    showToast('Error: ' + e.message);
  }
}

// ── Meal Logs ────────────────────────────────────────────────────────────────

let _mealLogsListener = null;
function loadMealLogs() {
  const container = document.getElementById('nutr-meal-logs-list');
  if (!container) return;
  container.innerHTML = '<div class="loading">Loading meal logs…</div>';

  const dp = document.getElementById('nutr-meal-date');
  const dateKey = dp?.value || new Date().toISOString().slice(0, 10);

  if (_mealLogsListener) _mealLogsListener();
  _mealLogsListener = db.collection('meal_tracking')
    .where('dateKey', '==', dateKey)
    .limit(300)
    .onSnapshot(snap => {
    if (snap.empty) {
      container.innerHTML = '<div class="empty-state" style="padding:40px;text-align:center;color:var(--text-muted);">No meal logs for ' + escHtml(dateKey) + '.</div>';
      return;
    }

    // Sort by loggedAt ascending client-side
    const docs = snap.docs.slice().sort((a, b) => {
      const ta = a.data().loggedAt?.seconds || 0;
      const tb = b.data().loggedAt?.seconds || 0;
      return tb - ta;
    });

    let html = `
      <div class="meal-row-header">
        <span>Food Item</span><span>Meal Type</span><span>Calories</span><span>Protein</span><span>Carbs</span><span>Fat</span><span></span>
      </div>`;
    docs.forEach(doc => {
      const m = doc.data();
      const id = doc.id;
      const typeClass = {breakfast:'meal-type-breakfast',lunch:'meal-type-lunch',dinner:'meal-type-dinner',snack:'meal-type-snack'}[m.mealType] || 'meal-type-snack';
      const userLabel = m.userName
        ? escHtml(m.userName)
        : (m.userId ? '<span style="font-family:monospace;font-size:10px;color:var(--text-muted);">' + escHtml(m.userId.slice(0, 8)) + '…</span>' : '');
      html += `
        <div class="meal-row">
          <span>
            <div style="font-weight:600;">${escHtml(m.foodName || '—')}</div>
            <div style="font-size:11px;color:var(--text-muted);margin-top:1px;">${userLabel}</div>
          </span>
          <span><span class="pill ${typeClass}" style="font-size:10px;">${escHtml(m.mealType || '—')}</span></span>
          <span style="font-weight:700;color:#e65100;">${escHtml(String(Math.round(m.calories || 0)))} kcal</span>
          <span style="color:#1565c0;">${escHtml(String(Math.round(m.protein || 0)))}g</span>
          <span style="color:#2e7d32;">${escHtml(String(Math.round(m.carbs || 0)))}g</span>
          <span style="color:#7b1fa2;">${escHtml(String(Math.round(m.fat || 0)))}g</span>
          <span>
            <button class="btn-icon btn-icon-danger" title="Delete" aria-label="Delete" onclick="deleteAdminMealLog('${escHtml(id)}')"><i class="ti ti-trash"></i></button>
          </span>
        </div>`;
    });
    container.innerHTML = html;
  }, err => {
    console.error('[Nutrition] loadMealLogs error:', err);
    container.innerHTML = `<div class="empty-state" style="padding:24px;text-align:center;">
      <p style="color:var(--danger);font-weight:600;">Failed to load meal logs</p>
      <p style="color:var(--text-muted);font-size:12px;">${escHtml(err.message)}</p>
      <p style="color:var(--text-muted);font-size:11px;">Deploy updated rules: <code>firebase deploy --only firestore:rules</code></p>
    </div>`;
  });
}

async function deleteAdminMealLog(id) {
  if (!(await showConfirm('Delete this meal log entry?', {danger:true}))) return;
  try {
    await db.collection('meal_tracking').doc(id).delete();
    showToast('Meal log deleted.');
  } catch (e) {
    showToast('Error: ' + e.message);
  }
}

// ── Goals ────────────────────────────────────────────────────────────────────

const _goalLabels = {
  weight_loss:'Weight Loss', weight_gain:'Weight Gain', diabetes:'Diabetes Diet',
  pregnancy:'Pregnancy Nutrition', fitness:'Fitness', pcos:'PCOS', heart_health:'Heart Healthy',
};

let _nutrGoalsShowAll = false;

function toggleNutrGoalsFilter() {
  _nutrGoalsShowAll = !_nutrGoalsShowAll;
  loadNutritionGoals();
}

let _nutritionGoalsListener = null;
function loadNutritionGoals() {
  const container = document.getElementById('nutr-goals-list');
  if (!container) return;
  container.innerHTML = '<div class="loading">Loading goals…</div>';

  if (_nutritionGoalsListener) _nutritionGoalsListener();
  let ref = db.collection('nutrition_goals').limit(150);
  if (!_nutrGoalsShowAll) ref = db.collection('nutrition_goals').where('isActive', '==', true).limit(150);

  _nutritionGoalsListener = ref.onSnapshot(snap => {
    const toggleLabel = _nutrGoalsShowAll ? 'Show Active Only' : 'Show All Goals';
    const headerExtra = `<div style="padding:10px 16px;border-bottom:1px solid var(--border);display:flex;justify-content:flex-end;">
      <button class="btn-secondary" style="font-size:12px;padding:5px 12px;" onclick="toggleNutrGoalsFilter()">${escHtml(toggleLabel)}</button>
    </div>`;

    if (snap.empty) {
      container.innerHTML = headerExtra + '<div class="empty-state" style="padding:40px;text-align:center;color:var(--text-muted);">No nutrition goals found.</div>';
      return;
    }

    let html = headerExtra + `
      <div class="goal-row-header">
        <span>Patient</span><span>Goal Type</span><span>Target Cal</span><span>Target Wt</span><span>Current Wt</span><span>Status</span><span>Actions</span>
      </div>`;
    snap.forEach(doc => {
      const g = doc.data();
      const id = doc.id;
      const isActive = g.isActive !== false;
      const statusBadge = isActive
        ? '<span class="pill pill-active">Active</span>'
        : '<span class="pill pill-cancelled" style="background:#f5f5f5;color:#9e9e9e;">Inactive</span>';
      const userLabel = g.userName
        ? escHtml(g.userName)
        : '<span style="font-family:monospace;font-size:10px;">' + escHtml((g.userId || '').slice(0, 10)) + '…</span>';

      html += `
        <div class="goal-row">
          <span>${userLabel}</span>
          <span style="font-weight:600;color:#2e7d32;">${escHtml(_goalLabels[g.goalType] || g.goalType || '—')}</span>
          <span style="font-weight:700;color:#e65100;">${escHtml(String(Math.round(g.targetCalories || 0)))} kcal</span>
          <span>${g.targetWeight ? escHtml(String(g.targetWeight)) + ' kg' : '—'}</span>
          <span>${g.currentWeight ? escHtml(String(g.currentWeight)) + ' kg' : '—'}</span>
          <span>${statusBadge}</span>
          <span style="display:flex;gap:5px;">
            ${isActive ? `<button class="btn-icon" title="Deactivate" aria-label="Deactivate" style="background:#fff8e1;color:#f57f17;border:none;" onclick="deactivateNutrGoal('${escHtml(id)}')"><i class="ti ti-player-pause"></i></button>` : ''}
            <button class="btn-icon btn-icon-danger" title="Delete" aria-label="Delete" onclick="deleteNutrGoal('${escHtml(id)}')"><i class="ti ti-trash"></i></button>
          </span>
        </div>`;
    });
    container.innerHTML = html;
  }, err => {
    container.innerHTML = '<div class="empty-state" style="padding:24px;color:var(--text-muted);">Error: ' + escHtml(err.message) + '</div>';
    console.error('[Nutrition] loadNutritionGoals error:', err);
  });
}

async function deactivateNutrGoal(id) {
  if (!(await showConfirm('Deactivate this nutrition goal?'))) return;
  try {
    await db.collection('nutrition_goals').doc(id).update({
      isActive: false,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    showToast('Goal deactivated.');
  } catch (e) {
    showToast('Error: ' + e.message);
  }
}

async function deleteNutrGoal(id) {
  if (!(await showConfirm('Permanently delete this nutrition goal?', {danger:true}))) return;
  try {
    await db.collection('nutrition_goals').doc(id).delete();
    showToast('Goal deleted.');
  } catch (e) {
    showToast('Error: ' + e.message);
  }
}

// ============================================
//   DIET PLANS (admin-managed, shown in Flutter app)
// ============================================

let _nutrDietPlans = [];   // client-side cache

const _dpIconEmoji = {
  monitor_weight: '⚖️', bloodtype: '', favorite: '❤️',
  pregnant_woman: '', fitness_center: '️', spa: '',
  restaurant: '️', eco: '', local_hospital: '',
};
const _dpColorHex = {
  green: '#2E7D32', red: '#B71C1C', pink: '#C2185B',
  purple: '#7B1FA2', blue: '#1565C0', teal: '#00897B',
  orange: '#E65100', brown: '#4E342E',
};

let _dietPlansListener = null;
function loadDietPlans() {
  const container = document.getElementById('nutr-diet-plans-list');
  if (_dietPlansListener) return; // already live
  if (container) container.innerHTML = '<div class="loading">Loading diet plans…</div>';
  _dietPlansListener = db.collection('diet_plans').orderBy('order').onSnapshot(snap => {
    _nutrDietPlans = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderDietPlans();
  }, err => {
    // Fallback: listen without ordering if the index isn't ready
    console.warn('[Nutrition] ordered diet_plans listener failed, retrying without ordering:', err.message);
    if (_dietPlansListener) _dietPlansListener();
    _dietPlansListener = db.collection('diet_plans').onSnapshot(snap => {
      _nutrDietPlans = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order || 99) - (b.order || 99));
      renderDietPlans();
    }, err2 => {
      if (container) container.innerHTML = '<div class="empty-state" style="padding:40px;text-align:center;color:var(--text-muted);">Error: ' + escHtml(err2.message) + '</div>';
    });
  });
}

function renderDietPlans() {
  const container = document.getElementById('nutr-diet-plans-list');
  if (!container) return;

  if (_nutrDietPlans.length === 0) {
    container.innerHTML = '<div class="empty-state" style="padding:40px;text-align:center;color:var(--text-muted);">No diet plans yet. <a href="#" onclick="openAddDietPlanModal();return false;" style="color:#2e7d32;">Add the first one</a></div>';
    return;
  }

  let html = '';
  _nutrDietPlans.forEach(p => {
    const emoji  = _dpIconEmoji[p.iconKey] || '️';
    const color  = _dpColorHex[p.colorKey] || '#2E7D32';
    const active = p.isActive !== false;
    html += `
      <div class="dp-row">
        <div class="dp-icon" style="background:${escHtml(color)}1a;">${emoji}</div>
        <div class="dp-info">
          <div class="dp-title">${escHtml(p.title || '—')}</div>
          <div class="dp-desc">${escHtml(p.description || '')}</div>
        </div>
        <div class="dp-price">${escHtml(p.price || '')}</div>
        <div style="flex-shrink:0;margin-right:8px;">
          <span class="${active ? 'nutr-badge-available' : 'nutr-badge-unavailable'}">${active ? 'Active' : 'Hidden'}</span>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0;">
          <button class="btn-icon" title="Edit" aria-label="Edit" onclick="openEditDietPlanModal('${escHtml(p.id)}')"><i class="ti ti-pencil"></i></button>
          <button class="btn-icon btn-icon-danger" title="Delete" aria-label="Delete" onclick="deleteDietPlan(${escJsAttr(p.id)},${escJsAttr(p.title || '')})"><i class="ti ti-trash"></i></button>
        </div>
      </div>`;
  });
  container.innerHTML = html;
}

function openAddDietPlanModal() {
  document.getElementById('nutr-dp-modal-title').textContent = 'Add Diet Plan';
  document.getElementById('nutr-dp-edit-id').value = '';
  document.getElementById('nutr-dp-title').value = '';
  document.getElementById('nutr-dp-desc').value = '';
  document.getElementById('nutr-dp-price').value = '';
  document.getElementById('nutr-dp-order').value = (_nutrDietPlans.length + 1);
  document.getElementById('nutr-dp-icon').value = 'restaurant';
  document.getElementById('nutr-dp-color').value = 'green';
  document.getElementById('nutr-dp-active').checked = true;
  document.getElementById('nutr-dp-modal-overlay').style.display = 'block';
  document.getElementById('nutr-dp-modal').style.display = 'block';
}

function openEditDietPlanModal(id) {
  const p = _nutrDietPlans.find(x => x.id === id);
  if (!p) return;
  document.getElementById('nutr-dp-modal-title').textContent = 'Edit Diet Plan';
  document.getElementById('nutr-dp-edit-id').value = id;
  document.getElementById('nutr-dp-title').value = p.title || '';
  document.getElementById('nutr-dp-desc').value = p.description || '';
  document.getElementById('nutr-dp-price').value = p.price || '';
  document.getElementById('nutr-dp-order').value = p.order || '';
  document.getElementById('nutr-dp-icon').value = p.iconKey || 'restaurant';
  document.getElementById('nutr-dp-color').value = p.colorKey || 'green';
  document.getElementById('nutr-dp-active').checked = p.isActive !== false;
  document.getElementById('nutr-dp-modal-overlay').style.display = 'block';
  document.getElementById('nutr-dp-modal').style.display = 'block';
}

function closeDietPlanModal() {
  document.getElementById('nutr-dp-modal-overlay').style.display = 'none';
  document.getElementById('nutr-dp-modal').style.display = 'none';
}

async function saveDietPlan() {
  const btn   = document.getElementById('nutr-dp-save-btn');
  const title = document.getElementById('nutr-dp-title').value.trim();
  const desc  = document.getElementById('nutr-dp-desc').value.trim();
  if (!title || !desc) {
    showToast('Title and Description are required.');
    return;
  }
  const data = {
    title,
    description: desc,
    price: document.getElementById('nutr-dp-price').value.trim(),
    order: parseInt(document.getElementById('nutr-dp-order').value) || 99,
    iconKey: document.getElementById('nutr-dp-icon').value,
    colorKey: document.getElementById('nutr-dp-color').value,
    isActive: document.getElementById('nutr-dp-active').checked,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
  };

  const editId = document.getElementById('nutr-dp-edit-id').value;
  const orig = btn.innerHTML;
  btn.innerHTML = '<i class="ti ti-loader-2"></i> Saving…'; btn.disabled = true;

  try {
    if (editId) {
      await db.collection('diet_plans').doc(editId).update(data);
      showToast('Diet plan updated.');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('diet_plans').add(data);
      showToast('Diet plan added. It will appear in the MedNU app.');
    }
    closeDietPlanModal();
  } catch (e) {
    showToast('Error: ' + e.message);
  } finally {
    btn.innerHTML = orig; btn.disabled = false;
  }
}

async function deleteDietPlan(id, title) {
  if (!(await showConfirm('Delete diet plan "' + title + '"?', {danger:true}))) return;
  try {
    await db.collection('diet_plans').doc(id).delete();
    showToast('Diet plan deleted.');
  } catch (e) {
    showToast('Error: ' + e.message);
  }
}

// ══════════════════════════════════════════════════════════════════════════════
//  OPERATION LOGS PANEL
// ══════════════════════════════════════════════════════════════════════════════

let _logsUnsubscribe = null;
let _allLogs = [];

function initOperationLogs() {
  // Subscribe to real-time updates
  _subscribeToLogs();
}

function _subscribeToLogs() {
  if (_logsUnsubscribe) _logsUnsubscribe();
  const tableEl = document.getElementById('operation-logs-table');
  if (!tableEl) return;

  _logsUnsubscribe = db.collection('operation_logs')
    .orderBy('timestamp', 'desc')
    .limit(200)
    .onSnapshot(snapshot => {
      _allLogs = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
      _updateLogStats(_allLogs);
      filterLogs();
    }, err => {
      console.error('[AdminLogs] Firestore stream error:', err);
    });
}

function _updateLogStats(logs) {
  const today = new Date().toDateString();
  const todayLogs = logs.filter(l => {
    if (!l.timestamp) return false;
    const ts = l.timestamp.toDate ? l.timestamp.toDate() : new Date(l.timestamp);
    return ts.toDateString() === today;
  });
  document.getElementById('log-stat-success').textContent =
    todayLogs.filter(l => l.status === 'success').length;
  document.getElementById('log-stat-error').textContent =
    todayLogs.filter(l => l.status === 'error').length;
  document.getElementById('log-stat-pending').textContent =
    todayLogs.filter(l => l.status === 'pending').length;
  document.getElementById('log-stat-total').textContent = todayLogs.length;

  // Update nav badge for errors
  const errorCount = todayLogs.filter(l => l.status === 'error').length;
  const badge = document.getElementById('nav-error-logs-count');
  if (badge) {
    badge.style.display = errorCount > 0 ? 'inline-flex' : 'none';
    badge.textContent = errorCount;
  }
}

function filterLogs() {
  const typeFilter   = document.getElementById('log-filter-type')?.value   || '';
  const statusFilter = document.getElementById('log-filter-status')?.value || '';
  const actionFilter = document.getElementById('log-filter-action')?.value || '';

  const filtered = _allLogs.filter(log => {
    if (typeFilter   && log.userType !== typeFilter)   return false;
    if (statusFilter && log.status   !== statusFilter) return false;
    if (actionFilter && log.action   !== actionFilter) return false;
    return true;
  });

  _renderLogsTable(filtered);
}

function loadOperationLogs() {
  if (_allLogs.length > 0) {
    filterLogs();
    return;
  }
  _subscribeToLogs();
}

function _renderLogsTable(logs) {
  const el = document.getElementById('operation-logs-table');
  if (!el) return;

  if (logs.length === 0) {
    el.innerHTML = `<div style="padding:40px;text-align:center;color:#9E9E9E;">
      <i class="ti ti-activity" style="font-size:40px;display:block;margin-bottom:10px;"></i>
      No logs match the selected filters
    </div>`;
    return;
  }

  const rows = logs.map(log => {
    const ts = log.timestamp?.toDate ? log.timestamp.toDate() : null;
    const timeStr = ts ? ts.toLocaleString('en-IN', {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
    }) : '—';

    const statusColor = log.status === 'success'
      ? '#1B5E20' : log.status === 'error'
      ? '#C62828' : '#E65100';
    const statusBg = log.status === 'success'
      ? '#E8F5E9' : log.status === 'error'
      ? '#FFEBEE' : '#FFF3E0';

    const userTypeBadge = log.userType === 'doctor'
      ? `<span style="background:#E3F2FD;color:#1565C0;font-size:10px;font-weight:700;padding:2px 7px;border-radius:10px;">DOCTOR</span>`
      : log.userType === 'admin'
        ? `<span style="background:#F3E5F5;color:#6A1B9A;font-size:10px;font-weight:700;padding:2px 7px;border-radius:10px;">ADMIN</span>`
        : `<span style="background:#FCE4EC;color:#880E4F;font-size:10px;font-weight:700;padding:2px 7px;border-radius:10px;">PATIENT</span>`;

    const errorRow = log.status === 'error' && log.errorDetails
      ? `<tr style="background:#FFF8F8;">
           <td colspan="6" style="padding:6px 16px 10px 56px;font-size:11px;color:#C62828;font-family:monospace;">
             ⚠ ${escHtml(log.errorDetails)}
           </td>
         </tr>`
      : '';

    return `<tr>
      <td style="padding:12px 16px;font-size:12px;color:#616161;white-space:nowrap;">${timeStr}</td>
      <td style="padding:12px 8px;">${userTypeBadge}</td>
      <td style="padding:12px 8px;">
        <span style="font-size:12px;font-weight:600;color:#1A1A2E;font-family:monospace;">${escHtml(log.action || '—')}</span>
      </td>
      <td style="padding:12px 8px;font-size:12px;color:#424242;max-width:240px;word-break:break-word;">
        ${escHtml(log.message || '—')}
      </td>
      <td style="padding:12px 8px;">
        <span style="background:${statusBg};color:${statusColor};font-size:10px;font-weight:700;padding:3px 9px;border-radius:12px;text-transform:uppercase;">
          ${escHtml(log.status || '?')}
        </span>
      </td>
      <td style="padding:12px 8px;font-size:11px;color:#9E9E9E;">${escHtml(log.userId?.substring(0,8) || '—')}…</td>
    </tr>${errorRow}`;
  }).join('');

  el.innerHTML = `<table style="width:100%;border-collapse:collapse;">
    <thead>
      <tr style="background:#F5F5F5;border-bottom:2px solid #E0E0E0;">
        <th style="padding:10px 16px;text-align:left;font-size:11px;font-weight:700;color:#757575;">TIME</th>
        <th style="padding:10px 8px;text-align:left;font-size:11px;font-weight:700;color:#757575;">USER TYPE</th>
        <th style="padding:10px 8px;text-align:left;font-size:11px;font-weight:700;color:#757575;">ACTION</th>
        <th style="padding:10px 8px;text-align:left;font-size:11px;font-weight:700;color:#757575;">MESSAGE</th>
        <th style="padding:10px 8px;text-align:left;font-size:11px;font-weight:700;color:#757575;">STATUS</th>
        <th style="padding:10px 8px;text-align:left;font-size:11px;font-weight:700;color:#757575;">USER ID</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>`;
}

// Pulse the LIVE dot
setInterval(() => {
  const dot = document.getElementById('log-live-dot');
  if (dot) {
    dot.style.opacity = dot.style.opacity === '0.3' ? '1' : '0.3';
  }
}, 800);

// ── GLOBAL SEARCH ─────────────────────────────────────────────────────────────

let _gsOpen = false;
let _gsFilter = 'all';
let _gsDebounce = null;
let _gsFocusIdx = -1;
let _gsResults = [];

const GS_COLLECTIONS = {
  doctors:      { col: 'doctors',        icon: 'ti-stethoscope', bg: '#F5E6F0', fg: '#522546', label: 'Doctors',      fields: ['name','specialty','specialisation','email','phone'], tab: 'doctors',      badge: d => d.status || 'active' },
  patients:     { col: 'users',          icon: 'ti-users',       bg: '#E8F5E9', fg: '#2E7D32', label: 'Patients',     fields: ['name','email','phone'],               tab: 'patients',     badge: () => 'patient' },
  hospitals:    { col: 'hospitals',      icon: 'ti-building-hospital', bg: '#E3F2FD', fg: '#1565C0', label: 'Hospitals',    fields: ['name','address','phone'],    tab: 'hospitals',    badge: d => d.isEmergency ? 'emergency' : 'hospital' },
  ambulances:   { col: 'ambulances',     icon: 'ti-ambulance',   bg: '#FFF3E0', fg: '#E65100', label: 'Ambulances',   fields: ['name','phone','serviceArea'],      tab: 'ambulances',   badge: d => d.isAvailable ? 'available' : 'unavailable' },
  tickets:      { col: 'support_tickets',icon: 'ti-ticket',      bg: '#FCE4EC', fg: '#B71C1C', label: 'Tickets',      fields: ['category','doctorName','patientName','description'], tab: 'tickets',      badge: d => d.priority || 'medium' },
  appointments: { col: 'appointments',   icon: 'ti-calendar',    bg: '#E8EAF6', fg: '#283593', label: 'Appointments', fields: ['patientName','doctorName','type'],           tab: 'appointments', badge: d => d.status || 'pending' },
  referrals:    { col: 'referrals',      icon: 'ti-share',       bg: '#F3E5F5', fg: '#6A1B9A', label: 'Referrals',    fields: ['referrerName','referralCode'],   tab: 'referrals',    badge: () => 'referral' },
  banners:      { col: 'banners',        icon: 'ti-photo',       bg: '#E0F7FA', fg: '#006064', label: 'Banners',      fields: ['title','description'],                    tab: 'banners',      badge: d => d.isEnabled ? 'active' : 'inactive' },
  service_requests: { col: 'service_requests', icon: 'ti-alert-triangle', bg: '#FFF8E1', fg: '#F57F17', label: 'Service Requests', fields: ['type','patientName','patientPhone'], tab: 'requests', badge: d => d.status || 'pending' },
  medicines:    { col: 'medicines_catalogue', icon: 'ti-pill', bg: '#E8F5E9', fg: '#1B5E20', label: 'Medicines',    fields: ['name','brand'],                        tab: 'medicines',    badge: d => d.requiresPrescription ? 'Rx' : 'medicine' },
  maternity:    { col: 'pregnancy_profiles', icon: 'ti-heart', bg: '#FCE4EC', fg: '#880E4F', label: 'Maternity', fields: ['patientName','assignedDoctorName'],    tab: 'maternity',    badge: () => 'maternity' },
};

function openGlobalSearch() {
  _gsOpen = true;
  _gsFilter = 'all';
  _gsFocusIdx = -1;
  _gsResults = [];
  document.getElementById('global-search-overlay').style.display = '';
  document.getElementById('global-search-modal').style.display = '';
  document.getElementById('gs-input').value = '';
  document.getElementById('gs-clear-btn').style.display = 'none';
  showGsHome();
  setTimeout(() => document.getElementById('gs-input').focus(), 50);
  document.body.style.overflow = 'hidden';
  loadRecentSearches();
}

function closeGlobalSearch() {
  _gsOpen = false;
  document.getElementById('global-search-overlay').style.display = 'none';
  document.getElementById('global-search-modal').style.display = 'none';
  document.body.style.overflow = '';
  if (_gsDebounce) clearTimeout(_gsDebounce);
}

function clearGlobalSearch() {
  document.getElementById('gs-input').value = '';
  document.getElementById('gs-clear-btn').style.display = 'none';
  showGsHome();
  document.getElementById('gs-input').focus();
}

function showGsHome() {
  document.getElementById('gs-home').style.display = '';
  document.getElementById('gs-results').style.display = 'none';
  document.getElementById('gs-loading').style.display = 'none';
  document.getElementById('gs-empty').style.display = 'none';
  document.getElementById('gs-result-count').textContent = '';
  _gsFocusIdx = -1;
  _gsResults = [];
}

function showGsLoading() {
  document.getElementById('gs-home').style.display = 'none';
  document.getElementById('gs-results').style.display = 'none';
  document.getElementById('gs-loading').style.display = '';
  document.getElementById('gs-empty').style.display = 'none';
}

function showGsResults(items) {
  document.getElementById('gs-home').style.display = 'none';
  document.getElementById('gs-loading').style.display = 'none';
  document.getElementById('gs-empty').style.display = 'none';
  _gsResults = items;
  _gsFocusIdx = -1;
  if (!items.length) {
    document.getElementById('gs-results').style.display = 'none';
    document.getElementById('gs-empty').style.display = '';
    document.getElementById('gs-empty-msg').textContent = 'No results for "' + escHtml(document.getElementById('gs-input').value) + '"';
    document.getElementById('gs-result-count').textContent = '';
    return;
  }
  document.getElementById('gs-results').style.display = '';
  document.getElementById('gs-result-count').textContent = items.length + ' result' + (items.length !== 1 ? 's' : '');
  renderGsResults(items, document.getElementById('gs-input').value);
}

function renderGsResults(items, query) {
  const groups = {};
  items.forEach(item => {
    if (!groups[item._type]) groups[item._type] = [];
    groups[item._type].push(item);
  });

  const q = query.trim().toLowerCase();
  let html = '';
  Object.entries(groups).forEach(([type, docs]) => {
    const cfg = GS_COLLECTIONS[type];
    if (!cfg) return;
    html += `<div class="gs-group">
      <div class="gs-group-header"><i class="ti ${cfg.icon}"></i>${cfg.label} <span style="color:var(--text-muted);font-weight:400;">(${docs.length})</span></div>`;
    docs.forEach((doc, i) => {
      const title = highlightMatch(doc._title || doc.name || doc.id, q);
      const sub = escHtml(doc._sub || '');
      const badge = cfg.badge(doc);
      const badgeColor = getBadgeColor(badge);
      const globalIdx = items.indexOf(doc);
      html += `<div class="gs-result-item" data-idx="${globalIdx}" onclick="selectGsResult(${globalIdx})">
        <div class="gs-result-icon" style="background:${cfg.bg};color:${cfg.fg};"><i class="ti ${cfg.icon}"></i></div>
        <div class="gs-result-info">
          <div class="gs-result-title">${title}</div>
          ${sub ? `<div class="gs-result-sub">${sub}</div>` : ''}
        </div>
        <span class="gs-result-badge" style="background:${badgeColor.bg};color:${badgeColor.fg};">${escHtml(badge)}</span>
        <i class="ti ti-chevron-right gs-result-arrow"></i>
      </div>`;
    });
    html += `</div>`;
  });
  document.getElementById('gs-results-inner').innerHTML = html;
}

function highlightMatch(text, query) {
  if (!text || !query) return escHtml(String(text || ''));
  const escaped = escHtml(String(text));
  const q = escHtml(query);
  try {
    const regex = new RegExp('(' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
    return escaped.replace(regex, '<mark>$1</mark>');
  } catch(e) { return escaped; }
}

function getBadgeColor(status) {
  const map = {
    active: { bg: '#E8F5E9', fg: '#1E8E3E' },
    inactive: { bg: '#FAFAFA', fg: '#757575' },
    pending: { bg: '#FFF3E0', fg: '#E65100' },
    approved: { bg: '#E8F5E9', fg: '#1E8E3E' },
    rejected: { bg: '#FCE4EC', fg: '#B71C1C' },
    completed: { bg: '#E8F5E9', fg: '#1E8E3E' },
    open: { bg: '#FFF3E0', fg: '#E65100' },
    closed: { bg: '#FAFAFA', fg: '#757575' },
    high: { bg: '#FCE4EC', fg: '#B71C1C' },
    medium: { bg: '#FFF3E0', fg: '#E65100' },
    low: { bg: '#E8F5E9', fg: '#1E8E3E' },
    patient: { bg: '#E8F5E9', fg: '#1E8E3E' },
    hospital: { bg: '#E3F2FD', fg: '#1565C0' },
    referral: { bg: '#F3E5F5', fg: '#6A1B9A' },
    maternity: { bg: '#FCE4EC', fg: '#880E4F' },
    medicine: { bg: '#E8F5E9', fg: '#1B5E20' },
  };
  return map[String(status).toLowerCase()] || { bg: '#F5F5F5', fg: '#616161' };
}

function selectGsResult(idx) {
  const item = _gsResults[idx];
  if (!item) return;
  saveRecentSearch(document.getElementById('gs-input').value, item._title || item.name || '', item._type);
  closeGlobalSearch();
  const cfg = GS_COLLECTIONS[item._type];
  if (cfg && typeof switchTab === 'function') {
    const tabTitles = { doctors:'Doctors', patients:'Patients', hospitals:'Hospitals', ambulances:'Ambulances', equipmentVendors:'Equipment Vendors', tickets:'Support Tickets', appointments:'Appointments', referrals:'Referrals', banners:'Banners', analytics:'Analytics', wallet:'Wallet', medicines:'MedNU Pharmacy', maternity:'Maternity', requests:'Service Requests' };
    switchTab(cfg.tab, tabTitles[cfg.tab] || cfg.tab);
  }
}

function setSearchFilter(type, btn) {
  _gsFilter = type;
  document.querySelectorAll('.gs-filter-chip').forEach(c => c.classList.remove('active'));
  btn.classList.add('active');
  const q = document.getElementById('gs-input').value.trim();
  if (q.length >= 1) runSearch(q);
}

function navigateFromSearch(tab) {
  closeGlobalSearch();
  const tabTitles = { doctors:'Doctors', patients:'Patients', hospitals:'Hospitals', ambulances:'Ambulances', equipmentVendors:'Equipment Vendors', tickets:'Support Tickets', appointments:'Appointments', referrals:'Referrals', banners:'Banners', analytics:'Analytics', wallet:'Wallet', medicines:'MedNU Pharmacy', maternity:'Maternity', requests:'Service Requests' };
  if (typeof switchTab === 'function') switchTab(tab, tabTitles[tab] || tab);
}

// Keyboard navigation
document.addEventListener('keydown', e => {
  if (e.key === '/' && !_gsOpen && !e.target.matches('input,textarea,select,[contenteditable]')) {
    e.preventDefault();
    openGlobalSearch();
    return;
  }
  if (!_gsOpen) return;
  if (e.key === 'Escape') { closeGlobalSearch(); return; }
  if (e.key === 'ArrowDown') { e.preventDefault(); moveFocus(1); return; }
  if (e.key === 'ArrowUp') { e.preventDefault(); moveFocus(-1); return; }
  if (e.key === 'Enter' && _gsFocusIdx >= 0) { e.preventDefault(); selectGsResult(_gsFocusIdx); return; }
});

function moveFocus(dir) {
  if (!_gsResults.length) return;
  const items = document.querySelectorAll('.gs-result-item');
  if (!items.length) return;
  items.forEach(el => el.classList.remove('focused'));
  _gsFocusIdx = Math.max(0, Math.min(_gsResults.length - 1, _gsFocusIdx + dir));
  const focused = items[_gsFocusIdx];
  if (focused) {
    focused.classList.add('focused');
    focused.scrollIntoView({ block: 'nearest' });
  }
}

// Search input handler
document.addEventListener('DOMContentLoaded', () => {
  const input = document.getElementById('gs-input');
  if (!input) return;
  input.addEventListener('input', () => {
    const q = input.value.trim();
    document.getElementById('gs-clear-btn').style.display = q ? '' : 'none';
    if (_gsDebounce) clearTimeout(_gsDebounce);
    if (!q) { showGsHome(); return; }
    if (q.length < 1) return;
    _gsDebounce = setTimeout(() => runSearch(q), 280);
  });
});

async function runSearch(query) {
  if (!query || query.length < 1) return;
  showGsLoading();
  const q = query.trim().toLowerCase();
  const activeTypes = _gsFilter === 'all' ? Object.keys(GS_COLLECTIONS) : [_gsFilter];
  const allResults = [];

  await Promise.all(activeTypes.map(async type => {
    const cfg = GS_COLLECTIONS[type];
    if (!cfg) return;
    try {
      const snap = await db.collection(cfg.col).limit(200).get();
      snap.forEach(doc => {
        const d = doc.data();
        const searchable = cfg.fields.map(f => String(d[f] || '')).join(' ').toLowerCase();
        if (searchable.includes(q)) {
          const titleField = cfg.fields[0];
          const subFields = cfg.fields.slice(1, 3);
          allResults.push({
            ...d,
            id: doc.id,
            _type: type,
            _title: d[titleField] || doc.id,
            _sub: subFields.map(f => d[f]).filter(Boolean).join(' · '),
            _score: searchable.indexOf(q),
          });
        }
      });
    } catch(e) {
      console.warn('search error for', type, e.message);
    }
  }));

  // Sort: exact matches first, then by score (lower = earlier occurrence = more relevant)
  allResults.sort((a, b) => {
    const aExact = String(a._title).toLowerCase() === q ? 0 : 1;
    const bExact = String(b._title).toLowerCase() === q ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    return a._score - b._score;
  });

  // Cap at 60 total results
  showGsResults(allResults.slice(0, 60));
}

// Recent searches (localStorage)
const LS_KEY = 'mednu_recent_searches';

function saveRecentSearch(query, resultTitle, resultType) {
  if (!query) return;
  try {
    let recent = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    recent = recent.filter(r => r.query !== query);
    recent.unshift({ query, resultTitle, resultType, ts: Date.now() });
    recent = recent.slice(0, 8);
    localStorage.setItem(LS_KEY, JSON.stringify(recent));
  } catch(e) {}
}

function clearRecentSearches() {
  try { localStorage.removeItem(LS_KEY); } catch(e) {}
  document.getElementById('gs-recent-wrap').style.display = 'none';
}

function loadRecentSearches() {
  try {
    const recent = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    const wrap = document.getElementById('gs-recent-wrap');
    const list = document.getElementById('gs-recent-list');
    if (!recent.length) { wrap.style.display = 'none'; return; }
    wrap.style.display = '';
    list.innerHTML = recent.map(r => {
      const cfg = GS_COLLECTIONS[r.resultType] || {};
      return `<div class="gs-recent-item" onclick="rerunSearch(${escJsAttr(r.query)})">
        <i class="ti ti-history"></i>
        <span style="flex:1;">${escHtml(r.query)}</span>
        <span style="font-size:11px;color:var(--text-muted);">${escHtml(cfg.label || r.resultType || '')}</span>
      </div>`;
    }).join('');
  } catch(e) {}
}

function rerunSearch(query) {
  const input = document.getElementById('gs-input');
  input.value = query;
  document.getElementById('gs-clear-btn').style.display = '';
  runSearch(query);
}

// ============================================
//   CAREGIVERS MANAGEMENT — FULL CRUD
// ============================================

let _allCaregivers      = [];
let _editingCaregiverId = null;
let _caregiversListener = null;

const CG_RATE_UNIT_LABELS = {
  per_day:   'Per Day',
  per_hour:  'Per Hour',
  per_week:  'Per Week',
  per_month: 'Per Month',
};

const CG_TYPE_COLORS = {
  Nurse:            { bg: '#e3f2fd', fg: '#1565c0' },
  Maid:             { bg: '#fce4ec', fg: '#c2185b' },
  Attendant:        { bg: '#e8f5e9', fg: '#2e7d32' },
  Physiotherapist:  { bg: '#fff3e0', fg: '#e65100' },
};

function initCaregiversListener() {
  if (_caregiversListener) _caregiversListener();
  _caregiversListener = db.collection('caregivers')
    .orderBy('createdAt', 'desc')
    .onSnapshot(snap => {
      _allCaregivers = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      filterCaregivers();
      const activeCount = _allCaregivers.filter(c => c.isActive).length;
      const badge = document.getElementById('nav-caregivers-count');
      if (badge) {
        badge.textContent = activeCount;
        badge.style.display = activeCount > 0 ? 'inline' : 'none';
      }
      setText('sec-caregivers', activeCount);
    }, err => console.error('[Nurses]', err));
}

function _filterCaregiversImpl() {
  const q          = (document.getElementById('caregiver-search')?.value || '').toLowerCase();
  const typeFilter = document.getElementById('caregiver-type-filter')?.value || 'all';
  const genderFilter = document.getElementById('caregiver-gender-filter')?.value || 'all';
  const statusFilter = document.getElementById('caregiver-status-filter')?.value || 'all';

  let list = _allCaregivers;
  if (typeFilter !== 'all')   list = list.filter(c => c.type === typeFilter);
  if (genderFilter !== 'all') list = list.filter(c => c.gender === genderFilter);
  if (statusFilter === 'active')   list = list.filter(c => c.isActive);
  if (statusFilter === 'inactive') list = list.filter(c => !c.isActive);
  if (q) list = list.filter(c =>
    (c.name || '').toLowerCase().includes(q) ||
    (c.location || '').toLowerCase().includes(q) ||
    (c.specialty || '').toLowerCase().includes(q)
  );
  renderCaregiversList(list);
}
const filterCaregivers = debounce(_filterCaregiversImpl, 180);

function renderCaregiversList(list) {
  const el = document.getElementById('caregivers-list');
  if (!el) return;
  if (!list.length) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon">🧑‍⚕️</div><p>No nurses found. Add one above.</p></div>';
    return;
  }
  const rateUnitLabel = u => CG_RATE_UNIT_LABELS[u] || (u || 'Per Day');
  el.innerHTML = list.map(c => {
    const tc      = CG_TYPE_COLORS[c.type] || { bg: '#f3e5f5', fg: '#6a1b9a' };
    const rateStr = c.ratePerDay != null
      ? `₹${Number(c.ratePerDay).toLocaleString('en-IN')} <span style="font-size:11px;font-weight:400;color:var(--text-muted);">/ ${rateUnitLabel(c.rateUnit)}</span>`
      : '<span style="color:var(--text-muted);font-size:12px;">Rate not set</span>';
    const rating = c.rating ? `⭐ ${parseFloat(c.rating).toFixed(1)}` : '';
    return `
    <div class="service-card" id="cg-card-${c.id}">
      <div class="service-thumb-placeholder" style="background:${tc.bg};color:${tc.fg};font-size:22px;">🧑‍⚕️</div>
      <div class="service-info">
        <div class="service-name">${escHtml(c.name || '—')}</div>
        <div class="service-meta">
          ${escHtml(c.specialty || '')}
          ${c.experience ? ' · ' + escHtml(c.experience) : ''}
          ${c.location ? ' · 📍 ' + escHtml(c.location) : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center;">
          <span class="svc-type-badge" style="background:${tc.bg};color:${tc.fg};">${escHtml(c.type || 'Nurse')}</span>
          ${c.gender ? `<span class="svc-type-badge" style="background:#f3e5f5;color:#6a1b9a;">${escHtml(c.gender)}</span>` : ''}
          <span class="service-price">${rateStr}</span>
          ${rating ? `<span class="banner-cta-chip">${escHtml(rating)}</span>` : ''}
          ${c.isActive ? '<span class="pill pill-active">Active</span>' : '<span class="pill pill-suspended">Inactive</span>'}
        </div>
      </div>
      <div class="service-actions">
        <label class="toggle-label" title="${c.isActive ? 'Deactivate' : 'Activate'}">
          <input type="checkbox" ${c.isActive ? 'checked' : ''} onchange="toggleCaregiver('${c.id}', this.checked)" />
          <span class="toggle-switch"></span>
        </label>
        <button class="btn btn-outline" onclick="editCaregiver('${c.id}')" title="Edit">
          <i class="ti ti-edit"></i>
        </button>
        <button class="btn btn-reject" onclick="deleteCaregiver('${c.id}', this)" title="Delete">
          <i class="ti ti-trash"></i>
        </button>
      </div>
    </div>`;
  }).join('');
}

async function saveCaregiver() {
  const name       = document.getElementById('cg-name')?.value.trim();
  const type       = document.getElementById('cg-type')?.value;
  const gender     = document.getElementById('cg-gender')?.value;
  const location   = document.getElementById('cg-location')?.value.trim();
  const specialty  = document.getElementById('cg-specialty')?.value.trim();
  const experience = document.getElementById('cg-experience')?.value.trim();
  const rateRaw    = document.getElementById('cg-rate')?.value;
  const rateUnit   = document.getElementById('cg-rate-unit')?.value;
  const ratingRaw  = document.getElementById('cg-rating')?.value;
  const phone      = document.getElementById('cg-phone')?.value.trim();
  const bio        = document.getElementById('cg-bio')?.value.trim();
  const isActive   = document.getElementById('cg-active')?.checked !== false;

  if (!name)     { showToast('Name is required'); return; }
  if (!location) { showToast('Location is required'); return; }
  if (!rateRaw)  { showToast('Rate is required'); return; }

  const btn = document.getElementById('save-caregiver-btn');
  btn.disabled = true;

  // Build display rate string for the app
  const rateNum  = parseFloat(rateRaw);
  const unitMap  = { per_day: 'day', per_hour: 'hr', per_week: 'week', per_month: 'month' };
  const rateLabel = `₹${rateNum.toLocaleString('en-IN')}/${unitMap[rateUnit] || 'day'}`;

  const data = {
    name, type, gender, location,
    specialty:   specialty   || null,
    experience:  experience  || null,
    ratePerDay:  rateNum,
    rateUnit:    rateUnit    || 'per_day',
    rate:        rateLabel,
    rating:      ratingRaw   ? parseFloat(ratingRaw) : null,
    phone:       phone       || null,
    bio:         bio         || null,
    isActive,
    updatedAt:   firebase.firestore.FieldValue.serverTimestamp(),
    updatedBy:   auth.currentUser?.email || 'admin',
  };

  try {
    if (_editingCaregiverId) {
      await db.collection('caregivers').doc(_editingCaregiverId).update(data);
      showToast('Nurse updated ✔');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('caregivers').add(data);
      showToast('Nurse added ✔');
    }
    cancelCaregiverEdit();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

function editCaregiver(id) {
  const c = _allCaregivers.find(x => x.id === id);
  if (!c) return;
  _editingCaregiverId = id;
  document.getElementById('cg-name').value        = c.name       || '';
  document.getElementById('cg-type').value        = c.type       || 'Nurse';
  document.getElementById('cg-gender').value      = c.gender     || 'Female';
  document.getElementById('cg-location').value    = c.location   || '';
  document.getElementById('cg-specialty').value   = c.specialty  || '';
  document.getElementById('cg-experience').value  = c.experience || '';
  document.getElementById('cg-rate').value        = c.ratePerDay != null ? c.ratePerDay : '';
  document.getElementById('cg-rate-unit').value   = c.rateUnit   || 'per_day';
  document.getElementById('cg-rating').value      = c.rating     != null ? c.rating : '';
  document.getElementById('cg-phone').value       = c.phone      || '';
  document.getElementById('cg-bio').value         = c.bio        || '';
  document.getElementById('cg-active').checked    = c.isActive   !== false;
  document.getElementById('caregiver-form-title').textContent = 'Edit Nurse';
  document.getElementById('cancel-caregiver-btn').style.display = 'inline-flex';
  document.getElementById('cg-name').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function cancelCaregiverEdit() {
  _editingCaregiverId = null;
  ['cg-name','cg-location','cg-specialty','cg-experience','cg-rate','cg-rating','cg-phone','cg-bio']
    .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  document.getElementById('cg-type').value        = 'Nurse';
  document.getElementById('cg-gender').value      = 'Female';
  document.getElementById('cg-rate-unit').value   = 'per_day';
  document.getElementById('cg-active').checked    = true;
  document.getElementById('caregiver-form-title').textContent = 'Add Nurse';
  document.getElementById('cancel-caregiver-btn').style.display = 'none';
}

async function toggleCaregiver(id, isActive) {
  try {
    await db.collection('caregivers').doc(id).update({ isActive, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
  } catch (e) { showToast('Update failed: ' + e.message); }
}

async function deleteCaregiver(id, btn) {
  if (!(await showConfirm('Delete this nurse? This cannot be undone.', {danger:true}))) return;
  btn.disabled = true;
  try {
    await db.collection('caregivers').doc(id).delete();
    showToast('Nurse deleted');
  } catch (e) {
    showToast('Delete failed: ' + e.message);
    btn.disabled = false;
  }
}

// ============================================
//   CARE ASSISTANTS
// ============================================

let _allCareAssistants      = [];
let _editingCareAssistantId = null;
let _careAssistantsListener = null;

function initCareAssistantsListener() {
  if (_careAssistantsListener) _careAssistantsListener();
  _careAssistantsListener = db.collection('care_assistants')
    .orderBy('createdAt', 'desc')
    .onSnapshot(snap => {
      _allCareAssistants = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      filterCareAssistants();
      const activeCount = _allCareAssistants.filter(c => c.isActive).length;
      const badge = document.getElementById('nav-care-assistants-count');
      if (badge) {
        badge.textContent = activeCount;
        badge.style.display = activeCount > 0 ? 'inline' : 'none';
      }
      setText('sec-care-assistants', activeCount);
    }, err => console.error('[CareAssistants]', err));
}

function _filterCareAssistantsImpl() {
  const q            = (document.getElementById('care-assistant-search')?.value || '').toLowerCase();
  const genderFilter  = document.getElementById('care-assistant-gender-filter')?.value || 'all';
  const statusFilter  = document.getElementById('care-assistant-status-filter')?.value || 'all';

  let list = _allCareAssistants;
  if (genderFilter !== 'all') list = list.filter(c => c.gender === genderFilter);
  if (statusFilter === 'active')   list = list.filter(c => c.isActive);
  if (statusFilter === 'inactive') list = list.filter(c => !c.isActive);
  if (q) list = list.filter(c =>
    (c.name || '').toLowerCase().includes(q) ||
    (c.location || '').toLowerCase().includes(q) ||
    (c.specialty || '').toLowerCase().includes(q)
  );
  renderCareAssistantsList(list);
}
const filterCareAssistants = debounce(_filterCareAssistantsImpl, 180);

function renderCareAssistantsList(list) {
  const el = document.getElementById('care-assistants-list');
  if (!el) return;
  if (!list.length) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon">🧑‍🦽</div><p>No care assistants found. Add one above.</p></div>';
    return;
  }
  el.innerHTML = list.map(c => {
    const tc = { bg: '#fff3e0', fg: '#e65100' };
    const rating = c.rating ? `⭐ ${parseFloat(c.rating).toFixed(1)}` : '';
    return `
    <div class="service-card" id="ca-card-${c.id}">
      <div class="service-thumb-placeholder" style="background:${tc.bg};color:${tc.fg};font-size:22px;">🧑‍🦽</div>
      <div class="service-info">
        <div class="service-name">${escHtml(c.name || '—')}</div>
        <div class="service-meta">
          ${escHtml(c.specialty || '')}
          ${c.experience ? ' · ' + escHtml(c.experience) : ''}
          ${c.location ? ' · 📍 ' + escHtml(c.location) : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center;">
          ${c.gender ? `<span class="svc-type-badge" style="background:#f3e5f5;color:#6a1b9a;">${escHtml(c.gender)}</span>` : ''}
          <span class="service-price">₹${Number(c.rateHourly || 0).toLocaleString('en-IN')}<span style="font-size:11px;font-weight:400;color:var(--text-muted);">/hr</span></span>
          <span class="service-price">₹${Number(c.rateFullDay || 0).toLocaleString('en-IN')}<span style="font-size:11px;font-weight:400;color:var(--text-muted);">/day</span></span>
          ${c.isVerified ? '<span class="svc-type-badge" style="background:#e8f5e9;color:#2e7d32;">Verified</span>' : ''}
          ${rating ? `<span class="banner-cta-chip">${escHtml(rating)}</span>` : ''}
          ${c.isActive ? '<span class="pill pill-active">Active</span>' : '<span class="pill pill-suspended">Inactive</span>'}
        </div>
      </div>
      <div class="service-actions">
        <label class="toggle-label" title="${c.isActive ? 'Deactivate' : 'Activate'}">
          <input type="checkbox" ${c.isActive ? 'checked' : ''} onchange="toggleCareAssistant('${c.id}', this.checked)" />
          <span class="toggle-switch"></span>
        </label>
        <button class="btn btn-outline" onclick="editCareAssistant('${c.id}')" title="Edit">
          <i class="ti ti-edit"></i>
        </button>
        <button class="btn btn-reject" onclick="deleteCareAssistant('${c.id}', this)" title="Delete">
          <i class="ti ti-trash"></i>
        </button>
      </div>
    </div>`;
  }).join('');
}

async function saveCareAssistant() {
  const name          = document.getElementById('ca-name')?.value.trim();
  const gender        = document.getElementById('ca-gender')?.value;
  const location      = document.getElementById('ca-location')?.value.trim();
  const specialty     = document.getElementById('ca-specialty')?.value.trim();
  const experience    = document.getElementById('ca-experience')?.value.trim();
  const rateHourlyRaw  = document.getElementById('ca-rate-hourly')?.value;
  const rateHalfDayRaw = document.getElementById('ca-rate-halfday')?.value;
  const rateFullDayRaw = document.getElementById('ca-rate-fullday')?.value;
  const rateMultiDayRaw = document.getElementById('ca-rate-multiday')?.value;
  const ratingRaw     = document.getElementById('ca-rating')?.value;
  const phone         = document.getElementById('ca-phone')?.value.trim();
  const bio           = document.getElementById('ca-bio')?.value.trim();
  const isVerified    = document.getElementById('ca-verified')?.checked !== false;
  const isActive      = document.getElementById('ca-active')?.checked !== false;

  if (!name)     { showToast('Name is required'); return; }
  if (!location) { showToast('Location is required'); return; }
  if (!rateHourlyRaw || !rateHalfDayRaw || !rateFullDayRaw || !rateMultiDayRaw) {
    showToast('All four duration rates are required'); return;
  }

  const btn = document.getElementById('save-care-assistant-btn');
  btn.disabled = true;

  const data = {
    name, gender, location,
    specialty:     specialty  || null,
    experience:    experience || null,
    rateHourly:    parseFloat(rateHourlyRaw),
    rateHalfDay:   parseFloat(rateHalfDayRaw),
    rateFullDay:   parseFloat(rateFullDayRaw),
    rateMultiDay:  parseFloat(rateMultiDayRaw),
    rating:        ratingRaw ? parseFloat(ratingRaw) : null,
    phone:         phone     || null,
    bio:           bio       || null,
    isVerified,
    isActive,
    updatedAt:     firebase.firestore.FieldValue.serverTimestamp(),
    updatedBy:     auth.currentUser?.email || 'admin',
  };

  try {
    if (_editingCareAssistantId) {
      await db.collection('care_assistants').doc(_editingCareAssistantId).update(data);
      showToast('Care assistant updated ✔');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('care_assistants').add(data);
      showToast('Care assistant added ✔');
    }
    cancelCareAssistantEdit();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

function editCareAssistant(id) {
  const c = _allCareAssistants.find(x => x.id === id);
  if (!c) return;
  _editingCareAssistantId = id;
  document.getElementById('ca-name').value           = c.name         || '';
  document.getElementById('ca-gender').value         = c.gender       || 'Male';
  document.getElementById('ca-location').value       = c.location     || '';
  document.getElementById('ca-specialty').value      = c.specialty    || '';
  document.getElementById('ca-experience').value     = c.experience   || '';
  document.getElementById('ca-rate-hourly').value    = c.rateHourly   != null ? c.rateHourly   : '';
  document.getElementById('ca-rate-halfday').value   = c.rateHalfDay  != null ? c.rateHalfDay  : '';
  document.getElementById('ca-rate-fullday').value   = c.rateFullDay  != null ? c.rateFullDay  : '';
  document.getElementById('ca-rate-multiday').value  = c.rateMultiDay != null ? c.rateMultiDay : '';
  document.getElementById('ca-rating').value         = c.rating       != null ? c.rating       : '';
  document.getElementById('ca-phone').value          = c.phone        || '';
  document.getElementById('ca-bio').value            = c.bio          || '';
  document.getElementById('ca-verified').checked     = c.isVerified   !== false;
  document.getElementById('ca-active').checked       = c.isActive     !== false;
  document.getElementById('care-assistant-form-title').textContent = 'Edit Care Assistant';
  document.getElementById('cancel-care-assistant-btn').style.display = 'inline-flex';
  document.getElementById('ca-name').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function cancelCareAssistantEdit() {
  _editingCareAssistantId = null;
  ['ca-name','ca-location','ca-specialty','ca-experience','ca-rate-hourly','ca-rate-halfday','ca-rate-fullday','ca-rate-multiday','ca-rating','ca-phone','ca-bio']
    .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  document.getElementById('ca-gender').value      = 'Male';
  document.getElementById('ca-verified').checked  = true;
  document.getElementById('ca-active').checked    = true;
  document.getElementById('care-assistant-form-title').textContent = 'Add Care Assistant';
  document.getElementById('cancel-care-assistant-btn').style.display = 'none';
}

async function toggleCareAssistant(id, isActive) {
  try {
    await db.collection('care_assistants').doc(id).update({ isActive, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
  } catch (e) { showToast('Update failed: ' + e.message); }
}

async function deleteCareAssistant(id, btn) {
  if (!(await showConfirm('Delete this care assistant? This cannot be undone.', {danger:true}))) return;
  btn.disabled = true;
  try {
    await db.collection('care_assistants').doc(id).delete();
    showToast('Care assistant deleted');
  } catch (e) {
    showToast('Delete failed: ' + e.message);
    btn.disabled = false;
  }
}


// ============================================================================
//   PARTNER ACCOUNTS — Ambulance / Caregiver / Pharmacy
//   Firebase-Auth-linked partner-app accounts living in
//   `ambulance_profiles`, `caregiver_profiles`, `pharmacy_profiles`.
//   NOTE: this is NOT the patient-facing catalog managed by the
//   Ambulances / Caregivers Management / Care Assistants tabs
//   (`ambulances`, `caregivers`, `care_assistants`) — those are untouched.
//   Additive only: no existing function or collection is modified here.
// ============================================================================

const PARTNER_ROLES = {
  ambulance: {
    label:        'Ambulance Partner',
    collection:   'ambulance_profiles',
    txCollection: 'ambulance_transactions',
    txField:      'ambulanceId',
    tab:          'ambulance-partners',
    prefix:       'ap',
    cols:         9,
    navBadge:     'nav-ambulance-partners-count',
    extraFilterId:'ap-vehicle-filter',
    // Canonical docType keys — these must match
    // `PartnerDocumentType.ambulance` in the partner app
    // (mednu_doctor/lib/shared_core/documents/partner_document_models.dart)
    // and the `ambulance_documents/{uid}/{docType}.{ext}` Storage path.
    docSlots: {
      driver_license:        "Driver's Licence",
      vehicle_fitness:       'Ambulance Certificate',
      vehicle_registration:  'C Book (RC Book)',
      vehicle_insurance:     'Insurance',
      pollution_certificate: 'Pollution Certificate',
    },
    nameOf: p => p.driverName || p.plateNumber || 'Unnamed partner',
    subOf:  p => p.vehicleType || '—',
    extraValues: list => [...new Set(list.map(p => p.vehicleType).filter(Boolean))].sort(),
    extraMatch:  (p, v) => (p.vehicleType || '') === v,
    searchMatch: (p, q) =>
      (p.driverName || '').toLowerCase().includes(q) ||
      (p.plateNumber || '').toLowerCase().includes(q) ||
      (p.driverPhone || '').toLowerCase().includes(q) ||
      (p.vehicleType || '').toLowerCase().includes(q),
  },
  caregiver: {
    label:        'Care Partner',
    collection:   'caregiver_profiles',
    txCollection: 'caregiver_transactions',
    txField:      'caregiverId',
    tab:          'caregiver-partners',
    prefix:       'cp',
    cols:         8,
    navBadge:     'nav-caregiver-partners-count',
    extraFilterId:'cp-specialty-filter',
    docSlots: {
      certificates:  'Basic Qualification + ANM / GNM / B.Sc. Nursing',
      caregiver_id:  'Government ID Proof',
      resume:        'Resume (optional)',
    },
    nameOf: p => p.name || 'Unnamed partner',
    subOf:  p => (p.specialties || []).join(', ') || '—',
    extraValues: list => [...new Set([].concat(...list.map(p => p.specialties || [])).filter(Boolean))].sort(),
    extraMatch:  (p, v) => (p.specialties || []).includes(v),
    searchMatch: (p, q) =>
      (p.name || '').toLowerCase().includes(q) ||
      (p.specialties || []).join(' ').toLowerCase().includes(q) ||
      (p.certifications || []).join(' ').toLowerCase().includes(q),
  },
  pharmacy: {
    label:        'Pharmacy Partner',
    collection:   'pharmacy_profiles',
    txCollection: 'pharmacy_transactions',
    txField:      'pharmacyId',
    tab:          'pharmacy-partners',
    prefix:       'pp',
    cols:         8,
    navBadge:     'nav-pharmacy-partners-count',
    extraFilterId:'pp-delivery-filter',
    docSlots: {
      pharmacy_license:        'Drug Licence Forms',
      pharmacist_registration: 'Pharmacist Details',
      trade_license:           'Trade Licence',
      gst_certificate:         'GST Certificate',
    },
    nameOf: p => p.name || 'Unnamed pharmacy',
    subOf:  p => p.address || p.email || '—',
    extraValues: null, // delivery filter is a fixed yes/no list in the markup
    extraMatch:  (p, v) => v === 'yes' ? p.deliveryAvailable === true : p.deliveryAvailable !== true,
    searchMatch: (p, q) =>
      (p.name || '').toLowerCase().includes(q) ||
      (p.licenseNumber || '').toLowerCase().includes(q) ||
      (p.phone || '').toLowerCase().includes(q) ||
      (p.email || '').toLowerCase().includes(q),
  },
  // Medical-equipment vendors: self-register in the partner app, are approved
  // here, then run their own menu (equipment_profiles/{uid}/items) that the
  // patient app browses vendor-by-vendor. Same profile shape as pharmacy, so it
  // reuses the generic pharmacy row/detail rendering below.
  equipment: {
    label:        'Equipment Vendor',
    collection:   'equipment_profiles',
    txCollection: 'equipment_transactions',
    txField:      'vendorId',
    tab:          'equipment-partners',
    prefix:       'ep',
    cols:         8,
    navBadge:     'nav-equipment-partners-count',
    extraFilterId:'ep-delivery-filter',
    // Keys must stay identical to `PartnerDocumentType.equipment` in
    // partner_document_models.dart (and the `equipment_documents/{uid}/...`
    // Storage path).
    docSlots: {
      pharmacy_license:        'Drug Licence Forms',
      pharmacist_registration: 'Pharmacist Details',
      trade_license:           'Trade Licence',
      gst_certificate:         'GST Certificate',
    },
    nameOf: p => p.name || 'Unnamed vendor',
    subOf:  p => p.address || p.email || '—',
    extraValues: null, // delivery filter is a fixed yes/no list in the markup
    extraMatch:  (p, v) => v === 'yes' ? p.deliveryAvailable === true : p.deliveryAvailable !== true,
    searchMatch: (p, q) =>
      (p.name || '').toLowerCase().includes(q) ||
      (p.licenseNumber || '').toLowerCase().includes(q) ||
      (p.phone || '').toLowerCase().includes(q) ||
      (p.email || '').toLowerCase().includes(q) ||
      (p.categoriesOffered || []).join(' ').toLowerCase().includes(q),
  },
  // Lab partners were missing from this panel entirely (the earlier partner
  // onboarding task covered ambulance/caregiver/pharmacy only). Document
  // verification is admin-only, so without this tab a lab could upload
  // documents that nobody could ever verify. Same generic shape as the
  // pharmacy entry — the two profile schemas are near-identical.
  lab: {
    label:        'Lab Partner',
    collection:   'lab_profiles',
    txCollection: 'lab_transactions',
    txField:      'labId',
    tab:          'lab-partners',
    prefix:       'lp',
    cols:         8,
    navBadge:     'nav-lab-partners-count',
    extraFilterId:'lp-service-filter',
    docSlots: {
      lab_license:              'Lab Licence',
      maridi_certificate:       'Maridi Certificate (Waste Disposal)',
      lab_technician_details:   'Lab Technician Details',
      pathologist_registration: 'Biochemist / Pathologist / Microbiologist Details',
      trade_license:            'Trade Licence (optional)',
      gst_certificate:          'GST Certificate',
    },
    nameOf: p => p.name || 'Unnamed lab',
    subOf:  p => p.address || p.email || '—',
    extraValues: list => [...new Set([].concat(...list.map(p => p.servicesOffered || [])).filter(Boolean))].sort(),
    extraMatch:  (p, v) => (p.servicesOffered || []).includes(v),
    searchMatch: (p, q) =>
      (p.name || '').toLowerCase().includes(q) ||
      (p.licenseNumber || '').toLowerCase().includes(q) ||
      (p.phone || '').toLowerCase().includes(q) ||
      (p.email || '').toLowerCase().includes(q) ||
      (p.servicesOffered || []).join(' ').toLowerCase().includes(q),
  },
  // Physiotherapy/counselling/nutrition partners had NO admin approval UI at
  // all before this — they could register but never reach `status: 'active'`
  // short of hand-editing Firestore. Physiotherapy, Counselling, and Nutrition
  // are all roles that interact directly with patients, so each needs ID +
  // qualification proof before approval — see each one's own `docSlots`
  // below (the `allDocsVerified` check below reads this generically, so any
  // role can still be left at `docSlots: {}` if it genuinely needs no
  // verification).
  physiotherapy: {
    label:        'Physiotherapist Partner',
    collection:   'physiotherapist_profiles',
    txCollection: 'physio_transactions',
    txField:      'physiotherapistId',
    tab:          'physio-partners',
    prefix:       'phy',
    cols:         8,
    navBadge:     'nav-physio-partners-count',
    extraFilterId:'phy-specialty-filter',
    // Keys must stay identical to `PartnerDocumentType.physiotherapist` in
    // partner_document_models.dart — they are also the
    // `physiotherapist_documents/{uid}/{docType}.{ext}` Storage path segment
    // and the `documents.{docType}` field on `physiotherapist_profiles`.
    docSlots: {
      ug_certificate:        'UG Degree',
      pg_certificate:        'PG Degree (optional)',
      renewal_certificate:   'Renewal Certificate',
      registration_state:    'Registration - State',
      registration_national: 'Registration - National',
      other_certificate:     'Others (optional)',
    },
    nameOf: p => p.name || 'Unnamed partner',
    subOf:  p => (p.specialties || []).join(', ') || p.city || '—',
    extraValues: list => [...new Set([].concat(...list.map(p => p.specialties || [])).filter(Boolean))].sort(),
    extraMatch:  (p, v) => (p.specialties || []).includes(v),
    searchMatch: (p, q) =>
      (p.name || '').toLowerCase().includes(q) ||
      (p.specialties || []).join(' ').toLowerCase().includes(q) ||
      (p.certifications || []).join(' ').toLowerCase().includes(q) ||
      (p.city || '').toLowerCase().includes(q),
  },
  counselling: {
    label:        'Counsellor Partner',
    collection:   'counsellor_profiles',
    txCollection: 'counselling_transactions',
    txField:      'counsellorId',
    tab:          'counselling-partners',
    prefix:       'cns',
    cols:         6,
    navBadge:     'nav-counselling-partners-count',
    extraFilterId:'cns-specialty-filter',
    // Matches `PartnerDocumentType.counsellor` in mednu_doctor's
    // partner_document_models.dart — keys must stay identical since they are
    // also the `counsellor_documents/{uid}/{docType}.{ext}` Storage path
    // segment and the `documents.{docType}` field on `counsellor_profiles`.
    docSlots: {
      counsellor_id: 'Government ID Proof',
      certificates:  'Certifications / Qualifications',
    },
    nameOf: p => p.name || 'Unnamed partner',
    subOf:  p => (p.specialties || []).join(', ') || '—',
    extraValues: list => [...new Set([].concat(...list.map(p => p.specialties || [])).filter(Boolean))].sort(),
    extraMatch:  (p, v) => (p.specialties || []).includes(v),
    searchMatch: (p, q) =>
      (p.name || '').toLowerCase().includes(q) ||
      (p.specialties || []).join(' ').toLowerCase().includes(q) ||
      (p.certifications || []).join(' ').toLowerCase().includes(q),
  },
  // No earnings ledger exists for nutrition (a nutritionist is booked
  // directly by the patient rather than claimed from an unclaimed pool, so
  // there's no Cloud-Function-written transaction collection to read) —
  // txCollection stays null and the earnings card/refresh is omitted for
  // this role rather than pointed at a collection that doesn't exist.
  nutrition: {
    label:        'Dietician Partner',
    collection:   'nutritionist_profiles',
    txCollection: null,
    txField:      null,
    tab:          'nutrition-partners',
    prefix:       'nut',
    cols:         8,
    navBadge:     'nav-nutrition-partners-count',
    extraFilterId:'nut-specialization-filter',
    // Keys must stay identical to `PartnerDocumentType.nutritionist` in
    // partner_document_models.dart — they are also the
    // `nutritionist_documents/{uid}/{docType}.{ext}` Storage path segment
    // and the `documents.{docType}` field on `nutritionist_profiles`.
    docSlots: {
      ug_certificate:           'UG Degree',
      pg_certificate:           'PG Degree (optional)',
      registration_certificate: 'Registration Certificate',
      other_certificate:        'Others (optional)',
    },
    nameOf: p => p.name || 'Unnamed partner',
    subOf:  p => p.specialization || p.qualification || '—',
    extraValues: list => [...new Set(list.map(p => p.specialization).filter(Boolean))].sort(),
    extraMatch:  (p, v) => (p.specialization || '') === v,
    searchMatch: (p, q) =>
      (p.name || '').toLowerCase().includes(q) ||
      (p.qualification || '').toLowerCase().includes(q) ||
      (p.specialization || '').toLowerCase().includes(q) ||
      (p.city || '').toLowerCase().includes(q),
  },
  // A hospital billing-desk login has no earnings ledger — it exists only to
  // read `hospital_bill_payments` for the `hospitalId` it's linked to, so
  // patients/staff at the desk can confirm a payment landed. Because that
  // exposes a real hospital's payment records, the applicant must prove the
  // hospital is registered and that they're authorised to act for it before
  // approval. See firestore.rules' hospital_profiles + isHospitalPartner().
  hospital: {
    label:        'Hospital Partner',
    collection:   'hospital_profiles',
    txCollection: null,
    txField:      null,
    tab:          'hospital-partners',
    prefix:       'hp',
    cols:         6,
    navBadge:     'nav-hospital-partners-count',
    extraFilterId:null,
    // Keys must stay identical to `PartnerDocumentType.hospital` in
    // partner_document_models.dart — they are also the
    // `hospital_documents/{uid}/{docType}.{ext}` Storage path segment and
    // the `documents.{docType}` field on `hospital_profiles`.
    docSlots: {
      dmho_license:          'DM&HO Licence',
      fire_certificate:      'Fire Certificate',
      maridi_certificate:    'Maridi Certificate (Waste Disposal)',
      gvmc_certificate:      'GVMC Certificate',
      pollution_certificate: 'Pollution Certificate',
      trade_license:         'Trade Licence',
      gst_certificate:       'GST Certificate',
      hospital_resume:       'Hospital Resume (optional)',
    },
    nameOf: p => p.hospitalName || p.contactName || 'Unnamed partner',
    subOf:  p => p.contactName || '—',
    searchMatch: (p, q) =>
      (p.hospitalName || '').toLowerCase().includes(q) ||
      (p.contactName || '').toLowerCase().includes(q) ||
      (p.phone || '').toLowerCase().includes(q),
  },
};

// Optional document slots per profile collection — shown to admin but never
// block approval. Keep in sync with `optional: true` entries in
// mednu_doctor/lib/shared_core/documents/partner_document_models.dart.
const PARTNER_OPTIONAL_DOCS = {
  caregiver_profiles:       ['resume'],
  lab_profiles:             ['trade_license'],
  physiotherapist_profiles: ['pg_certificate', 'other_certificate'],
  nutritionist_profiles:    ['pg_certificate', 'other_certificate'],
  hospital_profiles:        ['hospital_resume'],
};

// A Care Assistant shares `caregiver_profiles` with nurses but only submits an ID.
function partnerDocSlots(cfg, p) {
  if (cfg.collection === 'caregiver_profiles' && p && p.serviceType === 'care_assistant') {
    return { caregiver_id: 'Government ID Proof' };
  }
  return cfg.docSlots;
}

function partnerRequiredSlotKeys(cfg, p) {
  const optional = PARTNER_OPTIONAL_DOCS[cfg.collection] || [];
  return Object.keys(partnerDocSlots(cfg, p))
    .filter(k => !optional.includes(k) && !k.startsWith('other_doc_'));
}

// Partner-added optional "Other documents" (keys other_doc_1..5, each with a
// partner-typed `label`). Never part of the required checklist / roll-up.
function partnerOtherDocKeys(docs) {
  return Object.keys(docs || {})
    .filter(k => /^other_doc_[1-5]$/.test(k) && hasDocFile(docs[k]))
    .sort();
}

const _partnerData      = { ambulance: [], caregiver: [], pharmacy: [], equipment: [], lab: [], physiotherapy: [], counselling: [], nutrition: [], hospital: [] };
const _partnerListeners = { ambulance: null, caregiver: null, pharmacy: null, equipment: null, lab: null, physiotherapy: null, counselling: null, nutrition: null, hospital: null };

function partnerStatusOf(p) {
  const s = (p.status || 'pending').toLowerCase();
  return ['active', 'pending', 'suspended'].includes(s) ? s : 'pending';
}

function partnerRatingCell(p) {
  return (p.totalReviews > 0 && p.rating > 0)
    ? `★ ${escHtml(Number(p.rating).toFixed(1))} <span style="font-size:11px;color:#9E9E9E;">(${escHtml(String(p.totalReviews))})</span>`
    : '<span style="color:#BDBDBD;font-size:12px;">No reviews</span>';
}

// ── Hospital OP appointments + bill payments — realtime, cross-hospital ─────
// Unlike every other vertical (lab/pharmacy/caregiver/physio/counselling/
// nutrition all get a live admin view via PARTNER_ROLES + the generic
// service_requests listener above), hospital_appointments and
// hospital_bill_payments had NO admin-facing listener at all — admin could
// only see either collection by logging into a specific hospital's own
// mednu_doctor billing-desk account. These two listeners close that gap on
// the existing "Hospital Partners" tab (see index.html) rather than a new
// tab, since that's already where admin manages this vertical.
let _hospApptUnsubscribe = null;
let _hospBillUnsubscribe = null;

function initHospitalActivityListeners() {
  if (_hospApptUnsubscribe) _hospApptUnsubscribe();
  if (_hospBillUnsubscribe) _hospBillUnsubscribe();

  _hospApptUnsubscribe = db.collection('hospital_appointments')
    .orderBy('createdAt', 'desc')
    .limit(200)
    .onSnapshot(snap => {
      const rows = [];
      snap.forEach(doc => rows.push({ id: doc.id, ...doc.data() }));
      renderHospitalAppointmentsTable(rows);
    }, err => console.error('Hospital appointments listener error:', err));

  _hospBillUnsubscribe = db.collection('hospital_bill_payments')
    .orderBy('createdAt', 'desc')
    .limit(200)
    .onSnapshot(snap => {
      const rows = [];
      snap.forEach(doc => rows.push({ id: doc.id, ...doc.data() }));
      renderHospitalBillPaymentsTable(rows);
    }, err => console.error('Hospital bill payments listener error:', err));
}

// statusPillClass() only knows the generic service_requests vocabulary —
// map this vertical's own statuses onto the closest equivalent so the same
// CSS pill colors apply (booked~pending, checked_in~accepted/in-progress,
// no_show~rejected — a bad outcome, same visual weight as a rejection).
const _HOSP_APPT_TO_GENERIC_STATUS = {
  booked: 'pending', checked_in: 'accepted', completed: 'completed',
  no_show: 'rejected', cancelled: 'cancelled',
};

function renderHospitalAppointmentsTable(rows) {
  const tbody = document.getElementById('hosp-appt-tbody');
  const label = document.getElementById('hosp-appt-count-label');
  if (label) label.textContent = `${rows.length} appointment${rows.length !== 1 ? 's' : ''}`;
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="loading">No OP appointments yet</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(a => {
    const status = a.status || 'booked';
    const pillClass = statusPillClass(_HOSP_APPT_TO_GENERIC_STATUS[status] || 'pending');
    return `<tr>
      <td>${escHtml(a.patientName || '—')}</td>
      <td>${escHtml(a.hospitalName || '—')}</td>
      <td>${escHtml(a.date || '—')} ${escHtml(a.time || '')}</td>
      <td>${escHtml(a.opToken || '—')}</td>
      <td><span class="pill pill-${pillClass}">${escHtml(capitalize(status.replace('_', ' ')))}</span></td>
      <td>₹${escHtml(String(a.fee ?? '—'))}</td>
    </tr>`;
  }).join('');
}

function renderHospitalBillPaymentsTable(rows) {
  const tbody = document.getElementById('hosp-bill-tbody');
  const label = document.getElementById('hosp-bill-count-label');
  if (label) label.textContent = `${rows.length} payment${rows.length !== 1 ? 's' : ''}`;
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="loading">No bill payments yet</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(p => {
    const verified = p.hospitalVerified === true;
    const received = p.createdAt ? formatDate(p.createdAt) : '—';
    return `<tr>
      <td>${escHtml(p.patientName || p.patientId || '—')}</td>
      <td>${escHtml(p.hospitalName || '—')}</td>
      <td>₹${escHtml(String(p.billAmount ?? '—'))}</td>
      <td>₹${escHtml(String(p.finalAmount ?? p.billAmount ?? '—'))}</td>
      <td><span class="pill pill-${verified ? 'completed' : 'pending'}">${verified ? 'Verified' : 'Pending'}</span></td>
      <td style="font-size:12px;color:var(--text-secondary);">${received}</td>
    </tr>`;
  }).join('');
}

// ── Realtime listeners ───────────────────────────────────────────────────────
function initPartnerListeners() {
  startPlatformFeeCfgListener();
  Object.keys(PARTNER_ROLES).forEach(role => {
    const cfg = PARTNER_ROLES[role];
    if (_partnerListeners[role]) _partnerListeners[role]();
    // No orderBy: a doc written before `createdAt` existed would be dropped by
    // an orderBy clause, so sorting happens client-side instead.
    _partnerListeners[role] = db.collection(cfg.collection).onSnapshot(snap => {
      _partnerData[role] = snap.docs
        .map(doc => ({ id: doc.id, ...doc.data() }))
        .sort((a, b) => {
          const av = a.createdAt && a.createdAt.toDate ? a.createdAt.toDate().getTime() : 0;
          const bv = b.createdAt && b.createdAt.toDate ? b.createdAt.toDate().getTime() : 0;
          return bv - av;
        });
      _syncPartnerExtraFilter(role);
      _updatePartnerStats(role);
      filterPartnerTable(role);
      renderCombinedPendingList();
    }, err => console.error('[' + cfg.collection + '] listener:', err));
  });
}

function _syncPartnerExtraFilter(role) {
  const cfg = PARTNER_ROLES[role];
  if (!cfg.extraValues) return;
  const sel = document.getElementById(cfg.extraFilterId);
  if (!sel) return;
  const values   = cfg.extraValues(_partnerData[role]);
  const current  = sel.value;
  const allLabel = sel.options[0] ? sel.options[0].textContent : 'All';
  sel.innerHTML = `<option value="all">${escHtml(allLabel)}</option>` +
    values.map(v => `<option value="${escHtml(v)}">${escHtml(v)}</option>`).join('');
  if (values.includes(current)) sel.value = current;
}

// Overview "sec-metrics-strip" tiles fed by partner collections — only
// lab/pharmacy partners have a tile there (ambulance/caregiver partners are
// counted from their patient-facing catalogs instead, see loadAmbulances()
// and initCaregiversListener()).
const PARTNER_OVERVIEW_SEC_ID = { lab: 'sec-labs', pharmacy: 'sec-pharmacies' };

function _updatePartnerStats(role) {
  const cfg  = PARTNER_ROLES[role];
  const list = _partnerData[role];
  const set  = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  const pending      = list.filter(p => partnerStatusOf(p) === 'pending').length;
  const pendingEdits = list.filter(p => p.hasPendingChanges).length;
  const activeCount  = list.filter(p => partnerStatusOf(p) === 'active').length;
  set(cfg.prefix + '-count-total',   list.length);
  set(cfg.prefix + '-count-pending', pending);
  set(cfg.prefix + '-count-active',  activeCount);
  const badge = document.getElementById(cfg.navBadge);
  if (badge) {
    // Nav badge covers both "needs a look" states — new registrations AND
    // active partners with a profile edit awaiting approval.
    // ...and rejected partners who asked for a re-review.
    const resubmitted = list.filter(p => partnerStatusOf(p) === 'suspended' && p.resubmittedAt).length;
    const needsReview = pending + pendingEdits + resubmitted;
    badge.textContent = needsReview;
    badge.style.display = needsReview > 0 ? 'inline-flex' : 'none';
  }
  if (PARTNER_OVERVIEW_SEC_ID[role]) setText(PARTNER_OVERVIEW_SEC_ID[role], activeCount);
}

// ── Filtering ────────────────────────────────────────────────────────────────
let _caregiverKind = null; // 'nurse' | 'care_assistant' | null (= both)
function filterPartnerTable(role) {
  const cfg    = PARTNER_ROLES[role];
  const q      = (document.getElementById(cfg.prefix + '-search')?.value || '').trim().toLowerCase();
  _ensureResubmitFilterOption(cfg.prefix + '-status-filter');
  const status = document.getElementById(cfg.prefix + '-status-filter')?.value || 'all';
  const extra  = document.getElementById(cfg.extraFilterId)?.value || 'all';

  let list = _partnerData[role];
  if (status === 'resubmitted') list = list.filter(p => p.resubmittedAt && partnerStatusOf(p) !== 'active');
  else if (status !== 'all') list = list.filter(p => partnerStatusOf(p) === status);
  if (extra  !== 'all') list = list.filter(p => cfg.extraMatch(p, extra));
  if (q)                list = list.filter(p => cfg.searchMatch(p, q));
  // Nurses and Care Assistants share caregiver_profiles (told apart by
  // serviceType) and have separate Main entries — see setCaregiverKind().
  if (role === 'caregiver' && _caregiverKind) {
    list = list.filter(p => (p.serviceType === 'care_assistant') === (_caregiverKind === 'care_assistant'));
  }
  list = sortedBy(list, 'partner-' + role, {
    name: p => (cfg.nameOf(p) || '').toLowerCase(),
    status: p => partnerStatusOf(p),
  });
  renderPartnerTable(role, list);
}

const filterAmbulancePartners   = debounce(() => filterPartnerTable('ambulance'), 180);
const filterCaregiverPartners   = debounce(() => filterPartnerTable('caregiver'), 180);
const filterPharmacyPartners    = debounce(() => filterPartnerTable('pharmacy'), 180);
const filterEquipmentPartners   = debounce(() => filterPartnerTable('equipment'), 180);
const filterLabPartners         = debounce(() => filterPartnerTable('lab'), 180);
const filterPhysioPartners      = debounce(() => filterPartnerTable('physiotherapy'), 180);
const filterCounsellingPartners = debounce(() => filterPartnerTable('counselling'), 180);
const filterNutritionPartners   = debounce(() => filterPartnerTable('nutrition'), 180);
const filterHospitalPartners    = debounce(() => filterPartnerTable('hospital'), 180);

// ── Table rendering ──────────────────────────────────────────────────────────
function partnerActionsCell(role, p) {
  const st = partnerStatusOf(p);
  const id = escHtml(p.id);
  let actions;
  if (st === 'pending') {
    // No direct Approve/Reject here — admin must open the modal (below) to
    // review the uploaded verification documents first; Approve/Reject live there.
    actions = '';
  } else if (st === 'active') {
    actions = `<button class="btn btn-reject" onclick="deactivatePartner('${role}','${id}', this)">Deactivate</button>`;
  } else {
    actions = `<button class="btn btn-approve" onclick="activatePartner('${role}','${id}', this)">Activate</button>`;
  }
  // An active partner with a submitted profile edit needs the same "open the
  // modal first" treatment as a pending registration — Approve/Reject for the
  // edit itself live inside showPartnerModal(), not here.
  const hasEdit = st === 'active' && p.hasPendingChanges;
  const hasResubmit = st !== 'active' && !!p.resubmittedAt;
  const viewLabel = (st === 'pending' || hasResubmit) ? 'Review' : (hasEdit ? 'Review Edit' : 'View');
  const viewClass = (hasEdit || hasResubmit) ? 'btn btn-approve' : 'btn btn-outline';
  return actions +
    `<button class="${viewClass}" style="margin-left:4px;" onclick="showPartnerModal('${role}','${id}')">${viewLabel}</button>`;
}

// ---- Bulk select / approve (pending + fully-verified partners only) ----
// A Set per role (8 tables coexist) rather than one flat Set. Eligibility
// mirrors approvePartner()'s own gate exactly (every required document
// verified; for hospital specifically, already linked to a catalog entry --
// bulk-approve has no per-row modal to pick one, so a not-yet-linked
// hospital login simply isn't bulk-approvable).
let _selectedPartnerIds = new Map();
function _partnerSelSet(role) {
  if (!_selectedPartnerIds.has(role)) _selectedPartnerIds.set(role, new Set());
  return _selectedPartnerIds.get(role);
}
function _partnerBulkEligible(role, p) {
  if (partnerStatusOf(p) !== 'pending') return false;
  const cfg = PARTNER_ROLES[role];
  const docs = (p && p.documents) || {};
  const vers = (p && p.documentVerification) || {};
  const slots = partnerRequiredSlotKeys(cfg, p);
  const allVerified = slots.length === 0 ||
    slots.every(k => _partnerDocStatus(docs[k] || null, vers[k] || null) === 'verified');
  if (!allVerified) return false;
  if (role === 'hospital' && !p.hospitalId) return false;
  return true;
}
function togglePartnerSelect(role, id, checked) {
  const set = _partnerSelSet(role);
  if (checked) set.add(id); else set.delete(id);
  updateBulkApprovePartnersButton(role);
}
function toggleSelectAllPartners(role, checked) {
  const set = _partnerSelSet(role);
  set.clear();
  if (checked) (_partnerData[role] || []).filter(p => _partnerBulkEligible(role, p)).forEach(p => set.add(p.id));
  filterPartnerTable(role);
}
function updateBulkApprovePartnersButton(role) {
  const cfg = PARTNER_ROLES[role];
  const btn = document.getElementById(cfg.prefix + '-bulk-approve-btn');
  const countEl = document.getElementById(cfg.prefix + '-selected-count');
  const size = _partnerSelSet(role).size;
  if (countEl) countEl.textContent = size;
  if (btn) btn.disabled = size === 0;
}
async function bulkApproveSelectedPartners(role) {
  if (!canApproveRegistrations()) { showToast('Only Directors can approve/reject partner registrations.'); return; }
  const cfg = PARTNER_ROLES[role];
  const set = _partnerSelSet(role);
  if (!set.size) return;
  const ids = Array.from(set);
  const btn = document.getElementById(cfg.prefix + '-bulk-approve-btn');
  if (btn) btn.disabled = true;
  try {
    const batch = db.batch();
    let count = 0;
    ids.forEach(id => {
      const p = (_partnerData[role] || []).find(x => x.id === id);
      if (!p || !_partnerBulkEligible(role, p)) return; // defensive re-check, state could be stale
      const payload = {
        status: 'active',
        approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: auth.currentUser?.email || 'admin',
        resubmittedAt: null,
        resubmitNote: null,
      };
      if (role === 'hospital') { payload.hospitalId = p.hospitalId; payload.hospitalName = p.hospitalName || ''; }
      batch.update(db.collection(cfg.collection).doc(id), payload);
      count++;
    });
    if (count === 0) { showToast('None of the selected are still eligible to approve.'); if (btn) btn.disabled = false; return; }
    await batch.commit();
    showToast(`${count} ${cfg.label.toLowerCase()}${count !== 1 ? 's' : ''} approved ✓`);
    set.clear();
    updateBulkApprovePartnersButton(role);
  } catch (err) {
    showToast('Bulk approve failed: ' + err.message);
    if (btn) btn.disabled = false;
  }
}

function renderPartnerTable(role, list) {
  const cfg   = PARTNER_ROLES[role];
  const tbody = document.getElementById(cfg.prefix + '-tbody');
  if (!tbody) return;
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="${cfg.cols}" class="loading">No ${escHtml(cfg.label.toLowerCase())}s found</td></tr>`;
    return;
  }
  const pageKey = 'partner-' + role;
  tbody.innerHTML = list.slice(0, pageShown(pageKey)).map(p => {
    const st     = partnerStatusOf(p);
    const name   = cfg.nameOf(p);
    const color  = randomAvatarColor(name);
    const avatar = `<div class="doc-avatar" style="background:${escHtml(color.bg)};color:${escHtml(color.fg)};">${escHtml(getInitials(name))}</div>`;
    const statusCell = `<td><span class="pill pill-${escHtml(st)}">${escHtml(capitalize(st))}</span>${
      p.hasPendingChanges ? ' <span class="pill pill-pending" title="Partner submitted a profile edit awaiting approval">Edit pending</span>' : ''
    }${resubmitBadgeHtml(p)}</td>`;
    const actions    = `<td>${partnerActionsCell(role, p)}</td>`;
    const eligible   = _partnerBulkEligible(role, p);
    const checkboxCell = `<td><input type="checkbox" ${eligible ? '' : 'disabled'} ${_partnerSelSet(role).has(p.id) ? 'checked' : ''} onchange="togglePartnerSelect('${role}','${escHtml(p.id)}', this.checked)" aria-label="Select ${escHtml(name)}" /></td>`;

    if (role === 'ambulance') {
      return `<tr>
        ${checkboxCell}
        <td><div class="user-cell">${avatar}
          <div><div class="user-name">${escHtml(p.driverName || '—')}</div>
          <div class="user-sub">${escHtml(p.driverLicense || '')}</div></div></div></td>
        <td>${escHtml(p.plateNumber || '—')}</td>
        <td><span class="svc-type-badge" style="background:#e3f2fd;color:#1565c0;">${escHtml(p.vehicleType || '—')}</span></td>
        <td>${escHtml(p.driverPhone || '—')}</td>
        <td>${escHtml(String(p.totalTrips || 0))}</td>
        <td>${partnerRatingCell(p)}</td>
        ${statusCell}${actions}
      </tr>`;
    }
    if (role === 'caregiver') {
      const specs = (p.specialties || []).slice(0, 3)
        .map(s => `<span class="svc-type-badge" style="background:#f3e5f5;color:#6a1b9a;">${escHtml(s)}</span>`).join(' ');
      const listedAs = p.serviceType === 'care_assistant'
        ? `<span class="svc-type-badge" style="background:#EFE1EC;color:#522546;">Care Assistant</span>`
        : `<span class="svc-type-badge" style="background:#EFE1EC;color:#522546;">Nurse</span>`;
      return `<tr>
        ${checkboxCell}
        <td><div class="user-cell">${avatar}
          <div><div class="user-name">${escHtml(p.name || '—')}</div>
          <div class="user-sub">${escHtml(p.experienceYears ? p.experienceYears + ' yrs experience' : '')}</div></div></div></td>
        <td>${listedAs} ${specs}</td>
        <td>${p.hourlyRate ? escHtml(formatCurrency(p.hourlyRate)) + '/hr' : '—'}</td>
        <td>${escHtml(String(p.totalVisits || 0))}</td>
        <td>${partnerRatingCell(p)}</td>
        ${statusCell}${actions}
      </tr>`;
    }
    if (role === 'lab') {
      const svcs = (p.servicesOffered || []).slice(0, 3)
        .map(s => `<span class="svc-type-badge" style="background:#e0f2f1;color:#00695c;">${escHtml(s)}</span>`).join(' ');
      return `<tr>
        ${checkboxCell}
        <td><div class="user-cell">${avatar}
          <div><div class="user-name">${escHtml(p.name || '—')}</div>
          <div class="user-sub">${escHtml(p.email || p.address || '')}</div></div></div></td>
        <td>${escHtml(p.licenseNumber || '—')}</td>
        <td>${escHtml(p.phone || '—')}</td>
        <td>${svcs || '—'}</td>
        <td>${partnerRatingCell(p)}</td>
        ${statusCell}${actions}
      </tr>`;
    }
    if (role === 'physiotherapy') {
      const specs = (p.specialties || []).slice(0, 3)
        .map(s => `<span class="svc-type-badge" style="background:#e8f5e9;color:#2e7d32;">${escHtml(s)}</span>`).join(' ');
      return `<tr>
        ${checkboxCell}
        <td><div class="user-cell">${avatar}
          <div><div class="user-name">${escHtml(p.name || '—')}</div>
          <div class="user-sub">${escHtml(p.city || '')}</div></div></div></td>
        <td>${specs || '—'}</td>
        <td>${p.hourlyRate ? escHtml(formatCurrency(p.hourlyRate)) + '/hr' : '—'}</td>
        <td>${escHtml(p.experienceYears ? p.experienceYears + ' yrs' : '—')}</td>
        <td>${partnerRatingCell(p)}</td>
        ${statusCell}${actions}
      </tr>`;
    }
    if (role === 'counselling') {
      const specs = (p.specialties || []).slice(0, 3)
        .map(s => `<span class="svc-type-badge" style="background:#ede7f6;color:#4527a0;">${escHtml(s)}</span>`).join(' ');
      return `<tr>
        ${checkboxCell}
        <td><div class="user-cell">${avatar}
          <div><div class="user-name">${escHtml(p.name || '—')}</div>
          <div class="user-sub">${escHtml(p.experienceYears ? p.experienceYears + ' yrs experience' : '')}</div></div></div></td>
        <td>${specs || '—'}</td>
        <td>${p.hourlyRate ? escHtml(formatCurrency(p.hourlyRate)) + '/hr' : '—'}</td>
        ${statusCell}${actions}
      </tr>`;
    }
    if (role === 'nutrition') {
      return `<tr>
        ${checkboxCell}
        <td><div class="user-cell">${avatar}
          <div><div class="user-name">${escHtml(p.name || '—')}</div>
          <div class="user-sub">${escHtml(p.qualification || '')}</div></div></div></td>
        <td>${escHtml(p.specialization || '—')}</td>
        <td>${p.consultationFee ? escHtml(formatCurrency(p.consultationFee)) : '—'}</td>
        <td>${escHtml(p.experienceYears ? p.experienceYears + ' yrs' : '—')}</td>
        <td>${partnerRatingCell(p)}</td>
        ${statusCell}${actions}
      </tr>`;
    }
    if (role === 'hospital') {
      return `<tr>
        ${checkboxCell}
        <td><div class="user-cell">${avatar}
          <div><div class="user-name">${escHtml(p.hospitalName || 'Not linked yet')}</div>
          <div class="user-sub">${escHtml(p.contactName || '')}</div></div></div></td>
        <td>${escHtml(p.phone || '—')}</td>
        <td>${p.hospitalId
              ? '<span class="pill pill-active">Linked</span>'
              : '<span class="pill pill-suspended">Not linked</span>'}</td>
        ${statusCell}${actions}
      </tr>`;
    }
    // pharmacy
    return `<tr>
      ${checkboxCell}
      <td><div class="user-cell">${avatar}
        <div><div class="user-name">${escHtml(p.name || '—')}</div>
        <div class="user-sub">${escHtml(p.email || p.address || '')}</div></div></div></td>
      <td>${escHtml(p.licenseNumber || '—')}</td>
      <td>${escHtml(p.phone || '—')}</td>
      <td>${p.deliveryAvailable
            ? '<span class="pill pill-active">Yes</span>'
            : '<span class="pill pill-inactive">No</span>'}</td>
      <td>${partnerRatingCell(p)}</td>
      ${statusCell}${actions}
    </tr>`;
  }).join('') + loadMoreRow(pageKey, list.length, cfg.cols, `filterPartnerTable('${role}');`);
  updateSortIcon(cfg.prefix + '-th-name-icon', pageKey, 'name');
  updateSortIcon(cfg.prefix + '-th-status-icon', pageKey, 'status');
}
function updateSortIcon(iconId, tableKey, key) {
  const el = document.getElementById(iconId);
  if (!el) return;
  const state = _sortState[tableKey];
  const active = state && state.key === key;
  el.className = 'ti ' + (!active ? 'ti-arrows-sort' : (state.dir === 'asc' ? 'ti-sort-ascending' : 'ti-sort-descending'));
  el.style.opacity = active ? '0.9' : '0.4';
}

// ── Status actions (approve / reject / activate / deactivate) ───────────────
function _setPartnerStatus(role, id, status, btn, successMsg) {
  if (!canApproveRegistrations()) { showToast('Only Directors can approve/reject partner registrations.'); return; }
  const cfg = PARTNER_ROLES[role];
  const original = btn ? btn.textContent : '';
  withCooldown('partner-' + role + '-' + id + '-' + status, async () => {
    if (btn) { btn.disabled = true; btn.textContent = '...'; }
    try {
      const payload = {
        status: status,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: auth.currentUser?.email || 'admin',
        // Any admin decision answers a partner's "Request re-review".
        resubmittedAt: null,
        resubmitNote: null,
      };
      if (status === 'active')    payload.approvedAt = firebase.firestore.FieldValue.serverTimestamp();
      if (status === 'suspended') payload.rejectedAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection(cfg.collection).doc(id).update(payload);
      showToast(successMsg);
      document.getElementById('partner-modal')?.remove();
    } catch (err) {
      console.error('_setPartnerStatus ' + cfg.collection + ':', err);
      if (btn) { btn.disabled = false; btn.textContent = original; }
      showToast('Failed to update ' + cfg.label.toLowerCase() + '. Please try again.');
    }
  });
}

function approvePartner(role, id, btn) {
  const cfg  = PARTNER_ROLES[role];
  const p    = _partnerData[role].find(x => x.id === id);
  const docs = (p && p.documents) || {};
  const vers = (p && p.documentVerification) || {};
  const slots = partnerRequiredSlotKeys(cfg, p);
  // A role with zero required doc slots has nothing to
  // verify, so it must not be treated the same as "verification incomplete"
  // — mirrors showPartnerModal's `allDocsVerified`. This used to read
  // `slots.length > 0 && ...`, which evaluated to `false` whenever a role had
  // zero slots — silently blocking Approve for exactly the roles
  // docSlots:{} was meant to exempt.
  const allVerified = slots.length === 0 ||
    slots.every(k => _partnerDocStatus(docs[k] || null, vers[k] || null) === 'verified');
  if (!allVerified) {
    showToast('Verify every required document before approving.');
    return;
  }
  _setPartnerStatus(role, id, 'active', btn, cfg.label + ' approved');
}
function activatePartner(role, id, btn) { _setPartnerStatus(role, id, 'active', btn, PARTNER_ROLES[role].label + ' activated'); }

// Hospital's Approve also assigns which `hospitals/{id}` catalog entry this
// login represents — the field a Director must confirm in the modal's
// "Link to Hospital Catalog Entry" select before Approve can proceed for
// this role. See PARTNER_ROLES.hospital / hospital_profiles in firestore.rules.
function approveHospitalPartner(id, btn) {
  if (!canApproveRegistrations()) { showToast('Only Directors can approve/reject partner registrations.'); return; }
  const select = document.getElementById('hp-link-select-' + id);
  const hospitalId = select ? select.value : '';
  if (!hospitalId) {
    showToast('Select which hospital this login represents before approving.');
    return;
  }
  // Same document gate as approvePartner() — this path used to skip it
  // because hospital had no docSlots.
  const cfg   = PARTNER_ROLES.hospital;
  const p     = (_partnerData.hospital || []).find(x => x.id === id);
  const docs  = (p && p.documents) || {};
  const vers  = (p && p.documentVerification) || {};
  const allVerified = partnerRequiredSlotKeys(cfg, p).every(k =>
    _partnerDocStatus(docs[k] || null, vers[k] || null) === 'verified');
  if (!allVerified) {
    showToast('Verify every required document before approving.');
    return;
  }
  const hospital = allHospitals.find(h => h.id === hospitalId);
  const original = btn ? btn.textContent : '';
  withCooldown('partner-hospital-' + id + '-active', async () => {
    if (btn) { btn.disabled = true; btn.textContent = '...'; }
    try {
      await db.collection('hospital_profiles').doc(id).update({
        hospitalId,
        hospitalName: hospital ? (hospital.name || '') : '',
        status: 'active',
        approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: auth.currentUser?.email || 'admin',
        resubmittedAt: null,
        resubmitNote: null,
      });
      showToast('Hospital partner approved ✓');
      document.getElementById('partner-modal')?.remove();
    } catch (err) {
      console.error('approveHospitalPartner:', err);
      if (btn) { btn.disabled = false; btn.textContent = original; }
      showToast('Failed to approve hospital partner. Please try again.');
    }
  });
}

async function deactivatePartner(role, id, btn) {
  if (!(await showConfirm('Deactivate this partner? They will lose access to new jobs until reactivated.'))) return;
  _setPartnerStatus(role, id, 'suspended', btn, PARTNER_ROLES[role].label + ' deactivated');
}

async function rejectPartner(role, id, btn) {
  if (!(await showConfirm('Reject this partner application?', {danger:true}))) return;
  _setPartnerStatus(role, id, 'suspended', btn, PARTNER_ROLES[role].label + ' rejected');
}

// ── Pending profile-edit review (post-approval self-edits) ─────────────────
// An active partner's own edit lands in `pendingChanges` instead of the live
// fields (see PendingProfileEditService in mednu_doctor + the self-write rule
// on each `{role}_profiles` collection). Approving merges those fields onto
// the live doc and clears the flag; rejecting just clears it, leaving the
// live profile untouched. Only a Director can write here at all (isDirector()
// has unconditional access in firestore.rules), matching every other
// partner-approval action on this panel.
async function approvePendingProfileEdit(role, id, btn) {
  if (!canApproveRegistrations()) { showToast('Only Directors can approve profile edits.'); return; }
  if (!(await showConfirm('Apply these changes to the live profile? Patients will see the updated details immediately.'))) return;
  const cfg = PARTNER_ROLES[role];
  const original = btn ? btn.textContent : '';
  withCooldown('partner-edit-' + role + '-' + id + '-approve', async () => {
    if (btn) { btn.disabled = true; btn.textContent = '...'; }
    try {
      const ref  = db.collection(cfg.collection).doc(id);
      const snap = await ref.get();
      const data = snap.exists ? (snap.data() || {}) : {};
      const changes = Object.assign({}, data.pendingChanges || {});
      // `availability` is a shared map (schedule, blockedSlots, ...): a pending
      // {availability:{clinicName,...}} must deep-merge via dotted paths so the
      // rest of the map is never overwritten.
      if (changes.availability && typeof changes.availability === 'object' && !Array.isArray(changes.availability)) {
        const av = changes.availability;
        delete changes.availability;
        Object.keys(av).forEach(k => { changes['availability.' + k] = av[k]; });
      }
      // `staffDetails` (lab technician / specialist / pharmacist typed details)
      // likewise merges one level down so an edit to one sub-map (e.g. only
      // the pharmacist) never wipes its siblings on the live doc.
      if (changes.staffDetails && typeof changes.staffDetails === 'object' && !Array.isArray(changes.staffDetails)) {
        const sd = changes.staffDetails;
        delete changes.staffDetails;
        Object.keys(sd).forEach(k => { changes['staffDetails.' + k] = sd[k]; });
      }
      // Partner-added "Other documents": a pending `documents` map is applied as
      // DOTTED PATHS and ONLY for keys other_doc_1..5 (anything else, e.g. an
      // attempt to replace a verified fixed document, is dropped), capped at 5
      // in total, so existing fixed documents can never be overwritten.
      if (changes.documents && typeof changes.documents === 'object' && !Array.isArray(changes.documents)) {
        const pd = changes.documents;
        delete changes.documents;
        const liveDocs = (data.documents && typeof data.documents === 'object') ? data.documents : {};
        let used = Object.keys(liveDocs).filter(k => /^other_doc_[1-5]$/.test(k) && hasDocFile(liveDocs[k])).length;
        for (const k of Object.keys(pd).sort()) {
          const m = pd[k];
          if (!/^other_doc_[1-5]$/.test(k) || !m || typeof m !== 'object' || !hasDocFile(m)) continue;
          const exists = hasDocFile(liveDocs[k]);
          if (!exists && used >= 5) continue;
          if (!exists) used++;
          // New entries carry no tokenised `url`; a legacy pending entry that
          // still has one keeps it until the migration rewrites it.
          changes['documents.' + k] = {
            ...(/^https?:\/\//i.test(String(m.url || '')) ? { url: String(m.url) } : {}),
            storagePath: String(m.storagePath || ''),
            fileName: String(m.fileName || ''),
            contentType: String(m.contentType || ''),
            sizeBytes: Number(m.sizeBytes) || 0,
            label: String(m.label || '').slice(0, 60),
            uploadedAt: firebase.firestore.FieldValue.serverTimestamp(),
          };
        }
      }
      await ref.update(Object.assign({}, changes, {
        pendingChanges:  {},
        hasPendingChanges: false,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: auth.currentUser?.email || 'admin',
      }));
      showToast('Profile changes approved ✓');
      document.getElementById('partner-modal')?.remove();
    } catch (err) {
      console.error('approvePendingProfileEdit:', err);
      if (btn) { btn.disabled = false; btn.textContent = original; }
      showToast('Failed to approve changes. Please try again.');
    }
  });
}

async function rejectPendingProfileEdit(role, id, btn) {
  if (!canApproveRegistrations()) { showToast('Only Directors can reject profile edits.'); return; }
  if (!(await showConfirm("Discard these pending changes? The partner's live profile will stay as it is.", {danger:true}))) return;
  const cfg = PARTNER_ROLES[role];
  const original = btn ? btn.textContent : '';
  withCooldown('partner-edit-' + role + '-' + id + '-reject', async () => {
    if (btn) { btn.disabled = true; btn.textContent = '...'; }
    try {
      // Pending "Other documents" were already uploaded to Storage by the
      // partner; best-effort delete (storage.rules lets admin delete partner
      // document files). Only other_doc paths under this partner's own folder.
      try {
        const rs = await db.collection(cfg.collection).doc(id).get();
        const pd = rs.exists && rs.data().pendingChanges && rs.data().pendingChanges.documents;
        if (pd && typeof pd === 'object') {
          for (const k of Object.keys(pd)) {
            const sp = pd[k] && pd[k].storagePath;
            if (/^other_doc_[1-5]$/.test(k) && typeof sp === 'string' &&
                sp.startsWith('/') === false && sp.includes('_documents/' + id + '/' + k + '.')) {
              try { await storage.ref(sp).delete(); } catch (_) {}
            }
          }
        }
      } catch (_) {}
      await db.collection(cfg.collection).doc(id).update({
        pendingChanges: {},
        hasPendingChanges: false,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: auth.currentUser?.email || 'admin',
      });
      showToast('Pending changes discarded');
      document.getElementById('partner-modal')?.remove();
    } catch (err) {
      console.error('rejectPendingProfileEdit:', err);
      if (btn) { btn.disabled = false; btn.textContent = original; }
      showToast('Failed to discard changes. Please try again.');
    }
  });
}

// ── Per-document verification ───────────────────────────────────────────────
// Replaces the old blanket `togglePartnerDocsVerified` checkbox: admin is the
// sole writer of `documentVerification.{docType}` (the partner app can only
// ever write `documents.{docType}` — `firestore.rules` blocks the owner from
// modifying `documentVerification`). The flat legacy `documentsVerified`
// boolean is recomputed in the same write so it stays meaningful.

/// Reads the live doc, sets one docType's verification, and recomputes the
/// roll-up boolean (true iff every canonical docType is verified).
async function _writePartnerDocVerification(role, id, docType, status, reason, btn) {
  const cfg      = PARTNER_ROLES[role];
  const original = btn ? btn.textContent : '';
  const key      = 'partner-doc-' + role + '-' + id + '-' + docType + '-' + status;

  withCooldown(key, async () => {
    if (btn) { btn.disabled = true; btn.textContent = '...'; }
    try {
      const ref  = db.collection(cfg.collection).doc(id);
      const snap = await ref.get();
      const data = snap.exists ? (snap.data() || {}) : {};

      const verification = Object.assign({}, data.documentVerification || {});
      verification[docType] = { status: status };

      // Roll-up: every canonical slot must be verified. The slot being written
      // right now is evaluated from `status`, the rest from stored data.
      // Other slots use the same freshness rule as _partnerDocStatus, so a
      // document re-uploaded after it was verified no longer counts.
      const allVerified = partnerRequiredSlotKeys(cfg, data).every(k =>
        k === docType ? status === 'verified'
                      : _partnerDocStatus((data.documents || {})[k] || null,
                                          (data.documentVerification || {})[k] || null) === 'verified');

      await ref.update({
        ['documentVerification.' + docType]: {
          status:     status,
          reason:     reason || null,
          verifiedAt: firebase.firestore.FieldValue.serverTimestamp(),
          verifiedBy: auth.currentUser?.email || 'admin',
        },
        documentsVerified: allVerified,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedBy: auth.currentUser?.email || 'admin',
      });

      showToast(status === 'verified'
        ? (cfg.docSlots[docType] || docType) + ' verified'
        : (cfg.docSlots[docType] || docType) + ' rejected');
      // Re-render the modal so the chips/roll-up reflect the write. The
      // realtime listener refreshes `_partnerData` first.
      setTimeout(() => {
        if (document.getElementById('partner-modal')) showPartnerModal(role, id);
      }, 600);
    } catch (err) {
      console.error('_writePartnerDocVerification:', err);
      if (btn) { btn.disabled = false; btn.textContent = original; }
      showToast('Could not update this document. Please try again.');
    }
  });
}

function verifyPartnerDocument(role, id, docType, btn) {
  _writePartnerDocVerification(role, id, docType, 'verified', null, btn);
}

function rejectPartnerDocument(role, id, docType, btn) {
  _showPartnerDocRejectDialog(role, id, docType);
}

/// Same shape as `_showRejectDialog` (specialization requests) — a reason box
/// rather than a bare `prompt()`, so the copy matches the rest of the panel.
function _showPartnerDocRejectDialog(role, id, docType) {
  const cfg = PARTNER_ROLES[role];
  document.getElementById('pdoc-reject-dialog')?.remove();
  const dialog = document.createElement('div');
  dialog.id = 'pdoc-reject-dialog';
  dialog.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:10001;display:flex;align-items:center;justify-content:center;padding:16px;';
  dialog.innerHTML = `
    <div style="background:#fff;border-radius:16px;width:100%;max-width:420px;padding:24px;">
      <h3 style="font-size:16px;font-weight:700;margin:0 0 6px;">Reject ${escHtml(cfg.docSlots[docType] || docType)}</h3>
      <p style="font-size:13px;color:#666;margin:0 0 16px;">Reason is optional but shown to the partner in their app.</p>
      <textarea id="pdoc-reject-reason" placeholder="e.g. Document is blurred, please re-upload..." rows="4"
        style="width:100%;padding:10px 12px;border:1px solid #e0e0e0;border-radius:10px;font-family:inherit;font-size:13px;resize:none;box-sizing:border-box;"></textarea>
      <div style="display:flex;gap:10px;margin-top:14px;">
        <button onclick="document.getElementById('pdoc-reject-dialog').remove()"
          style="flex:1;padding:11px;border:1px solid #e0e0e0;background:#fff;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;">Cancel</button>
        <button onclick="_submitPartnerDocReject('${role}',${escJsAttr(id)},${escJsAttr(docType)})"
          style="flex:1;padding:11px;background:#c62828;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">Reject Document</button>
      </div>
    </div>`;
  document.body.appendChild(dialog);
}

function _submitPartnerDocReject(role, id, docType) {
  const reason = (document.getElementById('pdoc-reject-reason')?.value || '').trim();
  document.getElementById('pdoc-reject-dialog')?.remove();
  _writePartnerDocVerification(role, id, docType, 'rejected', reason || null, null);
}

// ── Earnings (reads the immutable Cloud-Function-written ledgers) ───────────
function _isCreditedEarning(t) {
  return (!t.type || t.type === 'earning') && (!t.status || t.status === 'credited');
}

// The all-partner aggregate has to read the whole ledger (an all-time total
// cannot be computed from a .limit()ed slice), so switching in and out of a
// partner tab would otherwise re-read the entire *_transactions collection on
// every single tab click. Cache the rendered result briefly and de-dupe
// concurrent loads; the tab's Refresh button passes force=true to bypass it.
const _partnerEarnCache    = {};
const _partnerEarnInflight = {};
const _PARTNER_EARN_TTL_MS = 120000; // 2 minutes

function _applyPartnerEarnCache(role, cached) {
  const cfg = PARTNER_ROLES[role];
  const el      = document.getElementById(cfg.prefix + '-earnings-summary');
  const totalEl = document.getElementById(cfg.prefix + '-earnings-total');
  if (el)      el.innerHTML   = cached.html;
  if (totalEl) totalEl.textContent = cached.total;
}

async function loadPartnerEarnings(role, force) {
  const cached = _partnerEarnCache[role];
  if (!force && cached && (Date.now() - cached.at) < _PARTNER_EARN_TTL_MS) {
    _applyPartnerEarnCache(role, cached);
    return;
  }
  // A second call while the first is still in flight would double the reads.
  if (_partnerEarnInflight[role]) return _partnerEarnInflight[role];

  const p = _loadPartnerEarningsUncached(role);
  _partnerEarnInflight[role] = p;
  try { await p; } finally { delete _partnerEarnInflight[role]; }
}

async function _loadPartnerEarningsUncached(role) {
  const cfg = PARTNER_ROLES[role];
  const el  = document.getElementById(cfg.prefix + '-earnings-summary');
  if (el) el.innerHTML = '<div class="empty-state"><p>Loading earnings…</p></div>';
  try {
    const snap = await db.collection(cfg.txCollection).get();
    const txs  = snap.docs.map(d => d.data()).filter(_isCreditedEarning);

    const now          = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    let total = 0, thisMonth = 0;
    const byPartner = {};
    txs.forEach(t => {
      const amt = Number(t.amount) || 0;
      total += amt;
      const when = t.createdAt && t.createdAt.toDate ? t.createdAt.toDate() : null;
      if (when && when >= startOfMonth) thisMonth += amt;
      const pid = t[cfg.txField];
      if (pid) byPartner[pid] = (byPartner[pid] || 0) + amt;
    });

    const top = Object.entries(byPartner).sort((a, b) => b[1] - a[1])[0];
    let topLabel = '—';
    if (top) {
      const p = _partnerData[role].find(x => x.id === top[0]);
      topLabel = (p ? cfg.nameOf(p) : top[0]) + ' · ' + formatCurrency(top[1]);
    }
    const earners = Object.keys(byPartner).length;

    const html = [
      ['Total earnings (all time)', formatCurrency(total)],
      ['This month',                formatCurrency(thisMonth)],
      ['Top earner',                topLabel],
      ['Credited transactions',     txs.length.toLocaleString()],
      ['Earning partners',          earners.toLocaleString()],
      ['Average per partner',       formatCurrency(earners ? total / earners : 0)],
    ].map(([l, v]) => `
        <div class="partner-earn-item">
          <div class="pe-label">${escHtml(l)}</div>
          <div class="pe-value">${escHtml(String(v))}</div>
        </div>`).join('');

    _partnerEarnCache[role] = { at: Date.now(), html: html, total: formatCurrency(total) };
    // Re-resolve the nodes rather than reusing `el`: the admin may have
    // switched tabs while this read was in flight.
    _applyPartnerEarnCache(role, _partnerEarnCache[role]);
  } catch (err) {
    console.error('loadPartnerEarnings ' + cfg.txCollection + ':', err);
    if (el) el.innerHTML = `<div class="empty-state"><p style="color:var(--danger);">Could not load ${escHtml(cfg.txCollection)}.</p></div>`;
  }
}

// Wired to the per-tab "Refresh" buttons — always bypass the cache.
function loadAmbulancePartnerEarnings() { loadPartnerEarnings('ambulance', true); }
function loadCaregiverPartnerEarnings() { loadPartnerEarnings('caregiver', true); }
function loadPharmacyPartnerEarnings()  { loadPartnerEarnings('pharmacy',  true); }
function loadEquipmentPartnerEarnings() { loadPartnerEarnings('equipment', true); }
function loadLabPartnerEarnings()       { loadPartnerEarnings('lab',       true); }
function loadPhysioPartnerEarnings()       { loadPartnerEarnings('physiotherapy', true); }
function loadCounsellingPartnerEarnings()  { loadPartnerEarnings('counselling',   true); }
// No loadNutritionPartnerEarnings() — nutrition has no txCollection (see
// PARTNER_ROLES comment), and its admin tab has no Earnings Overview card.

async function _renderPartnerModalEarnings(role, id) {
  const cfg = PARTNER_ROLES[role];
  const box0 = document.getElementById('partner-modal-earnings');
  if (!box0) return;
  if (!cfg.txCollection) {
    box0.innerHTML = '<div style="font-size:12px;color:#aaa;font-style:italic;">Earnings ledger not tracked for this role yet.</div>';
    return;
  }
  try {
    const snap = await db.collection(cfg.txCollection).where(cfg.txField, '==', id).get();
    const txs = snap.docs.map(d => d.data()).filter(_isCreditedEarning)
      .sort((a, b) => {
        const av = a.createdAt && a.createdAt.toDate ? a.createdAt.toDate().getTime() : 0;
        const bv = b.createdAt && b.createdAt.toDate ? b.createdAt.toDate().getTime() : 0;
        return bv - av;
      });
    const box = document.getElementById('partner-modal-earnings');
    if (!box) return; // modal closed while loading

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    let total = 0, month = 0;
    txs.forEach(t => {
      const amt = Number(t.amount) || 0;
      total += amt;
      const when = t.createdAt && t.createdAt.toDate ? t.createdAt.toDate() : null;
      if (when && when >= startOfMonth) month += amt;
    });

    const rows = txs.slice(0, 5).map(t => `
      <tr>
        <td style="font-size:12px;">${escHtml(formatDate(t.createdAt))}</td>
        <td style="font-size:12px;">${escHtml(t.patientName || '—')}</td>
        <td style="font-size:12px;font-weight:700;">${escHtml(formatCurrency(Number(t.amount) || 0))}</td>
      </tr>`).join('');

    box.innerHTML = `
      <div class="partner-earn-grid" style="margin-bottom:10px;">
        <div class="partner-earn-item"><div class="pe-label">Total earned</div><div class="pe-value">${escHtml(formatCurrency(total))}</div></div>
        <div class="partner-earn-item"><div class="pe-label">This month</div><div class="pe-value">${escHtml(formatCurrency(month))}</div></div>
        <div class="partner-earn-item"><div class="pe-label">Transactions</div><div class="pe-value">${txs.length}</div></div>
      </div>
      ${txs.length ? `<div class="table-wrap"><table>
        <thead><tr><th>Date</th><th>Patient</th><th>Amount</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`
      : '<div style="font-size:12px;color:#aaa;font-style:italic;">No credited earnings yet.</div>'}`;
  } catch (err) {
    console.error('_renderPartnerModalEarnings:', err);
    const box = document.getElementById('partner-modal-earnings');
    if (box) box.innerHTML = '<div style="font-size:12px;color:var(--danger);">Could not load earnings ledger.</div>';
  }
}

// ── Auth uid ↔ role cross-reference (read-only; never writes users/{uid}.role)
async function _renderPartnerModalRole(uid) {
  if (!document.getElementById('partner-modal-role')) return;
  try {
    const doc = await db.collection('users').doc(uid).get();
    const box = document.getElementById('partner-modal-role');
    if (!box) return;
    if (!doc.exists) {
      box.innerHTML = '<span style="font-size:12px;color:#aaa;font-style:italic;">No users/{uid} document — partner-app-only account.</span>';
      return;
    }
    const u = doc.data();
    box.innerHTML =
      `<span style="font-size:13px;">Linked user role: <strong>${escHtml(u.role || 'not set')}</strong>` +
      `${u.email ? ' · ' + escHtml(u.email) : ''}</span>` +
      '<div style="font-size:11px;color:#aaa;margin-top:2px;">Read-only — role is managed outside the admin panel.</div>';
  } catch (err) {
    const box = document.getElementById('partner-modal-role');
    if (box) box.innerHTML = '<span style="font-size:12px;color:#aaa;font-style:italic;">Role lookup unavailable.</span>';
  }
}

// ── Detail modal ─────────────────────────────────────────────────────────────
const _DOC_STATUS_CHIPS = {
  verified:     { cls: 'pill pill-active',    label: 'Verified'       },
  rejected:     { cls: 'pill pill-suspended', label: 'Rejected'       },
  pending:      { cls: 'pill pill-pending',   label: 'Pending Review' },
  not_uploaded: { cls: 'pill pill-inactive',  label: 'Not Uploaded'   },
};

/// Effective status for one docType. A file with no verification entry — or
/// one stamped *before* the current file was uploaded (i.e. the partner
/// replaced the document) — reads as pending, with no write needed: admin
/// creates the `documentVerification` row when they hit Verify/Reject.
function _partnerDocStatus(doc, ver) {
  if (!hasDocFile(doc)) return 'not_uploaded';
  if (!ver || !ver.status) return 'pending';
  const upAt  = doc.uploadedAt && doc.uploadedAt.toDate ? doc.uploadedAt.toDate().getTime() : 0;
  const verAt = ver.verifiedAt && ver.verifiedAt.toDate ? ver.verifiedAt.toDate().getTime() : 0;
  if (upAt && verAt && upAt > verAt) return 'pending';
  return ['verified', 'rejected', 'pending'].includes(ver.status) ? ver.status : 'pending';
}

function showPartnerModal(role, id) {
  const cfg = PARTNER_ROLES[role];
  const p   = _partnerData[role].find(x => x.id === id);
  if (!p) return;
  document.getElementById('partner-modal')?.remove();

  const st   = partnerStatusOf(p);
  const name = cfg.nameOf(p);
  const pid  = escHtml(p.id);
  // `documents.{docType}` is written by the partner app on upload;
  // `documentVerification.{docType}` is written here (admin) only.
  const docs = p.documents || {};
  const vers = p.documentVerification || {};
  // Captured alongside the rendered HTML (not recomputed) so the Approve
  // gate below reads the exact same per-slot status the admin sees in this
  // modal — every required slot must be individually marked Verified.
  // Grandfathered partners (approved before the checklist changed) may hold
  // files under keys that are no longer in `docSlots` — list them as
  // "Other / legacy document" so they are never lost, and so an approved
  // partner is never shown a "missing documents" state.
  const _slotsNow = partnerDocSlots(cfg, p);
  const _legacySlots = {};
  Object.keys(docs).forEach(k => {
    if (!(k in _slotsNow) && !k.startsWith('other_doc_') && hasDocFile(docs[k])) {
      _legacySlots[k] = 'Other / legacy document (' + k.replace(/_/g, ' ') + ')';
    }
  });
  const _isActiveP = st === 'active';
  const docEntries = Object.entries(Object.assign({}, _slotsNow, _legacySlots)).map(([key, label]) => {
    const doc  = docs[key] || null;
    const ver  = vers[key] || null;
    const stat = _partnerDocStatus(doc, ver);
    const chip = _DOC_STATUS_CHIPS[stat];
    const isPdf = doc && doc.contentType === 'application/pdf';
    const reason = stat === 'rejected' && ver && ver.reason ? ver.reason : '';

    const html = `<div class="partner-doc-item">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
        <span style="font-size:12px;font-weight:700;color:var(--text-secondary);">${escHtml(label)}</span>
        <span class="${chip.cls}">${escHtml(chip.label)}</span>
      </div>
      ${hasDocFile(doc) ? `
        <div class="partner-doc-file">
          <span class="partner-doc-icon"><i class="ti ti-${isPdf ? 'file-type-pdf' : 'photo'}"></i></span>
          <div style="min-width:0;">
            <a ${docLinkAttrs(doc)}
               style="font-size:13px;font-weight:600;color:var(--primary,#880E4F);text-decoration:none;overflow-wrap:anywhere;">
              View / Download</a>
            <div style="font-size:11px;color:#888;">Uploaded ${escHtml(doc.uploadedAt ? formatDate(doc.uploadedAt) : '—')}</div>
          </div>
        </div>
        ${reason ? `<div style="font-size:11px;color:#c62828;margin-top:4px;overflow-wrap:anywhere;">Reason: ${escHtml(reason)}</div>` : ''}
        <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">
          <button class="btn btn-approve" onclick="verifyPartnerDocument('${role}','${pid}','${escHtml(key)}', this)">Verify</button>
          <button class="btn btn-reject" onclick="rejectPartnerDocument('${role}','${pid}','${escHtml(key)}', this)">Reject</button>
        </div>`
      : `<span style="font-size:12px;color:#aaa;font-style:italic;">${_isActiveP ? 'Not on file (approved before this checklist)' : 'Not uploaded yet'}</span>`}
    </div>`;
    return { key, stat, html };
  });
  // Partner-added optional "Other documents": titled by the partner, can be
  // verified/rejected individually but never gate Approve or the roll-up.
  const _otherKeys = partnerOtherDocKeys(docs);
  const otherDocHtml = _otherKeys.length ? `<div style="grid-column:1/-1;font-size:12px;font-weight:800;color:var(--text-secondary);margin-top:6px;">Other documents (optional)</div>` +
    _otherKeys.map(key => {
      const doc = docs[key];
      const ver = vers[key] || null;
      const stat = _partnerDocStatus(doc, ver);
      const chip = _DOC_STATUS_CHIPS[stat];
      const isPdf = doc.contentType === 'application/pdf';
      const reason = stat === 'rejected' && ver && ver.reason ? ver.reason : '';
      const title = String(doc.label || '').trim() || ('Other document ' + key.slice(-1));
      return `<div class="partner-doc-item">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
        <span style="font-size:12px;font-weight:700;color:var(--text-secondary);overflow-wrap:anywhere;">${escHtml(title)}</span>
        <span class="${chip.cls}">${escHtml(chip.label)}</span>
      </div>
      <div class="partner-doc-file">
        <span class="partner-doc-icon"><i class="ti ti-${isPdf ? 'file-type-pdf' : 'photo'}"></i></span>
        <div style="min-width:0;">
          <a ${docLinkAttrs(doc)}
             style="font-size:13px;font-weight:600;color:var(--primary,#880E4F);text-decoration:none;overflow-wrap:anywhere;">
            View / Download</a>
          <div style="font-size:11px;color:#888;">Uploaded ${escHtml(doc.uploadedAt ? formatDate(doc.uploadedAt) : '—')}</div>
        </div>
      </div>
      ${reason ? `<div style="font-size:11px;color:#c62828;margin-top:4px;overflow-wrap:anywhere;">Reason: ${escHtml(reason)}</div>` : ''}
      <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">
        <button class="btn btn-approve" onclick="verifyPartnerDocument('${role}','${pid}','${escHtml(key)}', this)">Verify</button>
        <button class="btn btn-reject" onclick="rejectPartnerDocument('${role}','${pid}','${escHtml(key)}', this)">Reject</button>
      </div>
    </div>`;
    }).join('') : '';
  const docHtml = docEntries.map(e => e.html).join('') + otherDocHtml;
  // A role with zero required doc slots (see
  // PARTNER_ROLES comment) has nothing to verify, so it must not be treated
  // the same as "verification incomplete"; only block Approve when there ARE
  // slots and not all of them are verified yet.
  const _optionalDocKeys = PARTNER_OPTIONAL_DOCS[cfg.collection] || [];
  const allDocsVerified = docEntries.length === 0 ||
    docEntries.every(e => _optionalDocKeys.includes(e.key) || (e.key in _legacySlots) || e.stat === 'verified');

  let fields;
  if (role === 'ambulance') {
    fields = [
      ['Plate Number',   p.plateNumber || '—'],
      ['Vehicle Type',   p.vehicleType || '—'],
      ['Driver Phone',   p.driverPhone || '—'],
      ['Driver Licence', p.driverLicense || '—'],
      ['Total Trips',    String(p.totalTrips || 0)],
      ['Equipment',      (p.equipment || []).join(', ') || '—'],
    ];
  } else if (role === 'caregiver') {
    fields = [
      ['Phone',          p.phone || '—'],
      ['Email',          p.email || '—'],
      ['Listed As',      p.serviceType === 'care_assistant' ? 'Care Assistant' : 'Nurse'],
      ...(p.serviceType === 'care_assistant' ? [
        ['Affiliation',    p.affiliationType === 'organisation' ? 'Organisation' : (p.affiliationType === 'freelancer' ? 'Freelancer' : '—')],
        ...(p.affiliationType === 'organisation' ? [
          ['Organisation',         (p.organisation && p.organisation.name) || '—'],
          ['Organisation Address', (p.organisation && p.organisation.address) || '—'],
          ['Organisation Contact', (p.organisation && p.organisation.phone) || '—'],
        ] : []),
      ] : []),
      ['Gender',         p.gender || '—'],
      ['Service Area',   p.city || '—'],
      ['Hourly Rate',    p.hourlyRate ? formatCurrency(p.hourlyRate) + '/hr' : '—'],
      ['Experience',     p.experienceYears ? p.experienceYears + ' yrs' : '—'],
      ['Specialties',    (p.specialties || []).join(', ') || '—'],
      ['Certifications', (p.certifications || []).join(', ') || '—'],
      ['Total Visits',   String(p.totalVisits || 0)],
      ['Verified',       p.isVerified ? 'Yes' : 'No'],
    ];
  } else if (role === 'lab') {
    fields = [
      ['Licence Number', p.licenseNumber || '—'],
      ['Phone',          p.phone || '—'],
      ['Email',          p.email || '—'],
      ['Address',        p.address || '—'],
      ['Services',       (p.servicesOffered || []).join(', ') || '—'],
      ['Verified',       p.isVerified ? 'Yes' : 'No'],
    ];
  } else if (role === 'physiotherapy') {
    fields = [
      ['Phone',          p.phone || '—'],
      ['Email',          p.email || '—'],
      ['Online Rate',    p.onlineRate ? formatCurrency(p.onlineRate) + '/session' : 'Not offered'],
      ['Home Visit Rate', p.homeRate ? formatCurrency(p.homeRate) + '/session' : 'Not offered'],
      ['In-Clinic Rate', p.clinicRate ? formatCurrency(p.clinicRate) + '/session' : 'Not offered'],
      ['Experience',     p.experienceYears ? p.experienceYears + ' yrs' : '—'],
      ['Specialties',    (p.specialties || []).join(', ') || '—'],
      ['Certifications', (p.certifications || []).join(', ') || '—'],
      ['City',           p.city || '—'],
      ['Languages',      (p.languages || []).join(', ') || '—'],
      ['Total Sessions', String(p.totalSessions || 0)],
      ['Verified',       p.isVerified ? 'Yes' : 'No'],
    ];
  } else if (role === 'counselling') {
    fields = [
      ['Hourly Rate',    p.hourlyRate ? formatCurrency(p.hourlyRate) + '/hr' : '—'],
      ['Experience',     p.experienceYears ? p.experienceYears + ' yrs' : '—'],
      ['Specialties',    (p.specialties || []).join(', ') || '—'],
      ['Certifications', (p.certifications || []).join(', ') || '—'],
      ['Total Sessions', String(p.totalSessions || 0)],
      ['Verified',       p.isVerified ? 'Yes' : 'No'],
    ];
  } else if (role === 'nutrition') {
    fields = [
      ['Phone',             p.phone || '—'],
      ['Email',             p.email || '—'],
      ['Qualification',    p.qualification || '—'],
      ['Specialization',   p.specialization || '—'],
      ['Experience',       p.experienceYears ? p.experienceYears + ' yrs' : '—'],
      ['Consultation Fee', p.consultationFee ? formatCurrency(p.consultationFee) : '—'],
      ['City',             p.city || '—'],
      ['Languages',        (p.languages || []).join(', ') || '—'],
      ['Bio',              p.bio || '—'],
      ['Verified',         p.isVerified ? 'Yes' : 'No'],
    ];
  } else if (role === 'hospital') {
    fields = [
      ['Contact Name',    p.contactName || '—'],
      ['Phone',           p.phone || '—'],
      ['Linked Hospital',  p.hospitalName || 'Not linked yet'],
    ];
  } else {
    fields = [
      ['Licence Number', p.licenseNumber || '—'],
      ['Phone',          p.phone || '—'],
      ['Email',          p.email || '—'],
      ['Address',        p.address || '—'],
      ['Delivery',       p.deliveryAvailable ? 'Available' : 'Not available'],
      ['Categories',     (p.categoriesOffered || []).join(', ') || '—'],
      ['Verified',       p.isVerified ? 'Yes' : 'No'],
    ];
  }
  fields.push(['Rating', (p.totalReviews > 0 && p.rating > 0)
    ? Number(p.rating).toFixed(1) + ' ★ (' + p.totalReviews + ')'
    : 'No reviews']);
  fields.push(['Registered', p.createdAt ? formatDate(p.createdAt) : '—']);
  { const pfOwn = partnerFeeAmountFor(p.id);
    if (pfOwn != null) fields.push(['Platform fee', '₹' + pfOwn + ' (partner-specific)']); }

  // Once a partner is active, a self-edit never touches the live fields
  // directly (firestore.rules only lets an active owner write `pendingChanges`
  // + a few operational fields) — it lands in `pendingChanges` instead, so
  // patients keep seeing the last-approved values until a Director reviews
  // it here. See PendingProfileEditService in mednu_doctor.
  let pendingEditHtml = '';
  const pendingChanges = p.pendingChanges || {};
  if (p.hasPendingChanges && Object.keys(pendingChanges).length > 0) {
    const fmtVal = v => {
      if (v === null || v === undefined || v === '') return '—';
      if (Array.isArray(v)) return v.length ? v.join(', ') : '—';
      if (typeof v === 'object') {
        // staffDetails sub-maps read as "Name · Reg. No. · Qualification".
        if (typeof v.name === 'string' || typeof v.registrationNo === 'string') {
          return [v.type, v.name, v.registrationNo ? 'Reg. ' + v.registrationNo : '', v.qualification]
            .filter(Boolean).join(' · ') || '—';
        }
        return JSON.stringify(v);
      }
      return String(v);
    };
    // Expand a nested `availability` change into one row per field (old value
    // = the live nested value) so the admin sees e.g. "Availability Clinic Name".
    const pendingEntries = [];
    Object.entries(pendingChanges).forEach(([key, newVal]) => {
      if (key === 'availability' && newVal && typeof newVal === 'object' && !Array.isArray(newVal)) {
        Object.entries(newVal).forEach(([k, v]) => pendingEntries.push(['availability ' + k, v, (p.availability || {})[k]]));
      } else if (key === 'staffDetails' && newVal && typeof newVal === 'object' && !Array.isArray(newVal)) {
        Object.entries(newVal).forEach(([k, v]) => pendingEntries.push(['staffDetails ' + k, v, (p.staffDetails || {})[k]]));
      } else if (key === 'documents') {
        // Rendered separately below as titled rows with a view link.
      } else {
        pendingEntries.push([key, newVal, p[key]]);
      }
    });
    const pendingDocRows = (pendingChanges.documents && typeof pendingChanges.documents === 'object')
      ? Object.keys(pendingChanges.documents).filter(k => /^other_doc_[1-5]$/.test(k)).sort().map(k => {
          const m = pendingChanges.documents[k] || {};
          const title = String(m.label || '').trim() || ('Other document ' + k.slice(-1));
          const isPdf = m.contentType === 'application/pdf';
          return `<div class="partner-doc-item" style="margin-bottom:8px;">
        <div style="font-size:11px;color:#aaa;font-weight:600;text-transform:uppercase;">New other document</div>
        <div style="font-size:13px;margin-top:2px;overflow-wrap:anywhere;">
          <span style="color:#2e7d32;font-weight:700;">${escHtml(title)}</span>
          <span style="color:#888;"> &middot; ${isPdf ? 'PDF' : 'Image'}</span>
          <a ${docLinkAttrs(m)} style="margin-left:8px;">View</a>
        </div>
      </div>`;
        }).join('')
      : '';
    const rows = pendingDocRows + pendingEntries.map(([key, newVal, oldVal]) => {
      const label = key.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase());
      return `<div class="partner-doc-item" style="margin-bottom:8px;">
        <div style="font-size:11px;color:#aaa;font-weight:600;text-transform:uppercase;">${escHtml(label)}</div>
        <div style="font-size:13px;margin-top:2px;overflow-wrap:anywhere;">
          <span style="color:#c62828;text-decoration:line-through;">${escHtml(fmtVal(oldVal))}</span>
          <i class="ti ti-arrow-right" style="margin:0 6px;color:#888;"></i>
          <span style="color:#2e7d32;font-weight:700;">${escHtml(fmtVal(newVal))}</span>
        </div>
      </div>`;
    }).join('');
    pendingEditHtml = `
      <div style="margin-bottom:20px;padding:16px;background:#fff8e1;border:1px solid #ffe082;border-radius:14px;">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
          <i class="ti ti-hourglass" style="color:#f9a825;"></i>
          <span style="font-size:14px;font-weight:700;">Pending Profile Edit — Awaiting Approval</span>
        </div>
        <div style="font-size:12px;color:#666;margin-bottom:12px;">
          The partner submitted these changes from their app. Patients still see the crossed-out
          value on the left until you approve — approving applies the new value immediately.
        </div>
        ${rows}
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;">
          <button onclick="approvePendingProfileEdit('${role}','${pid}', this)" style="flex:1;min-width:140px;padding:10px;background:#2e7d32;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">Approve Changes</button>
          <button onclick="rejectPendingProfileEdit('${role}','${pid}', this)" style="flex:1;min-width:140px;padding:10px;background:#c62828;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">Discard Changes</button>
        </div>
      </div>`;
  }

  // Typed "Details" the client's checklist asks for next to the Lab Technician /
  // Specialist / Pharmacist document slots (partner app writes `staffDetails`
  // at registration). Legacy partners registered before this have none: shown
  // as "Not provided", never blocking approval.
  let staffDetailsHtml = '';
  if (role === 'lab' || role === 'pharmacy' || role === 'equipment') {
    const sd = (p.staffDetails && typeof p.staffDetails === 'object') ? p.staffDetails : {};
    const staffGroups = role === 'lab'
      ? [['Lab Technician', sd.labTechnician, [['Full name', 'name'], ['Registration / licence no.', 'registrationNo'], ['Qualification', 'qualification']]],
         ['Biochemist / Pathologist / Microbiologist', sd.specialist, [['Specialist type', 'type'], ['Full name', 'name'], ['Registration no.', 'registrationNo']]]]
      : [['Pharmacist', sd.pharmacist, [['Full name', 'name'], ['Pharmacy-council registration no.', 'registrationNo']]]];
    staffDetailsHtml = `
      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:700;margin-bottom:8px;">Staff details</div>
        ${staffGroups.map(([title, obj, cols]) => {
          const o = (obj && typeof obj === 'object') ? obj : null;
          return `<div style="margin-bottom:10px;">
            <div style="font-size:12px;font-weight:700;color:#555;margin-bottom:6px;">${escHtml(title)}</div>
            ${o ? `<div class="partner-doc-grid">${cols.map(([l, k]) => `
              <div class="partner-doc-item">
                <div style="font-size:11px;color:#aaa;font-weight:600;text-transform:uppercase;">${escHtml(l)}</div>
                <div style="font-size:14px;font-weight:600;margin-top:2px;overflow-wrap:anywhere;">${escHtml(o[k] ? String(o[k]) : '—')}</div>
              </div>`).join('')}</div>`
              : `<div style="font-size:12px;color:#888;font-style:italic;">Not provided</div>`}
          </div>`;
        }).join('')}
      </div>`;
  }

  // Hospital is the one partner role that links back to an existing,
  // separately-curated `hospitals` catalog entry rather than being the
  // operational entity itself — see hospital_profiles in firestore.rules.
  // `createProfile()` in mednu_doctor has the applicant pick their hospital
  // directly during registration (falling back to a best-effort phone-number
  // match only if they didn't), but a Director must still confirm — or pick
  // the right one, if nothing came through — before Approve is allowed to run.
  let hospitalLinkHtml = '';
  if (role === 'hospital') {
    const options = (typeof allHospitals !== 'undefined' ? allHospitals : []).map(h =>
      `<option value="${escHtml(h.id)}" ${p.hospitalId === h.id ? 'selected' : ''}>${escHtml(h.name || h.id)}</option>`
    ).join('');
    hospitalLinkHtml = `
      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:700;margin-bottom:8px;">Link to Hospital Catalog Entry</div>
        <select id="hp-link-select-${pid}" class="form-input">
          <option value="">— Select the hospital this login represents —</option>
          ${options}
        </select>
        <div style="font-size:11px;color:#888;margin-top:6px;">
          ${p.hospitalId
            ? 'Linked to a hospital below — confirm this is correct before approving.'
            : 'No hospital linked yet — pick the correct one before approving.'}
        </div>
      </div>`;
  }

  const actionRow = st === 'pending'
    ? (role === 'hospital'
        ? `<button onclick="approveHospitalPartner('${pid}', this)" ${allDocsVerified ? '' : 'disabled title="Verify every required document above before approving"'} style="flex:1;min-width:140px;padding:12px;background:${allDocsVerified ? '#2e7d32' : '#bdbdbd'};color:#fff;border:none;border-radius:12px;font-size:14px;font-weight:700;cursor:${allDocsVerified ? 'pointer' : 'not-allowed'};">${allDocsVerified ? 'Approve' : 'Approve (verify docs first)'}</button>
           <button onclick="rejectPartner('${role}','${pid}', this)" style="flex:1;min-width:140px;padding:12px;background:#c62828;color:#fff;border:none;border-radius:12px;font-size:14px;font-weight:700;cursor:pointer;">Reject</button>`
        : `<button onclick="approvePartner('${role}','${pid}', this)" ${allDocsVerified ? '' : 'disabled title="Verify every required document above before approving"'} style="flex:1;min-width:140px;padding:12px;background:${allDocsVerified ? '#2e7d32' : '#bdbdbd'};color:#fff;border:none;border-radius:12px;font-size:14px;font-weight:700;cursor:${allDocsVerified ? 'pointer' : 'not-allowed'};">${allDocsVerified ? 'Approve' : 'Approve (verify docs first)'}</button>
           <button onclick="rejectPartner('${role}','${pid}', this)" style="flex:1;min-width:140px;padding:12px;background:#c62828;color:#fff;border:none;border-radius:12px;font-size:14px;font-weight:700;cursor:pointer;">Reject</button>`)
    : st === 'active'
      ? `<button onclick="deactivatePartner('${role}','${pid}', this)" style="flex:1;min-width:140px;padding:12px;background:#c62828;color:#fff;border:none;border-radius:12px;font-size:14px;font-weight:700;cursor:pointer;">Deactivate Partner</button>`
      : `<button onclick="activatePartner('${role}','${pid}', this)" style="flex:1;min-width:140px;padding:12px;background:#2e7d32;color:#fff;border:none;border-radius:12px;font-size:14px;font-weight:700;cursor:pointer;">Activate Partner</button>`;

  const color = randomAvatarColor(name);
  const modal = document.createElement('div');
  modal.id = 'partner-modal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';
  modal.innerHTML = `
    <div style="background:#fff;border-radius:20px;width:100%;max-width:620px;max-height:90vh;overflow-y:auto;padding:28px;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;">
        <h2 style="font-size:18px;font-weight:700;margin:0;">${escHtml(cfg.label)}</h2>
        <button onclick="document.getElementById('partner-modal').remove()"
          style="border:none;background:none;font-size:22px;cursor:pointer;color:#666;">&times;</button>
      </div>

      <div style="display:flex;align-items:center;gap:14px;padding:16px;background:#f9f9f9;border-radius:14px;margin-bottom:20px;flex-wrap:wrap;">
        ${p.photoUrl
          ? `<img src="${escHtml(p.photoUrl)}" alt="" style="width:56px;height:56px;border-radius:50%;object-fit:cover;max-width:100%;" />`
          : `<div style="width:56px;height:56px;border-radius:50%;background:${escHtml(color.bg)};color:${escHtml(color.fg)};display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:700;">${escHtml(getInitials(name))}</div>`}
        <div style="min-width:0;">
          <div style="font-size:16px;font-weight:700;">${escHtml(name)}</div>
          <div style="font-size:13px;color:#888;">${escHtml(cfg.subOf(p))}</div>
          <div style="margin-top:4px;"><span class="pill pill-${escHtml(st)}">${escHtml(capitalize(st))}</span></div>
        </div>
      </div>

      ${(p.resubmittedAt && st !== 'active') ? `
      <div style="margin-bottom:20px;padding:14px 16px;background:#e3f2fd;border:1px solid #90caf9;border-radius:14px;">
        <div style="font-size:14px;font-weight:700;margin-bottom:4px;">Re-review requested${p.resubmittedAt.toDate ? ' · ' + escHtml(formatDate(p.resubmittedAt)) : ''}</div>
        <div style="font-size:13px;color:#444;overflow-wrap:anywhere;">${p.resubmitNote ? escHtml(p.resubmitNote) : '<span style="color:#888;font-style:italic;">No note provided.</span>'}</div>
        <div style="font-size:11px;color:#666;margin-top:6px;">Review the documents below, then Approve/Activate or Reject. Either action clears this request.</div>
      </div>` : ''}
      ${pendingEditHtml}

      <div class="partner-doc-grid" style="margin-bottom:20px;">
        ${fields.map(([l, v]) => `
          <div class="partner-doc-item">
            <div style="font-size:11px;color:#aaa;font-weight:600;text-transform:uppercase;">${escHtml(l)}</div>
            <div style="font-size:14px;font-weight:600;margin-top:2px;overflow-wrap:anywhere;">${escHtml(String(v))}</div>
          </div>`).join('')}
      </div>
      ${hospitalLinkHtml}

      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:700;margin-bottom:8px;">Account &amp; Role</div>
        <div class="partner-doc-item" style="margin-bottom:8px;">
          <div style="font-size:11px;color:#aaa;font-weight:600;text-transform:uppercase;">Firebase Auth UID</div>
          <div style="font-size:13px;font-weight:600;margin-top:2px;overflow-wrap:anywhere;">${escHtml(p.uid || p.id)}</div>
        </div>
        <div id="partner-modal-role" class="partner-doc-item">
          <span style="font-size:12px;color:#aaa;">Checking linked user account…</span>
        </div>
      </div>

      ${staffDetailsHtml}

      ${Object.keys(cfg.docSlots).length > 0 ? `
      <div style="margin-bottom:20px;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <span style="font-size:14px;font-weight:700;">Uploaded Documents</span>
          ${(() => {
            // Computed with the per-slot freshness rule, not the stored boolean
            // (which stays true after a re-upload).
            const rollUp = partnerRequiredSlotKeys(cfg, p).every(k =>
              _partnerDocStatus(docs[k] || null, vers[k] || null) === 'verified');
            // An already-approved partner is grandfathered: never show them as
            // "incomplete" because the checklist changed after their approval.
            if (_isActiveP && !rollUp) return `<span class="pill pill-active">Approved (grandfathered)</span>`;
            return `<span class="${rollUp ? 'pill pill-active' : 'pill pill-pending'}">
            ${rollUp ? 'All documents verified' : 'Verification incomplete'}</span>`;
          })()}
        </div>
        <div style="font-size:12px;color:#666;margin-bottom:10px;">
          Uploaded by the partner from their app. Verifying or rejecting a document here is the
          only way its status changes — partners cannot verify their own documents.
        </div>
        <div class="partner-doc-grid">${docHtml}</div>
      </div>` : `
      <div style="margin-bottom:20px;font-size:12px;color:#888;font-style:italic;">
        This role has no document-verification step — review the profile details above, then Approve or Reject directly.
      </div>`}

      <div style="margin-bottom:20px;">
        <div style="font-size:14px;font-weight:700;margin-bottom:8px;">Earnings</div>
        <div id="partner-modal-earnings"><span style="font-size:12px;color:#aaa;">Loading earnings…</span></div>
      </div>

      <div style="display:flex;gap:10px;flex-wrap:wrap;">${actionRow}</div>
    </div>`;
  document.body.appendChild(modal);
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
  _renderPartnerModalRole(p.uid || p.id);
  _renderPartnerModalEarnings(role, p.id);
}

// ── Overview: unified pending-approvals widget (doctors + 3 partner roles) ──
// Wraps the existing doctor-only renderer instead of editing it: the doctors
// listener keeps calling renderPendingList(), we just cache its rows and
// re-render them merged with the pending partner accounts.
let _pendingDoctorRows = [];
// Keyed cache of full doctor records so the Overview widget can open the
// document-review modal directly, without waiting on the Doctors tab's own
// `allDoctors` listener to have populated first.
let _pendingDoctorById = {};

window.renderPendingList = function (docs) {
  _pendingDoctorById = {};
  _pendingDoctorRows = (docs || []).map(doc => {
    const d = doc.data ? doc.data() : doc;
    _pendingDoctorById[doc.id] = { id: doc.id, ...d };
    return {
      role: 'doctor',
      name: d.name || 'Unknown',
      sub:  (d.hasPendingChanges && d.status === 'active' ? 'Profile edit · ' : '') + (d.specialty || d.specialisation || 'General'),
      onclick: `reviewPendingDoctor('${escHtml(doc.id)}')`,
    };
  });
  renderCombinedPendingList();
};

// Opens the doctor document-review modal from the Overview widget — this is
// the only approval entry point there, so documents are always visible
// before Approve/Reject (inside the modal) can be clicked.
function reviewPendingDoctor(id) {
  const d = _pendingDoctorById[id] || allDoctors.find(x => x.id === id);
  if (!d) return;
  showDoctorModal(d);
}

const _PENDING_ROLE_BADGES = {
  doctor:        { label: 'Doctor',     bg: '#e3f2fd', fg: '#1565c0' },
  ambulance:     { label: 'Ambulance',  bg: '#ffebee', fg: '#c62828' },
  caregiver:     { label: 'Care',       bg: '#f3e5f5', fg: '#6a1b9a' },
  pharmacy:      { label: 'Pharmacy',   bg: '#e8f5e9', fg: '#2e7d32' },
  equipment:     { label: 'Equipment',  bg: '#fff3e0', fg: '#e65100' },
  lab:           { label: 'Lab',        bg: '#e0f2f1', fg: '#00695c' },
  physiotherapy: { label: 'Physio',     bg: '#e8f5e9', fg: '#2e7d32' },
  counselling:   { label: 'Counsellor', bg: '#ede7f6', fg: '#4527a0' },
  nutrition:     { label: 'Dietician',  bg: '#fff3e0', fg: '#ef6c00' },
};

// Where each role's own full verification tab lives — used so a group's
// "View all" (and its "+N more") lands the admin on the correct tab instead
// of always Doctors, which is what made partner requests look like they
// belonged to the doctor queue.
const _PENDING_ROLE_NAV = {
  doctor:        { tab: 'doctors',             title: 'Doctors' },
  ambulance:     { tab: 'ambulance-partners',  title: 'Ambulance Partners' },
  caregiver:     { tab: 'caregiver-partners',  title: 'Care Partners' },
  pharmacy:      { tab: 'pharmacy-partners',   title: 'Pharmacy Partners' },
  equipment:     { tab: 'equipment-partners',  title: 'Equipment Vendors' },
  lab:           { tab: 'lab-partners',        title: 'Lab Partners' },
  physiotherapy: { tab: 'physio-partners',     title: 'Physiotherapist Partners' },
  counselling:   { tab: 'counselling-partners',title: 'Counsellor Partners' },
  nutrition:     { tab: 'nutrition-partners',  title: 'Dietician Partners' },
};

const PENDING_ROWS_PER_GROUP = 4;

function renderCombinedPendingList() {
  const el = document.getElementById('pending-doctors-list');
  if (!el) return;

  const groups = [{ role: 'doctor', rows: _pendingDoctorRows.slice() }];
  Object.keys(PARTNER_ROLES).forEach(role => {
    const cfg = PARTNER_ROLES[role];
    const rows = _partnerData[role]
      .filter(p => partnerStatusOf(p) === 'pending')
      .map(p => ({
        name: cfg.nameOf(p),
        sub:  cfg.subOf(p),
        onclick: `showPartnerModal('${role}','${escHtml(p.id)}')`,
      }));
    groups.push({ role, rows });
  });

  const totalCount = groups.reduce((n, g) => n + g.rows.length, 0);

  if (!totalCount) {
    el.innerHTML = `<div class="empty-state" style="padding:24px 0;">
      <div class="empty-icon"><i class="ti ti-circle-check" style="color:#1e8e3e;"></i></div>
      <p style="color:#1e8e3e;font-weight:600;">All clear! No pending approvals</p>
    </div>`;
    return;
  }

  el.innerHTML = groups.filter(g => g.rows.length).map(g => {
    const nav    = _PENDING_ROLE_NAV[g.role];
    const badge  = _PENDING_ROLE_BADGES[g.role];
    const shown  = g.rows.slice(0, PENDING_ROWS_PER_GROUP);
    const rest   = g.rows.length - shown.length;
    const goToTab = `switchTab('${nav.tab}','${escHtml(nav.title)}')`;
    return `
    <div class="pending-group">
      <div class="pending-group-header">
        <span class="svc-type-badge" style="background:${badge.bg};color:${badge.fg};">${badge.label}</span>
        <span class="pending-group-count">${g.rows.length} pending</span>
        <span class="card-link pending-group-viewall" onclick="${goToTab}">
          View all <i class="ti ti-arrow-right" style="font-size:11px;"></i>
        </span>
      </div>
      ${shown.map(r => {
        const color = randomAvatarColor(r.name);
        return `
        <div class="pending-item">
          <div class="doc-avatar" style="background:${escHtml(color.bg)};color:${escHtml(color.fg)};width:36px;height:36px;font-size:12px;">${escHtml(getInitials(r.name || '?'))}</div>
          <div style="flex:1;min-width:0;">
            <div class="user-name" style="font-size:13px;">${escHtml(r.name)}</div>
            <div class="user-sub">${escHtml(r.sub || '')}</div>
          </div>
          <button class="btn btn-outline" style="font-size:11px;padding:5px 10px;" onclick="${r.onclick}">
            <i class="ti ti-eye"></i> Review
          </button>
        </div>`;
      }).join('')}
      ${rest > 0 ? `<div class="pending-more-link" onclick="${goToTab}">+${rest} more in ${escHtml(nav.title)} <i class="ti ti-arrow-right" style="font-size:10px;"></i></div>` : ''}
    </div>`;
  }).join('');
}

// ============================================================================
//   PAYMENT DISTRIBUTION & SETTLEMENT ENGINE — ADMIN UI
//   Coupons · Campaigns · Settlement Dashboard · Refunds
//   Plus: Revenue tab analytics charts (coupon usage, AOV, platform fee by
//   service, top providers, refund rate).
//
//   Every Cloud Function callable throws HttpsError on failure — always
//   surfaced via showToast(err.message), matching the rest of this file.
//   coupons / settlements / refunds / payments are
//   read-only from this client (writes go through the callables below);
//   campaigns and settlement_config are simple admin CRUD written directly
//   with `db`, exactly like the existing Banners section.
// ============================================================================

// Every service type the backend settles with (functions/index.js
// _PROVIDER_FIELD_BY_SERVICE). Fee-only model: the platform fee per service
// is set in the Director-only Money Settings card (PLATFORM_FEE_SERVICES).
const SETTLEMENT_SERVICE_TYPES = ['consultation', 'video_consultation', 'diagnostics', 'medicine', 'pharmacy', 'equipment', 'ambulance', 'caregiver', 'care_assistant', 'physiotherapy', 'counselling', 'nutrition', 'hospital_bill', 'hospital_op'];
const SERVICE_TYPE_LABELS = {
  consultation: 'Consultation',
  video_consultation: 'Video Consultation',
  diagnostics: 'Diagnostics',
  medicine: 'Medicine',
  pharmacy: 'Pharmacy',
  equipment: 'Equipment',
  ambulance: 'Ambulance',
  caregiver: 'Nurse',
  care_assistant: 'Care Assistant',
  physiotherapy: 'Physiotherapy',
  counselling: 'Counselling',
  nutrition: 'Nutrition',
  lab_tests: 'Lab Tests',
  hospital_bill: 'Hospital Bill Payment',
  hospital_op: 'Hospital OP Appointment',
};
// Services shown in the platform-fee screen (hospital_bill is listed but normally carries no fee).
const PLATFORM_FEE_SERVICES = ['consultation', 'video_consultation', 'diagnostics', 'medicine', 'pharmacy', 'equipment', 'ambulance', 'caregiver', 'care_assistant', 'physiotherapy', 'counselling', 'nutrition', 'hospital_op', 'hospital_bill'];
function serviceTypeLabel(s) { return SERVICE_TYPE_LABELS[s] || s || '—'; }

function renderServiceCheckboxes(containerId, selected) {
  const el = document.getElementById(containerId);
  if (!el) return;
  const sel = new Set(selected || []);
  el.innerHTML = SETTLEMENT_SERVICE_TYPES.map(s => `
    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12.5px;color:var(--text-secondary);">
      <input type="checkbox" class="${containerId}-item" value="${s}" ${sel.has(s) ? 'checked' : ''} />
      <span>${escHtml(serviceTypeLabel(s))}</span>
    </label>`).join('');
}
function getCheckedServices(containerId) {
  return Array.from(document.querySelectorAll(`.${containerId}-item:checked`)).map(el => el.value);
}

// Small inline colored badge — mirrors the ad-hoc badge pattern already used
// throughout this file (see _renderActiveCalls / _renderMissedCalls) rather
// than adding new CSS classes.
function inlineBadge(text, bg, fg) {
  return `<span style="background:${bg};color:${fg};padding:3px 10px;border-radius:12px;font-size:11px;font-weight:700;white-space:nowrap;">${escHtml(text)}</span>`;
}

function isoDateOnly(val) {
  const d = val && val.toDate ? val.toDate() : new Date(val);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Providers may be doctors, labs, pharmacies, ambulances, or caregivers —
// each keeps its profile in its own collection. Mirrors the exact candidate
// list and lookup order used by _sendProviderNotification() in
// functions/index.js so admin-side name resolution matches how the backend
// already looks providers up (falls back to the raw providerId if no
// document is found in any of them — not over-engineered further).
let _providerNameCache = {};
async function resolveProviderName(providerId) {
  if (!providerId) return '—';
  if (_providerNameCache[providerId]) return _providerNameCache[providerId];
  // Current role-profile collections (the legacy `ambulance_partners` /
  // `caregivers` collections no longer hold partner profiles).
  const candidates = ['doctors', 'lab_profiles', 'pharmacy_profiles', 'ambulance_profiles',
    'caregiver_profiles', 'equipment_profiles', 'physiotherapist_profiles',
    'counsellor_profiles', 'nutritionist_profiles', 'hospital_profiles'];
  for (const col of candidates) {
    try {
      const snap = await db.collection(col).doc(providerId).get();
      if (snap.exists) {
        const d = snap.data();
        const name = d.name || d.fullName || d.hospitalName || d.driverName || d.businessName || d.title || providerId;
        _providerNameCache[providerId] = name;
        return name;
      }
    } catch (_) { /* ignore and try next collection */ }
  }
  _providerNameCache[providerId] = providerId;
  return providerId;
}

// ============================================
//   COUPONS
// ============================================
let allCoupons = [];
let _editingCouponCode = null;

let _couponsListener = null;
function loadCoupons() {
  if (_couponsListener) return; // already live
  _couponsListener = db.collection('coupons').orderBy('createdAt', 'desc').onSnapshot(snap => {
    allCoupons = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    filterCoupons();
    populateCampaignCouponDropdown();
  }, err => {
    console.error('Coupons load error:', err);
    const tbody = document.getElementById('coupons-tbody');
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="loading">Failed to load: ${escHtml(err.message)}</td></tr>`;
  });
}

function couponDiscountValueSummary(c) {
  if (c.discountType === 'free_consultation') return 'Free Consultation';
  if (c.discountType === 'free_delivery') return 'Free Delivery';
  if (c.discountType === 'cashback') return 'Cashback' + (c.discountValue ? ` ₹${c.discountValue}` : '');
  if (c.discountType === 'referral') return 'Referral Reward';
  if (c.discountType === 'percentage') return `${c.discountValue || 0}%` + (c.maxDiscount ? ` (max ₹${c.maxDiscount})` : '');
  return `₹${c.discountValue || 0}`; // flat
}

function _filterCouponsImpl() {
  const q = (document.getElementById('coupon-search')?.value || '').toLowerCase();
  let list = allCoupons;
  if (q) list = list.filter(c =>
    (c.code || '').toLowerCase().includes(q) ||
    (c.title || '').toLowerCase().includes(q)
  );
  renderCouponsList(list);
}
const filterCoupons = debounce(_filterCouponsImpl, 180);

function renderCouponsList(coupons) {
  const tbody = document.getElementById('coupons-tbody');
  if (!tbody) return;
  if (!coupons.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-state">No coupons yet — create one above.</td></tr>';
    return;
  }
  tbody.innerHTML = coupons.slice(0, pageShown('coupons')).map(c => {
    const validity = (c.startDate || c.endDate)
      ? `${c.startDate ? formatDate(c.startDate) : 'Anytime'} → ${c.endDate ? formatDate(c.endDate) : 'No end'}`
      : 'No date restriction';
    const services = (c.applicableServices && c.applicableServices.length)
      ? c.applicableServices.map(s => `<span style="display:inline-block;background:#F5E6F0;color:var(--primary);padding:2px 7px;border-radius:8px;font-size:10.5px;margin:1px;">${escHtml(serviceTypeLabel(s))}</span>`).join('')
      : '<span style="color:var(--text-muted);font-size:11px;">All services</span>';
    const usage = `${c.usedCount || 0}${c.usageLimit ? ' / ' + c.usageLimit : ''}`;
    return `<tr>
      <td style="font-family:monospace;font-weight:700;">${escHtml(c.code)}</td>
      <td>${escHtml(c.title || '')}</td>
      <td>${escHtml(couponDiscountValueSummary(c))}</td>
      <td>${escHtml(usage)}</td>
      <td style="font-size:12px;">${escHtml(validity)}</td>
      <td style="max-width:180px;">${services}</td>
      <td>
        <label class="toggle-label" title="${c.active ? 'Click to deactivate' : 'Click to activate'}">
          <input type="checkbox" ${c.active ? 'checked' : ''} onchange="toggleCouponActive(${escJsAttr(c.code)}, this.checked)" />
          <span class="toggle-switch"></span>
        </label>
      </td>
      <td style="white-space:nowrap;">
        <button class="btn btn-outline" onclick="editCoupon(${escJsAttr(c.code)})" title="Edit coupon" aria-label="Edit coupon"><i class="ti ti-edit"></i></button>
        <button class="btn btn-reject" onclick="deactivateCouponConfirm(${escJsAttr(c.code)})" title="Deactivate coupon (soft delete — preserves redemption history)" aria-label="Deactivate coupon"><i class="ti ti-ban"></i></button>
      </td>
    </tr>`;
  }).join('') + loadMoreRow('coupons', coupons.length, 8, 'filterCoupons();');
}

function couponDiscountTypeChanged() {
  const type = document.getElementById('coupon-discount-type').value;
  const needsValue = !['free_consultation', 'cashback', 'referral'].includes(type);
  document.getElementById('coupon-discount-value-group').style.display = needsValue ? 'block' : 'none';
}

function editCoupon(code) {
  const c = allCoupons.find(x => x.code === code);
  if (!c) return;
  _editingCouponCode = code;
  document.getElementById('coupon-code').value = c.code;
  document.getElementById('coupon-code').disabled = true;
  document.getElementById('coupon-title').value = c.title || '';
  document.getElementById('coupon-description').value = c.description || '';
  document.getElementById('coupon-discount-type').value = c.discountType;
  document.getElementById('coupon-discount-value').value = c.discountValue || '';
  document.getElementById('coupon-max-discount').value = c.maxDiscount != null ? c.maxDiscount : '';
  document.getElementById('coupon-min-order').value = c.minOrderAmount || '';
  document.getElementById('coupon-start-date').value = c.startDate ? isoDateOnly(c.startDate) : '';
  document.getElementById('coupon-end-date').value = c.endDate ? isoDateOnly(c.endDate) : '';
  document.getElementById('coupon-usage-limit').value = c.usageLimit || '';
  document.getElementById('coupon-per-user-limit').value = c.perUserLimit || '';
  document.getElementById('coupon-active').checked = !!c.active;
  renderServiceCheckboxes('coupon-services-checks', c.applicableServices || []);
  couponDiscountTypeChanged();
  document.getElementById('coupon-form-title').textContent = 'Edit Coupon: ' + c.code;
  document.getElementById('save-coupon-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Changes';
  document.getElementById('cancel-coupon-btn').style.display = 'inline-flex';
  document.getElementById('tab-coupons').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelCouponEdit() { resetCouponForm(); }

function resetCouponForm() {
  _editingCouponCode = null;
  document.getElementById('coupon-code').value = '';
  document.getElementById('coupon-code').disabled = false;
  document.getElementById('coupon-title').value = '';
  document.getElementById('coupon-description').value = '';
  document.getElementById('coupon-discount-type').value = 'flat';
  document.getElementById('coupon-discount-value').value = '';
  document.getElementById('coupon-max-discount').value = '';
  document.getElementById('coupon-min-order').value = '';
  document.getElementById('coupon-start-date').value = '';
  document.getElementById('coupon-end-date').value = '';
  document.getElementById('coupon-usage-limit').value = '';
  document.getElementById('coupon-per-user-limit').value = '';
  document.getElementById('coupon-active').checked = true;
  renderServiceCheckboxes('coupon-services-checks', []);
  couponDiscountTypeChanged();
  document.getElementById('coupon-form-title').textContent = 'Create New Coupon';
  document.getElementById('save-coupon-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Create Coupon';
  document.getElementById('cancel-coupon-btn').style.display = 'none';
}

async function saveCoupon() {
  const code = document.getElementById('coupon-code').value.trim().toUpperCase();
  const title = document.getElementById('coupon-title').value.trim();
  if (!code || !title) { showToast('Coupon code and title are required'); return; }
  const payload = {
    code,
    title,
    description: document.getElementById('coupon-description').value.trim(),
    discountType: document.getElementById('coupon-discount-type').value,
    discountValue: parseFloat(document.getElementById('coupon-discount-value').value) || 0,
    maxDiscount: document.getElementById('coupon-max-discount').value ? parseFloat(document.getElementById('coupon-max-discount').value) : null,
    minOrderAmount: parseFloat(document.getElementById('coupon-min-order').value) || 0,
    startDate: document.getElementById('coupon-start-date').value || null,
    endDate: document.getElementById('coupon-end-date').value || null,
    applicableServices: getCheckedServices('coupon-services-checks'),
    usageLimit: parseInt(document.getElementById('coupon-usage-limit').value, 10) || 0,
    perUserLimit: parseInt(document.getElementById('coupon-per-user-limit').value, 10) || 0,
    active: document.getElementById('coupon-active').checked,
  };
  const btn = document.getElementById('save-coupon-btn');
  btn.disabled = true;
  try {
    if (_editingCouponCode) {
      await functions.httpsCallable('updateCoupon')(payload);
      showToast('Coupon updated ✓');
    } else {
      await functions.httpsCallable('createCoupon')(payload);
      showToast('Coupon created ✓');
    }
    resetCouponForm();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

async function toggleCouponActive(code, active) {
  try {
    await functions.httpsCallable('toggleCoupon')({ code, active });
    const c = allCoupons.find(x => x.code === code);
    if (c) c.active = active;
    showToast(active ? 'Coupon activated ✓' : 'Coupon deactivated');
  } catch (err) {
    showToast('Update failed: ' + err.message);
  }
}

async function deactivateCouponConfirm(code) {
  if (!(await showConfirm(`Deactivate coupon ${code}? This preserves its redemption history — it cannot be permanently deleted.`))) return;
  try {
    await functions.httpsCallable('deactivateCoupon')({ code });
    showToast('Coupon deactivated');
  } catch (err) {
    showToast('Deactivate failed: ' + err.message);
  }
}

// ============================================
//   CAMPAIGNS  (direct Firestore CRUD — structurally a clone of Banners)
// ============================================
let allCampaigns = [];
let _editingCampaignId = null;

let _campaignsListener = null;
function loadCampaigns() {
  if (_campaignsListener) return; // already live
  _campaignsListener = db.collection('campaigns').orderBy('createdAt', 'desc').onSnapshot(snap => {
    allCampaigns = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    renderCampaignsList(allCampaigns);
  }, err => {
    console.error('Campaigns load error:', err);
    const el = document.getElementById('campaigns-list');
    if (el) el.innerHTML = `<div class="empty-state">Failed to load: ${escHtml(err.message)}</div>`;
  });
}

function getCampaignStatusBadge(c) {
  const now = new Date();
  if (!c.active) return '<span class="pill pill-suspended">Disabled</span>';
  if (c.startDate && c.startDate.toDate && c.startDate.toDate() > now) return '<span class="pill pill-scheduled">Scheduled</span>';
  if (c.endDate && c.endDate.toDate && c.endDate.toDate() < now) return '<span class="pill pill-expired">Expired</span>';
  return '<span class="pill pill-active">Active</span>';
}

function populateCampaignCouponDropdown() {
  const sel = document.getElementById('campaign-linked-coupon');
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML = '<option value="">None</option>' + allCoupons.map(c =>
    `<option value="${escHtml(c.code)}">${escHtml(c.code)} — ${escHtml(c.title || '')}</option>`
  ).join('');
  sel.value = current || '';
}

function renderCampaignsList(campaigns) {
  const el = document.getElementById('campaigns-list');
  if (!el) return;
  if (!campaigns.length) {
    el.innerHTML = '<div class="empty-state"><div class="empty-icon"><i class="ti ti-rocket"></i></div><p>No campaigns yet — create one above.</p></div>';
    return;
  }
  el.innerHTML = campaigns.slice(0, pageShown('campaigns')).map(c => {
    const name = c.name ? escHtml(c.name) : '<em style="color:var(--text-muted)">Untitled Campaign</em>';
    const startStr = c.startDate ? formatDate(c.startDate) : null;
    const endStr = c.endDate ? formatDate(c.endDate) : null;
    const dateRange = (startStr || endStr) ? `${startStr || 'Anytime'} → ${endStr || 'No end date'}` : 'No date restriction';
    const thumb = c.bannerImageUrl
      ? `<img class="banner-thumb" src="${escHtml(c.bannerImageUrl)}" alt="${escHtml(c.name || 'Campaign')}" loading="lazy" />`
      : '<div class="banner-thumb-placeholder"><i class="ti ti-photo"></i></div>';
    const couponChip = c.linkedCouponId ? `<span class="banner-cta-chip">Coupon: ${escHtml(c.linkedCouponId)}</span>` : '';
    return `
    <div class="banner-card" id="campaign-card-${c.id}">
      ${thumb}
      <div class="banner-info">
        <div class="banner-name">${name}</div>
        <div class="banner-meta">${dateRange}</div>
        ${couponChip}
        <div style="margin-top:6px;">${getCampaignStatusBadge(c)}</div>
      </div>
      <div class="banner-actions">
        <label class="toggle-label" title="${c.active ? 'Click to disable' : 'Click to enable'}">
          <input type="checkbox" ${c.active ? 'checked' : ''} onchange="toggleCampaignActive('${c.id}', this.checked)" />
          <span class="toggle-switch"></span>
        </label>
        <button class="btn btn-outline" onclick="editCampaign('${c.id}')" title="Edit campaign" aria-label="Edit campaign"><i class="ti ti-edit"></i></button>
        <button class="btn btn-reject" onclick="deleteCampaign('${c.id}', ${escJsAttr(c.storagePath || '')}, this)" title="Delete campaign" aria-label="Delete campaign"><i class="ti ti-trash"></i></button>
      </div>
    </div>`;
  }).join('') + loadMoreCard('campaigns', campaigns.length, 'renderCampaignsList(allCampaigns);');
}

async function toggleCampaignActive(id, active) {
  try {
    await db.collection('campaigns').doc(id).update({ active, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
    const c = allCampaigns.find(x => x.id === id);
    if (c) c.active = active;
    showToast(active ? 'Campaign enabled ✓' : 'Campaign disabled');
    renderCampaignsList(allCampaigns);
  } catch (err) {
    showToast('Update failed: ' + err.message);
  }
}

async function deleteCampaign(id, storagePath, btn) {
  if (!(await showConfirm('Delete this campaign? This cannot be undone.', {danger:true}))) return;
  btn.disabled = true;
  try {
    await db.collection('campaigns').doc(id).delete();
    if (storagePath) { try { await storage.ref(storagePath).delete(); } catch (_) {} } // non-fatal
    showToast('Campaign deleted');
    allCampaigns = allCampaigns.filter(c => c.id !== id);
    renderCampaignsList(allCampaigns);
  } catch (err) {
    btn.disabled = false;
    showToast('Delete failed: ' + err.message);
  }
}

function editCampaign(id) {
  const c = allCampaigns.find(x => x.id === id);
  if (!c) return;
  _editingCampaignId = id;
  document.getElementById('campaign-name').value = c.name || '';
  document.getElementById('campaign-desc').value = c.description || '';
  document.getElementById('campaign-active').checked = !!c.active;
  document.getElementById('campaign-auto-activate').checked = !!c.autoActivate;
  document.getElementById('campaign-countdown').checked = !!c.countdownEnabled;
  document.getElementById('campaign-start-date').value = (c.startDate && c.startDate.toDate) ? toLocalDatetimeString(c.startDate.toDate()) : '';
  document.getElementById('campaign-end-date').value = (c.endDate && c.endDate.toDate) ? toLocalDatetimeString(c.endDate.toDate()) : '';
  populateCampaignCouponDropdown();
  document.getElementById('campaign-linked-coupon').value = c.linkedCouponId || '';
  renderServiceCheckboxes('campaign-services-checks', c.eligibleServices || []);
  if (c.bannerImageUrl) {
    const img = document.getElementById('campaign-preview-img');
    img.src = c.bannerImageUrl;
    img.style.display = 'block';
    document.getElementById('campaign-upload-placeholder').style.display = 'none';
    document.getElementById('campaign-remove-img').style.display = 'flex';
  }
  document.getElementById('campaign-form-title').textContent = 'Edit Campaign';
  document.getElementById('publish-campaign-btn').innerHTML = '<i class="ti ti-device-floppy"></i> Save Changes';
  document.getElementById('cancel-campaign-btn').style.display = 'inline-flex';
  document.getElementById('tab-campaigns').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cancelCampaignEdit() { resetCampaignForm(); }

function resetCampaignForm() {
  _editingCampaignId = null;
  document.getElementById('campaign-name').value = '';
  document.getElementById('campaign-desc').value = '';
  document.getElementById('campaign-start-date').value = '';
  document.getElementById('campaign-end-date').value = '';
  document.getElementById('campaign-active').checked = true;
  document.getElementById('campaign-auto-activate').checked = false;
  document.getElementById('campaign-countdown').checked = false;
  document.getElementById('campaign-file-input').value = '';
  document.getElementById('campaign-preview-img').style.display = 'none';
  document.getElementById('campaign-upload-placeholder').style.display = 'block';
  document.getElementById('campaign-remove-img').style.display = 'none';
  populateCampaignCouponDropdown();
  document.getElementById('campaign-linked-coupon').value = '';
  renderServiceCheckboxes('campaign-services-checks', []);
  document.getElementById('campaign-form-title').textContent = 'Create New Campaign';
  document.getElementById('publish-campaign-btn').innerHTML = '<i class="ti ti-upload"></i> Publish Campaign';
  document.getElementById('cancel-campaign-btn').style.display = 'none';
}

function previewCampaignImage(event) {
  const file = event.target.files[0];
  if (!file) return;
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    showToast('Invalid file type. Please upload JPEG, PNG, WebP, or GIF.');
    event.target.value = '';
    return;
  }
  if (file.size > MAX_BANNER_SIZE_MB * 1024 * 1024) {
    showToast(`Image too large — max ${MAX_BANNER_SIZE_MB} MB`);
    event.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = e => {
    const img = document.getElementById('campaign-preview-img');
    img.src = e.target.result;
    img.style.display = 'block';
    document.getElementById('campaign-upload-placeholder').style.display = 'none';
    document.getElementById('campaign-remove-img').style.display = 'flex';
  };
  reader.readAsDataURL(file);
}

function removeCampaignImage(e) {
  e.stopPropagation();
  document.getElementById('campaign-file-input').value = '';
  const img = document.getElementById('campaign-preview-img');
  img.src = '';
  img.style.display = 'none';
  document.getElementById('campaign-upload-placeholder').style.display = 'block';
  document.getElementById('campaign-remove-img').style.display = 'none';
}

async function publishCampaign() {
  const name = document.getElementById('campaign-name').value.trim();
  const desc = document.getElementById('campaign-desc').value.trim();
  const active = document.getElementById('campaign-active').checked;
  const autoActivate = document.getElementById('campaign-auto-activate').checked;
  const countdownEnabled = document.getElementById('campaign-countdown').checked;
  const startVal = document.getElementById('campaign-start-date').value;
  const endVal = document.getElementById('campaign-end-date').value;
  const linkedCouponId = document.getElementById('campaign-linked-coupon').value || null;
  const eligibleServices = getCheckedServices('campaign-services-checks');
  const fileInput = document.getElementById('campaign-file-input');
  const file = fileInput.files[0];

  if (!name) { showToast('Campaign name is required'); return; }
  if (startVal && endVal && new Date(startVal) >= new Date(endVal)) {
    showToast('End date must be after start date');
    return;
  }

  const publishBtn = document.getElementById('publish-campaign-btn');
  const progressEl = document.getElementById('campaign-upload-progress');
  publishBtn.disabled = true;

  let bannerImageUrl = '';
  let storagePath = '';
  if (_editingCampaignId && !file) {
    const existing = allCampaigns.find(c => c.id === _editingCampaignId);
    bannerImageUrl = existing?.bannerImageUrl || '';
    storagePath = existing?.storagePath || '';
  }

  if (file) {
    progressEl.style.display = 'flex';
    publishBtn.style.display = 'none';
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    storagePath = `campaign_banners/${Date.now()}_${safeName}`;
    const fileRef = storage.ref(storagePath);
    const task = fileRef.put(file, { contentType: file.type });
    try {
      await new Promise((resolve, reject) => task.on('state_changed', null, reject, resolve));
      bannerImageUrl = await fileRef.getDownloadURL();
    } catch (err) {
      showToast('Upload failed: ' + err.message);
      progressEl.style.display = 'none';
      publishBtn.style.display = 'inline-flex';
      publishBtn.disabled = false;
      return;
    }
    progressEl.style.display = 'none';
    publishBtn.style.display = 'inline-flex';
  }

  const data = {
    name, description: desc || null, bannerImageUrl, storagePath,
    startDate: startVal ? firebase.firestore.Timestamp.fromDate(new Date(startVal)) : null,
    endDate: endVal ? firebase.firestore.Timestamp.fromDate(new Date(endVal)) : null,
    autoActivate, eligibleServices, linkedCouponId, countdownEnabled, active,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    createdBy: auth.currentUser?.email || 'admin',
  };

  try {
    if (_editingCampaignId) {
      await db.collection('campaigns').doc(_editingCampaignId).update(data);
      showToast('Campaign updated ✓');
    } else {
      data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
      await db.collection('campaigns').add(data);
      showToast('Campaign published ✓');
    }
    resetCampaignForm();
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    publishBtn.disabled = false;
  }
}

// ============================================
//   SETTLEMENT DASHBOARD
//   Live stat tiles via onSnapshot — required to be "real-time, glitch-free"
//   (matches the loadBannersRealtime() pattern already used in this file).
// ============================================
let allPaymentsForSettlement = [];
let allSettlements = [];
let allRefundsForSettlement = [];
let _selectedSettlementIds = new Set();
let _paymentsSettlementListener = null;
let _settlementsListener = null;
let _refundsSettlementListener = null;

// Server mode: tile totals come from getAdminAggregates (count/sum queries) and
// only the latest SETTLEMENTS_LIST_LIMIT settlements are loaded, instead of
// downloading every payment and refund. If any server total is unavailable (for
// example a composite index is still building) the panel falls back to the
// legacy behaviour (full payments + refunds listeners) so numbers are never wrong.
const SETTLEMENTS_LIST_LIMIT = 200;
let _stlServer = null;          // last good server totals (all numeric) or null
let _stlLegacyStarted = false;
let _stlTotalsAt = 0;
let _stlTotalsTimer = null;

function _startLegacySettlementListeners() {
  if (_stlLegacyStarted) return;
  _stlLegacyStarted = true;
  _paymentsSettlementListener = db.collection('payments').onSnapshot(snap => {
    allPaymentsForSettlement = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    updateSettlementStatTiles();
    renderSettlementsTable(); // Earnings/Platform fee per provider are derived from payments too
  }, err => console.error('settlements payments listener', err));
  _refundsSettlementListener = db.collection('refunds').onSnapshot(snap => {
    allRefundsForSettlement = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    updateSettlementStatTiles();
  }, err => console.error('settlements refunds listener', err));
}

async function refreshSettlementServerTotals() {
  if (_stlLegacyStarted) return; // legacy mode already computes everything locally
  const wait = 20000 - (Date.now() - _stlTotalsAt);
  if (wait > 0) {
    if (!_stlTotalsTimer) _stlTotalsTimer = setTimeout(() => { _stlTotalsTimer = null; refreshSettlementServerTotals(); }, wait + 50);
    return;
  }
  _stlTotalsAt = Date.now();
  try {
    const res = await functions.httpsCallable('getAdminAggregates')({ section: 'finance' });
    const t = res && res.data && res.data.totals;
    const keys = ['totalRevenue', 'platformFee', 'pendingSettlement', 'couponCost', 'failedCount', 'paidSettlement', 'refundsTotal'];
    if (t && keys.every(k => typeof t[k] === 'number')) {
      _stlServer = t;
      updateSettlementStatTiles();
    } else {
      console.warn('finance totals incomplete, using full listeners', res && res.data && res.data.errors);
      _stlServer = null;
      _startLegacySettlementListeners();
    }
  } catch (err) {
    console.warn('finance totals unavailable, using full listeners', err);
    _stlServer = null;
    _startLegacySettlementListeners();
  }
}

// Settlements created before platformFeeTotal existed need their payments to show
// the platform fee. Fetch just those payments (by id, 10 per query), once.
const _stlFetchedPaymentIds = new Set();
async function ensurePaymentsForLegacySettlements() {
  if (_stlLegacyStarted) return;
  const need = [];
  allSettlements.forEach(s => {
    if (typeof s.platformFeeTotal === 'number') return;
    (s.paymentIds || []).forEach(id => { if (!_stlFetchedPaymentIds.has(id)) need.push(id); });
  });
  const ids = [...new Set(need)].slice(0, 300);
  if (!ids.length) return;
  ids.forEach(id => _stlFetchedPaymentIds.add(id));
  try {
    for (let i = 0; i < ids.length; i += 10) {
      const snap = await db.collection('payments').where(firebase.firestore.FieldPath.documentId(), 'in', ids.slice(i, i + 10)).get();
      snap.forEach(d => { if (!allPaymentsForSettlement.some(p => p.id === d.id)) allPaymentsForSettlement.push({ id: d.id, ...d.data() }); });
    }
    renderSettlementsTable();
  } catch (err) { console.warn('legacy settlement payments', err); }
}

function initSettlementDashboardListeners() {
  if (_paymentsSettlementListener) _paymentsSettlementListener();
  if (_settlementsListener) _settlementsListener();
  if (_refundsSettlementListener) _refundsSettlementListener();
  _stlLegacyStarted = false;

  refreshSettlementServerTotals();
  // Payments/refunds change without touching settlements: refresh the totals
  // once a minute while the page is visible.
  if (!window._stlTotalsInterval) {
    window._stlTotalsInterval = setInterval(() => { if (document.visibilityState === 'visible') refreshSettlementServerTotals(); }, 60000);
  }

  _settlementsListener = db.collection('settlements').orderBy('createdAt', 'desc').limit(SETTLEMENTS_LIST_LIMIT).onSnapshot(async snap => {
    allSettlements = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    // Pre-resolve provider names for everything currently loaded so the
    // table renders names directly instead of flickering from providerId.
    const uniqueIds = [...new Set(allSettlements.map(s => s.providerId).filter(Boolean))];
    await Promise.all(uniqueIds.map(resolveProviderName));
    updateSettlementStatTiles();
    renderSettlementsTable();
    ensurePaymentsForLegacySettlements();
    refreshSettlementServerTotals(); // a settlement changed: totals may have too
  }, err => console.error('settlements listener', err));

  loadSettlementFrequency();
  loadAmbulanceRates();
  initUnpaidTripsListener();
}

// ── Unpaid ambulance trips (Director / Finance) ─────────────────────────────
// service_requests the server flagged paymentStatus 'payment_due'. Admin read
// of service_requests is allowed by firestore.rules (isAdmin()); the query is
// equality-only so it needs no composite index. All writes go through the
// sendTripPaymentReminder / markTripWrittenOff callables.
let _unpaidTripsListener = null;
let _unpaidTrips = [];

function initUnpaidTripsListener() {
  const card = document.getElementById('unpaid-trips-card');
  if (!card) return;
  if (!(isDirector() || currentAdminRole === 'finance')) { card.style.display = 'none'; return; }
  card.style.display = '';
  if (_unpaidTripsListener) _unpaidTripsListener();
  _unpaidTripsListener = db.collection('service_requests')
    .where('type', '==', 'ambulance')
    .where('paymentStatus', '==', 'payment_due')
    .onSnapshot(snap => {
      _unpaidTrips = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      renderUnpaidTrips();
    }, err => {
      console.error('unpaid trips listener', err);
      const tb = document.getElementById('unpaid-trips-tbody');
      if (tb) tb.innerHTML = '<tr><td colspan="6" class="empty-state">Could not load unpaid trips.</td></tr>';
    });
}

function renderUnpaidTrips() {
  const tb = document.getElementById('unpaid-trips-tbody');
  if (!tb) return;
  if (!_unpaidTrips.length) {
    tb.innerHTML = '<tr><td colspan="6" class="empty-state">No unpaid ambulance trips.</td></tr>';
    return;
  }
  const ms = t => (t && t.toMillis ? t.toMillis() : 0);
  const rows = [..._unpaidTrips].sort((a, b) => ms(a.paymentDueAt) - ms(b.paymentDueAt));
  tb.innerHTML = rows.map(t => {
    const dueMs = ms(t.paymentDueAt);
    const days = dueMs ? Math.max(0, Math.floor((Date.now() - dueMs) / 86400000)) : 0;
    const date = dueMs ? new Date(dueMs).toLocaleString() : '-';
    const amt = Number(t.amountDue);
    const id = escHtml(t.id);
    return `<tr>
      <td>${escHtml(t.patientName || 'Patient')}</td>
      <td>${escHtml(t.patientPhone || '-')}</td>
      <td>${escHtml(date)}</td>
      <td>&#8377;${Number.isFinite(amt) ? amt.toFixed(0) : '-'}</td>
      <td>${days}</td>
      <td style="white-space:nowrap;">
        ${canMoveMoney() ? `<button class="btn-publish" type="button" onclick="sendTripReminderRow('${id}')">Send reminder</button>` : VIEW_ONLY_HTML}
        ${isDirector() ? `<button class="btn-publish" type="button" style="background:#c62828;" onclick="writeOffTripRow('${id}')">Mark as written off</button>` : ''}
      </td>
    </tr>`;
  }).join('');
}

async function sendTripReminderRow(id) {
  if (!canMoveMoney()) { showToast('Only Director or Finance can send reminders.'); return; }
  try {
    await functions.httpsCallable('sendTripPaymentReminder')({ requestId: id });
    showToast('Reminder sent');
  } catch (err) {
    showToast('Reminder failed: ' + err.message);
  }
}

async function writeOffTripRow(id) {
  if (!isDirector()) { showToast('Only a Director can write off a trip.'); return; }
  const trip = _unpaidTrips.find(t => t.id === id);
  const fare = Number(trip && trip.fareFinal);
  const fareTxt = Number.isFinite(fare) && fare > 0 ? '₹' + fare.toFixed(0) : 'the trip fare';
  if (!confirm('The driver will still be paid ' + fareTxt + ' from platform funds. The customer\'s debt is written off.\n\nContinue?')) return;
  const reason = prompt('Reason for writing off this unpaid trip (the patient will be able to book again):');
  if (reason == null) return;
  try {
    await functions.httpsCallable('markTripWrittenOff')({ requestId: id, reason });
    showToast('Trip marked as written off');
  } catch (err) {
    showToast('Write-off failed: ' + err.message);
  }
}

// ── Ambulance rate ranges: app_config/ambulance_rates ──────────────────────
// { types: { <key>: { label, min, max } }, updatedAt, updatedBy }. Director-only
// (firestore.rules app_config write). Defaults mirror the patient app's
// previously hardcoded prices (min == max) so nothing changes until edited.
const AMBULANCE_RATE_DEFAULTS = {
  basic: { label: 'Basic', min: 500, max: 500 },
  als:   { label: 'Advanced Life Support', min: 1200, max: 1200 },
  icu:   { label: 'ICU Ambulance', min: 2500, max: 2500 },
};

async function loadAmbulanceRates() {
  const card = document.getElementById('ambulance-rates-card');
  const wrap = document.getElementById('ambulance-rates-rows');
  if (!card || !wrap) return;
  if (!isDirector()) { card.style.display = 'none'; return; }
  card.style.display = '';
  let stored = {};
  try {
    const snap = await db.collection('app_config').doc('ambulance_rates').get();
    if (snap.exists) stored = snap.get('types') || {};
  } catch (err) {
    console.error('ambulance_rates load error', err);
  }
  try {
    const s = await db.collection('app_config').doc('ambulance_settings').get();
    const m = s.exists ? Number(s.get('unacceptedAlertMinutes')) : NaN;
    const inp = document.getElementById('amb-alert-minutes');
    if (inp) inp.value = (Number.isFinite(m) && m >= 1 && m <= 240) ? Math.round(m) : 10;
  } catch (err) {
    console.error('ambulance_settings load error', err);
  }
  wrap.innerHTML = Object.keys(AMBULANCE_RATE_DEFAULTS).map(key => {
    const def = AMBULANCE_RATE_DEFAULTS[key];
    const cur = stored[key] || {};
    const min = Number.isFinite(Number(cur.min)) && cur.min !== undefined ? Number(cur.min) : def.min;
    const max = Number.isFinite(Number(cur.max)) && cur.max !== undefined ? Number(cur.max) : def.max;
    return `<div style="display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;">
      <div style="min-width:200px;flex:1 1 200px;font-weight:600;padding-bottom:10px;">${def.label}</div>
      <div class="form-group" style="margin:0;width:140px;">
        <label class="form-label">Min (₹)</label>
        <input type="number" min="0" step="1" class="form-input" id="amb-rate-min-${key}" value="${min}">
      </div>
      <div class="form-group" style="margin:0;width:140px;">
        <label class="form-label">Max (₹)</label>
        <input type="number" min="0" step="1" class="form-input" id="amb-rate-max-${key}" value="${max}">
      </div>
    </div>`;
  }).join('');
}

async function saveAmbulanceRates() {
  if (!isDirector()) { showToast('Only a Director can change ambulance rates.'); return; }
  const types = {};
  for (const key of Object.keys(AMBULANCE_RATE_DEFAULTS)) {
    const def = AMBULANCE_RATE_DEFAULTS[key];
    const min = Number(document.getElementById('amb-rate-min-' + key).value);
    const max = Number(document.getElementById('amb-rate-max-' + key).value);
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0) {
      showToast(`${def.label}: minimum must be a number of 0 or more`); return;
    }
    if (max < min) { showToast(`${def.label}: maximum must be greater than or equal to minimum`); return; }
    types[key] = { label: def.label, min: Math.round(min), max: Math.round(max) };
  }
  const btn = document.getElementById('save-ambulance-rates-btn');
  if (btn) btn.disabled = true;
  try {
    await db.collection('app_config').doc('ambulance_rates').set({
      types, updatedBy: auth.currentUser?.email || 'admin',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    const st = document.getElementById('ambulance-rates-status');
    if (st) st.textContent = 'Saved just now';
    showToast('Ambulance rates updated ✓');
  } catch (err) {
    showToast('Update failed: ' + err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// app_config/ambulance_settings { unacceptedAlertMinutes (1..240), updatedAt, updatedBy }.
// Read by the ambulance sweep in functions (falls back to 10 when missing/invalid).
async function saveAmbulanceAlertMinutes() {
  if (!isDirector()) { showToast('Only a Director can change the alert time.'); return; }
  const inp = document.getElementById('amb-alert-minutes');
  const raw = Number(inp ? inp.value : NaN);
  if (!Number.isInteger(raw) || raw < 1 || raw > 240) {
    showToast('Alert time must be a whole number of minutes between 1 and 240'); return;
  }
  const btn = document.getElementById('save-ambulance-alert-btn');
  if (btn) btn.disabled = true;
  try {
    await db.collection('app_config').doc('ambulance_settings').set({
      unacceptedAlertMinutes: raw,
      updatedBy: auth.currentUser?.email || 'admin',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    const st = document.getElementById('ambulance-alert-status');
    if (st) st.textContent = 'Saved just now';
    showToast('Ambulance alert time updated ✓');
  } catch (err) {
    showToast('Update failed: ' + err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function updateSettlementStatTiles() {
  if (_stlServer && !_stlLegacyStarted) {
    setText('stl-total-revenue', formatCurrency(_stlServer.totalRevenue));
    setText('stl-commission', formatCurrency(_stlServer.platformFee));
    setText('stl-pending', formatCurrency(_stlServer.pendingSettlement));
    setText('stl-paid', formatCurrency(_stlServer.paidSettlement));
    setText('stl-coupon-cost', formatCurrency(_stlServer.couponCost));
    setText('stl-refunds', formatCurrency(_stlServer.refundsTotal));
    setText('stl-failed', _stlServer.failedCount);
    return;
  }
  const payments = allPaymentsForSettlement;
  const completed = payments.filter(p => p.status === 'completed');
  const totalRevenue = completed.reduce((s, p) => s + (Number(p.paidAmount) || 0), 0);
  // Gated to completed payments, same as Total Revenue — a refunded payment's
  // platform fee was already reversed via a ledger entry in issueRefund(),
  // so counting it here again would overstate what's actually been earned.
  const commissionEarned = completed.reduce((s, p) => s + paymentPlatformFee(p), 0);
  const pendingSettlement = payments.filter(p => ['pending', 'eligible'].includes(p.settlementStatus)).reduce((s, p) => s + (Number(p.providerAmount) || 0), 0);
  const couponCost = payments.filter(p => Number(p.discount) > 0).reduce((s, p) => s + (Number(p.discount) || 0), 0);
  const failedCount = payments.filter(p => p.status === 'failed').length;
  const paidSettlement = allSettlements.filter(s => s.status === 'paid').reduce((s, x) => s + (Number(x.totalAmount) || 0), 0);
  const refundsTotal = allRefundsForSettlement.reduce((s, r) => s + (Number(r.amount) || 0), 0);

  setText('stl-total-revenue', formatCurrency(totalRevenue));
  setText('stl-commission', formatCurrency(commissionEarned));
  setText('stl-pending', formatCurrency(pendingSettlement));
  setText('stl-paid', formatCurrency(paidSettlement));
  setText('stl-coupon-cost', formatCurrency(couponCost));
  setText('stl-refunds', formatCurrency(refundsTotal));
  setText('stl-failed', failedCount);
}

// Fee-only model: the platform's take on a payment is its platformFee.
// Legacy payments (no platformFee field) fall back to their stored amount.
function paymentPlatformFee(p) {
  return typeof p.platformFee === 'number' ? p.platformFee : (Number(p.commission) || 0);
}

function computeSettlementBreakdown(settlement) {
  let commission;
  if (typeof settlement.platformFeeTotal === 'number') {
    commission = settlement.platformFeeTotal; // stored on the settlement at creation
  } else {
    const paymentIds = new Set(settlement.paymentIds || []);
    const related = allPaymentsForSettlement.filter(p => paymentIds.has(p.id));
    commission = related.reduce((s, p) => s + paymentPlatformFee(p), 0);
  }
  const payable = Number(settlement.totalAmount) || 0;
  return { earnings: payable + commission, commission, payable };
}

function settlementStatusBadge(status) {
  const map = {
    pending: ['#fff8e1', '#f57f17', 'Pending'],
    approved: ['#e3f2fd', '#1565c0', 'Approved'],
    held: ['#ffebee', '#c62828', 'Held'],
    paid: ['#e8f5e9', '#1e8e3e', 'Paid'],
    cancelled: ['#f3f4f6', '#6b7280', 'Cancelled'],
  };
  const [bg, fg, label] = map[status] || ['#f3f4f6', '#6b7280', status || '—'];
  return inlineBadge(label, bg, fg);
}

function renderSettlementsTable() {
  const tbody = document.getElementById('settlements-tbody');
  if (!tbody) return;
  if (!allSettlements.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">No settlements yet — run a settlement batch to create some.</td></tr>';
    updateBulkApproveButton();
    return;
  }
  tbody.innerHTML = allSettlements.map(s => {
    const { earnings, commission, payable } = computeSettlementBreakdown(s);
    const providerName = _providerNameCache[s.providerId] || s.providerId || '—';
    const selectable = ['pending', 'held'].includes(s.status);
    const checked = _selectedSettlementIds.has(s.id) ? 'checked' : '';
    let actions = `<button class="btn btn-outline" onclick="toggleSettlementDetails('${s.id}')" title="View payment IDs" aria-label="View payment IDs"><i class="ti ti-eye"></i></button>`;
    if (!canMoveMoney()) {
      actions += ' ' + VIEW_ONLY_HTML;
    } else {
      if (selectable) {
        actions += ` <button class="btn btn-outline" onclick="approveSettlementRow('${s.id}')" title="Approve" aria-label="Approve"><i class="ti ti-check"></i></button>`;
      }
      if (s.status === 'pending') {
        actions += ` <button class="btn btn-reject" onclick="holdSettlementRow('${s.id}')" title="Hold" aria-label="Hold"><i class="ti ti-player-pause"></i></button>`;
      }
      if (s.status === 'approved') {
        actions += ` <button class="btn-publish" style="padding:6px 12px;font-size:12px;" onclick="markSettlementPaidRow('${s.id}')" title="Mark Paid" aria-label="Mark Paid"><i class="ti ti-cash"></i> Mark Paid</button>`;
      }
    }
    return `<tr>
      <td>${canMoveMoney() ? `<input type="checkbox" ${selectable ? '' : 'disabled'} ${checked} onchange="toggleSettlementSelect('${s.id}', this.checked)" />` : ''}</td>
      <td>${escHtml(providerName)}${s.requestedByPartner ? ' ' + inlineBadge('Requested by partner', '#ede7f6', '#4527a0') : ''}<div style="font-size:10px;color:var(--text-muted);font-family:monospace;">${escHtml(s.providerId || '')}</div></td>
      <td>${formatCurrency(earnings)}</td>
      <td>${formatCurrency(commission)}</td>
      <td>${formatCurrency(payable)}</td>
      <td>${settlementStatusBadge(s.status)}</td>
      <td style="white-space:nowrap;">${actions}</td>
    </tr>
    <tr id="settlement-details-${s.id}" style="display:none;">
      <td></td>
      <td colspan="6" style="background:#f8fafc;font-size:12px;padding:10px 14px;">
        <strong>Payment IDs (${(s.paymentIds || []).length}):</strong>
        <div style="font-family:monospace;word-break:break-all;margin-top:4px;color:var(--text-secondary);">${(s.paymentIds || []).map(escHtml).join(', ') || '—'}</div>
        ${s.holdReason ? `<div style="margin-top:6px;color:var(--danger);"><strong>Hold reason:</strong> ${escHtml(s.holdReason)}</div>` : ''}
        ${s.payoutReference ? `<div style="margin-top:6px;"><strong>Payout reference:</strong> ${escHtml(s.payoutReference)}</div>` : ''}
        ${settlementDestinationHtml(s)}
      </td>
    </tr>`;
  }).join('');
  updateBulkApproveButton();
}

// Where to transfer a settlement: the snapshot stored when the partner
// requested the payout. Daily-queue settlements have none.
function settlementDestinationHtml(s) {
  if (!canMoveMoney()) return '';
  const d = s.payoutAccountSnapshot;
  if (!d || typeof d !== 'object') {
    return '<div style="margin-top:6px;color:var(--text-muted);"><strong>Payout destination:</strong> Look up bank details in Payout accounts</div>';
  }
  const parts = [
    ['Account holder', d.holderName], ['Bank', d.bankName], ['IFSC', d.ifsc],
    ['Account', d.accountNumberMasked], ['UPI', d.upiId],
  ].filter(([, v]) => v);
  const req = s.requestedAt && s.requestedAt.toDate ? ' · requested ' + escHtml(formatDate(s.requestedAt)) : '';
  return `<div style="margin-top:6px;"><strong>Payout destination${req}:</strong> ${parts.map(([k, v]) => `${escHtml(k)}: ${escHtml(String(v))}`).join(' · ')}</div>`;
}

function toggleSettlementDetails(id) {
  const row = document.getElementById('settlement-details-' + id);
  if (row) row.style.display = row.style.display === 'none' ? 'table-row' : 'none';
}

function toggleSettlementSelect(id, checked) {
  if (checked) _selectedSettlementIds.add(id); else _selectedSettlementIds.delete(id);
  updateBulkApproveButton();
}

function toggleSelectAllSettlements(checked) {
  _selectedSettlementIds.clear();
  if (checked) {
    allSettlements.filter(s => ['pending', 'held'].includes(s.status)).forEach(s => _selectedSettlementIds.add(s.id));
  }
  renderSettlementsTable();
}

function updateBulkApproveButton() {
  const btn = document.getElementById('bulk-approve-settlements-btn');
  const countEl = document.getElementById('settlement-selected-count');
  if (countEl) countEl.textContent = _selectedSettlementIds.size;
  if (btn) btn.disabled = _selectedSettlementIds.size === 0;
}

async function approveSettlementRow(id) {
  if (!canMoveMoney()) { showToast('View only: Director or Finance required.'); return; }
  try {
    await functions.httpsCallable('approveSettlement')({ settlementId: id });
    showToast('Settlement approved ✓');
  } catch (err) {
    showToast('Approve failed: ' + err.message);
  }
}

async function holdSettlementRow(id) {
  if (!canMoveMoney()) { showToast('View only: Director or Finance required.'); return; }
  const reason = prompt('Reason for holding this settlement:');
  if (reason == null) return;
  try {
    await functions.httpsCallable('holdSettlement')({ settlementId: id, reason });
    showToast('Settlement held');
  } catch (err) {
    showToast('Hold failed: ' + err.message);
  }
}

async function markSettlementPaidRow(id) {
  if (!canMoveMoney()) { showToast('View only: Director or Finance required.'); return; }
  const payoutReference = prompt('Payout reference (optional — NEFT/UPI ref no.):');
  if (payoutReference === null) return; // user cancelled
  try {
    await functions.httpsCallable('markSettlementPaid')({ settlementId: id, payoutReference: payoutReference || null });
    showToast('Settlement marked paid ✓');
  } catch (err) {
    showToast('Mark paid failed: ' + err.message);
  }
}

async function bulkApproveSelectedSettlements() {
  if (!_selectedSettlementIds.size || !canMoveMoney()) return;
  const ids = Array.from(_selectedSettlementIds);
  try {
    const res = await functions.httpsCallable('bulkApproveSettlements')({ settlementIds: ids });
    const results = res.data?.results || [];
    const succeeded = results.filter(r => r.success).length;
    showToast(`${succeeded}/${ids.length} settlement(s) approved`);
    _selectedSettlementIds.clear();
    updateBulkApproveButton();
  } catch (err) {
    showToast('Bulk approve failed: ' + err.message);
  }
}

async function runManualSettlementBatchNow() {
  if (!canMoveMoney()) { showToast('View only: Director or Finance required.'); return; }
  const btn = document.getElementById('run-settlement-batch-btn');
  btn.disabled = true;
  try {
    const res = await functions.httpsCallable('runManualSettlementBatch')({});
    const created = res.data?.batchesCreated ?? 0;
    showToast(`Settlement batch run complete — ${created} settlement(s) created`);
  } catch (err) {
    showToast('Batch run failed: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

async function loadSettlementFrequency() {
  applyMoneyActionVisibility();
  try {
    const snap = await db.collection('settlement_config').doc('global').get();
    const sel = document.getElementById('settlement-frequency');
    if (sel) sel.value = (snap.exists && snap.get('frequency')) || 'daily';
    loadDirectorMoneySettings(snap);
    loadPayoutAccountsCard();
  } catch (err) {
    console.error('settlement_config load error', err);
  }
}

// ── Director-only money settings: test-credit switch + platform fee ─────────
// testCreditEnabled lives in settlement_config/global (read by the settlement
// engine); the platform fee in app_config/platform_fee (read by the patient
// app). firestore.rules restrict both writes to a Director.
async function loadDirectorMoneySettings(settlementSnap) {
  const card = document.getElementById('director-money-settings');
  if (!card) return;
  if (!isDirector()) { card.style.display = 'none'; return; }
  card.style.display = '';
  loadPayoutsConfig();
  const on = !!(settlementSnap && settlementSnap.exists && settlementSnap.get('testCreditEnabled') === true);
  const cb = document.getElementById('test-credit-enabled');
  if (cb) cb.checked = on;
  const st = document.getElementById('test-credit-status');
  if (st) {
    const at = settlementSnap && settlementSnap.exists ? settlementSnap.get('testCreditEnabledAt') : null;
    const ms = at && typeof at.toMillis === 'function' ? at.toMillis() : 0;
    const left = ms ? ms + 7 * 24 * 3600 * 1000 - Date.now() : 0;
    st.textContent = !on ? 'Currently OFF.'
      : (left > 0 ? `Currently ON — auto-switches off in ${Math.ceil(left / 3600000)}h (7 days after enabling).`
                  : 'Flag is ON but expired (or has no enable time) — the server ignores it. Toggle off/on to re-enable for 7 days.');
  }
  loadPaymentsAndVersionSettings();
  try {
    const [fee, ref] = await Promise.all([
      db.collection('app_config').doc('platform_fee').get(),
      db.collection('app_config').doc('referral').get(),
    ]);
    const d = fee.exists ? fee.data() : {};
    // Old shape was { amount, enabled }: `amount` is the default fee.
    const defAmt = Number(d.defaultAmount != null ? d.defaultAmount : d.amount) || 0;
    const per = (d.services && typeof d.services === 'object') ? d.services : {};
    const en = document.getElementById('platform-fee-enabled');
    if (en) en.checked = d.enabled === true;
    const defEl = document.getElementById('platform-fee-default');
    if (defEl) defEl.value = defAmt > 0 ? defAmt : '';
    _platformFeeCfg = d;
    _pfDraft = {};
    _pfRemoved = new Set();
    if (d.providers && typeof d.providers === 'object') {
      Object.entries(d.providers).forEach(([id, e]) => {
        const amt = Number(e && typeof e === 'object' ? e.amount : e);
        if (isFinite(amt) && amt >= 0) _pfDraft[id] = { amount: amt, label: (e && e.label) || '' };
      });
    }
    renderPartnerFeeTable();
    const grid = document.getElementById('platform-fee-services');
    if (grid) grid.innerHTML = PLATFORM_FEE_SERVICES.map(st => `
      <div class="form-group" style="margin:0;">
        <label class="form-label">${escHtml(serviceTypeLabel(st))}${st === 'hospital_bill' ? ' <span style="font-weight:400;color:var(--text-muted);">(bill payments normally carry no fee)</span>' : ''}</label>
        <input type="number" min="0" step="1" class="form-input platform-fee-input" data-service="${st}"
               value="${per[st] != null ? Number(per[st]) : ''}" placeholder="${defAmt || 0} (default)" />
      </div>`).join('');
    const fs = document.getElementById('platform-fee-status');
    if (fs) fs.textContent = fee.exists
      ? `Currently ${d.enabled ? 'ON' : 'OFF'}${d.updatedBy ? ' · set by ' + d.updatedBy : ''}`
      : 'Not set — patients are not charged a platform fee.';
    const rd = ref.exists ? ref.data() : {};
    const rEn = document.getElementById('referral-reward-enabled');
    const rAmt = document.getElementById('referral-reward-amount');
    if (rEn) rEn.checked = rd.enabled === true;
    if (rAmt) rAmt.value = Number(rd.rewardAmount) > 0 ? rd.rewardAmount : '';
    const rs = document.getElementById('referral-reward-status');
    if (rs) rs.textContent = ref.exists
      ? `Currently ${rd.enabled ? 'ON' : 'OFF'} · ₹${Number(rd.rewardAmount) || 0} to the referrer`
      : 'Not set — no referral reward is paid.';
  } catch (err) {
    console.error('app_config load error', err);
  }
}

async function saveTestCreditEnabled(cb) {
  if (!isDirector()) { showToast('Only a Director can change this.'); cb.checked = !cb.checked; return; }
  const turningOn = cb.checked;
  if (turningOn && !(await showConfirm(
    'TEST PROJECTS ONLY: completed test bookings will credit partner wallets with money that does not exist. Keep this OFF in production. Continue?',
    { title: 'Enable test credit?', confirmLabel: 'Turn ON' }
  ))) { cb.checked = false; return; }
  try {
    await db.collection('settlement_config').doc('global').set({
      testCreditEnabled: turningOn, updatedBy: auth.currentUser?.email || 'admin',
      // The server only honours the flag for 7 days after this timestamp.
      testCreditEnabledAt: turningOn ? firebase.firestore.FieldValue.serverTimestamp() : firebase.firestore.FieldValue.delete(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    const st = document.getElementById('test-credit-status');
    if (st) st.textContent = turningOn ? 'Currently ON — auto-switches off in 168h (7 days after enabling).' : 'Currently OFF.';
    showToast(turningOn ? 'Test credit turned ON' : 'Test credit turned OFF');
  } catch (err) {
    cb.checked = !turningOn;
    showToast('Update failed: ' + err.message);
  }
}

// ── Real-payments switch + forced-update versions (Director only) ───────────
// app_config/payments = { requirePayment, updatedAt, updatedBy }
// app_config/app_version = { patient:{minVersion,message?}, partner:{...}, updatedAt, updatedBy }
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
async function loadPaymentsAndVersionSettings() {
  try {
    const [pay, ver] = await Promise.all([
      db.collection('app_config').doc('payments').get(),
      db.collection('app_config').doc('app_version').get(),
    ]);
    const on = pay.exists && pay.get('requirePayment') === true;
    const cb = document.getElementById('require-payment-enabled');
    if (cb) cb.checked = on;
    const st = document.getElementById('require-payment-status');
    if (st) st.textContent = pay.exists
      ? `Currently ${on ? 'ON — real payments required' : 'OFF — test/no-payment bookings allowed'}${pay.get('updatedBy') ? ' · set by ' + pay.get('updatedBy') : ''}`
      : 'Not set — apps use their built-in default (OFF).';
    const vd = ver.exists ? ver.data() : {};
    [['patient', 'min-version-patient', 'min-message-patient'], ['partner', 'min-version-partner', 'min-message-partner']].forEach(([k, vId, mId]) => {
      const s = vd[k] && typeof vd[k] === 'object' ? vd[k] : {};
      const v = document.getElementById(vId); if (v) v.value = s.minVersion || '';
      const m = document.getElementById(mId); if (m) m.value = s.message || '';
    });
    const vs = document.getElementById('min-version-status');
    if (vs) vs.textContent = ver.exists ? `Saved${vd.updatedBy ? ' · set by ' + vd.updatedBy : ''}` : 'Not set — no app is blocked.';
  } catch (err) {
    console.error('payments/app_version load error', err);
  }
}

async function saveRequirePayment(cb) {
  if (!isDirector()) { showToast('Only a Director can change this.'); cb.checked = !cb.checked; return; }
  const turningOn = cb.checked;
  if (turningOn && !(await showConfirm(
    'Turning this ON means all new bookings must be paid through Razorpay/wallet. Make sure every user is on the latest app version.',
    { title: 'Require real payments?', confirmLabel: 'Turn ON' }
  ))) { cb.checked = false; return; }
  try {
    await db.collection('app_config').doc('payments').set({
      requirePayment: turningOn,
      updatedBy: auth.currentUser?.email || 'admin',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    const st = document.getElementById('require-payment-status');
    if (st) st.textContent = turningOn ? 'Currently ON — real payments required' : 'Currently OFF — test/no-payment bookings allowed';
    showToast(turningOn ? 'Real payments required' : 'Real payments switched OFF');
  } catch (err) {
    cb.checked = !turningOn;
    showToast('Update failed: ' + err.message);
  }
}

async function saveMinVersions() {
  if (!isDirector()) { showToast('Only a Director can change this.'); return; }
  const out = {};
  for (const [k, vId, mId, label] of [['patient', 'min-version-patient', 'min-message-patient', 'Patient app'], ['partner', 'min-version-partner', 'min-message-partner', 'Partner app']]) {
    const v = (document.getElementById(vId).value || '').trim();
    const m = (document.getElementById(mId).value || '').trim();
    if (v && !SEMVER_RE.test(v)) { showToast(`${label}: version must look like 1.2.3`); return; }
    out[k] = v ? { minVersion: v, message: m || firebase.firestore.FieldValue.delete() } : firebase.firestore.FieldValue.delete();
  }
  if (!(await showConfirm(
    'Every user on an older version will be locked out until they update from the store. Make sure the new version is live on Google Play / App Store first.',
    { title: 'Force app update?', confirmLabel: 'Save' }
  ))) return;
  const btn = document.getElementById('save-min-versions-btn');
  if (btn) btn.disabled = true;
  try {
    await db.collection('app_config').doc('app_version').set({
      ...out,
      updatedBy: auth.currentUser?.email || 'admin',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    const vs = document.getElementById('min-version-status');
    if (vs) vs.textContent = 'Saved · ' + (auth.currentUser?.email || 'admin');
    showToast('Minimum versions saved');
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ── Partner payouts: bank-account verification + payout settings ────────────
// payout_accounts/{providerId} is written by the partner (always back to
// status 'pending'); Finance/Director only touch status/verifiedAt/verifiedBy/
// rejectReason (firestore.rules). The full account number is only ever shown
// here, behind an explicit per-row reveal, and is never logged.
let _payoutAccounts = [];
const _payoutRevealed = new Set();

function maskAccountNumber(n) {
  const v = String(n || '');
  return v.length <= 4 ? v : '•'.repeat(v.length - 4) + v.slice(-4);
}

async function loadPayoutAccountsCard() {
  const card = document.getElementById('payout-accounts-card');
  if (!card) return;
  if (!canMoveMoney()) { card.style.display = 'none'; return; }
  card.style.display = '';
  const tbody = document.getElementById('payout-accounts-tbody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="loading">Loading payout accounts...</td></tr>';
  try {
    const snap = await db.collection('payout_accounts').limit(500).get();
    _payoutAccounts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    await Promise.all([...new Set(_payoutAccounts.map(a => a.providerId || a.id))].map(resolveProviderName));
    renderPayoutAccounts();
  } catch (err) {
    console.error('payout_accounts load error');
    if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="empty-state">Could not load payout accounts.</td></tr>';
  }
}

function payoutStatusBadge(st) {
  const map = {
    pending: ['#fff8e1', '#f57f17', 'Pending'],
    verified: ['#e8f5e9', '#1e8e3e', 'Verified'],
    rejected: ['#ffebee', '#c62828', 'Rejected'],
  };
  const [bg, fg, label] = map[st] || ['#f3f4f6', '#6b7280', st || '—'];
  return inlineBadge(label, bg, fg);
}

function renderPayoutAccounts() {
  const tbody = document.getElementById('payout-accounts-tbody');
  if (!tbody) return;
  const filter = (document.getElementById('payout-accounts-filter') || {}).value || 'pending';
  const order = { pending: 0, rejected: 1, verified: 2 };
  const ms = a => (a.submittedAt && a.submittedAt.toMillis ? a.submittedAt.toMillis() : 0);
  let rows = _payoutAccounts.slice();
  if (filter !== 'all') rows = rows.filter(a => (a.status || 'pending') === filter);
  rows.sort((a, b) => ((order[a.status || 'pending'] ?? 3) - (order[b.status || 'pending'] ?? 3)) || (ms(b) - ms(a)));
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">No payout accounts in this view.</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(a => {
    const pid = a.providerId || a.id;
    const name = _providerNameCache[pid] || pid;
    const shown = _payoutRevealed.has(a.id);
    const st = a.status || 'pending';
    const actions = [];
    if (st !== 'verified') actions.push(`<button class="btn-publish" style="padding:6px 12px;font-size:12px;" onclick="verifyPayoutAccount('${escHtml(a.id)}')">Verify</button>`);
    if (st !== 'rejected') actions.push(`<button class="btn btn-reject" onclick="rejectPayoutAccount('${escHtml(a.id)}')">Reject</button>`);
    return `<tr>
      <td>${escHtml(name)}<div style="font-size:11px;color:var(--text-muted);">${escHtml(a.role || '')}</div><div style="font-size:10px;color:var(--text-muted);font-family:monospace;">${escHtml(pid)}</div></td>
      <td>${escHtml(a.holderName || '—')}<div style="font-size:12px;color:var(--text-secondary);">${escHtml(a.bankName || '')}</div></td>
      <td style="font-family:monospace;">${escHtml(a.ifsc || '—')}</td>
      <td style="font-family:monospace;white-space:nowrap;">${escHtml(shown ? (a.accountNumber || '—') : maskAccountNumber(a.accountNumber))}
        <button class="btn btn-outline" style="padding:2px 8px;font-size:11px;margin-left:6px;" onclick="togglePayoutReveal('${escHtml(a.id)}')">${shown ? 'Hide' : 'Reveal full number'}</button></td>
      <td>${escHtml(a.upiId || '—')}</td>
      <td>${payoutStatusBadge(st)}<div style="font-size:11px;color:var(--text-muted);">${escHtml(formatDate(a.submittedAt))}</div>${st === 'rejected' && a.rejectReason ? `<div style="font-size:11px;color:var(--danger);">${escHtml(a.rejectReason)}</div>` : ''}</td>
      <td style="white-space:nowrap;">${canMoveMoney() ? actions.join(' ') : VIEW_ONLY_HTML}</td>
    </tr>`;
  }).join('');
}

function togglePayoutReveal(id) {
  if (!canMoveMoney()) return;
  if (_payoutRevealed.has(id)) _payoutRevealed.delete(id); else _payoutRevealed.add(id);
  renderPayoutAccounts();
}

async function verifyPayoutAccount(id) {
  if (!canMoveMoney()) { showToast('View only: Director or Finance required.'); return; }
  try {
    await db.collection('payout_accounts').doc(id).update({
      status: 'verified',
      verifiedAt: firebase.firestore.FieldValue.serverTimestamp(),
      verifiedBy: auth.currentUser?.email || 'admin',
      rejectReason: firebase.firestore.FieldValue.delete(),
    });
    showToast('Payout account verified ✓');
    _payoutRevealed.delete(id);
    loadPayoutAccountsCard();
  } catch (err) {
    showToast('Verify failed: ' + err.message);
  }
}

async function rejectPayoutAccount(id) {
  if (!canMoveMoney()) { showToast('View only: Director or Finance required.'); return; }
  const reason = (window.prompt('Reason for rejecting these bank details (shown to the partner):') || '').trim();
  if (!reason) { showToast('A reason is required to reject.'); return; }
  try {
    await db.collection('payout_accounts').doc(id).update({
      status: 'rejected',
      rejectReason: reason.slice(0, 200),
    });
    showToast('Payout account rejected');
    _payoutRevealed.delete(id);
    loadPayoutAccountsCard();
  } catch (err) {
    showToast('Reject failed: ' + err.message);
  }
}

// app_config/payouts {enabled (default true), minAmount (default 500)} —
// Director-only (same rule as the other app_config switches).
async function loadPayoutsConfig() {
  if (!isDirector()) return;
  try {
    const snap = await db.collection('app_config').doc('payouts').get();
    const en = document.getElementById('payouts-enabled');
    const mn = document.getElementById('payouts-min-amount');
    if (en) en.checked = !(snap.exists && snap.get('enabled') === false);
    const min = snap.exists ? snap.get('minAmount') : null;
    if (mn) mn.value = typeof min === 'number' ? min : 500;
  } catch (err) {
    console.error('payouts config load error');
  }
}

async function savePayoutsConfig() {
  if (!isDirector()) { showToast('Only a Director can change payout settings.'); return; }
  const enabled = document.getElementById('payouts-enabled').checked;
  const raw = document.getElementById('payouts-min-amount').value;
  const minAmount = Number(raw);
  if (raw === '' || !isFinite(minAmount) || minAmount < 0) { showToast('Enter a minimum amount of 0 or more'); return; }
  const btn = document.getElementById('save-payouts-btn');
  if (btn) btn.disabled = true;
  try {
    await db.collection('app_config').doc('payouts').set({
      enabled, minAmount,
      updatedBy: auth.currentUser?.email || 'admin',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    const st = document.getElementById('payouts-status');
    if (st) st.textContent = `Saved · ${enabled ? 'ON' : 'OFF'} · minimum ₹${minAmount}`;
    showToast('Payout settings saved ✓');
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function savePlatformFee() {
  if (!isDirector()) { showToast('Only a Director can change the platform fee.'); return; }
  const parse = v => (v === '' || v == null) ? null : Number(v);
  const defaultAmount = parse(document.getElementById('platform-fee-default').value) ?? 0;
  const services = {};
  for (const el of document.querySelectorAll('.platform-fee-input')) {
    const n = parse(el.value);
    if (n == null) continue; // blank = use the default
    if (!isFinite(n) || n < 0) { showToast(`Enter a fee of 0 or more for ${serviceTypeLabel(el.dataset.service)}`); return; }
    services[el.dataset.service] = n;
  }
  if (!isFinite(defaultAmount) || defaultAmount < 0) { showToast('Enter a default fee of 0 or more'); return; }
  const enabled = document.getElementById('platform-fee-enabled').checked;
  const btn = document.getElementById('save-platform-fee-btn');
  btn.disabled = true;
  try {
    // set() (not merge) on `services` so a blanked field is really removed;
    // the legacy `amount` field is dropped in favour of defaultAmount.
    await db.collection('app_config').doc('platform_fee').set({
      enabled, defaultAmount, services,
      amount: firebase.firestore.FieldValue.delete(),
      updatedBy: auth.currentUser?.email || 'admin',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    // merge keeps old keys inside `services`; overwrite the map explicitly.
    await db.collection('app_config').doc('platform_fee').update({ services });
    const fs = document.getElementById('platform-fee-status');
    if (fs) fs.textContent = `Saved · ${enabled ? 'ON' : 'OFF'}`;
    showToast('Platform fees saved ✓');
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

// ── Partner-specific platform fees (Director only) ───────────────────────────
// app_config/platform_fee.providers = { <providerId>: { amount, label? } }.
// Resolution (mirrors functions/price_helpers.js + the patient app):
//   providers[id] ?? services[type] ?? defaultAmount ?? 0   (0 when disabled).
let _platformFeeCfg = null;   // last app_config/platform_fee data (live listener)
let _pfDraft = {};            // editable copy: id -> {amount, label}
let _pfRemoved = new Set();   // ids removed locally, deleted on Save
let _pfSelected = null;       // {id, name, role, svc}
let _pfCfgUnsub = null;

function startPlatformFeeCfgListener() {
  if (_pfCfgUnsub) return;
  try {
    _pfCfgUnsub = db.collection('app_config').doc('platform_fee').onSnapshot(
      snap => { _platformFeeCfg = snap.exists ? snap.data() : {}; },
      () => {}
    );
  } catch (e) { /* read denied: modal line simply stays hidden */ }
}

function partnerFeeAmountFor(id) {
  const e = _platformFeeCfg && _platformFeeCfg.providers && _platformFeeCfg.providers[id];
  if (e == null) return null;
  const n = Number(typeof e === 'object' ? e.amount : e);
  return isFinite(n) && n >= 0 ? n : null;
}

// Fee the patient pays for a partner right now, ignoring the draft.
function effectivePartnerFee(id, svc) {
  const c = _platformFeeCfg;
  if (!c || c.enabled !== true) return { fee: 0, source: 'fees are switched off' };
  const own = partnerFeeAmountFor(id);
  if (own != null) return { fee: own, source: 'partner-specific' };
  const sv = c.services && c.services[svc];
  if (sv != null && isFinite(Number(sv)) && Number(sv) >= 0) return { fee: Number(sv), source: 'service fee' };
  return { fee: Number(c.defaultAmount != null ? c.defaultAmount : c.amount) || 0, source: 'default fee' };
}

const PF_ROLE_SERVICE = {
  doctor: 'consultation', ambulance: 'ambulance', caregiver: 'caregiver', pharmacy: 'medicine',
  equipment: 'equipment', lab: 'diagnostics', physiotherapy: 'physiotherapy',
  counselling: 'counselling', nutrition: 'nutrition', hospital: 'hospital_op',
};

function pfPartnerCandidates() {
  const out = [];
  (allDoctors || []).forEach(d => out.push({
    id: d.id, name: d.name || 'Unnamed doctor', role: 'Doctor', svc: PF_ROLE_SERVICE.doctor,
    extra: [d.phone, d.email].filter(Boolean).join(' '),
  }));
  Object.keys(PARTNER_ROLES).forEach(role => {
    const cfg = PARTNER_ROLES[role];
    (_partnerData[role] || []).forEach(p => {
      const isAssistant = role === 'caregiver' && p.serviceType === 'care_assistant';
      out.push({
        id: p.id, name: cfg.nameOf(p), role: isAssistant ? 'Care Assistant' : cfg.label,
        svc: isAssistant ? 'care_assistant' : PF_ROLE_SERVICE[role],
        extra: [p.phone, p.driverPhone, p.email].filter(Boolean).join(' '),
      });
    });
  });
  return out;
}

function pfPartnerSearch() {
  const q = (document.getElementById('pf-partner-search').value || '').trim().toLowerCase();
  const box = document.getElementById('pf-partner-results');
  _pfSelected = null;
  const sel = document.getElementById('pf-partner-selected');
  if (sel) sel.textContent = '';
  if (!q) { box.style.display = 'none'; return; }
  const hits = pfPartnerCandidates()
    .filter(c => (c.name + ' ' + c.id + ' ' + c.extra + ' ' + c.role).toLowerCase().includes(q))
    .slice(0, 8);
  box.innerHTML = hits.length ? hits.map(c => `
    <button type="button" data-id="${escHtml(c.id)}" onclick="pfPickPartner(this.dataset.id)"
      style="display:block;width:100%;text-align:left;padding:9px 12px;border:none;background:none;cursor:pointer;border-bottom:1px solid #f0f0f0;">
      <div style="font-size:13px;font-weight:600;">${escHtml(c.name)}</div>
      <div style="font-size:11px;color:#888;">${escHtml(c.role)} &middot; ${escHtml(c.id)}</div>
    </button>`).join('')
    : '<div style="padding:10px 12px;font-size:12px;color:#888;">No matching partner.</div>';
  box.style.display = '';
}

function pfPickPartner(id) {
  const c = pfPartnerCandidates().find(x => x.id === id);
  if (!c) return;
  _pfSelected = c;
  document.getElementById('pf-partner-results').style.display = 'none';
  document.getElementById('pf-partner-search').value = c.name;
  const eff = effectivePartnerFee(c.id, c.svc);
  const draft = _pfDraft[c.id];
  document.getElementById('pf-partner-selected').innerHTML =
    `${escHtml(c.role)} &middot; <code>${escHtml(c.id)}</code> &mdash; current effective fee: <b>&#8377;${eff.fee}</b> (${escHtml(eff.source)})`;
  document.getElementById('pf-partner-amount').value = draft ? draft.amount : '';
}

function pfMarkUnsaved() {
  const st = document.getElementById('pf-partner-status');
  if (st) st.textContent = 'Unsaved changes - press "Save partner fees".';
}

function pfAddProvider() {
  if (!isDirector()) { showToast('Only a Director can change the platform fee.'); return; }
  if (!_pfSelected) { showToast('Search and select a partner first'); return; }
  const raw = document.getElementById('pf-partner-amount').value;
  const n = raw === '' ? NaN : Number(raw);
  if (!isFinite(n) || n < 0) { showToast('Enter a fee of 0 or more'); return; }
  _pfDraft[_pfSelected.id] = { amount: Math.round(n), label: _pfSelected.name, role: _pfSelected.role };
  _pfRemoved.delete(_pfSelected.id);
  _pfSelected = null;
  document.getElementById('pf-partner-search').value = '';
  document.getElementById('pf-partner-amount').value = '';
  document.getElementById('pf-partner-selected').textContent = '';
  renderPartnerFeeTable();
  pfMarkUnsaved();
}

function pfRemoveProvider(id) {
  delete _pfDraft[id];
  _pfRemoved.add(id);
  renderPartnerFeeTable();
  pfMarkUnsaved();
}

function pfEditProvider(id) {
  const e = _pfDraft[id];
  if (!e) return;
  const c = pfPartnerCandidates().find(x => x.id === id);
  _pfSelected = c || { id, name: e.label || id, role: e.role || 'Partner', svc: null };
  document.getElementById('pf-partner-search').value = _pfSelected.name;
  document.getElementById('pf-partner-amount').value = e.amount;
  document.getElementById('pf-partner-amount').focus();
}

function renderPartnerFeeTable() {
  const body = document.getElementById('pf-partner-table');
  if (!body) return;
  const cands = {};
  pfPartnerCandidates().forEach(c => { cands[c.id] = c; });
  const ids = Object.keys(_pfDraft);
  body.innerHTML = ids.length ? ids.map(id => {
    const e = _pfDraft[id], c = cands[id];
    const name = c ? c.name : (e.label || id);
    const role = c ? c.role : (e.role || 'Unknown partner');
    return `<tr>
      <td><div style="font-weight:600;">${escHtml(name)}</div><div style="font-size:11px;color:#888;">${escHtml(id)}</div></td>
      <td>${escHtml(role)}</td>
      <td>&#8377;${escHtml(String(e.amount))}</td>
      <td style="white-space:nowrap;">
        <button type="button" class="btn" data-id="${escHtml(id)}" onclick="pfEditProvider(this.dataset.id)">Edit</button>
        <button type="button" class="btn btn-reject" data-id="${escHtml(id)}" onclick="pfRemoveProvider(this.dataset.id)">Remove</button>
      </td></tr>`;
  }).join('') : '<tr><td colspan="4" style="color:var(--text-muted);">No partner-specific fees.</td></tr>';
}

async function savePartnerFees() {
  if (!isDirector()) { showToast('Only a Director can change the platform fee.'); return; }
  const patch = {};
  for (const [id, e] of Object.entries(_pfDraft)) {
    if (!isFinite(e.amount) || e.amount < 0) { showToast('Invalid fee for ' + (e.label || id)); return; }
    patch[id] = { amount: e.amount, label: String(e.label || '').slice(0, 120) };
  }
  // Nested merge: only the touched ids change, so removing one entry never
  // wipes the others (and concurrent edits to other ids survive).
  _pfRemoved.forEach(id => { if (!(id in patch)) patch[id] = firebase.firestore.FieldValue.delete(); });
  const btn = document.getElementById('pf-partner-save-btn');
  btn.disabled = true;
  try {
    await db.collection('app_config').doc('platform_fee').set({
      providers: patch,
      updatedBy: auth.currentUser?.email || 'admin',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    _pfRemoved = new Set();
    const st = document.getElementById('pf-partner-status');
    if (st) st.textContent = 'Saved';
    showToast('Partner fees saved');
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

async function saveReferralReward() {
  if (!isDirector()) { showToast('Only a Director can change the referral reward.'); return; }
  const rewardAmount = Number(document.getElementById('referral-reward-amount').value || 0);
  const enabled = document.getElementById('referral-reward-enabled').checked;
  if (!isFinite(rewardAmount) || rewardAmount < 0) { showToast('Enter a reward of 0 or more'); return; }
  const btn = document.getElementById('save-referral-reward-btn');
  btn.disabled = true;
  try {
    await db.collection('app_config').doc('referral').set({
      rewardAmount, enabled, updatedBy: auth.currentUser?.email || 'admin',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    const rs = document.getElementById('referral-reward-status');
    if (rs) rs.textContent = `Currently ${enabled ? 'ON' : 'OFF'} · ₹${rewardAmount} to the referrer`;
    showToast('Referral reward saved ✓');
  } catch (err) {
    showToast('Save failed: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

async function saveSettlementFrequency() {
  if (!canMoveMoney()) { showToast('View only: Director or Finance required.'); return; }
  const frequency = document.getElementById('settlement-frequency').value;
  try {
    await db.collection('settlement_config').doc('global').set({
      frequency, updatedBy: auth.currentUser?.email || 'admin',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    showToast('Settlement frequency updated ✓');
  } catch (err) {
    showToast('Update failed: ' + err.message);
  }
}

function exportSettlementsCsv() {
  if (!allSettlements.length) { showToast('No settlements to export'); return; }
  const header = ['Settlement ID', 'Provider ID', 'Provider Name', 'Earnings', 'Platform fee', 'Payable', 'Status', 'Created At'];
  const rows = allSettlements.map(s => {
    const { earnings, commission, payable } = computeSettlementBreakdown(s);
    const providerName = _providerNameCache[s.providerId] || s.providerId || '';
    const created = s.createdAt && s.createdAt.toDate ? s.createdAt.toDate().toISOString() : '';
    return [s.id, s.providerId || '', providerName, earnings.toFixed(2), commission.toFixed(2), payable.toFixed(2), s.status || '', created];
  });
  const csvEscape = v => `"${String(v).replace(/"/g, '""')}"`;
  const csv = [header, ...rows].map(row => row.map(csvEscape).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `settlements_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ============================================
//   WEIGHT-LOSS PLANS (read-only report; Director / Finance / HR via the
//   settlements tab). Source: nutrition_subscriptions (server-written).
// ============================================
let _wlPlans = [];
let _wlPlansLoaded = false;

// Equal share per consultation, remainder paise on the last (mirrors
// splitPayout in functions/plan_helpers.js).
function _wlSplitShares(total, months) {
  const paise = Math.round((Number(total) || 0) * 100);
  if (!(months >= 1)) return [];
  const each = Math.floor(paise / months);
  const out = [];
  for (let i = 1; i <= months; i++) out.push((i === months ? paise - each * (months - 1) : each) / 100);
  return out;
}

function _wlPlanRow(s) {
  const credits = Array.isArray(s.consultations) ? s.consultations : [];
  const count = st => credits.filter(c => c.status === st).length;
  const shares = _wlSplitShares(s.baseTotal, Number(s.months) || credits.length);
  const lapsed = credits.filter(c => c.status === 'lapsed');
  const forfeited = lapsed.reduce((a, c) => a + (shares[(Number(c.index) || 0) - 1] || 0), 0);
  const base = Number(s.baseTotal) || 0;
  const fee = Number(s.platformFee) || 0;
  return {
    id: s.id,
    patient: s.patientName || '',
    phone: s.patientPhone || '',
    dietician: s.nutritionistName || '',
    months: Number(s.months) || credits.length,
    total: base + fee,
    start: s.startDate || '',
    end: s.endsAtDate || '',
    status: s.status || '',
    used: count('completed'),
    booked: count('booked'),
    lapsed: lapsed.length,
    lapsedIdx: lapsed.map(c => c.index).join(' '),
    forfeited: Math.round(forfeited * 100) / 100,
    unusedRefundDue: Number(s.unusedRefundDue) || 0,
    createdAt: s.createdAt,
  };
}

async function loadWeightLossPlans(force) {
  const tbody = document.getElementById('wl-plans-tbody');
  if (!tbody) return;
  if (_wlPlansLoaded && !force) { renderWeightLossPlans(); return; }
  tbody.innerHTML = '<tr><td colspan="11" class="loading">Loading plans...</td></tr>';
  try {
    const snap = await db.collection('nutrition_subscriptions').orderBy('createdAt', 'desc').limit(500).get();
    _wlPlans = snap.docs.map(d => _wlPlanRow({ id: d.id, ...d.data() }));
    _wlPlansLoaded = true;
    renderWeightLossPlans();
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="11" class="loading">Could not load plans: ${escHtml(err.message)}</td></tr>`;
  }
}

function _wlFilteredPlans() {
  const q = (document.getElementById('wl-plans-filter')?.value || '').trim().toLowerCase();
  if (!q) return _wlPlans;
  return _wlPlans.filter(p => [p.patient, p.phone, p.dietician, p.status, p.id].join(' ').toLowerCase().includes(q));
}

function renderWeightLossPlans() {
  const tbody = document.getElementById('wl-plans-tbody');
  if (!tbody) return;
  const rows = _wlFilteredPlans();
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="11" class="loading">No weight-loss plans found.</td></tr>';
    return;
  }
  const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN');
  tbody.innerHTML = rows.map(p => `
    <tr>
      <td>${escHtml(p.patient || '—')}<div style="font-size:11px;color:var(--text-muted,#888);">${escHtml(p.phone)}</div></td>
      <td>${escHtml(p.dietician || '—')}</td>
      <td>${p.months}</td>
      <td>${inr(p.total)}</td>
      <td>${escHtml(p.start || '—')}</td>
      <td>${escHtml(p.end || '—')}</td>
      <td>${escHtml(p.status || '—')}</td>
      <td>${p.used} / ${p.booked} / ${p.lapsed}</td>
      <td>${p.lapsed ? `${p.lapsed} (month ${escHtml(p.lapsedIdx)})` : '—'}</td>
      <td>${p.forfeited > 0 ? inr(p.forfeited) : '—'}</td>
      <td>${p.unusedRefundDue > 0 ? inr(p.unusedRefundDue) : '—'}</td>
    </tr>`).join('');
}

function exportWeightLossPlansCsv() {
  const rows = _wlFilteredPlans();
  if (!rows.length) { showToast('No plans to export'); return; }
  const header = ['Plan ID', 'Patient', 'Phone', 'Dietician', 'Months', 'Total', 'Start', 'End', 'Status',
    'Consultations used', 'Booked', 'Lapsed', 'Lapsed months', 'Forfeited base', 'Unused refund due'];
  const body = rows.map(p => [p.id, p.patient, p.phone, p.dietician, p.months, p.total.toFixed(2), p.start, p.end,
    p.status, p.used, p.booked, p.lapsed, p.lapsedIdx, p.forfeited.toFixed(2), p.unusedRefundDue.toFixed(2)]);
  const csvEscape = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const csv = [header, ...body].map(row => row.map(csvEscape).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `weight_loss_plans_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ============================================
//   REFUNDS
// ============================================
let allRefunds = [];
let _refundLookupPayment = null;

let _refundsListener = null;
// ── Refund requests (customer cancelled AFTER the provider accepted) ────────
let _refundRequestsListener = null;
let allRefundRequests = [];
function loadRefundRequests() {
  if (_refundRequestsListener) return;
  _refundRequestsListener = db.collection('refund_requests').orderBy('createdAt', 'desc').limit(100).onSnapshot(snap => {
    allRefundRequests = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderRefundRequests();
  }, err => {
    console.error('Refund requests load error:', err);
    const tbody = document.getElementById('refund-requests-tbody');
    if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="loading">Failed to load: ${escHtml(err.message)}</td></tr>`;
  });
}

function renderRefundRequests() {
  const tbody = document.getElementById('refund-requests-tbody');
  if (!tbody) return;
  const pending = allRefundRequests.filter(r => r.status === 'pending' || r.status === 'processing').length;
  const countEl = document.getElementById('refund-requests-count');
  if (countEl) countEl.textContent = pending ? `· ${pending} awaiting decision` : '';
  if (!allRefundRequests.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">No refund requests.</td></tr>';
    return;
  }
  const badge = s => s === 'approved' ? inlineBadge('Approved', '#e8f5e9', '#1e8e3e')
    : s === 'rejected' ? inlineBadge('Rejected', '#fce8e6', '#c62828')
    : s === 'processing' ? inlineBadge('Processing', '#e3f2fd', '#1565c0')
    : inlineBadge('Pending', '#fff3e0', '#e65100');
  tbody.innerHTML = allRefundRequests.map(r => {
    const actions = (r.status === 'pending' && !canMoveMoney())
      ? VIEW_ONLY_HTML
      : r.status === 'pending'
      ? `<button class="btn btn-outline" onclick="resolveRefundRequest('${escHtml(r.id)}','approve')"><i class="ti ti-check"></i> Approve</button>
         <button class="btn btn-outline" style="color:var(--danger);" onclick="resolveRefundRequest('${escHtml(r.id)}','reject')"><i class="ti ti-x"></i> Reject</button>`
      : (r.adminNote ? `<span style="font-size:12px;color:var(--text-muted);">${escHtml(r.adminNote)}</span>` : '—');
    return `<tr>
      <td style="font-family:monospace;font-size:11px;">${escHtml((r.bookingCollection || '') + '/' + (r.bookingId || ''))}</td>
      <td style="font-family:monospace;font-size:11px;">${escHtml(r.patientId || '—')}</td>
      <td>${formatCurrency(Number(r.amount) || 0)}</td>
      <td style="max-width:220px;">${escHtml(r.reason || '—')}</td>
      <td>${badge(r.status)}</td>
      <td>${formatDate(r.createdAt)}</td>
      <td style="white-space:nowrap;">${actions}</td>
    </tr>`;
  }).join('');
}

async function resolveRefundRequest(requestId, decision) {
  if (!canMoveMoney()) { showToast('View only: Director or Finance required.'); return; }
  let note = '';
  if (decision === 'reject') {
    note = (prompt('Reason for rejecting this refund (shown to the customer):') || '').trim();
    if (!note) { showToast('A note is required to reject'); return; }
  } else if (!(await showConfirm('Approve this refund? The customer is refunded in full right away.', { title: 'Approve refund', confirmLabel: 'Approve' }))) {
    return;
  }
  try {
    await functions.httpsCallable('resolveRefundRequest')({ requestId, decision, note });
    showToast(decision === 'approve' ? 'Refund approved and issued ✓' : 'Refund request rejected ✓');
  } catch (err) {
    showToast((decision === 'approve' ? 'Approve' : 'Reject') + ' failed: ' + err.message);
  }
}

// Hide money-action controls that the signed-in role cannot perform (HR keeps
// view access to these tabs). Idempotent; called when the tabs load.
function applyMoneyActionVisibility() {
  const show = canMoveMoney();
  ['settlement-freq-group', 'run-settlement-batch-btn', 'bulk-approve-settlements-btn', 'settlement-select-all', 'issue-refund-card']
    .forEach(id => { const el = document.getElementById(id); if (el) el.style.display = show ? '' : 'none'; });
}

function loadRefunds() {
  applyMoneyActionVisibility();
  loadRefundRequests();
  if (_refundsListener) return; // already live
  _refundsListener = db.collection('refunds').orderBy('createdAt', 'desc').limit(REFUNDS_LIST_LIMIT).onSnapshot(async snap => {
    allRefunds = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const uniqueProviderIds = [...new Set(allRefunds.map(r => r.providerId).filter(Boolean))];
    await Promise.all(uniqueProviderIds.map(resolveProviderName));
    renderRefundsList(allRefunds);
  }, err => {
    console.error('Refunds load error:', err);
    const tbody = document.getElementById('refunds-tbody');
    if (tbody) tbody.innerHTML = `<tr><td colspan="7" class="loading">Failed to load: ${escHtml(err.message)}</td></tr>`;
  });
}

function refundStatusBadge(status) {
  if (status === 'recovery_pending') return inlineBadge('⚠ Recovery Needed', '#fff3e0', '#e65100');
  return inlineBadge('Completed', '#e8f5e9', '#1e8e3e');
}

function renderRefundsList(refunds) {
  const tbody = document.getElementById('refunds-tbody');
  if (!tbody) return;
  if (!refunds.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">No refunds issued yet.</td></tr>';
    return;
  }
  tbody.innerHTML = refunds.slice(0, pageShown('refunds')).map(r => {
    const providerName = r.providerId ? (_providerNameCache[r.providerId] || r.providerId) : '—';
    return `<tr>
      <td style="font-family:monospace;font-size:11px;">${escHtml(r.paymentId || '')}</td>
      <td>${escHtml(providerName)}</td>
      <td style="font-family:monospace;font-size:11px;">${escHtml(r.patientId || '—')}</td>
      <td>${formatCurrency(Number(r.amount) || 0)}</td>
      <td style="max-width:220px;">${escHtml(r.reason || '—')}</td>
      <td>${refundStatusBadge(r.status)}</td>
      <td>${formatDate(r.createdAt)}</td>
    </tr>`;
  }).join('') + loadMoreRow('refunds', refunds.length, 7, 'renderRefundsList(allRefunds);') +
    (refunds.length >= REFUNDS_LIST_LIMIT ? `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);font-size:12px;padding:10px;">Showing latest ${REFUNDS_LIST_LIMIT} refunds</td></tr>` : '');
}

async function lookupRefundPayment() {
  const paymentId = document.getElementById('refund-payment-id').value.trim();
  const resultEl = document.getElementById('refund-lookup-result');
  const issueBtn = document.getElementById('issue-refund-btn');
  _refundLookupPayment = null;
  issueBtn.disabled = true;
  if (!paymentId) { showToast('Enter a payment ID first'); return; }
  try {
    const snap = await db.collection('payments').doc(paymentId).get();
    if (!snap.exists) {
      resultEl.style.display = 'block';
      resultEl.innerHTML = `<span style="color:var(--danger);">No payment found with ID "${escHtml(paymentId)}".</span>`;
      return;
    }
    const p = snap.data();
    if (p.status === 'refunded') {
      resultEl.style.display = 'block';
      resultEl.innerHTML = `<span style="color:var(--danger);">This payment was already refunded.</span>`;
      return;
    }
    _refundLookupPayment = { id: paymentId, ...p };
    resultEl.style.display = 'block';
    resultEl.innerHTML = `
      <div><strong>Paid Amount:</strong> ${formatCurrency(Number(p.paidAmount) || 0)}</div>
      <div><strong>Service:</strong> ${escHtml(serviceTypeLabel(p.serviceType || '—'))}</div>
      <div><strong>Status:</strong> ${escHtml(p.status || '—')} / Settlement: ${escHtml(p.settlementStatus || '—')}</div>
      ${p.settlementStatus === 'paid' ? '<div style="color:var(--warning);margin-top:4px;"><i class="ti ti-alert-triangle"></i> Provider already settled — this will create a recovery-pending refund.</div>' : ''}
    `;
    issueBtn.disabled = false;
  } catch (err) {
    resultEl.style.display = 'block';
    resultEl.innerHTML = `<span style="color:var(--danger);">Lookup failed: ${escHtml(err.message)}</span>`;
  }
}

async function submitRefund() {
  if (!canMoveMoney()) { showToast('View only: Director or Finance required.'); return; }
  if (!_refundLookupPayment) { showToast('Look up a payment first'); return; }
  const reason = document.getElementById('refund-reason').value.trim();
  const btn = document.getElementById('issue-refund-btn');
  btn.disabled = true;
  try {
    const res = await functions.httpsCallable('issueRefund')({ paymentId: _refundLookupPayment.id, reason });
    const status = res.data?.status;
    showToast(status === 'recovery_pending'
      ? 'Refund issued — recovery needed from provider on next settlement'
      : 'Refund issued ✓');
    document.getElementById('refund-payment-id').value = '';
    document.getElementById('refund-reason').value = '';
    document.getElementById('refund-lookup-result').style.display = 'none';
    _refundLookupPayment = null;
  } catch (err) {
    showToast('Refund failed: ' + err.message);
  } finally {
    btn.disabled = false;
  }
}

// ============================================
//   REVENUE TAB — SETTLEMENT ENGINE ANALYTICS
//   (Coupon Usage · AOV · Platform Fee by Service · Top Providers · Refund Rate)
//   One-time historical query on dashboard load, same convention as the
//   existing buildRevenueChart()/buildMedicinesChart() etc. above.
// ============================================
async function buildSettlementAnalyticsCharts() {
  let payments = [], refunds = [];
  try {
    const [paySnap, refSnap] = await Promise.all([
      db.collection('payments').get(),
      db.collection('refunds').get(),
    ]);
    payments = paySnap.docs.map(d => ({ id: d.id, ...d.data() }));
    refunds = refSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.error('Settlement analytics load error:', err);
    return;
  }
  buildCouponUsageChart(payments);
  buildAovChart(payments);
  buildCommissionByServiceChart(payments);
  await buildTopProvidersChart(payments);
  buildRefundRateChart(payments, refunds);
}

function buildCouponUsageChart(payments) {
  const ctx = document.getElementById('coupon-usage-chart');
  if (!ctx) return;
  const counts = {};
  payments.forEach(p => { if (p.couponCode) counts[p.couponCode] = (counts[p.couponCode] || 0) + 1; });
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (window._couponUsageChart) window._couponUsageChart.destroy();
  window._couponUsageChart = new Chart(ctx, {
    type: 'bar',
    data: { labels: entries.map(([code]) => code), datasets: [{ label: 'Redemptions', data: entries.map(([, c]) => c), backgroundColor: '#633058', borderRadius: 6 }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: 'rgba(0,0,0,0.05)' } } },
    },
  });
}

function buildAovChart(payments) {
  const ctx = document.getElementById('aov-chart');
  if (!ctx) return;
  const months = getLast6Months();
  const data = months.map(m => {
    const start = new Date(m.year, m.month, 1);
    const end = new Date(m.year, m.month + 1, 1);
    const inMonth = payments.filter(p => {
      if (p.status !== 'completed') return false;
      const d = p.createdAt?.toDate ? p.createdAt.toDate() : new Date(p.createdAt || 0);
      return d >= start && d < end;
    });
    if (!inMonth.length) return 0;
    return inMonth.reduce((s, p) => s + (Number(p.paidAmount) || 0), 0) / inMonth.length;
  });
  if (window._aovChart) window._aovChart.destroy();
  window._aovChart = new Chart(ctx, {
    type: 'line',
    data: { labels: months.map(m => m.label), datasets: [{ label: 'Avg Order Value', data, borderColor: '#F9943B', backgroundColor: 'rgba(249,148,59,0.12)', fill: true, tension: 0.4, pointRadius: 4, pointBackgroundColor: '#F9943B' }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => ' ₹' + ctx.parsed.y.toFixed(0) } } },
      scales: { x: { grid: { display: false } }, y: { ticks: { callback: v => '₹' + formatShort(v) }, grid: { color: 'rgba(0,0,0,0.05)' } } },
    },
  });
}

function buildCommissionByServiceChart(payments) {
  const ctx = document.getElementById('commission-by-service-chart');
  if (!ctx) return;
  const totals = {};
  payments.filter(p => p.status === 'completed').forEach(p => {
    const st = p.serviceType || 'other';
    totals[st] = (totals[st] || 0) + paymentPlatformFee(p);
  });
  const labels = Object.keys(totals);
  const colors = ['#522546', '#633058', '#F9943B', '#1e8e3e', '#1565c0', '#f57f17', '#c62828'];
  if (window._commByServiceChart) window._commByServiceChart.destroy();
  window._commByServiceChart = new Chart(ctx, {
    type: 'pie',
    data: {
      labels: labels.map(serviceTypeLabel),
      datasets: [{ data: labels.map(l => totals[l]), backgroundColor: labels.map((_, i) => colors[i % colors.length]) }],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { position: 'right', labels: { font: { size: 11 }, boxWidth: 10 } },
        tooltip: { callbacks: { label: ctx => ` ${ctx.label}: ₹${ctx.parsed.toLocaleString('en-IN')}` } },
      },
    },
  });
}

async function buildTopProvidersChart(payments) {
  const ctx = document.getElementById('top-providers-chart');
  if (!ctx) return;
  const totals = {};
  payments.forEach(p => {
    if (!p.providerId) return;
    totals[p.providerId] = (totals[p.providerId] || 0) + (Number(p.providerAmount) || 0);
  });
  const top = Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const names = await Promise.all(top.map(([pid]) => resolveProviderName(pid)));
  if (window._topProvidersChart) window._topProvidersChart.destroy();
  window._topProvidersChart = new Chart(ctx, {
    type: 'bar',
    data: { labels: names, datasets: [{ label: 'Earnings', data: top.map(([, v]) => v), backgroundColor: '#522546', borderRadius: 6 }] },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => ' ₹' + ctx.parsed.x.toLocaleString('en-IN') } } },
      scales: { x: { grid: { color: 'rgba(0,0,0,0.05)' }, ticks: { callback: v => '₹' + formatShort(v) } }, y: { grid: { display: false }, ticks: { font: { size: 11 } } } },
    },
  });
}

function buildRefundRateChart(payments, refunds) {
  const ctx = document.getElementById('refund-rate-chart');
  if (!ctx) return;
  const months = getLast6Months();
  const data = months.map(m => {
    const start = new Date(m.year, m.month, 1);
    const end = new Date(m.year, m.month + 1, 1);
    const inMonthPayments = payments.filter(p => {
      const d = p.createdAt?.toDate ? p.createdAt.toDate() : new Date(p.createdAt || 0);
      return d >= start && d < end;
    });
    const inMonthRefunds = refunds.filter(r => {
      const d = r.createdAt?.toDate ? r.createdAt.toDate() : new Date(r.createdAt || 0);
      return d >= start && d < end;
    });
    if (!inMonthPayments.length) return 0;
    return Number(((inMonthRefunds.length / inMonthPayments.length) * 100).toFixed(1));
  });
  if (window._refundRateChart) window._refundRateChart.destroy();
  window._refundRateChart = new Chart(ctx, {
    type: 'line',
    data: { labels: months.map(m => m.label), datasets: [{ label: 'Refund Rate %', data, borderColor: '#C62828', backgroundColor: 'rgba(198,40,40,0.1)', fill: true, tension: 0.4, pointRadius: 4, pointBackgroundColor: '#C62828' }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: ctx => ' ' + ctx.parsed.y + '%' } } },
      scales: { x: { grid: { display: false } }, y: { ticks: { callback: v => v + '%' }, grid: { color: 'rgba(0,0,0,0.05)' } } },
    },
  });
}

// ============================================
//   TAB WIRING — Payment Distribution & Settlement Engine
//   Lazy-init guards for the branches folded into the canonical switchTab()
//   above (coupons/campaigns/settlements/refunds).
// ============================================
let _couponsInited = false;
let _campaignsInited = false;
let _settlementsInited = false;
let _refundsInited = false;


// ============================================
//   ACCOUNT DELETION REQUESTS (Director only)
// ============================================

let _deletionListener = null;
let _deletionRequests = [];

function loadDeletionRequests() {
  if (_deletionListener || !isDirector()) return;
  _deletionListener = db.collection('deletion_requests').onSnapshot(snap => {
    _deletionRequests = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    _deletionRequests.sort((a, b) => (b.requestedAt?.toMillis?.() || 0) - (a.requestedAt?.toMillis?.() || 0));
    const pending = _deletionRequests.filter(r => r.status === 'pending').length;
    const badge = document.getElementById('nav-deletion-count');
    if (badge) { badge.textContent = pending; badge.style.display = pending > 0 ? 'inline' : 'none'; }
    renderDeletionRequests();
  }, err => {
    _deletionListener = null;
    console.error('deletion_requests listener', err);
    const tbody = document.getElementById('deletion-tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="loading">Could not load requests.</td></tr>';
  });
}

function renderDeletionRequests() {
  const tbody = document.getElementById('deletion-tbody');
  if (!tbody) return;
  const filter = document.getElementById('deletion-filter')?.value || 'pending';
  const rows = _deletionRequests.filter(r => filter === 'all' || r.status === filter);
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="loading">No requests.</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(r => {
    const when = r.requestedAt?.toDate ? r.requestedAt.toDate().toLocaleString('en-IN') : '-';
    const who = [r.phone, r.email].filter(Boolean).join(' / ') || r.uid;
    const canAct = r.status === 'pending' || r.status === 'failed';
    const errs = r.status === 'failed' && (r.errors || []).length
      ? `<div style="font-size:11px;color:#c62828;">${escHtml(r.errors.join('; ')).slice(0, 200)}</div>` : '';
    const actions = canAct
      ? `<button class="btn btn-reject" onclick="processDeletion('${escHtml(r.id)}','approve')">${r.status === 'failed' ? 'Retry delete' : 'Approve &amp; delete'}</button>
         <button class="btn btn-outline" onclick="processDeletion('${escHtml(r.id)}','reject')">Reject</button>`
      : '-';
    return `<tr>
      <td>${escHtml(who)}<div style="font-size:11px;color:#888;">${escHtml(r.id)}</div></td>
      <td>${escHtml(r.role || '-')}</td>
      <td>${escHtml(r.source || '-')}</td>
      <td>${escHtml(when)}</td>
      <td>${escHtml(r.status || '-')}${errs}</td>
      <td>${actions}</td>
    </tr>`;
  }).join('');
}

async function processDeletion(uid, action) {
  if (!isDirector()) { showToast('Only a Director can process deletions.'); return; }
  let reason = '';
  if (action === 'approve') {
    if (!confirm('Permanently erase this account and its personal data? This cannot be undone.')) return;
  } else {
    reason = prompt('Reason for rejecting (optional):') ?? null;
    if (reason === null) return;
  }
  withCooldown('deletion-' + uid, async () => {
    try {
      showToast(action === 'approve' ? 'Deleting account data...' : 'Rejecting...');
      await functions.httpsCallable('processAccountDeletion')({ uid, action, reason });
      showToast(action === 'approve' ? 'Account deleted.' : 'Request rejected.');
    } catch (e) {
      console.error('processAccountDeletion', e);
      showToast(e.message || 'Could not process request.');
    }
  });
}
