// Progressive enhancement for the Hero RCBD 4x4 plot preview.
const grid = document.getElementById('hero-plot-grid');
const btn = document.getElementById('hero-shuffle');
const seedEl = document.getElementById('hero-seed');

if (grid && btn) {
  const en = (document.documentElement.lang || 'id').toLowerCase().startsWith('en');
  const treatments = [
    { code: en ? 'T1' : 'P1', cls: 'p1' },
    { code: en ? 'T2' : 'P2', cls: 'p2' },
    { code: en ? 'T3' : 'P3', cls: 'p3' },
    { code: en ? 'T4' : 'P4', cls: 'p4' },
  ];
  const shuffle = (arr) => {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  btn.addEventListener('click', () => {
    const cells = grid.querySelectorAll('.cell');
    if (cells.length !== 16) return;
    for (let block = 0; block < 4; block++) {
      const order = shuffle(treatments);
      for (let col = 0; col < 4; col++) {
        const cell = cells[block * 4 + col];
        const item = order[col];
        cell.textContent = item.code;
        cell.className = `cell ${item.cls} is-pop`;
      }
    }
    if (seedEl) {
      const seed = Math.floor(1000 + Math.random() * 9000);
      seedEl.textContent = `Seed #${seed}`;
    }
    window.setTimeout(() => {
      cells.forEach((c) => c.classList.remove('is-pop'));
    }, 220);
  });
}
