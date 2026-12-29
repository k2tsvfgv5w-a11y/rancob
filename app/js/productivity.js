// Desktop productivity helpers for Rancob Web (/app/).
// Pure data/SVG/HTML builders are DOM-free so they can be unit-tested in Node.
// Browser helpers keep strict CSP compliance: zero innerHTML, zero inline style=
// on live DOM nodes, and PNG export strictly uses data:image/svg+xml (no blob:).

const BAR_PALETTE = ['#1f6b3a', '#2b8248', '#3c9858', '#52ab6b', '#6ebd82', '#8ccf9b'];
const SVG_NS = 'http://www.w3.org/2000/svg';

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
export function computeBarChartSpec({ title = '', yLabel = '', items = [], errMode = 'sd', fmtStat = (v) => String(v), subtitle = '' }) {
  const safeItems = Array.isArray(items) ? items : [];
  const width = Math.max(560, 120 + safeItems.length * 104);
  const height = subtitle ? 326 : 310;
  const padL = 62;
  const padR = 24;
  const padT = subtitle ? 52 : 36;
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
  const barW = Math.min(58, Math.max(24, slotW * 0.56));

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
    const labelText = `${fmtStat(it.mean)}${it.letters ? ` ${it.letters}` : ''}`;
    return {
      x: Number((cx - barW / 2).toFixed(2)),
      y: Number(barTopY.toFixed(2)),
      w: Number(barW.toFixed(2)),
      h: Number(h.toFixed(2)),
      cx: Number(cx.toFixed(2)),
      fill: BAR_PALETTE[idx % BAR_PALETTE.length],
      errX: Number(cx.toFixed(2)),
      errTopY: Number(errTopY.toFixed(2)),
      errBotY: Number(errBotY.toFixed(2)),
      hasErr,
      labelText,
      labelY: Number(Math.max(padT - 8, topAnchor - 8).toFixed(2)),
      code: String(it.code ?? ''),
      descShort: truncateText(it.desc ?? '', 14),
    };
  });

  return {
    title: String(title),
    subtitle: String(subtitle),
    yLabel: String(yLabel),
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
  const font = 'system-ui, -apple-system, Segoe UI, sans-serif';
  const parts = [
    `<svg xmlns="${SVG_NS}" viewBox="0 0 ${sp.width} ${sp.height}" width="${sp.width}" height="${sp.height}" role="img" aria-label="${escapeXml(aria)}">`,
    `<rect x="0" y="0" width="${sp.width}" height="${sp.height}" rx="8" fill="#ffffff"/>`,
  ];

  if (sp.title) {
    parts.push(`<text x="${sp.padL}" y="20" font-family="${font}" font-size="13" font-weight="700" fill="#17211b">${escapeXml(sp.title)}</text>`);
  }
  if (sp.subtitle) {
    parts.push(`<text x="${sp.padL}" y="36" font-family="${font}" font-size="11" fill="#526158">${escapeXml(sp.subtitle)}</text>`);
  }

  for (const tk of sp.ticks) {
    parts.push(`<line x1="${sp.padL}" y1="${tk.y}" x2="${sp.width - sp.padR}" y2="${tk.y}" stroke="${tk.value === 0 ? '#6c7c72' : '#e0e7e2'}" stroke-width="1"/>`);
    parts.push(`<text x="${sp.padL - 8}" y="${(tk.y + 4).toFixed(2)}" text-anchor="end" font-family="${font}" font-size="11" fill="#526158">${escapeXml(tk.label)}</text>`);
  }

  if (sp.yLabel) {
    const cy = sp.padT + sp.plotH / 2;
    parts.push(`<text x="16" y="${cy.toFixed(2)}" text-anchor="middle" font-family="${font}" font-size="11" font-weight="600" fill="#3a4a40" transform="rotate(-90 16 ${cy.toFixed(2)})">${escapeXml(sp.yLabel)}</text>`);
  }

  for (const b of sp.bars) {
    parts.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="3" fill="${b.fill}"/>`);
    if (b.hasErr) {
      const cap = 6;
      parts.push(`<line x1="${b.errX}" y1="${b.errTopY}" x2="${b.errX}" y2="${b.errBotY}" stroke="#17211b" stroke-width="1.5"/>`);
      parts.push(`<line x1="${(b.errX - cap).toFixed(2)}" y1="${b.errTopY}" x2="${(b.errX + cap).toFixed(2)}" y2="${b.errTopY}" stroke="#17211b" stroke-width="1.5"/>`);
      parts.push(`<line x1="${(b.errX - cap).toFixed(2)}" y1="${b.errBotY}" x2="${(b.errX + cap).toFixed(2)}" y2="${b.errBotY}" stroke="#17211b" stroke-width="1.5"/>`);
    }
    parts.push(`<text x="${b.cx}" y="${b.labelY}" text-anchor="middle" font-family="${font}" font-size="11" font-weight="700" fill="#17211b">${escapeXml(b.labelText)}</text>`);
    parts.push(`<text x="${b.cx}" y="${sp.baselineY + 18}" text-anchor="middle" font-family="${font}" font-size="12" font-weight="700" fill="#17211b">${escapeXml(b.code)}</text>`);
    if (b.descShort) {
      parts.push(`<text x="${b.cx}" y="${sp.baselineY + 34}" text-anchor="middle" font-family="${font}" font-size="10" fill="#526158">${escapeXml(b.descShort)}</text>`);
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
  const font = 'system-ui, -apple-system, Segoe UI, sans-serif';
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

  svg.append(node('rect', { x: 0, y: 0, width: sp.width, height: sp.height, rx: 8, fill: '#ffffff' }));

  if (sp.title) {
    svg.append(node('text', { x: sp.padL, y: 20, 'font-family': font, 'font-size': 13, 'font-weight': 700, fill: '#17211b' }, sp.title));
  }
  if (sp.subtitle) {
    svg.append(node('text', { x: sp.padL, y: 36, 'font-family': font, 'font-size': 11, fill: '#526158' }, sp.subtitle));
  }

  for (const tk of sp.ticks) {
    svg.append(node('line', { x1: sp.padL, y1: tk.y, x2: sp.width - sp.padR, y2: tk.y, stroke: tk.value === 0 ? '#6c7c72' : '#e0e7e2', 'stroke-width': 1 }));
    svg.append(node('text', { x: sp.padL - 8, y: (tk.y + 4).toFixed(2), 'text-anchor': 'end', 'font-family': font, 'font-size': 11, fill: '#526158' }, tk.label));
  }

  if (sp.yLabel) {
    const cy = sp.padT + sp.plotH / 2;
    svg.append(node('text', {
      x: 16,
      y: cy.toFixed(2),
      'text-anchor': 'middle',
      'font-family': font,
      'font-size': 11,
      'font-weight': 600,
      fill: '#3a4a40',
      transform: `rotate(-90 16 ${cy.toFixed(2)})`,
    }, sp.yLabel));
  }

  for (const b of sp.bars) {
    svg.append(node('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 3, fill: b.fill }));
    if (b.hasErr) {
      const cap = 6;
      svg.append(node('line', { x1: b.errX, y1: b.errTopY, x2: b.errX, y2: b.errBotY, stroke: '#17211b', 'stroke-width': 1.5 }));
      svg.append(node('line', { x1: (b.errX - cap).toFixed(2), y1: b.errTopY, x2: (b.errX + cap).toFixed(2), y2: b.errTopY, stroke: '#17211b', 'stroke-width': 1.5 }));
      svg.append(node('line', { x1: (b.errX - cap).toFixed(2), y1: b.errBotY, x2: (b.errX + cap).toFixed(2), y2: b.errBotY, stroke: '#17211b', 'stroke-width': 1.5 }));
    }
    svg.append(node('text', { x: b.cx, y: b.labelY, 'text-anchor': 'middle', 'font-family': font, 'font-size': 11, 'font-weight': 700, fill: '#17211b' }, b.labelText));
    svg.append(node('text', { x: b.cx, y: sp.baselineY + 18, 'text-anchor': 'middle', 'font-family': font, 'font-size': 12, 'font-weight': 700, fill: '#17211b' }, b.code));
    if (b.descShort) {
      svg.append(node('text', { x: b.cx, y: sp.baselineY + 34, 'text-anchor': 'middle', 'font-family': font, 'font-size': 10, fill: '#526158' }, b.descShort));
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
