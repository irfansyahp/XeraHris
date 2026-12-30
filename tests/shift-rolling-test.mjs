// Uji fitur Rolling Shift (Gelombang 21 Okt): pola, generate massal, tukar
// shift, pengingat, ekspor, ringkasan per shift, tunjangan malam (bawaan 0).
const BASE = process.env.BASE || 'http://localhost:3100';
let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('GAGAL: ' + m); passed++; console.log('  ok -', m); };
async function api(path, opts = {}, token) {
  const r = await fetch(BASE + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) } });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = { raw: t }; }
  return { status: r.status, json: j, raw: t, headers: r.headers };
}
const login = async (email) => (await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password: 'CHANGE_ME_NOW' }) })).json.data.token;

const hr = await login('siti.hr@xerahrs.com');
const emp = await login('rian@xerahrs.com');
const J = (t, method, body) => ({ method, body: body ? JSON.stringify(body) : undefined });

// --- Shift dasar ---
let r = await api('/api/shifts', J(hr, 'POST', { name: 'Uji Pagi', startTime: '07:00', endTime: '15:00' }), hr);
ok(r.status === 200 && r.json.success, 'HR membuat shift pagi');
const pagi = r.json.data.id;
r = await api('/api/shifts', J(hr, 'POST', { name: 'Uji Malam', startTime: '23:00', endTime: '07:00' }), hr);
ok(r.status === 200 && r.json.success, 'HR membuat shift malam (lintas tengah malam)');
const malam = r.json.data.id;
r = await api('/api/shifts', J(emp, 'POST', { name: 'Ilegal', startTime: '01:00', endTime: '02:00' }), emp);
ok(r.status === 403, 'karyawan tidak boleh membuat shift (403)');

// --- Pola rolling ---
r = await api('/api/shift-patterns', J(emp, 'POST', { name: 'X', sequence: [pagi, malam] }), emp);
ok(r.status === 403, 'karyawan tidak boleh membuat pola (403)');
r = await api('/api/shift-patterns', J(hr, 'POST', { name: 'Uji Rolling', sequence: [pagi, 'shift-hantu', 'OFF'] }), hr);
ok(r.status === 400, 'pola dengan shift tak dikenal ditolak (400)');
r = await api('/api/shift-patterns', J(hr, 'POST', { name: 'Uji Rolling', sequence: [pagi, malam, 'OFF'] }), hr);
ok(r.status === 200 && r.json.data.cycleDays === 3, 'pola siklus 3 hari dibuat');
const patternId = r.json.data.id;

// --- Generate massal 6 hari (2 siklus) untuk emp_01 ---
r = await api(`/api/shift-patterns/${patternId}/apply`, J(hr, 'POST', { employeeIds: ['emp_01'], startDate: '2026-11-02', endDate: '2026-11-07', overwrite: false }), hr);
ok(r.status === 200 && r.json.data.created === 4 && r.json.data.offDays === 2, `generate: 4 jadwal baru + 2 hari libur (dapat created=${r.json.data.created}, off=${r.json.data.offDays})`);
r = await api(`/api/shift-patterns/${patternId}/apply`, J(hr, 'POST', { employeeIds: ['emp_01'], startDate: '2026-11-02', endDate: '2026-11-07', overwrite: false }), hr);
ok(r.status === 200 && r.json.data.created === 0 && r.json.data.skipped === 4, 'generate ulang tanpa timpa: semua dilewati');
r = await api('/api/shift-assignments?month=2026-11', {}, hr);
const mine = r.json.data.filter(a => a.employeeId === 'emp_01');
ok(mine.length === 4 && mine.find(a => a.date === '2026-11-03').shiftId === malam, 'jadwal emp_01 sesuai pola (hari ke-2 = malam)');

// --- Tukar shift ---
r = await api('/api/shift-assignments', J(hr, 'POST', { employeeId: 'emp_02', date: '2026-11-02', shiftId: malam }), hr);
ok(r.status === 200, 'penugasan rekan pada tanggal yang sama dibuat');
r = await api('/api/shift-swaps', J(emp, 'POST', { date: '2026-11-02', partnerId: 'emp_02' }), emp);
ok(r.status === 200 && r.json.data.status === 'PENDING', 'karyawan mengajukan tukar shift');
const swapId = r.json.data.id;
r = await api('/api/shift-swaps', J(emp, 'POST', { date: '2026-11-02', partnerId: 'emp_02' }), emp);
ok(r.status === 409, 'pengajuan ganda pada tanggal sama ditolak (409)');
r = await api(`/api/shift-swaps/${swapId}`, J(emp, 'PATCH', { decision: 'APPROVE' }), emp);
ok(r.status === 403, 'karyawan tidak dapat menyetujui tukar shift (403)');
r = await api(`/api/shift-swaps/${swapId}`, J(hr, 'PATCH', { decision: 'APPROVE' }), hr);
ok(r.status === 200 && r.json.data.status === 'APPROVED', 'HR menyetujui tukar shift');
r = await api('/api/shift-assignments?date=2026-11-02', {}, hr);
const after = Object.fromEntries(r.json.data.map(a => [a.employeeId, a.shiftId]));
ok(after['emp_01'] === malam && after['emp_02'] === pagi, 'jadwal kedua karyawan benar-benar tertukar');

// --- Pengingat shift besok (idempoten) ---
r = await api('/api/shifts/remind-tomorrow', J(hr, 'POST', {}), hr);
ok(r.status === 200 && typeof r.json.data.sent === 'number', 'endpoint pengingat shift besok merespons');
const sent1 = r.json.data.sent;
r = await api('/api/shifts/remind-tomorrow', J(hr, 'POST', {}), hr);
ok(r.json.data.sent === 0, `pengingat idempoten — panggilan kedua 0 terkirim (pertama ${sent1})`);

// --- Ekspor & ringkasan ---
r = await api('/api/shift-assignments/export?month=2026-11', {}, hr);
ok(r.status === 200 && r.raw.includes('Tanggal,Nama,Departemen') && r.raw.includes('2026-11-02'), 'ekspor CSV jadwal shift berisi baris jadwal');
r = await api('/api/attendance/summary-by-shift?month=2026-11', {}, hr);
ok(r.status === 200 && Array.isArray(r.json.data.rows), 'ringkasan kehadiran per shift tersedia');

// --- Tunjangan malam: bawaan tarif 0 → 0 (nonaktif sampai HR menetapkan tarif) ---
r = await api('/api/payroll/generate?period=2026-11', {}, hr);
ok(r.status === 200, 'generate payroll periode uji berhasil');
const item = (r.json.data.items || r.json.data || []).find(x => x.employeeId === 'emp_01');
ok(item && item.nightAllowance === 0 && item.nightShiftDays === 0, 'tunjangan malam 0 saat tarif belum ditetapkan (aman)');

console.log(`\nSEMUA LULUS: shift-rolling-test (${passed} assertion)`);
