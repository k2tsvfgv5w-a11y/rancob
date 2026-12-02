#!/usr/bin/env node
// Tests for the Rancob Web data layer (no browser needed): node --test tools/test-web.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
createRequire(import.meta.url)(join(site, 'app/core.js'));
const core = globalThis.RancobCore;

const M = await import(join(site, 'app/js/model.js'));
const { createStore } = await import(join(site, 'app/js/store.js'));
const { STRINGS, createT } = await import(join(site, 'app/js/i18n.js'));
const { makeFmt } = await import(join(site, 'app/js/dom.js'));
const { createViews, BETA_CTA_KEY } = await import(join(site, 'app/js/views.js'));
const { createCloudSync } = await import(join(site, 'app/js/cloud-sync.js'));
const { createSessionStore } = await import(join(site, 'shared/session.js'));
const { encodeDocument, parseDocument, toDocument } = await import(join(site, 'app/js/cloud-format.js'));

const baseForm = (over = {}) => ({ ...M.emptyForm(), title: 'Uji', dapList: '14, 28', parameters: [{ name: 'Tinggi', unit: 'cm', samples: 1 }], ...over });
const filled = (e, f) => {
  const sid = e.sessions[0].id, pid = e.parameters[0].id;
  e.plots.forEach((p) => M.setSample(e, sid, pid, p.n, 0, f(p, M.treatmentOf(e, p))));
  return { sid, pid };
};

test('parseNumber accepts comma and dot decimals, rejects junk', () => {
  assert.equal(M.parseNumber('12,5'), 12.5);
  assert.equal(M.parseNumber(' 12.5 '), 12.5);
  assert.equal(M.parseNumber('-3'), -3);
  assert.equal(M.parseNumber(',5'), 0.5);
  for (const bad of ['', 'abc', '1.234,5', '1,2,3', '--1', '1e3', null, undefined]) assert.equal(M.parseNumber(bad), null, String(bad));
});

test('validateForm reports each problem with an i18n key', () => {
  const keys = (f) => M.validateForm(f).map((e) => e.key);
  assert.deepEqual(keys(baseForm()), []);
  assert.ok(keys(baseForm({ title: ' ' })).includes('err.title'));
  assert.ok(keys(baseForm({ reps: 1 })).includes('err.reps'));
  assert.ok(keys(baseForm({ reps: 2.5 })).includes('err.reps'));
  assert.ok(keys(baseForm({ treatments: [{ code: 'P1', description: '' }, { code: 'P1', description: '' }] })).includes('err.treatmentDup'));
  assert.ok(keys(baseForm({ dapList: '14, x' })).includes('err.dap'));
  assert.ok(keys(baseForm({ parameters: [] })).includes('err.parameter'));
  assert.ok(keys(baseForm({ parameters: [{ name: 'T', unit: '', samples: 99 }] })).includes('err.samples'));
  const fact = baseForm({ factorCount: 2, factors: [
    { name: 'N', levels: [{ code: 'N1', description: '' }, { code: 'N2', description: '' }] },
    { name: '', levels: [{ code: 'V1', description: '' }, { code: 'V2', description: '' }] }, M.emptyForm().factors[2]] });
  assert.deepEqual(keys(fact), ['err.factorName']);
  fact.factors[1].name = 'Varietas';
  assert.deepEqual(keys(fact), []);
  fact.factors[0].levels[1].code = 'N1';
  assert.deepEqual(keys(fact), ['err.levelDup']);
  const clash = baseForm({ factorCount: 2, factors: [
    { name: 'A', levels: [{ code: '1', description: '' }, { code: '11', description: '' }] },
    { name: 'B', levels: [{ code: '11', description: '' }, { code: '1', description: '' }] }, M.emptyForm().factors[2]] });
  assert.ok(keys(clash).includes('err.comboDup'));
});

test('parseDapList', () => {
  assert.deepEqual(M.parseDapList('28, 14;14 42'), [14, 28, 42]);
  assert.deepEqual(M.parseDapList(''), []);
  assert.equal(M.parseDapList('1x'), null);
});

test('layout comes from the core and is reproducible', () => {
  const a = M.makeExperiment(core, baseForm(), { seed: 99 });
  const b = M.makeExperiment(core, baseForm(), { seed: 99 });
  assert.deepEqual(a.plots, b.plots);
  assert.equal(a.plots.length, 3 * 4);
  for (let blk = 1; blk <= 4; blk++) {
    const ts = a.plots.filter((p) => p.block === blk).map((p) => p.t).sort();
    assert.deepEqual(ts, [0, 1, 2]);
  }
  const crd = M.makeExperiment(core, baseForm({ design: 'crd' }), { seed: 5 });
  assert.ok(crd.plots.every((p) => p.block === null));
  assert.deepEqual(crd.sessions.map((s) => s.dap), [14, 28]);
});

test('re-randomize is blocked once data exists', () => {
  const e = M.makeExperiment(core, baseForm(), { seed: 1 });
  const before = JSON.stringify(e.plots);
  M.rerandomize(core, e, 2);
  assert.notEqual(JSON.stringify(e.plots), before);
  filled(e, () => 1);
  assert.throws(() => M.rerandomize(core, e, 3));
});

test('example experiment is complete, clean and significant', () => {
  const e = M.makeExample(core, 'id');
  assert.equal(e.isSample, true);
  const sid = e.sessions[0].id, pid = e.parameters[0].id;
  const st = M.inspect(core, e, sid, pid);
  assert.equal(st.status, 'ready', JSON.stringify(st.check?.outliers));
  assert.equal(st.check.normality.p >= 0.05, true);
  const r = M.analyze(core, e, sid, pid, 'dmrt', 0.05);
  assert.equal(r.kind, 'single');
  assert.equal(r.treatment.sig, '**');
  assert.equal(r.postHoc.ranked.length, 4);
});

test('free plan: 1 active experiment, examples and archived do not count', () => {
  const state = { experiments: [] };
  assert.equal(M.canActivate(core, state), true);
  state.experiments.push(M.makeExample(core));
  assert.equal(M.canActivate(core, state), true);
  const e = M.makeExperiment(core, baseForm());
  state.experiments.push(e);
  assert.equal(M.activeCount(state), 1);
  assert.equal(M.canActivate(core, state), false);
  e.archived = true;
  assert.equal(M.canActivate(core, state), true);
});

test('entry: incomplete -> review (outlier) -> ready after Keep; editing clears Keep', () => {
  const e = M.makeExperiment(core, baseForm({ treatments: ['P1', 'P2', 'P3', 'P4'].map((c) => ({ code: c, description: '' })), reps: 5 }), { seed: 7 });
  const sid = e.sessions[0].id, pid = e.parameters[0].id;
  assert.equal(M.inspect(core, e, sid, pid).status, 'empty');
  let i = 0;
  const noise = [0.2, -0.3, 0.1, 0.4, -0.2, 0.3, -0.1, 0.2];
  e.plots.slice(0, 5).forEach((p) => M.setSample(e, sid, pid, p.n, 0, 10 + (p.t * 3) + noise[i++ % 8]));
  assert.equal(M.inspect(core, e, sid, pid).status, 'incomplete');
  e.plots.slice(5).forEach((p) => M.setSample(e, sid, pid, p.n, 0, 10 + (p.t * 3) + noise[i++ % 8]));
  assert.equal(M.inspect(core, e, sid, pid).status, 'ready');
  const target = e.plots[3];
  M.setSample(e, sid, pid, target.n, 0, 90);
  const st = M.inspect(core, e, sid, pid);
  assert.equal(st.status, 'review');
  assert.deepEqual(st.unresolved, [String(target.n)]);
  e.kept[`${sid}|${pid}|${target.n}`] = true;
  assert.equal(M.inspect(core, e, sid, pid).status, 'ready');
  M.setSample(e, sid, pid, target.n, 0, 91);
  assert.equal(M.inspect(core, e, sid, pid).status, 'review');
});

test('sub-samples are averaged per plot', () => {
  const f = baseForm({ parameters: [{ name: 'T', unit: 'cm', samples: 3 }] });
  const e = M.makeExperiment(core, f, { seed: 3 });
  const sid = e.sessions[0].id, pid = e.parameters[0].id;
  M.setSample(e, sid, pid, 1, 0, 10);
  M.setSample(e, sid, pid, 1, 2, 20);
  const v = M.plotValues(e, sid, pid);
  assert.equal(v.length, 1);
  assert.equal(v[0].value, 15);
  assert.deepEqual(M.getSamples(e, sid, pid, 1), [10, null, 20]);
  assert.deepEqual(M.samplesRecorded(e, sid, pid), { recorded: 2, expected: 36 });
  M.setSample(e, sid, pid, 1, 0, null);
  M.setSample(e, sid, pid, 1, 2, null);
  assert.deepEqual(M.progress(e, sid, pid), { filled: 0, total: 12 });
  assert.equal(e.obs[sid][pid][1], undefined);
});

test('factorial 2x2 RCBD analyzes with interaction tables', () => {
  const f = baseForm({ factorCount: 2, reps: 3, factors: [
    { name: 'Dosis N', levels: [{ code: 'N1', description: '' }, { code: 'N2', description: '' }] },
    { name: 'Varietas', levels: [{ code: 'V1', description: '' }, { code: 'V2', description: '' }, { code: 'V3', description: '' }] },
    M.emptyForm().factors[2]] });
  const e = M.makeExperiment(core, f, { seed: 11 });
  assert.equal(e.treatments.length, 6);
  assert.deepEqual(e.treatments[0], { code: 'N1V1', description: '', levels: ['N1', 'V1'] });
  let k = 0;
  const { sid, pid } = filled(e, (p, t) => 20 + (t.levels[0] === 'N2' ? 4 : 0) + Number(t.levels[1][1]) * 1.5 + p.block * 0.3 + ((k++ * 7) % 5) * 0.1);
  assert.equal(M.inspect(core, e, sid, pid).status, 'ready');
  const r = M.analyze(core, e, sid, pid, 'tukey', 0.05);
  assert.equal(r.kind, 'factorial');
  assert.deepEqual(r.levels, [['N1', 'N2'], ['V1', 'V2', 'V3']]);
  assert.ok(r.tables.AxB[0].means.length === 2 && r.tables.AxB[0].means[0].length === 3);
  assert.equal(r.main.length, 2);
});

test('csv export matches the app format', () => {
  const e = M.makeExample(core, 'en');
  e.title = 'Rice, "N" trial';
  const csv = M.toCsv(e).split('\n');
  assert.equal(csv[0], '# "Rice, ""N"" trial"; design RCBD; seed 4242; layout randomized');
  assert.equal(csv[1], 'dap,harvest,plot,block,replicate,treatment,factor_a,factor_b,factor_c,parameter,unit,sample,value,recorded_at');
  assert.equal(csv.filter(Boolean).length, 2 + 16);
  assert.match(csv[2], /^14,0,1,\d,\d,N\d,,,,Plant height,cm,1,[\d.]+,$/);
});

test('backup round-trips and rejects bad files', () => {
  const e = M.makeExample(core);
  const copy = M.fromBackup(M.toBackup(e));
  assert.notEqual(copy.id, e.id);
  assert.deepEqual({ ...copy, id: 0 }, { ...e, id: 0, archived: false });
  for (const bad of ['not json', '{}', JSON.stringify({ format: 'rancob-web-backup', version: 2, experiment: {} }),
    JSON.stringify({ format: 'rancob-web-backup', version: 1, experiment: { title: 'x', design: 'crd' } }),
    JSON.stringify({ format: 'rancob-web-backup', version: 1, experiment: { ...e, plots: [{ n: 1, t: 99, rep: 1, block: null }] } }),
    JSON.stringify({ format: 'rancob-web-backup', version: 1, experiment: { ...e, obs: { a: { b: { 1: ['x'] } } } } })]) {
    assert.throws(() => M.fromBackup(bad), undefined, bad.slice(0, 40));
  }
});

test('store persists, survives bad data, and works without storage', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const s1 = createStore(storage);
  s1.add(M.makeExample(core));
  const s2 = createStore(storage);
  assert.equal(s2.state.experiments.length, 1);
  mem.set('rancob.web.v1', '{broken');
  assert.equal(createStore(storage).state.experiments.length, 0);
  const full = createStore({ getItem: () => null, setItem: () => { throw new Error('quota'); } });
  full.add(M.makeExample(core));
  assert.equal(full.persistent, false);
  assert.equal(full.state.experiments.length, 1);
  const none = createStore(null);
  none.add(M.makeExample(core));
  assert.equal(none.persistent, false);
});

test('i18n: Indonesian and English define the same keys, with matching placeholders', () => {
  const id = Object.keys(STRINGS.id), en = Object.keys(STRINGS.en);
  assert.deepEqual(id.filter((k) => !en.includes(k)), []);
  assert.deepEqual(en.filter((k) => !id.includes(k)), []);
  const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  for (const k of id) assert.equal(ph(STRINGS.id[k]), ph(STRINGS.en[k]), k);
});

test('i18n: every t() key used by the UI exists', () => {
  const dir = join(site, 'app/js');
  const used = new Set();
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    const src = readFileSync(join(dir, f), 'utf8');
    for (const m of src.matchAll(/\bt\(\s*'([\w.]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/key:\s*'(err\.[\w.]+)'|bad\('(err\.[\w.]+)'/g)) used.add(m[1] ?? m[2]);
  }
  const dynamic = ['design.crd', 'design.rcbd', 'design.crd.full', 'design.rcbd.full', 'analysis.test.dmrt', 'analysis.test.tukey', 'analysis.test.lsd',
    'anova.src.Block', 'anova.src.Treatment', 'anova.src.Error', 'anova.src.Total'];
  for (const k of [...used, ...dynamic]) assert.ok(k in STRINGS.id, `missing key ${k}`);
});

test('layout seeds are diverse and in the app range (agri_core newSeed is clock based: only 100 values under dart2js)', () => {
  const seeds = Array.from({ length: 500 }, () => M.newSeed());
  assert.ok(seeds.every((x) => Number.isInteger(x) && x >= 0 && x < 100000));
  assert.ok(new Set(seeds).size > 450, `distinct: ${new Set(seeds).size}`);
  assert.ok(new Set(seeds.map((x) => x % 1000)).size > 300, 'seeds must not all be multiples of 1000');
  assert.equal(typeof core.newSeed, 'undefined');
});

function installMiniDom() {
  class MiniText {
    constructor(text) { this.nodeType = 3; this.textContent = String(text); }
  }
  class MiniElement {
    constructor(tag) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.attrs = new Map();
      this.children = [];
      this.listeners = new Map();
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    click() {
      for (const fn of this.listeners.get('click') ?? []) fn({ type: 'click', preventDefault() {} });
    }
    append(...nodes) {
      for (const n of nodes) {
        this.children.push(n && n.nodeType ? n : new MiniText(n));
      }
    }
    get firstChild() { return this.children[0] ?? null; }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      return child;
    }
    get textContent() { return this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this.children = v === '' ? [] : [new MiniText(v)]; }
  }
  globalThis.document = {
    createElement: (tag) => new MiniElement(tag),
    createTextNode: (text) => new MiniText(text),
  };
}

function findAll(node, pred, out = []) {
  if (!node || node.nodeType !== 1) return out;
  if (pred(node)) out.push(node);
  for (const ch of node.children) findAll(ch, pred, out);
  return out;
}

test('contextual Android beta CTA renders in layout & ready analysis, supports ID/EN, and persists dismissal', () => {
  installMiniDom();
  const mem = new Map();
  const storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v)),
  };
  const store = createStore(storage);
  const emptyExp = store.add(M.makeExperiment(core, baseForm(), { seed: 21 }));
  const sampleExp = store.add(M.makeExample(core, 'id'));

  let lang = 'id';
  let rerenders = 0;
  const makeCtx = () => ({
    core,
    info: M.call(core, 'info'),
    store,
    storage,
    t: createT(() => lang),
    lang: () => lang,
    fmt: () => makeFmt(lang),
    go: () => {},
    rerender: () => { rerenders++; },
    say: () => {},
  });

  const views = createViews(makeCtx());

  // 1) Layout view renders contextual CTA pointing to ../penguji/ with 6-month Pro offer
  const layoutDom = views.experiment(emptyExp.id, 'layout');
  const layoutCtas = findAll(layoutDom, (el) => el.getAttribute('data-beta-cta') === 'layout');
  assert.equal(layoutCtas.length, 1);
  assert.match(layoutCtas[0].textContent, /Rancob Pro gratis 6 bulan/);
  const layoutLink = findAll(layoutCtas[0], (el) => el.tagName === 'A')[0];
  assert.equal(layoutLink.getAttribute('href'), '../penguji/');
  assert.equal(layoutLink.textContent, 'Daftar Uji Android');

  // 2) Analysis view does NOT render CTA when data is empty or incomplete
  const emptyAnalysisDom = views.experiment(emptyExp.id, 'analysis');
  assert.equal(findAll(emptyAnalysisDom, (el) => el.getAttribute('data-beta-cta') !== null).length, 0);

  // 3) Analysis view DOES render CTA once ANOVA & post-hoc results are rendered
  const readyAnalysisDom = views.experiment(sampleExp.id, 'analysis');
  const analysisCtas = findAll(readyAnalysisDom, (el) => el.getAttribute('data-beta-cta') === 'analysis');
  assert.equal(analysisCtas.length, 1);
  assert.match(analysisCtas[0].textContent, /Excel/);

  // 4) English translation check + strict no-inline-style check
  lang = 'en';
  const enAnalysisDom = views.experiment(sampleExp.id, 'analysis');
  const enCta = findAll(enAnalysisDom, (el) => el.getAttribute('data-beta-cta') === 'analysis')[0];
  assert.match(enCta.textContent, /6 months of Rancob Pro free/);
  assert.equal(findAll(enCta, (el) => el.tagName === 'A')[0].textContent, 'Join Android Beta');
  assert.equal(findAll(enAnalysisDom, (el) => el.getAttribute('style') !== null).length, 0);

  // 5) Dismissing hides CTA across both views and persists in localStorage across reload
  const dismissBtn = findAll(enCta, (el) => el.tagName === 'BUTTON')[0];
  dismissBtn.click();
  assert.equal(mem.get(BETA_CTA_KEY), '1');
  assert.equal(rerenders, 1);
  assert.equal(findAll(views.experiment(emptyExp.id, 'layout'), (el) => el.getAttribute('data-beta-cta') !== null).length, 0);
  assert.equal(findAll(views.experiment(sampleExp.id, 'analysis'), (el) => el.getAttribute('data-beta-cta') !== null).length, 0);

  // Fresh views instance reading same storage stays dismissed
  const reloadedViews = createViews(makeCtx());
  assert.equal(findAll(reloadedViews.experiment(sampleExp.id, 'layout'), (el) => el.getAttribute('data-beta-cta') !== null).length, 0);
  assert.equal(findAll(reloadedViews.experiment(sampleExp.id, 'analysis'), (el) => el.getAttribute('data-beta-cta') !== null).length, 0);
});

function withFakeDom(confirmImpl, fn) {
  const prevDoc = globalThis.document;
  const prevConfirm = globalThis.confirm;
  const makeNode = (tag) => {
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      attrs: {},
      children: [],
      listeners: {},
      className: '',
      setAttribute(k, v) { el.attrs[k] = v; },
      addEventListener(ev, h) { el.listeners[ev] = h; },
      append(...kids) { el.children.push(...kids); },
    };
    return el;
  };
  globalThis.document = {
    createElement: makeNode,
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
  };
  globalThis.confirm = confirmImpl;
  return Promise.resolve().then(fn).finally(() => {
    globalThis.document = prevDoc;
    globalThis.confirm = prevConfirm;
  });
}

function nodeText(node) {
  if (!node) return '';
  if (node.nodeType === 3) return node.textContent;
  return (node.children ?? []).map(nodeText).join('');
}

function findButton(node, label) {
  if (!node || node.nodeType !== 1) return null;
  if (node.tagName === 'BUTTON' && nodeText(node) === label) return node;
  for (const child of node.children ?? []) {
    const found = findButton(child, label);
    if (found) return found;
  }
  return null;
}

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

test('cloud UI confirms before overwriting unsaved local changes on reload, pull latest, in-flight edit, and conflict acceptance', async () => {
  const userId = '11111111-1111-1111-1111-111111111111';
  const serverDocs = new Map();
  let getCount = 0;
  let releasePendingGet = null;

  const fetchImpl = async (urlStr, opts = {}) => {
    const url = new URL(urlStr);
    if (url.pathname.endsWith('/rest/v1/rancob_documents') && opts.method === 'GET') {
      getCount++;
      if (releasePendingGet) await releasePendingGet;
      const id = url.searchParams.get('id')?.replace(/^eq\./, '');
      const row = serverDocs.get(id);
      return { ok: true, status: 200, json: async () => (row ? [row] : []) };
    }
    if (url.pathname.endsWith('/rest/v1/rancob_document_members') && opts.method === 'GET') {
      return { ok: true, status: 200, json: async () => [] };
    }
    if (url.pathname.endsWith('/rest/v1/rpc/rancob_write_document') && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      const existing = serverDocs.get(body.p_id);
      if (!existing) {
        const row = {
          id: body.p_id,
          owner_id: userId,
          revision: 1,
          title: parseDocument(body.p_document).experiment.title,
          document: body.p_document,
          deleted: false,
          updated_at: '2026-12-01T12:00:00Z',
        };
        serverDocs.set(body.p_id, row);
        return { ok: true, status: 200, json: async () => ({ accepted: true, id: body.p_id, owner_id: userId, role: 'owner', revision: 1, document: body.p_document, deleted: false }) };
      }
      if (existing.revision !== Number(body.p_expected_revision)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            accepted: false,
            id: existing.id,
            owner_id: existing.owner_id,
            role: 'owner',
            revision: existing.revision,
            document: existing.document,
            deleted: existing.deleted,
          }),
        };
      }
      existing.revision += 1;
      existing.document = body.p_document;
      return { ok: true, status: 200, json: async () => ({ accepted: true, id: existing.id, owner_id: existing.owner_id, role: 'owner', revision: existing.revision, document: existing.document, deleted: false }) };
    }
    throw new Error(`Unexpected fetch: ${urlStr}`);
  };

  const storage = makeMemStorage();
  const session = createSessionStore({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    storage,
    legacyStorage: makeMemStorage(),
    fetch: fetchImpl,
    now: () => 1_800_000_000_000,
  });
  session.save({ access_token: makeJwt(userId), refresh_token: 'ref', expires_at: 1_900_000_000, email: 'a@b.id' });

  const store = createStore(storage);
  const cloud = createCloudSync({
    url: 'https://wxfvupvzxiudmmeyjxqw.supabase.co',
    key: 'sb_publishable_test',
    session,
    storage,
    fetch: fetchImpl,
    now: () => new Date('2026-12-01T12:00:00Z'),
  });

  const exp = store.add(M.makeExperiment(core, baseForm({ title: 'Judul Awal' }), { seed: 9 }));
  assert.equal((await cloud.saveExperiment(exp, { onIdsAssigned: () => store.save() })).ok, true);

  // Server advances to rev 2
  const docV2 = parseDocument(serverDocs.get(exp.id).document);
  docV2.experiment.title = 'Judul Cloud v2';
  serverDocs.get(exp.id).revision = 2;
  serverDocs.get(exp.id).title = 'Judul Cloud v2';
  serverDocs.get(exp.id).document = encodeDocument(docV2);

  const t = createT(() => 'id');
  const confirmCalls = [];
  let confirmAnswer = false;
  const says = [];
  const ctx = {
    core,
    info: M.call(core, 'info'),
    store,
    session,
    cloud,
    cloudList: {
      loading: false,
      loaded: true,
      error: null,
      items: [{ id: exp.id, ownerId: userId, revision: 2, title: 'Judul Cloud v2', updatedAt: '2026-12-01T12:05:00Z', role: 'owner' }],
    },
    t,
    user: () => session.get(),
    refreshCloudList: () => {},
    lang: () => 'id',
    fmt: () => makeFmt('id'),
    go: () => {},
    rerender: () => {},
    say: (msg, isErr) => says.push({ msg, isErr }),
  };

  await withFakeDom((msg) => { confirmCalls.push(msg); return confirmAnswer; }, async () => {
    const views = createViews(ctx);

    // 1. User has unsaved local edits and clicks "Muat versi akun" -> cancels -> NO fetch, local & meta untouched!
    exp.location = 'Edit Lokal Belum Simpan';
    store.save();
    getCount = 0;
    confirmAnswer = false;
    const reloadBtn = findButton(views.experiment(exp.id, 'layout'), t('cloud.reloadBtn'));
    await reloadBtn.listeners.click();
    assert.equal(confirmCalls.length, 1);
    assert.equal(confirmCalls[0], t('cloud.replaceLocalConfirm'));
    assert.equal(getCount, 0);
    assert.equal(store.find(exp.id).location, 'Edit Lokal Belum Simpan');
    assert.equal(cloud.getMeta(exp.id).revision, 1);

    // 2. Same check from Home "Muat versi akun" (pullLatest) -> cancels -> preserved!
    const pullBtn = findButton(views.home(), t('cloud.pullLatest'));
    await pullBtn.listeners.click();
    assert.equal(confirmCalls.length, 2);
    assert.equal(getCount, 0);
    assert.equal(store.find(exp.id).title, 'Judul Awal');

    // 3. Confirming proceeds and updates both store and cloud metadata to rev 2
    confirmAnswer = true;
    await pullBtn.listeners.click();
    assert.equal(confirmCalls.length, 3);
    assert.equal(getCount, 1);
    assert.equal(store.find(exp.id).title, 'Judul Cloud v2');
    assert.equal(cloud.getMeta(exp.id).revision, 2);
    assert.equal(cloud.hasLocalChanges(store.find(exp.id)), false);

    // 4. When local copy has NO unsaved changes, pulling newer rev 3 skips confirm
    const docV3 = parseDocument(serverDocs.get(exp.id).document);
    docV3.experiment.title = 'Judul Cloud v3';
    serverDocs.get(exp.id).revision = 3;
    serverDocs.get(exp.id).title = 'Judul Cloud v3';
    serverDocs.get(exp.id).document = encodeDocument(docV3);
    ctx.cloudList.items[0].revision = 3;
    await findButton(views.home(), t('cloud.pullLatest')).listeners.click();
    assert.equal(confirmCalls.length, 3);
    assert.equal(store.find(exp.id).title, 'Judul Cloud v3');
    assert.equal(cloud.getMeta(exp.id).revision, 3);

    // 5. In-flight edit while openDocument is awaiting: clean before click, edited mid-flight -> confirms on arrival; cancel preserves both local edit and old meta!
    const docV4 = parseDocument(serverDocs.get(exp.id).document);
    docV4.experiment.title = 'Judul Cloud v4';
    serverDocs.get(exp.id).revision = 4;
    serverDocs.get(exp.id).document = encodeDocument(docV4);
    let resolveGet;
    releasePendingGet = new Promise((res) => { resolveGet = res; });
    confirmAnswer = false;
    const inflightPromise = findButton(views.experiment(exp.id, 'layout'), t('cloud.reloadBtn')).listeners.click();
    // User edits locally while network call is in flight
    store.find(exp.id).location = 'Edit Saat Mengunduh';
    store.save();
    resolveGet();
    releasePendingGet = null;
    await inflightPromise;
    assert.equal(confirmCalls.length, 4);
    assert.equal(store.find(exp.id).location, 'Edit Saat Mengunduh');
    assert.equal(store.find(exp.id).title, 'Judul Cloud v3');
    assert.equal(cloud.getMeta(exp.id).revision, 3);

    // 6. Local copy with NO cloud meta yet -> prompts confirm; cancel preserves local copy & null meta
    const localOnly = store.add(M.makeExperiment(core, baseForm({ title: 'Lokal Tanpa Meta' }), { seed: 10 }));
    const localOnlyCloud = { ...structuredClone(localOnly), title: 'Cloud Sama ID' };
    serverDocs.set(localOnly.id, {
      id: localOnly.id,
      owner_id: userId,
      revision: 1,
      title: 'Cloud Sama ID',
      document: toDocument(localOnlyCloud, null, { now: new Date('2026-12-01T12:10:00Z') }).text,
      deleted: false,
      updated_at: '2026-12-01T12:10:00Z',
    });
    ctx.cloudList.items.push({ id: localOnly.id, ownerId: userId, revision: 1, title: 'Cloud Sama ID', updatedAt: '2026-12-01T12:10:00Z', role: 'owner' });
    confirmAnswer = false;
    await findButton(views.home(), t('cloud.pullLatest')).listeners.click();
    assert.equal(confirmCalls.length, 5);
    assert.equal(store.find(localOnly.id).title, 'Lokal Tanpa Meta');
    assert.equal(cloud.getMeta(localOnly.id), null);

    // 7. Conflict resolution ("Pakai versi cloud"): cancel preserves local edits, meta & conflict; confirm replaces!
    const confRes = await cloud.saveExperiment(store.find(exp.id), { onIdsAssigned: () => store.save() });
    assert.equal(confRes.error, 'conflict');
    assert.equal(confRes.conflict.serverRevision, 4);
    confirmAnswer = false;
    await findButton(views.experiment(exp.id, 'layout'), t('cloud.useCloud')).listeners.click();
    assert.equal(confirmCalls.length, 6);
    assert.equal(store.find(exp.id).location, 'Edit Saat Mengunduh');
    assert.equal(cloud.getMeta(exp.id).revision, 3);
    assert.ok(cloud.getConflict(exp.id));

    confirmAnswer = true;
    await findButton(views.experiment(exp.id, 'layout'), t('cloud.useCloud')).listeners.click();
    assert.equal(confirmCalls.length, 7);
    assert.equal(store.find(exp.id).title, 'Judul Cloud v4');
    assert.equal(cloud.getMeta(exp.id).revision, 4);
    assert.equal(cloud.getConflict(exp.id), null);

    // 8. Deleted-on-server conflict ("Pakai versi cloud") keeps local copy intact without confirm prompt
    serverDocs.get(exp.id).revision = 5;
    serverDocs.get(exp.id).deleted = true;
    serverDocs.get(exp.id).document = null;
    store.find(exp.id).location = 'Tetap Aman Di Browser';
    const delConf = await cloud.saveExperiment(store.find(exp.id), { onIdsAssigned: () => store.save() });
    assert.equal(delConf.error, 'conflict');
    assert.equal(delConf.conflict.serverDeleted, true);
    await findButton(views.experiment(exp.id, 'layout'), t('cloud.useCloud')).listeners.click();
    assert.equal(confirmCalls.length, 7);
    assert.equal(store.find(exp.id).location, 'Tetap Aman Di Browser');
    assert.equal(cloud.getMeta(exp.id), null);
    assert.equal(cloud.getConflict(exp.id), null);
  });
});
