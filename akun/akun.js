// Account page: passwordless sign-in / sign-up with an emailed code,
// interactive Pro & Team billing (Midtrans), Team seat management, and the
// Supervisor Dashboard (visible strictly to active Team subscribers).
// Text from users only goes through textContent/attributes (see ../app/js/dom.js).
import { h, append, clear } from '../app/js/dom.js';
import { createAuth, validEmail, validCode, cleanEmail, cleanCode, parseAuthHash } from './auth.js';
import {
  createProClient,
  formatPaymentMethod,
  getOrderPlanLabel,
  isProActive,
  isTrustedMidtransUrl,
  TEAM_TIERS,
  TEAM_ADDON_PRICE,
  prorateAddonSeatIdr,
  recommendTeamBundle,
  priceTeamSelection,
  summarizeSupervisorData,
} from './pro.js';
import { SUPABASE_URL, SUPABASE_KEY, TEAM_SALES_ENABLED } from './config.js';
import { createSessionStore } from '../shared/session.js';
import { STRINGS } from './i18n.js';
import { parseTheme, isDark, toggled, initialOf } from './theme.js';

const auth = createAuth({ url: SUPABASE_URL, key: SUPABASE_KEY });
const proClient = createProClient({ url: SUPABASE_URL, key: SUPABASE_KEY });
const session = createSessionStore({ url: SUPABASE_URL, key: SUPABASE_KEY });
const root = document.getElementById('akun');
const mainEl = document.getElementById('isi');
const sbTeamNav = document.getElementById('sb-team-nav');
const RESEND_SECONDS = 60;

const safe = (fn, fallback = null) => { try { return fn(); } catch { return fallback; } };

let lang = safe(() => localStorage.getItem('rancob.akun.lang')) || ((navigator.language || 'id').startsWith('en') ? 'en' : 'id');
if (!STRINGS[lang]) lang = 'id';
const t = (k, vars = {}) => (STRINGS[lang][k] ?? STRINGS.id[k] ?? k).replace(/\{(\w+)\}/g, (m, n) => (vars[n] ?? m));
const fmtRp = (n) => (lang === 'en' ? 'Rp' + Math.round(n).toLocaleString('en-US') : 'Rp' + Math.round(n).toLocaleString('id-ID'));

const state = {
  mode: 'in', step: 'email', email: '', msg: null, busy: false, cooldown: 0, agreed: false,
  ephemeral: safe(() => sessionStorage.getItem('rancob.akun.ephemeral') === '1', false),
  user: session.get(), profile: null,
  pro: {
    loading: false,
    proUntil: null,
    payingPlan: null,
    msg: null,
    needsReviewOrders: [],
    billingTab: 'indiv', // 'indiv' | 'team'
    period: 'year',      // 'semester' | 'year'
    people: 6,
    teamTier: 'team_6',
    extraSeats: 0,
    teamNameInput: '',
  },
  team: {
    loading: false,
    isSupervisor: false,
    myTeam: null,
    members: [],
    assignedTeam: null,
    invitations: [],
    wsTab: 'dash', // 'dash' | 'seats' | 'billing'
    msg: null,
    invMsg: null,
    busy: false,
    renameInput: '',
    assignName: '',
    assignEmail: '',
    assignRole: 'pic',
  },
  dash: {
    loading: false,
    enabled: false,
    experiments: [],
    members: [],
    query: '',
    filter: 'active', // 'active' | 'done' | 'archive' | 'all'
    view: 'pic',      // 'pic' | 'compact'
  },
  orders: {
    loading: false,
    list: [],
    activeReceipt: null,
  },
};
let timer = null;

function startCooldown() {
  clearInterval(timer);
  state.cooldown = RESEND_SECONDS;
  timer = setInterval(() => {
    state.cooldown = Math.max(0, state.cooldown - 1);
    paintResend();
    if (state.cooldown === 0) clearInterval(timer);
  }, 1000);
}
function paintResend() {
  const b = document.getElementById('resend');
  if (!b) return;
  b.disabled = state.busy || state.cooldown > 0;
  b.textContent = state.cooldown > 0 ? t('btn.resendIn', { s: state.cooldown }) : t('btn.resend');
}

const setMsg = (kind, key, vars) => { state.msg = key ? { kind, key, vars } : null; };
function msgEl() {
  if (!state.msg) return h('p', { class: 'msg', role: 'status', 'aria-live': 'polite' });
  return h('p', { class: `msg ${state.msg.kind}`, role: state.msg.kind === 'error' ? 'alert' : 'status', 'aria-live': 'polite' }, t(state.msg.key, state.msg.vars));
}

function field(id, label, input, hint) {
  return h('div', { class: 'field' }, h('label', { class: 'field-label', for: id }, label), input, hint ? h('span', { class: 'field-hint' }, hint) : null);
}

function termsLabel() {
  const links = { '{terms}': h('a', { href: '../syarat.html' }, t('terms.terms')), '{privacy}': h('a', { href: '../privasi.html' }, t('terms.privacy')) };
  return t('terms.accept').split(/(\{\w+\})/).map((p) => links[p] ?? p);
}

function tabs() {
  const btn = (mode) => h('button', { type: 'button', class: 'seg', 'aria-pressed': String(state.mode === mode), onclick: () => { if (state.mode === mode) return; state.mode = mode; state.step = 'email'; setMsg(); render(); } }, t(mode === 'in' ? 'tab.in' : 'tab.up'));
  return h('div', { class: 'segs', role: 'group', 'aria-label': t('tab.label') }, btn('in'), btn('up'));
}

async function sendCode(email) {
  state.busy = true; render();
  const r = await auth.requestCode(email, { signup: state.mode === 'up' });
  state.busy = false;
  if (!r.ok) { setMsg('error', `err.${r.error}`); render(); return; }
  state.email = email; state.step = 'code';
  setMsg('info', r.neutral ? 'msg.neutral' : 'msg.sent', { email });
  startCooldown(); render();
}

function emailStep() {
  const input = h('input', { id: 'f-email', type: 'email', inputmode: 'email', autocomplete: 'email', autocapitalize: 'none', spellcheck: 'false', required: true, value: state.email, 'aria-invalid': state.msg?.key === 'err.email' ? 'true' : null });
  const agree = h('input', { id: 'f-terms', type: 'checkbox', checked: state.agreed, onchange: (e) => { state.agreed = e.target.checked; } });
  const ephem = h('input', {
    id: 'f-ephemeral',
    type: 'checkbox',
    checked: state.ephemeral,
    onchange: (e) => {
      state.ephemeral = e.target.checked;
      safe(() => (state.ephemeral ? sessionStorage.setItem('rancob.akun.ephemeral', '1') : sessionStorage.removeItem('rancob.akun.ephemeral')));
    },
  });
  return h('form', { class: 'card form', novalidate: true, onsubmit: (e) => {
    e.preventDefault();
    const email = cleanEmail(input.value);
    state.email = email;
    if (!validEmail(email)) { setMsg('error', 'err.email'); render(); return; }
    if (state.mode === 'up' && !state.agreed) { setMsg('error', 'err.terms'); render(); return; }
    sendCode(email);
  } },
  tabs(),
  field('f-email', t('field.email'), input),
  h('label', { class: 'check', for: 'f-ephemeral' }, ephem, h('span', null, t('field.ephemeral'))),
  state.mode === 'up' ? h('label', { class: 'check', for: 'f-terms' }, agree, h('span', null, termsLabel())) : null,
  msgEl(),
  h('button', { type: 'submit', class: 'btn primary', disabled: state.busy }, state.busy ? t('btn.sending') : t('btn.send')));
}

function codeStep() {
  const input = h('input', { id: 'f-code', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]*', maxlength: '12', required: true, 'aria-invalid': state.msg?.key === 'err.code' || state.msg?.key === 'err.badCode' ? 'true' : null });
  return h('form', { class: 'card form', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    if (!validCode(input.value)) { setMsg('error', 'err.code'); render(); return; }
    state.busy = true; render();
    const r = await auth.verifyCode(state.email, cleanCode(input.value));
    state.busy = false;
    if (!r.ok) { setMsg('error', `err.${r.error}`); render(); return; }
    clearInterval(timer);
    state.user = session.save(r.session, { ephemeral: state.ephemeral }); state.profile = null;
    safe(() => sessionStorage.removeItem('rancob.akun.ephemeral'));
    state.step = 'email'; setMsg(); render(); loadProfile();
  } },
  msgEl(),
  field('f-code', t('field.code'), input, t('field.codeHint')),
  h('button', { type: 'submit', class: 'btn primary', disabled: state.busy }, state.busy ? t('btn.verifying') : t('btn.verify')),
  h('div', { class: 'row' },
    h('button', { id: 'resend', type: 'button', class: 'btn ghost', onclick: () => sendCode(state.email) }, t('btn.resend')),
    h('button', { type: 'button', class: 'btn ghost', onclick: () => { clearInterval(timer); state.step = 'email'; setMsg(); render(); } }, t('btn.change'))));
}

const fmtDate = (iso) => {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat(lang === 'id' ? 'id-ID' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(d);
};
const fmtShortDate = (iso) => {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat(lang === 'id' ? 'id-ID' : 'en-US', { dateStyle: 'medium' }).format(d);
};
const methodLabel = (p) => (p === 'email' ? t('prof.methodEmail') : p === 'google' ? t('prof.methodGoogle') : p);
const roleLabel = (r) => (r === 'supervisor' ? t('team.roleSupervisor') : r === 'viewer' ? t('team.roleViewer') : t('team.rolePic'));

function profileRows() {
  const p = state.profile;
  if (!p) return h('p', { class: 'muted small' }, t('prof.loading'));
  const row = (k, v, cls) => [h('dt', null, t(k)), h('dd', { class: cls }, v)];
  return h('dl', { class: 'prof' },
    row('prof.email', p.email),
    row('prof.id', p.id ?? '-', 'mono'),
    row('prof.created', fmtDate(p.createdAt)),
    row('prof.last', fmtDate(p.lastSignInAt)),
    row('prof.method', p.providers.length ? p.providers.map(methodLabel).join(', ') : '-'));
}

function clearSignedInState() {
  state.user = null;
  state.profile = null;
  state.pro.proUntil = null;
  state.pro.payingPlan = null;
  state.pro.msg = null;
  state.pro.needsReviewOrders = [];
  state.team.isSupervisor = false;
  state.team.myTeam = null;
  state.team.members = [];
  state.team.assignedTeam = null;
  state.team.invitations = [];
  state.team.msg = null;
  state.team.invMsg = null;
  state.dash.enabled = false;
  state.dash.experiments = [];
  state.orders.loading = false;
  state.orders.list = [];
  state.orders.activeReceipt = null;
}

async function freshToken() {
  if (!state.user) return null;
  const v = await session.ensureValid();
  if (v.ok && v.session) {
    state.user = v.session;
    return v.session.access_token;
  }
  if (v.error === 'expired' || v.error === 'signedOut') {
    clearSignedInState();
    session.clear();
    setMsg('error', 'err.expired');
    render();
    return null;
  }
  return state.user?.access_token ?? state.user?.token ?? null;
}

/** Fetches the account details; a rejected token means the session is over. */
async function loadProfile() {
  const token = await freshToken();
  if (!token) return;
  const r = await auth.getUser(token);
  if (r.ok) { state.profile = r.user; render(); loadPro(); return; }
  if (r.error === 'badCode') {
    clearSignedInState(); session.clear(); setMsg('error', 'err.expired'); render();
  }
}

async function loadPro() {
  const token = await freshToken();
  if (!token) return;
  state.pro.loading = true;
  state.orders.loading = true;
  render();
  const synced = await proClient.syncOrders(token);
  if (synced.ok) {
    state.pro.proUntil = synced.proUntil;
    state.pro.needsReviewOrders = synced.needsReviewOrders ?? [];
  } else {
    const r = await proClient.getEntitlement(token);
    if (r.ok) state.pro.proUntil = r.proUntil;
  }
  const ordersRes = await proClient.listOrders(token);
  if (ordersRes.ok) {
    state.orders.list = ordersRes.orders;
  }
  state.pro.loading = false;
  state.orders.loading = false;
  await loadTeam();
  if (location.hash === '#riwayat') {
    document.getElementById('riwayat')?.scrollIntoView?.({ block: 'start' });
  }
}

async function loadTeam() {
  const token = await freshToken();
  if (!token) return;
  state.team.loading = true;
  render();
  const r = await proClient.teamManage(token, 'status', {});
  state.team.loading = false;
  if (r.ok && r.data) {
    state.team.isSupervisor = Boolean(r.data.is_team_supervisor);
    state.team.myTeam = r.data.my_team ?? null;
    state.team.members = Array.isArray(r.data.members) ? r.data.members : [];
    state.team.assignedTeam = r.data.assigned_team ?? null;
    state.team.invitations = Array.isArray(r.data.invitations) ? r.data.invitations : [];
    if (r.data.effective_pro_until !== undefined) {
      state.pro.proUntil = r.data.effective_pro_until;
    }
    if (state.team.myTeam?.name && !state.team.renameInput) {
      state.team.renameInput = state.team.myTeam.name;
    }
    if (state.team.isSupervisor) {
      await loadSupervisorDashboard();
      return;
    }
  }
  state.dash.enabled = false;
  state.dash.experiments = [];
  render();
}

async function loadSupervisorDashboard() {
  if (!state.user || !state.team.isSupervisor) return;
  const token = await freshToken();
  if (!token) return;
  state.dash.loading = true;
  render();
  const r = await proClient.getSupervisorDashboard(token);
  state.dash.loading = false;
  if (r.ok && r.data?.enabled) {
    state.dash.enabled = true;
    state.dash.experiments = Array.isArray(r.data.experiments) ? r.data.experiments : [];
    state.dash.members = Array.isArray(r.data.members) ? r.data.members : state.team.members;
  } else {
    state.dash.enabled = false;
  }
  render();
}

async function payPlan(planId, opts = null) {
  if (!state.user || state.pro.payingPlan) return;
  state.pro.payingPlan = planId;
  state.pro.msg = null;
  render();
  const token = await freshToken();
  if (!token) { state.pro.payingPlan = null; return; }
  const r = await proClient.startWebOrder(token, planId, opts);
  state.pro.payingPlan = null;
  if (!r.ok) {
    if (r.error === 'badCode') {
      clearSignedInState(); session.clear(); setMsg('error', 'err.expired'); render(); return;
    }
    state.pro.msg = { kind: 'error', key: r.error === 'network' ? 'err.network' : 'pro.errServer' };
    render();
    return;
  }
  window.location.assign(r.redirectUrl);
}

async function handleTeamRename(e) {
  e.preventDefault();
  if (!state.user || state.team.busy) return;
  const name = state.team.renameInput.trim();
  if (!name) return;
  state.team.busy = true; state.team.msg = null; render();
  const token = await freshToken();
  if (!token) { state.team.busy = false; return; }
  const r = await proClient.teamManage(token, 'rename', { name });
  state.team.busy = false;
  if (!r.ok) {
    state.team.msg = { kind: 'error', key: r.error === 'network' ? 'err.network' : 'err.other' };
    render();
    return;
  }
  state.team.msg = { kind: 'info', key: 'team.renameSaved' };
  await loadTeam();
}

async function handleTeamAssign(e) {
  e.preventDefault();
  if (!state.user || state.team.busy) return;
  const email = cleanEmail(state.team.assignEmail);
  if (!validEmail(email)) {
    state.team.msg = { kind: 'error', key: 'team.errBadMember' };
    render();
    return;
  }
  state.team.busy = true; state.team.msg = null; render();
  const token = await freshToken();
  if (!token) { state.team.busy = false; return; }
  const r = await proClient.teamManage(token, 'assign', {
    email,
    display_name: state.team.assignName.trim(),
    role: state.team.assignRole,
  });
  state.team.busy = false;
  if (!r.ok) {
    const key = r.error === 'seatLimit'
      ? 'team.errSeatLimit'
      : r.error === 'badMember'
        ? 'team.errBadMember'
        : r.error === 'network'
          ? 'err.network'
          : 'err.other';
    state.team.msg = { kind: 'error', key };
    render();
    return;
  }
  state.team.assignName = '';
  state.team.assignEmail = '';
  state.team.msg = { kind: 'info', key: 'team.assignOk', vars: { email } };
  await loadTeam();
}

async function handleTeamRevoke(memberId) {
  if (!state.user || state.team.busy) return;
  state.team.busy = true; state.team.msg = null; render();
  const token = await freshToken();
  if (!token) { state.team.busy = false; return; }
  const r = await proClient.teamManage(token, 'revoke', { member_id: memberId });
  state.team.busy = false;
  if (!r.ok) {
    state.team.msg = { kind: 'error', key: r.error === 'network' ? 'err.network' : 'err.other' };
    render();
    return;
  }
  state.team.msg = { kind: 'info', key: 'team.revokeOk' };
  await loadTeam();
}

async function handleRoleToggle(member) {
  if (!state.user || state.team.busy) return;
  const nextRole = member.role === 'pic' ? 'viewer' : 'pic';
  state.team.busy = true; state.team.msg = null; render();
  const token = await freshToken();
  if (!token) { state.team.busy = false; return; }
  const r = await proClient.teamManage(token, 'set_role', { member_id: member.id, role: nextRole });
  state.team.busy = false;
  if (!r.ok) {
    state.team.msg = { kind: 'error', key: r.error === 'network' ? 'err.network' : 'err.other' };
    render();
    return;
  }
  await loadTeam();
}

async function handleTeamInvitation(action, memberId) {
  if (!state.user || state.team.busy) return;
  state.team.busy = true; state.team.invMsg = null; render();
  const token = await freshToken();
  if (!token) { state.team.busy = false; return; }
  const r = await proClient.teamManage(token, action, { member_id: memberId });
  state.team.busy = false;
  if (!r.ok) {
    if (r.error === 'badCode') {
      clearSignedInState(); session.clear(); setMsg('error', 'err.expired'); render(); return;
    }
    const key = r.error === 'inviteGone'
      ? 'team.errInviteGone'
      : r.error === 'network'
        ? 'err.network'
        : 'err.other';
    state.team.invMsg = { kind: 'error', key };
    render();
    return;
  }
  state.team.invMsg = {
    kind: 'info',
    key: action === 'accept' ? 'team.invAccepted' : action === 'decline' ? 'team.invDeclined' : 'team.leaveOk',
  };
  await loadPro();
}

async function signOut() {
  clearSignedInState();
  state.step = 'email';
  state.email = '';
  render();
  await session.signOut();
}

// ---- Billing Card (Individual Pro + Interactive Team Bundles) ----
function teamBillingSection() {
  const isYear = state.pro.period === 'year';
  const periodShort = t(isYear ? 'team.periodYearShort' : 'team.periodSemShort');
  const priced = priceTeamSelection(state.pro.teamTier, state.pro.extraSeats, state.pro.period);
  const addonRate = isYear ? TEAM_ADDON_PRICE.year : TEAM_ADDON_PRICE.semester;

  const slider = h('input', {
    type: 'range',
    class: 'team-range',
    min: '3',
    max: '20',
    value: String(state.pro.people),
    oninput: (e) => {
      const n = Number(e.target.value);
      state.pro.people = n;
      const rec = recommendTeamBundle(n, state.pro.period);
      state.pro.teamTier = rec.tier;
      state.pro.extraSeats = rec.extraSeats;
      render();
    },
  });

  const tierLabelKey = (tier) => (tier === 'team_3' ? 'team.tier3' : tier === 'team_6' ? 'team.tier6' : 'team.tier12');
  const tierCards = h('div', { class: 'team-grid' },
    ...TEAM_TIERS.map((spec) => {
      const p = priceTeamSelection(spec.tier, 0, state.pro.period);
      const selected = state.pro.teamTier === spec.tier;
      return h('button', {
        type: 'button',
        class: 'team-tier',
        'aria-pressed': String(selected),
        onclick: () => {
          state.pro.teamTier = spec.tier;
          state.pro.extraSeats = Math.max(0, state.pro.people - spec.seats);
          if (state.pro.people < spec.seats) state.pro.extraSeats = 0;
          render();
        },
      },
      h('div', { class: 'plan-top' },
        h('span', { class: 'plan-name' }, t(tierLabelKey(spec.tier))),
        spec.popular ? h('span', { class: 'plan-tag' }, t('team.popular')) : null),
      h('div', { class: 'team-tier-price' }, fmtRp(p.basePriceIdr)),
      h('div', { class: 'team-tier-sub' }, t('team.tierSub', { seats: spec.seats, per: fmtRp(p.perSeatIdr) })),
      h('div', { class: 'team-save-chip' }, t('team.savePct', { pct: p.savePct })));
    }));

  const nameInput = h('input', {
    id: 'f-team-name',
    type: 'text',
    class: 'plain-input',
    maxlength: '120',
    placeholder: t('team.namePlaceholder'),
    value: state.pro.teamNameInput,
    oninput: (e) => { state.pro.teamNameInput = e.target.value; },
  });

  const addonRow = h('div', { class: 'addon-row' },
    h('div', null,
      h('strong', null, t('team.extraLabel')),
      h('div', { class: 'small muted' }, t('team.extraRate', { price: fmtRp(addonRate), period: periodShort }))),
    h('div', { class: 'stepper' },
      h('button', {
        type: 'button',
        class: 'step-btn',
        'aria-label': '-',
        onclick: () => { state.pro.extraSeats = Math.max(0, state.pro.extraSeats - 1); render(); },
      }, '−'),
      h('span', { class: 'step-val' }, String(state.pro.extraSeats)),
      h('button', {
        type: 'button',
        class: 'step-btn',
        'aria-label': '+',
        onclick: () => { state.pro.extraSeats = Math.min(30, state.pro.extraSeats + 1); render(); },
      }, '+')));

  const sumLine = (k, v, cls = '') => h('div', { class: `sum-line${cls ? ' ' + cls : ''}` },
    h('span', { class: 'muted-k' }, k),
    h('span', { class: `val${cls === 'retail' ? ' strike' : ''}` }, v));

  const busy = Boolean(state.pro.payingPlan);
  const summary = h('div', { class: 'sum-box' },
    sumLine(t('team.sumSeats'), t('team.sumSeatsVal', { n: priced.totalSeats, pics: priced.totalSeats - 1 })),
    sumLine(t('team.sumPerSeat'), t('team.sumPerSeatVal', { per: fmtRp(priced.perSeatIdr), period: periodShort, mo: fmtRp(priced.perSeatMonthIdr) })),
    sumLine(t('team.sumRetail'), fmtRp(priced.retailIdr), 'retail'),
    sumLine(t('team.sumSaved'), `${fmtRp(priced.savedIdr)} (${priced.savePct}%)`, 'saved'),
    sumLine(t('team.sumTotal'), fmtRp(priced.totalIdr), 'total'),
    h('button', {
      type: 'button',
      class: 'btn primary',
      disabled: busy,
      onclick: () => payPlan(priced.planId, {
        extraSeats: priced.extraSeats,
        teamName: state.pro.teamNameInput,
      }),
    }, busy ? t('pro.paying') : t('team.payBtn', { total: fmtRp(priced.totalIdr) })));

  return h('div', { class: 'billing-split' },
    h('div', { class: 'billing-controls' },
      h('div', { class: 'team-calc' },
        h('div', { class: 'team-calc-head' },
          h('strong', null, t('team.calcTitle')),
          h('span', { class: 'team-people-pill' }, t('team.calcPeople', { n: state.pro.people }))),
        slider,
        h('div', { class: 'team-ticks' },
          h('span', null, '3'),
          h('span', null, '6'),
          h('span', null, '12'),
          h('span', null, '20')),
        h('p', { class: 'muted small' }, t('team.calcHint'))),
      tierCards,
      addonRow,
      field('f-team-name', t('team.nameLabel'), nameInput)),
    summary);
}

function proCard() {
  const active = isProActive(state.pro.proUntil);
  const teamActive = state.team.isSupervisor && state.team.myTeam;
  const statusText = state.pro.loading
    ? t('pro.statusLoading')
    : teamActive
      ? t('pro.statusTeamActive', {
        used: state.team.myTeam.seats_used,
        cap: state.team.myTeam.seat_limit,
        until: fmtShortDate(state.team.myTeam.pro_until),
      })
      : active
        ? t('pro.statusActive', { until: fmtDate(state.pro.proUntil) })
        : t('pro.statusFree');

  const showTeam = TEAM_SALES_ENABLED && state.pro.billingTab === 'team';
  const modeSegs = !TEAM_SALES_ENABLED ? null : h('div', { class: 'segs', role: 'group' },
    h('button', {
      type: 'button',
      class: 'seg',
      'aria-pressed': String(state.pro.billingTab === 'indiv'),
      onclick: () => { state.pro.billingTab = 'indiv'; render(); },
    }, t('pro.tabIndiv')),
    h('button', {
      type: 'button',
      class: 'seg',
      'aria-pressed': String(state.pro.billingTab === 'team'),
      onclick: () => { state.pro.billingTab = 'team'; render(); },
    }, t('pro.tabTeam')));

  const periodSegs = h('div', { class: 'period-segs', role: 'group' },
    h('button', {
      type: 'button',
      class: 'seg',
      'aria-pressed': String(state.pro.period === 'semester'),
      onclick: () => { state.pro.period = 'semester'; render(); },
    }, t('pro.periodSemester')),
    h('button', {
      type: 'button',
      class: 'seg',
      'aria-pressed': String(state.pro.period === 'year'),
      onclick: () => { state.pro.period = 'year'; render(); },
    }, t('pro.periodYear')));

  const plan = (id, nameKey, priceKey, durKey, best) => {
    const busy = state.pro.payingPlan === id;
    return h('div', { class: `plan-card${best ? ' best' : ''}` },
      h('div', { class: 'plan-top' },
        h('span', { class: 'plan-name' }, t(nameKey)),
        best ? h('span', { class: 'plan-tag' }, t('pro.best')) : null),
      h('div', { class: 'plan-price' }, t(priceKey)),
      h('div', { class: 'plan-dur' }, t(durKey)),
      h('button', {
        type: 'button',
        class: `btn ${best ? 'primary' : 'ghost'}`,
        disabled: Boolean(state.pro.payingPlan),
        onclick: () => payPlan(id),
      }, busy ? t('pro.paying') : t('pro.payBtn')));
  };

  const indivBody = h('div', { class: 'billing-controls' },
    h('p', { class: 'muted small' }, t('pro.indivNote')),
    h('div', { class: 'pro-grid' },
      plan('pro_semester', 'pro.semesterName', 'pro.semesterPrice', 'pro.semesterDur', false),
      plan('pro_year', 'pro.yearName', 'pro.yearPrice', 'pro.yearDur', true)));

  const plansBody = h('div', { class: 'billing-controls' },
    modeSegs,
    showTeam ? periodSegs : null,
    showTeam ? teamBillingSection() : indivBody);

  return h('div', { class: 'card pro-card', id: 'pro' },
    h('div', { class: 'pro-head' },
      h('h2', null, t('pro.title')),
      h('span', { class: `pro-badge${active ? ' active' : ''}` }, statusText)),
    ...state.pro.needsReviewOrders.map((o) =>
      h('p', { class: 'msg error', role: 'alert' }, t('pro.needsReview', {
        orderId: o.order_id,
        amount: fmtRp(Number(o.amount_idr ?? 0)),
      }))),
    state.pro.msg ? h('p', { class: `msg ${state.pro.msg.kind}`, role: state.pro.msg.kind === 'error' ? 'alert' : 'status' }, t(state.pro.msg.key)) : null,
    h('p', { class: 'muted small' }, t(active ? 'pro.activeDesc' : 'pro.desc')),
    active && !teamActive
      ? h('details', { class: 'pro-extend', open: showTeam },
        h('summary', null, t('pro.extend')),
        plansBody)
      : plansBody,
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn ghost', disabled: state.pro.loading, onclick: loadPro }, t('pro.refresh'))));
}

function orderStatusClass(status) {
  if (status === 'paid') return 'ok';
  if (status === 'pending' || status === 'needs_review') return 'warn';
  return 'muted';
}

function orderStatusLabel(status) {
  const k = `orders.status.${status}`;
  return STRINGS[lang]?.[k] || STRINGS.id?.[k] || status;
}

function ordersCard() {
  const list = state.orders.list;
  const rows = state.orders.loading && !list.length
    ? h('p', { class: 'muted small' }, t('orders.loading'))
    : !list.length
      ? h('p', { class: 'muted small' }, t('orders.empty'))
      : h('div', { class: 'orders-list' },
        ...list.map((o) => {
          const invNo = o.invoice_number || o.order_id;
          const isPaid = o.status === 'paid';
          const isPending = o.status === 'pending' && isTrustedMidtransUrl(o.snap_redirect_url);
          const dateVal = o.paid_at || o.created_at;
          const planTitle = getOrderPlanLabel(o.plan_id, lang);
          const metaParts = [fmtDate(dateVal)];
          if (o.payment_type) metaParts.push(formatPaymentMethod(o.payment_type, lang));
          if (o.team_name) metaParts.push(o.team_name);

          return h('div', { class: 'order-row' },
            h('div', { class: 'order-main' },
              h('div', { class: 'order-top' },
                h('span', { class: 'order-inv mono' }, invNo),
                h('span', { class: `chip ${orderStatusClass(o.status)}` }, orderStatusLabel(o.status))),
              h('div', { class: 'order-plan' }, planTitle),
              h('div', { class: 'order-meta' }, metaParts.join(' · '))),
            h('div', { class: 'order-side' },
              h('div', { class: 'order-amt' }, fmtRp(Number(o.amount_idr ?? 0))),
              h('div', { class: 'order-actions' },
                isPending
                  ? h('a', {
                    class: 'btn primary sm',
                    href: o.snap_redirect_url,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                  }, t('orders.payContinue'))
                  : null,
                h('button', {
                  type: 'button',
                  class: 'btn ghost sm',
                  onclick: () => { state.orders.activeReceipt = o; render(); },
                }, t(isPaid ? 'orders.receiptBtn' : 'orders.invoiceBtn')))));
        }));

  return h('div', { class: 'card orders-card', id: 'riwayat' },
    h('div', { class: 'pro-head' },
      h('h2', null, t('orders.title')),
      h('button', {
        type: 'button',
        class: 'btn ghost sm',
        disabled: state.orders.loading,
        onclick: loadPro,
      }, t('pro.refresh'))),
    h('p', { class: 'muted small' }, t('orders.desc')),
    rows);
}

function receiptModal() {
  const o = state.orders.activeReceipt;
  if (!o) return null;
  const isPaid = o.status === 'paid';
  const invNo = o.invoice_number || o.order_id;
  const totalSeats = Number(o.seat_count ?? 1) + Math.max(0, Number(o.extra_seats ?? 0));
  const detailRows = [
    [t('receipt.invoiceNo'), invNo, 'mono'],
    [t('receipt.orderId'), o.order_id, 'mono'],
    ...(o.provider_tx_id ? [[t('receipt.txId'), o.provider_tx_id, 'mono']] : []),
    [t('receipt.buyer'), state.user?.email || '-', ''],
    [t('receipt.issuedAt'), fmtDate(o.created_at), ''],
    ...(o.paid_at ? [[t('receipt.paidAt'), fmtDate(o.paid_at), '']] : []),
    ...(o.payment_type ? [[t('receipt.method'), formatPaymentMethod(o.payment_type, lang), '']] : []),
    [t('receipt.plan'), getOrderPlanLabel(o.plan_id, lang) + (o.team_name ? ` (${o.team_name})` : ''), ''],
    ...(String(o.plan_id).startsWith('team_') ? [[t('receipt.seats'), t('receipt.seatsVal', { seats: totalSeats }), '']] : []),
    [t('receipt.duration'), t('receipt.durationVal', { days: Number(o.duration_days ?? 0) }), ''],
    [t('receipt.status'), orderStatusLabel(o.status), ''],
  ];

  return h('div', {
    class: 'receipt-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': invNo,
    onclick: (e) => {
      if (e.target === e.currentTarget) {
        state.orders.activeReceipt = null;
        render();
      }
    },
  },
  h('div', { class: 'receipt-sheet' },
    h('div', { class: 'receipt-bar no-print' },
      h('span', { class: 'mono small muted' }, invNo),
      h('div', { class: 'row' },
        h('button', {
          type: 'button',
          class: 'btn primary sm',
          onclick: () => window.print(),
        }, t('receipt.printBtn')),
        h('button', {
          type: 'button',
          class: 'btn ghost sm',
          onclick: () => { state.orders.activeReceipt = null; render(); },
        }, t('receipt.closeBtn')))),
    h('div', { class: 'receipt-header' },
      h('div', null,
        h('div', { class: 'receipt-brand' }, 'RANCOB'),
        h('div', { class: 'receipt-sub' }, t('receipt.brandSub'))),
      h('span', { class: `chip ${orderStatusClass(o.status)}` }, orderStatusLabel(o.status))),
    h('h2', { class: 'receipt-title' }, t(isPaid ? 'receipt.docPaid' : 'receipt.docInvoice')),
    h('dl', { class: 'receipt-dl' },
      ...detailRows.flatMap(([k, v, cls]) => [
        h('dt', null, k),
        h('dd', { class: cls || null }, v),
      ])),
    h('div', { class: 'receipt-total' },
      h('span', null, t(isPaid ? 'receipt.totalPaid' : 'receipt.totalDue')),
      h('strong', null, fmtRp(Number(o.amount_idr ?? 0)))),
    h('p', { class: 'receipt-foot' }, t('receipt.footerNote'))));
}

// ---- Team Invitations Box (consent-gated; independent of TEAM_SALES_ENABLED) ----
function teamInvitationsCard() {
  const list = state.team.invitations;
  if (!list.length && !state.team.invMsg) return null;
  return h('div', { class: 'card inv-card' },
    h('h2', null, t('team.invTitle')),
    state.team.invMsg
      ? h('p', { class: `msg ${state.team.invMsg.kind}`, role: state.team.invMsg.kind === 'error' ? 'alert' : 'status' }, t(state.team.invMsg.key))
      : null,
    ...list.map((inv) =>
      h('div', { class: 'inv-item' },
        h('strong', null, t('team.invFrom', {
          team: inv.team_name,
          role: roleLabel(inv.role),
          until: fmtShortDate(inv.pro_until),
        })),
        h('p', { class: 'inv-disclosure' }, t('team.invDisclosure')),
        h('div', { class: 'row' },
          h('button', {
            type: 'button',
            class: 'btn primary sm',
            disabled: state.team.busy,
            onclick: () => handleTeamInvitation('accept', inv.member_id),
          }, t('team.invAccept')),
          h('button', {
            type: 'button',
            class: 'btn ghost sm',
            disabled: state.team.busy,
            onclick: () => handleTeamInvitation('decline', inv.member_id),
          }, t('team.invDecline'))))));
}

// ---- Assigned Team Banner (for PIC members who accepted a Team seat) ----
function assignedTeamBanner() {
  const at = state.team.assignedTeam;
  if (!at || !at.active) return null;
  return h('div', { class: 'assigned-card' },
    h('div', null,
      h('h3', null, t('team.assignedTitle', { team: at.team_name })),
      h('p', null, t('team.assignedBody', { role: roleLabel(at.role), until: fmtShortDate(at.pro_until) }))),
    h('button', {
      type: 'button',
      class: 'btn danger-ghost',
      disabled: state.team.busy,
      onclick: () => handleTeamInvitation('leave', at.member_id),
    }, t('team.leaveBtn')));
}

// ---- Supervisor-ONLY: Seat Management Panel ----
function seatManagerCard() {
  const team = state.team.myTeam;
  if (!team || !state.team.isSupervisor) return null;
  const used = team.seats_used;
  const cap = team.seat_limit;
  const full = used >= cap;

  const renameInput = h('input', {
    id: 'f-rename-team',
    type: 'text',
    class: 'plain-input',
    maxlength: '120',
    value: state.team.renameInput,
    oninput: (e) => { state.team.renameInput = e.target.value; },
  });

  const expCountByOwner = new Map();
  for (const exp of state.dash.experiments) {
    if (!exp.archived && exp.owner_id) {
      expCountByOwner.set(exp.owner_id, (expCountByOwner.get(exp.owner_id) ?? 0) + 1);
    }
  }

  const memberRows = h('div', { class: 'member-list' },
    ...state.team.members.map((m) => {
      const trialCount = m.user_id ? (expCountByOwner.get(m.user_id) ?? 0) : 0;
      return h('div', { class: 'member-item' },
        h('div', { class: 'member-meta' },
          h('div', { class: 'member-top' },
            h('span', { class: 'member-name' }, m.display_name || m.email),
            h('span', { class: `chip${m.role === 'supervisor' ? ' ok' : ''}` }, roleLabel(m.role)),
            h('span', { class: `chip ${m.status === 'active' ? 'ok' : 'warn'}` }, t(m.status === 'active' ? 'team.statusActive' : 'team.statusInvited'))),
          h('span', { class: 'member-mail' }, `${m.email}${trialCount > 0 ? ` · ${trialCount} percobaan aktif` : ''}`)),
        m.is_owner
          ? null
          : h('div', { class: 'member-actions' },
            h('button', {
              type: 'button',
              class: 'btn ghost sm',
              disabled: state.team.busy,
              onclick: () => handleRoleToggle(m),
            }, m.role === 'pic' ? t('team.roleViewer') : t('team.rolePic')),
            h('button', {
              type: 'button',
              class: 'btn danger-ghost',
              disabled: state.team.busy,
              onclick: () => handleTeamRevoke(m.id),
            }, t('team.revokeBtn'))));
    }));

  const nameIn = h('input', {
    id: 'f-pic-name',
    type: 'text',
    class: 'plain-input',
    maxlength: '120',
    placeholder: t('team.assignNamePh'),
    value: state.team.assignName,
    oninput: (e) => { state.team.assignName = e.target.value; },
  });
  const emailIn = h('input', {
    id: 'f-pic-email',
    type: 'email',
    class: 'plain-input',
    placeholder: t('team.assignEmailPh'),
    value: state.team.assignEmail,
    oninput: (e) => { state.team.assignEmail = e.target.value; },
  });
  const roleSel = h('select', {
    id: 'f-pic-role',
    class: 'plain-select',
    onchange: (e) => { state.team.assignRole = e.target.value; },
  },
  h('option', { value: 'pic', selected: state.team.assignRole === 'pic' }, t('team.rolePic')),
  h('option', { value: 'viewer', selected: state.team.assignRole === 'viewer' }, t('team.roleViewer')));

  const assignSection = h('form', { class: 'assign-box', novalidate: true, onsubmit: handleTeamAssign },
    h('h3', null, t('team.assignTitle')),
    full
      ? h('div', { class: 'msg error' },
        t('team.fullNotice', { used, cap }))
      : null,
    h('div', { class: 'assign-grid' },
      field('f-pic-name', t('team.assignName'), nameIn),
      field('f-pic-email', t('team.assignEmail'), emailIn),
      field('f-pic-role', t('team.assignRole'), roleSel)),
    h('div', { class: 'row' },
      h('button', {
        type: 'submit',
        class: 'btn primary',
        disabled: state.team.busy || full,
      }, state.team.busy ? t('team.assignBusy') : t('team.assignBtn')),
      TEAM_SALES_ENABLED
        ? h('button', {
          type: 'button',
          class: 'btn ghost',
          disabled: Boolean(state.pro.payingPlan),
          onclick: () => payPlan('team_addon_year', { extraSeats: 1 }),
        }, t('team.addonBtn', { price: fmtRp(prorateAddonSeatIdr(team.pro_until)) }))
        : null),
    TEAM_SALES_ENABLED ? h('p', { class: 'muted small' }, t('team.addonNote')) : null);

  return h('div', { class: 'seats-split' },
    h('div', { class: 'card' },
      h('div', { class: 'seat-head' },
        h('div', null,
          h('h2', null, t('team.seatsTitle')),
          h('p', { class: 'muted small' }, t('team.seatsDesc'))),
        h('div', { class: 'seat-meter' },
          h('progress', { class: 'spv-bar', value: String(used), max: String(cap) }),
          h('strong', null, t('team.seatsUsage', { used, cap })))),
      state.team.msg ? h('p', { class: `msg ${state.team.msg.kind}`, role: state.team.msg.kind === 'error' ? 'alert' : 'status' }, t(state.team.msg.key, state.team.msg.vars)) : null,
      h('form', { class: 'rename-row', onsubmit: handleTeamRename },
        renameInput,
        h('button', { type: 'submit', class: 'btn ghost sm', disabled: state.team.busy }, t('team.renameBtn'))),
      memberRows),
    h('div', { class: 'card' }, assignSection));
}

// ---- Supervisor-ONLY: Live Multi-PIC Experiment Dashboard ----
function trialRowEl(exp) {
  const pct = Math.max(0, Math.min(100, Number(exp.progress_pct ?? 0)));
  const statusChip = pct >= 100
    ? t('dash.doneLabel')
    : exp.next_dap != null
      ? t('dash.nextDap', { dap: exp.next_dap })
      : null;

  return h('div', { class: 'trial-row' },
    h('div', null,
      h('div', { class: 'trial-title' }, exp.title),
      h('div', { class: 'trial-meta' },
        exp.design ? h('span', { class: 'chip' }, exp.design.toUpperCase()) : null,
        exp.crop ? h('span', { class: 'chip' }, exp.crop) : null,
        exp.pic_name ? h('span', null, exp.pic_name) : null,
        exp.location ? h('span', null, exp.location) : null,
        h('span', null, t('dash.metaPlots', { plots: exp.plot_count ?? 0, treatments: exp.treatment_count ?? 0 })),
        h('span', null, t('dash.updated', { time: fmtShortDate(exp.updated_at) })))),
    h('div', { class: 'trial-prog' },
      h('span', { class: 'trial-pct' }, `${pct}%`),
      h('progress', { class: 'spv-bar', value: String(pct), max: '100' }),
      statusChip ? h('span', { class: 'small muted' }, statusChip) : null));
}

function supervisorDashboardCard() {
  if (!state.team.isSupervisor || !state.dash.enabled) return null;
  const all = state.dash.experiments;
  const sum = summarizeSupervisorData(all, state.dash.members);

  const q = state.dash.query.trim().toLowerCase();
  const filtered = all.filter((e) => {
    const done = Number(e.progress_pct ?? 0) >= 100;
    const matchFilter = state.dash.filter === 'all'
      ? true
      : state.dash.filter === 'archive'
        ? Boolean(e.archived)
        : state.dash.filter === 'done'
          ? !e.archived && done
          : !e.archived && !done;
    if (!matchFilter) return false;
    if (!q) return true;
    const hay = `${e.title} ${e.pic_name} ${e.owner_email} ${e.crop} ${e.location} ${e.design}`.toLowerCase();
    return hay.includes(q);
  });

  const kpi = (labelKey, value) => h('div', { class: 'kpi-card' },
    h('span', { class: 'kpi-label' }, t(labelKey)),
    h('span', { class: 'kpi-val' }, String(value)));

  const searchIn = h('input', {
    type: 'text',
    class: 'plain-input dash-search',
    placeholder: t('dash.searchPh'),
    value: state.dash.query,
    oninput: (e) => { state.dash.query = e.target.value; render(); },
  });

  const filterBtn = (key, labelKey) => h('button', {
    type: 'button',
    class: 'pill-btn',
    'aria-pressed': String(state.dash.filter === key),
    onclick: () => { state.dash.filter = key; render(); },
  }, t(labelKey));

  const viewBtn = (key, labelKey) => h('button', {
    type: 'button',
    class: 'pill-btn',
    'aria-pressed': String(state.dash.view === key),
    onclick: () => { state.dash.view = key; render(); },
  }, t(labelKey));

  let body;
  if (all.length === 0) {
    body = h('p', { class: 'muted' }, t('dash.empty'));
  } else if (filtered.length === 0) {
    body = h('p', { class: 'muted' }, t('dash.noMatch'));
  } else if (state.dash.view === 'compact') {
    body = h('div', { class: 'member-list' }, ...filtered.map(trialRowEl));
  } else {
    const grouped = summarizeSupervisorData(filtered, state.dash.members).groups
      .filter((g) => g.experiments.length > 0 || (q === '' && state.dash.filter === 'active'));
    body = h('div', null, ...grouped.map((g) =>
      h('details', { class: 'pic-group', open: g.experiments.length > 0 },
        h('summary', null,
          h('span', null, `${g.label} (${roleLabel(g.role)})`),
          h('span', { class: 'small muted' }, g.experiments.length > 0
            ? t('dash.picSummary', { count: g.experiments.length, avg: g.avgProgress })
            : t('dash.picNoTrials'))),
        g.experiments.length > 0
          ? h('div', { class: 'pic-group-body' }, ...g.experiments.map(trialRowEl))
          : null)));
  }

  return h('div', { class: 'card' },
    h('div', { class: 'pro-head' },
      h('div', null,
        h('h2', null, `${t('dash.title')} · ${state.team.myTeam?.name ?? ''}`),
        h('p', { class: 'muted small' }, t('dash.sub'))),
      h('button', {
        type: 'button',
        class: 'btn ghost sm',
        disabled: state.dash.loading,
        onclick: loadSupervisorDashboard,
      }, t('pro.refresh'))),
    h('div', { class: 'kpi-grid' },
      kpi('dash.kpiActive', sum.activeCount),
      kpi('dash.kpiPics', sum.activePics),
      kpi('dash.kpiAvg', `${sum.avgProgress}%`),
      kpi('dash.kpiReady', sum.completedCount)),
    h('div', { class: 'dash-toolbar' },
      searchIn,
      h('div', { class: 'dash-pills' },
        filterBtn('active', 'dash.filterActive'),
        filterBtn('done', 'dash.filterDone'),
        filterBtn('archive', 'dash.filterArchive'),
        filterBtn('all', 'dash.filterAll')),
      h('div', { class: 'dash-pills' },
        viewBtn('pic', 'dash.viewByPic'),
        viewBtn('compact', 'dash.viewCompact'))),
    body);
}

function profileCard() {
  return h('div', { class: 'profile-banner' },
    h('div', { class: 'profile-who' },
      avatarEl(),
      h('div', null,
        h('h1', null, t('prof.title')),
        h('p', null, t('in.as', { email: state.user.email })),
        h('p', { class: 'muted small' }, t(state.user.ephemeral ? 'in.ephemeralActive' : 'in.sharedHint')))),
    h('div', { class: 'row' },
      h('a', { class: 'btn primary sm', href: '../app/' }, t('in.app')),
      h('button', { type: 'button', class: 'btn ghost sm', onclick: signOut }, t('btn.signout'))),
    h('details', { class: 'profile-details' },
      h('summary', null, t('prof.id')),
      profileRows(),
      h('p', { class: 'muted small' }, t('in.body')),
      h('p', { class: 'small' }, h('a', { href: '../hapus-data.html' }, t('in.delete')))));
}

function authShell(inner) {
  return h('div', { class: 'auth-shell' },
    h('div', { class: 'auth-head' },
      h('h1', null, t('page.title')),
      h('p', null, t('page.lead'))),
    inner);
}

function renderSidebarNav() {
  if (!sbTeamNav) return;
  clear(sbTeamNav);
  const isSup = Boolean(state.user && state.team.isSupervisor && state.team.myTeam);
  const sbBtn = (active, iconPath, label, onclick) => h('button', {
    type: 'button',
    class: `sb-link${active ? ' active' : ''}`,
    'aria-pressed': String(active),
    onclick,
  }, icon(iconPath), h('span', null, label));

  if (!isSup) {
    append(sbTeamNav, sbBtn(true, ICON.person, t('page.title'), () => {
      root.scrollIntoView?.({ block: 'start' });
    }));
    return;
  }

  append(sbTeamNav,
    h('div', { class: 'sb-section' }, t('team.workspaceNav')),
    sbBtn(state.team.wsTab === 'dash', ICON.dash, t('team.navDash'), () => { state.team.wsTab = 'dash'; render(); }),
    sbBtn(state.team.wsTab === 'seats', ICON.users, t('team.navSeats', { used: state.team.myTeam.seats_used, cap: state.team.myTeam.seat_limit }), () => { state.team.wsTab = 'seats'; render(); }),
    sbBtn(state.team.wsTab === 'billing', ICON.crown, t('team.navBilling'), () => { state.team.wsTab = 'billing'; render(); }));
}

function signedIn() {
  const isSup = state.team.isSupervisor && state.team.myTeam;
  if (!isSup) {
    return h('div', null, profileCard(), teamInvitationsCard(), assignedTeamBanner(), proCard(), ordersCard());
  }

  const wsTab = (id, label) => h('button', {
    type: 'button',
    class: 'ws-tab',
    'aria-pressed': String(state.team.wsTab === id),
    onclick: () => { state.team.wsTab = id; render(); },
  }, label);

  const nav = h('div', { class: 'ws-tabs', role: 'group', 'aria-label': t('team.workspaceNav') },
    wsTab('dash', t('team.navDash')),
    wsTab('seats', t('team.navSeats', { used: state.team.myTeam.seats_used, cap: state.team.myTeam.seat_limit })),
    wsTab('billing', t('team.navBilling')));

  const content = state.team.wsTab === 'dash'
    ? supervisorDashboardCard()
    : state.team.wsTab === 'seats'
      ? seatManagerCard()
      : h('div', null, profileCard(), teamInvitationsCard(), assignedTeamBanner(), proCard(), ordersCard());

  return h('div', null, nav, content);
}

function render() {
  if (box.hidden || menuFor !== !!state.user) buildMenu();
  paintAvatar();
  renderSidebarNav();
  mainEl?.classList.toggle('wide-workspace', Boolean(state.user && state.team.isSupervisor));
  clear(root);
  append(
    root,
    state.user ? signedIn() : authShell(state.step === 'code' ? codeStep() : emailStep()),
    receiptModal(),
  );
  paintResend();
  const focus = state.user ? null : document.getElementById(state.step === 'code' ? 'f-code' : 'f-email');
  if (focus && !state.busy && document.activeElement === document.body) focus.focus({ preventScroll: true });
}

// ---- Account menu: the avatar in the header opens the same card as the app ----
const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON = {
  person: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 21c0-4 4-6 8-6s8 2 8 6',
  dash: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  crown: 'M3 8l4 4 5-7 5 7 4-4-2 11H5z',
  help: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 1-1 1.7M12 17h.01',
  shield: 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  out: 'M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4M16 8l4 4-4 4M20 12H9',
};
function icon(d) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  for (const [k, v] of Object.entries({ width: '20', height: '20', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

const btn = document.getElementById('acct-btn');
const box = document.getElementById('acct-menu');
let menuFor = null;
let darkSwitch = null;
let themeMode = parseTheme(safe(() => localStorage.getItem('rancob.akun.theme')));
const systemDark = () => !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);

function applyTheme() {
  const rootEl = document.documentElement;
  if (themeMode) rootEl.setAttribute('data-theme', themeMode); else rootEl.removeAttribute('data-theme');
}
function paintSwitch() {
  if (!darkSwitch) return;
  const on = isDark(themeMode, systemDark());
  darkSwitch.setAttribute('aria-checked', String(on));
  darkSwitch.classList.toggle('on', on);
}
function setTheme(mode) {
  themeMode = mode;
  safe(() => (mode ? localStorage.setItem('rancob.akun.theme', mode) : localStorage.removeItem('rancob.akun.theme')));
  applyTheme();
  paintSwitch();
}

function openMenu(open, restoreFocus = false) {
  box.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) box.querySelector('a, button')?.focus();
  else if (restoreFocus) btn.focus();
}

function paintAvatar() {
  btn.classList.toggle('out', !state.user);
  clear(btn);
  btn.append(state.user ? document.createTextNode(initialOf(state.user.email)) : icon(ICON.person));
}

function avatarEl() {
  const a = h('span', { class: `avatar big${state.user ? '' : ' out'}`, 'aria-hidden': 'true' });
  a.append(state.user ? document.createTextNode(initialOf(state.user.email)) : icon(ICON.person));
  return a;
}

function row(tag, attrs, d, label) {
  return h(tag, { class: 'am-item', ...attrs }, icon(d), h('span', { class: 'am-label' }, label));
}

function focusForm() {
  const el = document.getElementById('f-email');
  el?.scrollIntoView?.({ block: 'center' });
  el?.focus();
}

function buildMenu() {
  clear(box);
  const isSigned = !!state.user;
  menuFor = isSigned;
  const close = () => openMenu(false);
  const head = isSigned
    ? h('div', { class: 'am-head' }, avatarEl(),
      h('div', { class: 'am-who' }, h('div', { class: 'am-name' }, t('menu.accountName')), h('div', { class: 'am-mail' }, state.user.email)))
    : h('div', { class: 'am-head col' },
      h('div', { class: 'am-head' }, avatarEl(),
        h('div', { class: 'am-who' }, h('div', { class: 'am-name' }, t('menu.outTitle')), h('div', { class: 'am-mail' }, t('menu.outBody')))),
      h('button', { type: 'button', class: 'btn primary', onclick: () => { close(); focusForm(); } }, t('menu.signIn')));
  const pro = h('a', { class: 'am-pro', href: '../paket.html' },
    h('span', { class: 'am-crown' }, icon(ICON.crown)),
    h('span', { class: 'am-label' }, h('span', { class: 'am-pt' }, t('menu.proTitle')), h('span', { class: 'am-ps' }, t('menu.proSub'))),
    h('span', { class: 'am-chip' }, 'PRO'));
  const mine = isSigned
    ? h('div', { class: 'am-group' },
      row('button', { type: 'button', onclick: () => { close(); root.scrollIntoView?.({ block: 'start' }); root.focus(); } }, ICON.person, t('menu.profile')))
    : null;
  const links = h('div', { class: 'am-group' },
    row('a', { href: '../faq.html' }, ICON.help, t('menu.help')),
    row('a', { href: '../privasi.html' }, ICON.shield, t('menu.legal')));
  darkSwitch = h('button', { type: 'button', role: 'switch', class: 'sw', 'aria-checked': 'false', 'aria-label': t('menu.dark'), onclick: () => setTheme(toggled(themeMode, systemDark())) }, h('span', { class: 'sw-dot' }));
  const dark = h('div', { class: 'am-group' },
    h('div', { class: 'am-item static' }, icon(ICON.moon), h('span', { class: 'am-label' }, t('menu.dark')), darkSwitch));
  paintSwitch();
  append(box, head, h('hr', { class: 'am-sep' }), pro, mine, links, dark,
    isSigned ? h('button', { type: 'button', class: 'am-out', onclick: () => { close(); signOut(); } }, icon(ICON.out), t('btn.signout')) : null,
    isSigned ? h('a', { class: 'am-del', href: '../hapus-data.html' }, t('menu.delete')) : null);
}

btn.addEventListener('click', () => openMenu(box.hidden));
document.addEventListener('click', (e) => {
  if (!box.hidden && !box.contains(e.target) && !btn.contains(e.target)) openMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (state.orders.activeReceipt) {
      state.orders.activeReceipt = null;
      render();
      return;
    }
    if (!box.hidden) openMenu(false, true);
  }
});
box.addEventListener('focusout', (e) => {
  if (!box.hidden && e.relatedTarget && !box.contains(e.relatedTarget) && e.relatedTarget !== btn) openMenu(false);
});
if (window.matchMedia) window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', paintSwitch);
applyTheme();

function applyStatic() {
  document.documentElement.lang = lang;
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  for (const el of document.querySelectorAll('[data-t-label]')) el.setAttribute('aria-label', t(el.dataset.tLabel));
  buildMenu();
  document.title = lang === 'en' ? 'Rancob account – sign in and sign up' : 'Akun Rancob – masuk dan daftar';
}
document.getElementById('lang').addEventListener('click', () => {
  lang = lang === 'id' ? 'en' : 'id';
  safe(() => localStorage.setItem('rancob.akun.lang', lang));
  applyStatic(); render();
});

applyStatic();

async function init() {
  const params = new URLSearchParams(location.search);
  if (params.get('payment') === 'finish') {
    state.pro.msg = { kind: 'info', key: 'pro.returned' };
    params.delete('payment');
    const q = params.toString();
    history.replaceState(null, '', location.pathname + (q ? `?${q}` : '') + location.hash);
  }
  const fromLink = parseAuthHash(location.hash);
  if (fromLink) history.replaceState(null, '', location.pathname + location.search);
  if (fromLink?.token) {
    const r = await auth.getUser(fromLink.token);
    if (r.ok) {
      state.user = session.save({ ...fromLink, email: r.user.email }, { ephemeral: state.ephemeral });
      safe(() => sessionStorage.removeItem('rancob.akun.ephemeral'));
    }
    else setMsg('error', r.error === 'network' ? 'err.network' : 'err.link');
  } else if (fromLink?.error) {
    setMsg('error', fromLink.error === 'link' ? 'err.link' : 'err.other');
  }
  session.subscribe((next) => {
    const wasSignedIn = Boolean(state.user);
    if (!next) {
      if (wasSignedIn) {
        clearSignedInState();
        render();
      }
      return;
    }
    const prevEmail = state.user?.email;
    state.user = next;
    if (!wasSignedIn || prevEmail !== next.email) {
      state.profile = null;
      render();
      loadProfile();
    } else {
      render();
    }
  });
  render();
  loadProfile();
}
init();
