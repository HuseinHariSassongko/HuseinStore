export const OK = {
  logout: 'Kamu sudah keluar.',
  registered: 'Akun berhasil dibuat. Selamat datang!',
  order_created: 'Pesanan dibuat. Selesaikan pembayaran sesuai instruksi di bawah.',
  paid_reported: 'Laporan transfer diterima. Admin akan memeriksa pembayaranmu.',
  order_cancelled: 'Pesanan dibatalkan.',
  profile_updated: 'Nama berhasil diperbarui.',
  password_updated: 'Kata sandi berhasil diganti.',
  order_verified: 'Pembayaran diverifikasi. Pesanan masuk antrean proses.',
  order_completed: 'Pesanan ditandai selesai.',
  order_rejected: 'Pesanan ditolak. Pembeli bisa melihat alasannya.',
  game_created: 'Game ditambahkan ke katalog.',
  game_updated: 'Detail game disimpan.',
  game_activated: 'Game diaktifkan dan tampil di katalog.',
  game_deactivated: 'Game dinonaktifkan dan disembunyikan dari katalog.',
  game_deleted: 'Game dihapus dari katalog.',
  item_created: 'Nominal ditambahkan.',
  item_updated: 'Nominal disimpan.',
  item_activated: 'Nominal diaktifkan.',
  item_deactivated: 'Nominal dinonaktifkan.',
  item_deleted: 'Nominal dihapus.',
  settings_saved: 'Pengaturan pembayaran disimpan.',
};

export const ERR = {
  login_required: 'Masuk dulu untuk melanjutkan.',
  forbidden: 'Halaman itu hanya untuk admin.',
  invalid_credentials: 'Email atau kata sandi salah.',
  rate_limited: 'Terlalu banyak percobaan masuk. Coba lagi beberapa menit lagi.',
  name_invalid: 'Nama harus 2 sampai 60 karakter.',
  email_invalid: 'Masukkan alamat email yang valid.',
  email_taken: 'Email itu sudah terdaftar. Silakan masuk.',
  password_short: 'Kata sandi minimal 8 karakter.',
  password_mismatch: 'Konfirmasi kata sandi tidak sama.',
  password_wrong: 'Kata sandi saat ini salah.',
  item_invalid: 'Pilih nominal yang tersedia.',
  account_invalid: 'ID akun harus 3 sampai 64 karakter.',
  server_required: 'Kolom server atau zone wajib diisi untuk game ini.',
  order_state: 'Status pesanan sudah berubah. Muat ulang halaman lalu coba lagi.',
  reject_reason: 'Tulis alasan penolakan 3 sampai 200 karakter.',
  game_invalid: 'Lengkapi nama, penerbit, kategori, mata uang, dan deskripsi game.',
  game_has_orders: 'Game tidak bisa dihapus karena sudah punya pesanan. Nonaktifkan saja.',
  item_invalid: 'Nama nominal 2 sampai 60 karakter dan harga minimal Rp 1.000.',
  item_has_orders: 'Nominal tidak bisa dihapus karena sudah dipakai pesanan. Nonaktifkan saja.',
  settings_invalid: 'Lengkapi data rekening dengan benar.',
  csrf_invalid: 'Formulir kedaluwarsa. Muat ulang halaman lalu coba lagi.',
};

export function flashFromQuery(query) {
  if (!query) return null;
  if (typeof query.ok === 'string' && OK[query.ok]) return { type: 'ok', text: OK[query.ok] };
  if (typeof query.err === 'string' && ERR[query.err]) return { type: 'err', text: ERR[query.err] };
  return null;
}
