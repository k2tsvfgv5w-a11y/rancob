// Shared cross-tab Supabase Auth session store for /akun/ and /app/.
// Stores access_token, refresh_token, expires_at, and email in localStorage by
// default, or in per-tab sessionStorage when `ephemeral: true` ("Don't remember
// me on this device" for shared/lab computers). Refreshes expiring tokens via
// POST /auth/v1/token?grant_type=refresh_token and propagates sign-in/sign-out
// across open tabs via the `storage` event.

export const SESSION_KEY = 'rancob.session.v1';
export const TAB_SESSION_KEY = 'rancob.session.tab.v1';
export const LEGACY_SESSION_KEY = 'rancob.akun.session';
export const REFRESH_MARGIN_SECONDS = 60;

function safeStorage(getFn) {
  try {
    const s = getFn();
    return s && typeof s.getItem === 'function' ? s : null;
  } catch {
    return null;
  }
}

function decodeJwtPayload(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const json = typeof globalThis.atob === 'function'
      ? globalThis.atob(pad)
      : Buffer.from(pad, 'base64').toString('utf8');
    const payload = JSON.parse(json);
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

/** Extracts `exp` (Unix seconds) from a standard 3-part JWT payload if present. */
export function jwtExpSeconds(token) {
  const payload = decodeJwtPayload(token);
  return Number.isFinite(payload?.exp) && payload.exp > 0 ? Math.floor(payload.exp) : null;
}

/** Extracts `sub` (user UUID) from a standard 3-part JWT payload if present. */
export function jwtSub(token) {
  const payload = decodeJwtPayload(token);
  return typeof payload?.sub === 'string' && payload.sub ? payload.sub : null;
}

/** Normalizes raw auth payloads into `{ access_token, refresh_token, expires_at, email, token, ephemeral }`. */
export function normalizeSession(raw, nowMs = Date.now(), ephemeralOverride = null) {
  if (!raw || typeof raw !== 'object') return null;
  const accessToken = typeof raw.access_token === 'string' && raw.access_token.trim()
    ? raw.access_token.trim()
    : typeof raw.token === 'string' && raw.token.trim()
      ? raw.token.trim()
      : null;
  if (!accessToken) return null;

  const refreshToken = typeof raw.refresh_token === 'string' && raw.refresh_token.trim()
    ? raw.refresh_token.trim()
    : null;

  let expiresAt = null;
  const rawExpAt = Number(raw.expires_at);
  const rawExpIn = Number(raw.expires_in);
  if (Number.isFinite(rawExpAt) && rawExpAt > 0) {
    expiresAt = rawExpAt > 1e11 ? Math.floor(rawExpAt / 1000) : Math.floor(rawExpAt);
  } else if (Number.isFinite(rawExpIn) && rawExpIn > 0) {
    expiresAt = Math.floor(nowMs / 1000) + Math.floor(rawExpIn);
  } else {
    expiresAt = jwtExpSeconds(accessToken);
  }

  const email = typeof raw.email === 'string' ? raw.email.trim().toLowerCase() : '';
  const ephemeral = ephemeralOverride !== null ? Boolean(ephemeralOverride) : Boolean(raw.ephemeral);

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_at: expiresAt,
    email,
    token: accessToken,
    ephemeral,
  };
}

/** Returns true if `session` is missing or expires within `marginSec` seconds. */
export function isExpiringSoon(session, nowMs = Date.now(), marginSec = REFRESH_MARGIN_SECONDS) {
  if (!session?.access_token) return true;
  if (!Number.isFinite(session.expires_at)) return false;
  return Math.floor(nowMs / 1000) + marginSec >= session.expires_at;
}

function serializeSession(s) {
  return JSON.stringify({
    access_token: s.access_token,
    refresh_token: s.refresh_token,
    expires_at: s.expires_at,
    email: s.email,
  });
}

function sameSession(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.access_token === b.access_token &&
    a.refresh_token === b.refresh_token &&
    a.expires_at === b.expires_at &&
    a.email === b.email &&
    Boolean(a.ephemeral) === Boolean(b.ephemeral)
  );
}

export function createSessionStore({
  url,
  key,
  storage = safeStorage(() => globalThis.localStorage),
  legacyStorage = safeStorage(() => globalThis.sessionStorage),
  tabStorage = legacyStorage,
  target = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
  fetch: f = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  const origin = String(url ?? '').replace(/\/+$/, '');
  const listeners = new Set();
  let memSession = null;
  let inflight = null;

  function dropLegacy() {
    try { legacyStorage?.removeItem?.(LEGACY_SESSION_KEY); } catch { /* ignore */ }
  }

  function readStorage() {
    // 1. Check ephemeral per-tab sessionStorage first ("Don't remember me")
    if (tabStorage) {
      try {
        const tabRaw = tabStorage.getItem(TAB_SESSION_KEY);
        if (tabRaw) {
          const parsed = normalizeSession(JSON.parse(tabRaw), now(), true);
          if (parsed) {
            memSession = parsed;
            return parsed;
          }
        }
      } catch { /* ignore */ }
    }

    // 2. Check persistent cross-tab localStorage
    if (storage) {
      try {
        const raw = storage.getItem(SESSION_KEY);
        if (raw) {
          const parsed = normalizeSession(JSON.parse(raw), now(), false);
          if (parsed) {
            memSession = parsed;
            return parsed;
          }
        }
      } catch {
        return memSession;
      }
    } else if (!tabStorage) {
      return memSession;
    }

    // 3. One-time migration from legacy per-tab sessionStorage if present
    try {
      const legacyRaw = legacyStorage?.getItem?.(LEGACY_SESSION_KEY);
      if (legacyRaw) {
        dropLegacy();
        const migrated = normalizeSession(JSON.parse(legacyRaw), now(), false);
        if (migrated) {
          memSession = migrated;
          try { storage?.setItem?.(SESSION_KEY, serializeSession(migrated)); } catch { /* ignore */ }
          return migrated;
        }
      }
    } catch {
      /* ignore */
    }

    memSession = null;
    return null;
  }

  function notify(next) {
    for (const fn of [...listeners]) {
      try { fn(next); } catch { /* ignore listener error */ }
    }
  }

  function get() {
    return readStorage();
  }

  function clear() {
    const prev = memSession ?? readStorage();
    memSession = null;
    try { storage?.removeItem?.(SESSION_KEY); } catch { /* ignore */ }
    try { tabStorage?.removeItem?.(TAB_SESSION_KEY); } catch { /* ignore */ }
    dropLegacy();
    if (prev !== null) notify(null);
  }

  function save(raw, opts = {}) {
    if (!raw) {
      clear();
      return null;
    }
    const prev = memSession ?? readStorage();
    const ephemeral = opts.ephemeral !== undefined ? Boolean(opts.ephemeral) : Boolean(raw.ephemeral);
    const next = normalizeSession(raw, now(), ephemeral);
    if (!next) {
      clear();
      return null;
    }
    memSession = next;
    if (ephemeral) {
      try { tabStorage?.setItem?.(TAB_SESSION_KEY, serializeSession(next)); } catch { /* ignore */ }
      try { storage?.removeItem?.(SESSION_KEY); } catch { /* ignore */ }
    } else {
      try { storage?.setItem?.(SESSION_KEY, serializeSession(next)); } catch { /* ignore */ }
      try { tabStorage?.removeItem?.(TAB_SESSION_KEY); } catch { /* ignore */ }
    }
    dropLegacy();
    if (!sameSession(prev, next)) notify(next);
    return next;
  }

  async function refresh() {
    if (inflight) return inflight;
    inflight = (async () => {
      const latest = readStorage();
      if (!latest) return { ok: false, error: 'signedOut', session: null };
      if (!isExpiringSoon(latest, now()) && latest.expires_at !== null) {
        return { ok: true, session: latest };
      }
      if (!latest.refresh_token) {
        clear();
        return { ok: false, error: 'expired', session: null };
      }

      let res;
      try {
        res = await f(`${origin}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: key },
          body: JSON.stringify({ refresh_token: latest.refresh_token }),
        });
      } catch {
        return { ok: false, error: 'network', session: latest };
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 400 || res.status === 401 || res.status === 403) {
          const concurrent = readStorage();
          if (
            concurrent &&
            concurrent.access_token !== latest.access_token &&
            !isExpiringSoon(concurrent, now())
          ) {
            return { ok: true, session: concurrent };
          }
          clear();
          return { ok: false, error: 'expired', session: null };
        }
        return { ok: false, error: 'server', session: latest };
      }

      if (!data?.access_token) {
        clear();
        return { ok: false, error: 'expired', session: null };
      }

      const refreshed = save({
        access_token: data.access_token,
        refresh_token: data.refresh_token ?? latest.refresh_token,
        expires_at: data.expires_at,
        expires_in: data.expires_in,
        email: data.user?.email || latest.email,
      }, { ephemeral: latest.ephemeral });
      return { ok: true, session: refreshed };
    })();

    try {
      return await inflight;
    } finally {
      inflight = null;
    }
  }

  async function ensureValid() {
    const current = readStorage();
    if (!current) return { ok: false, error: 'signedOut', session: null };
    if (!isExpiringSoon(current, now())) return { ok: true, session: current };
    return refresh();
  }

  async function signOut() {
    const tok = readStorage()?.access_token ?? null;
    clear();
    if (tok && typeof f === 'function' && origin) {
      try {
        await f(`${origin}/auth/v1/logout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: key,
            Authorization: `Bearer ${tok}`,
          },
          body: '{}',
        });
      } catch {
        /* local session is already cleared */
      }
    }
    return { ok: true };
  }

  function onStorageEvent(ev) {
    if (ev && ev.key !== null && ev.key !== undefined && ev.key !== SESSION_KEY) return;
    const prev = memSession;
    const next = readStorage();
    if (!sameSession(prev, next)) notify(next);
  }

  if (target && typeof target.addEventListener === 'function') {
    target.addEventListener('storage', onStorageEvent);
  }

  readStorage();

  return {
    get,
    save,
    clear,
    refresh,
    ensureValid,
    signOut,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() {
      listeners.clear();
      if (target && typeof target.removeEventListener === 'function') {
        target.removeEventListener('storage', onStorageEvent);
      }
    },
  };
}
