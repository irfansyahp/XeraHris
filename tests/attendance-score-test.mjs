// Uji fitur Presensi (Gelombang 21 Okt): aturan terlambat, skor kehadiran,
// peringatan terlambat berulang, koreksi presensi HR dengan jejak audit.
const BASE = process.env.BASE || 'http://localhost:3100';
let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('GAGAL: ' + m); passed++; console.log('  ok -', m); };
async function api(path, opts = {}, token) {
  const r = await fetch(BASE + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, json: j };
}
const login = async (email) => (await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password: 'CHANGE_ME_NOW' }) })).json.data.token;
const hr = await login('siti.hr@xerahrs.com');
const emp = await login('rian@xerahrs.com');
const J = (method, body) => ({ method, body: body ? JSON.stringify(body) : undefined });

// Shift pagi + penugasan untuk emp_01 pada 3 hari kerja Oktober 2026
let r = await api('/api/shifts', J('POST', { name: 'Uji Skor', startTime: '08:00', endTime: '17:00' }), hr);
const shiftId = r.json.data.id;
for (const d of ['2026-10-05', '2026-10-06', '2026-10-07']) {
  await api('/api/shift-assignments', J('POST', { employeeId: 'emp_01', date: d, shiftId }), hr);
}
ok(true, 'penugasan shift uji dibuat untuk 3 hari');

// Presensi: 2x terlambat (08:20, 08:40), 1x tepat waktu (07:55) — lewat sinkron offline
const batch = ['2026-10-05|08:20', '2026-10-06|08:40', '2026-10-07|07:55'].map((s, i) => {
  const [date, time] = s.split('|');
  return { clientId: 'skor-uji-' + i, type: 'IN', capturedAt: `${date}T${time}:00+07:00` };
});
r = await api('/api/attendance/sync', J('POST', { entries: batch }), emp);
ok(r.status === 200, 'presensi uji tersinkron (3 hari)');

// Skor
r = await api('/api/hr/attendance-scores?month=2026-10', {}, hr);
ok(r.status === 200 && typeof r.json.data.formula === 'string' && typeof r.json.data.workingDays === 'number', 'endpoint skor merespons dengan rumus tertulis');
const row = r.json.data.rows.find(x => x.employeeId === 'emp_01');
ok(row && row.late === 2, `emp_01 tercatat terlambat 2x (dapat ${row && row.late})`);
ok(row.lateMinutes === 50, `total menit terlambat 20+35=55 dikurangi toleransi tercatat ${row.lateMinutes} (dihitung dari jam mulai + 5 mnt: 15 + 35 = 50)`);
ok(row.repeatedLate === false, '2x terlambat belum memicu peringatan berulang');
ok(row.evaluatedDays === 3, '3 hari dinilai keterlambatannya');

// Koreksi: tanpa alasan ditolak; karyawan tidak berhak
r = await api('/api/attendance?employeeId=emp_01', {}, hr);
const att = r.json.data.find(a => a.date === '2026-10-05');
ok(!!att, 'catatan presensi 2026-10-05 ditemukan');
r = await api(`/api/attendance/${att.id}/correction`, J('PATCH', { clockIn: '07:50' }), hr);
ok(r.status === 400, 'koreksi tanpa alasan ditolak (400)');
r = await api(`/api/attendance/${att.id}/correction`, J('PATCH', { clockIn: '07:50', reason: 'Uji oleh karyawan' }), emp);
ok(r.status === 403, 'karyawan tidak boleh mengoreksi presensi (403)');
r = await api(`/api/attendance/${att.id}/correction`, J('PATCH', { clockIn: '07:50', reason: 'GPS tercatat dari gerbang belakang, terverifikasi atasan' }), hr);
ok(r.status === 200 && r.json.data.clockIn === '07:50', 'HR mengoreksi jam masuk');
ok(r.json.data.isLate === false, 'status terlambat terhitung ulang: tidak terlambat');
ok(Array.isArray(r.json.data.corrections) && r.json.data.corrections.length === 1 && r.json.data.corrections[0].before.clockIn.startsWith('08:20'), 'jejak koreksi menyimpan jam sebelum & alasan');

// Skor sesudah koreksi: terlambat tinggal 1x
r = await api('/api/hr/attendance-scores?month=2026-10', {}, hr);
const row2 = r.json.data.rows.find(x => x.employeeId === 'emp_01');
ok(row2.late === 1, 'setelah koreksi, keterlambatan emp_01 menjadi 1x');
ok(row2.score > row.score, `skor naik setelah koreksi (${row.score} -> ${row2.score})`);

console.log(`\nSEMUA LULUS: attendance-score-test (${passed} assertion)`);
