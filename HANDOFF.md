# HANDOFF — Rancob Site (`rancob-site` / `https://rancob.id/`)

Panduan ringkas agar agen AI baru di **Antigravity Remote Agent (Cloud)** dapat memahami arsitektur, keputusan desain, dan alur pengembangan `rancob.id` tanpa perlu membaca seluruh riwayat chat.

> **Catatan keamanan:** Repositori ini **publik** dan disajikan langsung oleh GitHub Pages. Jangan pernah menambahkan API key rahasia, token, `.env`, atau kredensial ke repositori ini.

---

## 1. Tujuan & Arsitektur

- **Produk:** Website pemasaran publik, **Rancob Web** (`/app/`, PWA *offline-first*), dan portal akun/pembayaran Pro (`/akun/`) untuk **Rancob** oleh Agronominion.
- **Repo Terkait:**
  - Website & Web PWA: `k2tsvfgv5w-a11y/rancob` (**public**, GitHub Pages, branch `main`)
  - Aplikasi Android & Backend Supabase: `k2tsvfgv5w-a11y/rancob-app` (**private**, branch `main`)
- **Struktur Utama:**
  - Halaman statis publik (`index.html`, `en.html`, `paket.html`, `faq.html`, `kontak.html`, `validasi.html`, `privasi.html`, `syarat.html`, `hapus-data.html`, `penguji/index.html`).
  - `/app/` — Rancob Web PWA (ESM JavaScript murni, `app/core.js` hasil kompilasi Dart → JS dari `agri_core`, `app/js/productivity.js`, `app/app.css`, 7 font self-hosted `.woff2` `IBM Plex Sans` & `IBM Plex Mono` di `app/fonts/`, `manifest.webmanifest`, `sw.js`).
  - `/akun/` — Portal login email OTP & pembelian Rancob Pro (Midtrans).
  - `tools/` — Skrip Node.js pengujian, pengecekan tautan, validasi statistik, sinkronisasi paket, dan build `core.js`.

---

## 2. Fitur Selesai & Status Terakhir (31 Desember 2026)

- **Transisi Penuh ke Rilis Publik:** seluruh referensi *"uji tertutup"* / *"menunggu rilis Google Play"* sudah dihapus; semua 10 halaman HTML memuat tautan langsung ke **`https://play.google.com/store/apps/details?id=id.rancob.app`**.
- **FAQ Global (`c55f9d4`):** keterangan *"(saat ini tersedia di Indonesia)"* sudah dihapus dari `faq.html` mengikuti ekspansi Play Store ke 178 negara/wilayah.
- **Rancob Web PWA (`app/`):**
  - Desain visual **Arah C (Scientific Refinement)** dengan font `IBM Plex Sans` & `IBM Plex Mono` self-hosted (tanpa request Google Fonts eksternal) dan tabel tiga garis (*booktabs*).
  - Fitur produktivitas desktop: tempel multi-sel Excel/Sheets + Undo + navigasi tombol panah, kolom `± SD`, ekspor grafik batang SVG/PNG 2× (mode **Warna** & **B/W Jurnal** berbasis `<pattern>`), salin tabel HTML ke Word/Docs, dan `@media print`.
  - Mode offline PWA dengan `sw.js` (`CACHE_NAME = 'rancob-web-v5'`, precaching memakai `cache: 'reload'` agar tidak mencampur file segar dengan cache HTTP lama).
  - Tombol pasang aplikasi `#pwa-install` (`beforeinstallprompt` / `appinstalled`).
- **Kualitas:** `npm test` **84/84 lulus** dan `node tools/check-links.mjs` **282 internal links & anchors OK di 12 halaman**.

---

## 3. Keputusan Teknis & Desain Penting

- **CSP ketat** pada `/app/index.html` dan `/akun/index.html`:
  - `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src https://wxfvupvzxiudmmeyjxqw.supabase.co; form-action 'none'; base-uri 'none'; object-src 'none'`
  - **Jangan** menambahkan `<script>` inline maupun atribut `style=` inline pada DOM/SVG dinamis.
  - Ekspor PNG di `app/js/productivity.js` menggunakan `data:image/svg+xml` (bukan `blob:`).
- **Blok HTML otomatis:** jangan edit manual isi di dalam penanda `<!--paket:...-->...<!--/paket:...-->` atau `<!--validasi:...-->...<!--/validasi:...-->`. Perbarui lewat `npm run sync` / `npm run validasi`.
- **Update Service Worker:** setiap kali mengubah file di dalam `/app/`, naikkan `CACHE_NAME` di `app/sw.js` dan pertahankan `cache: 'reload'` saat precache install.
- **Alur desain UI:** buat mockup HTML statis di `mockups/` (sudah di-gitignore) dan minta persetujuan sebelum mengubah UI utama.

---

## 4. Cara Install, Run, Test & Deploy

Situs ini tidak memakai bundler atau `npm install` (cukup **Node.js 20+**).

```bash
# Preview lokal
python3 -m http.server 8080

# Jalankan seluruh pengujian & pengecekan tautan
npm test
node tools/check-links.mjs
```

### Opsional: Rebuild `app/core.js` / Sinkronisasi Paket
Membutuhkan repo `agri-research-app` di path `RANCOB_APP` (lihat `.env.example`):
```bash
export RANCOB_APP=../agri-research-app
npm run build:core && npm run verify:core && npm run validasi
npm run sync
```

### Deploy
Merge (`--ff-only`) ke branch `main` dan push ke `origin main`. **GitHub Pages** membangun dan menerbitkan perubahan secara otomatis ke `https://rancob.id/`.
Cek status build terbaru via CLI:
```bash
gh api repos/k2tsvfgv5w-a11y/rancob/pages/builds/latest --jq '{status, commit}'
```

---

## 5. Next Steps

1. Pastikan build GitHub Pages untuk commit terbaru sudah berstatus `built` dan cek halaman `faq.html` live.
2. Pantau umpan balik pengguna (WhatsApp / email) pasca-rilis publik Android & Web.
3. Kembangkan iterasi lanjutan pada `/app/` (mis. opsi grafik publikasi tambahan, dukungan ekspor, atau optimasi mobile) sambil menjaga CSP ketat dan `sw.js` tetap sinkron.
