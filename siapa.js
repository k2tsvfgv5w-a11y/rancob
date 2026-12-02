// Carousel "Untuk siapa": geser ke samping, tab peran, pindah otomatis, jeda.
// Tanpa JavaScript, jalur geser (scroll-snap) tetap bisa dipakai dan keempat peran tetap terbaca.
const root = document.getElementById('siapa');

if (root) {
  const track = root.querySelector('.sl-track');
  const nav = root.querySelector('.sl-nav');
  const slides = [...root.querySelectorAll('.sl-slide')];
  const tabs = [...root.querySelectorAll('.sl-tab')];
  const toggle = root.querySelector('.sl-toggle');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const n = slides.length;

  let idx = 0;
  let userPaused = false;
  let hovering = false;
  let visible = false;
  let lockUntil = 0;

  nav.hidden = false;
  root.querySelector('.sl').classList.add('is-js');

  function render() {
    tabs.forEach((t, i) => {
      t.classList.toggle('is-active', i === idx);
      t.setAttribute('aria-current', i === idx ? 'true' : 'false');
    });
    // Gerak di dalam adegan hanya berjalan pada slide aktif, dan berhenti saat bagian ini di luar layar.
    slides.forEach((s, i) => s.classList.toggle('is-on', i === idx));
    root.classList.toggle('is-away', !visible || document.hidden);
    const auto = !reduce.matches && !userPaused;
    root.classList.toggle('is-auto', auto);
    root.classList.toggle('is-held', hovering || !visible || document.hidden);
    track.setAttribute('aria-live', auto ? 'off' : 'polite');
    if (toggle) {
      toggle.hidden = reduce.matches;
      toggle.setAttribute('aria-pressed', String(userPaused));
      toggle.textContent = userPaused ? root.dataset.play : root.dataset.pause;
    }
  }

  function setActive(i) {
    if (i === idx) return;
    idx = i;
    render();
  }

  function go(i) {
    const to = (i + n) % n;
    lockUntil = performance.now() + 700;
    idx = to;
    render();
    track.scrollTo({ left: slides[to].offsetLeft - track.offsetLeft, behavior: reduce.matches ? 'auto' : 'smooth' });
  }

  tabs.forEach((t, i) => t.addEventListener('click', () => go(i)));

  let raf = 0;
  track.addEventListener('scroll', () => {
    if (performance.now() < lockUntil) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const w = track.clientWidth || 1;
      setActive(Math.max(0, Math.min(n - 1, Math.round(track.scrollLeft / w))));
    });
  }, { passive: true });

  track.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); go(idx + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(idx - 1); }
  });

  // Batang kemajuan pada tab aktif menentukan waktu pindah; selesai berarti geser ke peran berikutnya.
  root.addEventListener('animationend', (e) => {
    if (e.animationName === 'sl-prog' && root.classList.contains('is-auto') && !root.classList.contains('is-held')) go(idx + 1);
  });

  if (toggle) {
    toggle.addEventListener('click', () => { userPaused = !userPaused; render(); });
  }

  root.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { hovering = true; render(); } });
  root.addEventListener('pointerleave', () => { hovering = false; render(); });
  root.addEventListener('focusin', () => { hovering = true; render(); });
  root.addEventListener('focusout', () => { hovering = false; render(); });
  document.addEventListener('visibilitychange', render);
  reduce.addEventListener?.('change', render);

  if ('IntersectionObserver' in window) {
    new IntersectionObserver((entries) => {
      visible = entries.some((en) => en.isIntersecting);
      render();
    }, { threshold: 0.4 }).observe(root);
  } else {
    visible = true;
  }

  render();
}
