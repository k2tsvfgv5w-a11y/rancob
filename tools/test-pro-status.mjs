#!/usr/bin/env node
// Tests for W4 (Pro meaningful on web): Pro lifts the Free 1-active-experiment limit,
// the expiry is cached for offline use, and sign-out or a different account clears it:
// node --test tools/test-pro-status.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
createRequire(import.meta.url)(join(site, 'app/core.js'));
const core = globalThis.RancobCore;

const M = await import(join(site, 'app/js/model.js'));
const { createProStatus, PRO_CACHE_KEY } = await import(join(site, 'app/js/pro-status.js'));

const NOW = new Date('2026-12-30T00:00:00Z');
const FUTURE = '2027-06-30T00:00:00Z';
const PAST = '2026-11-01T00:00:00Z';

function memStorage() {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function fakeSession(email = 'a@example.com') {
  let user = email ? { email } : null;
  return {
    get: () => user,
    set: (e) => { user = e ? { email: e } : null; },
    ensureValid: async () => (user ? { ok: true, session: { access_token: 'tok' } } : { ok: false, session: null }),
  };
}

const entitlementFetch = (proUntil, status = 200) => async () => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => [{ pro_until: proUntil }],
});

function make(opts = {}) {
  const session = opts.session ?? fakeSession();
  const storage = opts.storage ?? memStorage();
  const pro = createProStatus({
    session, storage, now: () => NOW,
    url: 'https://x.supabase.co', key: 'k',
    fetch: opts.fetch ?? entitlementFetch(FUTURE),
  });
  return { pro, session, storage };
}

test('canActivate: Pro lifts the Free active-experiment limit', () => {
  const state = { experiments: [] };
  const form = { ...M.emptyForm(), title: 'Uji', dapList: '14, 28', parameters: [{ name: 'Tinggi', unit: 'cm', samples: 1 }] };
  state.experiments.push(M.makeExperiment(core, form));
  assert.equal(M.canActivate(core, state), false);
  assert.equal(M.canActivate(core, state, false), false);
  assert.equal(M.canActivate(core, state, true), true);
});

test('signed out: not Pro', () => {
  const { pro } = make({ session: fakeSession(null) });
  assert.equal(pro.isPro(), false);
});

test('refresh reads pro_until and turns Pro on', async () => {
  const { pro } = make();
  assert.equal(pro.isPro(), false);
  assert.equal(await pro.refresh(), true);
  assert.equal(pro.isPro(), true);
});

test('expired Pro is not Pro', async () => {
  const { pro } = make({ fetch: entitlementFetch(PAST) });
  assert.equal(await pro.refresh(), false);
});

test('network error keeps the cached Pro (offline-first)', async () => {
  const storage = memStorage();
  const online = make({ storage });
  await online.pro.refresh();
  const offline = make({
    storage, session: online.session,
    fetch: async () => { throw new Error('offline'); },
  });
  assert.equal(offline.pro.isPro(), true);
  assert.equal(await offline.pro.refresh(), true);
});

test('cached Pro from another account does not apply', async () => {
  const storage = memStorage();
  await make({ storage }).pro.refresh();
  const other = make({ storage, session: fakeSession('b@example.com') });
  assert.equal(other.pro.isPro(), false);
});

test('clear (sign-out) removes the cache and notifies', async () => {
  const { pro, storage } = make();
  await pro.refresh();
  let last = null;
  pro.subscribe((v) => { last = v; });
  pro.clear();
  assert.equal(pro.isPro(), false);
  assert.equal(last, false);
  assert.equal(storage.getItem(PRO_CACHE_KEY), null);
});

test('server says no Pro: a stale cache is replaced', async () => {
  const storage = memStorage();
  await make({ storage }).pro.refresh();
  const { pro } = make({ storage, fetch: entitlementFetch(null) });
  assert.equal(await pro.refresh(), false);
  assert.equal(storage.getItem(PRO_CACHE_KEY), null);
});
