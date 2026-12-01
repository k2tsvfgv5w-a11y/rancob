// Animasi alur "dari angka ke hasil" di beranda. Tanpa library; hanya mengatur kelas dan teks.
// Tanpa JavaScript atau dengan "kurangi gerak", halaman menampilkan keadaan akhir tiap langkah yang bisa dipilih manual.
const root = document.getElementById('alur');

if (root) {
  const $ = (sel) => root.querySelector(sel);
  const $$ = (sel) => [...root.querySelectorAll(sel)];
  const en = (document.documentElement.lang || 'id').toLowerCase().startsWith('en');
  const num = (v) => (en ? String(v) : String(v).replace('.', ','));
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

  const SAMPLES = ['58.4', '57.9', '59.1'];
  const AVG = '58.47';
  const DUR = [6400, 4000, 6600];
  const MEANS = [
    { v: 39.6, pct: 100 },
    { v: 38.9, pct: 98 },
    { v: 35.4, pct: 89 },
    { v: 32.1, pct: 81 },
  ];
  const steps = $$('.alur-step');
  const inputs = $$('.ph-in');
  const cells = $$('.ph-cell');
  const checks = $$('.ph-list li');
  const rows = $$('.ph-row');
  const anovaRows = $$('.ph-anova tr.r');
  const toggle = $('.alur-toggle');

  let token = 0;
  let current = 1;
  let paused = false;
  let visible = false;

  const wait = (ms, t) => new Promise((res) => setTimeout(() => res(t === token), ms));
  const on = (el, flag = true) => el && el.classList.toggle('is-on', flag);

  function resetScene(n) {
    if (n === 1) {
      inputs.forEach((el) => { el.classList.remove('is-typing'); el.querySelector('b').textContent = ''; });
      on($('.ph-avg'), false);
      $('.ph-btn').classList.remove('is-press');
      cells.forEach((c) => on(c, false));
      $('[data-count]').textContent = '0/16';
      $('.ph-meter i').style.width = '0';
    } else if (n === 2) {
      checks.forEach((c) => on(c, false));
      on($('.ph-go'), false);
    } else {
      anovaRows.forEach((r) => on(r, false));
      on($('.ph-kk'), false);
      rows.forEach((r) => { on(r, false); r.querySelector('.bar i').style.width = '0'; });
      on($('.ph-done'), false);
    }
  }

  function setCount(k) {
    $('[data-count]').textContent = `${k}/16`;
    $('.ph-meter i').style.width = `${(k / 16) * 100}%`;
  }

  // Keadaan akhir sebuah langkah, tanpa animasi.
  function finish(n) {
    resetScene(n);
    if (n === 1) {
      inputs.forEach((el, i) => { el.querySelector('b').textContent = num(SAMPLES[i]); });
      $('[data-avg]').textContent = num(AVG);
      on($('.ph-avg'));
      cells.forEach((c) => on(c));
      setCount(16);
    } else if (n === 2) {
      checks.forEach((c) => on(c));
      on($('.ph-go'));
    } else {
      anovaRows.forEach((r) => on(r));
      on($('.ph-kk'));
      rows.forEach((r, i) => { on(r); r.querySelector('.bar i').style.width = `${MEANS[i].pct}%`; });
      on($('.ph-done'));
    }
  }

  function show(n) {
    current = n;
    root.dataset.scene = String(n);
    steps.forEach((s, i) => {
      const active = i + 1 === n;
      s.classList.toggle('is-active', active);
      s.setAttribute('aria-current', active ? 'step' : 'false');
    });
    root.style.setProperty('--d', `${DUR[n - 1]}ms`);
  }

  async function scene1(t) {
    for (let i = 0; i < SAMPLES.length; i++) {
      const box = inputs[i];
      const out = box.querySelector('b');
      box.classList.add('is-typing');
      for (let k = 1; k <= SAMPLES[i].length; k++) {
        if (!(await wait(110, t))) return false;
        out.textContent = num(SAMPLES[i].slice(0, k));
      }
      box.classList.remove('is-typing');
      if (!(await wait(260, t))) return false;
    }
    $('[data-avg]').textContent = num(AVG);
    on($('.ph-avg'));
    if (!(await wait(700, t))) return false;
    $('.ph-btn').classList.add('is-press');
    if (!(await wait(180, t))) return false;
    $('.ph-btn').classList.remove('is-press');
    for (let i = 0; i < cells.length; i++) {
      on(cells[i]);
      setCount(i + 1);
      if (!(await wait(i === 0 ? 220 : 125, t))) return false;
    }
    return true;
  }

  async function scene2(t) {
    if (!(await wait(450, t))) return false;
    for (const li of checks) {
      on(li);
      if (!(await wait(800, t))) return false;
    }
    on($('.ph-go'));
    return true;
  }

  async function scene3(t) {
    if (!(await wait(350, t))) return false;
    for (const r of anovaRows) {
      on(r);
      if (!(await wait(450, t))) return false;
    }
    on($('.ph-kk'));
    if (!(await wait(450, t))) return false;
    for (let i = 0; i < rows.length; i++) {
      on(rows[i]);
      rows[i].querySelector('.bar i').style.width = `${MEANS[i].pct}%`;
      if (!(await wait(420, t))) return false;
    }
    on($('.ph-done'));
    return true;
  }

  const runners = [null, scene1, scene2, scene3];

  async function loop(from) {
    const t = ++token;
    let n = from;
    root.classList.add('is-playing');
    while (t === token) {
      show(n);
      resetScene(n);
      const started = performance.now();
      if (!(await runners[n](t))) return;
      const left = DUR[n - 1] - (performance.now() - started);
      if (!(await wait(Math.max(300, left), t))) return;
      n = n === 3 ? 1 : n + 1;
      if (n === 1 && !(await wait(500, t))) return;
    }
  }

  function stopAt(n) {
    token++;
    root.classList.remove('is-playing');
    show(n);
    finish(n);
  }

  function canAnimate() {
    return !reduce.matches && !paused && visible && !document.hidden;
  }

  function sync() {
    if (canAnimate()) { if (!root.classList.contains('is-playing')) loop(current); }
    else if (root.classList.contains('is-playing')) { token++; root.classList.remove('is-playing'); finish(current); }
  }

  steps.forEach((btn, i) => btn.addEventListener('click', () => {
    const n = i + 1;
    if (reduce.matches || paused) stopAt(n);
    else loop(n);
  }));

  if (toggle) {
    toggle.addEventListener('click', () => {
      paused = !paused;
      toggle.setAttribute('aria-pressed', String(paused));
      toggle.textContent = paused ? toggle.dataset.play : toggle.dataset.pause;
      if (paused) stopAt(current); else sync();
    });
  }

  reduce.addEventListener?.('change', () => { token++; root.classList.remove('is-playing'); finish(current); sync(); });
  document.addEventListener('visibilitychange', sync);

  show(1);
  finish(1);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      visible = entries.some((e) => e.isIntersecting);
      sync();
    }, { threshold: 0.35 }).observe(root);
  }
}
