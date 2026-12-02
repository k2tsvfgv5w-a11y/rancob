#!/usr/bin/env node
// Memvalidasi keluaran statistik app/core.js (agri_core) terhadap persamaan buku teks
// (Gomez & Gomez, 1984), kuadratur numerik independen, serta tabel referensi Harter (1960),
// lalu menyinkronkan angka hasil hitung nyata ke blok <!--validasi:...--> di validasi.html.
//
//   node tools/validasi.mjs          verifikasi + perbarui validasi.html
//   node tools/validasi.mjs --check  keluar 1 jika verifikasi gagal atau validasi.html usang

import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// 1. Kuadratur numerik & distribusi independen (tanpa memanggil agri_core)
// ---------------------------------------------------------------------------

const GL16 = [
  [-0.9894009349916499, 0.027152459411754095],
  [-0.9445750230732326, 0.06225352393864789],
  [-0.8656312023878317, 0.09515851168249278],
  [-0.7554044083550030, 0.12462897125553387],
  [-0.6178762444026437, 0.14959598881657673],
  [-0.4580167776572274, 0.16915651939500254],
  [-0.2816035507792589, 0.18260341504492359],
  [-0.09501250983763744, 0.1894506104550685],
  [0.09501250983763744, 0.1894506104550685],
  [0.2816035507792589, 0.18260341504492359],
  [0.4580167776572274, 0.16915651939500254],
  [0.6178762444026437, 0.14959598881657673],
  [0.7554044083550030, 0.12462897125553387],
  [0.8656312023878317, 0.09515851168249278],
  [0.9445750230732326, 0.06225352393864789],
  [0.9894009349916499, 0.027152459411754095],
];

function integrateGL(fn, a, b, panels = 8) {
  let sum = 0;
  const h = (b - a) / panels;
  for (let p = 0; p < panels; p++) {
    const mid = a + (p + 0.5) * h;
    const half = 0.5 * h;
    for (const [node, w] of GL16) sum += w * fn(mid + half * node);
  }
  return sum * (0.5 * h);
}

/** ln(Gamma(twoZ / 2)) eksak dari faktorial & sqrt(pi) untuk derajat bebas bulat. */
function logGammaHalfInt(twoZ) {
  if (twoZ % 2 === 0) {
    let res = 0;
    for (let i = 2; i < twoZ / 2; i++) res += Math.log(i);
    return res;
  }
  let res = 0.5 * Math.log(Math.PI);
  for (let m = 1; m < twoZ; m += 2) res += Math.log(m / 2);
  return res;
}

function betaCdfIndep(u, twoA, twoB) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  if (u > 0.5) return 1 - betaCdfIndep(1 - u, twoB, twoA);
  const a = twoA / 2;
  const b = twoB / 2;
  const logNorm = logGammaHalfInt(twoA + twoB) - logGammaHalfInt(twoA) - logGammaHalfInt(twoB);
  const maxS = Math.sqrt(u);
  return integrateGL((s) => {
    const t = s * s;
    if (t <= 0 || t >= 1) return 0;
    return 2 * s * Math.exp(logNorm + (a - 1) * Math.log(t) + (b - 1) * Math.log(1 - t));
  }, 0, maxS, 12);
}

export function fPValueIndep(f, df1, df2) {
  if (!Number.isFinite(f) || f <= 0) return 1;
  return betaCdfIndep(df2 / (df2 + df1 * f), df2, df1);
}

function bisect(fn, lo, hi, decreasing = false) {
  for (let i = 0; i < 90; i++) {
    const mid = 0.5 * (lo + hi);
    const v = fn(mid);
    if (decreasing ? v > 0 : v < 0) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-11) break;
  }
  return 0.5 * (lo + hi);
}

const fCritCache = new Map();
export function fCriticalIndep(alpha, df1, df2) {
  const key = `${alpha}|${df1}|${df2}`;
  if (!fCritCache.has(key)) {
    fCritCache.set(key, bisect((f) => fPValueIndep(f, df1, df2) - alpha, 0, 1e4, true));
  }
  return fCritCache.get(key);
}

export function tCriticalIndep(alpha, df) {
  return Math.sqrt(fCriticalIndep(alpha, 1, df));
}

function normPdf(z) {
  return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
}

export function normCdfIndep(z) {
  if (z === 0) return 0.5;
  const az = Math.min(Math.abs(z), 10);
  const half = integrateGL(normPdf, 0, az, 6);
  return z > 0 ? 0.5 + half : 0.5 - half;
}

const normQCache = new Map();
function normQuantileIndep(p) {
  if (!normQCache.has(p)) {
    normQCache.set(p, bisect((z) => normCdfIndep(z) - p, -8, 8));
  }
  return normQCache.get(p);
}

/** CDF Studentized Range P(Q_{k, df} <= q) via kuadratur 2D definisi Newman-Hartley. */
export function ptukeyIndep(q, k, df) {
  if (q <= 0) return 0;
  const logC = Math.log(2) + (df / 2) * Math.log(df / 2) - logGammaHalfInt(df);
  const sMax = 1 + 7 / Math.sqrt(df);
  return integrateGL((s) => {
    if (s <= 0) return 0;
    const fS = Math.exp(logC + (df - 1) * Math.log(s) - 0.5 * df * s * s);
    const pRange = k * integrateGL((z) => {
      const diff = normCdfIndep(z + q * s) - normCdfIndep(z);
      return diff <= 0 ? 0 : normPdf(z) * Math.pow(diff, k - 1);
    }, -8, 8, 4);
    return fS * pRange;
  }, 0, sMax, 6);
}

const qtukeyCache = new Map();
export function qtukeyIndep(p, k, df) {
  const key = `${p.toFixed(12)}|${k}|${df}`;
  if (!qtukeyCache.has(key)) {
    qtukeyCache.set(key, bisect((q) => ptukeyIndep(q, k, df) - p, 0, 30));
  }
  return qtukeyCache.get(key);
}

// ---------------------------------------------------------------------------
// 2. Persamaan ANOVA & Diagnostik Independen (Gomez & Gomez 1984 / Royston)
// ---------------------------------------------------------------------------

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const mean = (xs) => sum(xs) / xs.length;
const sq = (x) => x * x;

function groupSumSq(groups) {
  return sum(groups.map((xs) => sq(sum(xs)) / xs.length));
}

function buildAnovaRowIndep(source, df, ss, mse, dfErr) {
  const ms = source === 'Total' ? null : ss / df;
  if (source === 'Error' || source === 'Total') {
    return { source, df, ss, ms, f: null, p: null, fCrit05: null, fCrit01: null, sig: '' };
  }
  const f = ms / mse;
  const p = fPValueIndep(f, df, dfErr);
  const sig = p < 0.01 ? '**' : p < 0.05 ? '*' : 'ns';
  return {
    source,
    df,
    ss,
    ms,
    f,
    p,
    fCrit05: fCriticalIndep(0.05, df, dfErr),
    fCrit01: fCriticalIndep(0.01, df, dfErr),
    sig,
  };
}

/** ANOVA RAK 1 Faktor dengan Faktor Koreksi FK = G^2 / N (Gomez & Gomez, 1984). */
export function anovaRcbdIndep(data) {
  const byTrt = new Map();
  const byBlk = new Map();
  for (const d of data) {
    if (!byTrt.has(d.trt)) byTrt.set(d.trt, []);
    byTrt.get(d.trt).push(d.value);
    if (!byBlk.has(d.block)) byBlk.set(d.block, []);
    byBlk.get(d.block).push(d.value);
  }
  const n = data.length;
  const t = byTrt.size;
  const r = byBlk.size;
  const G = sum(data.map((d) => d.value));
  const fk = (G * G) / n;
  const ssTotal = sum(data.map((d) => sq(d.value))) - fk;
  const ssBlk = groupSumSq([...byBlk.values()]) - fk;
  const ssTrt = groupSumSq([...byTrt.values()]) - fk;
  const ssErr = ssTotal - ssBlk - ssTrt;
  const dfBlk = r - 1;
  const dfTrt = t - 1;
  const dfErr = dfBlk * dfTrt;
  const mse = ssErr / dfErr;
  const grandMean = G / n;
  return {
    rows: [
      buildAnovaRowIndep('Block', dfBlk, ssBlk, mse, dfErr),
      buildAnovaRowIndep('Treatment', dfTrt, ssTrt, mse, dfErr),
      buildAnovaRowIndep('Error', dfErr, ssErr, mse, dfErr),
      buildAnovaRowIndep('Total', n - 1, ssTotal, mse, dfErr),
    ],
    grandMean,
    mse,
    dfError: dfErr,
    cv: (Math.sqrt(mse) / grandMean) * 100,
    means: [...byTrt.entries()].map(([trt, vals]) => ({ trt, mean: mean(vals), n: vals.length })),
  };
}

/** ANOVA Faktorial 2 Faktor RAK (A x B x Kelompok) via FK = G^2 / N. */
export function anovaFactorial2RcbdIndep(data, orders) {
  const [levelsA, levelsB] = orders;
  const a = levelsA.length;
  const b = levelsB.length;
  const byBlk = new Map();
  const byA = new Map(levelsA.map((l) => [l, []]));
  const byB = new Map(levelsB.map((l) => [l, []]));
  const byAB = new Map();
  for (const d of data) {
    const [la, lb] = d.levels;
    if (!byBlk.has(d.block)) byBlk.set(d.block, []);
    byBlk.get(d.block).push(d.value);
    byA.get(la).push(d.value);
    byB.get(lb).push(d.value);
    const key = `${la}|${lb}`;
    if (!byAB.has(key)) byAB.set(key, []);
    byAB.get(key).push(d.value);
  }
  const r = byBlk.size;
  const n = data.length;
  const G = sum(data.map((d) => d.value));
  const fk = (G * G) / n;
  const ssTotal = sum(data.map((d) => sq(d.value))) - fk;
  const ssBlk = groupSumSq([...byBlk.values()]) - fk;
  const ssCells = groupSumSq([...byAB.values()]) - fk;
  const ssA = groupSumSq([...byA.values()]) - fk;
  const ssB = groupSumSq([...byB.values()]) - fk;
  const ssAB = ssCells - ssA - ssB;
  const ssErr = ssTotal - ssBlk - ssCells;
  const dfErr = (a * b - 1) * (r - 1);
  const mse = ssErr / dfErr;
  const grandMean = G / n;
  return {
    rows: [
      buildAnovaRowIndep('Block', r - 1, ssBlk, mse, dfErr),
      buildAnovaRowIndep('A', a - 1, ssA, mse, dfErr),
      buildAnovaRowIndep('B', b - 1, ssB, mse, dfErr),
      buildAnovaRowIndep('AxB', (a - 1) * (b - 1), ssAB, mse, dfErr),
      buildAnovaRowIndep('Error', dfErr, ssErr, mse, dfErr),
      buildAnovaRowIndep('Total', n - 1, ssTotal, mse, dfErr),
    ],
    grandMean,
    mse,
    dfError: dfErr,
    cv: (Math.sqrt(mse) / grandMean) * 100,
    reps: r,
  };
}

function postHocIndep(means, mse, dfErr, reps, test, alpha = 0.05) {
  const sorted = [...means].sort((a, b) => b.mean - a.mean);
  const k = sorted.length;
  const se = Math.sqrt(mse / reps);
  const ranges = [];
  for (let p = 2; p <= k; p++) {
    if (test === 'lsd') ranges.push(tCriticalIndep(alpha, dfErr) * Math.SQRT2 * se);
    else if (test === 'tukey') ranges.push(qtukeyIndep(1 - alpha, k, dfErr) * se);
    else ranges.push(qtukeyIndep(Math.pow(1 - alpha, p - 1), p, dfErr) * se);
  }
  const letters = compactLettersIndep(sorted.map((x) => x.mean), ranges);
  return {
    criticalRanges: ranges,
    ranked: sorted.map((x, i) => ({ trt: x.trt, mean: x.mean, letters: letters[i] })),
  };
}

function compactLettersIndep(sortedMeans, ranges) {
  const k = sortedMeans.length;
  const groups = [];
  for (let i = 0; i < k; i++) {
    let j = i;
    while (j + 1 < k && sortedMeans[i] - sortedMeans[j + 1] < ranges[j - i]) j++;
    if (groups.length === 0 || j > groups[groups.length - 1][1]) groups.push([i, j]);
  }
  const out = Array(k).fill('');
  const alpha = 'abcdefghijklmnopqrstuvwxyz';
  groups.forEach(([s, e], g) => {
    const ch = g < 26 ? alpha[g] : `${alpha[g % 26]}${Math.floor(g / 26)}`;
    for (let i = s; i <= e; i++) out[i] += ch;
  });
  return out;
}

/** Shapiro-Wilk Royston (1992/1995) AS R94 independen untuk n >= 6. */
export function shapiroWilkIndep(values) {
  const n = values.length;
  const x = [...values].sort((a, b) => a - b);
  const mVal = mean(x);
  const ss = sum(x.map((v) => sq(v - mVal)));
  const m = Array.from({ length: n }, (_, i) => normQuantileIndep((i + 1 - 0.375) / (n + 0.25)));
  const summ2 = sum(m.map(sq));
  const ssumm2 = Math.sqrt(summ2);
  const u = 1 / Math.sqrt(n);
  const poly = (c, z) => c.reduceRight((acc, coef) => acc * z + coef, 0);
  const an = -m[0] / ssumm2 + poly([0, 0.221157, -0.147981, -2.071190, 4.434685, -2.706056], u);
  const an1 = -m[1] / ssumm2 + poly([0, 0.042981, -0.293762, -1.752461, 5.682633, -3.582633], u);
  const phi = (summ2 - 2 * sq(m[0]) - 2 * sq(m[1])) / (1 - 2 * sq(an) - 2 * sq(an1));
  const r = Math.sqrt(phi);
  const a = Array(n).fill(0);
  for (let i = 2; i < n - 2; i++) a[i] = m[i] / r;
  a[0] = -an;
  a[1] = -an1;
  a[n - 1] = an;
  a[n - 2] = an1;
  const num = sum(x.map((v, i) => a[i] * v));
  const w = Math.min(1, sq(num) / ss);
  let z;
  if (n <= 11) {
    const gamma = 0.459 * n - 2.273;
    const mu = 0.5440 - 0.39978 * n + 0.025054 * n * n - 0.0006714 * n * n * n;
    const sigma = Math.exp(1.3822 - 0.77857 * n + 0.062767 * n * n - 0.0020322 * n * n * n);
    z = (-Math.log(gamma - Math.log(1 - w)) - mu) / sigma;
  } else {
    const ln = Math.log(n);
    const mu = 0.0038915 * ln ** 3 - 0.083751 * ln ** 2 - 0.31082 * ln - 1.5861;
    const sigma = Math.exp(0.0030302 * ln ** 2 - 0.082676 * ln - 0.4803);
    z = (Math.log(1 - w) - mu) / sigma;
  }
  return { w, p: Math.min(1, Math.max(0, 1 - normCdfIndep(z))), n };
}

function checkRcbdIndep(data) {
  const anova = anovaRcbdIndep(data);
  const trtMean = new Map(anova.means.map((m) => [m.trt, m.mean]));
  const byBlk = new Map();
  for (const d of data) {
    if (!byBlk.has(d.block)) byBlk.set(d.block, []);
    byBlk.get(d.block).push(d.value);
  }
  const blkMean = new Map([...byBlk.entries()].map(([b, vs]) => [b, mean(vs)]));
  const t = trtMean.size;
  const b = blkMean.size;
  const h = 1 / t + 1 / b - 1 / (t * b);
  const residuals = [];
  const maxAbsStud = data.reduce((mx, d) => {
    const fitted = trtMean.get(d.trt) + blkMean.get(d.block) - anova.grandMean;
    const e = d.value - fitted;
    residuals.push(e);
    const r = e / Math.sqrt(anova.mse * (1 - h));
    const stud = Math.abs(r * Math.sqrt((anova.dfError - 1) / (anova.dfError - r * r)));
    return Math.max(mx, stud);
  }, 0);
  return { normality: shapiroWilkIndep(residuals), maxAbsStud };
}

// ---------------------------------------------------------------------------
// 3. Definisi 3 Studi Uji Agronomi + Tabel Referensi Terpublikasi
// ---------------------------------------------------------------------------

export function loadCore() {
  require(join(site, 'app/core.js'));
  const version = JSON.parse(readFileSync(join(site, 'app/core-version.json'), 'utf8'));
  return { core: globalThis.RancobCore, version };
}

function rowsFromMatrix(treatments, matrix, factorial = false) {
  const data = [];
  let id = 1;
  const reps = matrix[0].length;
  for (let b = 0; b < reps; b++) {
    for (let i = 0; i < treatments.length; i++) {
      const item = treatments[i];
      if (factorial) {
        data.push({
          id: String(id++),
          trt: item.join(''),
          levels: item,
          block: b + 1,
          value: matrix[i][b],
        });
      } else {
        data.push({
          id: String(id++),
          trt: item,
          block: b + 1,
          value: matrix[i][b],
        });
      }
    }
  }
  return data;
}

export async function buildCases(core) {
  const M = await import(pathToFileURL(join(site, 'app/js/model.js')).href);
  const ex = M.makeExample(core, 'id');
  const exSid = ex.sessions[0].id;
  const exPid = ex.parameters[0].id;
  const exPlots = M.plotValues(ex, exSid, exPid);

  // Susun matriks berurutan N0..N3 x K1..K4 untuk tampilan tabel, tapi pakai exPlots persis dari makeExample.
  const exTreatments = ['N0', 'N1', 'N2', 'N3'];
  const exDescriptions = {
    N0: 'Tanpa N (kontrol)',
    N1: '60 kg N/ha',
    N2: '120 kg N/ha',
    N3: '180 kg N/ha',
  };

  const case1 = {
    id: 'kasus-1',
    kind: 'single',
    title: 'Kasus 01 · RAK 1 Faktor (Contoh Bawaan Rancob Web)',
    subtitle: 'Dosis nitrogen pada padi — Tinggi tanaman 14 HST (cm), 4 perlakuan × 4 kelompok (seed denah #4242)',
    unit: 'cm',
    treatments: exTreatments,
    descriptions: exDescriptions,
    reps: 4,
    data: exPlots,
    seed: ex.seed,
    note: 'Dataset ini identik dengan tombol “Coba dengan contoh” di Rancob Web (app/). Anda dapat membukanya di browser dan membandingkan tiap angka.',
  };

  const f2Levels = [['N0', 'N1', 'N2'], ['V1', 'V2']];
  const f2Combos = [['N0', 'V1'], ['N0', 'V2'], ['N1', 'V1'], ['N1', 'V2'], ['N2', 'V1'], ['N2', 'V2']];
  const f2Matrix = [
    [4.01, 4.51, 3.95, 4.13],
    [4.41, 4.39, 3.93, 4.27],
    [5.39, 5.99, 4.95, 5.47],
    [6.06, 6.18, 5.41, 6.15],
    [5.53, 6.03, 5.23, 5.81],
    [7.20, 7.42, 6.85, 7.13],
  ];
  const case2 = {
    id: 'kasus-2',
    kind: 'factorial',
    title: 'Kasus 02 · Faktorial 2 Faktor RAK (Interaksi Nyata)',
    subtitle: 'Dosis Nitrogen (N0, N1, N2) × Varietas Padi (V1, V2) — Hasil gabah kering giling (t/ha), 4 kelompok',
    unit: 't/ha',
    factorNames: ['Dosis N', 'Varietas'],
    orders: f2Levels,
    combos: f2Combos,
    descriptions: {
      N0: '0 kg N/ha',
      N1: '100 kg N/ha',
      N2: '200 kg N/ha',
      V1: 'Varietas Standar',
      V2: 'Varietas Responsif N',
    },
    reps: 4,
    data: rowsFromMatrix(f2Combos, f2Matrix, true),
    note: 'V1 mulai melandai setelah N1 (5,45 vs 5,65 t/ha tidak berbeda nyata), sedangkan V2 terus naik tajam sampai N2 (7,15 t/ha) — menimbulkan interaksi N × V sangat nyata (p < 0,001).',
  };

  const c3Trts = ['P1', 'P2', 'P3', 'P4', 'P5'];
  const c3Matrix = [
    [4.95, 5.75, 4.55, 5.55],
    [6.23, 6.38, 5.63, 6.64],
    [5.99, 6.99, 5.89, 6.69],
    [6.40, 7.05, 5.75, 7.00],
    [7.13, 7.43, 6.43, 6.93],
  ];
  const case3 = {
    id: 'kasus-3',
    kind: 'single',
    title: 'Kasus 03 · RAK 5 Perlakuan × 4 Kelompok (Kalibrasi Harter 1960 & Beda BNT/DMRT/BNJ)',
    subtitle: 'Uji 5 formulasi pemupukan jagung pipilan kering (t/ha) dengan db perlakuan = 4 dan db galat = 12',
    unit: 't/ha',
    treatments: c3Trts,
    descriptions: {
      P1: 'Kontrol tanpa pupuk',
      P2: 'Formulasi dosis 50%',
      P3: 'Formulasi dosis 75%',
      P4: 'Formulasi rekomendasi 100%',
      P5: 'Formulasi 100% + hayati',
    },
    reps: 4,
    data: rowsFromMatrix(c3Trts, c3Matrix, false),
    note: 'Pada db galat = 12 dan 5 perlakuan, nilai kritis uji lanjut menguji langsung tabel Harter (1960) p = 2..5, t(0,05; 12), dan F(4, 12), sekaligus memperlihatkan bagaimana BNT, DMRT, dan BNJ memisahkan rata-rata berdekatan secara berbeda.',
  };

  return [case1, case2, case3];
}

// Tabel referensi terpublikasi yang diverifikasi langsung lewat app/core.js:
// - Harter (1960) Critical Values for Duncan's New Multiple Range Test (Biometrics 16:671-685)
// - Tabel distribusi F dan t (Snedecor & Cochran; Gomez & Gomez, 1984)
const HARTER_1960_DF12_05 = [
  { p: 2, ref: 3.082 },
  { p: 3, ref: 3.225 },
  { p: 4, ref: 3.313 },
  { p: 5, ref: 3.370 },
];

// ---------------------------------------------------------------------------
// 4. Jalankan app/core.js dan verifikasi silang terhadap persamaan independen
// ---------------------------------------------------------------------------

export function verifyAll(core, cases) {
  const stats = {
    checks: 0,
    maxAnovaDiff: 0,
    maxPvalDiff: 0,
    maxCritDiff: 0,
    maxSwDiff: 0,
    maxTukeyQuadratureDiff: 0,
  };
  const assertClose = (a, b, tol, label, bucket) => {
    stats.checks++;
    const diff = Math.abs(a - b);
    if (!Number.isFinite(diff) || diff > tol) {
      throw new Error(`${label}: core=${a} vs indep=${b} (diff=${diff}, tol=${tol})`);
    }
    if (bucket) stats[bucket] = Math.max(stats[bucket], diff);
  };
  const assertEq = (a, b, label) => {
    stats.checks++;
    if (a !== b) throw new Error(`${label}: core=${JSON.stringify(a)} vs indep=${JSON.stringify(b)}`);
  };

  const results = cases.map((c) => {
    const check = JSON.parse(core.check(JSON.stringify({ rcbd: true, data: c.data })));
    const indepChk = checkRcbdIndep(c.data);
    assertEq(check.outliers.length, 0, `${c.id}.outliers`);
    assertClose(check.normality.w, indepChk.normality.w, 1e-6, `${c.id}.sw.w`, 'maxSwDiff');
    assertClose(check.normality.p, indepChk.normality.p, 1e-6, `${c.id}.sw.p`, 'maxSwDiff');

    const byTest = {};
    for (const test of ['lsd', 'dmrt', 'tukey']) {
      const res = JSON.parse(
        core.analyze(
          JSON.stringify({
            rcbd: true,
            factorial: c.kind === 'factorial',
            orders: c.orders,
            data: c.data,
            test,
            alpha: 0.05,
          }),
        ),
      );
      byTest[test] = res;
    }

    const base = byTest.dmrt;
    const indepAnova =
      c.kind === 'factorial'
        ? anovaFactorial2RcbdIndep(c.data, c.orders)
        : anovaRcbdIndep(c.data);

    assertClose(base.grandMean, indepAnova.grandMean, 1e-9, `${c.id}.grandMean`, 'maxAnovaDiff');
    assertClose(base.mse, indepAnova.mse, 1e-9, `${c.id}.mse`, 'maxAnovaDiff');
    assertClose(base.cv, indepAnova.cv, 1e-8, `${c.id}.cv`, 'maxAnovaDiff');
    assertEq(base.dfError, indepAnova.dfError, `${c.id}.dfError`);

    for (let i = 0; i < base.rows.length; i++) {
      const cr = base.rows[i];
      const ir = indepAnova.rows[i];
      assertEq(cr.source, ir.source, `${c.id}.row[${i}].source`);
      assertEq(cr.df, ir.df, `${c.id}.row[${i}].df`);
      assertClose(cr.ss, ir.ss, 1e-8, `${c.id}.row[${i}].ss`, 'maxAnovaDiff');
      if (ir.ms !== null) assertClose(cr.ms, ir.ms, 1e-8, `${c.id}.row[${i}].ms`, 'maxAnovaDiff');
      if (ir.f !== null) {
        assertClose(cr.f, ir.f, 1e-7, `${c.id}.row[${i}].f`, 'maxAnovaDiff');
        assertClose(cr.p, ir.p, 1e-8, `${c.id}.row[${i}].p`, 'maxPvalDiff');
        assertClose(cr.fCrit05, ir.fCrit05, 1e-6, `${c.id}.row[${i}].fCrit05`, 'maxCritDiff');
        assertClose(cr.fCrit01, ir.fCrit01, 1e-6, `${c.id}.row[${i}].fCrit01`, 'maxCritDiff');
        assertEq(cr.sig, ir.sig, `${c.id}.row[${i}].sig`);
      }
    }

    if (c.kind === 'single') {
      for (const test of ['lsd', 'dmrt', 'tukey']) {
        const ph = byTest[test].postHoc;
        const indepPh = postHocIndep(indepAnova.means, indepAnova.mse, indepAnova.dfError, c.reps, test, 0.05);
        for (let i = 0; i < ph.criticalRanges.length; i++) {
          assertClose(ph.criticalRanges[i], indepPh.criticalRanges[i], 2e-5, `${c.id}.${test}.range[${i}]`, 'maxTukeyQuadratureDiff');
        }
        for (let i = 0; i < ph.ranked.length; i++) {
          assertEq(ph.ranked[i].trt, indepPh.ranked[i].trt, `${c.id}.${test}.rank[${i}].trt`);
          assertClose(ph.ranked[i].mean, indepPh.ranked[i].mean, 1e-9, `${c.id}.${test}.rank[${i}].mean`, 'maxAnovaDiff');
          assertEq(ph.ranked[i].letters, indepPh.ranked[i].letters, `${c.id}.${test}.rank[${i}].letters`);
        }
      }
    } else {
      // Verifikasi efek utama dan tabel dua arah AxB untuk ketiga uji lanjut
      for (const test of ['lsd', 'dmrt', 'tukey']) {
        const res = byTest[test];
        for (const fIdx of [0, 1]) {
          const mRes = res.main[fIdx];
          const lvls = c.orders[fIdx];
          const otherCount = c.orders[1 - fIdx].length;
          const mMeans = lvls.map((lvl) => ({
            trt: lvl,
            mean: mean(c.data.filter((d) => d.levels[fIdx] === lvl).map((d) => d.value)),
          }));
          const indepM = postHocIndep(mMeans, indepAnova.mse, indepAnova.dfError, c.reps * otherCount, test, 0.05);
          mRes.criticalRanges.forEach((cr, i) =>
            assertClose(cr, indepM.criticalRanges[i], 2e-5, `${c.id}.${test}.main[${fIdx}].range[${i}]`, 'maxTukeyQuadratureDiff'));
          mRes.ranked.forEach((rm, i) => {
            assertEq(rm.trt, indepM.ranked[i].trt, `${c.id}.${test}.main[${fIdx}].trt`);
            assertEq(rm.letters, indepM.ranked[i].letters, `${c.id}.${test}.main[${fIdx}].letters`);
          });
        }
        const tb = res.tables.AxB[0];
        // Kolom tetap V_j -> huruf kecil membandingkan baris N
        for (let j = 0; j < tb.cols.length; j++) {
          const colMeans = tb.rows.map((rowLvl, i) => ({ trt: rowLvl, mean: tb.means[i][j] }));
          const indepCol = postHocIndep(colMeans, indepAnova.mse, indepAnova.dfError, c.reps, test, 0.05);
          const mapLower = Object.fromEntries(indepCol.ranked.map((x) => [x.trt, x.letters]));
          tb.rows.forEach((rowLvl, i) =>
            assertEq(tb.lower[i][j], mapLower[rowLvl], `${c.id}.${test}.lower[${rowLvl},${tb.cols[j]}]`));
        }
        // Baris tetap N_i -> HURUF BESAR membandingkan kolom V
        for (let i = 0; i < tb.rows.length; i++) {
          const rowMeans = tb.cols.map((colLvl, j) => ({ trt: colLvl, mean: tb.means[i][j] }));
          const indepRow = postHocIndep(rowMeans, indepAnova.mse, indepAnova.dfError, c.reps, test, 0.05);
          const mapUpper = Object.fromEntries(indepRow.ranked.map((x) => [x.trt, x.letters.toUpperCase()]));
          tb.cols.forEach((colLvl, j) =>
            assertEq(tb.upper[i][j], mapUpper[colLvl], `${c.id}.${test}.upper[${tb.rows[i]},${colLvl}]`));
        }
      }
    }

    return { spec: c, check, indepChk, byTest, indepAnova };
  });

  // Verifikasi tabel referensi baku langsung melalui angka dari app/core.js (Kasus 1, 2, 3)
  const r1 = results[0];
  const r2 = results[1];
  const r3 = results[2];
  const se1 = Math.sqrt(r1.byTest.dmrt.mse / 4);
  const se2 = Math.sqrt(r2.byTest.dmrt.mse / 4);
  const se3 = Math.sqrt(r3.byTest.dmrt.mse / 4);
  const rowOf = (r, src) => r.byTest.dmrt.rows.find((x) => x.source === src);

  const refRows = [
    ...HARTER_1960_DF12_05.map(({ p, ref }) => {
      const coreVal = r3.byTest.dmrt.postHoc.criticalRanges[p - 2] / se3;
      const indepVal = qtukeyIndep(Math.pow(0.95, p - 1), p, 12);
      assertClose(coreVal, ref, 0.001, `Harter1960 p=${p}`, 'maxCritDiff');
      assertClose(coreVal, indepVal, 5e-5, `HarterQuad p=${p}`, 'maxTukeyQuadratureDiff');
      return {
        label: `Duncan SSR (Harter, 1960) · α = 0,05, db = 12, p = ${p}`,
        source: 'Harter (1960), Biometrics 16',
        ref,
        coreVal,
        indepVal,
      };
    }),
    {
      label: 'Tukey q (BNJ) · α = 0,05, k = 5, db = 12',
      source: 'Tabel Studentized Range (Gomez & Gomez, 1984)',
      ref: 4.508,
      coreVal: r3.byTest.tukey.postHoc.criticalRanges[0] / se3,
      indepVal: qtukeyIndep(0.95, 5, 12),
    },
    {
      label: 'Tukey q (BNJ) · α = 0,05, k = 4, db = 9',
      source: 'Tabel Studentized Range (Gomez & Gomez, 1984)',
      ref: 4.415,
      coreVal: r1.byTest.tukey.postHoc.criticalRanges[0] / se1,
      indepVal: qtukeyIndep(0.95, 4, 9),
    },
    {
      label: 'Student t dua arah (BNT) · α = 0,05, db = 12',
      source: 'Tabel Distribusi t (Gomez & Gomez, 1984)',
      ref: 2.179,
      coreVal: r3.byTest.lsd.postHoc.criticalRanges[0] / (Math.SQRT2 * se3),
      indepVal: tCriticalIndep(0.05, 12),
    },
    {
      label: 'Student t dua arah (BNT) · α = 0,05, db = 9',
      source: 'Tabel Distribusi t (Gomez & Gomez, 1984)',
      ref: 2.262,
      coreVal: r1.byTest.lsd.postHoc.criticalRanges[0] / (Math.SQRT2 * se1),
      indepVal: tCriticalIndep(0.05, 9),
    },
    {
      label: 'F-tabel α = 0,05 · db₁ = 4, db₂ = 12',
      source: 'Tabel Distribusi F (Gomez & Gomez, 1984)',
      ref: 3.259,
      coreVal: rowOf(r3, 'Treatment').fCrit05,
      indepVal: fCriticalIndep(0.05, 4, 12),
    },
    {
      label: 'F-tabel α = 0,01 · db₁ = 4, db₂ = 12',
      source: 'Tabel Distribusi F (Gomez & Gomez, 1984)',
      ref: 5.412,
      coreVal: rowOf(r3, 'Treatment').fCrit01,
      indepVal: fCriticalIndep(0.01, 4, 12),
    },
    {
      label: 'F-tabel α = 0,05 · db₁ = 3, db₂ = 9',
      source: 'Tabel Distribusi F (Gomez & Gomez, 1984)',
      ref: 3.863,
      coreVal: rowOf(r1, 'Treatment').fCrit05,
      indepVal: fCriticalIndep(0.05, 3, 9),
    },
    {
      label: 'F-tabel α = 0,01 · db₁ = 2, db₂ = 15',
      source: 'Tabel Distribusi F (Gomez & Gomez, 1984)',
      ref: 6.359,
      coreVal: rowOf(r2, 'AxB').fCrit01,
      indepVal: fCriticalIndep(0.01, 2, 15),
    },
    {
      label: 'Tukey q pada sel faktorial · α = 0,05, k = 3, db = 15',
      source: 'Tabel Studentized Range (Gomez & Gomez, 1984)',
      ref: 3.673,
      coreVal: r2.byTest.tukey.main[0].criticalRanges[0] / Math.sqrt(r2.byTest.dmrt.mse / 8),
      indepVal: qtukeyIndep(0.95, 3, 15),
    },
  ];
  for (const row of refRows) {
    assertClose(row.coreVal, row.ref, 0.001, `Ref ${row.label}`, 'maxCritDiff');
    assertClose(row.coreVal, row.indepVal, 5e-5, `RefQuad ${row.label}`, 'maxTukeyQuadratureDiff');
  }
  // Juga cek SE faktorial 4 ulangan untuk sanity check
  if (!(se2 > 0)) throw new Error('Invalid SE2');

  return { results, refRows, stats };
}

// ---------------------------------------------------------------------------
// 5. Render blok HTML & skrip R siap salin untuk validasi.html
// ---------------------------------------------------------------------------

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function fmtId(v, d = 3) {
  if (v === null || v === undefined) return '–';
  return Number(v).toFixed(d).replace('.', ',');
}

function fmtSciId(v, d = 2) {
  return Number(v).toExponential(d).replace('.', ',');
}

function fmtP(p) {
  if (p === null || p === undefined) return '–';
  if (p < 0.0001) return esc(fmtSciId(p, 2));
  return fmtId(p, 4);
}

function fmtSig(sig) {
  if (sig === '**') return '<span class="sig-badge strong">** (p &lt; 0,01)</span>';
  if (sig === '*') return '<span class="sig-badge">* (p &lt; 0,05)</span>';
  if (sig === 'ns') return '<span class="muted">tn</span>';
  return '';
}

const SOURCE_ID = {
  Block: 'Kelompok',
  Treatment: 'Perlakuan',
  Error: 'Galat',
  Total: 'Total',
};

function sourceLabel(src, factorNames) {
  if (src in SOURCE_ID) return SOURCE_ID[src];
  if (src === 'A') return `Faktor A (${factorNames[0]})`;
  if (src === 'B') return `Faktor B (${factorNames[1]})`;
  if (src === 'AxB') return `Interaksi A × B`;
  return src;
}

function wrapTable(headers, rowsHtml) {
  const ths = headers
    .map((h) => (typeof h === 'string' ? `<th scope="col">${h}</th>` : `<th scope="col" class="num">${h.num}</th>`))
    .join('');
  return [
    '<div class="table-scroll">',
    '  <table class="val-table">',
    `    <thead><tr>${ths}</tr></thead>`,
    '    <tbody>',
    rowsHtml,
    '    </tbody>',
    '  </table>',
    '</div>',
  ].join('\n');
}

function renderAnovaTable(res, unit, factorNames = []) {
  const rowsHtml = res.rows
    .map((r) => {
      const hi = r.sig.startsWith('*') ? ' class="hi"' : r.source === 'Total' ? ' class="total-row"' : '';
      return [
        `      <tr${hi}>`,
        `        <th scope="row">${esc(sourceLabel(r.source, factorNames))}</th>`,
        `        <td class="num">${r.df}</td>`,
        `        <td class="num">${fmtId(r.ss, 4)}</td>`,
        `        <td class="num">${r.ms === null ? '–' : fmtId(r.ms, 4)}</td>`,
        `        <td class="num">${r.f === null ? '–' : `${fmtId(r.f, 3)} ${fmtSig(r.sig)}`}</td>`,
        `        <td class="num">${r.fCrit05 === null ? '–' : fmtId(r.fCrit05, 3)}</td>`,
        `        <td class="num">${r.fCrit01 === null ? '–' : fmtId(r.fCrit01, 3)}</td>`,
        `        <td class="num">${fmtP(r.p)}</td>`,
        `      </tr>`,
      ].join('\n');
    })
    .join('\n');

  const table = wrapTable(
    [
      'Sumber Keragaman',
      { num: 'db' },
      { num: 'JK' },
      { num: 'KT' },
      { num: 'F-hitung' },
      { num: 'F 5%' },
      { num: 'F 1%' },
      { num: 'p-value' },
    ],
    rowsHtml,
  );
  return `${table}\n<p class="stat-foot">Rata-rata umum = <strong>${fmtId(res.grandMean, 3)} ${esc(unit)}</strong> · Koefisien Keragaman (KK) = <strong>${fmtId(res.cv, 2)}%</strong> · Uji F: ** sangat nyata (p &lt; 0,01), * nyata (p &lt; 0,05), tn tidak nyata.</p>`;
}

function renderCheckStrip(check, indepChk, unit) {
  const sw = check.normality;
  const maxStud = Math.max(...check.points.map((p) => Math.abs(p.studentized)));
  const swDelta = Math.abs(sw.w - indepChk.normality.w);
  return [
    '<div class="diag-strip">',
    `  <div><span class="diag-k">Normalitas Sisaan (Shapiro-Wilk)</span><strong>W = ${fmtId(sw.w, 4)} · p = ${fmtId(sw.p, 4)}</strong><span class="diag-sub">${sw.p >= 0.05 ? 'Normal (p ≥ 0,05)' : 'Tidak normal'} · ΔW = ${fmtSciId(swDelta, 1)}</span></div>`,
    `  <div><span class="diag-k">Cek Pencilan (|t<sub>i</sub>| &gt; 3,0)</span><strong>${check.outliers.length} pencilan terdeteksi</strong><span class="diag-sub">Maks |residu terstudentkan| = ${fmtId(maxStud, 2)} (${esc(unit)})</span></div>`,
    `  <div><span class="diag-k">Status Verifikasi</span><strong>Identik (Δ &lt; 10<sup>−4</sup>)</strong><span class="diag-sub">Cocok antara <code>app/core.js</code> &amp; hitung independen</span></div>`,
    '</div>',
  ].join('\n');
}

function renderRawDataTable(firstCol, spec, rowSpecs) {
  const map = new Map(spec.data.map((d) => [`${d.trt}|${d.block}`, d.value]));
  const blocks = Array.from({ length: spec.reps }, (_, i) => i + 1);
  const rowsHtml = rowSpecs
    .map(({ trt, labelHtml }) => {
      const vals = blocks.map((b) => map.get(`${trt}|${b}`));
      return `      <tr><th scope="row">${labelHtml}</th>${vals.map((v) => `<td class="num">${fmtId(v, 2)}</td>`).join('')}<td class="num strong-cell">${fmtId(mean(vals), 3)}</td></tr>`;
    })
    .join('\n');
  return wrapTable(
    [firstCol, ...blocks.map((b) => ({ num: `Kel. ${b}` })), { num: `Rata-rata (${esc(spec.unit)})` }],
    rowsHtml,
  );
}

function renderSingleRawTable(spec) {
  return renderRawDataTable(
    'Perlakuan',
    spec,
    spec.treatments.map((t) => ({
      trt: t,
      labelHtml: `<strong>${esc(t)}</strong> <span class="muted small">${esc(spec.descriptions[t] ?? '')}</span>`,
    })),
  );
}

function renderSinglePostHocTable(spec, byTest) {
  const rankOrder = byTest.dmrt.postHoc.ranked.map((r) => r.trt);
  const lookup = (test) => Object.fromEntries(byTest[test].postHoc.ranked.map((r) => [r.trt, r]));
  const lsdMap = lookup('lsd');
  const dmrtMap = lookup('dmrt');
  const tukeyMap = lookup('tukey');

  const body = rankOrder
    .map((trt) => {
      const m = dmrtMap[trt].mean;
      return [
        '      <tr>',
        `        <th scope="row"><strong>${esc(trt)}</strong> <span class="muted small">${esc(spec.descriptions[trt] ?? '')}</span></th>`,
        `        <td class="num">${fmtId(m, 3)}</td>`,
        `        <td class="letters-cell">${esc(lsdMap[trt].letters)}</td>`,
        `        <td class="letters-cell">${esc(dmrtMap[trt].letters)}</td>`,
        `        <td class="letters-cell">${esc(tukeyMap[trt].letters)}</td>`,
        '      </tr>',
      ].join('\n');
    })
    .join('\n');

  const rLsd = byTest.lsd.postHoc.criticalRanges[0];
  const rTukey = byTest.tukey.postHoc.criticalRanges[0];
  const rDmrt = byTest.dmrt.postHoc.criticalRanges.map((x, i) => `R<sub>${i + 2}</sub> = ${fmtId(x, 4)}`).join(' · ');
  const table = wrapTable(
    ['Perlakuan', { num: `Rata-rata (${esc(spec.unit)})` }, 'BNT 5% (LSD)', 'DMRT 5% (Duncan)', 'BNJ 5% (Tukey)'],
    body,
  );
  return `${table}\n<p class="stat-foot">Nilai kritis α = 0,05: <strong>BNT = ${fmtId(rLsd, 4)} ${esc(spec.unit)}</strong> · <strong>BNJ = ${fmtId(rTukey, 4)} ${esc(spec.unit)}</strong> · <strong>DMRT</strong>: ${rDmrt} ${esc(spec.unit)}. Angka pada kolom yang diikuti huruf yang sama tidak berbeda nyata.</p>`;
}

function renderSingleRScript(spec) {
  const ordered = [];
  for (let b = 1; b <= spec.reps; b++) {
    for (const t of spec.treatments) {
      ordered.push(spec.data.find((d) => d.trt === t && d.block === b));
    }
  }
  return [
    `<div class="r-block">`,
    `  <div class="r-head"><span>Skrip verifikasi R — ${esc(spec.title)}</span><button type="button" class="copy-r-btn" data-copy-target="r-${spec.id}">Salin skrip R</button></div>`,
    `  <pre id="r-${spec.id}"><code># Jalankan di R (memerlukan paket CRAN: agricolae)
df &lt;- data.frame(
  kelompok  = factor(c(${ordered.map((d) => d.block).join(', ')})),
  perlakuan = factor(c(${ordered.map((d) => `"${d.trt}"`).join(', ')}), levels = c(${spec.treatments.map((t) => `"${t}"`).join(', ')})),
  nilai     = c(${ordered.map((d) => d.value).join(', ')})
)

model &lt;- aov(nilai ~ kelompok + perlakuan, data = df)
summary(model)
s &lt;- summary(model)[[1]]
kt_galat &lt;- s["Residuals", "Mean Sq"]
kk &lt;- sqrt(kt_galat) / mean(df$nilai) * 100
cat(sprintf("Rata-rata = %.3f | KK = %.2f%%\\n", mean(df$nilai), kk))

shapiro.test(residuals(model))

library(agricolae)
LSD.test(model, "perlakuan", alpha = 0.05, console = TRUE)
duncan.test(model, "perlakuan", alpha = 0.05, console = TRUE)
HSD.test(model, "perlakuan", alpha = 0.05, console = TRUE)</code></pre>`,
    `</div>`,
  ].join('\n');
}

function renderFactorialRawTable(spec) {
  return renderRawDataTable(
    'Kombinasi (N × V)',
    spec,
    spec.combos.map(([a, b]) => ({
      trt: `${a}${b}`,
      labelHtml: `<strong>${esc(a)} × ${esc(b)}</strong> <span class="muted small">(${esc(spec.descriptions[a])}, ${esc(spec.descriptions[b])})</span>`,
    })),
  );
}

function renderFactorialTwoWay(spec, byTest) {
  const dmrtTb = byTest.dmrt.tables.AxB[0];
  const rLsd = byTest.lsd.tables.AxB[0];
  const rTukey = byTest.tukey.tables.AxB[0];
  const sameLetters =
    JSON.stringify(dmrtTb.lower) === JSON.stringify(rLsd.lower) &&
    JSON.stringify(dmrtTb.lower) === JSON.stringify(rTukey.lower) &&
    JSON.stringify(dmrtTb.upper) === JSON.stringify(rLsd.upper) &&
    JSON.stringify(dmrtTb.upper) === JSON.stringify(rTukey.upper);

  const rowsHtml = dmrtTb.rows
    .map((rLvl, i) => {
      const cells = dmrtTb.cols
        .map((_, j) => `<td class="num">${fmtId(dmrtTb.means[i][j], 2)} <span class="lc">${esc(dmrtTb.lower[i][j])}</span><span class="uc">${esc(dmrtTb.upper[i][j])}</span></td>`)
        .join('');
      return `      <tr><th scope="row"><strong>${esc(rLvl)}</strong> <span class="muted small">${esc(spec.descriptions[rLvl])}</span></th>${cells}<td class="num muted">${fmtId(dmrtTb.rowMeans[i], 3)}</td></tr>`;
    })
    .join('\n');

  const colMeansHtml = dmrtTb.colMeans.map((m) => `<td class="num muted">${fmtId(m, 3)}</td>`).join('');
  const mse = byTest.dmrt.mse;
  const seCell = Math.sqrt(mse / spec.reps);
  const seN = Math.sqrt(mse / (spec.reps * dmrtTb.cols.length));
  const seV = Math.sqrt(mse / (spec.reps * dmrtTb.rows.length));
  const lsdSel = byTest.lsd.main[0].criticalRanges[0] * Math.SQRT2;
  const dmrtR2 = byTest.dmrt.main[0].criticalRanges[0] * Math.SQRT2;
  const dmrtR3 = byTest.dmrt.main[0].criticalRanges[1] * Math.SQRT2;
  const tukeySelN = byTest.tukey.main[0].criticalRanges[0] * Math.SQRT2;
  const tukeySelV = byTest.tukey.main[1].criticalRanges[0] * Math.sqrt(3);
  const critLine = `Selisih kritis sel α = 0,05 (db = 15, SE<sub>sel</sub> = ${fmtId(seCell, 4)}): BNT = ${fmtId(lsdSel, 4)} · DMRT<sub>N</sub> (R<sub>2</sub> = ${fmtId(dmrtR2, 4)}, R<sub>3</sub> = ${fmtId(dmrtR3, 4)}) · BNJ<sub>N (k=3)</sub> = ${fmtId(tukeySelN, 4)} · BNJ<sub>V (k=2)</sub> = ${fmtId(tukeySelV, 4)} ${esc(spec.unit)}.`;
  const mainN = byTest.dmrt.main[0].ranked.map((x) => `${x.trt}: ${fmtId(x.mean, 3)} (${x.letters})`).join(' · ');
  const mainV = byTest.dmrt.main[1].ranked.map((x) => `${x.trt}: ${fmtId(x.mean, 3)} (${x.letters})`).join(' · ');

  const table = wrapTable(
    [
      'Dosis N \\ Varietas',
      { num: `V1 (${esc(spec.descriptions.V1)})` },
      { num: `V2 (${esc(spec.descriptions.V2)})` },
      { num: 'Rata-rata N' },
    ],
    `${rowsHtml}\n      <tr class="total-row"><th scope="row">Rata-rata V</th>${colMeansHtml}<td class="num">–</td></tr>`,
  );
  return [
    table,
    `<p class="stat-foot"><strong>Huruf kecil</strong> membandingkan taraf N pada varietas yang sama (dalam kolom); <strong>HURUF BESAR</strong> membandingkan varietas pada taraf N yang sama (dalam baris), taraf α = 0,05. ${sameLetters ? 'Pada contoh ini, BNT 5%, DMRT 5%, dan BNJ 5% menghasilkan notasi huruf identik.' : ''}</p>`,
    `<p class="stat-foot">${critLine} Galat baku efek utama: SE<sub>N</sub> = ${fmtId(seN, 4)}, SE<sub>V</sub> = ${fmtId(seV, 4)}. Efek utama DMRT 5%: N [${mainN}] · V [${mainV}].</p>`,
  ].join('\n');
}

function renderFactorialRScript(spec) {
  const ordered = [];
  for (let b = 1; b <= spec.reps; b++) {
    for (const [na, nb] of spec.combos) {
      ordered.push(spec.data.find((d) => d.levels[0] === na && d.levels[1] === nb && d.block === b));
    }
  }
  return [
    `<div class="r-block">`,
    `  <div class="r-head"><span>Skrip verifikasi R — ${esc(spec.title)}</span><button type="button" class="copy-r-btn" data-copy-target="r-${spec.id}">Salin skrip R</button></div>`,
    `  <pre id="r-${spec.id}"><code># Jalankan di R (memerlukan paket CRAN: agricolae)
df &lt;- data.frame(
  kelompok = factor(c(${ordered.map((d) => d.block).join(', ')})),
  N = factor(c(${ordered.map((d) => `"${d.levels[0]}"`).join(', ')}), levels = c("N0", "N1", "N2")),
  V = factor(c(${ordered.map((d) => `"${d.levels[1]}"`).join(', ')}), levels = c("V1", "V2")),
  hasil = c(${ordered.map((d) => d.value).join(', ')})
)

model &lt;- aov(hasil ~ kelompok + N * V, data = df)
summary(model)
s &lt;- summary(model)[[1]]
kt_galat &lt;- s["Residuals", "Mean Sq"]
db_galat &lt;- s["Residuals", "Df"]
kk &lt;- sqrt(kt_galat) / mean(df$hasil) * 100
cat(sprintf("Rata-rata = %.3f | KK = %.2f%%\\n", mean(df$hasil), kk))

shapiro.test(residuals(model))

library(agricolae)
# Ganti duncan.test dengan LSD.test atau HSD.test bila ingin mengecek BNT / BNJ
# Efek sederhana: perbandingan N dalam tiap V (huruf kecil)
for (v in levels(df$V)) {
  cat("\\n--- Perbandingan N pada", v, "---\\n")
  sub &lt;- subset(df, V == v)
  duncan.test(sub$hasil, sub$N, DFerror = db_galat, MSerror = kt_galat, alpha = 0.05, console = TRUE)
}
# Efek sederhana: perbandingan V dalam tiap N (huruf besar)
for (n in levels(df$N)) {
  cat("\\n--- Perbandingan V pada", n, "---\\n")
  sub &lt;- subset(df, N == n)
  duncan.test(sub$hasil, sub$V, DFerror = db_galat, MSerror = kt_galat, alpha = 0.05, console = TRUE)
}</code></pre>`,
    `</div>`,
  ].join('\n');
}

function renderCase(entry) {
  const { spec, check, indepChk, byTest } = entry;
  const isFact = spec.kind === 'factorial';
  return [
    `<article class="case-block" id="${spec.id}">`,
    `  <header class="case-head">`,
    `    <h3>${esc(spec.title)}</h3>`,
    `    <p class="case-sub">${esc(spec.subtitle)}</p>`,
    `    <p class="case-note">${esc(spec.note)}</p>`,
    `  </header>`,
    `  <h4>1. Data pengamatan per petak</h4>`,
    isFact ? renderFactorialRawTable(spec) : renderSingleRawTable(spec),
    `  <h4>2. Pemeriksaan asumsi sebelum ANOVA</h4>`,
    renderCheckStrip(check, indepChk, spec.unit),
    `  <h4>3. Tabel Sidik Ragam (ANOVA)</h4>`,
    renderAnovaTable(byTest.dmrt, spec.unit, spec.factorNames ?? []),
    isFact ? `  <h4>4. Tabel Interaksi Dua Arah (N × V) &amp; Notasi Huruf</h4>` : `  <h4>4. Perbandingan Uji Lanjut (BNT, DMRT, BNJ taraf 5%)</h4>`,
    isFact ? renderFactorialTwoWay(spec, byTest) : renderSinglePostHocTable(spec, byTest),
    `  <h4>5. Reproduksi di R</h4>`,
    isFact ? renderFactorialRScript(spec) : renderSingleRScript(spec),
    `</article>`,
  ].join('\n');
}

function renderReferenceTable(refRows) {
  const body = refRows
    .map((r) => {
      const diff = Math.abs(r.coreVal - r.ref);
      const quadDiff = Math.abs(r.coreVal - r.indepVal);
      return [
        '      <tr>',
        `        <th scope="row"><strong>${esc(r.label)}</strong><br><span class="muted small">${esc(r.source)}</span></th>`,
        `        <td class="num">${fmtId(r.ref, 3)}</td>`,
        `        <td class="num">${fmtId(r.coreVal, 4)}</td>`,
        `        <td class="num">${fmtId(r.indepVal, 4)}</td>`,
        `        <td class="num">${fmtId(diff, 4)} <span class="muted small">(kuadr. ${fmtSciId(quadDiff, 1)})</span></td>`,
        '      </tr>',
      ].join('\n');
    })
    .join('\n');

  return wrapTable(
    ['Parameter &amp; Sumber Tabel Baku', { num: 'Tabel Baku' }, { num: '<code>app/core.js</code>' }, { num: 'Kuadratur Indep.' }, { num: '|Δ Tabel| (Δ Numerik)' }],
    body,
  );
}

export function renderMarkers(version, report) {
  const { results, refRows, stats } = report;
  const coreMeta = [
    '<div class="core-meta">',
    `  <div><span>Komitmen mesin <code>agri_core</code></span><strong><code>${esc(version.appCommit)}</code></strong></div>`,
    `  <div><span>Sidik jari SHA-256</span><strong><code>${esc(version.sha256.slice(0, 16))}…</code></strong></div>`,
    `  <div><span>Ukuran bundel Web</span><strong>${(version.bytes / 1024).toFixed(1).replace('.', ',')} KB (<code>app/core.js</code>)</strong></div>`,
    `  <div><span>Pengecekan otomatis</span><strong>${stats.checks} metrik lulus (Δ maks ${fmtSciId(stats.maxAnovaDiff, 1)})</strong></div>`,
    '</div>',
  ].join('\n');

  const summary = wrapTable(
    ['Komponen yang Diverifikasi', 'Pembanding Independen', { num: 'Simpangan Maksimum' }, 'Status'],
    [
      `      <tr><th scope="row">Jumlah Kuadrat (JK), Kuadrat Tengah (KT), F-hitung, KK%</th><td>Persamaan Faktor Koreksi (Gomez &amp; Gomez, 1984)</td><td class="num">${fmtSciId(stats.maxAnovaDiff, 2)}</td><td><span class="sig-badge strong">Lulus</span></td></tr>`,
      `      <tr><th scope="row">p-value Distribusi F &amp; Nilai Kritis F 5% / F 1% / t 5%</th><td>Kuadratur Gauss-Legendre PDF Beta + Tabel Baku</td><td class="num">${fmtSciId(stats.maxPvalDiff, 2)} / ${fmtSciId(stats.maxCritDiff, 2)}</td><td><span class="sig-badge strong">Lulus</span></td></tr>`,
      `      <tr><th scope="row">Selisih Kritis DMRT, BNJ (Tukey), BNT &amp; Notasi Huruf</th><td>Kuadratur 2D Newman-Hartley + Tabel Harter (1960)</td><td class="num">${fmtSciId(stats.maxTukeyQuadratureDiff, 2)}</td><td><span class="sig-badge strong">Lulus</span></td></tr>`,
      `      <tr><th scope="row">Normalitas Sisaan Shapiro-Wilk (W, p) &amp; Pencilan</th><td>Algoritma Royston (1992/1995) AS R94 independen</td><td class="num">${fmtSciId(stats.maxSwDiff, 2)}</td><td><span class="sig-badge strong">Lulus</span></td></tr>`,
    ].join('\n'),
  );

  return {
    'core-meta': coreMeta,
    'ringkasan-metrik': summary,
    'kasus-1': renderCase(results[0]),
    'kasus-2': renderCase(results[1]),
    'kasus-3': renderCase(results[2]),
    'tabel-referensi': renderReferenceTable(refRows),
  };
}

export async function runValidasi({ check = false } = {}) {
  const { core, version } = loadCore();
  const cases = await buildCases(core);
  const report = verifyAll(core, cases);
  const markers = renderMarkers(version, report);

  const htmlPath = join(site, 'validasi.html');
  const before = readFileSync(htmlPath, 'utf8');
  const re = /<!--validasi:([\w-]+)-->[\s\S]*?<!--\/validasi:\1-->/g;
  const used = new Set();
  const after = before.replace(re, (_, key) => {
    if (!(key in markers)) throw new Error(`Kunci tidak dikenal validasi:${key}`);
    used.add(key);
    return `<!--validasi:${key}-->\n${markers[key]}\n<!--/validasi:${key}-->`;
  });

  const missing = Object.keys(markers).filter((k) => !used.has(k));
  if (missing.length) throw new Error(`Penanda belum ada di validasi.html: ${missing.join(', ')}`);

  if (check) {
    if (after !== before) {
      console.error('validasi.html tidak sinkron dengan app/core.js. Jalankan: node tools/validasi.mjs');
      process.exit(1);
    }
    console.log(
      `Validasi OK: ${report.stats.checks} pengecekan lulus (core @ ${version.appCommit}, maks Δ ANOVA ${report.stats.maxAnovaDiff.toExponential(1)}, kuadratur ${report.stats.maxTukeyQuadratureDiff.toExponential(1)}).`,
    );
    return report;
  }

  if (after !== before) {
    writeFileSync(htmlPath, after);
    console.log(`Diperbarui: validasi.html (${report.stats.checks} pengecekan lulus, core @ ${version.appCommit}).`);
  } else {
    console.log(`Sudah sinkron (${report.stats.checks} pengecekan lulus, core @ ${version.appCommit}).`);
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runValidasi({ check: process.argv.includes('--check') });
}
