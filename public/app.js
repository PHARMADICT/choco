/* Dubai Pharmacy Sales Tracker — Main Application Logic (app.js)
 * Plain vanilla JavaScript, compatible with iOS Safari 16+ and Chrome.
 * Zero build step required.
 *
 * Offline-first persistence order:
 *   1. IndexedDB (rxSalesDB)
 *   2. localStorage fallback
 *   3. Firebase Firestore live sync (anonymous auth + onSnapshot + offline queue flush)
 */

/* ------------------------------------------------------------------
 * FIREBASE CONFIG (safe to keep web config values in client JS).
 * Replace each PASTE_... value with your Firebase Project settings ->
 * General -> Your apps -> Web (</>) -> Script tag config values.
 * Enable Authentication -> Sign-in method -> Anonymous.
 * ------------------------------------------------------------------ */
var FIREBASE_CONFIG = {
  apiKey: 'PASTE_API_KEY',
  authDomain: 'PASTE_AUTH_DOMAIN',
  projectId: 'PASTE_PROJECT_ID',
  storageBucket: 'PASTE_STORAGE_BUCKET',
  messagingSenderId: 'PASTE_MESSAGING_SENDER_ID',
  appId: 'PASTE_APP_ID'
};

(function () {
  'use strict';

  var DATA = window.PHARM_DATA;
  var SCHEMA_VERSION = 2;
  var STORAGE_KEY = 'rx_sales_tracker_state_v2';
  var IDB_NAME = 'rxSalesDB';
  var IDB_STORE = 'kv';
  var IDB_KEY = 'app_state';
  var QUEUE_KEY = 'rx_sales_offline_queue_v2';
  var MAX_UNDO = 100;
  var BUFFER_MS = 3000;
  var TAP_GUARD_MS = 450;

  /* ---------------------------------------------------------------
   * Core Utilities & Deterministic Identifiers
   * --------------------------------------------------------------- */
  function $(id) { return document.getElementById(id); }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function nowTime() {
    var d = new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fmtMoney(n) {
    var v = Number(n);
    if (!isFinite(v)) v = 0;
    return v.toFixed(2);
  }

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function getDeviceId() {
    try {
      var id = localStorage.getItem('rx_device_id');
      if (!id) {
        id = 'dev_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
        localStorage.setItem('rx_device_id', id);
      }
      return id;
    } catch (e) {
      return 'dev_mem_' + Date.now().toString(36);
    }
  }

  var DEVICE_ID = getDeviceId();

  /* FNV-1a 32-bit hash for deterministic fp() and tie-breaking */
  function hashStr(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  /* Deterministic entry ID: fp(date, fullName, price, place)
   * Same date + item + price + store merges into one row. Never creates duplicate rows.
   */
  function fp(date, fullName, price, place) {
    var normDate = normalizeDate(date) || todayISO();
    var normName = String(fullName || '').trim().toUpperCase().replace(/\s+/g, ' ');
    var normPrice = fmtMoney(price);
    var normPlace = String(place || '').trim().toUpperCase().replace(/\s+/g, ' ');
    return 'e_' + normDate.replace(/-/g, '') + '_' + hashStr(normDate + '|' + normName + '|' + normPrice + '|' + normPlace);
  }

  /* Deterministic conflict comparator: updatedAt, then updatedBy, then hash. Newest wins. */
  function cmp(a, b) {
    var ta = (a && Number(a.updatedAt)) || 0;
    var tb = (b && Number(b.updatedAt)) || 0;
    if (ta !== tb) return ta - tb;
    var ba = (a && String(a.updatedBy || '')) || '';
    var bb = (b && String(b.updatedBy || '')) || '';
    if (ba !== bb) return ba < bb ? -1 : 1;
    var ha = hashStr(JSON.stringify(a || {}));
    var hb = hashStr(JSON.stringify(b || {}));
    if (ha !== hb) return ha < hb ? -1 : 1;
    return 0;
  }

  /* Normalize DD-MM-YYYY, DD/MM/YYYY, YYYY-MM-DD, YYYY/MM/DD to YYYY-MM-DD */
  function normalizeDate(raw) {
    if (!raw) return '';
    var s = String(raw).trim();
    var m1 = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/.exec(s);
    if (m1) {
      var y1 = m1[1], mo1 = pad2(parseInt(m1[2], 10)), d1 = pad2(parseInt(m1[3], 10));
      if (parseInt(mo1, 10) >= 1 && parseInt(mo1, 10) <= 12 && parseInt(d1, 10) >= 1 && parseInt(d1, 10) <= 31) {
        return y1 + '-' + mo1 + '-' + d1;
      }
    }
    var m2 = /^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/.exec(s);
    if (m2) {
      var d2 = pad2(parseInt(m2[1], 10)), mo2 = pad2(parseInt(m2[2], 10)), y2 = m2[3];
      if (parseInt(mo2, 10) >= 1 && parseInt(mo2, 10) <= 12 && parseInt(d2, 10) >= 1 && parseInt(d2, 10) <= 31) {
        return y2 + '-' + mo2 + '-' + d2;
      }
    }
    return '';
  }

  function formatDMY(iso) {
    var d = normalizeDate(iso);
    if (!d) return String(iso || '');
    var parts = d.split('-');
    return parts[2] + '-' + parts[1] + '-' + parts[0];
  }

  function brandFullName(brandCode) {
    var code = String(brandCode || '').trim().toUpperCase();
    return (DATA.BRAND_PREFIXES && DATA.BRAND_PREFIXES[code]) || code || 'ITEM';
  }

  function makeGeneratedNames(brandCode, name) {
    var b = String(brandCode || '').trim().toUpperCase();
    var prefix = brandFullName(b);
    var cleanName = String(name || '').trim();
    var shortPart = cleanName.length > 16 ? cleanName.slice(0, 16).trim() : cleanName;
    var shortName = (b ? b + ' ' : '') + shortPart;
    var fullName = cleanName.toUpperCase().indexOf(prefix.toUpperCase() + ' ') === 0
      ? cleanName
      : (prefix ? prefix + ' ' : '') + cleanName;
    return { short: shortName.trim(), full: fullName.trim() };
  }

  function resolveBrandFromDescription(desc) {
    var upper = String(desc || '').toUpperCase();
    var prefixes = DATA.BRAND_PREFIXES || {};
    var keys = Object.keys(prefixes);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var full = prefixes[k].toUpperCase();
      if (upper.indexOf(full) === 0 || upper.indexOf(k + ' ') === 0) return k;
    }
    for (var j = 0; j < state.catalog.length; j++) {
      var item = state.catalog[j];
      if (item.full && upper.indexOf(item.full.toUpperCase()) !== -1) return item.brand;
    }
    var first = upper.split(/\s+/)[0] || 'GEN';
    return first.replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'GEN';
  }

  /* Promo pricing helper: active ONLY inside promoFrom..promoUntil and promoOn !== false */
  function isPromoActive(item, dateISO) {
    if (!item || item.promoOn === false) return false;
    var pp = Number(item.promoPrice);
    var op = Number(item.price);
    if (!isFinite(pp) || pp <= 0 || pp >= op) return false;
    var d = normalizeDate(dateISO) || todayISO();
    var from = normalizeDate(item.promoFrom);
    var until = normalizeDate(item.promoUntil);
    if (from && d < from) return false;
    if (until && d > until) return false;
    return true;
  }

  function getEffectivePricing(item, dateISO) {
    var orig = round2(item.price);
    if (isPromoActive(item, dateISO)) {
      var pp = round2(item.promoPrice);
      var pctOff = orig > 0 ? Math.round((1 - pp / orig) * 100) : 0;
      var remark = (item.promoLabel && String(item.promoLabel).trim())
        ? String(item.promoLabel).trim()
        : ('PROMO ' + pctOff + '% OFF (was ' + fmtMoney(orig) + ')');
      return { price: pp, orig: orig, promo: remark, onPromo: true };
    }
    return { price: orig, orig: null, promo: '', onPromo: false };
  }

  /* ---------------------------------------------------------------
   * Default State, Sanitizer & Catalog Migration
   * --------------------------------------------------------------- */
  function createDefaultState() {
    var stores = DATA.DEFAULT_STORES.slice();
    return {
      schemaVersion: SCHEMA_VERSION,
      catalogVersion: DATA.CATALOG_VERSION,
      catalog: deepClone(DATA.DEFAULT_CATALOG),
      entries: {}, // keyed by fp() id
      meta: {
        activeDate: todayISO(),
        activeStore: stores[0] || 'DUBAI MALL',
        storeList: stores,
        storeNames: {}, // dateISO -> store name for that date
        historyMeta: {}, // dateISO -> { reportSentDate, amountReceived }
        globalPct: 10,
        workspaceId: 'dubai-rep',
        promoFrom: DATA.PROMO_FROM,
        promoUntil: DATA.PROMO_UNTIL,
        sortMode: 'most',
        updatedAt: 0,
        updatedBy: DEVICE_ID
      }
    };
  }

  function sanitizeCatalogItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var brand = String(raw.brand || 'GEN').trim().toUpperCase().slice(0, 8);
    var name = String(raw.name || '').trim().slice(0, 100);
    if (!name) return null;
    var price = round2(Math.max(0, Number(raw.price) || 0));
    var promoPrice = round2(Math.max(0, Number(raw.promoPrice) || 0));
    var gen = makeGeneratedNames(brand, name);
    var img = (typeof raw.img === 'string' && raw.img.indexOf('data:image/') === 0 && raw.img.length < 180000)
      ? raw.img
      : '';
    return {
      id: String(raw.id || ('item_' + hashStr(brand + '|' + name))).slice(0, 64),
      brand: brand,
      name: name,
      short: String(raw.short || gen.short).trim().slice(0, 40),
      full: String(raw.full || gen.full).trim().slice(0, 120),
      price: price,
      promoPrice: promoPrice,
      promoFrom: normalizeDate(raw.promoFrom) || '',
      promoUntil: normalizeDate(raw.promoUntil) || '',
      promoOn: raw.promoOn !== false,
      promoLabel: String(raw.promoLabel || '').trim().slice(0, 60),
      img: img,
      updatedAt: Number(raw.updatedAt) || 0,
      updatedBy: String(raw.updatedBy || '')
    };
  }

  function sanitizeEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var date = normalizeDate(raw.date);
    if (!date) return null;
    var fullName = String(raw.fullName || raw.name || '').trim().slice(0, 120);
    if (!fullName) return null;
    var price = round2(Math.max(0, Number(raw.price) || 0));
    var qty = Math.max(1, Math.round(Number(raw.qty) || 1));
    var place = String(raw.place || raw.store || '').trim().slice(0, 60) || 'DUBAI MALL';
    var pct = Math.min(100, Math.max(0, raw.pct !== undefined && raw.pct !== null && raw.pct !== '' ? Number(raw.pct) : 10));
    if (!isFinite(pct)) pct = 10;
    var orig = (raw.orig !== undefined && raw.orig !== null && raw.orig !== '' && Number(raw.orig) > 0)
      ? round2(Number(raw.orig))
      : null;
    var promo = String(raw.promo || '').trim().slice(0, 80);
    var brand = String(raw.brand || resolveBrandFromDescription(fullName)).trim().toUpperCase().slice(0, 8);
    var time = String(raw.time || nowTime()).trim().slice(0, 10);
    var id = fp(date, fullName, price, place);
    return {
      id: id,
      date: date,
      time: time,
      brand: brand,
      fullName: fullName,
      qty: qty,
      price: price,
      orig: orig,
      pct: round2(pct),
      place: place,
      promo: promo,
      deleted: !!raw.deleted,
      updatedAt: Number(raw.updatedAt) || Date.now(),
      updatedBy: String(raw.updatedBy || DEVICE_ID)
    };
  }

  /* Same sanitizer used by both Firestore sync and JSON Restore */
  function sanitizeState(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!raw.catalog && !raw.entries && !raw.meta) return null;
    if (raw.catalog !== undefined && !Array.isArray(raw.catalog)) return null;
    if (raw.entries !== undefined && (typeof raw.entries !== 'object' || raw.entries === null)) return null;

    var base = createDefaultState();
    var out = {
      schemaVersion: SCHEMA_VERSION,
      catalogVersion: Number(raw.catalogVersion) || 0,
      catalog: [],
      entries: {},
      meta: deepClone(base.meta)
    };

    if (Array.isArray(raw.catalog) && raw.catalog.length > 0) {
      var seenIds = {};
      raw.catalog.forEach(function (item) {
        var clean = sanitizeCatalogItem(item);
        if (clean && !seenIds[clean.id]) {
          seenIds[clean.id] = true;
          out.catalog.push(clean);
        }
      });
    }
    if (out.catalog.length === 0) {
      out.catalog = deepClone(DATA.DEFAULT_CATALOG);
      out.catalogVersion = DATA.CATALOG_VERSION;
    }

    if (raw.entries && typeof raw.entries === 'object') {
      var entryList = Array.isArray(raw.entries) ? raw.entries : Object.keys(raw.entries).map(function (k) { return raw.entries[k]; });
      entryList.forEach(function (e) {
        var ce = sanitizeEntry(e);
        if (!ce) return;
        var prev = out.entries[ce.id];
        if (!prev || cmp(ce, prev) >= 0) {
          out.entries[ce.id] = ce;
        }
      });
    }

    if (raw.meta && typeof raw.meta === 'object') {
      var m = raw.meta;
      out.meta.activeDate = normalizeDate(m.activeDate) || todayISO();
      var sl = Array.isArray(m.storeList)
        ? m.storeList.map(function (s) { return String(s || '').trim().slice(0, 60); }).filter(Boolean)
        : [];
      // deduplicate case-insensitively
      var uniqueStores = [];
      var seenS = {};
      sl.forEach(function (s) {
        var key = s.toUpperCase();
        if (!seenS[key]) { seenS[key] = true; uniqueStores.push(s); }
      });
      out.meta.storeList = uniqueStores.length ? uniqueStores : DATA.DEFAULT_STORES.slice();
      out.meta.activeStore = String(m.activeStore || '').trim().slice(0, 60) || out.meta.storeList[0];

      out.meta.storeNames = {};
      if (m.storeNames && typeof m.storeNames === 'object') {
        Object.keys(m.storeNames).forEach(function (d) {
          var nd = normalizeDate(d);
          if (nd) out.meta.storeNames[nd] = String(m.storeNames[d] || '').trim().slice(0, 60);
        });
      }

      out.meta.historyMeta = {};
      if (m.historyMeta && typeof m.historyMeta === 'object') {
        Object.keys(m.historyMeta).forEach(function (d) {
          var nd = normalizeDate(d);
          var hm = m.historyMeta[d];
          if (nd && hm && typeof hm === 'object') {
            out.meta.historyMeta[nd] = {
              reportSentDate: normalizeDate(hm.reportSentDate) || '',
              amountReceived: round2(Math.max(0, Number(hm.amountReceived) || 0))
            };
          }
        });
      }

      var gp = Number(m.globalPct);
      out.meta.globalPct = isFinite(gp) && gp >= 0 && gp <= 100 ? round2(gp) : 10;
      out.meta.workspaceId = String(m.workspaceId || 'dubai-rep').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'dubai-rep';
      out.meta.promoFrom = normalizeDate(m.promoFrom) || DATA.PROMO_FROM;
      out.meta.promoUntil = normalizeDate(m.promoUntil) || DATA.PROMO_UNTIL;
      out.meta.sortMode = m.sortMode === 'az' ? 'az' : 'most';
      out.meta.updatedAt = Number(m.updatedAt) || 0;
      out.meta.updatedBy = String(m.updatedBy || DEVICE_ID);
    }

    return out;
  }

  /* Runs once per CATALOG_VERSION without overwriting past sales */
  function migrateCatalog(st) {
    if (!st) return st;
    var targetVer = DATA.CATALOG_VERSION;
    if ((Number(st.catalogVersion) || 0) >= targetVer) return st;

    var existingById = {};
    (st.catalog || []).forEach(function (item) { existingById[item.id] = item; });

    var merged = [];
    var seen = {};
    DATA.DEFAULT_CATALOG.forEach(function (defItem) {
      var prev = existingById[defItem.id];
      if (prev) {
        merged.push(Object.assign({}, deepClone(defItem), {
          img: prev.img || '',
          promoOn: prev.promoOn !== undefined ? prev.promoOn : defItem.promoOn,
          promoPrice: prev.promoPrice > 0 ? prev.promoPrice : defItem.promoPrice,
          promoFrom: prev.promoFrom || defItem.promoFrom,
          promoUntil: prev.promoUntil || defItem.promoUntil
        }));
      } else {
        merged.push(deepClone(defItem));
      }
      seen[defItem.id] = true;
    });

    // Preserve any user-created custom tiles
    (st.catalog || []).forEach(function (item) {
      if (!seen[item.id]) merged.push(item);
    });

    st.catalog = merged;
    st.catalogVersion = targetVer;
    return st;
  }

  /* ---------------------------------------------------------------
   * Offline-First Storage: IndexedDB -> localStorage fallback -> Firebase
   * --------------------------------------------------------------- */
  var idbHandle = null;

  function openIDB() {
    return new Promise(function (resolve) {
      if (!('indexedDB' in window)) return resolve(null);
      try {
        var req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = function (e) {
          var db = e.target.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = function () { idbHandle = req.result; resolve(idbHandle); };
        req.onerror = function () { resolve(null); };
      } catch (e) {
        resolve(null);
      }
    });
  }

  function idbGet(key) {
    return new Promise(function (resolve) {
      if (!idbHandle) return resolve(null);
      try {
        var tx = idbHandle.transaction(IDB_STORE, 'readonly');
        var req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { resolve(null); };
      } catch (e) {
        resolve(null);
      }
    });
  }

  function idbSet(key, val) {
    return new Promise(function (resolve) {
      if (!idbHandle) return resolve(false);
      try {
        var tx = idbHandle.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(val, key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
      } catch (e) {
        resolve(false);
      }
    });
  }

  function saveLocal() {
    var payload = deepClone(state);
    idbSet(IDB_KEY, payload);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
      // Fallback: strip tile photos if localStorage quota is tight (IDB still has full copy)
      try {
        var slim = deepClone(payload);
        slim.catalog.forEach(function (c) { c.img = ''; });
        localStorage.setItem(STORAGE_KEY, JSON.stringify(slim));
      } catch (e2) {}
    }
  }

  async function loadLocal() {
    await openIDB();
    var loaded = await idbGet(IDB_KEY);
    if (!loaded) {
      try {
        var raw = localStorage.getItem(STORAGE_KEY);
        if (raw) loaded = JSON.parse(raw);
      } catch (e) {}
    }
    var clean = sanitizeState(loaded);
    if (!clean) clean = createDefaultState();
    return migrateCatalog(clean);
  }

  /* ---------------------------------------------------------------
   * Firebase Firestore Sync (Anonymous Auth + onSnapshot + Offline Queue)
   * --------------------------------------------------------------- */
  var fb = {
    configured: false,
    online: false,
    app: null,
    auth: null,
    db: null,
    mod: null,
    unsub: null,
    user: null,
    pushTimer: null
  };

  function isFirebaseConfigured() {
    return FIREBASE_CONFIG &&
      FIREBASE_CONFIG.apiKey &&
      FIREBASE_CONFIG.projectId &&
      FIREBASE_CONFIG.apiKey.indexOf('PASTE_') !== 0 &&
      FIREBASE_CONFIG.projectId.indexOf('PASTE_') !== 0;
  }

  function setSyncLabel(text, cls) {
    var el = $('syncIndicator');
    if (!el) return;
    el.textContent = text;
    el.className = 'sync-note' + (cls ? ' ' + cls : '');
  }

  function readQueue() {
    try {
      var raw = localStorage.getItem(QUEUE_KEY);
      var parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function writeQueue(q) {
    try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch (e) {}
  }

  function queueWorkspaceSync() {
    var q = readQueue();
    q[state.meta.workspaceId] = Date.now();
    writeQueue(q);
  }

  function mark() {
    state.meta.updatedAt = Date.now();
    state.meta.updatedBy = DEVICE_ID;
    saveLocal();
    queueWorkspaceSync();
    schedulePush();
  }

  function schedulePush() {
    if (!fb.configured || !fb.db || !fb.user) return;
    clearTimeout(fb.pushTimer);
    fb.pushTimer = setTimeout(flushSyncQueue, 600);
  }

  async function flushSyncQueue() {
    if (!fb.configured || !fb.db || !fb.user || !navigator.onLine) return;
    var wsId = state.meta.workspaceId;
    if (!wsId) return;
    setSyncLabel('Syncing…', '');
    try {
      var F = fb.mod;
      var ref = F.doc(fb.db, 'workspaces', wsId);
      await F.setDoc(ref, {
        schemaVersion: SCHEMA_VERSION,
        catalogVersion: state.catalogVersion,
        catalog: state.catalog,
        entries: state.entries,
        meta: state.meta,
        updatedAt: state.meta.updatedAt,
        updatedBy: DEVICE_ID
      }, { merge: false });
      var q = readQueue();
      delete q[wsId];
      writeQueue(q);
      setSyncLabel('Synced', 'synced');
    } catch (err) {
      setSyncLabel('Offline Queue', 'offline');
    }
  }

  function mergeRemoteState(remoteRaw) {
    var remote = sanitizeState(remoteRaw);
    if (!remote) return false;
    var changed = false;

    // Merge entries deterministically with cmp()
    Object.keys(remote.entries).forEach(function (id) {
      var re = remote.entries[id];
      var le = state.entries[id];
      if (!le || cmp(re, le) > 0) {
        state.entries[id] = re;
        changed = true;
      }
    });

    // Merge catalog & meta using cmp() on updatedAt/updatedBy
    var localMetaCmp = { updatedAt: state.meta.updatedAt || 0, updatedBy: state.meta.updatedBy || '' };
    var remoteMetaCmp = { updatedAt: remote.meta.updatedAt || 0, updatedBy: remote.meta.updatedBy || '' };
    if (cmp(remoteMetaCmp, localMetaCmp) > 0) {
      state.catalog = remote.catalog;
      state.catalogVersion = Math.max(state.catalogVersion || 0, remote.catalogVersion || 0);
      var keepDate = state.meta.activeDate;
      var keepWs = state.meta.workspaceId;
      state.meta = remote.meta;
      state.meta.activeDate = keepDate;
      state.meta.workspaceId = keepWs;
      changed = true;
    }

    if (changed) {
      saveLocal();
      if (!bufferState) renderAll();
    }
    return changed;
  }

  function subscribeWorkspace() {
    if (!fb.configured || !fb.db || !fb.user) return;
    if (fb.unsub) { fb.unsub(); fb.unsub = null; }
    var wsId = state.meta.workspaceId || 'dubai-rep';
    var F = fb.mod;
    var ref = F.doc(fb.db, 'workspaces', wsId);
    fb.unsub = F.onSnapshot(ref, function (snap) {
      if (snap.metadata && snap.metadata.hasPendingWrites) return;
      if (snap.exists()) {
        mergeRemoteState(snap.data());
      }
      var q = readQueue();
      if (q[wsId]) flushSyncQueue();
      else setSyncLabel('Synced', 'synced');
    }, function () {
      setSyncLabel('Offline', 'offline');
    });
  }

  async function initFirebase() {
    if (!isFirebaseConfigured()) {
      fb.configured = false;
      setSyncLabel(navigator.onLine ? 'Local' : 'Offline', navigator.onLine ? '' : 'offline');
      return;
    }
    if (!navigator.onLine) {
      setSyncLabel('Offline', 'offline');
      return;
    }
    fb.configured = true;
    setSyncLabel('Connecting…', '');
    try {
      var modules = await Promise.all([
        import('https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js'),
        import('https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js')
      ]);
      var appMod = modules[0], authMod = modules[1], fsMod = modules[2];
      fb.app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(FIREBASE_CONFIG);
      fb.auth = authMod.getAuth(fb.app);
      fb.db = fsMod.getFirestore(fb.app);
      fb.mod = fsMod;

      authMod.onAuthStateChanged(fb.auth, function (user) {
        fb.user = user;
        if (user) {
          subscribeWorkspace();
          flushSyncQueue();
        }
      });

      if (!fb.auth.currentUser) {
        await authMod.signInAnonymously(fb.auth);
      }
    } catch (e) {
      setSyncLabel('Offline', 'offline');
    }
  }

  /* ---------------------------------------------------------------
   * Application State & 100-Step Undo / Redo
   * --------------------------------------------------------------- */
  var state = createDefaultState();
  var undoStack = [];
  var redoStack = [];
  var activeTab = 'entries';
  var selectedBrand = 'ALL';
  var searchQuery = '';
  var toastTimer = null;
  var confirmCallback = null;

  /* Delay-show tap buffer & 450 ms tap guard */
  var lastTileTapMs = 0;
  var bufferState = null; // { itemId, fullName, brand, price, orig, promo, date, place, pct, qty, startedAt, timer }
  var bufferRaf = null;
  var pendingPhotoData = '';

  function snap() {
    undoStack.push(JSON.stringify(state));
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack.length = 0;
    updateUndoButtons();
  }

  function updateUndoButtons() {
    $('btnUndo').disabled = undoStack.length === 0;
    $('btnRedo').disabled = redoStack.length === 0;
  }

  function doUndo() {
    if (bufferState) {
      cancelBuffer();
      showToast('Cancelled pending tap');
      return;
    }
    if (!undoStack.length) return;
    redoStack.push(JSON.stringify(state));
    var prev = sanitizeState(JSON.parse(undoStack.pop()));
    if (prev) {
      state = prev;
      mark();
      renderAll();
      updateUndoButtons();
      showToast('Undid last change');
    }
  }

  function doRedo() {
    if (!redoStack.length) return;
    undoStack.push(JSON.stringify(state));
    var next = sanitizeState(JSON.parse(redoStack.pop()));
    if (next) {
      state = next;
      mark();
      renderAll();
      updateUndoButtons();
      showToast('Redid change');
    }
  }

  function showToast(msg, offerUndo) {
    var bar = $('toastBar');
    $('toastMsg').textContent = msg;
    var u = $('toastUndo');
    u.classList.toggle('hidden', !offerUndo);
    bar.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      bar.classList.add('hidden');
    }, offerUndo ? 4500 : 2800);
  }

  /* Live entry list helper (excludes soft-deleted rows) */
  function activeEntries() {
    var list = [];
    Object.keys(state.entries).forEach(function (id) {
      var e = state.entries[id];
      if (e && !e.deleted) list.push(e);
    });
    return list;
  }

  function entriesForDate(dateISO) {
    return activeEntries()
      .filter(function (e) { return e.date === dateISO; })
      .sort(function (a, b) {
        return (a.time || '').localeCompare(b.time || '') || a.fullName.localeCompare(b.fullName);
      });
  }

  function groupEntriesByDate() {
    var groups = {};
    activeEntries().forEach(function (e) {
      if (!groups[e.date]) groups[e.date] = [];
      groups[e.date].push(e);
    });
    Object.keys(groups).forEach(function (d) {
      groups[d].sort(function (a, b) {
        return (a.time || '').localeCompare(b.time || '') || a.fullName.localeCompare(b.fullName);
      });
    });
    return groups;
  }

  /* Upsert entry deterministically via fp() */
  function upsertEntry(opts) {
    var date = normalizeDate(opts.date) || state.meta.activeDate;
    var fullName = String(opts.fullName || '').trim();
    var price = round2(Math.max(0, Number(opts.price) || 0));
    var place = String(opts.place || state.meta.activeStore || 'DUBAI MALL').trim();
    var qtyAdd = Math.max(1, Math.round(Number(opts.qty) || 1));
    var pct = opts.pct !== undefined && opts.pct !== null && opts.pct !== ''
      ? round2(Math.min(100, Math.max(0, Number(opts.pct))))
      : round2(state.meta.globalPct);
    var id = fp(date, fullName, price, place);
    var existing = state.entries[id];
    var now = Date.now();

    if (existing && !existing.deleted) {
      existing.qty += qtyAdd;
      existing.updatedAt = now;
      existing.updatedBy = DEVICE_ID;
      if (opts.promo && !existing.promo) existing.promo = opts.promo;
      if (opts.orig && !existing.orig) existing.orig = round2(opts.orig);
      return existing;
    }

    var entry = {
      id: id,
      date: date,
      time: opts.time || nowTime(),
      brand: opts.brand || resolveBrandFromDescription(fullName),
      fullName: fullName,
      qty: qtyAdd,
      price: price,
      orig: opts.orig ? round2(opts.orig) : null,
      pct: pct,
      place: place,
      promo: String(opts.promo || '').trim(),
      deleted: false,
      updatedAt: now,
      updatedBy: DEVICE_ID
    };
    state.entries[id] = entry;
    return entry;
  }

  /* ---------------------------------------------------------------
   * Delay-Show 3-Second Tap Buffer + 450 ms Tap Guard
   * Nothing re-renders the tables during counting.
   * --------------------------------------------------------------- */
  function handleTileTap(itemId) {
    var nowMs = Date.now();
    // 450 ms tap guard: ignore second tap on any tile within 450 ms
    if (nowMs - lastTileTapMs < TAP_GUARD_MS) return;
    lastTileTapMs = nowMs;

    var item = state.catalog.filter(function (c) { return c.id === itemId; })[0];
    if (!item) return;

    // If a different product is already buffering, commit it first
    if (bufferState && bufferState.itemId !== item.id) {
      commitBuffer();
    }

    var date = state.meta.activeDate;
    var place = state.meta.storeNames[date] || state.meta.activeStore || state.meta.storeList[0] || 'DUBAI MALL';
    var pricing = getEffectivePricing(item, date);

    if (bufferState && bufferState.itemId === item.id) {
      bufferState.qty += 1;
      bufferState.price = pricing.price;
      bufferState.orig = pricing.orig;
      bufferState.promo = pricing.promo;
      bufferState.place = place;
      bufferState.pct = state.meta.globalPct;
    } else {
      bufferState = {
        itemId: item.id,
        brand: item.brand,
        fullName: item.full,
        price: pricing.price,
        orig: pricing.orig,
        promo: pricing.promo,
        date: date,
        place: place,
        pct: state.meta.globalPct,
        qty: 1,
        startedAt: nowMs,
        timer: null
      };
    }

    restartBufferTimer();
    renderBufferBanner();
    highlightPendingTile(item.id);
  }

  function highlightPendingTile(itemId) {
    var cards = $('productGrid').querySelectorAll('.tile-card');
    for (var i = 0; i < cards.length; i++) {
      cards[i].classList.toggle('pending-active', !!itemId && cards[i].dataset.id === itemId);
    }
  }

  function restartBufferTimer() {
    if (!bufferState) return;
    clearTimeout(bufferState.timer);
    if (bufferRaf) cancelAnimationFrame(bufferRaf);
    bufferState.startedAt = Date.now();
    bufferState.timer = setTimeout(commitBuffer, BUFFER_MS);
    tickBufferBar();
  }

  function tickBufferBar() {
    if (!bufferState) return;
    var elapsed = Date.now() - bufferState.startedAt;
    var remain = Math.max(0, 1 - elapsed / BUFFER_MS);
    $('bufferProgress').style.transform = 'scaleX(' + remain.toFixed(4) + ')';
    if (remain > 0) {
      bufferRaf = requestAnimationFrame(tickBufferBar);
    }
  }

  function renderBufferBanner() {
    var banner = $('bufferBanner');
    if (!bufferState) {
      banner.classList.add('hidden');
      highlightPendingTile(null);
      return;
    }
    banner.classList.remove('hidden');
    $('bufferName').textContent = bufferState.fullName;
    var meta = 'AED ' + fmtMoney(bufferState.price) + ' · ' + bufferState.place + (bufferState.promo ? ' · ' + bufferState.promo : '');
    $('bufferMeta').textContent = meta;
    $('bufferQty').textContent = '+' + bufferState.qty;
  }

  function cancelBuffer() {
    if (!bufferState) return;
    clearTimeout(bufferState.timer);
    if (bufferRaf) cancelAnimationFrame(bufferRaf);
    bufferState = null;
    renderBufferBanner();
  }

  function commitBuffer() {
    if (!bufferState) return;
    var b = bufferState;
    clearTimeout(b.timer);
    if (bufferRaf) cancelAnimationFrame(bufferRaf);
    bufferState = null;
    renderBufferBanner();

    if (b.qty <= 0) return;
    snap();
    var entry = upsertEntry({
      date: b.date,
      fullName: b.fullName,
      brand: b.brand,
      price: b.price,
      orig: b.orig,
      promo: b.promo,
      place: b.place,
      pct: b.pct,
      qty: b.qty
    });
    mark();
    renderAll();
    showToast('Added +' + b.qty + ' ' + entry.fullName + ' (AED ' + fmtMoney(entry.price * b.qty) + ')', true);
  }

  /* ---------------------------------------------------------------
   * Rendering Helpers
   * --------------------------------------------------------------- */
  function renderContext() {
    $('activeDate').value = state.meta.activeDate;
    $('globalPct').value = state.meta.globalPct;
    $('workspaceId').value = state.meta.workspaceId;
    $('sortMost').classList.toggle('active', state.meta.sortMode !== 'az');
    $('sortAZ').classList.toggle('active', state.meta.sortMode === 'az');
    updateUndoButtons();
  }

  function renderStores() {
    var row = $('storeChips');
    var active = state.meta.activeStore;
    row.innerHTML = state.meta.storeList.map(function (st) {
      var isSel = st === active;
      return '<button type="button" class="chip-btn store-chip' + (isSel ? ' active' : '') +
        '" data-store="' + esc(st) + '" role="option" aria-selected="' + (isSel ? 'true' : 'false') + '">' +
        esc(st) + '</button>';
    }).join('');
  }

  function renderBrandChips() {
    var counts = {};
    state.catalog.forEach(function (c) {
      var b = String(c.brand || 'GEN').toUpperCase();
      counts[b] = (counts[b] || 0) + 1;
    });
    var brands = Object.keys(counts).sort();
    if (selectedBrand !== 'ALL' && brands.indexOf(selectedBrand) === -1) selectedBrand = 'ALL';
    var html = '<button type="button" class="chip-btn brand-chip' + (selectedBrand === 'ALL' ? ' active' : '') + '" data-brand="ALL">ALL (' + state.catalog.length + ')</button>';
    brands.forEach(function (b) {
      html += '<button type="button" class="chip-btn brand-chip' + (selectedBrand === b ? ' active' : '') + '" data-brand="' + esc(b) + '">' + esc(b) + ' · ' + counts[b] + '</button>';
    });
    $('brandChips').innerHTML = html;
  }

  function computeFrequencyMap() {
    var freq = {};
    activeEntries().forEach(function (e) {
      var k = e.fullName.toUpperCase();
      freq[k] = (freq[k] || 0) + e.qty;
    });
    return freq;
  }

  function renderProductGrid() {
    var freq = computeFrequencyMap();
    var maxFreq = 1;
    Object.keys(freq).forEach(function (k) { if (freq[k] > maxFreq) maxFreq = freq[k]; });

    var q = searchQuery.trim().toLowerCase();
    var date = state.meta.activeDate;
    var items = state.catalog.filter(function (item) {
      if (selectedBrand !== 'ALL' && item.brand !== selectedBrand) return false;
      if (!q) return true;
      var hay = (item.brand + ' ' + item.short + ' ' + item.full + ' ' + item.name).toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    items.sort(function (a, b) {
      if (state.meta.sortMode === 'az') {
        return a.short.localeCompare(b.short);
      }
      var fa = freq[a.full.toUpperCase()] || 0;
      var fb = freq[b.full.toUpperCase()] || 0;
      if (fa !== fb) return fb - fa;
      return a.short.localeCompare(b.short);
    });

    var grid = $('productGrid');
    if (!items.length) {
      grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1">No products match your search.</div>';
      return;
    }

    grid.innerHTML = items.map(function (item) {
      var count = freq[item.full.toUpperCase()] || 0;
      var level = 0;
      if (count > 0) {
        var ratio = count / maxFreq;
        level = ratio >= 0.7 ? 4 : ratio >= 0.4 ? 3 : ratio >= 0.15 ? 2 : 1;
      }
      var pr = getEffectivePricing(item, date);
      var pend = bufferState && bufferState.itemId === item.id;
      return '<div class="tile-card freq-' + level + (pend ? ' pending-active' : '') + '" data-id="' + esc(item.id) + '" role="button" tabindex="0">' +
        '<div class="tile-top">' +
          '<span class="tile-brand">' + esc(item.brand) + '</span>' +
          '<button type="button" class="tile-edit-btn" data-edit-tile="' + esc(item.id) + '" aria-label="Edit ' + esc(item.short) + '" title="Edit tile">✏️</button>' +
        '</div>' +
        (item.img ? '<img class="tile-thumb" src="' + item.img + '" alt="' + esc(item.short) + '" />' : '') +
        '<div class="tile-name">' + esc(item.short) + '</div>' +
        '<div class="tile-price-row mono">' +
          '<span class="tile-price">' + fmtMoney(pr.price) + '</span>' +
          (pr.onPromo ? '<span class="tile-orig">' + fmtMoney(pr.orig) + '</span>' : '') +
          (count > 0 ? '<span class="tile-count">×' + count + '</span>' : '') +
        '</div>' +
        (pr.onPromo ? '<div class="tile-promo-tag">PROMO</div>' : '') +
      '</div>';
    }).join('');
  }

  function renderEntriesTable() {
    var date = state.meta.activeDate;
    var rows = entriesForDate(date);
    var totalQty = 0, totalSales = 0, totalInc = 0;
    rows.forEach(function (e) {
      var line = e.qty * e.price;
      totalQty += e.qty;
      totalSales += line;
      totalInc += line * (e.pct / 100);
    });

    $('entriesDayTitle').textContent = (date === todayISO() ? 'Today' : formatDMY(date)) + ' Entries';
    $('entriesDayStats').textContent = totalQty + ' pcs · AED ' + fmtMoney(totalSales) + ' · Inc AED ' + fmtMoney(totalInc);

    var tbody = $('entriesTbody');
    var empty = $('entriesEmpty');
    if (!rows.length) {
      tbody.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    tbody.innerHTML = rows.map(function (e) {
      var line = e.qty * e.price;
      return '<tr data-entry-id="' + esc(e.id) + '">' +
        '<td>' +
          '<input type="text" class="inline-input inline-name" data-efield="fullName" value="' + esc(e.fullName) + '" aria-label="Item name" />' +
          (e.promo ? '<span class="promo-remark-line">' + esc(e.promo) + '</span>' : '') +
        '</td>' +
        '<td class="num">' +
          '<div class="qty-stepper">' +
            '<button type="button" class="step-btn" data-step="-1" aria-label="Decrease qty">−</button>' +
            '<input type="number" class="inline-input num-in qty-in" data-efield="qty" min="1" step="1" value="' + e.qty + '" inputmode="numeric" aria-label="Quantity" />' +
            '<button type="button" class="step-btn" data-step="1" aria-label="Increase qty">+</button>' +
          '</div>' +
        '</td>' +
        '<td class="num">' +
          '<input type="number" class="inline-input num-in" data-efield="price" min="0" step="0.01" value="' + fmtMoney(e.price) + '" inputmode="decimal" aria-label="Price" />' +
        '</td>' +
        '<td>' +
          '<input type="text" class="inline-input inline-place" data-efield="place" value="' + esc(e.place) + '" aria-label="Sold place" />' +
        '</td>' +
        '<td class="num mono">' + fmtMoney(line) + '</td>' +
        '<td class="actions-col">' +
          '<button type="button" class="row-del-btn" data-open-edit="' + esc(e.id) + '" title="Edit details" aria-label="Edit details">✏️</button>' +
          '<button type="button" class="row-del-btn" data-del-entry="' + esc(e.id) + '" title="Delete entry" aria-label="Delete entry">🗑</button>' +
        '</td>' +
      '</tr>';
    }).join('');
  }

  function renderLedger() {
    var groups = groupEntriesByDate();
    var dates = Object.keys(groups).sort().reverse();
    var container = $('ledgerContainer');
    var empty = $('ledgerEmpty');
    if (!dates.length) {
      container.innerHTML = '';
      empty.classList.remove('hidden');
      $('ledgerGrandTotal').textContent = 'Grand Total: AED 0.00 · Inc: AED 0.00';
      return;
    }
    empty.classList.add('hidden');

    var grandSales = 0, grandInc = 0, grandQty = 0;
    container.innerHTML = dates.map(function (date) {
      var rows = groups[date];
      var daySales = 0, dayInc = 0, dayQty = 0;
      rows.forEach(function (e) {
        var line = e.qty * e.price;
        daySales += line;
        dayInc += line * (e.pct / 100);
        dayQty += e.qty;
      });
      grandSales += daySales;
      grandInc += dayInc;
      grandQty += dayQty;

      var headerStore = state.meta.storeNames[date] !== undefined
        ? state.meta.storeNames[date]
        : (rows[0] ? rows[0].place : state.meta.activeStore);

      return '<section class="ledger-group" data-date="' + esc(date) + '">' +
        '<div class="ledger-group-head">' +
          '<div class="ledger-head-left">' +
            '<span class="ledger-date mono">' + esc(formatDMY(date)) + '</span>' +
            '<input type="text" class="ledger-store-input" data-ledger-store="' + esc(date) + '" value="' + esc(headerStore) + '" placeholder="Store name for this date" aria-label="Store name for ' + esc(date) + '" />' +
          '</div>' +
          '<div class="ledger-head-right">' +
            '<button type="button" class="btn-secondary btn-compact" data-wa-date="' + esc(date) + '">WhatsApp</button>' +
          '</div>' +
        '</div>' +
        '<div style="overflow-x:auto">' +
          '<table class="data-table">' +
            '<thead><tr>' +
              '<th>ITEM</th>' +
              '<th class="num">QTY</th>' +
              '<th class="num">PRICE</th>' +
              '<th class="num">INC %</th>' +
              '<th class="num">INC AED</th>' +
              '<th>PLACE</th>' +
              '<th class="num">TOTAL</th>' +
              '<th class="actions-col"></th>' +
            '</tr></thead>' +
            '<tbody>' +
            rows.map(function (e) {
              var line = e.qty * e.price;
              var incAed = line * (e.pct / 100);
              return '<tr data-entry-id="' + esc(e.id) + '">' +
                '<td>' +
                  '<input type="text" class="inline-input inline-name" data-efield="fullName" value="' + esc(e.fullName) + '" />' +
                  (e.promo ? '<span class="promo-remark-line">' + esc(e.promo) + '</span>' : '') +
                  (e.orig && e.orig > e.price ? '<span class="promo-remark-line">Orig: AED ' + fmtMoney(e.orig) + '</span>' : '') +
                '</td>' +
                '<td class="num"><input type="number" class="inline-input num-in qty-in" data-efield="qty" min="1" step="1" value="' + e.qty + '" inputmode="numeric" /></td>' +
                '<td class="num"><input type="number" class="inline-input num-in" data-efield="price" min="0" step="0.01" value="' + fmtMoney(e.price) + '" inputmode="decimal" /></td>' +
                '<td class="num"><input type="number" class="inline-input num-in pct-in" data-efield="pct" min="0" max="100" step="0.5" value="' + e.pct + '" inputmode="decimal" /></td>' +
                '<td class="num mono">' + fmtMoney(incAed) + '</td>' +
                '<td><input type="text" class="inline-input inline-place" data-efield="place" value="' + esc(e.place) + '" /></td>' +
                '<td class="num mono">' + fmtMoney(line) + '</td>' +
                '<td class="actions-col"><button type="button" class="row-del-btn" data-del-entry="' + esc(e.id) + '" aria-label="Delete">🗑</button></td>' +
              '</tr>';
            }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="ledger-day-foot mono">' +
          '<span>Day Qty: ' + dayQty + '</span>' +
          '<span>Day Sales: AED ' + fmtMoney(daySales) + '</span>' +
          '<span>Day Incentive: AED ' + fmtMoney(dayInc) + '</span>' +
        '</div>' +
      '</section>';
    }).join('');

    $('ledgerGrandTotal').textContent = 'Grand Total: AED ' + fmtMoney(grandSales) + ' (' + grandQty + ' pcs) · Inc: AED ' + fmtMoney(grandInc);
  }

  function renderHistory() {
    var groups = groupEntriesByDate();
    var dates = Object.keys(groups).sort().reverse();
    var tbody = $('historyTbody');
    var empty = $('historyEmpty');

    var totalIncAll = 0, totalReceived = 0;
    if (!dates.length) {
      tbody.innerHTML = '';
      empty.classList.remove('hidden');
      $('kpiTotalInc').textContent = 'AED 0.00';
      $('kpiReceived').textContent = 'AED 0.00';
      $('kpiPending').textContent = 'AED 0.00';
      return;
    }
    empty.classList.add('hidden');

    tbody.innerHTML = dates.map(function (date) {
      var rows = groups[date];
      var sales = 0, inc = 0;
      rows.forEach(function (e) {
        var line = e.qty * e.price;
        sales += line;
        inc += line * (e.pct / 100);
      });
      var hm = state.meta.historyMeta[date] || { reportSentDate: '', amountReceived: 0 };
      var received = Number(hm.amountReceived) || 0;
      var sent = !!hm.reportSentDate;
      var store = state.meta.storeNames[date] || (rows[0] ? rows[0].place : '');

      totalIncAll += inc;
      totalReceived += received;

      return '<tr data-hdate="' + esc(date) + '">' +
        '<td><div class="mono" style="font-weight:700">' + esc(formatDMY(date)) + '</div><div class="section-meta">' + esc(store) + '</div></td>' +
        '<td class="num mono">AED ' + fmtMoney(sales) + '</td>' +
        '<td class="num mono">AED ' + fmtMoney(inc) + '</td>' +
        '<td><input type="date" class="input-compact mono" data-hfield="reportSentDate" value="' + esc(hm.reportSentDate || '') + '" /></td>' +
        '<td class="num"><input type="number" class="input-compact mono input-pct" data-hfield="amountReceived" min="0" step="0.01" value="' + (received > 0 ? fmtMoney(received) : '') + '" placeholder="0.00" inputmode="decimal" /></td>' +
        '<td><span class="status-text ' + (sent ? 'sent' : 'pending') + '">' + (sent ? 'REPORT SENT' : 'PENDING REPORT') + '</span></td>' +
        '<td class="actions-col">' +
          '<button type="button" class="btn-secondary btn-compact" data-open-date="' + esc(date) + '">Open</button> ' +
          '<button type="button" class="btn-secondary btn-compact" data-wa-date="' + esc(date) + '">WhatsApp</button>' +
        '</td>' +
      '</tr>';
    }).join('');

    var pending = Math.max(0, totalIncAll - totalReceived);
    $('kpiTotalInc').textContent = 'AED ' + fmtMoney(totalIncAll);
    $('kpiReceived').textContent = 'AED ' + fmtMoney(totalReceived);
    $('kpiPending').textContent = 'AED ' + fmtMoney(pending);
  }

  function renderAll() {
    renderContext();
    renderStores();
    renderBrandChips();
    renderProductGrid();
    renderEntriesTable();
    renderLedger();
    renderHistory();
  }

  /* ---------------------------------------------------------------
   * Tab Switching
   * --------------------------------------------------------------- */
  function switchTab(tab) {
    if (bufferState) commitBuffer();
    activeTab = tab;
    document.querySelectorAll('.nav-tab').forEach(function (btn) {
      var active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    document.querySelectorAll('.tab-panel').forEach(function (p) {
      p.classList.toggle('active', p.id === 'tab-' + tab);
    });
    if (tab === 'ledger') renderLedger();
    if (tab === 'history') renderHistory();
    if (tab === 'entries') { renderProductGrid(); renderEntriesTable(); }
  }

  /* ---------------------------------------------------------------
   * Modals Helper
   * --------------------------------------------------------------- */
  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }

  function askConfirm(title, message, okLabel, onOk) {
    $('confirmTitle').textContent = title;
    $('confirmMessage').textContent = message;
    $('confirmOkBtn').textContent = okLabel || 'Confirm';
    confirmCallback = onOk;
    openModal('confirmModal');
  }

  /* ---------------------------------------------------------------
   * Store Manager (Add / Rename via double-tap or long-press / Delete)
   * Deleting MUST NOT delete sales. Both actions are undoable.
   * --------------------------------------------------------------- */
  function openStoreModal(storeName) {
    var isNew = !storeName;
    $('storeModalTitle').textContent = isNew ? 'Add Store' : 'Rename or Delete Store';
    $('storeOldName').value = storeName || '';
    $('storeNewName').value = storeName || '';
    $('storeSaveBtn').textContent = isNew ? 'Add Store' : 'Rename Store';
    $('storeDeleteBtn').classList.toggle('hidden', isNew);
    openModal('storeModal');
    setTimeout(function () { $('storeNewName').focus(); $('storeNewName').select(); }, 40);
  }

  function renameStoreEverywhere(oldName, newName) {
    var oldU = oldName.trim().toUpperCase();
    var cleanNew = newName.trim().slice(0, 60);
    if (!cleanNew || oldName === cleanNew) return;

    snap();
    state.meta.storeList = state.meta.storeList.map(function (s) {
      return s.toUpperCase() === oldU ? cleanNew : s;
    });
    // deduplicate
    var seen = {}, list = [];
    state.meta.storeList.forEach(function (s) {
      var u = s.toUpperCase();
      if (!seen[u]) { seen[u] = true; list.push(s); }
    });
    state.meta.storeList = list;

    if ((state.meta.activeStore || '').toUpperCase() === oldU) {
      state.meta.activeStore = cleanNew;
    }

    Object.keys(state.meta.storeNames).forEach(function (d) {
      if ((state.meta.storeNames[d] || '').toUpperCase() === oldU) {
        state.meta.storeNames[d] = cleanNew;
      }
    });

    // Re-key affected entries via fp() cleanly so deterministic IDs remain valid
    var nextEntries = {};
    var now = Date.now();
    Object.keys(state.entries).forEach(function (k) {
      var e = state.entries[k];
      if (!e) return;
      if ((e.place || '').toUpperCase() === oldU && !e.deleted) {
        var moved = Object.assign({}, e, {
          place: cleanNew,
          id: fp(e.date, e.fullName, e.price, cleanNew),
          updatedAt: now,
          updatedBy: DEVICE_ID
        });
        if (nextEntries[moved.id] && !nextEntries[moved.id].deleted) {
          nextEntries[moved.id].qty += moved.qty;
          nextEntries[moved.id].updatedAt = now;
        } else {
          nextEntries[moved.id] = moved;
        }
        // Soft-delete old key if ID changed so Firestore sync propagates removal
        if (moved.id !== e.id) {
          nextEntries[e.id] = Object.assign({}, e, { deleted: true, updatedAt: now, updatedBy: DEVICE_ID });
        }
      } else {
        if (!nextEntries[e.id] || cmp(e, nextEntries[e.id]) >= 0) {
          nextEntries[e.id] = e;
        }
      }
    });
    state.entries = nextEntries;
    mark();
    renderAll();
    showToast('Renamed "' + oldName + '" to "' + cleanNew + '"', true);
  }

  function deleteStoreOnly(storeName) {
    if (state.meta.storeList.length <= 1) {
      showToast('Keep at least one store button');
      return;
    }
    var targetU = storeName.toUpperCase();
    snap();
    state.meta.storeList = state.meta.storeList.filter(function (s) {
      return s.toUpperCase() !== targetU;
    });
    if ((state.meta.activeStore || '').toUpperCase() === targetU) {
      state.meta.activeStore = state.meta.storeList[0];
    }
    mark();
    renderStores();
    showToast('Removed store "' + storeName + '" (past sales kept)', true);
  }

  /* Editable store input in LEDGER date header */
  function renameStoreForDate(dateISO, newStore) {
    var clean = String(newStore || '').trim().slice(0, 60);
    if (!clean) return;
    var rows = entriesForDate(dateISO);
    var prevHeader = state.meta.storeNames[dateISO] || (rows[0] ? rows[0].place : '');
    if (prevHeader === clean && rows.every(function (r) { return r.place === clean; })) return;

    snap();
    state.meta.storeNames[dateISO] = clean;
    var now = Date.now();

    rows.forEach(function (e) {
      if (e.place === clean) return;
      var newId = fp(e.date, e.fullName, e.price, clean);
      // Soft-delete old ID for cross-device sync
      state.entries[e.id] = Object.assign({}, e, { deleted: true, updatedAt: now, updatedBy: DEVICE_ID });
      if (state.entries[newId] && !state.entries[newId].deleted) {
        state.entries[newId].qty += e.qty;
        state.entries[newId].updatedAt = now;
        state.entries[newId].updatedBy = DEVICE_ID;
      } else {
        state.entries[newId] = Object.assign({}, e, {
          id: newId,
          place: clean,
          deleted: false,
          updatedAt: now,
          updatedBy: DEVICE_ID
        });
      }
    });

    mark();
    renderAll();
    showToast('Updated store for ' + formatDMY(dateISO) + ' to "' + clean + '"', true);
  }

  /* ---------------------------------------------------------------
   * Tile Editor (✏️ and + Tile) with 180×180 JPEG Photo Crop
   * --------------------------------------------------------------- */
  function updateTilePreview() {
    var gen = makeGeneratedNames($('tileBrand').value, $('tileName').value);
    $('tileShortPreview').textContent = gen.short || '—';
    $('tileFullPreview').textContent = gen.full || '—';
  }

  function openTileEditor(itemId) {
    var item = itemId ? state.catalog.filter(function (c) { return c.id === itemId; })[0] : null;
    $('tileModalTitle').textContent = item ? 'Edit Product Tile' : 'New Product Tile';
    $('tileId').value = item ? item.id : '';
    $('tileBrand').value = item ? item.brand : '';
    $('tileName').value = item ? item.name : '';
    $('tilePrice').value = item ? item.price : '';
    $('tilePromoPrice').value = item && item.promoPrice > 0 ? item.promoPrice : '';
    $('tilePromoLabel').value = item ? (item.promoLabel || '') : '';
    $('tilePromoFrom').value = item ? (item.promoFrom || state.meta.promoFrom) : state.meta.promoFrom;
    $('tilePromoUntil').value = item ? (item.promoUntil || state.meta.promoUntil) : state.meta.promoUntil;
    $('tilePromoOn').checked = item ? item.promoOn !== false : false;
    pendingPhotoData = item ? (item.img || '') : '';
    $('tilePhotoPreview').src = pendingPhotoData || '';
    $('tilePhotoPreview').classList.toggle('hidden', !pendingPhotoData);
    $('tilePhotoClear').classList.toggle('hidden', !pendingPhotoData);
    $('tileDeleteBtn').classList.toggle('hidden', !item);
    $('tilePhotoInput').value = '';
    updateTilePreview();
    openModal('tileModal');
  }

  function cropImageTo180Jpeg(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function (ev) {
        var img = new Image();
        img.onload = function () {
          var side = Math.min(img.width, img.height);
          var sx = (img.width - side) / 2;
          var sy = (img.height - side) / 2;
          var c = document.createElement('canvas');
          c.width = 180;
          c.height = 180;
          var ctx = c.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, 180, 180);
          ctx.drawImage(img, sx, sy, side, side, 0, 0, 180, 180);
          resolve(c.toDataURL('image/jpeg', 0.82));
        };
        img.onerror = reject;
        img.src = ev.target.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  /* ---------------------------------------------------------------
   * Promo Dialog (full catalog + window + PAXAS 35% shortcut)
   * --------------------------------------------------------------- */
  function openPromoModal() {
    $('promoGlobalFrom').value = state.meta.promoFrom || DATA.PROMO_FROM;
    $('promoGlobalUntil').value = state.meta.promoUntil || DATA.PROMO_UNTIL;
    renderPromoTable();
    openModal('promoModal');
  }

  function renderPromoTable() {
    var activeCount = 0;
    var date = state.meta.activeDate;
    $('promoTbody').innerHTML = state.catalog.map(function (c) {
      if (isPromoActive(c, date)) activeCount++;
      return '<tr data-pid="' + esc(c.id) + '">' +
        '<td><input type="checkbox" data-pfield="promoOn" ' + (c.promoOn !== false && c.promoPrice > 0 ? 'checked' : '') + ' aria-label="Toggle promo for ' + esc(c.short) + '" /></td>' +
        '<td><div style="font-weight:600">' + esc(c.short) + '</div><div class="section-meta">' + esc(c.brand) + '</div></td>' +
        '<td class="num mono"><input type="number" class="inline-input num-in" data-pfield="price" min="0" step="0.01" value="' + fmtMoney(c.price) + '" inputmode="decimal" /></td>' +
        '<td class="num mono"><input type="number" class="inline-input num-in" data-pfield="promoPrice" min="0" step="0.01" value="' + (c.promoPrice > 0 ? fmtMoney(c.promoPrice) : '') + '" placeholder="0.00" inputmode="decimal" /></td>' +
        '<td><input type="date" class="input-compact mono" data-pfield="promoFrom" value="' + esc(c.promoFrom || '') + '" /></td>' +
        '<td><input type="date" class="input-compact mono" data-pfield="promoUntil" value="' + esc(c.promoUntil || '') + '" /></td>' +
      '</tr>';
    }).join('');
    $('promoActiveCount').textContent = activeCount + ' of ' + state.catalog.length + ' items active on ' + formatDMY(date);
  }

  /* ---------------------------------------------------------------
   * Entry Edit Dialog (also callable from delay-show banner Edit)
   * --------------------------------------------------------------- */
  function openEditDialogForEntry(entryId) {
    var e = state.entries[entryId];
    if (!e || e.deleted) return;
    $('editModalTitle').textContent = 'Edit Sale Entry';
    $('editMode').value = 'entry';
    $('editEntryId').value = e.id;
    $('editName').value = e.fullName;
    $('editQty').value = e.qty;
    $('editPrice').value = fmtMoney(e.price);
    $('editOrig').value = e.orig ? fmtMoney(e.orig) : '';
    $('editPct').value = e.pct;
    $('editPlace').value = e.place;
    $('editDate').value = e.date;
    $('editPromo').value = e.promo || '';
    $('editDeleteBtn').classList.remove('hidden');
    openModal('editModal');
  }

  function openEditDialogForBuffer() {
    if (!bufferState) return;
    clearTimeout(bufferState.timer);
    if (bufferRaf) cancelAnimationFrame(bufferRaf);
    $('editModalTitle').textContent = 'Edit Pending Sale';
    $('editMode').value = 'buffer';
    $('editEntryId').value = '';
    $('editName').value = bufferState.fullName;
    $('editQty').value = bufferState.qty;
    $('editPrice').value = fmtMoney(bufferState.price);
    $('editOrig').value = bufferState.orig ? fmtMoney(bufferState.orig) : '';
    $('editPct').value = bufferState.pct;
    $('editPlace').value = bufferState.place;
    $('editDate').value = bufferState.date;
    $('editPromo').value = bufferState.promo || '';
    $('editDeleteBtn').classList.add('hidden');
    openModal('editModal');
  }

  /* ---------------------------------------------------------------
   * Exports: CSV, TSV, WhatsApp, and High-DPI JPG Canvas Snapshot
   * Columns align: ITEM, QTY, ORIGINAL PRICE, UNIT PRICE, TOTAL,
   *                INCENTIVE, DAY SALES, SOLD PLACE, TIME, PROMO REMARK
   * --------------------------------------------------------------- */
  function buildExportRows() {
    var groups = groupEntriesByDate();
    var dates = Object.keys(groups).sort();
    var rows = [];
    dates.forEach(function (d) {
      var list = groups[d];
      var dayTotal = list.reduce(function (s, e) { return s + e.qty * e.price; }, 0);
      list.forEach(function (e) {
        var total = round2(e.qty * e.price);
        var inc = round2(total * (e.pct / 100));
        rows.push({
          date: formatDMY(e.date),
          item: e.fullName,
          qty: e.qty,
          origPrice: e.orig ? fmtMoney(e.orig) : '',
          unitPrice: fmtMoney(e.price),
          total: fmtMoney(total),
          incentive: fmtMoney(inc),
          daySales: fmtMoney(dayTotal),
          soldPlace: e.place,
          time: e.time || '',
          promoRemark: e.promo || ''
        });
      });
    });
    return rows;
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function downloadBlob(content, filename, mime) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function exportCSV() {
    var rows = buildExportRows();
    if (!rows.length) { showToast('No sales to export'); return; }
    var header = ['ITEM', 'QTY', 'ORIGINAL PRICE', 'UNIT PRICE', 'TOTAL', 'INCENTIVE', 'DAY SALES', 'SOLD PLACE', 'TIME', 'PROMO REMARK'];
    var lines = [header.join(',')];
    rows.forEach(function (r) {
      lines.push([r.item, r.qty, r.origPrice, r.unitPrice, r.total, r.incentive, r.daySales, r.soldPlace, r.time, r.promoRemark].map(csvCell).join(','));
    });
    downloadBlob('\uFEFF' + lines.join('\r\n'), 'pharmacy-sales-' + todayISO() + '.csv', 'text/csv;charset=utf-8');
    showToast('Exported CSV (' + rows.length + ' rows)');
  }

  function exportTSV() {
    var rows = buildExportRows();
    if (!rows.length) { showToast('No sales to export'); return; }
    var groups = groupEntriesByDate();
    var dates = Object.keys(groups).sort();
    var lines = [];
    dates.forEach(function (d) {
      var list = groups[d];
      var store = state.meta.storeNames[d] || (list[0] ? list[0].place : '');
      var dayTotal = list.reduce(function (s, e) { return s + e.qty * e.price; }, 0);
      lines.push('STORE ' + store + ' DATE ' + formatDMY(d));
      lines.push(['ITEM', 'QTY', 'ORIGINAL PRICE', 'UNIT PRICE', 'TOTAL', 'INCENTIVE', 'DAY SALES', 'SOLD PLACE', 'TIME', 'PROMO REMARK'].join('\t'));
      list.forEach(function (e) {
        var total = round2(e.qty * e.price);
        var inc = round2(total * (e.pct / 100));
        lines.push([
          e.fullName,
          e.qty,
          e.orig ? fmtMoney(e.orig) : '',
          fmtMoney(e.price),
          fmtMoney(total),
          fmtMoney(inc),
          fmtMoney(dayTotal),
          e.place,
          e.time || '',
          e.promo || ''
        ].map(function (v) { return String(v).replace(/\t/g, ' '); }).join('\t'));
      });
      lines.push('');
    });
    downloadBlob(lines.join('\r\n'), 'pharmacy-sales-' + todayISO() + '.tsv', 'text/tab-separated-values;charset=utf-8');
    showToast('Exported TSV (' + rows.length + ' rows)');
  }

  function buildWhatsAppText(targetDate) {
    var groups = groupEntriesByDate();
    var dates = targetDate ? (groups[targetDate] ? [targetDate] : []) : Object.keys(groups).sort();
    if (!dates.length) return '';

    var out = ['*Dubai Pharmacy Sales Report*', 'Workspace: ' + state.meta.workspaceId];
    var grandSales = 0, grandInc = 0;

    dates.forEach(function (d) {
      var list = groups[d];
      var store = state.meta.storeNames[d] || (list[0] ? list[0].place : '');
      var daySales = 0, dayInc = 0;
      out.push('');
      out.push('*' + formatDMY(d) + ' — ' + store + '*');
      list.forEach(function (e) {
        var line = e.qty * e.price;
        daySales += line;
        dayInc += line * (e.pct / 100);
        out.push('• ' + e.fullName + ' ×' + e.qty + ' @ ' + fmtMoney(e.price) + ' = AED ' + fmtMoney(line) + (e.promo ? ' [' + e.promo + ']' : ''));
      });
      grandSales += daySales;
      grandInc += dayInc;
      out.push('Day Total: AED ' + fmtMoney(daySales) + ' | Inc: AED ' + fmtMoney(dayInc));
    });

    if (dates.length > 1) {
      out.push('');
      out.push('*GRAND TOTAL: AED ' + fmtMoney(grandSales) + '*');
      out.push('*TOTAL INCENTIVE: AED ' + fmtMoney(grandInc) + '*');
    }
    return out.join('\n');
  }

  function shareWhatsApp(targetDate) {
    var text = buildWhatsAppText(targetDate);
    if (!text) { showToast('No sales to share'); return; }
    var waUrl = 'https://wa.me/?text=' + encodeURIComponent(text);
    // Avoid window.open in sandboxed iframes if blocked; use anchor fallback cleanly
    var a = document.createElement('a');
    a.href = waUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () {});
    }
    showToast('WhatsApp report ready (also copied to clipboard)');
  }

  /* High-DPI JPG Snapshot (📸 JPG button) — at least 2× DPR, header bar with % and workspace, promo remarks */
  function exportLedgerJPG() {
    var groups = groupEntriesByDate();
    var dates = Object.keys(groups).sort();
    if (!dates.length) { showToast('No ledger data for snapshot'); return; }

    var dpr = Math.max(2, window.devicePixelRatio || 2);
    var width = 980;
    var pad = 28;
    var rowH = 38;
    var groupHeadH = 38;
    var headerH = 84;
    var footerH = 66;

    // Pre-calculate exact height including promo remark sub-lines
    var totalH = headerH + 24 + footerH + pad;
    dates.forEach(function (d) {
      totalH += groupHeadH + 28;
      groups[d].forEach(function (e) {
        totalH += e.promo ? rowH + 14 : rowH;
      });
      totalH += 34 + 18;
    });

    var canvas = document.createElement('canvas');
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(totalH * dpr);
    var ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    // Background
    ctx.fillStyle = '#F4F6F5';
    ctx.fillRect(0, 0, width, totalH);

    // Header bar with workspace name & incentive %
    ctx.fillStyle = '#0D7A5F';
    ctx.fillRect(0, 0, width, headerH);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 24px "Plus Jakarta Sans", -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('Dubai Pharmacy Sales Ledger', pad, 38);
    ctx.font = '500 14px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#D3EFE2';
    ctx.fillText('Workspace: ' + state.meta.workspaceId + '   ·   Global Incentive: ' + state.meta.globalPct + '%   ·   Generated: ' + formatDMY(todayISO()), pad, 64);

    var y = headerH + 24;
    var grandSales = 0, grandInc = 0, grandQty = 0;

    var cols = {
      item: pad + 12,
      qty: 460,
      orig: 530,
      unit: 615,
      total: 710,
      inc: 805,
      place: 830
    };

    dates.forEach(function (d) {
      var list = groups[d];
      var store = state.meta.storeNames[d] || (list[0] ? list[0].place : '');
      var blockRowsH = 28 + list.reduce(function (s, e) { return s + (e.promo ? rowH + 14 : rowH); }, 0) + 34;

      // Group card
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(pad, y, width - pad * 2, groupHeadH + blockRowsH);
      ctx.strokeStyle = '#D5DFDB';
      ctx.lineWidth = 1;
      ctx.strokeRect(pad, y, width - pad * 2, groupHeadH + blockRowsH);

      // Group header
      ctx.fillStyle = '#EDF2F0';
      ctx.fillRect(pad + 1, y + 1, width - pad * 2 - 2, groupHeadH);
      ctx.fillStyle = '#0F1F1A';
      ctx.font = '700 14px "IBM Plex Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(formatDMY(d) + '  —  ' + store, pad + 12, y + 24);
      y += groupHeadH;

      // Column headers
      ctx.fillStyle = '#4B6159';
      ctx.font = '700 11px "Plus Jakarta Sans", -apple-system, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('ITEM / PROMO REMARK', cols.item, y + 19);
      ctx.textAlign = 'right';
      ctx.fillText('QTY', cols.qty, y + 19);
      ctx.fillText('ORIG', cols.orig, y + 19);
      ctx.fillText('PRICE', cols.unit, y + 19);
      ctx.fillText('TOTAL', cols.total, y + 19);
      ctx.fillText('INC', cols.inc, y + 19);
      ctx.textAlign = 'left';
      ctx.fillText('PLACE', cols.place, y + 19);
      y += 28;

      ctx.strokeStyle = '#E6ECEA';
      ctx.beginPath();
      ctx.moveTo(pad, y);
      ctx.lineTo(width - pad, y);
      ctx.stroke();

      var daySales = 0, dayInc = 0, dayQty = 0;
      list.forEach(function (e) {
        var line = e.qty * e.price;
        var inc = line * (e.pct / 100);
        daySales += line;
        dayInc += inc;
        dayQty += e.qty;

        var h = e.promo ? rowH + 14 : rowH;
        ctx.fillStyle = '#0F1F1A';
        ctx.font = '600 13px "Plus Jakarta Sans", -apple-system, sans-serif';
        ctx.textAlign = 'left';
        var itemLabel = e.fullName.length > 48 ? e.fullName.slice(0, 46) + '…' : e.fullName;
        ctx.fillText(itemLabel, cols.item, y + 22);
        if (e.promo) {
          ctx.fillStyle = '#B45309';
          ctx.font = '600 11px "Plus Jakarta Sans", -apple-system, sans-serif';
          ctx.fillText('Promo: ' + e.promo.slice(0, 56), cols.item, y + 39);
        }

        ctx.fillStyle = '#0F1F1A';
        ctx.font = '500 12px "IBM Plex Mono", monospace';
        ctx.textAlign = 'right';
        ctx.fillText(String(e.qty), cols.qty, y + 22);
        ctx.fillStyle = '#6B7F78';
        ctx.fillText(e.orig ? fmtMoney(e.orig) : '—', cols.orig, y + 22);
        ctx.fillStyle = '#0F1F1A';
        ctx.fillText(fmtMoney(e.price), cols.unit, y + 22);
        ctx.fillText(fmtMoney(line), cols.total, y + 22);
        ctx.fillStyle = '#0D7A5F';
        ctx.fillText(fmtMoney(inc), cols.inc, y + 22);
        ctx.fillStyle = '#4B6159';
        ctx.textAlign = 'left';
        ctx.font = '500 11px "Plus Jakarta Sans", -apple-system, sans-serif';
        ctx.fillText(e.place.slice(0, 14), cols.place, y + 22);

        y += h;
        ctx.strokeStyle = '#EEF2F0';
        ctx.beginPath();
        ctx.moveTo(pad, y);
        ctx.lineTo(width - pad, y);
        ctx.stroke();
      });

      // Day footer
      ctx.fillStyle = '#F7FAF8';
      ctx.fillRect(pad + 1, y, width - pad * 2 - 2, 33);
      ctx.fillStyle = '#0F1F1A';
      ctx.font = '700 12px "IBM Plex Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText('Day Qty: ' + dayQty, pad + 12, y + 21);
      ctx.textAlign = 'right';
      ctx.fillText('Day Sales: AED ' + fmtMoney(daySales) + '   ·   Day Incentive: AED ' + fmtMoney(dayInc), width - pad - 12, y + 21);
      y += 34 + 18;

      grandSales += daySales;
      grandInc += dayInc;
      grandQty += dayQty;
    });

    // Grand total bar
    ctx.fillStyle = '#0F1F1A';
    ctx.fillRect(pad, y, width - pad * 2, footerH - 12);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 17px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('GRAND TOTAL: AED ' + fmtMoney(grandSales) + '  (' + grandQty + ' pcs)', pad + 18, y + 34);
    ctx.fillStyle = '#34D399';
    ctx.textAlign = 'right';
    ctx.fillText('TOTAL INCENTIVE: AED ' + fmtMoney(grandInc), width - pad - 18, y + 34);

    canvas.toBlob(function (blob) {
      if (!blob) { showToast('Snapshot failed'); return; }
      downloadBlob(blob, 'pharmacy-ledger-' + state.meta.workspaceId + '-' + todayISO() + '.jpg', 'image/jpeg');
      showToast('Downloaded JPG snapshot');
    }, 'image/jpeg', 0.92);
  }

  /* ---------------------------------------------------------------
   * Paste Importer (📥 PASTE button on LEDGER)
   * Auto-detects TSV (tab first) or CSV (comma).
   * Supports Block format AND Flat format. Deterministic fp() merge.
   * --------------------------------------------------------------- */
  function parseDelimitedLine(line, delim) {
    if (delim === '\t') return line.split('\t').map(function (s) { return s.trim(); });
    var out = [], cur = '', inQuotes = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  }

  function detectDelimiter(text) {
    var tabCount = (text.match(/\t/g) || []).length;
    var commaCount = (text.match(/,/g) || []).length;
    return tabCount > 0 ? '\t' : (commaCount > 0 ? ',' : '\t');
  }

  function parsePasteText(raw) {
    var text = String(raw || '').trim();
    if (!text) return { rows: [], delim: '\t', format: 'none' };
    var delim = detectDelimiter(text);
    var lines = text.split(/\r?\n/);

    var curDate = state.meta.activeDate;
    var curStore = state.meta.activeStore || 'DUBAI MALL';
    var format = 'flat';
    var headerMap = null;
    var parsed = [];

    lines.forEach(function (rawLine) {
      var line = rawLine.trim();
      if (!line) return;

      // Block format header: STORE <name> DATE <dd-mm-yyyy or yyyy-mm-dd>
      var blockMatch = /^STORE\s+(.+?)\s+DATE\s+([0-9\-\/]+)$/i.exec(line);
      if (blockMatch) {
        format = 'block';
        curStore = blockMatch[1].trim();
        curDate = normalizeDate(blockMatch[2]) || curDate;
        headerMap = null;
        return;
      }

      var cols = parseDelimitedLine(line, delim);
      if (!cols.length) return;
      var c0u = cols[0].toUpperCase();

      // Skip totals
      if (c0u === 'TOTAL' || c0u === 'GRAND TOTAL' || c0u.indexOf('GRAND TOTAL') === 0 || c0u.indexOf('DAY TOTAL') === 0) {
        return;
      }

      // Detect column header row (ITEM / QTY / UNIT PRICE / ...)
      if (c0u === 'ITEM' || c0u === 'DESCRIPTION' || c0u === 'PRODUCT') {
        headerMap = {};
        cols.forEach(function (h, idx) {
          var hu = h.toUpperCase();
          if (hu.indexOf('ITEM') !== -1 || hu.indexOf('DESC') !== -1 || hu.indexOf('PRODUCT') !== -1) headerMap.item = idx;
          else if (hu === 'QTY' || hu.indexOf('QUANTITY') !== -1) headerMap.qty = idx;
          else if (hu.indexOf('ORIG') !== -1) headerMap.orig = idx;
          else if (hu.indexOf('UNIT PRICE') !== -1 || hu === 'PRICE') headerMap.price = idx;
          else if (hu.indexOf('PLACE') !== -1 || hu.indexOf('STORE') !== -1) headerMap.place = idx;
          else if (hu === 'TIME') headerMap.time = idx;
          else if (hu.indexOf('PROMO') !== -1 || hu.indexOf('REMARK') !== -1) headerMap.promo = idx;
        });
        return;
      }

      // Skip flat DATE header row
      if (c0u === 'DATE' && cols.length >= 3) {
        headerMap = null;
        return;
      }

      // Flat format detection: col[0] looks like a date
      var maybeDate = normalizeDate(cols[0]);
      if (maybeDate && cols.length >= 4) {
        var timeVal = '';
        var descIdx = 1;
        if (/^\d{1,2}:\d{2}/.test(cols[1])) {
          timeVal = cols[1];
          descIdx = 2;
        }
        var desc = cols[descIdx] || '';
        var fQty = parseFloat(cols[descIdx + 1]);
        var fPrice = parseFloat(cols[descIdx + 2]);
        if (desc && isFinite(fQty) && fQty > 0 && isFinite(fPrice) && fPrice >= 0) {
          parsed.push({
            date: maybeDate,
            time: timeVal || nowTime(),
            fullName: desc,
            brand: resolveBrandFromDescription(desc),
            qty: Math.max(1, Math.round(fQty)),
            price: round2(fPrice),
            orig: null,
            place: cols[descIdx + 3] || curStore,
            promo: ''
          });
        }
        return;
      }

      // Block / mapped header format
      if (headerMap && headerMap.item !== undefined) {
        var bItem = cols[headerMap.item] || '';
        var bQty = parseFloat(cols[headerMap.qty !== undefined ? headerMap.qty : 1]);
        var bPrice = parseFloat(cols[headerMap.price !== undefined ? headerMap.price : 2]);
        if (!bItem || !isFinite(bQty) || bQty <= 0 || !isFinite(bPrice)) return;
        var bOrigRaw = headerMap.orig !== undefined ? parseFloat(cols[headerMap.orig]) : NaN;
        parsed.push({
          date: curDate,
          time: (headerMap.time !== undefined && cols[headerMap.time]) ? cols[headerMap.time] : nowTime(),
          fullName: bItem,
          brand: resolveBrandFromDescription(bItem),
          qty: Math.max(1, Math.round(bQty)),
          price: round2(bPrice),
          orig: isFinite(bOrigRaw) && bOrigRaw > 0 ? round2(bOrigRaw) : null,
          place: (headerMap.place !== undefined && cols[headerMap.place]) ? cols[headerMap.place] : curStore,
          promo: headerMap.promo !== undefined ? (cols[headerMap.promo] || '') : ''
        });
        return;
      }

      // Generic fallback row: ITEM, QTY, PRICE
      if (cols.length >= 3) {
        var gItem = cols[0];
        var gQty = parseFloat(cols[1]);
        var gPrice = parseFloat(cols[2]);
        if (gItem && isFinite(gQty) && gQty > 0 && isFinite(gPrice) && gPrice >= 0) {
          parsed.push({
            date: curDate,
            time: nowTime(),
            fullName: gItem,
            brand: resolveBrandFromDescription(gItem),
            qty: Math.max(1, Math.round(gQty)),
            price: round2(gPrice),
            orig: null,
            place: cols[3] || curStore,
            promo: cols[4] || ''
          });
        }
      }
    });

    return { rows: parsed, delim: delim === '\t' ? 'TSV' : 'CSV', format: format };
  }

  function runPasteImport() {
    var result = parsePasteText($('pasteInput').value);
    if (!result.rows.length) {
      $('pastePreview').textContent = 'No valid rows detected. Check formatting and try again.';
      return;
    }
    snap();
    var touched = {};
    result.rows.forEach(function (r) {
      var e = upsertEntry({
        date: r.date,
        time: r.time,
        brand: r.brand,
        fullName: r.fullName,
        qty: r.qty,
        price: r.price,
        orig: r.orig,
        place: r.place,
        promo: r.promo,
        pct: state.meta.globalPct
      });
      touched[e.id] = true;
    });
    mark();
    closeModal('pasteModal');
    $('pasteInput').value = '';
    $('pastePreview').textContent = '';
    renderAll();
    showToast('Imported ' + result.rows.length + ' row(s) (' + Object.keys(touched).length + ' unique) via ' + result.delim, true);
  }

  /* ---------------------------------------------------------------
   * JSON Backup & Restore (validated + sanitized, single undo step)
   * --------------------------------------------------------------- */
  function backupJSON() {
    var payload = {
      schemaVersion: SCHEMA_VERSION,
      catalogVersion: state.catalogVersion,
      exportedAt: new Date().toISOString(),
      catalog: state.catalog,
      entries: state.entries,
      meta: state.meta
    };
    downloadBlob(JSON.stringify(payload, null, 2), 'pharmacy-backup-' + state.meta.workspaceId + '-' + todayISO() + '.json', 'application/json');
    showToast('Downloaded JSON backup');
  }

  function handleRestoreFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function (ev) {
      var parsed;
      try {
        parsed = JSON.parse(String(ev.target.result || ''));
      } catch (e) {
        showToast('Invalid JSON file — nothing was changed');
        return;
      }
      var clean = sanitizeState(parsed);
      if (!clean || !clean.catalog.length) {
        showToast('Invalid backup structure — nothing was changed');
        return;
      }
      snap();
      state = migrateCatalog(clean);
      mark();
      renderAll();
      showToast('Restored backup (' + Object.keys(state.entries).length + ' records)', true);
    };
    reader.onerror = function () {
      showToast('Could not read backup file');
    };
    reader.readAsText(file);
  }

  /* ---------------------------------------------------------------
   * PWA Install Prompt (Chrome / Desktop + iOS Safari guide)
   * --------------------------------------------------------------- */
  var deferredInstall = null;
  function setupPWAInstall() {
    var isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    var isIOS = /iphone|ipad|ipod/i.test(window.navigator.userAgent);
    var btn = $('btnInstall');

    if (isStandalone) {
      btn.classList.add('hidden');
      return;
    }

    if (isIOS) {
      btn.classList.remove('hidden');
      btn.textContent = 'Install';
    }

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredInstall = e;
      btn.classList.remove('hidden');
    });

    window.addEventListener('appinstalled', function () {
      deferredInstall = null;
      btn.classList.add('hidden');
      showToast('App installed');
    });

    btn.addEventListener('click', function () {
      if (deferredInstall) {
        deferredInstall.prompt();
        deferredInstall.userChoice.then(function () {
          deferredInstall = null;
          btn.classList.add('hidden');
        });
      } else if (isIOS) {
        openModal('iosInstallModal');
      }
    });
  }

  /* ---------------------------------------------------------------
   * Event Wiring
   * --------------------------------------------------------------- */
  function wireEvents() {
    // Theme & Side persistence
    $('btnTheme').addEventListener('click', function () {
      var dark = document.documentElement.classList.toggle('dark');
      try { localStorage.setItem('rx_theme', dark ? 'dark' : 'light'); } catch (e) {}
    });

    $('btnSide').addEventListener('click', function () {
      var right = document.documentElement.classList.toggle('side-right');
      try { localStorage.setItem('rx_side', right ? 'right' : 'left'); } catch (e) {}
    });

    $('btnUndo').addEventListener('click', doUndo);
    $('btnRedo').addEventListener('click', doRedo);
    $('toastUndo').addEventListener('click', doUndo);

    // Navigation tabs
    document.querySelectorAll('.nav-tab').forEach(function (btn) {
      btn.addEventListener('click', function () { switchTab(btn.dataset.tab); });
    });

    // Context bar
    $('activeDate').addEventListener('change', function () {
      var d = normalizeDate(this.value);
      if (!d) return;
      if (bufferState) commitBuffer();
      state.meta.activeDate = d;
      mark();
      renderAll();
    });

    $('globalPct').addEventListener('change', function () {
      var v = parseFloat(this.value);
      if (!isFinite(v) || v < 0) v = 0;
      if (v > 100) v = 100;
      snap();
      state.meta.globalPct = round2(v);
      this.value = state.meta.globalPct;
      mark();
      showToast('New sales will use ' + state.meta.globalPct + '% (past rows unchanged)', true);
    });

    $('workspaceId').addEventListener('change', function () {
      var clean = this.value.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'dubai-rep';
      this.value = clean;
      if (clean !== state.meta.workspaceId) {
        state.meta.workspaceId = clean;
        mark();
        subscribeWorkspace();
        showToast('Workspace set to "' + clean + '"');
      }
    });

    $('btnPromos').addEventListener('click', openPromoModal);
    $('btnAddTile').addEventListener('click', function () { openTileEditor(''); });
    $('btnAddStore').addEventListener('click', function () { openStoreModal(''); });

    // Store chips: tap = select, double-tap or long-press = manage store
    var lastStoreTapTime = 0, lastStoreTapName = '', longPressTimer = null;
    $('storeChips').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-store]');
      if (!btn) return;
      var st = btn.dataset.store;
      var now = Date.now();
      if (lastStoreTapName === st && now - lastStoreTapTime < 340) {
        lastStoreTapName = '';
        openStoreModal(st);
        return;
      }
      lastStoreTapName = st;
      lastStoreTapTime = now;
      if (state.meta.activeStore !== st) {
        state.meta.activeStore = st;
        mark();
        renderStores();
      }
    });

    $('storeChips').addEventListener('pointerdown', function (e) {
      var btn = e.target.closest('[data-store]');
      if (!btn) return;
      var st = btn.dataset.store;
      clearTimeout(longPressTimer);
      longPressTimer = setTimeout(function () {
        longPressTimer = null;
        openStoreModal(st);
      }, 550);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) {
      $('storeChips').addEventListener(ev, function () { clearTimeout(longPressTimer); });
    });

    // Store manager form
    $('storeForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var oldName = $('storeOldName').value;
      var newName = $('storeNewName').value.trim();
      if (!newName) return;
      if (oldName) {
        renameStoreEverywhere(oldName, newName);
      } else {
        var exists = state.meta.storeList.some(function (s) { return s.toUpperCase() === newName.toUpperCase(); });
        if (exists) { showToast('Store already exists'); return; }
        snap();
        state.meta.storeList.push(newName.slice(0, 60));
        state.meta.activeStore = newName.slice(0, 60);
        mark();
        renderStores();
        showToast('Added store "' + newName + '"', true);
      }
      closeModal('storeModal');
    });

    $('storeDeleteBtn').addEventListener('click', function () {
      var oldName = $('storeOldName').value;
      if (!oldName) return;
      closeModal('storeModal');
      askConfirm('Delete Store', 'Remove "' + oldName + '" from store buttons? Existing sales records will NOT be deleted.', 'Delete Store', function () {
        deleteStoreOnly(oldName);
      });
    });

    // Brand chips & search & sort
    $('brandChips').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-brand]');
      if (!btn) return;
      selectedBrand = btn.dataset.brand;
      renderBrandChips();
      renderProductGrid();
    });

    $('catalogSearch').addEventListener('input', function () {
      searchQuery = this.value;
      renderProductGrid();
    });

    $('sortMost').addEventListener('click', function () {
      state.meta.sortMode = 'most';
      mark();
      renderContext();
      renderProductGrid();
    });
    $('sortAZ').addEventListener('click', function () {
      state.meta.sortMode = 'az';
      mark();
      renderContext();
      renderProductGrid();
    });

    // Product grid taps (450 ms guard + 3s delay-show buffer; edit icon opens tile editor)
    $('productGrid').addEventListener('click', function (e) {
      var editBtn = e.target.closest('[data-edit-tile]');
      if (editBtn) {
        e.stopPropagation();
        if (bufferState) commitBuffer();
        openTileEditor(editBtn.dataset.editTile);
        return;
      }
      var card = e.target.closest('.tile-card');
      if (card) handleTileTap(card.dataset.id);
    });

    // Buffer banner controls
    $('bufferPlus').addEventListener('click', function () {
      if (!bufferState) return;
      bufferState.qty += 1;
      restartBufferTimer();
      renderBufferBanner();
    });
    $('bufferMinus').addEventListener('click', function () {
      if (!bufferState) return;
      if (bufferState.qty <= 1) { cancelBuffer(); return; }
      bufferState.qty -= 1;
      restartBufferTimer();
      renderBufferBanner();
    });
    $('bufferUndo').addEventListener('click', cancelBuffer);
    $('bufferEdit').addEventListener('click', openEditDialogForBuffer);
    $('bufferConfirm').addEventListener('click', commitBuffer);

    // Inline edits & steppers in ENTRIES and LEDGER tables
    function handleTableClick(e) {
      var delBtn = e.target.closest('[data-del-entry]');
      if (delBtn) {
        var eid = delBtn.dataset.delEntry;
        var ent = state.entries[eid];
        if (!ent) return;
        snap();
        state.entries[eid] = Object.assign({}, ent, { deleted: true, updatedAt: Date.now(), updatedBy: DEVICE_ID });
        mark();
        renderAll();
        showToast('Deleted entry', true);
        return;
      }
      var editBtn = e.target.closest('[data-open-edit]');
      if (editBtn) {
        openEditDialogForEntry(editBtn.dataset.openEdit);
        return;
      }
      var stepBtn = e.target.closest('[data-step]');
      if (stepBtn) {
        var tr = stepBtn.closest('tr[data-entry-id]');
        if (!tr) return;
        var id = tr.dataset.entryId;
        var item = state.entries[id];
        if (!item) return;
        var delta = parseInt(stepBtn.dataset.step, 10);
        var nextQty = item.qty + delta;
        snap();
        if (nextQty <= 0) {
          state.entries[id] = Object.assign({}, item, { deleted: true, updatedAt: Date.now(), updatedBy: DEVICE_ID });
        } else {
          item.qty = nextQty;
          item.updatedAt = Date.now();
          item.updatedBy = DEVICE_ID;
        }
        mark();
        renderAll();
      }
      var waBtn = e.target.closest('[data-wa-date]');
      if (waBtn) shareWhatsApp(waBtn.dataset.waDate);
      var openDateBtn = e.target.closest('[data-open-date]');
      if (openDateBtn) {
        state.meta.activeDate = openDateBtn.dataset.openDate;
        mark();
        switchTab('entries');
        renderAll();
      }
    }

    function handleTableChange(e) {
      // Ledger group header store rename input
      if (e.target.matches('[data-ledger-store]')) {
        renameStoreForDate(e.target.dataset.ledgerStore, e.target.value);
        return;
      }
      // History inputs
      if (e.target.matches('[data-hfield]')) {
        var htr = e.target.closest('tr[data-hdate]');
        if (!htr) return;
        var d = htr.dataset.hdate;
        var field = e.target.dataset.hfield;
        snap();
        if (!state.meta.historyMeta[d]) state.meta.historyMeta[d] = { reportSentDate: '', amountReceived: 0 };
        if (field === 'reportSentDate') state.meta.historyMeta[d].reportSentDate = normalizeDate(e.target.value) || '';
        if (field === 'amountReceived') state.meta.historyMeta[d].amountReceived = round2(Math.max(0, Number(e.target.value) || 0));
        mark();
        renderHistory();
        return;
      }
      // Entry inline field edits
      if (e.target.matches('[data-efield]')) {
        var tr = e.target.closest('tr[data-entry-id]');
        if (!tr) return;
        var id = tr.dataset.entryId;
        var ent = state.entries[id];
        if (!ent) return;
        var f = e.target.dataset.efield;
        var val = e.target.value;

        snap();
        if (f === 'qty') {
          ent.qty = Math.max(1, Math.round(Number(val) || 1));
          ent.updatedAt = Date.now();
          ent.updatedBy = DEVICE_ID;
        } else if (f === 'pct') {
          ent.pct = round2(Math.min(100, Math.max(0, Number(val) || 0)));
          ent.updatedAt = Date.now();
          ent.updatedBy = DEVICE_ID;
        } else if (f === 'fullName' || f === 'price' || f === 'place') {
          var nextName = f === 'fullName' ? String(val).trim() : ent.fullName;
          var nextPrice = f === 'price' ? round2(Math.max(0, Number(val) || 0)) : ent.price;
          var nextPlace = f === 'place' ? String(val).trim() : ent.place;
          if (!nextName || !nextPlace) { renderAll(); return; }
          var newId = fp(ent.date, nextName, nextPrice, nextPlace);
          var now = Date.now();
          if (newId !== id) {
            state.entries[id] = Object.assign({}, ent, { deleted: true, updatedAt: now, updatedBy: DEVICE_ID });
            if (state.entries[newId] && !state.entries[newId].deleted) {
              state.entries[newId].qty += ent.qty;
              state.entries[newId].updatedAt = now;
              state.entries[newId].updatedBy = DEVICE_ID;
            } else {
              state.entries[newId] = Object.assign({}, ent, {
                id: newId,
                fullName: nextName,
                price: nextPrice,
                place: nextPlace,
                deleted: false,
                updatedAt: now,
                updatedBy: DEVICE_ID
              });
            }
          } else {
            ent.fullName = nextName;
            ent.price = nextPrice;
            ent.place = nextPlace;
            ent.updatedAt = now;
            ent.updatedBy = DEVICE_ID;
          }
        }
        mark();
        renderAll();
      }
    }

    ['entriesTbody', 'ledgerContainer', 'historyTbody'].forEach(function (cid) {
      $(cid).addEventListener('click', handleTableClick);
      $(cid).addEventListener('change', handleTableChange);
    });

    // Toolbar buttons (Ledger & History)
    $('btnPasteImport').addEventListener('click', function () {
      $('pastePreview').textContent = '';
      openModal('pasteModal');
      setTimeout(function () { $('pasteInput').focus(); }, 40);
    });
    $('btnPastePreview').addEventListener('click', function () {
      var res = parsePasteText($('pasteInput').value);
      $('pastePreview').textContent = res.rows.length
        ? 'Detected ' + res.rows.length + ' row(s) (' + res.delim + ', ' + res.format + ' format). Ready to import.'
        : 'No valid rows detected.';
    });
    $('btnPasteCommit').addEventListener('click', runPasteImport);

    $('btnExportJpg').addEventListener('click', exportLedgerJPG);
    $('btnExportCsv').addEventListener('click', exportCSV);
    $('btnExportTsv').addEventListener('click', exportTSV);
    $('btnExportWaAll').addEventListener('click', function () { shareWhatsApp(''); });

    $('btnBackupJson').addEventListener('click', backupJSON);
    $('btnRestoreJson').addEventListener('click', function () {
      $('restoreFileInput').value = '';
      $('restoreFileInput').click();
    });
    $('restoreFileInput').addEventListener('change', function () {
      if (this.files && this.files[0]) handleRestoreFile(this.files[0]);
    });

    // Tile editor form
    $('tileBrand').addEventListener('input', updateTilePreview);
    $('tileName').addEventListener('input', updateTilePreview);
    $('tilePhotoInput').addEventListener('change', function () {
      if (!this.files || !this.files[0]) return;
      cropImageTo180Jpeg(this.files[0]).then(function (dataUrl) {
        pendingPhotoData = dataUrl;
        $('tilePhotoPreview').src = dataUrl;
        $('tilePhotoPreview').classList.remove('hidden');
        $('tilePhotoClear').classList.remove('hidden');
      }).catch(function () { showToast('Could not process photo'); });
    });
    $('tilePhotoClear').addEventListener('click', function () {
      pendingPhotoData = '';
      $('tilePhotoPreview').classList.add('hidden');
      $('tilePhotoClear').classList.add('hidden');
    });

    $('tileForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var id = $('tileId').value;
      var brand = $('tileBrand').value.trim().toUpperCase().slice(0, 8) || 'GEN';
      var name = $('tileName').value.trim();
      var price = round2(Math.max(0, Number($('tilePrice').value) || 0));
      var promoPrice = round2(Math.max(0, Number($('tilePromoPrice').value) || 0));
      var gen = makeGeneratedNames(brand, name);
      if (!name) return;

      snap();
      var itemObj = {
        id: id || ('custom_' + hashStr(brand + '|' + name + '|' + Date.now())),
        brand: brand,
        name: name,
        short: gen.short,
        full: gen.full,
        price: price,
        promoPrice: promoPrice,
        promoFrom: normalizeDate($('tilePromoFrom').value) || '',
        promoUntil: normalizeDate($('tilePromoUntil').value) || '',
        promoOn: $('tilePromoOn').checked,
        promoLabel: $('tilePromoLabel').value.trim(),
        img: pendingPhotoData || '',
        updatedAt: Date.now(),
        updatedBy: DEVICE_ID
      };

      var idx = state.catalog.findIndex(function (c) { return c.id === itemObj.id; });
      if (idx !== -1) state.catalog[idx] = itemObj;
      else state.catalog.push(itemObj);

      mark();
      closeModal('tileModal');
      renderAll();
      showToast(idx !== -1 ? 'Updated tile "' + itemObj.short + '"' : 'Added tile "' + itemObj.short + '"', true);
    });

    $('tileDeleteBtn').addEventListener('click', function () {
      var id = $('tileId').value;
      if (!id) return;
      closeModal('tileModal');
      askConfirm('Delete Product Tile', 'Remove this tile from the catalog? Past sales will remain untouched.', 'Delete Tile', function () {
        snap();
        state.catalog = state.catalog.filter(function (c) { return c.id !== id; });
        mark();
        renderAll();
        showToast('Deleted product tile', true);
      });
    });

    // Promo modal handlers
    $('btnApplyWindowAll').addEventListener('click', function () {
      var from = normalizeDate($('promoGlobalFrom').value);
      var until = normalizeDate($('promoGlobalUntil').value);
      if (!from || !until) { showToast('Select both From and Until dates'); return; }
      snap();
      state.meta.promoFrom = from;
      state.meta.promoUntil = until;
      state.catalog.forEach(function (c) {
        c.promoFrom = from;
        c.promoUntil = until;
      });
      mark();
      renderPromoTable();
      renderProductGrid();
      showToast('Applied promo window ' + formatDMY(from) + ' → ' + formatDMY(until), true);
    });

    $('btnPaxas35').addEventListener('click', function () {
      var from = normalizeDate($('promoGlobalFrom').value) || state.meta.promoFrom;
      var until = normalizeDate($('promoGlobalUntil').value) || state.meta.promoUntil;
      snap();
      var count = 0;
      state.catalog.forEach(function (c) {
        if (c.brand === 'PX') {
          c.promoPrice = round2(c.price * 0.65);
          c.promoFrom = from;
          c.promoUntil = until;
          c.promoOn = true;
          c.promoLabel = 'PAXAS 35% OFF';
          count++;
        }
      });
      mark();
      renderPromoTable();
      renderProductGrid();
      showToast('Set 35% promo on ' + count + ' PAXAS items', true);
    });

    $('promoTbody').addEventListener('change', function (e) {
      var tr = e.target.closest('tr[data-pid]');
      if (!tr) return;
      var pid = tr.dataset.pid;
      var item = state.catalog.filter(function (c) { return c.id === pid; })[0];
      if (!item) return;
      var f = e.target.dataset.pfield;
      snap();
      if (f === 'promoOn') item.promoOn = e.target.checked;
      else if (f === 'price') item.price = round2(Math.max(0, Number(e.target.value) || 0));
      else if (f === 'promoPrice') item.promoPrice = round2(Math.max(0, Number(e.target.value) || 0));
      else if (f === 'promoFrom') item.promoFrom = normalizeDate(e.target.value) || '';
      else if (f === 'promoUntil') item.promoUntil = normalizeDate(e.target.value) || '';
      mark();
      renderPromoTable();
      renderProductGrid();
    });

    // Edit entry / buffer form
    $('editForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var mode = $('editMode').value;
      var name = $('editName').value.trim();
      var qty = Math.max(1, Math.round(Number($('editQty').value) || 1));
      var price = round2(Math.max(0, Number($('editPrice').value) || 0));
      var origRaw = parseFloat($('editOrig').value);
      var orig = isFinite(origRaw) && origRaw > 0 ? round2(origRaw) : null;
      var pct = round2(Math.min(100, Math.max(0, Number($('editPct').value) || 0)));
      var place = $('editPlace').value.trim() || state.meta.activeStore;
      var date = normalizeDate($('editDate').value) || state.meta.activeDate;
      var promo = $('editPromo').value.trim();

      if (mode === 'buffer') {
        bufferState = {
          itemId: bufferState ? bufferState.itemId : '',
          brand: resolveBrandFromDescription(name),
          fullName: name,
          qty: qty,
          price: price,
          orig: orig,
          pct: pct,
          place: place,
          date: date,
          promo: promo,
          startedAt: Date.now(),
          timer: null
        };
        closeModal('editModal');
        commitBuffer();
        return;
      }

      var oldId = $('editEntryId').value;
      var oldEnt = state.entries[oldId];
      if (!oldEnt) return;
      snap();
      var newId = fp(date, name, price, place);
      var now = Date.now();
      if (newId !== oldId) {
        state.entries[oldId] = Object.assign({}, oldEnt, { deleted: true, updatedAt: now, updatedBy: DEVICE_ID });
      }
      state.entries[newId] = {
        id: newId,
        date: date,
        time: oldEnt.time || nowTime(),
        brand: resolveBrandFromDescription(name),
        fullName: name,
        qty: qty,
        price: price,
        orig: orig,
        pct: pct,
        place: place,
        promo: promo,
        deleted: false,
        updatedAt: now,
        updatedBy: DEVICE_ID
      };
      mark();
      closeModal('editModal');
      renderAll();
      showToast('Saved entry', true);
    });

    $('editDeleteBtn').addEventListener('click', function () {
      var id = $('editEntryId').value;
      if (!id || !state.entries[id]) return;
      snap();
      state.entries[id] = Object.assign({}, state.entries[id], { deleted: true, updatedAt: Date.now(), updatedBy: DEVICE_ID });
      mark();
      closeModal('editModal');
      renderAll();
      showToast('Deleted entry', true);
    });

    // Confirm modal OK
    $('confirmOkBtn').addEventListener('click', function () {
      var cb = confirmCallback;
      confirmCallback = null;
      closeModal('confirmModal');
      if (cb) cb();
    });

    // Close modals via close buttons or backdrop click
    document.querySelectorAll('[data-close]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var mid = btn.dataset.close;
        closeModal(mid);
        if (mid === 'editModal' && $('editMode').value === 'buffer' && bufferState) {
          restartBufferTimer();
        }
      });
    });

    document.querySelectorAll('.modal-overlay').forEach(function (ov) {
      ov.addEventListener('click', function (e) {
        if (e.target === ov) {
          ov.classList.add('hidden');
          if (ov.id === 'editModal' && $('editMode').value === 'buffer' && bufferState) {
            restartBufferTimer();
          }
        }
      });
    });

    // Connectivity listeners: flush offline queue when Wi-Fi returns
    window.addEventListener('online', function () {
      if (fb.configured && fb.user) flushSyncQueue();
      else initFirebase();
    });
    window.addEventListener('offline', function () {
      setSyncLabel('Offline', 'offline');
    });

    // Commit buffer before closing/hiding page
    window.addEventListener('pagehide', function () {
      if (bufferState) commitBuffer();
    });
  }

  /* ---------------------------------------------------------------
   * Boot Sequence (offline-first)
   * --------------------------------------------------------------- */
  async function boot() {
    state = await loadLocal();
    wireEvents();
    setupPWAInstall();
    renderAll();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }

    initFirebase();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
