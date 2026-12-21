export const STATUS = {
  pending: { label: 'Menunggu pembayaran', tone: 'wait' },
  awaiting_verification: { label: 'Menunggu verifikasi', tone: 'info' },
  processing: { label: 'Diproses', tone: 'progress' },
  completed: { label: 'Selesai', tone: 'done' },
  rejected: { label: 'Ditolak', tone: 'bad' },
  cancelled: { label: 'Dibatalkan', tone: 'muted' },
};

export const STATUS_ORDER = [
  'pending',
  'awaiting_verification',
  'processing',
  'completed',
  'rejected',
  'cancelled',
];

export const ACTIVE_STATUSES = ['pending', 'awaiting_verification', 'processing'];

export function statusMeta(status) {
  return STATUS[status] || { label: status, tone: 'muted' };
}
