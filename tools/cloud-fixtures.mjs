#!/usr/bin/env node
// Sample Rancob Web experiments (the shape model.js makeExperiment produces) and a
// writer for their cloud documents, used to check them against the Android app:
//
//   node tools/cloud-fixtures.mjs <dir>   writes web-rcbd.json and web-factorial.json
//
// The app repo's test/web_document_test.dart loads those files with the app's own
// ResearchDocument.parse and ResearchDocumentCodec.validate.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');

const hex = (n) => n.toString(16).padStart(32, '0');

export function sampleWebExperiments() {
  const rcbd = {
    id: hex(0xa1), title: 'Dosis N padi (web)', crop: 'Padi', location: 'Bogor', design: 'rcbd', reps: 3, seed: 4821,
    createdAt: '2026-11-30T03:00:00.000Z', plantingDate: '2026-11-01', archived: false, isSample: false, factors: null,
    treatments: [{ code: 'P1', description: '0 kg N' }, { code: 'P2', description: '60 kg N' }],
    parameters: [{ id: hex(0xb1), name: 'Tinggi tanaman', unit: 'cm', samples: 2 }],
    sessions: [{ id: hex(0xc1), dap: 14, harvest: false }, { id: hex(0xc2), dap: null, harvest: true }],
    plots: [
      { n: 1, t: 0, rep: 1, block: 1 }, { n: 2, t: 1, rep: 1, block: 1 },
      { n: 3, t: 1, rep: 2, block: 2 }, { n: 4, t: 0, rep: 2, block: 2 },
      { n: 5, t: 0, rep: 3, block: 3 }, { n: 6, t: 1, rep: 3, block: 3 },
    ],
    obs: { [hex(0xc1)]: { [hex(0xb1)]: { 1: [30, 31.5], 2: [35.25, null], 3: [36, 37] } } },
    kept: {},
  };
  const factorial = {
    id: hex(0xa2), title: 'N × varietas (web)', crop: '', location: '', design: 'crd', reps: 2, seed: 9,
    createdAt: '2026-11-30T03:00:00.000Z', plantingDate: '2026-11-02', archived: false, isSample: false,
    factors: [
      { code: 'A', name: 'Dosis N', levels: [{ code: 'N0', description: '' }, { code: 'N1', description: '' }] },
      { code: 'B', name: 'Varietas', levels: [{ code: 'V1', description: 'Inpari 32' }, { code: 'V2', description: '' }] },
    ],
    treatments: [
      { code: 'N0V1', description: '', levels: ['N0', 'V1'] }, { code: 'N0V2', description: '', levels: ['N0', 'V2'] },
      { code: 'N1V1', description: '', levels: ['N1', 'V1'] }, { code: 'N1V2', description: '', levels: ['N1', 'V2'] },
    ],
    parameters: [{ id: hex(0xb2), name: 'Bobot', unit: 'kg', samples: 1 }],
    sessions: [{ id: hex(0xc3), dap: 7, harvest: false }],
    plots: [0, 1, 2, 3, 0, 1, 2, 3].map((t, i) => ({ n: i + 1, t, rep: i < 4 ? 1 : 2, block: null })),
    obs: { [hex(0xc3)]: { [hex(0xb2)]: { 1: [2], 2: [2.5], 5: [1e-7] } } },
    kept: {},
  };
  return [rcbd, factorial];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = process.argv[2];
  if (!out) { console.error('usage: node tools/cloud-fixtures.mjs <dir>'); process.exit(2); }
  const F = await import(join(site, 'app/js/cloud-format.js'));
  let n = 0x100;
  mkdirSync(out, { recursive: true });
  const [rcbd, factorial] = sampleWebExperiments();
  for (const [name, e] of [['web-rcbd.json', rcbd], ['web-factorial.json', factorial]]) {
    const { text } = F.toDocument(e, null, { now: new Date('2026-11-30T03:00:00Z'), newId: () => hex(++n) });
    writeFileSync(join(out, name), text);
    console.log(`${name}: ${text.length} bytes`);
  }
}
