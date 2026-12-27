// Rancob Web (W4): whether the signed-in account has Rancob Pro, so the web app can lift the
// Free plan's 1-active-experiment limit. The server stays the authority for cloud sync
// (PT402); this only decides what the local UI allows. The last known expiry is cached in
// localStorage so Pro keeps working offline until it expires, and is cleared on sign-out.
import { createProClient, isProActive } from '../../akun/pro.js';

export const PRO_CACHE_KEY = 'rancob.web.pro.v1';

function safeStorage(getFn) {
  try {
    const s = getFn();
    return s && typeof s.getItem === 'function' ? s : null;
  } catch {
    return null;
  }
}

export function createProStatus({ session, url, key, fetch: f = globalThis.fetch, storage, now = () => new Date() }) {
  const store = storage ?? safeStorage(() => globalThis.localStorage);
  let proUntil = null;
  let cachedFor = null; // email the cached expiry belongs to
  const listeners = new Set();
  const client = createProClient({ url, key, fetch: f });

  function readCache() {
    try {
      const raw = store?.getItem(PRO_CACHE_KEY);
      const v = raw ? JSON.parse(raw) : null;
      if (v && typeof v.email === 'string') {
        cachedFor = v.email;
        proUntil = typeof v.proUntil === 'string' ? v.proUntil : null;
      }
    } catch {
      proUntil = null;
      cachedFor = null;
    }
  }

  function writeCache(email) {
    try {
      if (email && proUntil) store?.setItem(PRO_CACHE_KEY, JSON.stringify({ email, proUntil }));
      else store?.removeItem(PRO_CACHE_KEY);
    } catch {
      // Storage unavailable: the in-memory value still works for this tab.
    }
  }

  function emit() {
    for (const fn of listeners) fn(isPro());
  }

  function isPro() {
    const u = session.get();
    if (!u?.email || u.email !== cachedFor) return false;
    return isProActive(proUntil, now());
  }

  async function refresh() {
    const u = session.get();
    if (!u?.email) {
      clear();
      return false;
    }
    const v = await session.ensureValid();
    if (!v?.session) return isPro();
    const r = await client.getEntitlement(v.session.access_token);
    if (r.ok) {
      proUntil = r.proUntil;
      cachedFor = u.email;
      writeCache(u.email);
      emit();
    }
    // Network or server error: keep the cached value instead of locking a Pro user out.
    return isPro();
  }

  function clear() {
    const had = isPro();
    proUntil = null;
    cachedFor = null;
    writeCache(null);
    if (had) emit();
  }

  readCache();

  return {
    isPro,
    refresh,
    clear,
    proUntil: () => proUntil,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
