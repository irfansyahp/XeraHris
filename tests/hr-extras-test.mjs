// Uji fitur Gelombang 21 Okt: Laporan Eksekutif Bulanan, Digest HR, Kartu ID.
const BASE = process.env.BASE || 'http://localhost:3100';
let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('GAGAL: ' + m); passed++; console.log('  ok -', m); };
async function api(path, opts = {}, token) {
  const r = await fetch(BASE + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) } });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = null; }
  return { status: r.status, json: j, raw: t };
}
const login = async (email) => (await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password: 'CHANGE_ME_NOW' }) })).json.data.token;
const hr = await login('siti.hr@xerahrs.com');
const emp = await login('rian@xerahrs.com');
const J = (method, body) => ({ method, body: body ? JSON.stringify(body) : undefined });

// Laporan eksekutif
let r = await api('/api/hr/executive-report?month=2026-10', {}, hr);
ok(r.status === 200 && r.raw.includes('Laporan Eksekutif SDM') && r.raw.includes('2026-10'), 'laporan eksekutif HTML terbit untuk HR');
ok(r.raw.includes('Payroll') && r.raw.includes('Tindak Lanjut'), 'laporan memuat seksi payroll & tindak lanjut');
r = await api('/api/hr/executive-report?month=2026-10', {}, emp);
ok(r.status === 403, 'karyawan tidak dapat membuka laporan eksekutif (403)');

// Digest HR
r = await api('/api/hr/digest', {}, hr);
ok(r.status === 200 && typeof r.json.data.pendingApprovals === 'number' && typeof r.json.data.documentsIncomplete === 'number', 'digest HR berisi angka tindak lanjut');
r = await api('/api/hr/digest', {}, emp);
ok(r.status === 403, 'digest hanya untuk HR/Superadmin (403)');
r = await api('/api/hr/digest/notify', J('POST', {}), hr);
ok(r.status === 200 && r.json.data.sent >= 2, `digest terkirim ke HR + Superadmin (sent=${r.json.data.sent})`);
r = await api('/api/notifications', {}, hr);
ok(r.json.data.some(n => n.type === 'HR_DIGEST'), 'notifikasi digest diterima HR');

// Kartu ID
r = await api('/api/employees/emp_01/id-card', {}, hr);
ok(r.status === 200 && r.raw.includes('KARTU KARYAWAN') && r.raw.includes('Rian'), 'HR mencetak kartu ID karyawan');
r = await api('/api/employees/emp_01/id-card', {}, emp);
ok(r.status === 200, 'karyawan mencetak kartu ID sendiri');
const budi = await login('budi@xerahrs.com');
r = await api('/api/employees/emp_01/id-card', {}, budi);
ok(r.status === 200, 'atasan (SPV) dapat mencetak kartu ID untuk kebutuhan operasional');
const dewi = await login('dewi@xerahrs.com');
r = await api('/api/employees/emp_01/id-card', {}, dewi);
ok(r.status === 200, 'manajer dapat mencetak kartu ID');
r = await api('/api/employees/emp_02/id-card', {}, emp);
ok(r.status === 403, 'karyawan tidak dapat mencetak kartu ID rekan (403)');

console.log(`\nSEMUA LULUS: hr-extras-test (${passed} assertion)`);
