// Uji ekspor resmi (fitur #1, 20 Okt 2026): BPJS TK SIPP + rekap, BPJS Kesehatan E-Dabu,
// PPh 21 BPMP Coretax — hanya dari payroll terpublikasi, angka rekonsiliasi dengan payroll.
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
const csvRows = raw => raw.trim().split(/\r?\n/).map(l => l.split(','));

const hr = await login('siti.hr@xerahrs.com');
const fin = await login('hendro.finance@xerahrs.com');
const emp = await login('rian@xerahrs.com');

const PERIOD = '2026-11';

// --- Siapkan payroll terpublikasi lewat siklus resmi ---
{
  let r = await request('/api/payroll/periods', { method: 'POST', token: fin, body: { period: PERIOD } });
  ok(r.status === 200 || r.status === 201, 'buat periode DRAFT ' + PERIOD);
  r = await request(`/api/payroll/periods/${PERIOD}/transition`, { method: 'POST', token: fin, body: { to: 'IN_REVIEW' } });
  ok(r.status === 200, 'transisi IN_REVIEW');
  r = await request(`/api/payroll/periods/${PERIOD}/transition`, { method: 'POST', token: hr, body: { to: 'APPROVED' } });
  ok(r.status === 200, 'transisi APPROVED oleh HR');
  r = await request(`/api/payroll/generate?period=${PERIOD}`, { token: fin });
  ok(r.status === 200 && r.body.data.items.length > 0, 'generate payroll ' + r.body.data.items.length + ' karyawan');
  var genItems = r.body.data.items;
  r = await request('/api/payroll/publish', { method: 'POST', token: fin, body: { period: PERIOD, items: genItems } });
  ok(r.status === 200, 'publish payroll ' + PERIOD);
}

// --- Ekspor sebelum publikasi harus ditolak ---
{
  const r = await request('/api/payroll/exports/bpjs-tk-sipp?period=2026-08', { token: hr });
  ok(r.status === 400, 'ekspor periode belum terbit ditolak (400)');
  const v = await request('/api/payroll/exports/validate?period=2026-08', { token: hr });
  ok(v.status === 200 && v.body.data.published === false, 'validate periode belum terbit: published=false');
}

// --- Validasi kelengkapan ---
{
  const v = await request(`/api/payroll/exports/validate?period=${PERIOD}`, { token: hr });
  ok(v.status === 200 && v.body.data.published === true, 'validate: published=true');
  ok(v.body.data.employees === genItems.length, 'validate: jumlah karyawan cocok');
  ok(Array.isArray(v.body.data.warnings), 'validate: warnings berupa array');
  console.log('  warnings:', JSON.stringify(v.body.data.warnings.map(w => w.name + ' -> ' + w.missing.join('|'))));
}

// --- Keempat berkas ekspor ---
const expectedHeads = {
  'bpjs-tk-sipp': 'KPJ',
  'bpjs-tk-rekap': 'Nama',
  'bpjs-kes-edabu': 'Nomor KA',
  'pph21-bpmp': 'Masa Pajak'
};
const bodies = {};
for (const kind of Object.keys(expectedHeads)) {
  const r = await request(`/api/payroll/exports/${kind}?period=${PERIOD}`, { token: fin });
  ok(r.status === 200, `ekspor ${kind} 200`);
  ok((r.headers['content-type'] || '').includes('text/csv'), `ekspor ${kind} content-type CSV`);
  ok((r.headers['content-disposition'] || '').includes('.csv'), `ekspor ${kind} attachment .csv`);
  const rows = csvRows(r.raw);
  ok(rows[0][0] === expectedHeads[kind], `ekspor ${kind} kolom pertama '${expectedHeads[kind]}'`);
  bodies[kind] = rows;
}
ok(bodies['bpjs-tk-sipp'].length === genItems.length + 1, 'SIPP: 1 baris per karyawan');
ok(bodies['bpjs-kes-edabu'].length === genItems.length + 1, 'E-Dabu: 1 baris per karyawan');
ok(bodies['pph21-bpmp'].length === genItems.length + 1, 'BPMP: 1 baris per karyawan');
ok(bodies['bpjs-tk-rekap'].length === genItems.length + 2, 'Rekap TK: karyawan + baris TOTAL');

// --- Rekonsiliasi angka ---
{
  const sippTotal = bodies['bpjs-tk-sipp'].slice(1).reduce((s, r) => s + Number(r[6]), 0);
  const expected = genItems.reduce((s, i) => s + i.baseSalary + (i.posAllowance || 0) + (i.mealAllowance || 0) + (i.transportAllowance || 0), 0);
  ok(sippTotal === expected, `rekonsiliasi SIPP total upah (${sippTotal} == ${expected})`);

  const first = genItems[0];
  const bpmpRow = bodies['pph21-bpmp'].slice(1).find(r => r[4] === first.name);
  ok(!!bpmpRow, 'BPMP: baris karyawan pertama ditemukan');
  ok(bpmpRow[5] === '21-100-01', 'BPMP: kode objek pajak pegawai tetap 21-100-01');
  ok(Number(bpmpRow[6]) === first.grossSalary, 'BPMP: penghasilan bruto == grossSalary payroll');
  ok(Number(bpmpRow[8]) === first.pph21, 'BPMP: PPh dipotong == pph21 payroll');

  const kesRow = bodies['bpjs-kes-edabu'].slice(1).find(r => r[2] === first.name);
  ok(Number(kesRow[8]) === first.bpjsKes, 'E-Dabu: iuran karyawan == bpjsKes payroll');
  ok(Number(kesRow[7]) === Math.round(Math.min(first.baseSalary, 12000000) * 0.04), 'E-Dabu: iuran perusahaan 4% dari dasar terplafon');
}

// --- Akses & jenis tak dikenal ---
{
  const r = await request(`/api/payroll/exports/bpjs-tk-sipp?period=${PERIOD}`, { token: emp });
  ok(r.status === 403, 'ekspor untuk EMPLOYEE ditolak (403)');
  const u = await request(`/api/payroll/exports/ngawur?period=${PERIOD}`, { token: hr });
  ok(u.status === 404, 'jenis ekspor tak dikenal 404');
}

console.log('\nSEMUA TES EKSPOR RESMI LULUS');
