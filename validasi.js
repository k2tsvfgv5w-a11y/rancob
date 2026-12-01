// Tombol salin skrip verifikasi R pada halaman validasi.html.
for (const btn of document.querySelectorAll('.copy-r-btn[data-copy-target]')) {
  btn.addEventListener('click', async () => {
    const pre = document.getElementById(btn.dataset.copyTarget);
    if (!pre) return;
    const text = pre.textContent ?? '';
    const prev = btn.textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Skrip R tersalin';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(pre);
      const sel = getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      btn.textContent = 'Skrip terseleksi';
    }
    setTimeout(() => {
      btn.textContent = prev;
    }, 1800);
  });
}
