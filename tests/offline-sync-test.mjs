// Uji mode offline absensi mobile + sinkronisasi (fitur #8, 20 Okt 2026).
// Prasyarat: server di port 3000 (data salinan uji).
import http from 'http';
const BASE = 'http://localhost:3000';
function request(path, { method = 'GET', token = null, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + path);
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers },
      res => { let b = ''; res.on('data', c => b += c); res.on('end', () => {
        let parsed = null;
        try { parsed = b ? JSON.parse(b) : null; } catch (_) { parsed = b; }
        resolve({ status: res.statusCode, body: parsed, raw: b, headers: res.headers });
      }); }
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}
const ok = (cond, msg) => { if (!cond) throw new Error('FAIL: ' + msg); console.log('PASS:', msg); };
async function login(email) {
  const r = await request('/api/auth/login', { method: 'POST', body: { email, password: 'CHANGE_ME_NOW' } });
  ok(r.status === 200 && r.body.data && r.body.data.token, 'login ' + email);
  return r.body.data.token;
}
function jakartaYesterday() {
  const now = new Date();
  const jkt = new Date(now.getTime() + 7 * 3600 * 1000);
  jkt.setUTCDate(jkt.getUTCDate() - 1);
  return jkt.toISOString().slice(0, 10);
}
const Y = jakartaYesterday();
const inAt = `${Y}T01:05:00.000Z`;   // 08:05 WIB kemarin
const outAt = `${Y}T09:05:00.000Z`;  // 16:05 WIB kemarin

const hr = await login('siti.hr@xerahrs.com');
const emp = await login('rian@xerahrs.com');
const spv = await login('budi@xerahrs.com');

async function myAttendance(token, empId) {
  const r = await request(`/api/attendance?employeeId=${empId}`, { token });
  ok(r.status === 200, 'GET attendance 200');
  return r.body.data || [];
}

// --- Batch IN + OUT tersinkron dengan waktu tangkap asli ---
const batch = [
  { clientId: 'test-in-1', type: 'IN', capturedAt: inAt, location: 'Presensi Mobile (GPS)' },
  { clientId: 'test-out-1', type: 'OUT', capturedAt: outAt, location: 'Presensi Mobile (GPS)' }
];
{
  const r = await request('/api/attendance/sync', { method: 'POST', token: emp, body: { entries: batch } });
  ok(r.status === 200 && r.body.success, 'POST /api/attendance/sync 200');
  ok(r.body.data.synced === 2 && r.body.data.rejected === 0, 'dua entri tersinkron');
  const list = await myAttendance(hr, 'emp_01');
  const rec = list.find(a => a.date === Y);
  ok(rec, 'record absensi tanggal kemarin terbentuk');
  ok(rec.clockIn === '08:05:00' && rec.clockOut === '16:05:00', 'jam memakai waktu tangkap perangkat (WIB), bukan waktu server');
  ok(rec.status === 'PRESENT', 'status PRESENT setelah IN+OUT lengkap');
  ok(rec.source === 'OFFLINE_SYNC' && rec.outSource === 'OFFLINE_SYNC', 'record ditandai OFFLINE_SYNC');
  ok(rec.geoStatus === 'UNVERIFIED', 'tanpa koordinat -> UNVERIFIED (jujur, tidak diklaim terverifikasi)');
  ok(!!rec.syncedAt && rec.capturedAt === inAt, 'jejak capturedAt & syncedAt tersimpan');
  ok(rec.outCapturedAt === outAt, 'waktu tangkap Clock-Out tersimpan terpisah (tidak menimpa Clock-In)');
}

// --- Sinkron ulang batch yang sama: idempoten ---
{
  const before = (await myAttendance(hr, 'emp_01')).length;
  const r = await request('/api/attendance/sync', { method: 'POST', token: emp, body: { entries: batch } });
  ok(r.status === 200 && r.body.data.duplicates === 2 && r.body.data.synced === 0, 'sinkron ulang -> semua DUPLICATE');
  const after = (await myAttendance(hr, 'emp_01')).length;
  ok(after === before, 'tidak ada record ganda setelah sinkron ulang');
}

// --- Penolakan per entri ---
{
  const cases = [
    { clientId: 'test-in-again', type: 'IN', capturedAt: inAt },
    { clientId: 'test-out-lonely', type: 'OUT', capturedAt: new Date(Date.now() - 2 * 864e5).toISOString() },
    { clientId: 'test-future', type: 'IN', capturedAt: new Date(Date.now() + 864e5).toISOString() },
    { clientId: 'test-ancient', type: 'IN', capturedAt: new Date(Date.now() - 40 * 864e5).toISOString() },
    { type: 'IN', capturedAt: inAt },
    { clientId: 'test-badtype', type: 'MIDDLE', capturedAt: inAt }
  ];
  const r = await request('/api/attendance/sync', { method: 'POST', token: emp, body: { entries: cases } });
  ok(r.status === 200, 'batch campuran tetap 200 (penolakan per entri)');
  const byId = Object.fromEntries(r.body.data.results.map(x => [x.clientId || '(kosong)', x]));
  ok(byId['test-in-again'].status === 'REJECTED', 'IN kedua pada tanggal sama ditolak');
  ok(byId['test-out-lonely'].status === 'REJECTED', 'OUT tanpa IN ditolak');
  ok(byId['test-future'].status === 'REJECTED', 'waktu tangkap masa depan ditolak');
  ok(byId['test-ancient'].status === 'REJECTED', 'presensi > 31 hari ditolak');
  ok(byId['(kosong)'].status === 'REJECTED', 'tanpa clientId ditolak');
  ok(byId['test-badtype'].status === 'REJECTED', 'jenis tidak dikenal ditolak');
  ok(r.body.data.rejected === 6, 'enam penolakan terhitung');

  const empty = await request('/api/attendance/sync', { method: 'POST', token: emp, body: { entries: [] } });
  ok(empty.status === 400, 'daftar kosong ditolak (400)');
  const tooMany = await request('/api/attendance/sync', { method: 'POST', token: emp, body: { entries: Array.from({ length: 51 }, (_, i) => ({ clientId: 'x' + i, type: 'IN', capturedAt: inAt })) } });
  ok(tooMany.status === 400, 'lebih dari 50 entri ditolak (400)');
}

// --- Kepemilikan: token menentukan karyawan ---
{
  const r = await request('/api/attendance/sync', { method: 'POST', token: spv, body: { entries: [{ clientId: 'test-budi-1', type: 'IN', capturedAt: inAt }] } });
  ok(r.status === 200 && r.body.data.synced === 1, 'sinkron atas nama budi berhasil');
  const budiList = await myAttendance(hr, 'emp_02');
  ok(budiList.some(a => a.date === Y && a.inSyncClientId === 'test-budi-1'), 'record tercatat milik budi, bukan rian');
}

console.log('SEMUA LULUS: offline-sync-test');
