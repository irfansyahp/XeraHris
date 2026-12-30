// Uji lembur otomatis ke payroll (fitur #3, 20 Okt 2026).
// Prasyarat: server di port 3000 (data salinan uji).
import http from 'http';
import { createRequire } from 'module';
const pc = createRequire(import.meta.url)('../backend/payroll_calc.js');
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

const hr = await login('siti.hr@xerahrs.com');
const fin = await login('hendro.finance@xerahrs.com');
const emp = await login('rian@xerahrs.com');
const spv = await login('budi@xerahrs.com');
const PERIOD = '2026-10';

// --- Validasi input lembur terstruktur ---
{
  let r = await request('/api/requests', { method: 'POST', token: emp, body: { type: 'OVERTIME', title: 'x', details: 'x', overtimeDate: '2026-10-12' } });
  ok(r.status === 400, 'lembur: tanggal tanpa durasi ditolak (400)');
  r = await request('/api/requests', { method: 'POST', token: emp, body: { type: 'OVERTIME', title: 'x', details: 'x', overtimeDate: '12-10-2026', overtimeHours: 2 } });
  ok(r.status === 400, 'lembur: format tanggal salah ditolak (400)');
  r = await request('/api/requests', { method: 'POST', token: emp, body: { type: 'OVERTIME', title: 'x', details: 'x', overtimeDate: '2026-10-12', overtimeHours: 30 } });
  ok(r.status === 400, 'lembur: durasi > 24 jam ditolak (400)');
  r = await request('/api/requests', { method: 'POST', token: emp, body: { type: 'OVERTIME', title: 'x', details: 'x', overtimeDate: '2026-10-12', overtimeHours: 0 } });
  ok(r.status === 400, 'lembur: durasi 0 ditolak (400)');
}

// --- Alur persetujuan deterministik: Atasan Langsung -> HR ---
await request('/api/employees/emp_01', { method: 'PUT', token: hr, body: { supervisorId: 'emp_02' } });
await request('/api/approval-flows', { method: 'PUT', token: hr, body: { requestType: 'OVERTIME', steps: [{ kind: 'SUPERVISOR' }, { kind: 'ROLE', role: 'HR' }], active: true } });

async function makeAndApprove(body) {
  const r = await request('/api/requests', { method: 'POST', token: emp, body });
  ok(r.status === 200, 'pengajuan dibuat: ' + body.title);
  const id = r.body.data.id;
  let a = await request(`/api/requests/${id}/action`, { method: 'POST', token: spv, body: { decision: 'APPROVE', note: 'ok' } });
  ok(a.status === 200, 'tahap atasan disetujui: ' + body.title);
  a = await request(`/api/requests/${id}/action`, { method: 'POST', token: hr, body: { decision: 'APPROVE', note: 'ok' } });
  ok(a.status === 200 && a.body.data.overallStatus === 'APPROVED', 'APPROVED penuh: ' + body.title);
  return id;
}

// Senin 12 Okt 2026 = hari kerja, 3 jam; Minggu 18 Okt 2026 = hari libur, 8 jam
await makeAndApprove({ type: 'OVERTIME', title: 'Lembur Senin uji', details: 'deploy', overtimeDate: '2026-10-12', overtimeHours: 3 });
await makeAndApprove({ type: 'OVERTIME', title: 'Lembur Minggu uji', details: 'insiden', overtimeDate: '2026-10-18', overtimeHours: 8 });
// format lama (tanpa tanggal/durasi) tetap diterima & disetujui
await makeAndApprove({ type: 'OVERTIME', title: 'Lembur format lama uji', details: 'tanpa rincian jam' });
// Senin 17 Agu 2026 = hari libur nasional (Hari Kemerdekaan), 2 jam
await makeAndApprove({ type: 'OVERTIME', title: 'Lembur hari libur nasional uji', details: 'siaga', overtimeDate: '2026-08-17', overtimeHours: 2 });

// --- Generate payroll Oktober: lembur otomatis terhitung ---
async function generate(period, token) {
  const r = await request(`/api/payroll/generate?period=${period}`, { token });
  ok(r.status === 200, 'generate payroll ' + period);
  const items = r.body.data.items || r.body.data;
  return items.find(i => i.employeeId === 'emp_01');
}
{
  const item = await generate(PERIOD, hr);
  ok(item, 'item payroll rian ditemukan');
  ok(item.overtimeSource === 'AUTO', 'sumber lembur = AUTO');
  ok(item.overtimeDetail && item.overtimeDetail.requestCount === 2, '2 pengajuan terstruktur terhitung');
  ok(item.overtimeDetail.weekdayHours === 3, 'jam hari kerja = 3');
  ok(item.overtimeDetail.restDayHours === 8, 'jam hari libur = 8');
  ok(item.overtimeDetail.legacySkipped >= 1, 'pengajuan format lama tercatat terlewati (>=1)');
  const expected = pc.overtimePay({
    wageBase: item.baseSalary + item.posAllowance,
    weekdayHours: 3, restDayHours: 8, workDaysPerWeek: 6
  });
  ok(item.overtimePay === expected.total,
    `upah lembur otomatis cocok rumus 102/2004 (${item.overtimePay} === ${expected.total})`);
  ok(item.overtimePay > 0, 'upah lembur otomatis > 0');
}

// --- Hari libur nasional terklasifikasi sebagai hari libur (periode Agustus) ---
{
  const item = await generate('2026-08', hr);
  ok(item.overtimeDetail && item.overtimeDetail.restDayHours >= 2, '17 Agu dihitung tarif hari libur');
  ok(item.overtimeDetail.weekdayHours === 0, 'tidak ada jam hari kerja di Agustus');
  const expected = pc.overtimePay({
    wageBase: item.baseSalary + item.posAllowance,
    weekdayHours: item.overtimeDetail.weekdayHours,
    restDayHours: item.overtimeDetail.restDayHours,
    workDaysPerWeek: 6
  });
  ok(item.overtimePay === expected.total, 'total Agustus konsisten dengan rincian jamnya');
}

// --- Penyesuaian manual menimpa, lalu 0 mengembalikan otomatis ---
{
  let r = await request('/api/payroll/adjust', { method: 'POST', token: fin, body: { period: PERIOD, employeeId: 'emp_01', overtimePay: 123456 } });
  ok(r.status === 200, 'penyesuaian manual lembur tersimpan');
  let item = await generate(PERIOD, hr);
  ok(item.overtimePay === 123456 && item.overtimeSource === 'MANUAL' && item.overtimeManual === 123456,
    'nilai manual menimpa hasil otomatis');
  ok(item.overtimeDetail && item.overtimeDetail.total > 0, 'rincian otomatis tetap tampil saat manual aktif');
  r = await request('/api/payroll/adjust', { method: 'POST', token: fin, body: { period: PERIOD, employeeId: 'emp_01', overtimePay: 0 } });
  ok(r.status === 200, 'penyesuaian manual dinolkan');
  item = await generate(PERIOD, hr);
  ok(item.overtimeSource === 'AUTO' && item.overtimePay === item.overtimeDetail.total,
    'manual 0 -> kembali ke hitungan otomatis');
}

// --- Bersihkan: flow & atasan dikembalikan ---
await request('/api/approval-flows/OVERTIME', { method: 'DELETE', token: hr });
await request('/api/employees/emp_01', { method: 'PUT', token: hr, body: { supervisorId: null } });

console.log('SEMUA LULUS: overtime-auto-test');
