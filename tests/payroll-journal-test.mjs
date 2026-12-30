// Uji jurnal gaji otomatis + ekspor akuntansi (fitur #7, 20 Okt 2026).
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
// Replika rumus iuran perusahaan (exports_official.employerShares, JKK bawaan 0,54%)
const JP_CAP = 10042300, KES_CAP = 12000000;
function employerShares(baseSalary) {
  const base = Number(baseSalary) || 0;
  return {
    jkk: Math.round(base * 0.0054), jkm: Math.round(base * 0.003),
    jht: Math.round(base * 0.037), jp: Math.round(Math.min(base, JP_CAP) * 0.02),
    kes: Math.round(Math.min(base, KES_CAP) * 0.04)
  };
}

const hr = await login('siti.hr@xerahrs.com');
const fin = await login('hendro.finance@xerahrs.com');
const emp = await login('rian@xerahrs.com');
const PERIOD = '2026-11';

// --- Belum terbit -> ditolak ---
{
  const r = await request(`/api/payroll/journal?period=2026-12`, { token: fin });
  ok(r.status === 400, 'jurnal periode belum terbit ditolak (400)');
  const x = await request(`/api/payroll/journal/export?period=2026-12`, { token: fin });
  ok(x.status === 400, 'ekspor jurnal periode belum terbit ditolak (400)');
}

// --- Terbitkan payroll 2026-11 ---
let genItems;
{
  let r = await request('/api/payroll/periods', { method: 'POST', token: fin, body: { period: PERIOD } });
  ok(r.status === 200 || r.status === 201, 'buat periode ' + PERIOD);
  await request(`/api/payroll/periods/${PERIOD}/transition`, { method: 'POST', token: fin, body: { to: 'IN_REVIEW' } });
  r = await request(`/api/payroll/periods/${PERIOD}/transition`, { method: 'POST', token: hr, body: { to: 'APPROVED' } });
  ok(r.status === 200, 'periode APPROVED');
  r = await request(`/api/payroll/generate?period=${PERIOD}`, { token: fin });
  genItems = r.body.data.items;
  r = await request('/api/payroll/publish', { method: 'POST', token: fin, body: { period: PERIOD, items: genItems } });
  ok(r.status === 200, 'publish ' + PERIOD);
}

// --- Jurnal balance & cocok dengan komponen payroll ---
{
  const r = await request(`/api/payroll/journal?period=${PERIOD}`, { token: fin });
  ok(r.status === 200, 'GET jurnal 200');
  const j = r.body.data;
  ok(j.ref === 'JRN-' + PERIOD && j.date === '2026-11-30', 'referensi & tanggal akhir periode benar');
  ok(j.employees === genItems.length, 'jumlah karyawan jurnal cocok');

  const sum = k => genItems.reduce((s, i) => s + (Number(i[k]) || 0), 0);
  const gross = sum('grossSalary'), thp = sum('takeHomePay'), pph = sum('pph21');
  const empTK = sum('bpjsTK'), empKes = sum('bpjsKes');
  const other = genItems.reduce((s, i) => s + (Number(i.alfaDeduction) || 0) + (Number(i.deductionsOther) || 0), 0);
  let erTK = 0, erKes = 0;
  for (const i of genItems) { const er = employerShares(i.baseSalary); erTK += er.jkk + er.jkm + er.jht + er.jp; erKes += er.kes; }

  ok(j.components.gross === gross && j.components.takeHomePay === thp, 'komponen jurnal cocok total payroll');
  ok(j.components.employerBpjsTk === erTK && j.components.employerBpjsKes === erKes, 'iuran perusahaan cocok rumus ekspor resmi');
  ok(j.balanced === true && j.totalDebit === j.totalCredit, 'jurnal BALANCE (debit == kredit)');
  ok(j.totalCredit === thp + pph + empTK + empKes + erTK + erKes, 'total kredit = THP + PPh + BPJS karyawan + BPJS perusahaan');

  const byName = n => j.lines.find(l => l.accountName === n);
  ok(byName('Beban Gaji & Tunjangan').debit === gross - other, 'beban gaji = bruto - potongan lain (dinetokan)');
  ok(byName('Beban Gaji & Tunjangan').accountCode === '5101', 'kode akun bawaan 5101');
  ok(byName('Utang Gaji').credit === thp, 'utang gaji = total THP');
  ok(byName('Utang PPh 21').credit === pph, 'utang PPh 21 cocok');
  ok(byName('Utang BPJS Ketenagakerjaan').credit === empTK + erTK, 'utang BPJS TK = karyawan + perusahaan');
  ok(byName('Utang BPJS Kesehatan').credit === empKes + erKes, 'utang BPJS Kes = karyawan + perusahaan');
  ok(j.lines.every(l => (l.debit > 0) !== (l.credit > 0)), 'setiap baris satu sisi (debit XOR kredit)');

  const forb = await request(`/api/payroll/journal?period=${PERIOD}`, { token: emp });
  ok(forb.status === 403, 'jurnal (EMPLOYEE) 403');
}

// --- Ekspor CSV akuntansi ---
{
  const r = await request(`/api/payroll/journal/export?period=${PERIOD}`, { token: fin });
  ok(r.status === 200 && String(r.headers['content-type']).includes('text/csv'), 'ekspor jurnal CSV 200');
  ok(r.raw.includes('JRN-' + PERIOD), 'CSV memuat nomor bukti jurnal');
  ok(r.raw.includes('Beban Gaji & Tunjangan') && r.raw.includes('Utang Gaji'), 'CSV memuat baris akun');
  ok(r.raw.includes('Balance'), 'CSV menyatakan status Balance');
  ok((r.raw.match(/\n/g) || []).length >= 7, 'CSV memuat header + 6 baris akun + total');
}

console.log('SEMUA LULUS: payroll-journal-test');
