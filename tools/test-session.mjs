#!/usr/bin/env node
// Tests for the W2 shared cross-tab session module and /app/ CSP:
// node --test tools/test-session.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
const {
  SESSION_KEY,
  TAB_SESSION_KEY,
  LEGACY_SESSION_KEY,
  createSessionStore,
  isExpiringSoon,
  jwtExpSeconds,
} = await import(join(site, 'shared/session.js'));
const { createAuth } = await import(join(site, 'akun/auth.js'));

/** Simulates shared browser localStorage across multiple open tabs (/akun/ and /app/). */
function makeBrowserEnv() {
  const shared = new Map();
  const tabs = new Set();

  function createTab() {
    const legacy = new Map();
    const listeners = new Set();
    const target = {
      addEventListener(type, fn) { if (type === 'storage') listeners.add(fn); },
      removeEventListener(type, fn) { if (type === 'storage') listeners.delete(fn); },
      dispatch(ev) { for (const fn of [...listeners]) fn(ev); },
    };
    const tab = {
      target,
      legacyStorage: {
        getItem: (k) => legacy.get(k) ?? null,
        setItem: (k, v) => legacy.set(k, String(v)),
        removeItem: (k) => legacy.delete(k),
      },
      storage: {
        getItem: (k) => shared.get(k) ?? null,
        setItem(k, v) {
          const oldValue = shared.get(k) ?? null;
          const newValue = String(v);
          shared.set(k, newValue);
          if (oldValue !== newValue) {
            for (const other of tabs) {
              if (other !== tab) other.target.dispatch({ key: k, oldValue, newValue });
            }
          }
        },
        removeItem(k) {
          if (!shared.has(k)) return;
          const oldValue = shared.get(k);
          shared.delete(k);
          for (const other of tabs) {
            if (other !== tab) other.target.dispatch({ key: k, oldValue, newValue: null });
          }
        },
      },
    };
    tabs.add(tab);
    return tab;
  }

  return { shared, createTab };
}

function makeFakeJwt(payload) {
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}.sig`;
}

test('sign-in on /akun/ is immediately recognized in /app/ and across open tabs', async () => {
  const env = makeBrowserEnv();
  const akunTab = env.createTab();
  const appTab = env.createTab();
  const nowMs = 1_796_130_000_000;

  const verifyFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      access_token: 'jwt-1',
      refresh_token: 'ref-1',
      expires_in: 3600,
      user: { email: 'Rina@Kampus.ac.id' },
    }),
  });

  const auth = createAuth({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    fetch: verifyFetch,
    now: () => nowMs,
  });

  const akunSession = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    storage: akunTab.storage,
    legacyStorage: akunTab.legacyStorage,
    target: akunTab.target,
    now: () => nowMs,
  });

  const appSession = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    storage: appTab.storage,
    legacyStorage: appTab.legacyStorage,
    target: appTab.target,
    now: () => nowMs,
  });

  const appEvents = [];
  appSession.subscribe((s) => appEvents.push(s));

  assert.equal(appSession.get(), null);

  const verified = await auth.verifyCode('rina@kampus.ac.id', '12345678');
  assert.equal(verified.ok, true);
  akunSession.save(verified.session);

  // /app/ sees the session both via live `storage` event and via `get()`
  assert.equal(appEvents.length, 1);
  assert.equal(appEvents[0].email, 'rina@kampus.ac.id');
  assert.deepEqual(appSession.get(), {
    access_token: 'jwt-1',
    refresh_token: 'ref-1',
    expires_at: 1_796_133_600,
    email: 'rina@kampus.ac.id',
    token: 'jwt-1',
    ephemeral: false,
  });

  // Opening a brand-new /app/ tab later also reads the persisted session
  const appTab2 = env.createTab();
  const appSession2 = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    storage: appTab2.storage,
    legacyStorage: appTab2.legacyStorage,
    target: appTab2.target,
    now: () => nowMs,
  });
  assert.equal(appSession2.get()?.access_token, 'jwt-1');
  assert.equal(appSession2.get()?.refresh_token, 'ref-1');
});

test('expired or near-expiry token refreshes automatically with single-flight deduplication', async () => {
  const env = makeBrowserEnv();
  const tab = env.createTab();
  let clockMs = 1_796_130_000_000;
  const calls = [];

  const fetchMock = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'jwt-2',
        refresh_token: 'ref-2',
        expires_in: 3600,
        user: { email: 'rina@kampus.ac.id' },
      }),
    };
  };

  const store = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co/',
    key: 'sb_publishable_test',
    storage: tab.storage,
    legacyStorage: tab.legacyStorage,
    target: tab.target,
    fetch: fetchMock,
    now: () => clockMs,
  });

  store.save({
    access_token: 'jwt-1',
    refresh_token: 'ref-1',
    expires_at: 1_796_133_600,
    email: 'rina@kampus.ac.id',
  });

  // Fresh token: ensureValid does NOT call network
  const valid1 = await store.ensureValid();
  assert.equal(valid1.ok, true);
  assert.equal(valid1.session.access_token, 'jwt-1');
  assert.equal(calls.length, 0);

  // Advance clock to 30s before expiry (within 60s refresh margin)
  clockMs = (1_796_133_600 - 30) * 1000;
  assert.equal(isExpiringSoon(store.get(), clockMs), true);

  // Concurrent ensureValid() calls share a single POST /auth/v1/token?grant_type=refresh_token
  const [r1, r2] = await Promise.all([store.ensureValid(), store.ensureValid()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://wxfvupvzxiudmmeyjxqw.supabase.co/auth/v1/token?grant_type=refresh_token');
  assert.equal(calls[0].opts.headers.apikey, 'sb_publishable_test');
  assert.deepEqual(calls[0].body, { refresh_token: 'ref-1' });

  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r1.session.access_token, 'jwt-2');
  assert.equal(r2.session.refresh_token, 'ref-2');
  assert.equal(store.get().expires_at, Math.floor(clockMs / 1000) + 3600);
});

test('refresh failure: 400/401 clears session, while offline network error preserves refresh_token', async () => {
  const env = makeBrowserEnv();
  const tab = env.createTab();
  const expiredAt = 1_796_130_000;
  const nowMs = (expiredAt + 120) * 1000;

  let mode = 'offline';
  const fetchMock = async () => {
    if (mode === 'offline') throw new TypeError('Failed to fetch');
    return { ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) };
  };

  const store = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    storage: tab.storage,
    legacyStorage: tab.legacyStorage,
    target: tab.target,
    fetch: fetchMock,
    now: () => nowMs,
  });

  store.save({
    access_token: 'jwt-old',
    refresh_token: 'ref-keep',
    expires_at: expiredAt,
    email: 'rina@kampus.ac.id',
  });

  // Offline: fails with 'network' but does NOT erase refresh_token from storage
  const off = await store.ensureValid();
  assert.equal(off.ok, false);
  assert.equal(off.error, 'network');
  assert.equal(store.get()?.refresh_token, 'ref-keep');

  // Revoked refresh token (400): clears session cleanly
  mode = 'revoked';
  const rev = await store.ensureValid();
  assert.equal(rev.ok, false);
  assert.equal(rev.error, 'expired');
  assert.equal(store.get(), null);
  assert.equal(env.shared.has(SESSION_KEY), false);
});

test('signOut clears session across all open tabs and calls /auth/v1/logout', async () => {
  const env = makeBrowserEnv();
  const akunTab = env.createTab();
  const appTab = env.createTab();
  const logoutCalls = [];

  const logoutFetch = async (url, opts) => {
    logoutCalls.push({ url, opts });
    return { ok: true, status: 204, json: async () => ({}) };
  };

  const akunSession = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    storage: akunTab.storage,
    legacyStorage: akunTab.legacyStorage,
    target: akunTab.target,
    fetch: logoutFetch,
  });

  const appSession = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    storage: appTab.storage,
    legacyStorage: appTab.legacyStorage,
    target: appTab.target,
  });

  akunSession.save({
    access_token: 'jwt-live',
    refresh_token: 'ref-live',
    expires_at: 1_900_000_000,
    email: 'rina@kampus.ac.id',
  });
  assert.equal(appSession.get()?.email, 'rina@kampus.ac.id');

  const appChanges = [];
  appSession.subscribe((s) => appChanges.push(s));

  await akunSession.signOut();

  assert.equal(akunSession.get(), null);
  assert.equal(appSession.get(), null);
  assert.deepEqual(appChanges, [null]);
  assert.equal(logoutCalls.length, 1);
  assert.equal(logoutCalls[0].url, 'https://wxfvupvzxiudmmeyjxqw.supabase.co/auth/v1/logout');
  assert.equal(logoutCalls[0].opts.headers.Authorization, 'Bearer jwt-live');
});

test('legacy sessionStorage rancob.akun.session migrates once and extracts JWT exp', () => {
  const env = makeBrowserEnv();
  const tab = env.createTab();
  const jwt = makeFakeJwt({ sub: 'u-1', exp: 1_850_000_000 });
  assert.equal(jwtExpSeconds(jwt), 1_850_000_000);

  tab.legacyStorage.setItem(LEGACY_SESSION_KEY, JSON.stringify({ token: jwt, email: 'Budi@Lab.id' }));

  const store = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    storage: tab.storage,
    legacyStorage: tab.legacyStorage,
    target: tab.target,
  });

  assert.deepEqual(store.get(), {
    access_token: jwt,
    refresh_token: null,
    expires_at: 1_850_000_000,
    email: 'budi@lab.id',
    token: jwt,
    ephemeral: false,
  });
  assert.equal(tab.legacyStorage.getItem(LEGACY_SESSION_KEY), null);
  assert.ok(env.shared.get(SESSION_KEY));
});

test('ephemeral ("Jangan ingat saya") mode uses sessionStorage only and never writes localStorage', async () => {
  const env = makeBrowserEnv();
  const labTab = env.createTab();
  const otherTab = env.createTab();
  let clockMs = 1_796_130_000_000;

  const refreshFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      access_token: 'jwt-ephem-2',
      refresh_token: 'ref-ephem-2',
      expires_in: 3600,
      user: { email: 'lab@kampus.ac.id' },
    }),
  });

  const labStore = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    storage: labTab.storage,
    legacyStorage: labTab.legacyStorage,
    target: labTab.target,
    fetch: refreshFetch,
    now: () => clockMs,
  });

  const otherStore = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    storage: otherTab.storage,
    legacyStorage: otherTab.legacyStorage,
    target: otherTab.target,
    now: () => clockMs,
  });

  labStore.save({
    access_token: 'jwt-ephem-1',
    refresh_token: 'ref-ephem-1',
    expires_at: 1_796_133_600,
    email: 'lab@kampus.ac.id',
  }, { ephemeral: true });

  // Stored in sessionStorage for this tab (so /akun/ -> /app/ in same tab works), NOT in localStorage
  assert.equal(env.shared.has(SESSION_KEY), false);
  assert.ok(labTab.legacyStorage.getItem(TAB_SESSION_KEY));
  assert.equal(labStore.get()?.ephemeral, true);
  assert.equal(otherStore.get(), null);

  // Refreshing an expiring ephemeral session stays in sessionStorage without leaking to localStorage
  clockMs = (1_796_133_600 - 10) * 1000;
  const refreshed = await labStore.ensureValid();
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.session.access_token, 'jwt-ephem-2');
  assert.equal(refreshed.session.ephemeral, true);
  assert.equal(env.shared.has(SESSION_KEY), false);
});

test('/app/ CSP allows connect-src strictly to Supabase and both /app/ and /akun/ share session.js', () => {
  const appHtml = readFileSync(join(site, 'app/index.html'), 'utf8');
  const csp = appHtml.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /connect-src https:\/\/wxfvupvzxiudmmeyjxqw\.supabase\.co(;|$)/);
  assert.doesNotMatch(csp, /connect-src[^;]*\*/);
  assert.match(csp, /form-action 'none'/);
  assert.doesNotMatch(appHtml, /<script(?![^>]*\bsrc=)/);
  assert.doesNotMatch(appHtml, /\sstyle=/);

  const akunJs = readFileSync(join(site, 'akun/akun.js'), 'utf8');
  const appMainJs = readFileSync(join(site, 'app/js/main.js'), 'utf8');
  assert.match(akunJs, /shared\/session\.js/);
  assert.match(appMainJs, /shared\/session\.js/);
  assert.doesNotMatch(akunJs, /rancob\.akun\.session/);
});
