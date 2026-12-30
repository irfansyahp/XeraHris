// Uji dashboard analitik HR (fitur #6, 20 Okt 2026).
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
const jakartaMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date()).slice(0, 7);

const hr = await login('siti.hr@xerahrs.com');
const fin = await login('hendro.finance@xerahrs.com');
const mgr = await login('dewi@xerahrs.com');
const emp = await login('rian@xerahrs.com');
const spv = await login('budi@xerahrs.com');

// Ground truth dari endpoint yang sudah ada
const empRes = await request('/api/employees', { token: hr });
const allEmps = empRes.body.data;
const actives = allEmps.filter(e => e.active !== false);
const attRes = await request('/api/attendance', { token: hr });
const attThisMonth = (attRes.body.data || []).filter(a => a.date && a.date.startsWith(jakartaMonth())).length;

const r = await request('/api/hr/analytics', { token: hr });
ok(r.status === 200, 'GET /api/hr/analytics (HR) 200');
const a = r.body.data;

// --- Headcount & konsistensi internal ---
ok(a.period === jakartaMonth(), 'periode analitik = bulan berjalan (Jakarta)');
ok(a.headcount.total === actives.length, `headcount aktif cocok (${a.headcount.total} === ${actives.length})`);
ok(a.headcount.byDepartment.reduce((s, d) => s + d.count, 0) === a.headcount.total, 'jumlah per departemen = total headcount');
ok(a.headcount.byStatus.reduce((s, d) => s + d.count, 0) === a.headcount.total, 'jumlah per status = total headcount');
ok(a.headcount.byGender.reduce((s, d) => s + d.count, 0) === a.headcount.total, 'jumlah per gender = total headcount');
ok(a.headcount.byDepartment.length >= 2, 'lebih dari satu departemen terpetakan');

// --- Masa kerja ---
const withJoin = actives.filter(e => e.joinDate).length;
ok(a.tenure.buckets.reduce((s, b) => s + b.count, 0) === withJoin, 'keranjang masa kerja menjumlah ke karyawan ber-joinDate');
ok(a.tenure.avgYears > 0, 'rata-rata masa kerja > 0 untuk data contoh');

// --- Kehadiran & tren ---
ok(a.attendance.checkInsThisMonth === attThisMonth, `check-in bulan ini cocok data absensi (${a.attendance.checkInsThisMonth})`);
ok(a.attendance.ratePercent >= 0 && a.attendance.ratePercent <= 100, 'persen kehadiran dalam rentang 0-100');
ok(Array.isArray(a.attendance.trend) && a.attendance.trend.length === 6, 'tren berisi 6 bulan');
ok(a.attendance.trend[5].month === jakartaMonth(), 'bulan terakhir tren = bulan berjalan');
ok(a.attendance.trend[5].checkIns === attThisMonth, 'tren bulan berjalan cocok check-in');
ok(a.attendance.trend[5].headcount === withJoin, 'headcount akhir bulan berjalan = karyawan ber-joinDate <= hari ini');
for (let i = 1; i < 6; i++) ok(a.attendance.trend[i].month > a.attendance.trend[i - 1].month, 'tren terurut menaik');

// --- Payroll ---
ok(a.payroll.latest && a.payroll.latest.employees > 0, 'periode payroll terakhir ada');
ok(a.payroll.latest.thp > 0 && a.payroll.latest.gross >= a.payroll.latest.thp, 'total payroll terakhir masuk akal (bruto >= THP)');
ok(a.payroll.trend[a.payroll.trend.length - 1].period === a.payroll.latest.period, 'latest = elemen terakhir tren payroll');
ok(a.payroll.trend.length >= 1 && a.payroll.trend.length <= 6, 'tren payroll maks 6 periode');

// --- Rekrutmen & tindak lanjut ---
ok(a.recruitment.total === a.recruitment.byStage.reduce((s, x) => s + x.count, 0), 'corong rekrutmen konsisten dengan total');
ok(a.turnover && typeof a.turnover.ratePercent === 'number' && typeof a.turnover.exits12 === 'number' && typeof a.turnover.joined12 === 'number', 'metrik turnover 12 bulan tersedia (Analitik Pro)');
ok(a.turnover.exits12 === 0, 'belum ada offboarding pada data contoh (turnover 0)');
ok(a.followUps.contractsExpiring30 === 0, 'belum ada kontrak berakhir pada data contoh');
ok(a.followUps.documentsIncomplete === actives.length, 'semua karyawan contoh belum punya arsip lengkap');

// --- Hak akses ---
ok((await request('/api/hr/analytics', { token: fin })).status === 200, 'FINANCE boleh membuka analitik');
ok((await request('/api/hr/analytics', { token: mgr })).status === 200, 'MANAGER boleh membuka analitik');
ok((await request('/api/hr/analytics', { token: emp })).status === 403, 'EMPLOYEE ditolak (403)');
ok((await request('/api/hr/analytics', { token: spv })).status === 403, 'SPV ditolak (403)');

console.log('SEMUA LULUS: analytics-test');
