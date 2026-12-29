// Rancob Web views. Each view returns a DOM node; `ctx` carries the shared services.
import * as M from './model.js';
import { h, append, clear, download, slug } from './dom.js';
import {
  parsePasteGrid,
  computeGroupStats,
  buildBarChartSvg,
  createBarChartElement,
  downloadChartSvg,
  downloadChartPng,
  buildResultHtml,
  copyRichResult,
} from './productivity.js';

const TESTS = ['dmrt', 'tukey', 'lsd'];
const NEW_ROW = () => ({ code: '', description: '' });
export const BETA_CTA_KEY = 'rancob_web_beta_cta_dismissed';

export function createViews(ctx) {
  const isPro = () => Boolean(ctx.isPro?.());
  const { core, store, t } = ctx;
  const fmt = () => ctx.fmt();
  const sels = new Map(); // per-experiment UI selection (session, parameter, test, alpha, factorial view)
  let betaCtaDismissedMem = false;

  function betaStorage() {
    if ('storage' in ctx) return ctx.storage;
    try { return globalThis.localStorage ?? null; } catch { return null; }
  }

  function isBetaCtaDismissed() {
    if (betaCtaDismissedMem) return true;
    try {
      return betaStorage()?.getItem(BETA_CTA_KEY) === '1';
    } catch {
      return false;
    }
  }

  function dismissBetaCta() {
    betaCtaDismissedMem = true;
    try {
      betaStorage()?.setItem(BETA_CTA_KEY, '1');
    } catch { /* storage unavailable: keep dismissed in session memory */ }
    ctx.rerender();
  }

  function betaCallout(where) {
    if (isBetaCtaDismissed()) return null;
    const titleKey = where === 'analysis' ? 'betaCta.analysisTitle' : 'betaCta.layoutTitle';
    return h('aside', { class: 'beta-callout', 'data-beta-cta': where, 'aria-label': t('betaCta.kicker') },
      h('div', { class: 'beta-callout-body' },
        h('p', { class: 'beta-callout-kicker' }, t('betaCta.kicker')),
        h('strong', { class: 'beta-callout-title' }, t(titleKey)),
        h('p', { class: 'beta-callout-text' }, t('betaCta.body'))),
      h('div', { class: 'beta-callout-actions' },
        h('a', { class: 'btn primary beta-callout-btn', href: '../penguji/' }, t('betaCta.action')),
        h('button', {
          type: 'button',
          class: 'beta-callout-dismiss',
          'aria-label': t('betaCta.dismissAria'),
          onclick: dismissBetaCta,
        }, '× ', t('betaCta.dismiss'))));
  }

  // ---------------------------------------------------------------- shared

  const sortedSessions = (e) => [...e.sessions].sort((a, b) => (a.dap ?? 1e9) - (b.dap ?? 1e9));

  function sessionLabel(e, s) {
    if (s.harvest) return s.dap !== null && s.dap !== undefined ? t('entry.harvestDap', { dap: s.dap }) : t('entry.harvestLabel');
    if (s.dap !== null && s.dap !== undefined) return t('entry.dapLabel', { dap: s.dap });
    return t('entry.obsLabel', { n: sortedSessions(e).indexOf(s) + 1 });
  }

  function selFor(e) {
    let s = sels.get(e.id);
    if (!s) sels.set(e.id, (s = { sid: null, pid: null, test: 'dmrt', alpha: 0.05, view: null, focusPlot: null, errMode: 'sd', chartStyle: 'color', lastPaste: null }));
    const sessions = sortedSessions(e);
    if (!sessions.some((x) => x.id === s.sid)) s.sid = sessions[0]?.id ?? null;
    if (!e.parameters.some((x) => x.id === s.pid)) s.pid = e.parameters[0]?.id ?? null;
    return s;
  }

  const designName = (e, full = false) => {
    const base = t(`design.${e.design}${full ? '.full' : ''}`);
    return M.isFactorial(e) ? `${t('design.factorial', { n: e.factors.length })} · ${base}` : base;
  };

  const alphaText = (a) => (ctx.lang() === 'id' ? String(a).replace('.', ',') : String(a));

  const tag = (text, cls = '') => h('span', { class: `pill ${cls}`.trim() }, text);

  function field(label, input, hint) {
    return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, hint ? h('span', { class: 'field-hint' }, hint) : null);
  }

  function tableWrap(...kids) {
    return h('div', { class: 'table-scroll' }, ...kids);
  }

  const treatmentDesc = (e, code) => e.treatments.find((x) => x.code === code)?.description ?? '';

  function colorIndex(e, plot) {
    if (M.isFactorial(e)) {
      const a = e.factors[0].levels.findIndex((l) => l.code === e.treatments[plot.t].levels[0]);
      return Math.max(a, 0) % 8;
    }
    return plot.t % 8;
  }

  // ------------------------------------------------------------------ cloud (W3)

  let cloudBusyId = null;
  let freeLimitExpId = null;

  const cloudRoleText = (role) => (
    role === 'owner' ? t('cloud.roleOwner') : role === 'editor' ? t('cloud.roleEditor') : t('cloud.roleViewer')
  );

  async function doSaveToCloud(e, { overwrite = false } = {}) {
    if (!ctx.cloud || cloudBusyId) return;
    cloudBusyId = e.id;
    if (freeLimitExpId === e.id) freeLimitExpId = null;
    ctx.rerender();
    const fn = overwrite ? ctx.cloud.overwriteWithLocal : ctx.cloud.saveExperiment;
    const r = await fn(e, { onIdsAssigned: () => store.save() });
    cloudBusyId = null;
    if (r.ok) {
      ctx.say(t('cloud.savedOk', { rev: r.meta.revision }));
      ctx.refreshCloudList?.();
      return;
    }
    if (r.error === 'conflict') {
      ctx.rerender();
      return;
    }
    if (r.error === 'freeLimit') {
      freeLimitExpId = e.id;
      ctx.rerender();
      return;
    }
    const errKey = r.error === 'readOnly'
      ? 'cloud.errReadOnly'
      : r.error === 'auth'
        ? 'cloud.errAuth'
        : r.error === 'network'
          ? 'cloud.errNetwork'
          : 'cloud.errServer';
    ctx.say(t(errKey), true);
    ctx.rerender();
  }

  function doAcceptCloudVersion(expId) {
    if (!ctx.cloud) return;
    const conflict = ctx.cloud.getConflict?.(expId);
    const existing = store.find(expId);
    if (conflict && !conflict.serverDeleted && existing && ctx.cloud.hasLocalChanges(existing) && !confirm(t('cloud.replaceLocalConfirm'))) {
      return;
    }
    const r = ctx.cloud.acceptCloudVersion(expId);
    if (!r.ok) {
      ctx.say(t('cloud.errServer'), true);
      ctx.rerender();
      return;
    }
    if (r.deletedOnServer) {
      ctx.say(t('cloud.deletedRemote'));
      ctx.refreshCloudList?.();
      return;
    }
    if (!r.experiment.archived && (!existing || existing.archived) && !M.canActivate(core, store.state, isPro())) {
      r.experiment.archived = true;
    }
    store.upsert(r.experiment);
    ctx.say(t('cloud.loadedRev', { rev: r.meta.revision }));
    ctx.refreshCloudList?.();
  }

  async function doOpenFromCloud(id, { navigate = true } = {}) {
    if (!ctx.cloud || cloudBusyId) return;
    const before = store.find(id);
    const hadChanges = Boolean(before && ctx.cloud.hasLocalChanges(before));
    if (hadChanges && !confirm(t('cloud.replaceLocalConfirm'))) return;
    const beforeSnap = before ? JSON.stringify(before) : null;

    cloudBusyId = id;
    ctx.rerender();
    const r = await ctx.cloud.openDocument(id, { commit: false });
    cloudBusyId = null;
    if (!r.ok) {
      const errKey = r.error === 'auth'
        ? 'cloud.errAuth'
        : r.error === 'network'
          ? 'cloud.errNetwork'
          : 'cloud.errServer';
      ctx.say(t(errKey), true);
      ctx.rerender();
      return;
    }

    const current = store.find(id);
    const changedInFlight = Boolean(current && (beforeSnap === null || JSON.stringify(current) !== beforeSnap));
    if (changedInFlight && ctx.cloud.hasLocalChanges(current) && !confirm(t('cloud.replaceLocalConfirm'))) {
      ctx.rerender();
      return;
    }

    r.commit?.();
    const existing = store.find(id);
    let archivedOnOpen = false;
    if (!r.experiment.archived && (!existing || existing.archived) && !M.canActivate(core, store.state, isPro())) {
      r.experiment.archived = true;
      archivedOnOpen = true;
    }
    store.upsert(r.experiment);
    ctx.say(archivedOnOpen ? t('cloud.openedArchived') : t('cloud.loadedRev', { rev: r.meta.revision }));
    if (navigate) ctx.go(`#/e/${id}/layout`);
    else ctx.rerender();
  }

  async function doDeleteFromCloud(id, knownRevision = null) {
    if (!ctx.cloud || cloudBusyId) return;
    if (!confirm(t('cloud.deleteConfirm'))) return;
    cloudBusyId = id;
    ctx.rerender();
    const r = await ctx.cloud.deleteFromCloud(id, knownRevision);
    cloudBusyId = null;
    if (r.ok) {
      if (freeLimitExpId === id) freeLimitExpId = null;
      ctx.say(t('cloud.deletedOk'));
      ctx.refreshCloudList?.();
      return;
    }
    const errKey = r.error === 'readOnly'
      ? 'cloud.errReadOnly'
      : r.error === 'network'
        ? 'cloud.errNetwork'
        : 'cloud.errServer';
    ctx.say(t(errKey), true);
    ctx.rerender();
  }

  function pt402NoticeEl(expId) {
    if (freeLimitExpId !== expId) return null;
    return h('div', { class: 'pt402-box', role: 'alert' },
      h('strong', {}, t('cloud.freeLimitTitle')),
      h('span', {}, t('cloud.freeLimitBody'), ' ',
        h('a', { href: '../akun/#pro' }, t('cloud.freeLimitCta'))));
  }

  function conflictNoticeEl(e) {
    const conflict = ctx.cloud?.getConflict(e.id);
    if (!conflict) return null;
    const canOverwrite = (conflict.role === 'owner' || conflict.role === 'editor')
      && (!conflict.serverDeleted || conflict.role === 'owner');
    const busy = cloudBusyId === e.id;
    return h('div', { class: 'cloud-conflict', role: 'alert' },
      h('strong', {}, t(conflict.serverDeleted ? 'cloud.conflictDeleted' : 'cloud.conflictTitle', { rev: conflict.serverRevision })),
      h('span', { class: 'muted small' }, t('cloud.conflictBody')),
      h('div', { class: 'row-actions' },
        h('button', {
          type: 'button',
          class: 'btn primary small-btn',
          disabled: busy,
          onclick: () => doAcceptCloudVersion(e.id),
        }, t('cloud.useCloud')),
        canOverwrite
          ? h('button', {
            type: 'button',
            class: 'btn ghost small-btn',
            disabled: busy,
            onclick: () => doSaveToCloud(e, { overwrite: true }),
          }, t('cloud.overwriteLocal'))
          : null));
  }

  function cloudBar(e) {
    if (!ctx.cloud || e.isSample) return null;
    const acct = ctx.user?.();
    if (!acct) {
      return h('div', { class: 'cloud-bar' },
        h('div', { class: 'cloud-bar-info' },
          h('span', { class: 'muted' }, t('cloud.signInHint'))),
        h('div', { class: 'cloud-bar-actions' },
          h('a', { class: 'btn ghost small-btn', href: '../akun/' }, t('cloud.signInBtn'))));
    }
    const meta = ctx.cloud.getMeta(e.id);
    const busy = cloudBusyId === e.id;
    const isViewer = meta?.role === 'viewer';
    const dirty = meta ? ctx.cloud.hasLocalChanges(e) : true;
    const statusLabel = !meta
      ? t('cloud.statusUnsaved')
      : isViewer
        ? t('cloud.statusReadOnly', { rev: meta.revision })
        : dirty
          ? t('cloud.statusModified', { rev: meta.revision })
          : t('cloud.statusSynced', { rev: meta.revision });

    return h('div', {},
      h('div', { class: 'cloud-bar' },
        h('div', { class: 'cloud-bar-info' },
          tag(meta ? cloudRoleText(meta.role) : t('cloud.localBadge'), 'soft'),
          h('span', {}, statusLabel)),
        h('div', { class: 'cloud-bar-actions' },
          meta
            ? h('button', {
              type: 'button',
              class: 'btn ghost small-btn',
              disabled: busy,
              onclick: () => doOpenFromCloud(e.id, { navigate: false }),
            }, t('cloud.reloadBtn'))
            : null,
          isViewer
            ? null
            : h('button', {
              type: 'button',
              class: 'btn primary small-btn',
              disabled: busy,
              onclick: () => doSaveToCloud(e),
            }, busy ? t('cloud.saving') : t(meta ? 'cloud.updateBtn' : 'cloud.saveBtn')))),
      pt402NoticeEl(e.id),
      conflictNoticeEl(e));
  }

  function cloudAccountSection() {
    const acct = ctx.user?.();
    if (!acct || !ctx.cloudList) return null;
    const f = fmt();
    const list = ctx.cloudList;

    return h('section', { class: 'cloud-section', 'aria-labelledby': 'h-cloud-list' },
      h('div', { class: 'cloud-head' },
        h('h2', { id: 'h-cloud-list' }, t('cloud.listTitle')),
        h('button', {
          type: 'button',
          class: 'btn ghost sm',
          disabled: list.loading,
          onclick: () => ctx.refreshCloudList?.(),
        }, list.loading ? t('cloud.loading') : t('cloud.refresh'))),
      list.error
        ? h('div', { class: 'card note small', role: 'alert' }, t(list.error === 'network' ? 'cloud.errNetwork' : 'cloud.errServer'))
        : list.loading && !list.loaded
          ? h('p', { class: 'muted small' }, t('cloud.loading'))
          : list.items.length === 0
            ? h('div', { class: 'empty-panel' }, h('p', { class: 'muted' }, t('cloud.listEmpty')))
            : h('div', { class: 'cloud-list' }, list.items.map((item) => {
              const localExp = store.find(item.id);
              const localMeta = ctx.cloud.getMeta(item.id);
              const hasRemoteUpdate = Boolean(localExp && item.revision > (localMeta?.revision ?? 0));
              const busy = cloudBusyId === item.id;
              return h('div', { class: 'cloud-row' },
                h('div', { class: 'cloud-row-main' },
                  h('div', { class: 'cloud-row-title' }, item.title),
                  h('div', { class: 'cloud-row-sub' },
                    tag(cloudRoleText(item.role), 'soft'),
                    h('span', {}, t('cloud.revShort', { rev: item.revision })),
                    item.updatedAt ? h('span', {}, `· ${f.date(item.updatedAt)}`) : null,
                    localExp
                      ? tag(t(hasRemoteUpdate ? 'cloud.remoteNewerBadge' : 'cloud.inBrowserBadge'), hasRemoteUpdate ? 'accent' : 'soft')
                      : null)),
                h('div', { class: 'row-actions' },
                  !localExp
                    ? h('button', {
                      type: 'button',
                      class: 'btn primary small-btn',
                      disabled: busy,
                      onclick: () => doOpenFromCloud(item.id, { navigate: true }),
                    }, busy ? t('cloud.opening') : t('cloud.openHere'))
                    : hasRemoteUpdate
                      ? h('button', {
                        type: 'button',
                        class: 'btn primary small-btn',
                        disabled: busy,
                        onclick: () => doOpenFromCloud(item.id, { navigate: true }),
                      }, busy ? t('cloud.opening') : t('cloud.pullLatest'))
                      : h('a', { class: 'btn ghost small-btn', href: `#/e/${item.id}/layout` }, t('cloud.openLocal')),
                  item.role === 'owner'
                    ? h('button', {
                      type: 'button',
                      class: 'btn ghost danger-btn small-btn',
                      disabled: busy,
                      onclick: () => doDeleteFromCloud(item.id, item.revision),
                    }, t('cloud.deleteBtn'))
                    : null));
            })));
  }

  // ------------------------------------------------------------------ home

  let homeQuery = '';
  let homeFilter = 'all'; // 'all' | 'active' | 'archive'

  function home() {
    const { experiments } = store.state;
    const limit = ctx.info.freeActiveLimit;
    const active = M.activeCount(store.state);
    const example = experiments.find((e) => e.isSample);
    const acct = ctx.user?.();

    let totalFilled = 0;
    let totalPlots = 0;
    for (const e of experiments) {
      if (e.archived) continue;
      const sessions = sortedSessions(e);
      if (e.parameters.length && sessions.length) {
        const p = M.progress(e, sessions[0].id, e.parameters[0].id);
        totalFilled += p.filled;
        totalPlots += p.total;
      }
    }

    const fileInput = h('input', {
      type: 'file', accept: '.json,application/json', class: 'sr', tabindex: '-1', 'aria-label': t('home.import'),
      onchange: async () => {
        const file = fileInput.files[0];
        if (!file) return;
        try {
          const e = M.fromBackup(await file.text());
          if (!M.canActivate(core, store.state, isPro())) e.archived = true;
          store.add(e);
          ctx.say(e.archived ? t('home.importArchived') : t('home.importOk'));
          ctx.go(`#/e/${e.id}/layout`);
        } catch {
          ctx.say(t('home.importFail'), true);
        }
        fileInput.value = '';
      },
    });

    const card = (e) => {
      const sessions = sortedSessions(e);
      const prog = e.parameters.length && sessions.length ? M.progress(e, sessions[0].id, e.parameters[0].id) : null;
      const pct = prog && prog.total > 0 ? Math.round((prog.filled / prog.total) * 100) : 0;
      const meta = t('home.cardMeta', { t: e.treatments.length, r: e.reps, p: e.plots.length });
      const cloudMeta = !e.isSample ? ctx.cloud?.getMeta(e.id) : null;
      const canQuickSave = Boolean(acct && ctx.cloud && !e.isSample && cloudMeta?.role !== 'viewer');
      const busy = cloudBusyId === e.id;

      return h('div', {},
        h('article', { class: `exp-card${e.archived ? ' archived' : ''}` },
          h('a', { class: 'exp-card-main', href: `#/e/${e.id}/layout` },
            h('div', { class: 'exp-tags' },
              tag(designName(e)),
              e.crop ? tag(e.crop, 'soft') : null,
              cloudMeta ? tag(t('cloud.syncedTag', { rev: cloudMeta.revision }), 'soft') : null,
              e.isSample ? tag(t('tag.example'), 'accent') : null,
              e.archived ? tag(t('tag.archived'), 'accent') : null),
            h('h3', { class: 'exp-card-title' }, e.title),
            h('p', { class: 'exp-card-sub' }, [e.location, meta].filter(Boolean).join(' · ')),
            prog ? h('div', { class: 'exp-prog-wrap' },
              h('div', { class: 'exp-prog-head' },
                h('span', { class: 'muted small' }, t('home.progress', prog)),
                h('strong', { class: 'exp-pct' }, `${pct}%`)),
              h('progress', { class: 'exp-bar', value: String(pct), max: '100' })) : null),
          h('div', { class: `exp-card-foot${canQuickSave ? ' with-cloud' : ''}` },
            h('a', { class: 'exp-qlink', href: `#/e/${e.id}/layout` }, t('home.quickLayout')),
            h('a', { class: 'exp-qlink', href: `#/e/${e.id}/entry` }, t('home.quickEntry')),
            h('a', { class: 'exp-qlink primary', href: `#/e/${e.id}/analysis` }, t('home.quickAnalysis')),
            canQuickSave
              ? h('button', {
                type: 'button',
                class: 'exp-qbtn',
                disabled: busy,
                onclick: () => doSaveToCloud(e),
              }, busy ? t('cloud.saving') : t(cloudMeta ? 'cloud.updateShort' : 'cloud.saveBtn'))
              : null)),
        pt402NoticeEl(e.id),
        conflictNoticeEl(e));
    };

    const q = homeQuery.trim().toLowerCase();
    const visible = experiments
      .filter((e) => {
        if (homeFilter === 'active' && e.archived) return false;
        if (homeFilter === 'archive' && !e.archived) return false;
        if (!q) return true;
        return `${e.title} ${e.crop ?? ''} ${e.location ?? ''}`.toLowerCase().includes(q);
      })
      .sort((a, b) => Number(Boolean(a.archived)) - Number(Boolean(b.archived)));

    const filterPill = (key, labelKey) => h('button', {
      type: 'button',
      class: 'chip',
      'aria-pressed': String(homeFilter === key),
      onclick: () => { homeFilter = key; ctx.rerender(); },
    }, t(labelKey));

    const searchInput = h('input', {
      id: 'home-search',
      name: 'home-search',
      type: 'text',
      class: 'dash-search',
      placeholder: t('home.searchPh'),
      value: homeQuery,
      oninput: (ev) => { homeQuery = ev.target.value; ctx.rerender(); },
    });

    const plotPct = totalPlots > 0 ? Math.round((totalFilled / totalPlots) * 100) : 0;

    return h('div', { class: 'dash-page' },
      h('div', { class: 'dash-head' },
        h('div', {},
          h('h1', {}, t('home.title')),
          h('p', { class: 'lead' }, t('home.lead'))),
        h('div', { class: 'dash-actions' },
          example
            ? h('a', { class: 'btn ghost sm', href: `#/e/${example.id}/analysis` }, t('home.openExample'))
            : h('button', { class: 'btn ghost sm', type: 'button', onclick: () => {
              const e = store.add(M.makeExample(core, ctx.lang()));
              const s = selFor(e);
              s.test = 'dmrt';
              ctx.go(`#/e/${e.id}/analysis`);
            } }, t('home.example')),
          h('button', { class: 'btn ghost sm', type: 'button', onclick: () => fileInput.click() }, t('home.import')),
          fileInput)),

      store.persistent ? null : h('div', { class: 'card note', role: 'alert' }, t('home.noStorage')),

      h('section', { class: 'kpi-strip', 'aria-label': t('home.title') },
        h('div', { class: 'kpi-box' },
          h('span', { class: 'kpi-k' }, t('home.kpiActive')),
          h('strong', { class: 'kpi-v' }, isPro() ? `${active}` : `${active} / ${limit}`),
          isPro() ? h('span', { class: 'kpi-sub' }, t('home.proUnlimited'))
            : h('progress', { class: 'exp-bar', value: String(Math.min(active, limit)), max: String(limit) })),
        h('div', { class: 'kpi-box' },
          h('span', { class: 'kpi-k' }, t('home.kpiPlots')),
          h('strong', { class: 'kpi-v' }, totalPlots ? `${totalFilled} / ${totalPlots}` : '0'),
          h('span', { class: 'kpi-sub' }, totalPlots ? `${plotPct}%` : '—')),
        h('div', { class: 'kpi-box' },
          h('span', { class: 'kpi-k' }, t('home.kpiTotal')),
          h('strong', { class: 'kpi-v' }, String(experiments.length)),
          h('span', { class: 'kpi-sub' }, isPro() ? t('home.proPlan') : t('home.limit', { active, limit }))),
        h('a', { class: 'kpi-box kpi-cta', href: '../akun/' },
          h('span', { class: 'kpi-k' }, t(acct?.email ? 'home.kpiSignedIn' : 'home.kpiAccount')),
          h('strong', { class: 'kpi-v kpi-v-sm' }, acct?.email || t('home.kpiAccountCta')),
          h('span', { class: 'kpi-sub' }, acct?.email ? t('home.kpiManageAccount') : t('home.kpiAccountSub')))),

      h('div', { class: 'dash-toolbar' },
        searchInput,
        h('div', { class: 'dash-filters' },
          filterPill('all', 'home.filterAll'),
          filterPill('active', 'home.filterActive'),
          filterPill('archive', 'home.filterArchive'))),

      experiments.length === 0
        ? h('div', { class: 'empty-panel' }, h('p', { class: 'muted' }, t('home.empty')))
        : visible.length === 0
          ? h('div', { class: 'empty-panel' }, h('p', { class: 'muted' }, t('home.noMatch')))
          : h('div', { class: 'exp-list' }, visible.map(card)),

      cloudAccountSection(),

      h('div', { class: 'local-strip' },
        h('strong', {}, t('home.localTitle')),
        h('span', {}, ' — ', t('home.localBody'), isPro() ? '' : ` ${t('home.limitNote')}`)));
  }

  // ------------------------------------------------------------------- new

  let form = null;

  function newExperiment() {
    if (!form) form = M.emptyForm();
    const limitReached = !M.canActivate(core, store.state, isPro());
    const root = h('div', {});
    let showErrors = false;

    const render = () => {
      const f = form;
      const nTrt = M.treatmentsOf(f).length;
      const summary = h('p', { class: 'summary', 'aria-live': 'polite' });
      const updateSummary = () => {
        const n = M.treatmentsOf(f).length;
        summary.textContent = t('new.summary', { t: n, r: f.reps || 0, p: n * (f.reps || 0) });
      };
      updateSummary();

      const text = (key, label, extra = {}) => field(label, h('input', {
        type: 'text', value: f[key], autocomplete: 'off', ...extra,
        oninput: (ev) => { f[key] = ev.target.value; },
      }));

      const rows = (list, codeLabel, onRemove, min = 2) => list.map((row, i) => h('div', { class: 'row-3' },
        h('input', { type: 'text', value: row.code, 'aria-label': `${codeLabel} ${i + 1}`, placeholder: codeLabel, autocomplete: 'off', oninput: (ev) => { row.code = ev.target.value; updateSummary(); } }),
        h('input', { type: 'text', value: row.description, 'aria-label': `${t('new.desc')} ${i + 1}`, placeholder: t('new.desc'), autocomplete: 'off', oninput: (ev) => { row.description = ev.target.value; } }),
        h('button', { class: 'btn ghost small-btn', type: 'button', disabled: list.length <= min, onclick: () => { onRemove(i); render(); } }, t('new.remove'))));

      const factorBlocks = [];
      if (f.factorCount > 1) {
        for (let i = 0; i < f.factorCount; i++) {
          const fac = f.factors[i];
          const code = M.FACTOR_CODES[i];
          factorBlocks.push(h('fieldset', { class: 'card' },
            h('legend', {}, `${code}`),
            field(t('new.factorName', { f: code }), h('input', { type: 'text', value: fac.name, placeholder: t('new.factorNameHint'), autocomplete: 'off', oninput: (ev) => { fac.name = ev.target.value; } })),
            h('p', { class: 'field-label' }, t('new.levels', { f: code })),
            rows(fac.levels, t('new.levelCode'), (k) => fac.levels.splice(k, 1)),
            h('button', { class: 'btn ghost small-btn', type: 'button', onclick: () => { fac.levels.push(NEW_ROW()); render(); } }, t('new.addLevel'))));
        }
      }

      const errs = showErrors ? M.validateForm(f) : [];
      append(clear(root),
        h('p', {}, h('a', { href: '#/' }, `← ${t('new.back')}`)),
        h('h1', {}, t('new.title')),
        limitReached ? h('div', { class: 'card note', role: 'alert' }, t('new.limitBlock', { limit: ctx.info.freeActiveLimit })) : null,
        h('form', { novalidate: true, onsubmit: (ev) => {
          ev.preventDefault();
          if (limitReached) return;
          showErrors = true;
          if (M.validateForm(f).length) { render(); root.querySelector('.problems')?.focus(); return; }
          const e = store.add(M.makeExperiment(core, f));
          form = null;
          ctx.go(`#/e/${e.id}/layout`);
        } },
        h('div', { class: 'card' },
          h('h2', {}, t('new.info')),
          text('title', t('new.expTitle'), { required: true, maxlength: 120 }),
          h('div', { class: 'row-2' }, text('crop', t('new.crop'), { maxlength: 60 }), text('location', t('new.location'), { maxlength: 80 }))),
        h('div', { class: 'card' },
          h('h2', {}, t('new.design')),
          h('div', { class: 'row-2' },
            field(t('new.design'), h('select', { onchange: (ev) => { f.design = ev.target.value; render(); } },
              ['rcbd', 'crd'].map((d) => h('option', { value: d, selected: f.design === d }, t(`design.${d}.full`))))),
            field(t('new.reps'), h('input', { type: 'number', min: 2, max: M.MAX_REPS, step: 1, value: f.reps, inputmode: 'numeric',
              oninput: (ev) => { f.reps = ev.target.value === '' ? 0 : Number(ev.target.value); updateSummary(); } }))),
          field(t('new.factors'), h('select', { onchange: (ev) => { f.factorCount = Number(ev.target.value); render(); } },
            [1, 2, 3].map((n) => h('option', { value: n, selected: f.factorCount === n }, t(`new.factors${n}`)))))),
        f.factorCount === 1
          ? h('div', { class: 'card' }, h('h2', {}, t('new.treatments')),
            rows(f.treatments, t('new.code'), (k) => f.treatments.splice(k, 1)),
            h('button', { class: 'btn ghost small-btn', type: 'button', onclick: () => { f.treatments.push({ code: `P${f.treatments.length + 1}`, description: '' }); render(); } }, t('new.addTreatment')))
          : factorBlocks,
        h('div', { class: 'card' },
          h('h2', {}, t('new.params')),
          f.parameters.map((p, i) => h('div', { class: 'row-4' },
            h('input', { type: 'text', value: p.name, 'aria-label': `${t('new.paramName')} ${i + 1}`, placeholder: t('new.paramNameHint'), autocomplete: 'off', oninput: (ev) => { p.name = ev.target.value; } }),
            h('input', { type: 'text', value: p.unit, 'aria-label': `${t('new.unit')} ${i + 1}`, placeholder: t('new.unit'), autocomplete: 'off', oninput: (ev) => { p.unit = ev.target.value; } }),
            h('input', { type: 'number', min: 1, max: M.MAX_SAMPLES, step: 1, value: p.samples, 'aria-label': `${t('new.samples')} ${i + 1}`, title: t('new.samples'),
              oninput: (ev) => { p.samples = ev.target.value === '' ? 0 : Number(ev.target.value); } }),
            h('button', { class: 'btn ghost small-btn', type: 'button', disabled: f.parameters.length <= 1, onclick: () => { f.parameters.splice(i, 1); render(); } }, t('new.remove')))),
          h('p', { class: 'field-hint' }, t('new.samples')),
          h('button', { class: 'btn ghost small-btn', type: 'button', onclick: () => { f.parameters.push({ name: '', unit: '', samples: 1 }); render(); } }, t('new.addParam'))),
        h('div', { class: 'card' },
          h('h2', {}, t('new.sessions')),
          field(t('new.dap'), h('input', { type: 'text', value: f.dapList, inputmode: 'numeric', placeholder: '14, 28, 42', autocomplete: 'off', oninput: (ev) => { f.dapList = ev.target.value; } }), t('new.dapHint')),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.harvest, onchange: (ev) => { f.harvest = ev.target.checked; } }), t('new.harvest'))),
        errs.length ? h('div', { class: 'card note problems', tabindex: '-1', role: 'alert' }, h('strong', {}, t('new.problems')), h('ul', {}, errs.map((x) => h('li', {}, t(x.key, x.params))))) : null,
        summary,
        h('button', { class: 'btn primary', type: 'submit', disabled: limitReached || nTrt === 0 }, t('new.create'))));
    };
    render();
    return root;
  }

  // ------------------------------------------------------------ experiment

  function experiment(id, tab) {
    const e = store.find(id);
    if (!e) return h('div', {}, h('p', {}, h('a', { href: '#/' }, `← ${t('nav.home')}`)), h('h1', {}, t('exp.notFound')));
    const views = { layout, entry, analysis, info };
    const body = (views[tab] ?? layout)(e);
    const tabs = ['layout', 'entry', 'analysis', 'info'];
    return h('div', {},
      h('p', {}, h('a', { href: '#/' }, `← ${t('nav.home')}`)),
      h('h1', { class: 'exp-title' }, e.title),
      h('p', { class: 'exp-tags' }, tag(designName(e, true)), e.isSample ? tag(t('tag.example'), 'accent') : null, e.archived ? tag(t('tag.archived'), 'accent') : null,
        h('span', { class: 'muted small' }, [e.crop, e.location].filter(Boolean).join(' · '))),
      cloudBar(e),
      h('nav', { class: 'tabs', 'aria-label': e.title },
        tabs.map((k) => h('a', { href: `#/e/${e.id}/${k}`, 'aria-current': k === tab ? 'page' : null }, t(`tab.${k}`)))),
      e.archived && tab !== 'info' ? h('div', { class: 'card note small' }, t('exp.archivedNote')) : null,
      body);
  }

  // ---------------------------------------------------------------- layout

  function layout(e) {
    const rcbd = M.isRcbd(e);
    const cell = (plot) => {
      const tr = M.treatmentOf(e, plot);
      return h('td', { class: `c${colorIndex(e, plot)}`, title: tr.description || tr.code },
        h('strong', {}, tr.code), h('span', { class: 'plot-no' }, `#${plot.n}`));
    };
    let grid;
    if (rcbd) {
      const nT = e.treatments.length;
      grid = h('table', { class: 'denah' },
        h('caption', { class: 'sr' }, t('layout.title')),
        h('thead', {}, h('tr', {}, h('th', {}, ''), Array.from({ length: nT }, (_, i) => h('th', { scope: 'col' }, i + 1)))),
        h('tbody', {}, Array.from({ length: e.reps }, (_, b) => h('tr', {},
          h('th', { scope: 'row' }, t('layout.block', { n: b + 1 })),
          e.plots.filter((p) => p.block === b + 1).map(cell)))));
    } else {
      const perRow = Math.min(e.treatments.length, 8);
      const rows = [];
      for (let i = 0; i < e.plots.length; i += perRow) rows.push(e.plots.slice(i, i + perRow));
      grid = h('table', { class: 'denah' },
        h('caption', { class: 'sr' }, t('layout.field')),
        h('tbody', {}, rows.map((r) => h('tr', {}, r.map(cell)))));
    }
    const locked = M.hasData(e) || e.archived;
    const legend = M.isFactorial(e)
      ? e.factors[0].levels.map((l, i) => h('li', {}, h('span', { class: `swatch c${i % 8}` }), `${l.code}${l.description ? ` · ${l.description}` : ''}`))
      : e.treatments.map((tr, i) => h('li', {}, h('span', { class: `swatch c${i % 8}` }), `${tr.code}${tr.description ? ` · ${tr.description}` : ''}`));
    return h('div', {},
      h('h2', {}, t('layout.title')),
      h('p', { class: 'muted small' }, rcbd ? '' : t('layout.field')),
      tableWrap(grid),
      h('ul', { class: 'legend' }, legend),
      M.isFactorial(e) ? h('p', { class: 'muted small' }, t('layout.colorNote')) : null,
      h('p', { class: 'muted small' }, t('layout.seed', { seed: e.seed }), ' ', t('layout.seedNote')),
      h('div', { class: 'actions' },
        h('button', { class: 'btn ghost', type: 'button', disabled: locked, onclick: () => {
          if (!confirm(t('layout.reshuffleConfirm'))) return;
          M.rerandomize(core, e);
          store.save();
          ctx.rerender();
        } }, t('layout.reshuffle'))),
      locked && !e.archived ? h('p', { class: 'muted small' }, t('layout.reshuffleLocked')) : null,
      e.plots.length > 0 ? betaCallout('layout') : null,
      h('h2', {}, t('layout.treatments')),
      tableWrap(h('table', { class: 'plain' },
        h('thead', {}, h('tr', {}, h('th', {}, t('layout.treatment')), h('th', {}, ''))),
        h('tbody', {}, e.treatments.map((tr) => h('tr', {}, h('td', {}, h('strong', {}, tr.code)), h('td', {}, tr.description)))))),
      h('details', { class: 'plots' },
        h('summary', {}, t('layout.plot')),
        tableWrap(h('table', { class: 'plain' },
          h('thead', {}, h('tr', {}, h('th', {}, t('layout.plot')), rcbd ? h('th', {}, t('layout.blockCol')) : h('th', {}, t('layout.rep')), h('th', {}, t('layout.treatment')))),
          h('tbody', {}, e.plots.map((p) => h('tr', {}, h('td', {}, p.n), h('td', {}, p.block ?? p.rep), h('td', {}, M.treatmentOf(e, p).code))))))));
  }

  // ----------------------------------------------------------------- entry

  function pickers(e, s, { analysis = false } = {}) {
    const sessions = sortedSessions(e);
    return h('div', { class: 'row-2 pickers' },
      field(t('entry.session'), h('select', { onchange: (ev) => { s.sid = ev.target.value; ctx.rerender(); } },
        sessions.map((x) => h('option', { value: x.id, selected: s.sid === x.id }, sessionLabel(e, x))))),
      field(t('entry.parameter'), h('select', { onchange: (ev) => { s.pid = ev.target.value; ctx.rerender(); } },
        e.parameters.map((p) => h('option', { value: p.id, selected: s.pid === p.id }, p.unit ? `${p.name} (${p.unit})` : p.name)))));
  }

  function entry(e) {
    const s = selFor(e);
    const sessions = sortedSessions(e);
    const addBox = () => {
      const dap = h('input', { type: 'text', inputmode: 'numeric', size: 4, 'aria-label': t('entry.addDap'), placeholder: t('entry.addDap'), autocomplete: 'off' });
      const harvest = h('input', { type: 'checkbox' });
      return h('form', { class: 'add-session', onsubmit: (ev) => {
        ev.preventDefault();
        const raw = dap.value.trim();
        const n = raw === '' ? null : /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
        if (Number.isNaN(n) || (n === null && !harvest.checked)) { dap.setAttribute('aria-invalid', 'true'); return; }
        const ns = { id: M.uid(), dap: n, harvest: harvest.checked };
        e.sessions.push(ns);
        s.sid = ns.id;
        store.save();
        ctx.rerender();
      } }, h('strong', {}, t('entry.addSession')), dap,
      h('label', { class: 'check' }, harvest, t('entry.addHarvest')),
      h('button', { class: 'btn ghost small-btn', type: 'submit' }, t('entry.add')));
    };
    if (!sessions.length) {
      return h('div', {}, h('h2', {}, t('entry.title')), h('p', { class: 'muted' }, t('entry.noSessions')), e.archived ? null : addBox());
    }

    const p = e.parameters.find((x) => x.id === s.pid);
    const rcbd = M.isRcbd(e);
    const status = h('p', { class: 'small warn', 'aria-live': 'polite', role: 'status' });
    const progressEl = h('p', { class: 'muted small' });
    const updateProgress = () => {
      progressEl.textContent = t('entry.progress', M.progress(e, s.sid, s.pid));
    };
    updateProgress();

    const pastedSet = s.lastPaste && s.lastPaste.sid === s.sid && s.lastPaste.pid === s.pid ? s.lastPaste.cells : null;
    const inputs = [];
    const rows = e.plots.map((plot, ri) => {
      const tr = M.treatmentOf(e, plot);
      const vals = M.getSamples(e, s.sid, s.pid, plot.n);
      const cells = vals.map((v, si) => {
        const cellKey = `${plot.n}:${si}`;
        const isPasted = Boolean(pastedSet && pastedSet.has(cellKey));
        const input = h('input', {
          type: 'text', inputmode: 'decimal', autocomplete: 'off', class: isPasted ? 'num pasted' : 'num', value: fmt().input(v), disabled: e.archived,
          'aria-label': `${t('entry.value', { plot: plot.n, trt: tr.code })}${p.samples > 1 ? `, ${t('entry.sample', { n: si + 1 })}` : ''}`,
          'data-plot': plot.n,
          onchange: () => {
            const raw = input.value.trim();
            if (raw === '') {
              M.setSample(e, s.sid, s.pid, plot.n, si, null);
            } else {
              const n = M.parseNumber(raw);
              if (n === null) { input.setAttribute('aria-invalid', 'true'); status.textContent = `${t('entry.invalid')}: "${raw}"`; return; }
              M.setSample(e, s.sid, s.pid, plot.n, si, n);
              input.value = fmt().input(n);
            }
            if (pastedSet) pastedSet.delete(cellKey);
            input.classList?.remove('pasted');
            input.removeAttribute('aria-invalid');
            status.textContent = '';
            store.save();
            updateProgress();
          },
          onpaste: (ev) => {
            if (e.archived) return;
            const text = ev.clipboardData?.getData('text/plain') ?? '';
            if (!text.includes('\n') && !text.includes('\t')) return;
            ev.preventDefault();
            const grid = parsePasteGrid(text, M.parseNumber);
            if (!grid.length) return;
            const prevObs = e.obs[s.sid]?.[s.pid] ? JSON.parse(JSON.stringify(e.obs[s.sid][s.pid])) : null;
            const keptPrefix = `${s.sid}|${s.pid}|`;
            const prevKept = {};
            for (const [k, v] of Object.entries(e.kept)) {
              if (k.startsWith(keptPrefix)) prevKept[k] = v;
            }
            const cellsHit = new Set();
            let filledCount = 0;
            let skippedCount = 0;
            for (let dr = 0; dr < grid.length; dr++) {
              const targetPlot = e.plots[ri + dr];
              if (!targetPlot) break;
              const row = grid[dr];
              for (let dc = 0; dc < row.length; dc++) {
                const targetSi = si + dc;
                if (targetSi >= p.samples) break;
                const cell = row[dc];
                if (cell.empty) continue;
                if (!cell.valid) { skippedCount++; continue; }
                M.setSample(e, s.sid, s.pid, targetPlot.n, targetSi, cell.value);
                cellsHit.add(`${targetPlot.n}:${targetSi}`);
                filledCount++;
              }
            }
            if (!filledCount && !skippedCount) return;
            s.lastPaste = filledCount ? { sid: s.sid, pid: s.pid, obs: prevObs, kept: prevKept, cells: cellsHit } : s.lastPaste;
            store.save();
            ctx.say(skippedCount ? t('entry.pastedWarn', { count: filledCount, skipped: skippedCount }) : t('entry.pastedOk', { count: filledCount }), skippedCount > 0 && filledCount === 0);
            ctx.rerender();
          },
          onkeydown: (ev) => {
            if (ev.key === 'Enter' || ev.key === 'ArrowDown') {
              ev.preventDefault();
              if (ev.key === 'Enter') {
                input.dispatchEvent(new Event('change'));
                if (input.getAttribute('aria-invalid') === 'true') { input.select(); return; }
              }
              const next = inputs[ri + 1]?.[si];
              if (next) { next.focus(); next.select(); } else if (ev.key === 'Enter') input.blur();
            } else if (ev.key === 'ArrowUp') {
              ev.preventDefault();
              const prev = inputs[ri - 1]?.[si];
              if (prev) { prev.focus(); prev.select(); }
            }
          },
        });
        (inputs[ri] ??= [])[si] = input;
        return h('td', {}, input);
      });
      return h('tr', { 'data-plot': plot.n }, h('th', { scope: 'row' }, plot.n), rcbd ? h('td', {}, plot.block) : null, h('td', {}, h('strong', {}, tr.code)), cells);
    });

    if (s.focusPlot !== null) {
      const target = s.focusPlot;
      s.focusPlot = null;
      queueMicrotask(() => {
        const ri = e.plots.findIndex((x) => String(x.n) === String(target));
        const el = inputs[ri]?.[0];
        if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); el.select(); }
      });
    }

    const canUndoPaste = !e.archived && s.lastPaste && s.lastPaste.sid === s.sid && s.lastPaste.pid === s.pid;
    const pasteBar = e.archived ? null : h('div', { class: 'paste-bar' },
      h('span', { class: 'paste-bar-text small' }, t('entry.pasteBar')),
      canUndoPaste ? h('button', {
        type: 'button',
        class: 'btn ghost small-btn',
        onclick: () => {
          const snap = s.lastPaste;
          if (!snap) return;
          if (snap.obs === null) {
            if (e.obs[snap.sid]) delete e.obs[snap.sid][snap.pid];
          } else {
            (e.obs[snap.sid] ??= {})[snap.pid] = snap.obs;
          }
          const prefix = `${snap.sid}|${snap.pid}|`;
          for (const k of Object.keys(e.kept)) if (k.startsWith(prefix)) delete e.kept[k];
          for (const [k, v] of Object.entries(snap.kept)) e.kept[k] = v;
          s.lastPaste = null;
          store.save();
          ctx.say(t('entry.undone'));
          ctx.rerender();
        },
      }, t('entry.undoPaste')) : null);

    const sess = sessions.find((x) => x.id === s.sid);
    return h('div', {},
      h('h2', {}, t('entry.title')),
      pickers(e, s),
      progressEl,
      status,
      e.archived ? h('p', { class: 'muted small' }, t('entry.locked')) : h('p', { class: 'muted small' }, t('entry.hint')),
      pasteBar,
      tableWrap(h('table', { class: 'entry' },
        h('thead', {}, h('tr', {}, h('th', {}, t('entry.colPlot')), rcbd ? h('th', {}, t('entry.colBlock')) : null, h('th', {}, t('entry.colTreatment')),
          Array.from({ length: p.samples }, (_, i) => h('th', {}, p.samples > 1 ? t('entry.sample', { n: i + 1 }) : (p.unit || t('entry.sample', { n: 1 }))))) ),
        h('tbody', {}, rows))),
      h('div', { class: 'actions' },
        h('a', { class: 'btn primary', href: `#/e/${e.id}/analysis` }, t('entry.toAnalysis')),
        e.archived ? null : h('button', { class: 'btn ghost', type: 'button', onclick: () => {
          if (!confirm(t('entry.deleteSessionConfirm'))) return;
          e.sessions = e.sessions.filter((x) => x.id !== sess.id);
          delete e.obs[sess.id];
          for (const k of Object.keys(e.kept)) if (k.startsWith(`${sess.id}|`)) delete e.kept[k];
          store.save();
          ctx.rerender();
        } }, t('entry.deleteSession'))),
      e.archived ? null : addBox());
  }

  // -------------------------------------------------------------- analysis

  function sourceLabel(e, src) {
    if (['Block', 'Treatment', 'Error', 'Total'].includes(src)) return t(`anova.src.${src}`);
    const parts = src.split('x');
    if (parts.length === 1) return `${parts[0]} (${e.factors['ABC'.indexOf(parts[0])].name})`;
    return parts.join(' × ');
  }

  function anovaTable(e, r) {
    const f = fmt();
    const ns = t('anova.ns');
    return tableWrap(h('table', { class: 'plain anova' },
      h('caption', { class: 'sr' }, t('anova.title')),
      h('thead', {}, h('tr', {}, [t('anova.source'), t('anova.df'), t('anova.ss'), t('anova.ms'), 'F', 'F 5%', 'F 1%'].map((x, i) => h('th', { scope: 'col', class: i ? 'n' : '' }, x)))),
      h('tbody', {}, r.rows.map((row) => h('tr', { class: row.sig.startsWith('*') ? 'hi' : '' },
        h('th', { scope: 'row' }, sourceLabel(e, row.source)),
        h('td', { class: 'n' }, row.df),
        h('td', { class: 'n' }, f.stat(row.ss)),
        h('td', { class: 'n' }, row.ms === null || row.source === 'Total' ? '' : f.stat(row.ms)),
        h('td', { class: 'n' }, row.f === null ? '' : `${f.stat(row.f)} ${row.sig === 'ns' ? ns : row.sig}`),
        h('td', { class: 'n' }, row.fCrit05 === null ? '' : f.stat(row.fCrit05)),
        h('td', { class: 'n' }, row.fCrit01 === null ? '' : f.stat(row.fCrit01)))))));
  }

  function rankedTable(e, ph, unit, descOf, statsMap) {
    const f = fmt();
    const showSd = Boolean(statsMap);
    return tableWrap(h('table', { class: 'plain posthoc' },
      h('caption', {}, t('posthoc.title', { test: t(`analysis.test.${ph.test}`), alpha: alphaText(ph.alpha) })),
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, t('posthoc.treatment')),
        h('th', { scope: 'col', class: 'n' }, `${t('posthoc.mean')}${unit ? ` (${unit})` : ''}`),
        showSd ? h('th', { scope: 'col', class: 'n' }, t('posthoc.sd')) : null,
        h('th', { scope: 'col' }, t('posthoc.letters')))),
      h('tbody', {}, ph.ranked.map((x) => h('tr', {},
        h('th', { scope: 'row' }, h('strong', {}, x.trt), descOf(x.trt) ? h('span', { class: 'muted small' }, ` ${descOf(x.trt)}`) : null),
        h('td', { class: 'n' }, f.stat(x.mean)),
        showSd ? h('td', { class: 'n muted' }, f.stat(statsMap.get(x.trt)?.sd ?? 0)) : null,
        h('td', { class: 'letters' }, x.letters))))));
  }

  function barChartCard({ e, s, p, title, subtitle, items, fileBase }) {
    const f = fmt();
    const errMode = s.errMode ?? 'sd';
    const chartStyle = s.chartStyle ?? 'color';
    const errText = errMode === 'sd' ? t('chart.errSd') : errMode === 'se' ? t('chart.errSe') : t('chart.errNone');
    const chartOpts = {
      title,
      subtitle: errMode === 'none' ? subtitle : `${subtitle} · ${errText}`,
      yLabel: p.unit ? `${p.name} (${p.unit})` : p.name,
      ariaLabel: t('chart.aria', { param: p.name }),
      items,
      errMode,
      chartStyle,
      idPrefix: `rcb-${fileBase}`,
      fmtStat: f.stat,
    };
    const modes = [
      ['sd', 'chart.errSd'],
      ['se', 'chart.errSe'],
      ['none', 'chart.errNone'],
    ];
    const styles = [
      ['color', 'chart.styleColor'],
      ['bw', 'chart.styleBw'],
    ];
    return h('div', { class: 'card chart-card' },
      h('div', { class: 'chart-head' },
        h('h4', {}, t('chart.title')),
        h('div', { class: 'chart-controls' },
          h('div', { class: 'seg-pills', role: 'group', 'aria-label': t('chart.errGroup') },
            modes.map(([mode, key]) => h('button', {
              type: 'button',
              class: 'seg-pill',
              'aria-pressed': String(errMode === mode),
              onclick: () => { s.errMode = mode; ctx.rerender(); },
            }, t(key)))),
          h('div', { class: 'seg-pills', role: 'group', 'aria-label': t('chart.styleGroup') },
            styles.map(([mode, key]) => h('button', {
              type: 'button',
              class: 'seg-pill',
              'aria-pressed': String(chartStyle === mode),
              onclick: () => { s.chartStyle = mode; ctx.rerender(); },
            }, t(key)))))),
      h('div', { class: 'chart-box' }, createBarChartElement(chartOpts)),
      h('div', { class: 'chart-actions' },
        h('button', {
          type: 'button',
          class: 'btn ghost small-btn',
          onclick: () => downloadChartSvg(buildBarChartSvg(chartOpts), `${fileBase}.svg`),
        }, t('chart.downloadSvg')),
        h('button', {
          type: 'button',
          class: 'btn ghost small-btn',
          onclick: async () => {
            try { await downloadChartPng(buildBarChartSvg(chartOpts), `${fileBase}.png`); }
            catch { ctx.say(t('chart.pngFail'), true); }
          },
        }, t('chart.downloadPng'))));
  }

  function twoWayTable(e, tb) {
    const f = fmt();
    const rowName = e.factors[tb.rowFactor].name, colName = e.factors[tb.colFactor].name;
    return tableWrap(h('table', { class: 'plain twoway' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, `${rowName} \\ ${colName}`),
        tb.cols.map((c) => h('th', { scope: 'col', class: 'n' }, c)), h('th', { scope: 'col', class: 'n' }, t('fact.rowMean')))),
      h('tbody', {}, tb.rows.map((rl, i) => h('tr', {}, h('th', { scope: 'row' }, rl),
        tb.cols.map((_, j) => h('td', { class: 'n' }, h('span', {}, f.stat(tb.means[i][j])), ' ', h('span', { class: 'lc' }, tb.lower[i][j]), h('span', { class: 'uc' }, tb.upper[i][j]))),
        h('td', { class: 'n muted' }, f.stat(tb.rowMeans[i])))),
      h('tr', { class: 'sum' }, h('th', { scope: 'row' }, t('fact.rowMean')), tb.colMeans.map((m) => h('td', { class: 'n muted' }, f.stat(m))), h('td', {}, '')))));
  }

  function factorialResults(e, r, s, p) {
    const f = fmt();
    const sig = r.significant;
    const view = s.view && (s.view === 'main' || r.interactionSources.includes(s.view)) ? s.view : (sig[0] ?? 'main');
    const label = (x) => x.split('x').join(' × ');
    const legend = (a, b) => t('fact.legend', { a, b, test: t(`analysis.test.${s.test}`), alpha: alphaText(s.alpha) });
    const parts = [];
    if (view === 'main') {
      const plotVals = M.plotValues(e, s.sid, s.pid);
      for (const m of r.main) {
        const fac = e.factors[m.factor];
        const descOf = (code) => fac.levels.find((l) => l.code === code)?.description ?? '';
        const statsMap = computeGroupStats(plotVals, (pt) => pt.levels?.[m.factor]);
        const phLabel = t('posthoc.title', { test: t(`analysis.test.${m.test}`), alpha: alphaText(m.alpha) });
        parts.push(
          h('h3', {}, t('fact.mainTitle', { name: `${fac.code} (${fac.name})` })),
          rankedTable(e, m, p.unit, descOf, statsMap),
          barChartCard({
            e, s, p,
            title: `${t('fact.mainTitle', { name: `${fac.code} (${fac.name})` })} — ${p.name}`,
            subtitle: `${e.title} · ${phLabel}`,
            items: m.ranked.map((x) => ({
              code: x.trt,
              desc: descOf(x.trt),
              mean: x.mean,
              sd: statsMap.get(x.trt)?.sd ?? 0,
              se: statsMap.get(x.trt)?.se ?? 0,
              letters: x.letters,
            })),
            fileBase: `${slug(e.title)}-${slug(p.name)}-${slug(fac.code)}`,
          }),
        );
      }
    } else {
      const tables = r.tables[view];
      for (const tb of tables) {
        if (tb.slice) {
          const fac = e.factors[tb.slice.factor];
          const lvl = fac.levels.find((l) => l.code === tb.slice.level);
          parts.push(h('h3', {}, `${fac.code} = ${tb.slice.level}${lvl?.description ? ` (${lvl.description})` : ''}`));
        }
        parts.push(twoWayTable(e, tb));
      }
      const first = tables[0];
      parts.push(h('p', { class: 'muted small' }, tables[0].slice ? `${t('fact.perLevel', { name: e.factors[2].name })} ` : '', legend(e.factors[first.rowFactor].name, e.factors[first.colFactor].name)));
    }
    return h('div', {},
      anovaTable(e, r),
      h('p', { class: 'muted small' }, e.factors.map((x) => t('fact.factorLine', { f: x.code, name: x.name })).join(' · ')),
      h('p', { class: 'muted small' }, t('anova.cvLine', { cv: f.num(r.cv, 1), mean: f.stat(r.grandMean), unit: p.unit })),
      h('div', { class: sig.length ? 'card soft strong' : 'card note strong' }, sig.length ? t('fact.interactionSignificant', { list: sig.map(label).join(', ') }) : t('fact.interactionNot')),
      h('div', { class: 'chips', role: 'group', 'aria-label': t('analysis.title') },
        r.interactionSources.map((x) => h('button', { type: 'button', class: 'chip', 'aria-pressed': view === x, onclick: () => { s.view = x; ctx.rerender(); } }, `${label(x)}${sig.includes(x) ? ' *' : ''}`)),
        h('button', { type: 'button', class: 'chip', 'aria-pressed': view === 'main', onclick: () => { s.view = 'main'; ctx.rerender(); } }, t('fact.main'))),
      parts);
  }

  function singleResults(e, r, s, p) {
    const f = fmt();
    const ph = r.postHoc;
    const statsMap = computeGroupStats(M.plotValues(e, s.sid, s.pid), (pt) => pt.trt);
    const phLabel = t('posthoc.title', { test: t(`analysis.test.${ph.test}`), alpha: alphaText(ph.alpha) });
    return h('div', {},
      anovaTable(e, r),
      h('p', { class: 'muted small' }, t('anova.cvLine', { cv: f.num(r.cv, 1), mean: f.stat(r.grandMean), unit: p.unit })),
      r.treatment.sig === 'ns' ? h('div', { class: 'card note small' }, t('anova.notSignificant')) : null,
      rankedTable(e, ph, p.unit, (code) => treatmentDesc(e, code), statsMap),
      h('p', { class: 'muted small' }, t('posthoc.sameLetter'), s.test !== 'dmrt' && ph.criticalRanges[0] !== undefined ? ` ${t('posthoc.critical', { range: f.stat(ph.criticalRanges[0]), unit: p.unit })}` : ''),
      barChartCard({
        e, s, p,
        title: `${p.name}${p.unit ? ` (${p.unit})` : ''}`,
        subtitle: `${e.title} · ${phLabel}`,
        items: ph.ranked.map((x) => ({
          code: x.trt,
          desc: treatmentDesc(e, x.trt),
          mean: x.mean,
          sd: statsMap.get(x.trt)?.sd ?? 0,
          se: statsMap.get(x.trt)?.se ?? 0,
          letters: x.letters,
        })),
        fileBase: `${slug(e.title)}-${slug(p.name)}`,
      }));
  }

  function resultText(e, r, s, p) {
    const f = fmt();
    const plotVals = M.plotValues(e, s.sid, s.pid);
    const lines = [e.title, `${designName(e, true)}; ${p.name}${p.unit ? ` (${p.unit})` : ''}`, '', t('anova.title'),
      [t('anova.source'), t('anova.df'), t('anova.ss'), t('anova.ms'), 'F', 'F 5%', 'F 1%'].join('\t')];
    for (const row of r.rows) {
      lines.push([sourceLabel(e, row.source), row.df, f.stat(row.ss), row.ms === null || row.source === 'Total' ? '' : f.stat(row.ms),
        row.f === null ? '' : `${f.stat(row.f)} ${row.sig === 'ns' ? t('anova.ns') : row.sig}`, row.fCrit05 === null ? '' : f.stat(row.fCrit05), row.fCrit01 === null ? '' : f.stat(row.fCrit01)].join('\t'));
    }
    lines.push('', t('anova.cvLine', { cv: f.num(r.cv, 1), mean: f.stat(r.grandMean), unit: p.unit }), '');
    const ranked = (ph, statsMap) => {
      lines.push(t('posthoc.title', { test: t(`analysis.test.${ph.test}`), alpha: alphaText(s.alpha) }), [t('posthoc.treatment'), t('posthoc.mean'), t('posthoc.sd'), t('posthoc.letters')].join('\t'));
      for (const x of ph.ranked) lines.push([x.trt, f.stat(x.mean), f.stat(statsMap.get(x.trt)?.sd ?? 0), x.letters].join('\t'));
      lines.push('');
    };
    if (r.kind === 'single') ranked(r.postHoc, computeGroupStats(plotVals, (pt) => pt.trt));
    else {
      for (const m of r.main) {
        lines.push(t('fact.mainTitle', { name: e.factors[m.factor].name }));
        ranked(m, computeGroupStats(plotVals, (pt) => pt.levels?.[m.factor]));
      }
      for (const [src, tables] of Object.entries(r.tables)) {
        for (const tb of tables) {
          lines.push(`${src.split('x').join(' × ')}${tb.slice ? ` (${tb.slice.level})` : ''}`, ['', ...tb.cols].join('\t'));
          tb.rows.forEach((rl, i) => lines.push([rl, ...tb.cols.map((_, j) => `${f.stat(tb.means[i][j])} ${tb.lower[i][j]}${tb.upper[i][j]}`)].join('\t')));
          lines.push('');
        }
      }
    }
    return lines.join('\n');
  }

  function resultHtml(e, r, s, p) {
    const f = fmt();
    const plotVals = M.plotValues(e, s.sid, s.pid);
    const anovaHeaders = [t('anova.source'), t('anova.df'), t('anova.ss'), t('anova.ms'), 'F', 'F 5%', 'F 1%'];
    const anovaRows = r.rows.map((row) => [
      sourceLabel(e, row.source),
      row.df,
      f.stat(row.ss),
      row.ms === null || row.source === 'Total' ? '' : f.stat(row.ms),
      row.f === null ? '' : `${f.stat(row.f)} ${row.sig === 'ns' ? t('anova.ns') : row.sig}`,
      row.fCrit05 === null ? '' : f.stat(row.fCrit05),
      row.fCrit01 === null ? '' : f.stat(row.fCrit01),
    ]);
    const meanHead = `${t('posthoc.mean')}${p.unit ? ` (${p.unit})` : ''}`;
    const sections = [];
    if (r.kind === 'single') {
      const statsMap = computeGroupStats(plotVals, (pt) => pt.trt);
      const ph = r.postHoc;
      sections.push({
        title: t('posthoc.title', { test: t(`analysis.test.${ph.test}`), alpha: alphaText(ph.alpha) }),
        headers: [t('posthoc.treatment'), meanHead, t('posthoc.sd'), t('posthoc.letters')],
        rightCols: [1, 2],
        rows: ph.ranked.map((x) => {
          const desc = treatmentDesc(e, x.trt);
          return [desc ? `${x.trt} (${desc})` : x.trt, f.stat(x.mean), f.stat(statsMap.get(x.trt)?.sd ?? 0), x.letters];
        }),
        note: `${t('posthoc.sameLetter')}${s.test !== 'dmrt' && ph.criticalRanges[0] !== undefined ? ` ${t('posthoc.critical', { range: f.stat(ph.criticalRanges[0]), unit: p.unit })}` : ''}`,
      });
    } else {
      for (const m of r.main) {
        const fac = e.factors[m.factor];
        const statsMap = computeGroupStats(plotVals, (pt) => pt.levels?.[m.factor]);
        const descOf = (code) => fac.levels.find((l) => l.code === code)?.description ?? '';
        sections.push({
          title: `${t('fact.mainTitle', { name: `${fac.code} (${fac.name})` })} — ${t('posthoc.title', { test: t(`analysis.test.${m.test}`), alpha: alphaText(m.alpha) })}`,
          headers: [t('posthoc.treatment'), meanHead, t('posthoc.sd'), t('posthoc.letters')],
          rightCols: [1, 2],
          rows: m.ranked.map((x) => {
            const desc = descOf(x.trt);
            return [desc ? `${x.trt} (${desc})` : x.trt, f.stat(x.mean), f.stat(statsMap.get(x.trt)?.sd ?? 0), x.letters];
          }),
        });
      }
      for (const [src, tables] of Object.entries(r.tables)) {
        for (const tb of tables) {
          const rowName = e.factors[tb.rowFactor].name, colName = e.factors[tb.colFactor].name;
          sections.push({
            title: `${src.split('x').join(' × ')}${tb.slice ? ` (${tb.slice.level})` : ''}`,
            headers: [`${rowName} \\ ${colName}`, ...tb.cols, t('fact.rowMean')],
            rightCols: Array.from({ length: tb.cols.length + 1 }, (_, i) => i + 1),
            rows: [
              ...tb.rows.map((rl, i) => [
                rl,
                ...tb.cols.map((_, j) => `${f.stat(tb.means[i][j])} ${tb.lower[i][j]}${tb.upper[i][j]}`),
                f.stat(tb.rowMeans[i]),
              ]),
              [t('fact.rowMean'), ...tb.colMeans.map((m) => f.stat(m)), ''],
            ],
          });
        }
      }
    }
    return buildResultHtml({
      title: e.title,
      subtitle: `${designName(e, true)}; ${p.name}${p.unit ? ` (${p.unit})` : ''}`,
      anovaTitle: t('anova.title'),
      anovaHeaders,
      anovaRows,
      cvLine: t('anova.cvLine', { cv: f.num(r.cv, 1), mean: f.stat(r.grandMean), unit: p.unit }),
      sections,
    });
  }

  function analysis(e) {
    const s = selFor(e);
    if (!s.sid) return h('div', {}, h('h2', {}, t('analysis.title')), h('p', { class: 'muted' }, t('analysis.noSessions')), h('a', { class: 'btn primary', href: `#/e/${e.id}/entry` }, t('analysis.goEntry')));
    const p = e.parameters.find((x) => x.id === s.pid);
    const f = fmt();
    const st = M.inspect(core, e, s.sid, s.pid);
    const goEntry = h('a', { class: 'btn primary', href: `#/e/${e.id}/entry` }, t('analysis.goEntry'));
    const out = [h('h2', {}, t('analysis.title')), pickers(e, s, { analysis: true }),
      h('div', { class: 'row-2 pickers' },
        field(t('analysis.test'), h('select', { onchange: (ev) => { s.test = ev.target.value; ctx.rerender(); } }, TESTS.map((id) => h('option', { value: id, selected: s.test === id }, t(`analysis.test.${id}`))))),
        field(t('analysis.alpha'), h('select', { onchange: (ev) => { s.alpha = Number(ev.target.value); ctx.rerender(); } },
          [[0.05, 'analysis.alpha05'], [0.01, 'analysis.alpha01']].map(([v, k]) => h('option', { value: v, selected: s.alpha === v }, t(k))))))];

    if (st.status === 'empty') return h('div', {}, out, h('p', { class: 'muted' }, t('analysis.empty')), goEntry);
    if (st.status === 'incomplete') return h('div', {}, out, h('div', { class: 'card note' }, t('analysis.incomplete', st.prog)), goEntry);
    if (st.status === 'error') return h('div', {}, out, h('div', { class: 'card note', role: 'alert' }, t('analysis.error', { msg: st.error.message })), goEntry);

    const rec = M.samplesRecorded(e, s.sid, s.pid);
    if (rec.recorded < rec.expected) out.push(h('p', { class: 'muted small' }, t('analysis.fewSamples', { missing: rec.expected - rec.recorded, expected: rec.expected })));

    // Data check
    const check = st.check;
    const n = check.normality;
    const checkCard = h('div', { class: 'card check-card' }, h('h3', {}, t('check.title')),
      n ? h('p', {}, `${t('check.normality')}: `, t('check.wp', { w: f.num(n.w, 3), p: f.num(n.p, 3) }), ' · ',
        h('strong', { class: n.p >= 0.05 ? 'ok' : 'warn' }, n.p >= 0.05 ? t('check.normal') : t('check.notNormal')))
        : h('p', { class: 'muted' }, t('check.noNormality')),
      n && n.p < 0.05 ? h('p', { class: 'muted small' }, t('check.notNormalHint')) : null,
      check.outliers.length ? h('div', {}, h('h4', {}, t('check.outliers')),
        h('ul', { class: 'outliers' }, check.outliers.map((id) => {
          const pt = check.points.find((x) => x.id === id);
          const kept = e.kept[`${s.sid}|${s.pid}|${id}`];
          return h('li', {},
            h('span', {}, t('check.outlierDetail', { plot: id, trt: pt.trt, value: f.stat(pt.value), unit: p.unit, mean: f.stat(pt.trtMean), r: f.num(pt.studentized, 1) })),
            h('span', { class: 'row-actions' },
              kept ? tag(t('check.kept')) : e.archived ? null : h('button', { class: 'btn ghost small-btn', type: 'button', onclick: () => { e.kept[`${s.sid}|${s.pid}|${id}`] = true; store.save(); ctx.rerender(); } }, t('check.keep')),
              e.archived ? null : h('button', { class: 'btn ghost small-btn', type: 'button', onclick: () => { s.focusPlot = id; ctx.go(`#/e/${e.id}/entry`); } }, t('check.edit'))));
        })))
        : h('p', { class: 'muted small' }, t('check.clean')));
    out.push(checkCard);
    if (st.status === 'review') { out.push(h('div', { class: 'card note', role: 'status' }, t('check.review'))); return h('div', {}, out); }

    let r;
    try {
      r = M.analyze(core, e, s.sid, s.pid, s.test, s.alpha);
    } catch (err) {
      out.push(h('div', { class: 'card note', role: 'alert' }, t('analysis.error', { msg: err.message })));
      return h('div', {}, out);
    }
    out.push(h('h3', {}, t('anova.title')), r.kind === 'single' ? singleResults(e, r, s, p) : factorialResults(e, r, s, p),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          try { await copyRichResult(resultHtml(e, r, s, p), resultText(e, r, s, p)); ctx.say(t('result.copiedWord')); }
          catch { ctx.say(t('result.copyFail'), true); }
        } }, t('result.copyWord')),
        h('button', { class: 'btn ghost', type: 'button', onclick: async () => {
          try { await navigator.clipboard.writeText(resultText(e, r, s, p)); ctx.say(t('result.copied')); }
          catch { ctx.say(t('result.copyFail'), true); }
        } }, t('result.copyPlain')),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => window.print() }, t('result.print'))),
      betaCallout('analysis'));
    return h('div', {}, out);
  }

  // ------------------------------------------------------------------ info

  function info(e) {
    const f = fmt();
    const title = h('input', { type: 'text', value: e.title, maxlength: 120, disabled: e.archived });
    const crop = h('input', { type: 'text', value: e.crop, maxlength: 60, disabled: e.archived });
    const loc = h('input', { type: 'text', value: e.location, maxlength: 80, disabled: e.archived });
    const pname = h('input', { type: 'text', placeholder: t('new.paramNameHint'), 'aria-label': t('new.paramName') });
    const punit = h('input', { type: 'text', placeholder: t('new.unit'), 'aria-label': t('new.unit') });
    const psamples = h('input', { type: 'number', min: 1, max: M.MAX_SAMPLES, value: 1, 'aria-label': t('new.samples'), title: t('new.samples') });
    const limitBlocked = e.archived && !M.canActivate(core, store.state, isPro());
    return h('div', {},
      h('h2', {}, t('info.title')),
      h('div', { class: 'card' }, h('h3', {}, t('info.details')),
        h('form', { onsubmit: (ev) => {
          ev.preventDefault();
          if (!title.value.trim()) { title.setAttribute('aria-invalid', 'true'); return; }
          e.title = title.value.trim(); e.crop = crop.value.trim(); e.location = loc.value.trim();
          store.save(); ctx.say(t('info.saved')); ctx.rerender();
        } }, field(t('new.expTitle'), title), h('div', { class: 'row-2' }, field(t('new.crop'), crop), field(t('new.location'), loc)),
        h('p', { class: 'muted small' }, `${designName(e, true)} · ${t('layout.seed', { seed: e.seed })} · ${t('info.created', { date: f.date(e.createdAt) })}`),
        e.archived ? null : h('button', { class: 'btn primary', type: 'submit' }, t('info.save')))),
      h('div', { class: 'card' }, h('h3', {}, t('info.params')),
        h('ul', { class: 'plainlist' }, e.parameters.map((p) => h('li', {}, t('info.paramRow', { name: p.name, unit: p.unit || '–', n: p.samples }),
          e.archived ? null : h('button', { class: 'btn ghost small-btn', type: 'button', onclick: () => {
            if (e.parameters.length <= 1) { ctx.say(t('info.paramLast'), true); return; }
            if (!confirm(t('info.paramDeleteConfirm'))) return;
            e.parameters = e.parameters.filter((x) => x.id !== p.id);
            for (const byParam of Object.values(e.obs)) delete byParam[p.id];
            for (const k of Object.keys(e.kept)) if (k.split('|')[1] === p.id) delete e.kept[k];
            store.save(); ctx.rerender();
          } }, t('info.paramDelete'))))),
        e.archived ? null : h('form', { class: 'row-4', onsubmit: (ev) => {
          ev.preventDefault();
          const n = Number(psamples.value);
          if (!pname.value.trim() || !Number.isInteger(n) || n < 1 || n > M.MAX_SAMPLES) { pname.setAttribute('aria-invalid', 'true'); return; }
          e.parameters.push({ id: M.uid(), name: pname.value.trim(), unit: punit.value.trim(), samples: n });
          store.save(); ctx.rerender();
        } }, pname, punit, psamples, h('button', { class: 'btn ghost small-btn', type: 'submit' }, t('info.paramAdd')))),
      h('div', { class: 'card' }, h('h3', {}, t('info.export')),
        h('div', { class: 'actions' },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => download(`${slug(e.title)}.csv`, M.toCsv(e), 'text/csv;charset=utf-8') }, t('info.csv')),
          h('button', { class: 'btn ghost', type: 'button', onclick: () => download(`${slug(e.title)}.rancob-web.json`, M.toBackup(e), 'application/json') }, t('info.backup'))),
        h('p', { class: 'muted small' }, t('info.backupNote'))),
      e.isSample ? null : h('div', { class: 'card' },
        h('div', { class: 'actions' }, h('button', { class: 'btn ghost', type: 'button', disabled: limitBlocked, onclick: () => {
          if (e.archived && !M.canActivate(core, store.state, isPro())) return;
          e.archived = !e.archived; store.save(); ctx.rerender();
        } }, e.archived ? t('info.unarchive') : t('info.archive'))),
        h('p', { class: 'muted small' }, limitBlocked ? t('info.limitBlock', { limit: ctx.info.freeActiveLimit }) : t('info.archiveNote'))),
      !e.isSample && ctx.cloud?.getMeta(e.id)?.role === 'owner'
        ? h('div', { class: 'card' },
          h('h3', {}, t('cloud.infoTitle')),
          h('p', { class: 'muted small' }, t('cloud.deleteNote')),
          h('button', {
            class: 'btn ghost danger-btn',
            type: 'button',
            disabled: cloudBusyId === e.id,
            onclick: () => doDeleteFromCloud(e.id),
          }, t('cloud.deleteBtn')))
        : null,
      h('div', { class: 'card danger' }, h('h3', {}, t('info.danger')),
        h('button', { class: 'btn ghost danger-btn', type: 'button', onclick: () => {
          if (!confirm(t('info.deleteConfirm'))) return;
          store.remove(e.id);
          ctx.go('#/');
        } }, t('info.delete'))));
  }

  return { home, newExperiment, experiment, resetForm: () => { form = null; } };
}
