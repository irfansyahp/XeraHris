// Uji checklist onboarding digital: pemilik tugas (PIC), otorisasi per PIC,
// pembuatan manual, penugasan aset, dan tampilan "milik saya" (fitur #11, 20 Okt 2026).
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
const emp = await login('rian@xerahrs.com');
const spv = await login('budi@xerahrs.com');
const fin = await login('hendro.finance@xerahrs.com');

let obId;
let availAssetId;
// --- Pembuatan manual ---
{
  let r = await request('/api/onboarding', { method: 'POST', token: emp, body: { employeeId: 'emp_01' } });
  ok(r.status === 403, 'buat checklist (EMPLOYEE) 403');
  r = await request('/api/onboarding', { method: 'POST', token: hr, body: { employeeId: 'tidak-ada' } });
  ok(r.status === 404, 'karyawan tidak dikenal 404');
  r = await request('/api/onboarding', { method: 'POST', token: hr, body: { employeeId: 'emp_01' } });
  ok(r.status === 200 && r.body.data && r.body.data.id, 'HR membuat checklist manual untuk rian');
  obId = r.body.data.id;
  const tasks = r.body.data.tasks || [];
  ok(tasks.length === 7, 'checklist berisi 7 tugas');
  ok(tasks.every(t => ['HR', 'SUPERVISOR', 'EMPLOYEE'].includes(t.owner)), 'semua tugas punya PIC');
  ok(tasks.find(t => t.key === 'dokumen').owner === 'EMPLOYEE', 'tugas dokumen = PIC karyawan baru');
  ok(tasks.find(t => t.key === 'orientasi').owner === 'SUPERVISOR', 'tugas orientasi = PIC atasan');
  ok(tasks.find(t => t.key === 'kontrak').owner === 'HR', 'tugas kontrak = PIC HR');
  r = await request('/api/onboarding', { method: 'POST', token: hr, body: { employeeId: 'emp_01' } });
  ok(r.status === 409, 'checklist ganda ditolak (409)');

  const assets = await request('/api/assets', { token: hr });
  const avail = (assets.body.data || []).find(a => a.status === 'AVAILABLE');
  ok(!!avail, 'ada aset AVAILABLE untuk uji penugasan');
  availAssetId = avail.id;
}

// --- Milik saya ---
{
  let r = await request('/api/onboarding/mine', { token: emp });
  ok(r.status === 200 && r.body.data.length === 1 && r.body.data[0].id === obId, 'karyawan melihat checklist miliknya');
  ok(r.body.data[0].progress === 0, 'progress awal 0%');
  r = await request('/api/onboarding/mine', { token: spv });
  ok(r.status === 200 && r.body.data.length === 0, 'budi belum punya checklist (daftar kosong, bukan error)');
}

// --- Otorisasi per PIC ---
{
  let r = await request(`/api/onboarding/${obId}/tasks/dokumen`, { method: 'PATCH', token: emp, body: { done: true } });
  ok(r.status === 200, 'karyawan menandai tugasnya sendiri (dokumen)');
  r = await request(`/api/onboarding/${obId}/tasks/kontrak`, { method: 'PATCH', token: emp, body: { done: true } });
  ok(r.status === 403, 'karyawan TIDAK bisa menandai tugas HR');
  r = await request(`/api/onboarding/${obId}/tasks/orientasi`, { method: 'PATCH', token: spv, body: { done: true } });
  ok(r.status === 200, 'atasan (departemen sama) menandai tugas atasan');
  r = await request(`/api/onboarding/${obId}/tasks/kontrak`, { method: 'PATCH', token: spv, body: { done: true } });
  ok(r.status === 403, 'atasan TIDAK bisa menandai tugas HR');
  r = await request(`/api/onboarding/${obId}/tasks/kontrak`, { method: 'PATCH', token: fin, body: { done: true } });
  ok(r.status === 403, 'FINANCE tidak berwenang di checklist');
  r = await request(`/api/onboarding/${obId}/tasks/tidakada`, { method: 'PATCH', token: hr, body: { done: true } });
  ok(r.status === 404, 'kunci tugas tak dikenal 404');
  r = await request('/api/onboarding/bukan-id/tasks/kontrak', { method: 'PATCH', token: hr, body: { done: true } });
  ok(r.status === 404, 'record tak dikenal 404');
}

// --- Penugasan aset lewat tugas 'aset' ---
{
  const r = await request(`/api/onboarding/${obId}/tasks/aset`, { method: 'PATCH', token: hr, body: { done: true, assetIds: [availAssetId] } });
  ok(r.status === 200 && (r.body.data.assignedAssets || []).includes(availAssetId), 'aset terpilih ikut tertugaskan saat tugas aset selesai');
  const assets = await request('/api/assets', { token: hr });
  const asset = (assets.body.data || []).find(a => a.id === availAssetId);
  ok(asset.status === 'IN_USE' && asset.assignedToId === 'emp_01', 'aset kini IN_USE atas nama karyawan baru');
}

// --- Selesaikan semua & verifikasi progress ---
{
  for (const key of ['kontrak', 'akun', 'bpjs']) {
    const r = await request(`/api/onboarding/${obId}/tasks/${key}`, { method: 'PATCH', token: hr, body: { done: true } });
    ok(r.status === 200, 'HR menyelesaikan ' + key);
  }
  for (const key of ['buddy']) {
    const r = await request(`/api/onboarding/${obId}/tasks/${key}`, { method: 'PATCH', token: spv, body: { done: true } });
    ok(r.status === 200, 'atasan menyelesaikan ' + key);
  }
  const list = await request('/api/onboarding', { token: hr });
  const rec = (list.body.data || []).find(o => o.id === obId);
  ok(rec && rec.progress === 100, 'progress akhir 100%');
  ok(!!rec.completedAt, 'completedAt tercatat saat tuntas');
  const mine = await request('/api/onboarding/mine', { token: emp });
  ok(mine.body.data[0].progress === 100, 'karyawan melihat progress 100% di milik saya');
}

console.log('SEMUA LULUS: onboarding-checklist-test');
