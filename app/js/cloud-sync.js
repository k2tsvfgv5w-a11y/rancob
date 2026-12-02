// Rancob Web cloud sync client (W3): lists, downloads, saves, updates, and
// deletes research documents on Supabase (`public.rancob_documents` +
// `public.rancob_write_document`) with optimistic revision concurrency,
// Android non-managed table preservation (`baseText`), and PT402 Free-plan
// 1-experiment limit handling. Pure ES module (no DOM) so it runs in Node tests.

import { parseDocument, fromDocument, toDocument } from './cloud-format.js';
import { uid } from './model.js';
import { jwtSub } from '../../shared/session.js';

export const CLOUD_META_KEY = 'rancob.web.cloud.v1';
export const CLOUD_PENDING_KEY = 'rancob.web.cloud.pending.v1';
const MAX_PRIOR_DOCS = 10;

function safeLocalStorage() {
  try {
    const s = globalThis.localStorage;
    return s && typeof s.getItem === 'function' ? s : null;
  } catch {
    return null;
  }
}

function loadJsonMap(st, storageKey) {
  if (!st) return {};
  try {
    const raw = st.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function persistJsonMap(st, storageKey, data) {
  if (!st) return;
  try {
    st.setItem(storageKey, JSON.stringify(data));
  } catch {
    /* ignore quota errors; in-memory state stays valid for this tab */
  }
}

function collectPriorDocs(pending) {
  if (!pending) return [];
  const list = Array.isArray(pending.priorDocs) ? [...pending.priorDocs] : [];
  if (
    pending.deleted === false &&
    typeof pending.docText === 'string' &&
    Number.isFinite(Number(pending.expectedRevision))
  ) {
    const rev = Number(pending.expectedRevision);
    if (!list.some((x) => x.expectedRevision === rev && x.docText === pending.docText)) {
      list.push({ expectedRevision: rev, docText: pending.docText });
    }
  }
  return list.slice(-MAX_PRIOR_DOCS);
}

/**
 * Creates the cloud sync service bound to `session` (from `shared/session.js`).
 * Keeps per-experiment sync metadata (`revision`, `role`, `ownerId`, `baseText`,
 * `syncedAt`) in `CLOUD_META_KEY` so local backups (`toBackup`) stay untouched
 * while Android-only tables in `baseText` survive across reloads, and stores
 * in-flight write operations in `CLOUD_PENDING_KEY` to safely recover lost
 * responses via `document_history` without false conflicts.
 */
export function createCloudSync({
  url,
  key,
  session,
  storage = safeLocalStorage(),
  fetch: f = globalThis.fetch,
  newId = uid,
  now = () => new Date(),
} = {}) {
  const origin = String(url ?? '').replace(/\/+$/, '');
  let metaById = loadJsonMap(storage, CLOUD_META_KEY);
  let pendingById = loadJsonMap(storage, CLOUD_PENDING_KEY);
  const conflicts = new Map();

  function persistMeta() {
    persistJsonMap(storage, CLOUD_META_KEY, metaById);
  }

  function persistPending() {
    persistJsonMap(storage, CLOUD_PENDING_KEY, pendingById);
  }

  function reloadMeta() {
    metaById = loadJsonMap(storage, CLOUD_META_KEY);
    pendingById = loadJsonMap(storage, CLOUD_PENDING_KEY);
  }

  function getMeta(expId) {
    return metaById[expId] ?? null;
  }

  function getPending(expId) {
    return pendingById[expId] ?? null;
  }

  function setPending(expId, pending) {
    pendingById[expId] = pending;
    persistPending();
  }

  function clearPending(expId) {
    if (!(expId in pendingById)) return;
    delete pendingById[expId];
    persistPending();
  }

  function setMeta(expId, meta) {
    if (!meta) {
      delete metaById[expId];
      clearPending(expId);
    } else {
      metaById[expId] = meta;
    }
    persistMeta();
  }

  function getConflict(expId) {
    return conflicts.get(expId) ?? null;
  }

  function clearConflict(expId) {
    conflicts.delete(expId);
  }

  const headers = (token) => ({
    'Content-Type': 'application/json',
    apikey: key,
    Authorization: `Bearer ${token}`,
  });

  async function requireToken() {
    const v = await session.ensureValid();
    if (!v.ok || !v.session?.access_token) {
      return { ok: false, error: v.error === 'network' ? 'network' : 'auth' };
    }
    return {
      ok: true,
      token: v.session.access_token,
      userId: jwtSub(v.session.access_token),
    };
  }

  function classifyWriteError(status, body) {
    const code = String(body?.code ?? '');
    const msg = String(body?.message ?? '');
    if (status === 401 || (status === 403 && /jwt|auth/i.test(msg))) return 'auth';
    if (code === 'PT402' || /free plan syncs one experiment/i.test(msg)) return 'freeLimit';
    if (code === 'P0002' || /no longer exists/i.test(msg)) return 'missing';
    if (code === '42501' || /read only|access denied/i.test(msg)) return 'readOnly';
    if (status >= 500) return 'server';
    return 'other';
  }

  function resolveRole(ownerId, docId, userId, memberRows) {
    if (userId && ownerId === userId) return 'owner';
    const match = Array.isArray(memberRows)
      ? memberRows.find((m) => m.document_id === docId && (!userId || m.user_id === userId))
      : null;
    if (match?.role === 'editor' || match?.role === 'viewer') return match.role;
    // Fallback when token has no `sub` in unit tests and no member row matched
    if (!userId) return 'owner';
    return 'viewer';
  }

  /** Lists all non-deleted cloud documents visible to the signed-in account. */
  async function listDocuments() {
    const auth = await requireToken();
    if (!auth.ok) return auth;

    let docsRes;
    let memRes;
    try {
      [docsRes, memRes] = await Promise.all([
        f(`${origin}/rest/v1/rancob_documents?deleted=eq.false&select=id,owner_id,revision,title,updated_at&order=updated_at.desc`, {
          method: 'GET',
          headers: headers(auth.token),
        }),
        f(`${origin}/rest/v1/rancob_document_members?select=document_id,user_id,role`, {
          method: 'GET',
          headers: headers(auth.token),
        }),
      ]);
    } catch {
      return { ok: false, error: 'network' };
    }

    if (docsRes.status === 401 || docsRes.status === 403) return { ok: false, error: 'auth' };
    const rows = await docsRes.json().catch(() => null);
    if (!docsRes.ok || !Array.isArray(rows)) return { ok: false, error: 'server' };
    const members = memRes?.ok ? await memRes.json().catch(() => []) : [];

    const items = rows.map((r) => ({
      id: r.id,
      ownerId: r.owner_id,
      revision: Number(r.revision),
      title: r.title || '—',
      updatedAt: r.updated_at,
      role: resolveRole(r.owner_id, r.id, auth.userId, members),
    }));

    return { ok: true, items };
  }

  /** Downloads a single cloud document by `id` and converts it to a web experiment. */
  async function openDocument(id, { commit = true } = {}) {
    const auth = await requireToken();
    if (!auth.ok) return auth;

    let docRes;
    let memRes;
    try {
      [docRes, memRes] = await Promise.all([
        f(`${origin}/rest/v1/rancob_documents?id=eq.${encodeURIComponent(id)}&deleted=eq.false&select=id,owner_id,revision,title,document,updated_at&limit=1`, {
          method: 'GET',
          headers: headers(auth.token),
        }),
        f(`${origin}/rest/v1/rancob_document_members?document_id=eq.${encodeURIComponent(id)}&select=document_id,user_id,role`, {
          method: 'GET',
          headers: headers(auth.token),
        }),
      ]);
    } catch {
      return { ok: false, error: 'network' };
    }

    if (docRes.status === 401 || docRes.status === 403) return { ok: false, error: 'auth' };
    const rows = await docRes.json().catch(() => null);
    if (!docRes.ok || !Array.isArray(rows)) return { ok: false, error: 'server' };
    const row = rows[0];
    if (!row || !row.document) return { ok: false, error: 'missing' };

    const members = memRes?.ok ? await memRes.json().catch(() => []) : [];
    const role = resolveRole(row.owner_id, row.id, auth.userId, members);

    let parsed;
    let experiment;
    try {
      parsed = parseDocument(row.document);
      experiment = fromDocument(parsed);
    } catch {
      return { ok: false, error: 'invalidDocument' };
    }

    const meta = {
      revision: Number(row.revision),
      role,
      ownerId: row.owner_id,
      baseText: row.document,
      syncedAt: row.updated_at ?? now().toISOString(),
    };
    const applyOpen = () => {
      setMeta(row.id, meta);
      clearConflict(row.id);
      clearPending(row.id);
    };
    if (commit) applyOpen();

    return { ok: true, experiment, meta, commit: applyOpen };
  }

  /**
   * Reuses the previous pending operationId + document when retrying an
   * unchanged write after a network/5xx drop; otherwise allocates a fresh
   * operationId while keeping prior candidate documents for lost-write rebase.
   */
  async function prepareAndWrite(token, { experiment, expectedRevision, baseDoc, onIdsAssigned }) {
    const expId = experiment.id;
    const existingPending = getPending(expId);
    const priorDocs = collectPriorDocs(existingPending);

    let operationId = null;
    let docText = null;

    if (
      existingPending &&
      existingPending.deleted === false &&
      Number(existingPending.expectedRevision) === expectedRevision &&
      typeof existingPending.docText === 'string' &&
      Number.isFinite(existingPending.updatedAtMs)
    ) {
      try {
        const pendingDoc = parseDocument(existingPending.docText);
        const check = toDocument(structuredClone(experiment), pendingDoc, {
          now: new Date(existingPending.updatedAtMs),
          newId,
        });
        if (check.text === existingPending.docText) {
          toDocument(experiment, pendingDoc, {
            now: new Date(existingPending.updatedAtMs),
            newId,
          });
          onIdsAssigned?.();
          operationId = existingPending.operationId;
          docText = existingPending.docText;
        }
      } catch {
        /* fall through to fresh encoding */
      }
    }

    if (!operationId) {
      const writeNow = now();
      let encoded;
      try {
        encoded = toDocument(experiment, baseDoc, { now: writeNow, newId });
      } catch {
        return { ok: false, error: 'invalidDocument' };
      }
      // Persist any newly generated row IDs on `experiment` before network call
      onIdsAssigned?.();
      docText = encoded.text;
      operationId = newId();
      setPending(expId, {
        operationId,
        expectedRevision,
        docText,
        deleted: false,
        updatedAtMs: writeNow.getTime(),
        priorDocs,
      });
    }

    return writeRpc(token, {
      experiment,
      expId,
      expectedRevision,
      operationId,
      docText,
      deleted: false,
      priorDocs,
      onIdsAssigned,
    });
  }

  /**
   * Saves `experiment` to `rancob_documents` via `rancob_write_document` using
   * optimistic concurrency (`expectedRevision`).
   * On revision mismatch (`accepted === false`), auto-rebases if the server's
   * document matches an earlier lost write from this client, or stores the
   * server version in `conflicts` and returns `{ ok: false, error: 'conflict', conflict }`.
   */
  async function saveExperiment(experiment, { onIdsAssigned } = {}) {
    if (!experiment || experiment.isSample) {
      return { ok: false, error: 'sampleNotSynced' };
    }
    const auth = await requireToken();
    if (!auth.ok) return auth;

    const meta = getMeta(experiment.id);
    const expectedRevision = meta ? Number(meta.revision) : 0;
    let baseDoc = null;
    if (meta?.baseText) {
      try { baseDoc = parseDocument(meta.baseText); } catch { baseDoc = null; }
    }

    return prepareAndWrite(auth.token, {
      experiment,
      expectedRevision,
      baseDoc,
      onIdsAssigned,
    });
  }

  /**
   * Resolves a revision conflict by overwriting the cloud document with the
   * local `experiment` on top of `conflict.serverRevision` (preserving any
   * Android non-web tables from `conflict.serverDocument`). Allowed only for
   * `owner` or `editor`.
   */
  async function overwriteWithLocal(experiment, { onIdsAssigned } = {}) {
    const conflict = getConflict(experiment.id);
    if (!conflict) return saveExperiment(experiment, { onIdsAssigned });
    if (conflict.role !== 'owner' && conflict.role !== 'editor') {
      return { ok: false, error: 'readOnly' };
    }
    if (conflict.serverDeleted && conflict.role !== 'owner') {
      return { ok: false, error: 'readOnly' };
    }
    const auth = await requireToken();
    if (!auth.ok) return auth;

    let baseDoc = null;
    if (conflict.serverDocument) {
      try { baseDoc = parseDocument(conflict.serverDocument); } catch { baseDoc = null; }
    } else {
      const meta = getMeta(experiment.id);
      if (meta?.baseText) {
        try { baseDoc = parseDocument(meta.baseText); } catch { baseDoc = null; }
      }
    }

    return prepareAndWrite(auth.token, {
      experiment,
      expectedRevision: conflict.serverRevision,
      baseDoc,
      onIdsAssigned,
    });
  }

  /**
   * Resolves a revision conflict by adopting the cloud version (`serverDocument`)
   * into the local store. If the cloud document was deleted (`serverDeleted`),
   * detaches cloud metadata while preserving the local copy.
   */
  function acceptCloudVersion(expId) {
    const conflict = getConflict(expId);
    if (!conflict) return { ok: false, error: 'missing' };

    if (conflict.serverDeleted || !conflict.serverDocument) {
      setMeta(expId, null);
      clearConflict(expId);
      return { ok: true, deletedOnServer: true, experiment: null };
    }

    let parsed;
    let experiment;
    try {
      parsed = parseDocument(conflict.serverDocument);
      experiment = fromDocument(parsed);
    } catch {
      return { ok: false, error: 'invalidDocument' };
    }

    const meta = {
      revision: conflict.serverRevision,
      role: conflict.role || 'viewer',
      ownerId: conflict.ownerId,
      baseText: conflict.serverDocument,
      syncedAt: now().toISOString(),
    };
    setMeta(expId, meta);
    clearConflict(expId);
    clearPending(expId);
    return { ok: true, deletedOnServer: false, experiment, meta };
  }

  /**
   * Soft-deletes a document in the cloud (`p_deleted: true`). Owner-only.
   * Leaves any local browser copy intact while clearing its cloud metadata.
   */
  async function deleteFromCloud(expId, knownRevision = null) {
    const auth = await requireToken();
    if (!auth.ok) return auth;

    const meta = getMeta(expId);
    if (meta && meta.role && meta.role !== 'owner') {
      return { ok: false, error: 'readOnly' };
    }
    const rev = knownRevision ?? meta?.revision;
    if (!rev || rev < 1) {
      setMeta(expId, null);
      clearConflict(expId);
      return { ok: true };
    }

    const existingPending = getPending(expId);
    const opId = existingPending && existingPending.deleted === true && Number(existingPending.expectedRevision) === rev
      ? existingPending.operationId
      : newId();
    setPending(expId, {
      operationId: opId,
      expectedRevision: rev,
      docText: null,
      deleted: true,
      updatedAtMs: now().getTime(),
      priorDocs: collectPriorDocs(existingPending),
    });

    const first = await callRpc(auth.token, expId, rev, opId, null, true);
    if (!first.ok) {
      handleWriteFailure(expId, first.error);
      return first;
    }

    if (first.data.accepted === false) {
      if (first.data.deleted) {
        setMeta(expId, null);
        clearConflict(expId);
        return { ok: true };
      }
      if (first.data.role !== 'owner') {
        clearPending(expId);
        return { ok: false, error: 'readOnly' };
      }
      const nextRev = Number(first.data.revision);
      const retryOpId = newId();
      setPending(expId, {
        operationId: retryOpId,
        expectedRevision: nextRev,
        docText: null,
        deleted: true,
        updatedAtMs: now().getTime(),
        priorDocs: [],
      });
      const retry = await callRpc(auth.token, expId, nextRev, retryOpId, null, true);
      if (!retry.ok) {
        handleWriteFailure(expId, retry.error);
        return retry;
      }
      if (retry.data.accepted === false && !retry.data.deleted) {
        clearPending(expId);
        return { ok: false, error: 'conflict' };
      }
    }

    setMeta(expId, null);
    clearConflict(expId);
    return { ok: true };
  }

  function handleWriteFailure(expId, err) {
    if (err === 'missing') setMeta(expId, null);
    else if (err !== 'network' && err !== 'server') clearPending(expId);
  }

  async function callRpc(token, expId, expectedRevision, operationId, docText, deleted) {
    let res;
    try {
      res = await f(`${origin}/rest/v1/rpc/rancob_write_document`, {
        method: 'POST',
        headers: headers(token),
        body: JSON.stringify({
          p_id: expId,
          p_expected_revision: expectedRevision,
          p_operation_id: operationId,
          p_document: docText,
          p_deleted: deleted,
        }),
      });
    } catch {
      return { ok: false, error: 'network' };
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      return { ok: false, error: classifyWriteError(res.status, data) };
    }
    return { ok: true, data };
  }

  function tryRebaseOntoServer(experiment, data, onIdsAssigned) {
    const expId = experiment.id;
    const serverRev = Number(data.revision);
    const rebaseNow = now();
    let rebasedEncoded;
    try {
      const rebasedDoc = parseDocument(data.document);
      rebasedEncoded = toDocument(experiment, rebasedDoc, { now: rebaseNow, newId });
    } catch {
      return null;
    }
    onIdsAssigned?.();
    const prevMeta = getMeta(expId);
    setMeta(expId, {
      revision: serverRev,
      role: data.role || prevMeta?.role || 'owner',
      ownerId: data.owner_id ?? prevMeta?.ownerId,
      baseText: data.document,
      syncedAt: rebaseNow.toISOString(),
    });
    const operationId = newId();
    setPending(expId, {
      operationId,
      expectedRevision: serverRev,
      docText: rebasedEncoded.text,
      deleted: false,
      updatedAtMs: rebaseNow.getTime(),
      priorDocs: [],
    });
    return { operationId, docText: rebasedEncoded.text };
  }

  async function writeRpc(token, {
    experiment,
    expId,
    expectedRevision,
    operationId,
    docText,
    deleted,
    priorDocs = [],
    onIdsAssigned,
    allowRebase = true,
  }) {
    const r = await callRpc(token, expId, expectedRevision, operationId, docText, deleted);
    if (!r.ok) {
      handleWriteFailure(expId, r.error);
      return r;
    }

    const data = r.data;
    if (data.accepted === true) {
      const meta = {
        revision: Number(data.revision),
        role: data.role || 'owner',
        ownerId: data.owner_id,
        baseText: data.document ?? docText,
        syncedAt: now().toISOString(),
      };
      setMeta(expId, meta);
      clearConflict(expId);
      clearPending(expId);
      return { ok: true, meta };
    }

    if (allowRebase && !deleted && !data.deleted && typeof data.document === 'string' && experiment) {
      const serverRev = Number(data.revision);
      const matchedSelf = priorDocs.some(
        (cand) => serverRev === cand.expectedRevision + 1 && data.document === cand.docText,
      );
      if (matchedSelf) {
        const rebased = tryRebaseOntoServer(experiment, data, onIdsAssigned);
        if (rebased) {
          return writeRpc(token, {
            experiment,
            expId,
            expectedRevision: serverRev,
            operationId: rebased.operationId,
            docText: rebased.docText,
            deleted: false,
            priorDocs: [],
            onIdsAssigned,
            allowRebase: false,
          });
        }
      }
    }

    clearPending(expId);
    const conflict = {
      id: expId,
      serverRevision: Number(data.revision),
      role: data.role || 'viewer',
      ownerId: data.owner_id,
      serverDocument: data.document ?? null,
      serverDeleted: Boolean(data.deleted),
    };
    conflicts.set(expId, conflict);
    return { ok: false, error: 'conflict', conflict };
  }

  /** Returns true if local `experiment` differs from `meta.baseText`. */
  function hasLocalChanges(experiment) {
    const meta = getMeta(experiment?.id);
    if (!meta?.baseText) return true;
    try {
      const baseDoc = parseDocument(meta.baseText);
      const { text } = toDocument(structuredClone(experiment), baseDoc, {
        now: new Date((baseDoc.experiment.updated_at ?? 0) * 1000),
      });
      return text !== meta.baseText;
    } catch {
      return true;
    }
  }

  return {
    getMeta,
    setMeta,
    getPending,
    reloadMeta,
    getConflict,
    clearConflict,
    hasLocalChanges,
    listDocuments,
    openDocument,
    saveExperiment,
    overwriteWithLocal,
    acceptCloudVersion,
    deleteFromCloud,
  };
}
