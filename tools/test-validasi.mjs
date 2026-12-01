#!/usr/bin/env node
// Pengujian validasi statistik: node --test tools/test-validasi.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadCore, buildCases, verifyAll, runValidasi } from './validasi.mjs';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');

test('validasi.html sinkron dengan app/core.js (CLI --check)', () => {
  const out = execFileSync('node', ['tools/validasi.mjs', '--check'], {
    cwd: site,
    encoding: 'utf8',
  });
  assert.match(out, /Validasi OK:/);
});

test('keluaran app/core.js cocok dengan hitung independen & tabel Harter (1960)', async () => {
  const { core } = loadCore();
  const cases = await buildCases(core);
  assert.equal(cases.length, 3);

  const report = verifyAll(core, cases);
  assert.ok(report.stats.checks >= 300, `expected >=300 checks, got ${report.stats.checks}`);
  assert.ok(report.stats.maxAnovaDiff < 1e-8);
  assert.ok(report.stats.maxPvalDiff < 1e-8);
  assert.ok(report.stats.maxSwDiff < 1e-6);
  assert.ok(report.stats.maxTukeyQuadratureDiff < 1e-5);
  assert.ok(report.stats.maxCritDiff < 1e-3);

  // Kasus 3 memperlihatkan perbedaan nyata pengelompokan huruf antara BNT, DMRT, dan BNJ
  const c3 = report.results[2].byTest;
  const letters = (k) => c3[k].postHoc.ranked.map((r) => `${r.trt}:${r.letters}`).join(',');
  assert.notEqual(letters('lsd'), letters('dmrt'));
  assert.notEqual(letters('dmrt'), letters('tukey'));
  assert.notEqual(letters('lsd'), letters('tukey'));

  // runValidasi({ check: true }) juga sukses via impor modul
  const r2 = await runValidasi({ check: true });
  assert.equal(r2.stats.checks, report.stats.checks);
});

test('app/core.js identik dengan Dart VM (agri_core native) pada seluruh kasus uji', async () => {
  const { core } = loadCore();
  const cases = await buildCases(core);
  const nativeInputs = [];
  for (const c of cases) {
    nativeInputs.push({ fn: 'check', input: { rcbd: true, data: c.data } });
    for (const testName of ['lsd', 'dmrt', 'tukey']) {
      nativeInputs.push({
        fn: 'analyze',
        input: {
          rcbd: true,
          factorial: c.kind === 'factorial',
          orders: c.orders,
          data: c.data,
          test: testName,
          alpha: 0.05,
        },
      });
    }
  }

  const dir = mkdtempSync(join(tmpdir(), 'rancob-validasi-'));
  try {
    const casesPath = join(dir, 'cases.json');
    writeFileSync(casesPath, JSON.stringify(nativeInputs));
    const native = JSON.parse(
      execFileSync('dart', ['run', 'tool/native.dart', casesPath], {
        cwd: join(site, 'core'),
        encoding: 'utf8',
        maxBuffer: 1 << 24,
      }),
    );

    const compare = (a, b, path) => {
      if (typeof a === 'number' && typeof b === 'number') {
        const tol = 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
        assert.ok(Math.abs(a - b) <= tol, `${path}: js=${a} vs dart=${b}`);
      } else if (Array.isArray(a) && Array.isArray(b)) {
        assert.equal(a.length, b.length, path);
        a.forEach((x, i) => compare(x, b[i], `${path}[${i}]`));
      } else if (a && b && typeof a === 'object' && typeof b === 'object') {
        assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), path);
        for (const k of Object.keys(a)) compare(a[k], b[k], `${path}.${k}`);
      } else {
        assert.equal(a, b, path);
      }
    };

    nativeInputs.forEach((item, i) => {
      const jsOut = JSON.parse(core[item.fn](JSON.stringify(item.input)));
      const dartOut = JSON.parse(native[i]);
      compare(jsOut, dartOut, `${item.fn}[${i}]`);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('diagnostik app/core.js mendeteksi pencilan dan residu tidak normal secara akurat', () => {
  const { core } = loadCore();
  const base = [];
  let id = 1;
  for (let b = 1; b <= 4; b++) {
    for (const [t, vals] of [
      ['P1', [10.1, 10.4, 9.8, 10.2]],
      ['P2', [15.0, 15.3, 14.8, 15.1]],
      ['P3', [20.2, 19.9, 20.4, 20.0]],
      ['P4', [25.0, 25.3, 24.7, 25.1]],
    ]) {
      base.push({ id: String(id++), trt: t, block: b, value: vals[b - 1] });
    }
  }
  // Salah ketik angka 153 alih-alih 15.3 pada P2 kelompok 2 (id "6")
  const withOutlier = base.map((d) => (d.id === '6' ? { ...d, value: 153 } : d));
  const chk = JSON.parse(core.check(JSON.stringify({ rcbd: true, data: withOutlier })));
  assert.deepEqual(chk.outliers, ['6']);
  assert.ok(chk.normality.p < 0.05, `expected non-normal residuals p < 0.05, got ${chk.normality.p}`);
});

test('validasi.html memenuhi CSP ketat, SEO kanonis, aksesibilitas tabel, dan blok skrip R', () => {
  const html = readFileSync(join(site, 'validasi.html'), 'utf8');
  assert.match(html, /<html lang="id">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/rancob\.id\/validasi\.html">/);
  assert.match(html, /Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self'/);
  assert.doesNotMatch(html, /\sstyle="/);
  assert.doesNotMatch(html, /\son\w+="/);
  assert.doesNotMatch(html, /<style[\s>]/i);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);

  // Semua penanda terisi (tidak kosong)
  for (const m of html.matchAll(/<!--validasi:([\w-]+)-->([\s\S]*?)<!--\/validasi:\1-->/g)) {
    assert.ok(m[2].trim().length > 50, `marker validasi:${m[1]} terlalu pendek / kosong`);
  }

  // Setiap tabel dibungkus .table-scroll agar nol horizontal overflow di 360px
  const tableCount = (html.match(/<table\b/g) ?? []).length;
  const scrollWrapCount = (html.match(/<div class="table-scroll">\s*<table\b/g) ?? []).length;
  assert.ok(tableCount >= 9, `expected >= 9 tables, got ${tableCount}`);
  assert.equal(scrollWrapCount, tableCount, 'semua tabel harus dibungkus .table-scroll');

  // Tiga skrip R siap salin
  for (const id of ['r-kasus-1', 'r-kasus-2', 'r-kasus-3']) {
    assert.ok(html.includes(`id="${id}"`), `missing R script ${id}`);
    assert.ok(html.includes(`data-copy-target="${id}"`), `missing copy button for ${id}`);
  }
});
