// Rancob Web <-> cloud research document (the Android app's sync format).
// Pure functions, no DOM and no network, so they can be tested in Node.
//
// The cloud stores one JSON document per experiment: `format`, `version: 1`,
// `schema` (10 or 11), the `experiments` row and the rows of every child table,
// exactly as the Android app keeps them in SQLite (lib/data/research_document.dart).
// Android only accepts a document that it can load and capture back to the same
// canonical text, so this module writes the same columns, the same storage values
// (seconds since epoch, 0/1 booleans, REAL as "11.0"), rows ordered by primary key
// and keys sorted.
//
// The web manages experiments, factors, levels, treatments, plots, input
// parameters, sessions, observations and kept outliers. Everything else in a
// document (photos, plot notes, field journal, derived parameters, extra columns)
// is copied unchanged, minus rows whose parent the web removed.

export const DOC_FORMAT = 'rancob/research-document';
export const DOC_VERSION = 1;
const SCHEMAS = new Set([10, 11]);

export const DOC_TABLES = [
  'factors', 'factor_levels', 'treatments', 'plots', 'parameters', 'observation_sessions',
  'session_parameters', 'observations', 'plot_notes', 'photos', 'outlier_reviews',
  'field_logs', 'field_log_photos', 'activity_plots',
];

// Primary keys, in SQLite pk order (rows are sorted by them).
const PK = {
  factors: ['id'], factor_levels: ['id'], treatments: ['id'], plots: ['id'], parameters: ['id'],
  observation_sessions: ['id'], session_parameters: ['session_id', 'parameter_id'],
  observations: ['id'], plot_notes: ['id'], photos: ['id'],
  outlier_reviews: ['session_id', 'plot_id', 'parameter_id'],
  field_logs: ['id'], field_log_photos: ['id'], activity_plots: ['activity_id', 'plot_id'],
};

// REAL columns: Dart writes 11.0 where JavaScript would write 11.
const REAL = {
  observations: ['value'], outlier_reviews: ['accepted_mean'],
  photos: ['latitude', 'longitude'], field_log_photos: ['latitude', 'longitude'],
};

// Columns that exist only in schema 11, with their default values.
const SCHEMA11 = {
  parameters: { kind: 'input', sym: null, value_type: 'number', default_agg: 'mean', formula: null, parent_id: null },
  treatments: { is_control: 0 },
};

const UID = /^[0-9a-f]{32}$/;
const FACTOR_CODES = ['A', 'B', 'C'];

// ------------------------------------------------------------------ encoding

function real(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('bad real');
  if (Object.is(v, -0)) return '-0.0';
  const s = String(v);
  return Number.isInteger(v) && !/e/.test(s) ? `${s}.0` : s;
}

function plain(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return `[${v.map(plain).join(',')}]`;
  if (typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${plain(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

function row(table, r) {
  const reals = REAL[table] ?? [];
  return `{${Object.keys(r).sort().map((k) =>
    `${JSON.stringify(k)}:${reals.includes(k) ? real(r[k]) : plain(r[k])}`).join(',')}}`;
}

/** Canonical text of a document, byte for byte what the Android app writes. */
export function encodeDocument(doc) {
  const tables = `{${Object.keys(doc.tables).sort().map((t) =>
    `${JSON.stringify(t)}:[${doc.tables[t].map((r) => row(t, r)).join(',')}]`).join(',')}}`;
  return `{"experiment":${plain(doc.experiment)},"format":${JSON.stringify(doc.format)},`
    + `"schema":${doc.schema},"tables":${tables},"version":${doc.version}}`;
}

/** Parses and checks a cloud document. Throws on anything the app would refuse. */
export function parseDocument(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error('json'); }
  if (!d || d.format !== DOC_FORMAT || d.version !== DOC_VERSION || !SCHEMAS.has(d.schema)
    || !d.experiment || typeof d.experiment !== 'object' || !d.tables || typeof d.tables !== 'object') {
    throw new Error('format');
  }
  if (Object.keys(d).some((k) => !['format', 'version', 'schema', 'experiment', 'tables'].includes(k))) throw new Error('format');
  if (!UID.test(d.experiment.id ?? '')) throw new Error('identity');
  const keys = Object.keys(d.tables);
  if (keys.length !== DOC_TABLES.length || DOC_TABLES.some((t) => !Array.isArray(d.tables[t]))) throw new Error('tables');
  return d;
}

// ------------------------------------------------------------------ helpers

const secs = (date) => Math.floor(date.getTime() / 1000);

/** Local midnight of a 'YYYY-MM-DD' date, in seconds. */
function daySecs(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return secs(new Date(y, m - 1, d));
}

function isoDay(seconds) {
  const d = new Date(seconds * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function sortRows(table, rows) {
  const pk = PK[table];
  return rows.sort((a, b) => {
    for (const k of pk) {
      const x = String(a[k]);
      const y = String(b[k]);
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  });
}

/** Keeps a base row's updated_at when nothing else changed. */
function settle(base, next, now) {
  if (!base) return { ...next, ...(('updated_at' in next) ? { updated_at: now } : {}) };
  const merged = { ...base, ...next };
  const changed = Object.keys(next).some((k) => k !== 'updated_at' && plain(base[k]) !== plain(next[k]));
  if ('updated_at' in merged) merged.updated_at = changed ? now : base.updated_at;
  return merged;
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

function isInputParameter(p) {
  return p.kind === undefined || p.kind === null || p.kind === 'input';
}

function scheduleFor(sessions) {
  const days = sessions.filter((s) => !s.harvest && Number.isInteger(s.dap)).map((s) => s.dap).sort((a, b) => a - b);
  if (!days.length && sessions.some((s) => s.harvest)) return JSON.stringify({ type: 'harvest', expectedDap: null });
  return JSON.stringify({ type: 'days', days: [...new Set(days)] });
}

// ------------------------------------------------------------------ cloud -> web

/**
 * Turns a cloud document into a Rancob Web experiment. Ids are kept on every
 * object so a later toDocument() writes the same rows back.
 */
export function fromDocument(doc) {
  const x = doc.experiment;
  const t = doc.tables;
  const factors = [...t.factors].sort((a, b) => a.position - b.position);
  const levelsOf = (f) => t.factor_levels.filter((l) => l.factor_id === f.id).sort((a, b) => a.sort_order - b.sort_order);
  const levelCode = Object.fromEntries(t.factor_levels.map((l) => [l.id, l.code]));
  const treatments = [...t.treatments].sort((a, b) => a.sort_order - b.sort_order).map((r) => {
    const levels = [r.level_a, r.level_b, r.level_c].filter(Boolean).map((id) => levelCode[id]);
    return { id: r.id, code: r.code, description: r.description ?? '', ...(levels.length ? { levels } : {}) };
  });
  const tIndex = Object.fromEntries(treatments.map((tr, i) => [tr.id, i]));
  const parameters = [...t.parameters].filter(isInputParameter).sort((a, b) => a.sort_order - b.sort_order)
    .map((p) => ({ id: p.id, name: p.name, unit: p.unit ?? '', samples: p.samples_per_plot }));
  const pIds = new Set(parameters.map((p) => p.id));
  const sessions = [...t.observation_sessions]
    .sort((a, b) => (a.is_harvest - b.is_harvest) || ((a.dap ?? 1e9) - (b.dap ?? 1e9)) || (a.id < b.id ? -1 : 1))
    .map((s) => ({ id: s.id, dap: s.dap, harvest: !!s.is_harvest }));
  const plots = [...t.plots].sort((a, b) => a.plot_number - b.plot_number)
    .map((p) => ({ id: p.id, n: p.plot_number, t: tIndex[p.treatment_id], rep: p.replicate, block: p.block }));
  const plotN = Object.fromEntries(plots.map((p) => [p.id, p.n]));

  const obs = {};
  for (const o of t.observations) {
    if (!pIds.has(o.parameter_id) || plotN[o.plot_id] === undefined) continue;
    const arr = ((obs[o.session_id] ??= {})[o.parameter_id] ??= {})[plotN[o.plot_id]] ??= [];
    arr[o.sample_no - 1] = o.value;
  }
  for (const bySession of Object.values(obs)) {
    for (const [pid, byPlot] of Object.entries(bySession)) {
      const n = parameters.find((p) => p.id === pid).samples;
      for (const arr of Object.values(byPlot)) {
        for (let i = 0; i < Math.max(n, arr.length); i++) if (arr[i] === undefined) arr[i] = null;
      }
    }
  }

  const kept = {};
  for (const r of t.outlier_reviews) {
    const n = plotN[r.plot_id];
    const vals = (obs[r.session_id]?.[r.parameter_id]?.[n] ?? []).filter((v) => v !== null);
    if (n !== undefined && vals.length && mean(vals) === r.accepted_mean) kept[`${r.session_id}|${r.parameter_id}|${n}`] = true;
  }

  return {
    id: x.id,
    uid: x.uid ?? null,
    title: x.title,
    crop: x.crop ?? '',
    location: x.location ?? '',
    design: String(x.design).toLowerCase(),
    reps: x.replications,
    seed: x.seed,
    createdAt: new Date(x.created_at * 1000).toISOString(),
    plantingDate: isoDay(x.planting_date),
    archived: !!x.archived,
    isSample: !!x.is_sample,
    factors: factors.length >= 2
      ? factors.map((f) => ({ id: f.id, code: f.code, name: f.name, levels: levelsOf(f).map((l) => ({ id: l.id, code: l.code, description: l.description ?? '' })) }))
      : null,
    treatments,
    parameters,
    sessions,
    plots,
    obs,
    kept,
  };
}

// ------------------------------------------------------------------ web -> cloud

/**
 * Turns a Rancob Web experiment into a cloud document.
 *
 * `base` is the document last read from the cloud (or null for a new one). Rows
 * the web does not manage are copied from it; managed rows keep their ids and
 * timestamps when unchanged. Ids the web did not have yet are created and stored
 * on `e` (so save `e` afterwards). Returns { doc, text }.
 */
export function toDocument(e, base = null, { now = new Date(), newId } = {}) {
  const id = newId ?? (() => {
    const b = new Uint8Array(16);
    globalThis.crypto.getRandomValues(b);
    return [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
  });
  const ts = secs(now);
  const bt = base?.tables ?? Object.fromEntries(DOC_TABLES.map((n) => [n, []]));
  const byId = (table) => Object.fromEntries(bt[table].filter((r) => r.id).map((r) => [r.id, r]));
  const out = Object.fromEntries(DOC_TABLES.map((n) => [n, []]));
  const expId = e.id;
  if (!UID.test(expId)) throw new Error('identity');

  // experiment
  const bx = base?.experiment ?? null;
  const factorial = Array.isArray(e.factors) && e.factors.length >= 2;
  const experiment = settle(bx, {
    id: expId,
    title: e.title,
    crop: e.crop ?? '',
    location: e.location ?? '',
    design: e.design === 'rcbd' ? 'RCBD' : 'CRD',
    replications: e.reps,
    seed: e.seed,
    archived: e.archived ? 1 : 0,
    is_sample: e.isSample ? 1 : 0,
    factor_count: factorial ? e.factors.length : 1,
    planting_date: bx && e.plantingDate === isoDay(bx.planting_date) ? bx.planting_date
      : e.plantingDate ? daySecs(e.plantingDate)
        : (bx?.planting_date ?? daySecs(isoDay(secs(new Date(e.createdAt ?? now))))),
    ...(bx ? {} : {
      blocks_as_columns: 0, layout_manual: 0, harvest_dap: null, pic_name: '', supervisor: '',
      uid: e.uid ?? id(), created_at: secs(new Date(e.createdAt ?? now)), updated_at: ts,
    }),
    updated_at: ts,
  }, ts);
  if (!bx) experiment.updated_at = ts;
  e.uid = experiment.uid;

  // factors and levels
  const levelId = {};
  if (factorial) {
    const baseFactors = [...bt.factors].sort((a, b) => a.position - b.position);
    e.factors.forEach((f, pos) => {
      const bf = (f.id && byId('factors')[f.id]) || baseFactors[pos];
      f.id = bf?.id ?? f.id ?? id();
      out.factors.push(settle(bf, {
        id: f.id, experiment_id: expId, code: f.code ?? FACTOR_CODES[pos], name: f.name, position: pos, updated_at: ts,
      }, ts));
      const baseLevels = bt.factor_levels.filter((l) => l.factor_id === f.id);
      f.levels.forEach((l, i) => {
        const bl = (l.id && byId('factor_levels')[l.id]) || baseLevels.find((x) => x.code === l.code);
        l.id = bl?.id ?? l.id ?? id();
        levelId[`${pos}|${l.code}`] = l.id;
        out.factor_levels.push(settle(bl, {
          id: l.id, factor_id: f.id, code: l.code, description: l.description ?? '', sort_order: i, updated_at: ts,
        }, ts));
      });
    });
  }

  // treatments
  const baseTrt = bt.treatments;
  e.treatments.forEach((tr, i) => {
    const b = (tr.id && byId('treatments')[tr.id]) || baseTrt.find((x) => x.code === tr.code);
    tr.id = b?.id ?? tr.id ?? id();
    const lv = factorial ? (tr.levels ?? []).map((code, pos) => levelId[`${pos}|${code}`] ?? null) : [];
    out.treatments.push(settle(b, {
      id: tr.id, experiment_id: expId, code: tr.code, description: tr.description ?? '', sort_order: i,
      level_a: lv[0] ?? null, level_b: lv[1] ?? null, level_c: lv[2] ?? null, updated_at: ts,
    }, ts));
  });

  // plots
  const basePlots = Object.fromEntries(bt.plots.map((p) => [p.plot_number, p]));
  const plotId = {};
  for (const p of e.plots) {
    const b = (p.id && byId('plots')[p.id]) || basePlots[p.n];
    p.id = b?.id ?? p.id ?? id();
    plotId[p.n] = p.id;
    out.plots.push(settle(b, {
      id: p.id, experiment_id: expId, treatment_id: e.treatments[p.t].id, plot_number: p.n,
      replicate: p.rep, block: e.design === 'rcbd' ? (p.block ?? p.rep) : null, updated_at: ts,
    }, ts));
  }

  // sessions
  const sessIds = new Set();
  for (const s of e.sessions) {
    const b = byId('observation_sessions')[s.id];
    sessIds.add(s.id);
    out.observation_sessions.push(settle(b, {
      id: s.id, experiment_id: expId, dap: s.harvest ? (s.dap ?? null) : s.dap, is_harvest: s.harvest ? 1 : 0,
      ...(b ? {} : { completed_at: null }), updated_at: ts,
    }, ts));
  }

  // parameters: web-managed input ones, plus derived ones copied as they are
  const webParam = new Set(e.parameters.map((p) => p.id));
  const baseParams = byId('parameters');
  // Keep the app's order; parameters added on the web go last.
  let order = Math.max(-1, ...bt.parameters.map((p) => p.sort_order)) + 1;
  for (const p of e.parameters) {
    const b = baseParams[p.id];
    out.parameters.push(settle(b, {
      id: p.id, experiment_id: expId, name: p.name, unit: p.unit ?? '', samples_per_plot: p.samples,
      sort_order: b ? b.sort_order : order++, ...(b ? {} : { schedule: scheduleFor(e.sessions) }), updated_at: ts,
    }, ts));
  }
  for (const b of bt.parameters) if (!isInputParameter(b)) out.parameters.push({ ...b });
  const paramIds = new Set(out.parameters.map((p) => p.id));

  // session_parameters: keep the app's links, add links for what the web added or recorded
  const link = new Set(bt.session_parameters
    .filter((r) => sessIds.has(r.session_id) && paramIds.has(r.parameter_id))
    .map((r) => `${r.session_id}|${r.parameter_id}`));
  const baseSess = new Set(bt.observation_sessions.map((s) => s.id));
  const baseParamIds = new Set(bt.parameters.map((p) => p.id));
  for (const s of e.sessions) {
    for (const p of e.parameters) {
      const isNew = !baseSess.has(s.id) || !baseParamIds.has(p.id);
      const recorded = Object.values(e.obs?.[s.id]?.[p.id] ?? {}).some((arr) => arr.some((v) => v !== null));
      if (isNew || recorded) link.add(`${s.id}|${p.id}`);
    }
  }
  for (const k of link) {
    const [session_id, parameter_id] = k.split('|');
    out.session_parameters.push({ session_id, parameter_id });
  }

  // observations
  const baseObs = Object.fromEntries(bt.observations.map((o) => [`${o.session_id}|${o.parameter_id}|${o.plot_id}|${o.sample_no}`, o]));
  for (const [sid, bySession] of Object.entries(e.obs ?? {})) {
    if (!sessIds.has(sid)) continue;
    for (const [pid, byPlot] of Object.entries(bySession)) {
      if (!webParam.has(pid)) continue;
      for (const [n, arr] of Object.entries(byPlot)) {
        const plot = plotId[n];
        if (!plot) continue;
        arr.forEach((v, i) => {
          if (v === null || v === undefined) return;
          const b = baseObs[`${sid}|${pid}|${plot}|${i + 1}`];
          if (b && b.value === v) { out.observations.push({ ...b }); return; }
          out.observations.push({
            ...(b ?? {}), id: b?.id ?? id(), session_id: sid, parameter_id: pid, plot_id: plot,
            sample_no: i + 1, value: v, recorded_at: ts, updated_at: ts,
          });
        });
      }
    }
  }
  for (const o of bt.observations) if (!webParam.has(o.parameter_id)) out.observations.push({ ...o });

  // kept outliers
  const baseReview = Object.fromEntries(bt.outlier_reviews.map((r) => [`${r.session_id}|${r.parameter_id}|${r.plot_id}`, r]));
  for (const key of Object.keys(e.kept ?? {})) {
    if (!e.kept[key]) continue;
    const [sid, pid, n] = key.split('|');
    const plot = plotId[n];
    const vals = (e.obs?.[sid]?.[pid]?.[n] ?? []).filter((v) => v !== null);
    if (!plot || !sessIds.has(sid) || !webParam.has(pid) || !vals.length) continue;
    const m = mean(vals);
    const b = baseReview[`${sid}|${pid}|${plot}`];
    out.outlier_reviews.push(b && b.accepted_mean === m ? { ...b }
      : { session_id: sid, plot_id: plot, parameter_id: pid, accepted_mean: m, reviewed_at: ts });
  }
  for (const r of bt.outlier_reviews) if (!webParam.has(r.parameter_id)) out.outlier_reviews.push({ ...r });

  // tables the web does not manage: copied, minus rows whose parent is gone
  const plotIds = new Set(Object.values(plotId));
  const alive = (r) => (!('session_id' in r) || sessIds.has(r.session_id)) && (!('plot_id' in r) || plotIds.has(r.plot_id));
  out.plot_notes = bt.plot_notes.filter(alive).map((r) => ({ ...r }));
  out.photos = bt.photos.filter(alive).map((r) => ({ ...r }));
  out.field_logs = bt.field_logs.map((r) => ({ ...r }));
  const logIds = new Set(out.field_logs.map((r) => r.id));
  out.field_log_photos = bt.field_log_photos.filter((r) => logIds.has(r.log_id)).map((r) => ({ ...r }));
  out.activity_plots = bt.activity_plots.filter((r) => logIds.has(r.activity_id) && plotIds.has(r.plot_id)).map((r) => ({ ...r }));

  // schema 11 only while something uses its columns (same rule as the app)
  const uses11 = out.parameters.some((r) => Object.entries(SCHEMA11.parameters).some(([k, d]) => k in r ? r[k] !== d : false))
    || out.treatments.some((r) => 'is_control' in r && r.is_control !== 0);
  for (const [table, defaults] of Object.entries(SCHEMA11)) {
    out[table] = out[table].map((r) => {
      const c = { ...r };
      for (const [k, d] of Object.entries(defaults)) {
        if (uses11) { if (!(k in c)) c[k] = d; } else delete c[k];
      }
      return c;
    });
  }

  // Managed tables are rebuilt, so sort them; copied tables keep the app's order.
  for (const n of ['factors', 'factor_levels', 'treatments', 'plots', 'parameters', 'observation_sessions',
    'session_parameters', 'observations', 'outlier_reviews']) sortRows(n, out[n]);
  const doc = { format: DOC_FORMAT, version: DOC_VERSION, schema: uses11 ? 11 : 10, experiment, tables: out };
  return { doc, text: encodeDocument(doc) };
}
