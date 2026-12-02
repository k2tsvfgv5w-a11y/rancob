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
const { createCloudSync, CLOUD_META_KEY, CLOUD_PENDING_KEY } = await import(join(site, 'app/js/cloud-sync.js'));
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
 * `rancob_document_members`) + RPC (`rancob_write_document` with
 * `rancob_private.document_history` idempotency + `22023` guard) matching the
 * SQL rules in `20261121050000`, `20261125020000`, and `20261125150420`.
 */
function makeFakeCloudServer() {
  const docs = new Map(); // id -> { id, owner_id, revision, title, document, deleted, updated_at }
  const history = []; // { document_id, revision, owner_id, actor_id, expected_revision, operation_id, document, deleted }
  const members = []; // { document_id, owner_id, user_id, role }
  const proUsers = new Set();
  const rpcCalls = [];
  let dropNextRpcResponse = false; // commits on server, then throws network error before client receives reply
  let failNextRpcStatus = null;    // commits on server if commitOn5xx=true, else rejects with status
  let commitBefore5xx = false;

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
      rpcCalls.push({ actorId, ...body });
      const id = body.p_id;
      const expected = Number(body.p_expected_revision);
      const opId = body.p_operation_id;
      const docText = body.p_document;
      const deleted = Boolean(body.p_deleted);

      if (failNextRpcStatus !== null && !commitBefore5xx) {
        const status = failNextRpcStatus;
        failNextRpcStatus = null;
        return { ok: false, status, json: async () => ({ message: 'Temporary server error' }) };
      }

      let parsed = null;
      if (!deleted) {
        parsed = parseDocument(docText);
        assert.equal(parsed.experiment.id, id);
      }

      const replyOrDrop = (resObj) => {
        if (dropNextRpcResponse) {
          dropNextRpcResponse = false;
          throw new TypeError('Failed to fetch (lost response)');
        }
        if (failNextRpcStatus !== null) {
          const status = failNextRpcStatus;
          failNextRpcStatus = null;
          commitBefore5xx = false;
          return { ok: false, status, json: async () => ({ message: 'Gateway timeout after commit' }) };
        }
        return resObj;
      };

      const existing = docs.get(id);
      if (!existing) {
        if (expected !== 0) {
          return replyOrDrop({ ok: false, status: 404, json: async () => ({ code: 'P0002', message: 'Research document no longer exists' }) });
        }
        if (!proUsers.has(actorId)) {
          const liveCount = [...docs.values()].filter((d) => d.owner_id === actorId && !d.deleted).length;
          if (liveCount >= 1) {
            return replyOrDrop({ ok: false, status: 400, json: async () => ({ code: 'PT402', message: 'Free plan syncs one experiment' }) });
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
        history.push({
          document_id: id,
          revision: 1,
          owner_id: actorId,
          actor_id: actorId,
          expected_revision: 0,
          operation_id: opId,
          document: docText,
          deleted: false,
        });
        return replyOrDrop({
          ok: true,
          status: 200,
          json: async () => ({ accepted: true, id, owner_id: actorId, role: 'owner', revision: 1, document: docText, deleted: false }),
        });
      }

      const role = roleFor(existing, actorId);
      if (!role) {
        return replyOrDrop({ ok: false, status: 403, json: async () => ({ code: '42501', message: 'Document access denied' }) });
      }
      const hist = history.find(
        (h) => h.document_id === id && h.operation_id === opId && h.actor_id === actorId,
      );
      if (hist) {
        if (hist.expected_revision !== expected || hist.deleted !== deleted || hist.document !== docText) {
          return replyOrDrop({
            ok: false,
            status: 400,
            json: async () => ({ code: '22023', message: 'Operation id reused with different content' }),
          });
        }
        return replyOrDrop({
          ok: true,
          status: 200,
          json: async () => ({
            accepted: true,
            id,
            owner_id: hist.owner_id,
            role,
            revision: hist.revision,
            document: hist.document,
            deleted: hist.deleted,
          }),
        });
      }
      if ((role !== 'owner' && role !== 'editor') || ((deleted || existing.deleted) && role !== 'owner')) {
        return replyOrDrop({ ok: false, status: 403, json: async () => ({ code: '42501', message: 'Document is read only' }) });
      }
      if (existing.revision !== expected) {
        return replyOrDrop({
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
        });
      }

      existing.revision += 1;
      if (!deleted) existing.title = parsed.experiment.title;
      existing.document = deleted ? null : docText;
      existing.deleted = deleted;
      existing.updated_at = '2026-12-01T12:05:00Z';
      history.push({
        document_id: id,
        revision: existing.revision,
        owner_id: existing.owner_id,
        actor_id: actorId,
        expected_revision: expected,
        operation_id: opId,
        document: existing.document,
        deleted: existing.deleted,
      });
      return replyOrDrop({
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
      });
    }

    throw new Error(`Unhandled URL: ${urlStr}`);
  }

  return {
    docs,
    history,
    members,
    proUsers,
    rpcCalls,
    dropNextRpcResponse: () => { dropNextRpcResponse = true; },
    failNextRpc5xx: (commitFirst = false) => { failNextRpcStatus = 502; commitBefore5xx = commitFirst; },
    fetch,
  };
}

function makeBrowserClient(server, userId, email = 'rina@kampus.ac.id', { storage = makeMemStorage(), now } = {}) {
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
    now: now ?? (() => new Date('2026-12-01T12:00:00Z')),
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

test('W3 retry after lost response (unchanged local data) reuses exact operationId & document across reloads', async () => {
  const server = makeFakeCloudServer();
  const userA = '55555555-5555-5555-5555-555555555555';
  let clockMs = Date.parse('2026-12-01T12:00:00Z');
  const sharedStorage = makeMemStorage();
  const client1 = makeBrowserClient(server, userA, 'a@kampus.ac.id', {
    storage: sharedStorage,
    now: () => new Date(clockMs),
  });

  // First-time save (expectedRevision = 0) with observations -> server commits rev 1, response drops!
  const exp = client1.store.add(M.makeExperiment(core, makeTrialForm('Uji Retry Pertama'), { seed: 31 }));
  const sid = exp.sessions[0].id;
  const pid = exp.parameters[0].id;
  M.setSample(exp, sid, pid, 1, 0, 22.5);
  client1.store.save();

  server.dropNextRpcResponse();
  const firstAttempt = await client1.cloud.saveExperiment(exp, { onIdsAssigned: () => client1.store.save() });
  assert.deepEqual(firstAttempt, { ok: false, error: 'network' });
  // Meta stays null until server acceptance is confirmed so UI doesn't falsely show synced
  assert.equal(client1.cloud.getMeta(exp.id), null);
  assert.ok(client1.cloud.getPending(exp.id));

  // Simulate page reload 45 seconds later with unchanged experiment -> exact same p_operation_id & p_document!
  clockMs += 45_000;
  const client1Reloaded = makeBrowserClient(server, userA, 'a@kampus.ac.id', {
    storage: sharedStorage,
    now: () => new Date(clockMs),
  });
  const reloadedExp = client1Reloaded.store.find(exp.id);
  const retry1 = await client1Reloaded.cloud.saveExperiment(reloadedExp, {
    onIdsAssigned: () => client1Reloaded.store.save(),
  });
  assert.equal(retry1.ok, true);
  assert.equal(retry1.meta.revision, 1);
  assert.equal(client1Reloaded.cloud.getPending(exp.id), null);
  assert.equal(client1Reloaded.cloud.hasLocalChanges(reloadedExp), false);
  assert.equal(server.rpcCalls.length, 2);
  assert.equal(server.rpcCalls[1].p_operation_id, server.rpcCalls[0].p_operation_id);
  assert.equal(server.rpcCalls[1].p_expected_revision, 0);
  assert.equal(server.rpcCalls[1].p_document, server.rpcCalls[0].p_document);

  // Subsequent update (rev 1 -> 2) hits 502 after server commit -> retry also recovers cleanly!
  clockMs += 10_000;
  M.setSample(reloadedExp, sid, pid, 2, 0, 25.0);
  client1Reloaded.store.save();
  server.failNextRpc5xx(true);
  const upd1 = await client1Reloaded.cloud.saveExperiment(reloadedExp, {
    onIdsAssigned: () => client1Reloaded.store.save(),
  });
  assert.deepEqual(upd1, { ok: false, error: 'server' });
  assert.equal(client1Reloaded.cloud.getMeta(exp.id).revision, 1);

  clockMs += 20_000;
  const updRetry = await client1Reloaded.cloud.saveExperiment(reloadedExp, {
    onIdsAssigned: () => client1Reloaded.store.save(),
  });
  assert.equal(updRetry.ok, true);
  assert.equal(updRetry.meta.revision, 2);
  assert.equal(server.rpcCalls[3].p_operation_id, server.rpcCalls[2].p_operation_id);
  assert.equal(server.rpcCalls[3].p_expected_revision, 1);
  assert.equal(server.rpcCalls[3].p_document, server.rpcCalls[2].p_document);
});

test('W3 retry after lost response when user edited locally uses fresh operationId and auto-rebases without 22023 or false conflict', async () => {
  const server = makeFakeCloudServer();
  const userA = '66666666-6666-6666-6666-666666666666';
  let clockMs = Date.parse('2026-12-01T12:00:00Z');
  const client = makeBrowserClient(server, userA, 'b@kampus.ac.id', {
    now: () => new Date(clockMs),
  });

  // Case 1: First-time save (expectedRevision = 0) commits rev 1 on server, response lost
  const exp = client.store.add(M.makeExperiment(core, makeTrialForm('Uji Auto Rebase'), { seed: 42 }));
  const sid = exp.sessions[0].id;
  const pid = exp.parameters[0].id;
  M.setSample(exp, sid, pid, 1, 0, 15.0);
  client.store.save();

  server.dropNextRpcResponse();
  const lostSave0 = await client.cloud.saveExperiment(exp, { onIdsAssigned: () => client.store.save() });
  assert.deepEqual(lostSave0, { ok: false, error: 'network' });
  const op1 = server.rpcCalls[0].p_operation_id;

  // User edits locally before retrying -> MUST use a fresh p_operation_id (never 22023) and auto-rebase onto rev 1 -> rev 2!
  clockMs += 5_000;
  M.setSample(exp, sid, pid, 2, 0, 19.5);
  exp.location = 'Sleman';
  client.store.save();

  const saveAfterEdit = await client.cloud.saveExperiment(exp, { onIdsAssigned: () => client.store.save() });
  assert.equal(saveAfterEdit.ok, true);
  assert.equal(saveAfterEdit.meta.revision, 2);
  assert.equal(client.cloud.getConflict(exp.id), null);
  assert.equal(client.cloud.getPending(exp.id), null);
  // Calls: [0] rev0 op1 (dropped after commit), [1] rev0 op2 (rejected rev=1), [2] rev1 op3 (accepted rev=2)
  assert.equal(server.rpcCalls.length, 3);
  assert.notEqual(server.rpcCalls[1].p_operation_id, op1);
  assert.equal(server.rpcCalls[1].p_expected_revision, 0);
  assert.equal(server.rpcCalls[2].p_expected_revision, 1);
  assert.notEqual(server.rpcCalls[2].p_operation_id, server.rpcCalls[1].p_operation_id);

  // Case 2: Update (rev 2 -> 3) drops after commit; user edits; 2nd save ALSO drops offline; 3rd save still auto-rebases cleanly!
  clockMs += 5_000;
  exp.location = 'Yogyakarta';
  server.dropNextRpcResponse();
  assert.deepEqual(await client.cloud.saveExperiment(exp, { onIdsAssigned: () => client.store.save() }), { ok: false, error: 'network' });
  const docCommittedAtRev3 = server.docs.get(exp.id).document;
  assert.equal(server.docs.get(exp.id).revision, 3);

  clockMs += 5_000;
  exp.location = 'Bantul';
  server.dropNextRpcResponse();
  assert.deepEqual(await client.cloud.saveExperiment(exp, { onIdsAssigned: () => client.store.save() }), { ok: false, error: 'network' });

  clockMs += 5_000;
  const recovered = await client.cloud.saveExperiment(exp, { onIdsAssigned: () => client.store.save() });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.meta.revision, 4);
  assert.equal(parseDocument(server.docs.get(exp.id).document).experiment.location, 'Bantul');
  assert.equal(parseDocument(docCommittedAtRev3).experiment.location, 'Yogyakarta');
});

test('W3 genuine concurrent edit from another device still triggers conflict even after a dropped save', async () => {
  const server = makeFakeCloudServer();
  const userA = '77777777-7777-7777-7777-777777777777';
  let clockMs = Date.parse('2026-12-01T12:00:00Z');
  const browserA = makeBrowserClient(server, userA, 'c@kampus.ac.id', { now: () => new Date(clockMs) });
  const browserB = makeBrowserClient(server, userA, 'c@kampus.ac.id', { now: () => new Date(clockMs + 1000) });

  const expA = browserA.store.add(M.makeExperiment(core, makeTrialForm('Uji Konflik Nyata'), { seed: 55 }));
  assert.equal((await browserA.cloud.saveExperiment(expA, { onIdsAssigned: () => browserA.store.save() })).ok, true);

  const openedB = await browserB.cloud.openDocument(expA.id);
  const expB = browserB.store.upsert(openedB.experiment);

  // Browser A saves locally but drops before reaching server (or offline)
  clockMs += 5_000;
  expA.location = 'Bogor';
  server.failNextRpc5xx(false); // did NOT commit on server
  assert.deepEqual(await browserA.cloud.saveExperiment(expA, { onIdsAssigned: () => browserA.store.save() }), { ok: false, error: 'server' });

  // Browser B saves a real concurrent change to revision 2
  expB.location = 'Lampung';
  assert.equal((await browserB.cloud.saveExperiment(expB, { onIdsAssigned: () => browserB.store.save() })).meta.revision, 2);

  // Browser A retries (even with or without further local edits) -> server rev 2 does NOT match A's pending -> real conflict!
  clockMs += 5_000;
  const conf = await browserA.cloud.saveExperiment(expA, { onIdsAssigned: () => browserA.store.save() });
  assert.equal(conf.ok, false);
  assert.equal(conf.error, 'conflict');
  assert.equal(conf.conflict.serverRevision, 2);
  assert.equal(parseDocument(conf.conflict.serverDocument).experiment.location, 'Lampung');
  assert.equal(browserA.cloud.getPending(expA.id), null);

  // Also test overwriteWithLocal retry after lost response recovers cleanly
  server.dropNextRpcResponse();
  assert.deepEqual(await browserA.cloud.overwriteWithLocal(expA, { onIdsAssigned: () => browserA.store.save() }), { ok: false, error: 'network' });
  clockMs += 5_000;
  const owRetry = await browserA.cloud.overwriteWithLocal(expA, { onIdsAssigned: () => browserA.store.save() });
  assert.equal(owRetry.ok, true);
  assert.equal(owRetry.meta.revision, 3);
  assert.equal(parseDocument(server.docs.get(expA.id).document).experiment.location, 'Bogor');
});
