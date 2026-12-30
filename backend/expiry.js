// Pusat Kedaluwarsa (Fase B8): satu daftar terpadu dari sumber-sumber
// yang sebelumnya tersebar — Document Center, kontrak terbit, akhir
// kontrak & probation karyawan, dan kendaraan GA (STNK/pajak/servis).
// daysLeft + urgency dihitung server dari tanggal Jakarta (satu sumber
// kebenaran; UI tidak menghitung ulang). Aksi "perpanjang" menulis
// kembali tanggal sumbernya + audit, dan mempersenjatai ulang penanda
// notifikasi dokumen agar pengingat bisa jalan lagi.
function isDateStr(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(String(s) + 'T00:00:00Z'));
}
function daysLeftOf(today, dateStr) {
  return Math.round((new Date(dateStr + 'T00:00:00').getTime() - new Date(today + 'T00:00:00').getTime()) / 864e5);
}
function urgencyOf(daysLeft) {
  if (daysLeft < 0) return 'EXPIRED';
  if (daysLeft <= 30) return 'URGENT';
  if (daysLeft <= 90) return 'SOON';
  return 'OK';
}
function buildExpiryList(db, today, windowDays) {
  const items = [];
  const push = (source, sourceId, field, title, owner, date, ref) => {
    if (!isDateStr(date)) return;
    const daysLeft = daysLeftOf(today, date);
    if (daysLeft > windowDays) return; // lewat jendela: tidak mendesak
    items.push({ source, sourceId, field, title, owner: owner || '-', date, daysLeft, urgency: urgencyOf(daysLeft), ref: ref || '' });
  };
  for (const d of db.find('documents')) {
    push('DOKUMEN', d.id, 'expiryDate', d.title, d.employeeName, d.expiryDate, d.category || '');
  }
  for (const c of db.find('contract_docs', x => x.status === 'TERBIT')) {
    push('KONTRAK', c.id, 'expiryDate', c.title, c.employeeName, c.expiryDate, c.refNumber || '');
  }
  for (const e of db.find('employees', x => x.active !== false)) {
    push('KONTRAK_KARYAWAN', e.id, 'contractEndDate', `Akhir kontrak — ${e.name}`, e.name, e.contractEndDate, e.employmentStatus || '');
    push('PROBATION', e.id, 'probationEndDate', `Akhir probation — ${e.name}`, e.name, e.probationEndDate, '');
  }
  for (const v of db.find('ga_vehicles', x => x.status === 'AKTIF')) {
    push('KENDARAAN', v.id, 'stnkExpiry', `STNK — ${v.plate}`, v.plate, v.stnkExpiry, v.brand || '');
    push('KENDARAAN', v.id, 'taxExpiry', `Pajak — ${v.plate}`, v.plate, v.taxExpiry, v.brand || '');
    push('KENDARAAN', v.id, 'serviceDueDate', `Servis — ${v.plate}`, v.plate, v.serviceDueDate, v.brand || '');
  }
  items.sort((a, b) => a.daysLeft - b.daysLeft || String(a.title).localeCompare(String(b.title)));
  const summary = { total: items.length, expired: 0, urgent: 0, soon: 0, ok: 0 };
  for (const it of items) {
    if (it.urgency === 'EXPIRED') summary.expired++;
    else if (it.urgency === 'URGENT') summary.urgent++;
    else if (it.urgency === 'SOON') summary.soon++;
    else summary.ok++;
  }
  return { items, summary };
}
// Penulisan kembali tanggal sumber. Mengembalikan {ok} atau {error}.
function renewExpiry(db, source, sourceId, field, newDate) {
  const table = { DOKUMEN: 'documents', KONTRAK: 'contract_docs', KONTRAK_KARYAWAN: 'employees', PROBATION: 'employees', KENDARAAN: 'ga_vehicles' }[source];
  if (!table) return { error: 'Sumber tidak dikenal.' };
  const allowed = { DOKUMEN: ['expiryDate'], KONTRAK: ['expiryDate'], KONTRAK_KARYAWAN: ['contractEndDate'], PROBATION: ['probationEndDate'], KENDARAAN: ['stnkExpiry', 'taxExpiry', 'serviceDueDate'] }[source];
  if (!allowed.includes(field)) return { error: `Field ${field} bukan tanggal kedaluwarsa untuk sumber ${source}.` };
  const rec = db.findById(table, sourceId);
  if (!rec) return { error: 'Item tidak ditemukan.' };
  const patch = { [field]: newDate };
  if (source === 'DOKUMEN') patch.expiryNotifiedFor = '';
  db.update(table, rec.id, patch);
  return { ok: true, record: { ...rec, ...patch } };
}
function registerExpiry(app, ctx) {
  const { db, jakartaParts, recordAuditEvent, requireRoles } = ctx;
  const hr = requireRoles('HR', 'SUPERADMIN');
  app.get('/api/hr/expiry-center', hr, (req, res) => {
    const windowDays = Math.min(365, Math.max(1, Number(req.query.window) || 90));
    const { items, summary } = buildExpiryList(db, jakartaParts().date, windowDays);
    let out = items;
    if (req.query.source) out = out.filter(i => i.source === String(req.query.source).toUpperCase());
    if (req.query.urgency) out = out.filter(i => i.urgency === String(req.query.urgency).toUpperCase());
    res.success({ today: jakartaParts().date, window: windowDays, items: out, summary });
  });
  app.post('/api/hr/expiry-center/renew', hr, (req, res) => {
    const { source, sourceId, field, newDate } = req.body || {};
    if (!isDateStr(newDate)) return res.error('Tanggal baru harus YYYY-MM-DD.', 400);
    if (newDate <= jakartaParts().date) return res.error('Tanggal baru harus setelah hari ini.', 400);
    const done = renewExpiry(db, source, sourceId, field, newDate);
    if (done.error) return res.error(done.error, done.error.includes('tidak ditemukan') ? 404 : 400);
    recordAuditEvent(req, 'EXPIRY_RENEWED', source === 'DOKUMEN' ? 'document' : source === 'KENDARAAN' ? 'ga_vehicle' : 'employee', sourceId, { field, newDate });
    res.success({ source, sourceId, field, newDate }, 'Tanggal kedaluwarsa diperbarui.');
  });
}

module.exports = { registerExpiry, buildExpiryList, renewExpiry, urgencyOf };
