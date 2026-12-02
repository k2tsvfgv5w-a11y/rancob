#!/usr/bin/env node
// Tests for app/js/cloud-format.js: node --test tools/test-cloud-format.mjs
// Fixtures in tools/fixtures/android-*.json were captured by the Android app's
// ResearchDocumentCodec, so they are the reference for the canonical text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
const F = await import(join(site, 'app/js/cloud-format.js'));
const { sampleWebExperiments } = await import(join(site, 'tools/cloud-fixtures.mjs'));
const fixture = (name) => readFileSync(join(site, 'tools/fixtures', name), 'utf8');
const ANDROID = ['android-rcbd.json', 'android-factorial.json'];

let n = 0;
const seqId = () => (++n).toString(16).padStart(32, '0');

test('encoder writes the app text byte for byte (REAL as 11.0)', () => {
  for (const name of ANDROID) {
    const text = fixture(name);
    assert.equal(F.encodeDocument(F.parseDocument(text)), text, name);
  }
});

test('opening an app document and saving it unchanged gives the same text', () => {
  for (const name of ANDROID) {
    const text = fixture(name);
    const doc = F.parseDocument(text);
    const e = F.fromDocument(doc);
    const out = F.toDocument(e, doc, { now: new Date('2030-01-01T00:00:00Z'), newId: seqId });
    assert.equal(out.text, text, name);
  }
});

test('the app document becomes a usable web experiment', () => {
  const doc = F.parseDocument(fixture('android-rcbd.json'));
  const e = F.fromDocument(doc);
  assert.equal(e.design, 'rcbd');
  assert.equal(e.treatments.length, 2);
  assert.equal(e.plots.length, 4);
  assert.deepEqual(e.sessions.map((s) => s.harvest), [false, true]);
  const height = e.parameters.find((p) => p.name === 'Tinggi');
  const sid = e.sessions[0].id;
  const recorded = Object.values(e.obs[sid][height.id]);
  assert.deepEqual(recorded, [[10.5, 11]]);
  const fac = F.fromDocument(F.parseDocument(fixture('android-factorial.json')));
  assert.equal(fac.factors.length, 2);
  assert.ok(fac.treatments.every((t) => t.levels.length === 2));
});

test('a changed value touches only its own row', () => {
  const text = fixture('android-rcbd.json');
  const doc = F.parseDocument(text);
  const e = F.fromDocument(doc);
  const sid = e.sessions[0].id;
  const pid = e.parameters.find((p) => p.name === 'Tinggi').id;
  const plotN = Object.keys(e.obs[sid][pid])[0];
  e.obs[sid][pid][plotN][0] = 12.25;
  const now = new Date('2030-01-01T00:00:00Z');
  const out = F.toDocument(e, doc, { now, newId: seqId });
  const before = doc.tables.observations;
  const after = out.doc.tables.observations;
  assert.equal(after.length, before.length);
  const changed = after.filter((o) => !before.some((b) => JSON.stringify(b) === JSON.stringify(o)));
  assert.equal(changed.length, 1);
  assert.equal(changed[0].value, 12.25);
  assert.equal(changed[0].updated_at, now.getTime() / 1000);
  assert.deepEqual(out.doc.tables.plot_notes, doc.tables.plot_notes);
  assert.equal(out.doc.experiment.updated_at, doc.experiment.updated_at);
});

test('removing a session drops its links, values and notes', () => {
  const doc = F.parseDocument(fixture('android-rcbd.json'));
  const e = F.fromDocument(doc);
  const gone = e.sessions[0].id;
  e.sessions = e.sessions.filter((s) => s.id !== gone);
  delete e.obs[gone];
  const out = F.toDocument(e, doc, { newId: seqId });
  const t = out.doc.tables;
  assert.ok(!t.observation_sessions.some((s) => s.id === gone));
  assert.ok(!t.session_parameters.some((r) => r.session_id === gone));
  assert.ok(!t.observations.some((r) => r.session_id === gone));
  assert.equal(t.plot_notes.length, 0);
});

test('new web experiments produce valid documents with stable ids', () => {
  for (const e of sampleWebExperiments()) {
    const first = F.toDocument(e, null, { now: new Date('2026-11-30T03:00:00Z'), newId: seqId });
    const parsed = F.parseDocument(first.text);
    assert.equal(parsed.experiment.id, e.id);
    assert.equal(F.encodeDocument(parsed), first.text);
    assert.ok(e.plots.every((p) => /^[0-9a-f]{32}$/.test(p.id)));
    // saving again from the stored ids changes nothing
    const again = F.toDocument(e, parsed, { now: new Date('2027-01-01T00:00:00Z'), newId: seqId });
    assert.equal(again.text, first.text, e.title);
  }
});

test('outliers kept on the web are written as reviews and read back', () => {
  const [e] = sampleWebExperiments();
  const sid = e.sessions[0].id;
  const pid = e.parameters[0].id;
  e.kept[`${sid}|${pid}|1`] = true;
  const { doc } = F.toDocument(e, null, { newId: seqId });
  assert.equal(doc.tables.outlier_reviews.length, 1);
  const back = F.fromDocument(F.parseDocument(F.encodeDocument(doc)));
  assert.equal(back.kept[`${sid}|${pid}|1`], true);
});

test('documents the app would refuse are rejected', () => {
  const doc = JSON.parse(fixture('android-rcbd.json'));
  assert.throws(() => F.parseDocument(JSON.stringify({ ...doc, version: 2 })), /format/);
  assert.throws(() => F.parseDocument(JSON.stringify({ ...doc, extra: 1 })), /format/);
  const noTable = { ...doc, tables: { ...doc.tables } };
  delete noTable.tables.photos;
  assert.throws(() => F.parseDocument(JSON.stringify(noTable)), /tables/);
  assert.throws(() => F.parseDocument('{'), /json/);
});
