// Uji arsip dokumen digital karyawan (fitur #5, 20 Okt 2026).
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

const hr = await login('siti.hr@xerahrs.com');
const fin = await login('hendro.finance@xerahrs.com');
const emp = await login('rian@xerahrs.com');
const spv = await login('budi@xerahrs.com');

const dataUrl = 'data:text/plain;base64,' + Buffer.from('ISI-KTP-UJI').toString('base64');
const created = [];
async function addDoc(token, body) {
  const r = await request('/api/documents', { method: 'POST', token, body });
  if (r.status === 200 && r.body.data && r.body.data.id) created.push(r.body.data.id);
  return r;
}

// --- Unggah berkas & metadata ---
let ktpId;
{
  const r = await addDoc(hr, { employeeId: 'emp_01', title: 'KTP Rian', category: 'KTP', file: { name: 'ktp.txt', dataUrl } });
  ok(r.status === 200, 'catat dokumen + berkas (HR) 200');
  ok(r.body.data.hasFile === true && !('fileData' in r.body.data), 'respons tidak membocorkan isi berkas, hasFile=true');
  ok(r.body.data.fileSize > 0 && r.body.data.fileName === 'ktp.txt', 'metadata berkas tersimpan');
  ktpId = r.body.data.id;

  const noFile = await addDoc(hr, { employeeId: 'emp_01', title: 'KK Rian', category: 'KK' });
  ok(noFile.status === 200 && noFile.body.data.hasFile === false, 'catatan tanpa berkas tetap bisa (hasFile=false)');

  const big = await addDoc(hr, { employeeId: 'emp_01', title: 'Besar', category: 'Lainnya', file: { name: 'x.bin', dataUrl: 'data:application/octet-stream;base64,' + 'A'.repeat(3_100_000) } });
  ok(big.status === 400, 'berkas > 2 MB ditolak (400)');

  const byEmp = await addDoc(emp, { employeeId: 'emp_01', title: 'Self', category: 'KTP' });
  ok(byEmp.status === 403, 'karyawan tidak bisa mencatat dokumen (403)');
}

// --- Daftar dokumen: isi berkas tidak ikut terkirim ---
{
  const r = await request('/api/documents', { token: hr });
  ok(r.status === 200 && r.body.data.every(d => !('fileData' in d)), 'daftar dokumen bebas fileData');
  const mine = await request('/api/documents', { token: emp });
  ok(mine.status === 200 && mine.body.data.every(d => d.employeeId === 'emp_01'), 'karyawan hanya melihat dokumennya sendiri');
}

// --- Unduh berkas: pemilik & HR boleh, orang lain tidak ---
{
  let r = await request(`/api/documents/${ktpId}/file`, { token: emp });
  ok(r.status === 200 && r.raw === 'ISI-KTP-UJI', 'pemilik mengunduh berkasnya (isi utuh)');
  ok(String(r.headers['content-type']).includes('text/plain'), 'content-type berkas sesuai');
  r = await request(`/api/documents/${ktpId}/file`, { token: hr });
  ok(r.status === 200 && r.raw === 'ISI-KTP-UJI', 'HR mengunduh berkas');
  r = await request(`/api/documents/${ktpId}/file`, { token: spv });
  ok(r.status === 403, 'atasan (bukan HR) tidak bisa mengunduh (403)');
  r = await request(`/api/documents/${ktpId}/file`, { token: fin });
  ok(r.status === 403, 'FINANCE tidak bisa mengunduh dokumen HR (403)');
  const noFile = await request('/api/documents', { token: hr });
  const plain = noFile.body.data.find(d => d.employeeId === 'emp_01' && d.title === 'KK Rian');
  r = await request(`/api/documents/${plain.id}/file`, { token: hr });
  ok(r.status === 404, 'dokumen tanpa berkas -> unduh 404');
}

// --- Kelengkapan arsip ---
async function completeness(token) {
  const r = await request('/api/hr/document-completeness', { token });
  ok(r.status === 200, 'GET document-completeness 200');
  return r.body.data;
}
{
  let list = await completeness(hr);
  const rian = list.find(x => x.employeeId === 'emp_01');
  ok(rian && rian.present.includes('KTP') && rian.present.includes('Kartu Keluarga'), 'KTP & KK rian terdeteksi ada');
  ok(rian.missing.includes('Ijazah') && rian.percent === 25, 'kelengkapan rian 25% (2/8), Ijazah tercatat kurang');

  for (const cat of ['Ijazah', 'Transkrip', 'NPWP', 'BPJS TK', 'BPJS Kesehatan', 'Kontrak']) {
    const r = await addDoc(hr, { employeeId: 'emp_01', title: cat + ' Rian', category: cat });
    ok(r.status === 200, 'tambah dokumen kategori ' + cat);
  }
  list = await completeness(hr);
  const full = list.find(x => x.employeeId === 'emp_01');
  ok(full.percent === 100 && full.missing.length === 0, 'arsip rian lengkap 100%');

  const alias = await addDoc(hr, { employeeId: 'emp_02', title: 'Jamsostek Budi', category: 'BPJS Ketenagakerjaan' });
  ok(alias.status === 200, 'kategori alias BPJS Ketenagakerjaan tercatat');
  list = await completeness(hr);
  const budi = list.find(x => x.employeeId === 'emp_02');
  ok(budi.present.includes('BPJS Ketenagakerjaan'), 'alias kategori lama tetap terpetakan ke BPJS TK');

  const denied = await request('/api/hr/document-completeness', { token: emp });
  ok(denied.status === 403, 'kelengkapan arsip (EMPLOYEE) 403');
}

// --- Bersihkan ---
for (const id of created) {
  await request(`/api/documents/${id}`, { method: 'DELETE', token: hr });
}

console.log('SEMUA LULUS: document-archive-test');
