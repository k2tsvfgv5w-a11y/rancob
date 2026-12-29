// Rancob Web: boot, routing, language, messages.
import { createStore } from './store.js';
import { createT } from './i18n.js';
import { makeFmt, clear, h } from './dom.js';
import * as M from './model.js';
import { createViews } from './views.js';
import { createCloudSync, CLOUD_META_KEY, CLOUD_PENDING_KEY } from './cloud-sync.js';
import { createSessionStore } from '../../shared/session.js';
import { createProStatus } from './pro-status.js';
import { SUPABASE_URL, SUPABASE_KEY } from '../../akun/config.js';

const store = createStore();
const session = createSessionStore({ url: SUPABASE_URL, key: SUPABASE_KEY });
const pro = createProStatus({ session, url: SUPABASE_URL, key: SUPABASE_KEY });
const cloud = createCloudSync({ url: SUPABASE_URL, key: SUPABASE_KEY, session });
const guess = () => ((navigator.language || 'id').toLowerCase().startsWith('en') ? 'en' : 'id');
let lang = store.state.lang ?? guess();
const t = createT(() => lang);
const app = document.getElementById('app');

const cloudList = { loading: false, loaded: false, error: null, items: [] };

async function refreshCloudList() {
  if (!session.get()) {
    cloudList.loading = false;
    cloudList.loaded = false;
    cloudList.error = null;
    cloudList.items = [];
    rerender();
    return;
  }
  cloudList.loading = true;
  cloudList.error = null;
  rerender();
  const r = await cloud.listDocuments();
  cloudList.loading = false;
  if (r.ok) {
    cloudList.loaded = true;
    cloudList.items = r.items;
  } else {
    cloudList.error = r.error;
  }
  rerender();
}

const ctx = {
  core: null, info: null, store, session, cloud, cloudList, t,
  user: () => session.get(),
  isPro: () => pro.isPro(),
  refreshCloudList,
  lang: () => lang,
  fmt: () => makeFmt(lang),
  go, rerender, say,
};

function paintAccount() {
  const el = document.getElementById('topbar-account');
  if (!el) return;
  const u = session.get();
  el.textContent = u?.email || t('nav.account');
}

function applyStatic() {
  document.documentElement.lang = lang;
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  for (const el of document.querySelectorAll('[data-t-label]')) el.setAttribute('aria-label', t(el.dataset.tLabel));
  paintAccount();
}

let toastTimer;
function say(message, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 5000);
}

let views;
function render(keepPlace) {
  const y = window.scrollY;
  const active = document.activeElement;
  let restore = null;
  if (keepPlace && active && app.contains(active) && ['SELECT', 'BUTTON'].includes(active.tagName)) {
    restore = { tag: active.tagName, index: [...app.querySelectorAll(active.tagName)].indexOf(active) };
  }
  const hash = location.hash || '#/';
  for (const a of document.querySelectorAll('.sb-nav .sb-link')) {
    const href = a.getAttribute('href');
    if (href === '#/') a.classList.toggle('active', hash === '#/' || hash.startsWith('#/e/'));
    else if (href === '#/baru') a.classList.toggle('active', hash === '#/baru');
  }
  const m = hash.match(/^#\/e\/([\w]+)(?:\/(\w+))?/);
  let node;
  if (hash === '#/baru') node = views.newExperiment();
  else if (m) node = views.experiment(m[1], m[2] ?? 'layout');
  else node = views.home();
  clear(app).append(node);
  const h1 = app.querySelector('h1');
  document.title = `${h1 ? h1.textContent : t('home.title')} – ${t('app.name')}`;
  if (keepPlace) {
    window.scrollTo(0, y);
    if (restore) app.querySelectorAll(restore.tag)[restore.index]?.focus();
  } else {
    window.scrollTo(0, 0);
    if (h1) { h1.setAttribute('tabindex', '-1'); h1.focus({ preventScroll: true }); }
  }
}

function rerender() { render(true); }
function go(hash) {
  if (location.hash === hash || (hash === '#/' && !location.hash)) render(false);
  else location.hash = hash;
}

function boot() {
  applyStatic();
  const core = globalThis.RancobCore;
  if (!core) {
    clear(app).append(h('div', { class: 'card note', role: 'alert' }, t('app.loadFail')));
    return;
  }
  ctx.core = core;
  ctx.info = M.call(core, 'info');
  views = createViews(ctx);
  document.getElementById('lang').addEventListener('click', () => {
    lang = lang === 'id' ? 'en' : 'id';
    store.state.lang = lang;
    store.save();
    applyStatic();
    render(true);
  });
  window.addEventListener('hashchange', () => render(false));
  // Another tab changed the data: take its version instead of overwriting it later.
  window.addEventListener('storage', (ev) => {
    if (ev.key === 'rancob.web.v1') { store.reload(); render(true); }
    else if (ev.key === CLOUD_META_KEY || ev.key === CLOUD_PENDING_KEY) { cloud.reloadMeta(); render(true); }
  });
  pro.subscribe(() => render(true));
  session.subscribe((next) => {
    paintAccount();
    if (next) { refreshCloudList(); pro.refresh(); }
    else {
      pro.clear();
      cloudList.loading = false;
      cloudList.loaded = false;
      cloudList.error = null;
      cloudList.items = [];
      render(true);
    }
  });
  if (session.get()) {
    refreshCloudList();
    pro.refresh();
  }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('../sw.js', { scope: '../' }).catch(() => {});
    });
  }
  const installBtn = document.getElementById('pwa-install');
  let deferredInstall = null;
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    deferredInstall = ev;
    if (installBtn) installBtn.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    deferredInstall = null;
    if (installBtn) installBtn.hidden = true;
  });
  installBtn?.addEventListener('click', async () => {
    if (!deferredInstall) return;
    installBtn.disabled = true;
    try {
      await deferredInstall.prompt();
      const choice = await deferredInstall.userChoice;
      if (choice?.outcome === 'accepted') say(t('app.installed'));
    } catch { /* prompt dismissed or unavailable */ }
    deferredInstall = null;
    installBtn.disabled = false;
    installBtn.hidden = true;
  });
  render(false);
}

boot();
