# Rancob Web: sinkron cloud (web-first, langkah 2)

Status: **rancangan**, 30 November 2026. Belum ada kode.

## Tujuan

Rancob Web menjadi produk utama. Percobaan yang dibuat di web bisa disimpan ke akun,
dibuka di browser lain, dan nanti dibuka di aplikasi Android dengan data yang sama.
Pro yang dibeli di web jadi bermakna di web: percobaan aktif tak terbatas dan sinkron.

Di luar cakupan tahap ini: foto, jurnal kegiatan, kolaborasi di web, dan analisis
lanjutan (lingkup analisis tetap sampai uji lanjut).

## Keadaan sekarang (hasil pemeriksaan)

| Bagian | Sekarang | Dampak |
|---|---|---|
| Penyimpanan web | `localStorage` kunci `rancob.web.v1`, model sendiri (`app/js/model.js`) | Perlu pengubah ke format dokumen Android |
| Format cloud | `rancob_documents.document` = JSON `version: 1` berisi salinan baris tabel Drift per percobaan (`experiments`, `treatments`, `plots`, `parameters`, `observation_sessions`, `session_parameters`, `observations`, `factors`, `factor_levels`, `plot_notes`, `photos`, `outlier_reviews`, `field_logs`, `field_log_photos`, `activity_plots`). Kodec: `lib/data/research_document.dart` (repo aplikasi) | Web harus menulis baris dengan kolom dan ID yang sama persis |
| Tulis | RPC `public.rancob_write_document(id, expected_revision, operation_id, document, deleted)` dengan revisi optimistis | Konflik harus ditangani (revisi berubah) |
| Baca | `rancob_documents` lewat REST, dijaga RLS per pemilik/anggota | Cukup `select` |
| Aturan paket (server) | Gratis: 1 dokumen hidup; Pro: tak terbatas (`20261125020000_free_sync_one_experiment.sql`, galat `PT402`) | Web cukup menampilkan galat server dengan bahasa yang jelas |
| Sesi akun | `/akun/` menyimpan token di `sessionStorage` (`rancob.akun.session`), per tab, tanpa penyegaran | Perlu sesi bersama `/app/` dan penyegaran token |
| Keamanan halaman | `/app/` memakai CSP `connect-src 'none'` dan privasi menjanjikan data tidak dikirim | CSP dan teks privasi harus diubah, hanya ke origin Supabase |
| Branch tertahan `next/v2-agrokompleks` | Analisis lanjutan (Levene, transformasi, Kruskal-Wallis), bukan sinkron | Tidak dipakai di sini |

## Prinsip

1. **Satu format.** Web membaca dan menulis dokumen `version: 1` yang sama dengan Android.
   Tidak ada format cloud kedua.
2. **Jangan menghapus yang tidak dipahami.** Saat menyimpan dokumen yang dibuat di Android,
   web hanya mengganti tabel yang ia kelola (rancangan, perlakuan, petak, parameter, sesi,
   pengamatan, faktor) dan menyalin apa adanya tabel lain (foto, jurnal, catatan, tinjauan
   pencilan). Baris dengan kolom yang tidak dikenal juga dipertahankan.
3. **Lokal dulu, cloud bila diminta.** Tanpa akun, web tetap seperti sekarang. Sinkron hanya
   untuk percobaan yang pengguna pilih "Simpan ke akun".
4. **Server yang memutuskan paket.** Web tidak menghitung batas sendiri, hanya menampilkan
   jawaban server.
5. **Statistik tidak berubah.** Mesin hitung tetap `agri_core` yang sama.

## Tahapan

### W1: Pengubah format (tanpa jaringan) — selesai 30 November 2026
`app/js/cloud-format.js` (`fromDocument`, `toDocument`, `encodeDocument`, `parseDocument`).
Uji: `tools/test-cloud-format.mjs` (dokumen asli Android dibuka lalu disimpan ulang identik
sampai ke byte) dan, di repo aplikasi, `test/web_document_test.dart` (dokumen buatan web lolos
`ResearchDocumentCodec.validate`, bisa dimuat, dan ditangkap ulang identik). Berkas uji web dibuat
ulang dengan `node tools/cloud-fixtures.mjs <repo aplikasi>/test/fixtures`.
Batas yang diketahui: parameter yang diukur di HST tertentu dan saat panen sekaligus ditulis
dengan jadwal `days`; sesi panennya tetap tertaut lewat `session_parameters`.

- Fungsi murni `toDocument(webExperiment, baseDocument?)` dan `fromDocument(document)`
  di `app/js/cloud-format.js`, atau di Dart `core/` bila lebih aman untuk tipe data.
- ID memakai `uid()` 32 heks yang sudah ada (cocok dengan aturan `^[0-9a-f]{32}$`).
- **Uji kecocokan dua arah:** dokumen hasil web diperiksa oleh `ResearchDocument.parse`
  di repo aplikasi (tes Dart dengan berkas contoh), dan dokumen asli dari Android dibuka
  di web lalu disimpan ulang tanpa kehilangan baris.
- Syarat keluar: tes dua arah lulus untuk RAL, RAK, dan faktorial 2–3 faktor.

### W2: Sesi bersama dan izin jaringan — selesai 1 Desember 2026
- Satu modul sesi (`shared/session.js`) dipakai `/akun/` dan `/app/`, menyimpan `access_token`,
  `refresh_token`, `expires_at`, dan `email` di `localStorage` (`rancob.session.v1`), menyegarkan
  otomatis lewat `POST /auth/v1/token?grant_type=refresh_token` sebelum kedaluwarsa, serta
  membersihkan sesi di semua tab lewat event `storage`.
- CSP `/app/`: `connect-src` hanya `https://wxfvupvzxiudmmeyjxqw.supabase.co`.
- Teks privasi dan beranda ("data tersimpan di browser Anda, kecuali percobaan yang Anda simpan
  ke akun") ditahan untuk tayang bersamaan dengan W3.
- Uji: `tools/test-session.mjs` ditambahkan ke `npm test`.

### W3: Simpan, buka, perbarui — selesai 1 Desember 2026
- `app/js/cloud-sync.js`: klien sinkronisasi dokumen memakai `rancob_documents` (REST) dan
  `rancob_write_document` (RPC) dengan revisi optimistis serta pelestarian `baseText` agar tabel
  khusus Android (foto, jurnal, catatan) tetap utuh saat disimpan ulang dari web.
- Tombol "Simpan ke akun" / "Perbarui ke akun" per percobaan, daftar "Di akun Anda", dan "Buka di browser ini".
- Konflik revisi menawarkan "Pakai versi cloud" atau "Timpa dengan versi ini" (hanya pemilik/editor).
- Galat `PT402` ditampilkan sebagai "Paket Gratis menyinkronkan 1 percobaan" dengan tautan ke Pro.
- Hapus dari akun hanya untuk pemilik, dengan konfirmasi, tanpa menghapus salinan lokal browser.
- Teks privasi, beranda, dan FAQ diperbarui: data tersimpan di browser Anda, kecuali percobaan yang Anda simpan ke akun.
- Uji: `tools/test-cloud-sync.mjs` ditambahkan ke `npm test`.

### W4: Pro bermakna di web
- Pro: percobaan aktif tak terbatas di web (batas lokal 1 percobaan dilepas bila akun Pro).
- Halaman paket: Pro berlaku di web dan Android.
- Syarat keluar: teks paket, syarat, dan privasi sesuai perilaku nyata.

### W5: Android sebagai klien kedua
- Uji silang dengan aplikasi: percobaan dari web muncul di Android dan sebaliknya.
- Setelah itu Play Console dan pembelian lewat Google Play bisa menyusul. Aplikasi tidak
  boleh menautkan ke pembelian web (kebijakan Payments Google Play).

## Risiko

| Risiko | Mitigasi |
|---|---|
| Web merusak dokumen Android | Prinsip 2 dan tes dua arah dengan dokumen asli |
| Dua perangkat menyimpan bersamaan | Revisi optimistis yang sudah ada di server |
| Janji privasi lama ("tidak dikirim") | Ubah teks bersamaan dengan rilis W2 |
| Token di `sessionStorage` hilang per tab | Modul sesi bersama di W2 |
| Lingkup melebar (foto, jurnal) | Di luar cakupan; tabel itu hanya disalin |
