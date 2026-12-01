#!/usr/bin/env node
// Tests for W3 cloud document sync (save, list, open in another browser,
// optimistic revision conflicts, Android table preservation, Free PT402 vs Pro,
// and owner-only cloud deletion): node --test tools/test-cloud-sync.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
createRequire(import.meta.url)(join(site, 'app/core.js'));
const core = globalThis.RancobCore;

const M = await import(join(site, 'app/js/model.js'));
const { createStore } = await import(join(site, 'app/js/store.js'));
const { encodeDocument, parseDocument } = await import(join(site, 'app/js/cloud-format.js'));
const { createCloudSync } = await import(join(site, 'app/js/cloud-sync.js'));
const { createSessionStore } = await import(join(site, 'shared/session.js'));

function makeJwt(sub, exp = 1_900_000_000) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ sub, exp })}.sig`;
}

function makeMemStorage() {
  const map = new Map();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

/**
 * In-memory simulation of Supabase REST (`rancob_documents`,
 * `rancob_document_members`) + RPC (`rancob_write_document`) matching the SQL
 * rules in `20261125020000_free_sync_one_experiment.sql` & `20261125150420`.
 */
function makeFakeCloudServer() {
  const docs = new Map(); // id -> { id, owner_id, revision, title, document, deleted, updated_at }
  const members = []; // { document_id, owner_id, user_id, role }
  const proUsers = new Set();

  function roleFor(doc, actorId) {
    if (doc.owner_id === actorId) return 'owner';
    const m = members.find((x) => x.document_id === doc.id && x.user_id === actorId);
    return m?.role ?? null;
  }

  async function fetch(urlStr, opts = {}) {
    const url = new URL(urlStr);
    const tok = (opts.headers?.Authorization ?? '').replace(/^Bearer\s+/i, '');
    const actorId = JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString('utf8')).sub;

    // GET /rest/v1/rancob_documents
    if (url.pathname.endsWith('/rest/v1/rancob_documents') && opts.method === 'GET') {
      const idFilter = url.searchParams.get('id')?.replace(/^eq\./, '') ?? null;
      const visible = [...docs.values()]
        .filter((d) => !d.deleted && roleFor(d, actorId) !== null && (!idFilter || d.id === idFilter))
        .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
      return { ok: true, status: 200, json: async () => visible };
    }

    // GET /rest/v1/rancob_document_members
    if (url.pathname.endsWith('/rest/v1/rancob_document_members') && opts.method === 'GET') {
      const docFilter = url.searchParams.get('document_id')?.replace(/^eq\./, '') ?? null;
      const visible = members.filter(
        (m) => (m.user_id === actorId || m.owner_id === actorId) && (!docFilter || m.document_id === docFilter),
      );
      return { ok: true, status: 200, json: async () => visible };
    }

    // POST /rest/v1/rpc/rancob_write_document
    if (url.pathname.endsWith('/rest/v1/rpc/rancob_write_document') && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      const id = body.p_id;
      const expected = Number(body.p_expected_revision);
      const docText = body.p_document;
      const deleted = Boolean(body.p_deleted);

      let parsed = null;
      if (!deleted) {
        parsed = parseDocument(docText);
        assert.equal(parsed.experiment.id, id);
      }

      const existing = docs.get(id);
      if (!existing) {
        if (expected !== 0) {
          return { ok: false, status: 404, json: async () => ({ code: 'P0002', message: 'Research document no longer exists' }) };
        }
        if (!proUsers.has(actorId)) {
          const liveCount = [...docs.values()].filter((d) => d.owner_id === actorId && !d.deleted).length;
          if (liveCount >= 1) {
            return { ok: false, status: 400, json: async () => ({ code: 'PT402', message: 'Free plan syncs one experiment' }) };
          }
        }
        const row = {
          id,
          owner_id: actorId,
          revision: 1,
          title: parsed.experiment.title,
          document: docText,
          deleted: false,
          updated_at: '2026-12-01T12:00:00Z',
        };
        docs.set(id, row);
        return {
          ok: true,
          status: 200,
          json: async () => ({ accepted: true, id, owner_id: actorId, role: 'owner', revision: 1, document: docText, deleted: false }),
        };
      }

      const role = roleFor(existing, actorId);
      if (!role) {
        return { ok: false, status: 403, json: async () => ({ code: '42501', message: 'Document access denied' }) };
      }
      if ((role !== 'owner' && role !== 'editor') || ((deleted || existing.deleted) && role !== 'owner')) {
        return { ok: false, status: 403, json: async () => ({ code: '42501', message: 'Document is read only' }) };
      }
      if (existing.revision !== expected) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            accepted: false,
            id,
            owner_id: existing.owner_id,
            role,
            revision: existing.revision,
            document: existing.document,
            deleted: existing.deleted,
          }),
        };
      }

      existing.revision += 1;
      if (!deleted) existing.title = parsed.experiment.title;
      existing.document = deleted ? null : docText;
      existing.deleted = deleted;
      existing.updated_at = '2026-12-01T12:05:00Z';
      return {
        ok: true,
        status: 200,
        json: async () => ({
          accepted: true,
          id,
          owner_id: existing.owner_id,
          role,
          revision: existing.revision,
          document: existing.document,
          deleted: existing.deleted,
        }),
      };
    }

    throw new Error(`Unhandled URL: ${urlStr}`);
  }

  return { docs, members, proUsers, fetch };
}

function makeBrowserClient(server, userId, email = 'rina@kampus.ac.id') {
  const storage = makeMemStorage();
  const session = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    storage,
    legacyStorage: makeMemStorage(),
    fetch: server.fetch,
    now: () => 1_800_000_000_000,
  });
  session.save({
    access_token: makeJwt(userId, 1_900_000_000),
    refresh_token: 'ref-test',
    expires_at: 1_900_000_000,
    email,
  });
  const store = createStore(storage);
  const cloud = createCloudSync({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    session,
    storage,
    fetch: server.fetch,
    now: () => new Date('2026-12-01T12:00:00Z'),
  });
  return { storage, session, store, cloud };
}

function makeTrialForm(title = 'Uji Varietas Padi') {
  return {
    ...M.emptyForm(),
    title,
    crop: 'Padi',
    location: 'Bogor',
    design: 'rcbd',
    reps: 3,
    dapList: '14, 28',
    parameters: [{ name: 'Tinggi tanaman', unit: 'cm', samples: 1 }],
  };
}

test('W3 round-trip: create in Browser A -> save -> open in Browser B -> edit -> save -> pull back in A', async () => {
  const server = makeFakeCloudServer();
  const userA = '11111111-1111-1111-1111-111111111111';
  const browserA = makeBrowserClient(server, userA);
  const browserB = makeBrowserClient(server, userA);

  // 1. Browser A creates an experiment and records observations
  const expA = browserA.store.add(M.makeExperiment(core, makeTrialForm(), { seed: 77 }));
  const sid = expA.sessions[0].id;
  const pid = expA.parameters[0].id;
  expA.plots.forEach((p, idx) => M.setSample(expA, sid, pid, p.n, 0, 30 + p.t * 4 + (idx % 3) * 0.5));
  browserA.store.save();

  const save1 = await browserA.cloud.saveExperiment(expA, { onIdsAssigned: () => browserA.store.save() });
  assert.equal(save1.ok, true);
  assert.equal(save1.meta.revision, 1);
  assert.equal(browserA.cloud.hasLocalChanges(expA), false);

  // 2. Browser B lists "Di akun Anda" and opens the experiment locally
  const listB = await browserB.cloud.listDocuments();
  assert.equal(listB.ok, true);
  assert.equal(listB.items.length, 1);
  assert.equal(listB.items[0].title, 'Uji Varietas Padi');
  assert.equal(listB.items[0].role, 'owner');
  assert.equal(listB.items[0].revision, 1);

  const openedB = await browserB.cloud.openDocument(expA.id);
  assert.equal(openedB.ok, true);
  const expB = browserB.store.upsert(openedB.experiment);

  // Verify identical ANOVA output across browsers
  const anovaA = M.analyze(core, expA, sid, pid, 'dmrt', 0.05);
  const anovaB = M.analyze(core, expB, sid, pid, 'dmrt', 0.05);
  assert.deepEqual(anovaB, anovaA);

  // 3. Browser B edits plot #1 and saves revision 2
  M.setSample(expB, sid, pid, 1, 0, 48.5);
  assert.equal(browserB.cloud.hasLocalChanges(expB), true);
  const save2 = await browserB.cloud.saveExperiment(expB, { onIdsAssigned: () => browserB.store.save() });
  assert.equal(save2.ok, true);
  assert.equal(save2.meta.revision, 2);
  assert.equal(browserB.cloud.hasLocalChanges(expB), false);

  // 4. Browser A reloads from cloud and receives plot #1 = 48.5 without losing anything
  const reloadedA = await browserA.cloud.openDocument(expA.id);
  assert.equal(reloadedA.ok, true);
  assert.equal(reloadedA.meta.revision, 2);
  assert.deepEqual(M.getSamples(reloadedA.experiment, sid, pid, 1), [48.5]);
});

test('W3 optimistic revision conflict: offers Use Cloud or Overwrite (owner/editor only) and preserves Android tables', async () => {
  const server = makeFakeCloudServer();
  const ownerId = '11111111-1111-1111-1111-111111111111';
  const viewerId = '22222222-2222-2222-2222-222222222222';
  const browserA = makeBrowserClient(server, ownerId);
  const browserB = makeBrowserClient(server, ownerId);

  const expA = browserA.store.add(M.makeExperiment(core, makeTrialForm('Uji Jagung'), { seed: 12 }));
  await browserA.cloud.saveExperiment(expA, { onIdsAssigned: () => browserA.store.save() });

  // Simulate Android app updating the cloud document to revision 2 AND adding a field_log row!
  const cloudRow = server.docs.get(expA.id);
  const docV2 = parseDocument(cloudRow.document);
  docV2.experiment.title = 'Uji Jagung (Android v2)';
  docV2.tables.field_logs.push({
    id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    experiment_id: expA.id,
    kind: 'fertilizing',
    note: 'Pemupukan susulan Urea',
    logged_at: 1796120000,
    updated_at: 1796120000,
  });
  cloudRow.revision = 2;
  cloudRow.title = docV2.experiment.title;
  cloudRow.document = encodeDocument(docV2);

  // Browser A (still at expectedRevision=1) edits locally and tries to save -> conflict!
  expA.location = 'Malang';
  const conflictRes = await browserA.cloud.saveExperiment(expA, { onIdsAssigned: () => browserA.store.save() });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.error, 'conflict');
  assert.equal(conflictRes.conflict.serverRevision, 2);
  assert.equal(conflictRes.conflict.role, 'owner');

  // Option 1: Browser B hits conflict too and chooses "Pakai versi cloud" (acceptCloudVersion)
  const openedB = await browserB.cloud.openDocument(expA.id); // rev 2
  browserB.cloud.setMeta(expA.id, { ...openedB.meta, revision: 1 }); // simulate stale rev 1
  const expB = openedB.experiment;
  expB.location = 'Stale';
  const confB = await browserB.cloud.saveExperiment(expB);
  assert.equal(confB.error, 'conflict');
  const acceptedCloud = browserB.cloud.acceptCloudVersion(expA.id);
  assert.equal(acceptedCloud.ok, true);
  assert.equal(acceptedCloud.experiment.title, 'Uji Jagung (Android v2)');
  assert.equal(acceptedCloud.meta.revision, 2);

  // Option 2: Browser A chooses "Timpa dengan versi ini" -> writes rev 3 AND keeps Android field_logs!
  const overwritten = await browserA.cloud.overwriteWithLocal(expA, { onIdsAssigned: () => browserA.store.save() });
  assert.equal(overwritten.ok, true);
  assert.equal(overwritten.meta.revision, 3);
  const savedV3 = parseDocument(server.docs.get(expA.id).document);
  assert.equal(savedV3.experiment.location, 'Malang');
  assert.equal(savedV3.tables.field_logs.length, 1);
  assert.equal(savedV3.tables.field_logs[0].note, 'Pemupukan susulan Urea');

  // Viewer cannot overwrite or delete
  server.members.push({ document_id: expA.id, owner_id: ownerId, user_id: viewerId, role: 'viewer' });
  const viewerBrowser = makeBrowserClient(server, viewerId, 'viewer@kampus.ac.id');
  const viewerOpen = await viewerBrowser.cloud.openDocument(expA.id);
  assert.equal(viewerOpen.meta.role, 'viewer');
  assert.equal((await viewerBrowser.cloud.saveExperiment(viewerOpen.experiment)).error, 'readOnly');
  assert.equal((await viewerBrowser.cloud.deleteFromCloud(expA.id)).error, 'readOnly');
});

test('W3 Free account PT402 limit (1 experiment) vs Pro unlimited, plus owner cloud deletion', async () => {
  const server = makeFakeCloudServer();
  const freeUser = '33333333-3333-3333-3333-333333333333';
  const proUser = '44444444-4444-4444-4444-444444444444';
  server.proUsers.add(proUser);

  const freeClient = makeBrowserClient(server, freeUser, 'free@kampus.ac.id');
  const e1 = M.makeExperiment(core, makeTrialForm('Percobaan Gratis 1'), { seed: 1 });
  const e2 = M.makeExperiment(core, makeTrialForm('Percobaan Gratis 2'), { seed: 2 });
  const sample = M.makeExample(core, 'id');

  // Built-in sample is never uploaded to cloud
  assert.equal((await freeClient.cloud.saveExperiment(sample)).error, 'sampleNotSynced');

  // Free user: 1st experiment succeeds, 2nd returns PT402 -> 'freeLimit'
  assert.equal((await freeClient.cloud.saveExperiment(e1)).ok, true);
  assert.deepEqual(await freeClient.cloud.saveExperiment(e2), { ok: false, error: 'freeLimit' });

  // Owner deletes 1st experiment from cloud -> local copy untouched, 2nd experiment can now sync!
  const del = await freeClient.cloud.deleteFromCloud(e1.id);
  assert.equal(del.ok, true);
  assert.equal(freeClient.cloud.getMeta(e1.id), null);
  assert.equal((await freeClient.cloud.saveExperiment(e2)).ok, true);

  // Pro user: syncs multiple experiments without hitting PT402
  const proClient = makeBrowserClient(server, proUser, 'pro@kampus.ac.id');
  const p1 = M.makeExperiment(core, makeTrialForm('Pro 1'), { seed: 10 });
  const p2 = M.makeExperiment(core, makeTrialForm('Pro 2'), { seed: 20 });
  const p3 = M.makeExperiment(core, makeTrialForm('Pro 3'), { seed: 30 });
  assert.equal((await proClient.cloud.saveExperiment(p1)).ok, true);
  assert.equal((await proClient.cloud.saveExperiment(p2)).ok, true);
  assert.equal((await proClient.cloud.saveExperiment(p3)).ok, true);
  assert.equal((await proClient.cloud.listDocuments()).items.length, 3);
});
