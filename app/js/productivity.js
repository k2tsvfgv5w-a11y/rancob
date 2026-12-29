// Desktop productivity helpers for Rancob Web (/app/).
// Pure data/SVG/HTML builders are DOM-free so they can be unit-tested in Node.
// Browser helpers keep strict CSP compliance: zero innerHTML, zero inline style=
// on live DOM nodes, and PNG export strictly uses data:image/svg+xml (no blob:).

const BAR_PALETTE = ['#1f6b3a', '#3a8453', '#68a477', '#9bb3a1', '#4d8c5f', '#7fb48b'];
const HATCH_KEYS = ['solid', 'diag', 'dots', 'empty', 'cross', 'horiz'];
const SVG_NS = 'http://www.w3.org/2000/svg';

function sanitizeIdPrefix(raw) {
  const s = String(raw ?? 'rcb').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'rcb';
}

function hatchDefsMarkup(prefix) {
  return [
    '<defs>',
    `<pattern id="${prefix}-solid" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#222222"/></pattern>`,
    `<pattern id="${prefix}-diag" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="#e6e6e6"/><line x1="0" y1="0" x2="0" y2="8" stroke="#222222" stroke-width="2.4"/></pattern>`,
    `<pattern id="${prefix}-dots" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#f5f5f5"/><circle cx="2" cy="2" r="1.2" fill="#222222"/><circle cx="6" cy="6" r="1.2" fill="#222222"/></pattern>`,
    `<pattern id="${prefix}-empty" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#ffffff"/></pattern>`,
    `<pattern id="${prefix}-cross" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#efefef"/><line x1="0" y1="0" x2="8" y2="8" stroke="#222222" stroke-width="1.2"/><line x1="8" y1="0" x2="0" y2="8" stroke="#222222" stroke-width="1.2"/></pattern>`,
    `<pattern id="${prefix}-horiz" width="8" height="6" patternUnits="userSpaceOnUse"><rect width="8" height="6" fill="#ececec"/><line x1="0" y1="3" x2="8" y2="3" stroke="#222222" stroke-width="1.6"/></pattern>`,
    '</defs>',
  ].join('');
}

function appendHatchDefs(nodeFn, parent, prefix) {
  const defs = nodeFn('defs');
  const pSolid = nodeFn('pattern', { id: `${prefix}-solid`, width: 8, height: 8, patternUnits: 'userSpaceOnUse' });
  pSolid.append(nodeFn('rect', { width: 8, height: 8, fill: '#222222' }));

  const pDiag = nodeFn('pattern', { id: `${prefix}-diag`, width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
  pDiag.append(nodeFn('rect', { width: 8, height: 8, fill: '#e6e6e6' }));
  pDiag.append(nodeFn('line', { x1: 0, y1: 0, x2: 0, y2: 8, stroke: '#222222', 'stroke-width': 2.4 }));

  const pDots = nodeFn('pattern', { id: `${prefix}-dots`, width: 8, height: 8, patternUnits: 'userSpaceOnUse' });
  pDots.append(nodeFn('rect', { width: 8, height: 8, fill: '#f5f5f5' }));
  pDots.append(nodeFn('circle', { cx: 2, cy: 2, r: 1.2, fill: '#222222' }));
  pDots.append(nodeFn('circle', { cx: 6, cy: 6, r: 1.2, fill: '#222222' }));

  const pEmpty = nodeFn('pattern', { id: `${prefix}-empty`, width: 8, height: 8, patternUnits: 'userSpaceOnUse' });
  pEmpty.append(nodeFn('rect', { width: 8, height: 8, fill: '#ffffff' }));

  const pCross = nodeFn('pattern', { id: `${prefix}-cross`, width: 8, height: 8, patternUnits: 'userSpaceOnUse' });
  pCross.append(nodeFn('rect', { width: 8, height: 8, fill: '#efefef' }));
  pCross.append(nodeFn('line', { x1: 0, y1: 0, x2: 8, y2: 8, stroke: '#222222', 'stroke-width': 1.2 }));
  pCross.append(nodeFn('line', { x1: 8, y1: 0, x2: 0, y2: 8, stroke: '#222222', 'stroke-width': 1.2 }));

  const pHoriz = nodeFn('pattern', { id: `${prefix}-horiz`, width: 8, height: 6, patternUnits: 'userSpaceOnUse' });
  pHoriz.append(nodeFn('rect', { width: 8, height: 6, fill: '#ececec' }));
  pHoriz.append(nodeFn('line', { x1: 0, y1: 3, x2: 8, y2: 3, stroke: '#222222', 'stroke-width': 1.6 }));

  defs.append(pSolid, pDiag, pDots, pEmpty, pCross, pHoriz);
  parent.append(defs);
}

export function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const escapeHtml = escapeXml;

/**
 * Parse tab/newline-separated clipboard text from Excel or Google Sheets.
 * Trailing empty lines are stripped; internal blank lines are preserved.
 */
export function parsePasteGrid(text, parseNumber) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.map((line) => line.split('\t').map((rawCell) => {
    const raw = rawCell.trim();
    if (raw === '') return { empty: true, valid: true, value: null, raw: '' };
    const value = parseNumber(raw);
    if (value === null || !Number.isFinite(value)) {
      return { empty: false, valid: false, value: null, raw };
    }
    return { empty: false, valid: true, value, raw };
  }));
}

/**
 * Compute sample count, mean, sample SD (n - 1), and SE per group key.
 */
export function computeGroupStats(plotValues, groupKeyFn = (pt) => pt.trt) {
  const buckets = new Map();
  for (const pt of plotValues ?? []) {
    const key = groupKeyFn(pt);
    if (key === undefined || key === null || !Number.isFinite(pt.value)) continue;
    let list = buckets.get(key);
    if (!list) { list = []; buckets.set(key, list); }
    list.push(pt.value);
  }
  const out = new Map();
  for (const [key, vals] of buckets.entries()) {
    const n = vals.length;
    const mean = vals.reduce((a, b) => a + b, 0) / n;
    let sd = 0;
    if (n > 1) {
      const sumSq = vals.reduce((acc, v) => acc + (v - mean) ** 2, 0);
      sd = Math.sqrt(sumSq / (n - 1));
    }
    const se = n > 0 ? sd / Math.sqrt(n) : 0;
    out.set(key, { n, mean, sd, se });
  }
  return out;
}

/**
 * Compute clean Y-axis upper bound and tick values (4 or 5 evenly spaced intervals).
 */
export function niceScale(maxVal) {
  if (!Number.isFinite(maxVal) || maxVal <= 0) {
    return { max: 1, ticks: [0, 0.25, 0.5, 0.75, 1] };
  }
  const rawStep = maxVal / 4;
  const pow = 10 ** Math.floor(Math.log10(rawStep));
  const frac = rawStep / pow;
  let niceFrac;
  if (frac <= 1) niceFrac = 1;
  else if (frac <= 2) niceFrac = 2;
  else if (frac <= 2.5) niceFrac = 2.5;
  else if (frac <= 5) niceFrac = 5;
  else niceFrac = 10;
  const step = niceFrac * pow;
  const steps = Math.max(1, Math.ceil(maxVal / step));
  const max = Number((steps * step).toPrecision(12));
  const ticks = [];
  for (let i = 0; i <= steps; i++) ticks.push(Number((i * step).toPrecision(12)));
  return { max, ticks };
}

function truncateText(text, maxLen) {
  const s = String(text ?? '').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

/**
 * Compute geometry and labels for a publication-ready vertical bar chart.
 */
export function computeBarChartSpec({
  title = '',
  yLabel = '',
  items = [],
  errMode = 'sd',
  chartStyle = 'color',
  idPrefix = 'rcb-pat',
  fmtStat = (v) => String(v),
  subtitle = '',
}) {
  const safeItems = Array.isArray(items) ? items : [];
  const isBw = chartStyle === 'bw';
  const prefix = sanitizeIdPrefix(idPrefix);
  const width = Math.max(560, 120 + safeItems.length * 108);
  const height = subtitle ? 330 : 314;
  const padL = 66;
  const padR = 26;
  const padT = subtitle ? 54 : 38;
  const padB = 64;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const baselineY = padT + plotH;

  const errOf = (it) => {
    if (errMode === 'sd') return Number.isFinite(it.sd) ? Math.max(0, it.sd) : 0;
    if (errMode === 'se') return Number.isFinite(it.se) ? Math.max(0, it.se) : 0;
    return 0;
  };

  let rawMax = 0;
  for (const it of safeItems) {
    const m = Number.isFinite(it.mean) ? Math.max(0, it.mean) : 0;
    rawMax = Math.max(rawMax, m + errOf(it));
  }
  const nice = niceScale(rawMax * 1.15);
  const toY = (v) => baselineY - (Math.max(0, Math.min(v, nice.max)) / nice.max) * plotH;

  const slotW = safeItems.length ? plotW / safeItems.length : plotW;
  const barW = Math.min(64, Math.max(26, slotW * 0.56));

  const ticks = nice.ticks.map((v) => ({
    value: v,
    y: Number(toY(v).toFixed(2)),
    label: Number.isInteger(v) ? String(v) : fmtStat(v),
  }));

  const bars = safeItems.map((it, idx) => {
    const cx = padL + slotW * idx + slotW / 2;
    const meanVal = Number.isFinite(it.mean) ? Math.max(0, it.mean) : 0;
    const errVal = errOf(it);
    const barTopY = toY(meanVal);
    const h = Math.max(0, baselineY - barTopY);
    const errTopY = toY(meanVal + errVal);
    const errBotY = Math.min(baselineY, toY(Math.max(0, meanVal - errVal)));
    const hasErr = errMode !== 'none' && errVal > 0;
    const topAnchor = hasErr ? errTopY : barTopY;
    const meanText = fmtStat(it.mean);
    const letters = String(it.letters ?? '');
    const hatchKey = HATCH_KEYS[idx % HATCH_KEYS.length];
    return {
      x: Number((cx - barW / 2).toFixed(2)),
      y: Number(barTopY.toFixed(2)),
      w: Number(barW.toFixed(2)),
      h: Number(h.toFixed(2)),
      rx: isBw ? 0 : 3,
      cx: Number(cx.toFixed(2)),
      fill: isBw ? `url(#${prefix}-${hatchKey})` : BAR_PALETTE[idx % BAR_PALETTE.length],
      stroke: isBw ? '#1a1a1a' : null,
      strokeWidth: isBw ? 1.3 : null,
      errX: Number(cx.toFixed(2)),
      errTopY: Number(errTopY.toFixed(2)),
      errBotY: Number(errBotY.toFixed(2)),
      hasErr,
      meanText,
      letters,
      labelText: `${meanText}${letters ? ` ${letters}` : ''}`,
      labelY: Number(Math.max(padT - 8, topAnchor - 9).toFixed(2)),
      code: String(it.code ?? ''),
      descShort: truncateText(it.desc ?? '', 14),
    };
  });

  return {
    title: String(title),
    subtitle: String(subtitle),
    yLabel: String(yLabel),
    isBw,
    idPrefix: prefix,
    width,
    height,
    padL,
    padR,
    padT,
    padB,
    plotW,
    plotH,
    baselineY,
    ticks,
    bars,
  };
}

/**
 * Generate a standalone XML-escaped SVG bar chart string with ZERO inline style=.
 */
export function buildBarChartSvg(opts) {
  const sp = computeBarChartSpec(opts);
  const aria = opts.ariaLabel ?? sp.title ?? sp.yLabel;
  const sans = 'IBM Plex Sans, system-ui, -apple-system, Segoe UI, sans-serif';
  const mono = 'IBM Plex Mono, ui-monospace, SFMono-Regular, monospace';
  const parts = [
    `<svg xmlns="${SVG_NS}" viewBox="0 0 ${sp.width} ${sp.height}" width="${sp.width}" height="${sp.height}" role="img" aria-label="${escapeXml(aria)}">`,
    sp.isBw ? hatchDefsMarkup(sp.idPrefix) : '',
    `<rect x="0" y="0" width="${sp.width}" height="${sp.height}" fill="#ffffff"/>`,
  ];

  if (sp.title) {
    parts.push(`<text x="${sp.padL}" y="22" font-family="${sans}" font-size="13.5" font-weight="700" fill="#162018">${escapeXml(sp.title)}</text>`);
  }
  if (sp.subtitle) {
    parts.push(`<text x="${sp.padL}" y="38" font-family="${mono}" font-size="10.5" fill="#525e57">${escapeXml(sp.subtitle)}</text>`);
  }

  for (const tk of sp.ticks) {
    if (tk.value > 0) {
      parts.push(`<line x1="${sp.padL}" y1="${tk.y}" x2="${sp.width - sp.padR}" y2="${tk.y}" stroke="${sp.isBw ? '#e6e6e6' : '#eaeee9'}" stroke-width="0.8" stroke-dasharray="2 3"/>`);
    }
    parts.push(`<line x1="${sp.padL - 5}" y1="${tk.y}" x2="${sp.padL}" y2="${tk.y}" stroke="#162018" stroke-width="1.25"/>`);
    parts.push(`<text x="${sp.padL - 10}" y="${(tk.y + 4).toFixed(2)}" text-anchor="end" font-family="${mono}" font-size="11" fill="#3a423d">${escapeXml(tk.label)}</text>`);
  }

  // Publication L-axis spines
  parts.push(`<line x1="${sp.padL}" y1="${sp.padT}" x2="${sp.padL}" y2="${sp.baselineY}" stroke="#162018" stroke-width="1.4"/>`);
  parts.push(`<line x1="${sp.padL}" y1="${sp.baselineY}" x2="${sp.width - sp.padR}" y2="${sp.baselineY}" stroke="#162018" stroke-width="1.4"/>`);

  if (sp.yLabel) {
    const cy = sp.padT + sp.plotH / 2;
    parts.push(`<text x="18" y="${cy.toFixed(2)}" text-anchor="middle" font-family="${sans}" font-size="11.5" font-weight="600" fill="#162018" transform="rotate(-90 18 ${cy.toFixed(2)})">${escapeXml(sp.yLabel)}</text>`);
  }

  for (const b of sp.bars) {
    const strokeAttrs = b.stroke ? ` stroke="${b.stroke}" stroke-width="${b.strokeWidth}"` : '';
    parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${b.rx}" fill="${b.fill}"${strokeAttrs}/>`);
    if (b.hasErr) {
      const cap = 6;
      parts.push(`<line x1="${b.errX}" y1="${b.errTopY}" x2="${b.errX}" y2="${b.errBotY}" stroke="#162018" stroke-width="1.4"/>`);
      parts.push(`<line x1="${(b.errX - cap).toFixed(2)}" y1="${b.errTopY}" x2="${(b.errX + cap).toFixed(2)}" y2="${b.errTopY}" stroke="#162018" stroke-width="1.4"/>`);
      parts.push(`<line x1="${(b.errX - cap).toFixed(2)}" y1="${b.errBotY}" x2="${(b.errX + cap).toFixed(2)}" y2="${b.errBotY}" stroke="#162018" stroke-width="1.4"/>`);
    }
    const letterColor = sp.isBw ? '#111111' : '#1f6b3a';
    const labelInner = b.letters
      ? `${escapeXml(b.meanText)} <tspan font-weight="700" fill="${letterColor}">${escapeXml(b.letters)}</tspan>`
      : escapeXml(b.meanText);
    parts.push(`<text x="${b.cx}" y="${b.labelY}" text-anchor="middle" font-family="${mono}" font-size="11" font-weight="600" fill="#162018">${labelInner}</text>`);
    parts.push(`<line x1="${b.cx}" y1="${sp.baselineY}" x2="${b.cx}" y2="${sp.baselineY + 5}" stroke="#162018" stroke-width="1.25"/>`);
    parts.push(`<text x="${b.cx}" y="${sp.baselineY + 20}" text-anchor="middle" font-family="${mono}" font-size="12" font-weight="600" fill="#162018">${escapeXml(b.code)}</text>`);
    if (b.descShort) {
      parts.push(`<text x="${b.cx}" y="${sp.baselineY + 36}" text-anchor="middle" font-family="${sans}" font-size="10.5" fill="#525e57">${escapeXml(b.descShort)}</text>`);
    }
  }

  parts.push('</svg>');
  return parts.join('');
}

/**
 * Create a live DOM <svg> element from the bar chart spec without innerHTML or inline styles.
 * Works both in browsers (createElementNS) and in Node MiniDom test harnesses (createElement).
 */
export function createBarChartElement(opts) {
  const sp = computeBarChartSpec(opts);
  const aria = opts.ariaLabel ?? sp.title ?? sp.yLabel;
  const sans = 'IBM Plex Sans, system-ui, -apple-system, Segoe UI, sans-serif';
  const mono = 'IBM Plex Mono, ui-monospace, SFMono-Regular, monospace';
  const make = (tag) => (typeof document.createElementNS === 'function'
    ? document.createElementNS(SVG_NS, tag)
    : document.createElement(tag));
  const node = (tag, attrs = {}, text = null) => {
    const el = make(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      el.setAttribute(k, String(v));
    }
    if (text !== null) el.append(document.createTextNode(String(text)));
    return el;
  };

  const svg = node('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${sp.width} ${sp.height}`,
    role: 'img',
    'aria-label': aria,
  });

  if (sp.isBw) appendHatchDefs(node, svg, sp.idPrefix);
  svg.append(node('rect', { x: 0, y: 0, width: sp.width, height: sp.height, fill: '#ffffff' }));

  if (sp.title) {
    svg.append(node('text', { x: sp.padL, y: 22, 'font-family': sans, 'font-size': 13.5, 'font-weight': 700, fill: '#162018' }, sp.title));
  }
  if (sp.subtitle) {
    svg.append(node('text', { x: sp.padL, y: 38, 'font-family': mono, 'font-size': 10.5, fill: '#525e57' }, sp.subtitle));
  }

  for (const tk of sp.ticks) {
    if (tk.value > 0) {
      svg.append(node('line', { x1: sp.padL, y1: tk.y, x2: sp.width - sp.padR, y2: tk.y, stroke: sp.isBw ? '#e6e6e6' : '#eaeee9', 'stroke-width': 0.8, 'stroke-dasharray': '2 3' }));
    }
    svg.append(node('line', { x1: sp.padL - 5, y1: tk.y, x2: sp.padL, y2: tk.y, stroke: '#162018', 'stroke-width': 1.25 }));
    svg.append(node('text', { x: sp.padL - 10, y: (tk.y + 4).toFixed(2), 'text-anchor': 'end', 'font-family': mono, 'font-size': 11, fill: '#3a423d' }, tk.label));
  }

  // Publication L-axis spines
  svg.append(node('line', { x1: sp.padL, y1: sp.padT, x2: sp.padL, y2: sp.baselineY, stroke: '#162018', 'stroke-width': 1.4 }));
  svg.append(node('line', { x1: sp.padL, y1: sp.baselineY, x2: sp.width - sp.padR, y2: sp.baselineY, stroke: '#162018', 'stroke-width': 1.4 }));

  if (sp.yLabel) {
    const cy = sp.padT + sp.plotH / 2;
    svg.append(node('text', {
      x: 18,
      y: cy.toFixed(2),
      'text-anchor': 'middle',
      'font-family': sans,
      'font-size': 11.5,
      'font-weight': 600,
      fill: '#162018',
      transform: `rotate(-90 18 ${cy.toFixed(2)})`,
    }, sp.yLabel));
  }

  const letterColor = sp.isBw ? '#111111' : '#1f6b3a';
  for (const b of sp.bars) {
    svg.append(node('rect', {
      x: b.x,
      y: b.y,
      width: b.w,
      height: b.h,
      rx: b.rx,
      fill: b.fill,
      stroke: b.stroke,
      'stroke-width': b.strokeWidth,
    }));
    if (b.hasErr) {
      const cap = 6;
      svg.append(node('line', { x1: b.errX, y1: b.errTopY, x2: b.errX, y2: b.errBotY, stroke: '#162018', 'stroke-width': 1.4 }));
      svg.append(node('line', { x1: (b.errX - cap).toFixed(2), y1: b.errTopY, x2: (b.errX + cap).toFixed(2), y2: b.errTopY, stroke: '#162018', 'stroke-width': 1.4 }));
      svg.append(node('line', { x1: (b.errX - cap).toFixed(2), y1: b.errBotY, x2: (b.errX + cap).toFixed(2), y2: b.errBotY, stroke: '#162018', 'stroke-width': 1.4 }));
    }
    const labelEl = node('text', { x: b.cx, y: b.labelY, 'text-anchor': 'middle', 'font-family': mono, 'font-size': 11, 'font-weight': 600, fill: '#162018' }, b.letters ? `${b.meanText} ` : b.meanText);
    if (b.letters) labelEl.append(node('tspan', { 'font-weight': 700, fill: letterColor }, b.letters));
    svg.append(labelEl);
    svg.append(node('line', { x1: b.cx, y1: sp.baselineY, x2: b.cx, y2: sp.baselineY + 5, stroke: '#162018', 'stroke-width': 1.25 }));
    svg.append(node('text', { x: b.cx, y: sp.baselineY + 20, 'text-anchor': 'middle', 'font-family': mono, 'font-size': 12, 'font-weight': 600, fill: '#162018' }, b.code));
    if (b.descShort) {
      svg.append(node('text', { x: b.cx, y: sp.baselineY + 36, 'text-anchor': 'middle', 'font-family': sans, 'font-size': 10.5, fill: '#525e57' }, b.descShort));
    }
  }

  return svg;
}

function triggerDataDownload(dataUrl, filename) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
}

export function downloadChartSvg(svgText, filename) {
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
  triggerDataDownload(dataUrl, filename);
}

/**
 * Render SVG onto a high-DPI canvas and download as PNG.
 * Uses data:image/svg+xml strictly (NOT blob:) to satisfy img-src 'self' data: CSP.
 */
export function downloadChartPng(svgText, filename, scale = 2) {
  return new Promise((resolve, reject) => {
    const wMatch = /width="(\d+(?:\.\d+)?)"/.exec(svgText);
    const hMatch = /height="(\d+(?:\.\d+)?)"/.exec(svgText);
    const w = wMatch ? Number(wMatch[1]) : 640;
    const h = hMatch ? Number(hMatch[1]) : 310;
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        triggerDataDownload(canvas.toDataURL('image/png'), filename);
        resolve(true);
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = () => reject(new Error('SVG rasterization failed'));
    img.src = dataUrl;
  });
}

/**
 * Build bordered thesis-ready HTML for Word / Google Docs clipboard paste.
 * This string is NEVER mounted to the live page DOM (only passed to ClipboardItem).
 */
export function buildResultHtml({ title = '', subtitle = '', anovaTitle = '', anovaHeaders = [], anovaRows = [], cvLine = '', sections = [], footnote = '' }) {
  const thStyle = 'border-top:1.5px solid #17211b;border-bottom:1px solid #17211b;padding:6px 10px;background:#f4f7f4;font-weight:700;font-size:10pt;';
  const tdStyle = 'border-bottom:1px solid #dce3de;padding:5px 10px;font-size:10pt;';
  const tableStyle = 'border-collapse:collapse;width:100%;margin:8px 0 12px;font-family:Calibri,Arial,sans-serif;color:#17211b;';

  const renderTable = (caption, headers, rows, rightCols = new Set()) => {
    const thead = `<tr>${headers.map((hd, i) => `<th style="${thStyle}text-align:${rightCols.has(i) ? 'right' : 'left'};">${escapeHtml(hd)}</th>`).join('')}</tr>`;
    const tbody = rows.map((row, rIdx) => {
      const last = rIdx === rows.length - 1 ? 'border-bottom:1.5px solid #17211b;' : '';
      return `<tr>${row.map((cell, i) => `<td style="${tdStyle}${last}text-align:${rightCols.has(i) ? 'right' : 'left'};">${escapeHtml(cell)}</td>`).join('')}</tr>`;
    }).join('');
    return `${caption ? `<h4 style="margin:14px 0 4px;font-family:Calibri,Arial,sans-serif;font-size:10.5pt;color:#17211b;">${escapeHtml(caption)}</h4>` : ''}<table style="${tableStyle}"><thead>${thead}</thead><tbody>${tbody}</tbody></table>`;
  };

  const parts = [
    `<div style="font-family:Calibri,Arial,sans-serif;color:#17211b;">`,
    `<h3 style="margin:0 0 2px;font-size:12pt;">${escapeHtml(title)}</h3>`,
    subtitle ? `<p style="margin:0 0 10px;font-size:9.5pt;color:#526158;">${escapeHtml(subtitle)}</p>` : '',
    renderTable(anovaTitle, anovaHeaders, anovaRows, new Set(anovaHeaders.map((_, i) => i).slice(1))),
    cvLine ? `<p style="margin:4px 0 12px;font-size:9pt;color:#526158;">${escapeHtml(cvLine)}</p>` : '',
  ];

  for (const sec of sections) {
    const rightSet = new Set(sec.rightCols ?? []);
    parts.push(renderTable(sec.title ?? '', sec.headers ?? [], sec.rows ?? [], rightSet));
    if (sec.note) parts.push(`<p style="margin:2px 0 10px;font-size:9pt;color:#526158;">${escapeHtml(sec.note)}</p>`);
  }

  if (footnote) {
    parts.push(`<p style="margin:6px 0 0;font-size:9pt;color:#526158;">${escapeHtml(footnote)}</p>`);
  }
  parts.push('</div>');
  return parts.join('');
}

/**
 * Copy rich HTML tables + plain text fallback to the clipboard.
 */
export async function copyRichResult(html, plainText) {
  if (typeof ClipboardItem === 'function' && navigator.clipboard?.write) {
    const item = new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([plainText], { type: 'text/plain' }),
    });
    await navigator.clipboard.write([item]);
    return;
  }
  await navigator.clipboard.writeText(plainText);
}
