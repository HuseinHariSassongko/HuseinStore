# Husen Store

Website top up game full stack dengan login Admin dan User. Pembeli memilih game dan nominal, membuat pesanan, transfer manual ke rekening toko, lalu melapor. Admin memverifikasi pembayaran, memproses pesanan, dan menandai selesai.

> Situs ini contoh untuk alur top up manual. Nama toko "Husen Store", katalog, harga, dan rekening bawaan adalah data contoh, bukan layanan resmi penerbit game.

## Fitur

- Katalog publik dengan pencarian kata kunci dan filter kategori, dilengkapi logo game untuk tiap game contoh (tersimpan di `public/img/games/`; ilustrasi SVG monokrom tetap tersedia sebagai cadangan).
- Halaman game dengan pilihan nominal, ringkasan pesanan langsung, dan validasi ID akun serta kolom tambahan (Zone ID atau Server) bila diminta game.
- Registrasi, masuk, keluar, ubah nama, dan ganti kata sandi pembeli.
- Pesanan pembeli: instruksi transfer, tombol "Saya sudah transfer", pembatalan dengan dialog konfirmasi, dan riwayat status.
- Panel admin: ringkasan angka nyata dari basis data, daftar dan filter pesanan, pencarian, verifikasi, proses, selesai, tolak dengan alasan, kelola game dan nominal, pengaturan rekening, daftar pengguna.
- Tampilan hitam putih dengan latar animasi 3D bertema game (stik kontrol, dadu, koin, permata, piala, dan petir yang mengambang serta berputar pelan di atas lantai grid perspektif) yang berhenti otomatis saat pengguna memilih gerakan minimal, tema terang dan gelap yang tersimpan di perangkat, navigasi mobile, serta halaman error 403, 404, dan 500 yang ramah.
- Keamanan dasar: kata sandi di-hash bcrypt, sesi disimpan sebagai hash di server, CSRF double submit, header keamanan dan CSP, pembatasan percobaan masuk.

## Teknologi

- Node.js 22.5 atau lebih baru (disarankan 24) dengan modul bawaan `node:sqlite`
- Express 5 dan EJS (server side rendering)
- bcryptjs
- CSS dan JavaScript vanilla tanpa build step
- Playwright untuk pengujian klik menyeluruh

## Menjalankan

```bash
npm install
npm start
```

Buka `http://127.0.0.1:3000`. Basis data SQLite dibuat otomatis di `data/app.db` saat pertama kali jalan, lengkap dengan 7 game contoh, nominal contoh, pengaturan rekening contoh, dan satu akun admin.

Mode pengembangan dengan muat ulang otomatis:

```bash
npm run dev
```

## Akun admin bawaan

- Email: `admin@loketgame.id`
- Kata sandi: `admin12345`

Ganti kata sandi sebelum toko dipakai sungguhan lewat menu Akun, atau atur lewat variabel lingkungan sebelum menjalankan pertama kali. Selama kata sandi bawaan masih dipakai, panel admin menampilkan peringatan.

## Variabel lingkungan

Salin `.env.example` bila perlu, atau atur langsung di shell. Aplikasi membaca `process.env` dan tidak memuat berkas `.env` otomatis.

| Nama | Bawaan | Keterangan |
| --- | --- | --- |
| `PORT` | `3000` | Port HTTP |
| `HOST` | `127.0.0.1` | Alamat bind |
| `NODE_ENV` | kosong | Isi `production` untuk mode produksi |
| `DB_PATH` | `data/app.db` | Lokasi berkas SQLite |
| `ADMIN_EMAIL` | `admin@loketgame.id` | Email admin yang dibuat saat seed |
| `ADMIN_PASSWORD` | `admin12345` | Kata sandi admin saat seed |
| `ADMIN_NAME` | `Admin Toko` | Nama admin saat seed |

## Alur pesanan

1. Pembeli memilih game, nominal, dan mengisi ID akun. Pesanan tersimpan dengan status `pending`.
2. Pembeli transfer manual ke rekening toko dan menekan "Saya sudah transfer". Status menjadi `awaiting_verification`.
3. Admin mencocokkan dana di mutasi rekening, lalu memverifikasi. Status menjadi `processing`.
4. Admin mengirim nominal ke akun game pembeli dan menandai selesai. Status menjadi `completed`.
5. Admin bisa menolak dengan alasan (status `rejected`), dan pembeli bisa membatalkan pesanan yang belum dibayar (status `cancelled`).

Rekening tujuan diatur admin di menu Pengaturan. Selama pengaturan masih berisi data contoh, pembeli dan admin melihat peringatan yang jelas.

## Data contoh

- Nama toko dan logo teks "Husen Store" adalah placeholder kerja. Email admin bawaan tetap `admin@loketgame.id` agar basis data lama tidak perlu di-seed ulang; atur `ADMIN_EMAIL` sebelum menjalankan pertama kali bila ingin email lain.
- Katalog, penerbit, kategori, harga, dan nominal adalah data contoh.
- Rekening bawaan (`Bank Contoh`, `0000000000`, `Nama Pemilik Toko`) adalah data contoh.
- Angka di panel admin dihitung langsung dari pesanan dan pengguna nyata di basis data, tidak ada statistik karangan.

## Melihat basis data

Ringkas semua tabel dengan satu perintah (server boleh sedang berjalan):

```bash
npm run db:info
```

Perintah ini membaca `data/app.db` (atau `DB_PATH` bila diatur) secara read-only, lalu menampilkan jumlah pengguna, game, nominal, pesanan per status, omzet selesai, katalog, pesanan terbaru, aktivitas status terakhir, daftar pengguna, dan pengaturan pembayaran. Jika basis data belum ada, jalankan `npm start` sekali lebih dulu.

Untuk query bebas, pakai modul bawaan `node:sqlite` atau buka berkas `data/app.db` dengan DB Browser for SQLite.

## Pengujian

Pasang browser Playwright sekali (jika belum):

```bash
npx playwright install chromium
```

Jalankan pengujian klik menyeluruh (server uji dijalankan otomatis memakai basis data sementara):

```bash
npm run test:e2e
```

Skenario yang dicakup antara lain: pencarian dan filter katalog, toggle tema terang dan gelap beserta persistensinya, registrasi dan login, validasi formulir pesanan, ringkasan pesanan langsung, pembuatan dan pelaporan transfer, dialog konfirmasi pembatalan dan penolakan, verifikasi sampai selesai, tolak dengan alasan, kelola game dan nominal, pengaturan rekening, ganti nama dan kata sandi, akses admin yang ditolak untuk pembeli, serta tata letak mobile 390px tanpa overflow horizontal.

## Struktur folder

```
server.js              Titik masuk server
src/
  app.js               Rakit Express, header keamanan, CSP, locals, rute
  config.js            Konfigurasi dari environment
  db.js                Skema SQLite, seed, transaksi, pengaturan
  auth.js              Sesi, cookie, CSRF, pembatasan login, guard rute
  format.js            Format rupiah, tanggal, pembersih teks
  messages.js          Pesan flash ok dan error
  status.js            Daftar status dan labelnya
  routes/public.js     Rute toko, auth, pesanan pembeli, akun
  routes/admin.js      Rute panel admin
  views/               Template EJS (publik, admin, partial)
public/
  css/app.css          Sistem desain hitam putih, latar animasi, tema terang dan gelap, responsif
  js/theme.js          Penerap tema sebelum render
  js/app.js            Toggle tema, menu mobile, ringkasan, dialog, status tombol
  fonts/               Font Instrument Sans dan Instrument Serif
  favicon.svg
scripts/e2e.mjs        Pengujian Playwright
scripts/db-info.mjs    Ringkasan basis data (npm run db:info)
```

## Batasan

- Pembayaran manual tanpa payment gateway, email, atau notifikasi otomatis.
- SQLite satu berkas cocok untuk demo dan toko kecil; untuk produksi siapkan cadangan berkas `data/app.db` secara berkala.
- Tidak ada unggah gambar game; identitas visual memakai monogram inisial.
