// Uji ekspor XML Coretax BPMP langsung (fitur #9, 20 Okt 2026).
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
const sumTag = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}>(\\d+)</${tag}>`, 'g'))].reduce((s, m) => s + Number(m[1]), 0);

const hr = await login('siti.hr@xerahrs.com');
const fin = await login('hendro.finance@xerahrs.com');
const emp = await login('rian@xerahrs.com');
const PERIOD = '2026-11';

// --- Terbitkan payroll ---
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

// --- Tanpa NPWP perusahaan: XML ditolak dengan pesan jelas ---
{
  const r = await request(`/api/payroll/exports/bpmp-xml?period=${PERIOD}`, { token: fin });
  ok(r.status === 400 && String(r.body.message || '').includes('NPWP perusahaan'), 'XML tanpa NPWP pemotong ditolak (400) + pesan jelas');
}

// --- Profil perusahaan: validasi & simpan ---
{
  let r = await request('/api/settings/company-profile', { method: 'PUT', token: hr, body: { companyName: 'PT Uji', companyNpwp: '12345' } });
  ok(r.status === 400, 'NPWP 5 digit ditolak (400)');
  r = await request('/api/settings/company-profile', { method: 'PUT', token: emp, body: { companyName: 'X', companyNpwp: '012345678901000' } });
  ok(r.status === 403, 'profil perusahaan (EMPLOYEE) 403');
  r = await request('/api/settings/company-profile', { method: 'PUT', token: hr, body: { companyName: 'PT Xera Digital Nusantara', companyNpwp: '01.234.567.8-901.000', companyAddress: 'Jakarta' } });
  ok(r.status === 200 && r.body.data.companyNpwp === '012345678901000', 'NPWP berformat titik/strip disimpan sebagai digit murni');
  r = await request('/api/settings/company-profile', { token: hr });
  ok(r.status === 200 && r.body.data.companyName === 'PT Xera Digital Nusantara', 'profil perusahaan terbaca kembali');
}

// --- XML terbit & isinya cocok payroll ---
{
  const r = await request(`/api/payroll/exports/bpmp-xml?period=${PERIOD}`, { token: fin });
  ok(r.status === 200, 'GET XML BPMP 200');
  ok(String(r.headers['content-type']).includes('application/xml'), 'content-type application/xml');
  const xml = r.raw;
  ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), 'deklarasi XML benar');
  ok(xml.includes('<BuktiPotongBulananPegawaiTetap>') && xml.includes('</BuktiPotongBulananPegawaiTetap>'), 'elemen akar BPMP ada & tertutup');
  ok(xml.includes('<NPWPPemotong>012345678901000</NPWPPemotong>'), 'NPWP pemotong di header');
  ok(xml.includes('<MasaPajak>11</MasaPajak>') && xml.includes('<TahunPajak>2026</TahunPajak>'), 'masa & tahun pajak benar');
  const count = (xml.match(/<BuktiPotong>/g) || []).length;
  ok(count === genItems.length, `jumlah BuktiPotong == karyawan (${count} == ${genItems.length})`);
  ok((xml.match(/<KodeObjekPajak>21-100-01<\/KodeObjekPajak>/g) || []).length === genItems.length, 'kode objek 21-100-01 di semua baris');
  const grossSum = genItems.reduce((s, i) => s + (Number(i.grossSalary) || 0), 0);
  const pphSum = genItems.reduce((s, i) => s + (Number(i.pph21) || 0), 0);
  ok(sumTag(xml, 'PenghasilanBruto') === grossSum, 'total bruto XML == total bruto payroll');
  ok(sumTag(xml, 'PPhDipotong') === pphSum, 'total PPh XML == total PPh payroll');
  ok(xml.includes('<TanggalPemotongan>30/11/2026</TanggalPemotongan>'), 'tanggal pemotongan = akhir periode (30/11/2026)');

  const unpub = await request('/api/payroll/exports/bpmp-xml?period=2026-12', { token: fin });
  ok(unpub.status === 400, 'XML periode belum terbit ditolak (400)');
  const forb = await request(`/api/payroll/exports/bpmp-xml?period=${PERIOD}`, { token: emp });
  ok(forb.status === 403, 'XML (EMPLOYEE) 403');
}

// --- Regresi: ekspor CSV BPMP tetap jalan berdampingan ---
{
  const r = await request(`/api/payroll/exports/pph21-bpmp?period=${PERIOD}`, { token: fin });
  ok(r.status === 200 && String(r.headers['content-type']).includes('text/csv'), 'CSV BPMP tetap 200 text/csv');
}

console.log('SEMUA LULUS: coretax-xml-test');
