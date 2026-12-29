#!/usr/bin/env node
// Tests for Rancob Web desktop productivity helpers (no browser needed):
// node --test tools/test-productivity.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
createRequire(import.meta.url)(join(site, 'app/core.js'));
const core = globalThis.RancobCore;

const M = await import(join(site, 'app/js/model.js'));
const P = await import(join(site, 'app/js/productivity.js'));
const { createStore } = await import(join(site, 'app/js/store.js'));
const { createT } = await import(join(site, 'app/js/i18n.js'));
const { makeFmt } = await import(join(site, 'app/js/dom.js'));
const { createViews } = await import(join(site, 'app/js/views.js'));

test('parsePasteGrid parses Excel/Sheets CRLF, tabs, comma decimals, trailing blanks, and flags junk', () => {
  const grid = P.parsePasteGrid('7,45\t8.10\r\n9,2\t\r\nnot-a-num\t5\r\n\r\n', M.parseNumber);
  assert.equal(grid.length, 3);
  assert.deepEqual(grid[0], [
    { empty: false, valid: true, value: 7.45, raw: '7,45' },
    { empty: false, valid: true, value: 8.1, raw: '8.10' },
  ]);
  assert.deepEqual(grid[1], [
    { empty: false, valid: true, value: 9.2, raw: '9,2' },
    { empty: true, valid: true, value: null, raw: '' },
  ]);
  assert.deepEqual(grid[2], [
    { empty: false, valid: false, value: null, raw: 'not-a-num' },
    { empty: false, valid: true, value: 5, raw: '5' },
  ]);

  const singleCol = P.parsePasteGrid('10\n12,5\n\n14\n', M.parseNumber);
  assert.equal(singleCol.length, 4);
  assert.equal(singleCol[2][0].empty, true);
  assert.equal(singleCol[3][0].value, 14);
});

test('computeGroupStats computes exact mean, sample SD (n-1), SE, and n=1 edge case', () => {
  const stats = P.computeGroupStats([
    { trt: 'A', value: 10 },
    { trt: 'A', value: 12 },
    { trt: 'A', value: 14 },
    { trt: 'B', value: 7.5 },
  ], (pt) => pt.trt);

  const a = stats.get('A');
  assert.equal(a.n, 3);
  assert.equal(a.mean, 12);
  assert.equal(a.sd, 2);
  assert.ok(Math.abs(a.se - (2 / Math.sqrt(3))) < 1e-12);

  const b = stats.get('B');
  assert.equal(b.n, 1);
  assert.equal(b.mean, 7.5);
  assert.equal(b.sd, 0);
  assert.equal(b.se, 0);
});

test('buildBarChartSvg escapes XML, toggles error bars (sd/se/none), and emits zero inline style=', () => {
  const items = [
    { code: 'P1<x>', desc: 'Pupuk & Kapur "A"', mean: 12.5, sd: 1.8, se: 0.9, letters: 'a' },
    { code: 'P2', desc: 'Kontrol', mean: 8.2, sd: 1.2, se: 0.6, letters: 'b' },
  ];
  const base = { title: 'Uji <script>&"1"', subtitle: 'Sub', yLabel: 'Tinggi (cm)', items, fmtStat: (v) => v.toFixed(2) };

  const svgSd = P.buildBarChartSvg({ ...base, errMode: 'sd' });
  const svgSe = P.buildBarChartSvg({ ...base, errMode: 'se' });
  const svgNone = P.buildBarChartSvg({ ...base, errMode: 'none' });

  for (const svg of [svgSd, svgSe, svgNone]) {
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(svg.endsWith('</svg>'));
    assert.doesNotMatch(svg, /\bstyle=/i);
    assert.doesNotMatch(svg, /<script>/i);
    assert.ok(svg.includes('&lt;script&gt;&amp;&quot;1&quot;'));
    assert.ok(svg.includes('P1&lt;x&gt;'));
  }

  const errLines = (s) => (s.match(/stroke="#162018" stroke-width="1\.4"/g) ?? []).length;
  // Color mode: 2 L-axis spines + 2 bars * (vertical + top cap + bottom cap)
  assert.equal(errLines(svgSd), 8);
  assert.equal(errLines(svgSe), 8);
  assert.equal(errLines(svgNone), 2);
  assert.notEqual(svgSd, svgSe);

  // B/W Journal mode emits <defs>, <pattern>, url(#...), zero style=
  const svgBw = P.buildBarChartSvg({ ...base, errMode: 'sd', chartStyle: 'bw', idPrefix: 'uji-bw' });
  assert.ok(svgBw.includes('<defs>'));
  assert.ok(svgBw.includes('<pattern id="uji-bw-solid"'));
  assert.ok(svgBw.includes('fill="url(#uji-bw-solid)"'));
  assert.doesNotMatch(svgBw, /\bstyle=/i);
});

test('buildResultHtml escapes HTML injection and builds ANOVA + post-hoc tables', () => {
  const html = P.buildResultHtml({
    title: 'Uji <img src=x onerror=alert(1)>',
    subtitle: 'RAK & 4 perlakuan',
    anovaTitle: 'Tabel ANOVA',
    anovaHeaders: ['Sumber', 'db', 'JK', 'KT', 'F'],
    anovaRows: [['Perlakuan', 3, '12,40', '4,13', '8,50 **']],
    cvLine: 'KK = 4,2%',
    sections: [{
      title: 'DMRT (α = 0,05)',
      headers: ['Perlakuan', 'Rata-rata', '± SD', 'Huruf'],
      rightCols: [1, 2],
      rows: [['P1<bad>', '12,50', '1,20', 'a']],
    }],
  });
  assert.doesNotMatch(html, /<img\b/i);
  assert.doesNotMatch(html, /<bad>/i);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('RAK &amp; 4 perlakuan'));
  assert.ok(html.includes('<table'));
  assert.ok(html.includes('12,50'));
  assert.ok(html.includes('1,20'));
});

test('analysis view renders SVG bar chart, ± SD column, and 3 export buttons with zero inline style=', () => {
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
    append(...nodes) {
      for (const n of nodes) this.children.push(n && n.nodeType ? n : new MiniText(n));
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

  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  const store = createStore(storage);
  const sampleExp = store.add(M.makeExample(core, 'id'));
  const views = createViews({
    core,
    info: M.call(core, 'info'),
    store,
    storage,
    t: createT(() => 'id'),
    lang: () => 'id',
    fmt: () => makeFmt('id'),
    go: () => {},
    rerender: () => {},
    say: () => {},
  });

  const findAll = (node, pred, out = []) => {
    if (!node || node.nodeType !== 1) return out;
    if (pred(node)) out.push(node);
    for (const ch of node.children) findAll(ch, pred, out);
    return out;
  };

  const dom = views.experiment(sampleExp.id, 'analysis');
  assert.equal(findAll(dom, (el) => el.getAttribute('style') !== null).length, 0);
  const svgs = findAll(dom, (el) => el.tagName === 'SVG');
  assert.equal(svgs.length, 1);
  assert.equal(svgs[0].getAttribute('role'), 'img');

  const text = dom.textContent;
  assert.ok(text.includes('± SD'));
  assert.ok(text.includes('± SE'));
  assert.ok(text.includes('Warna'));
  assert.ok(text.includes('B/W Jurnal'));
  assert.ok(text.includes('Unduh SVG'));
  assert.ok(text.includes('Unduh PNG'));
  assert.ok(text.includes('Salin ke Word / Docs'));
  assert.ok(text.includes('Salin teks polos'));
  assert.ok(text.includes('Cetak / Simpan PDF'));

  // B/W element builder produces <defs> & <pattern> nodes cleanly in MiniDom with zero style=
  const bwEl = P.createBarChartElement({
    title: 'Uji',
    yLabel: 'cm',
    items: [{ code: 'P1', desc: 'A', mean: 10, sd: 1, se: 0.5, letters: 'a' }],
    errMode: 'sd',
    chartStyle: 'bw',
    idPrefix: 'mini-bw',
    fmtStat: (v) => v.toFixed(2),
  });
  assert.equal(findAll(bwEl, (el) => el.getAttribute('style') !== null).length, 0);
  assert.equal(findAll(bwEl, (el) => el.tagName === 'DEFS').length, 1);
  assert.ok(findAll(bwEl, (el) => el.tagName === 'PATTERN').length >= 4);

  // Entry view renders Excel/Sheets paste bar cleanly with zero inline style=
  const entryDom = views.experiment(sampleExp.id, 'entry');
  assert.equal(findAll(entryDom, (el) => el.getAttribute('style') !== null).length, 0);
  assert.equal(findAll(entryDom, (el) => el.className === 'paste-bar').length, 1);
});
