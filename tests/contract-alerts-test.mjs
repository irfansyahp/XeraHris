// Uji pengingat kontrak & probation (fitur #4, 20 Okt 2026).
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
// Tanggal "hari ini" versi Asia/Jakarta + geser hari — deterministik vs server.
function jakartaToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}
const today = jakartaToday();
const contractDate = addDays(today, 10);
const probationDate = addDays(today, 5);
const contractDate2 = addDays(today, 20);

const hr = await login('siti.hr@xerahrs.com');
const fin = await login('hendro.finance@xerahrs.com');
const emp = await login('rian@xerahrs.com');
const spv = await login('budi@xerahrs.com');

// --- Atur tanggal kontrak & probation rian (emp_01), atasan = budi ---
{
  const r = await request('/api/employees/emp_01', { method: 'PUT', token: hr, body: {
    contractEndDate: contractDate, probationEndDate: probationDate, supervisorId: 'emp_02'
  } });
  ok(r.status === 200 && r.body.data.contractEndDate === contractDate && r.body.data.probationEndDate === probationDate,
    'tanggal kontrak & probation tersimpan lewat PUT karyawan');
}

// --- Endpoint daftar pengingat ---
{
  let r = await request('/api/hr/contract-alerts', { token: hr });
  ok(r.status === 200 && Array.isArray(r.body.data), 'GET contract-alerts (HR) 200');
  const mine = r.body.data.filter(a => a.employeeId === 'emp_01');
  const c = mine.find(a => a.kind === 'CONTRACT');
  const p = mine.find(a => a.kind === 'PROBATION');
  ok(c && c.date === contractDate && c.daysLeft === 10, 'kontrak rian tampil, 10 hari lagi');
  ok(p && p.date === probationDate && p.daysLeft === 5, 'probation rian tampil, 5 hari lagi');
  const idxP = r.body.data.indexOf(p), idxC = r.body.data.indexOf(c);
  ok(idxP < idxC, 'daftar terurut paling mendesak dulu (probation sebelum kontrak)');
  r = await request('/api/hr/contract-alerts', { token: emp });
  ok(r.status === 403, 'GET contract-alerts (EMPLOYEE) 403');
  r = await request('/api/hr/contract-alerts', { token: fin });
  ok(r.status === 403, 'GET contract-alerts (FINANCE) 403');
}

async function notifCount(token, type) {
  const r = await request('/api/notifications', { token });
  ok(r.status === 200, 'GET notifications 200');
  const list = Array.isArray(r.body.data) ? r.body.data : [];
  return list.filter(n => n.type === type && n.refId === 'emp_01').length;
}

// --- Pemicu manual: notifikasi terkirim ke pihak yang benar, sekali saja ---
{
  let r = await request('/api/hr/contract-alerts/check', { method: 'POST', token: hr });
  ok(r.status === 200, 'POST contract-alerts/check (HR) 200');
  ok((await notifCount(hr, 'CONTRACT_END')) === 1, 'HR menerima notifikasi akhir kontrak');
  ok((await notifCount(hr, 'PROBATION_END')) === 1, 'HR menerima notifikasi akhir probation');
  ok((await notifCount(emp, 'CONTRACT_END')) === 1, 'karyawan menerima notifikasi kontraknya');
  ok((await notifCount(emp, 'PROBATION_END')) === 0, 'karyawan TIDAK menerima notifikasi probation');
  ok((await notifCount(spv, 'PROBATION_END')) === 1, 'atasan langsung menerima notifikasi probation');

  r = await request('/api/hr/contract-alerts/check', { method: 'POST', token: hr });
  ok(r.status === 200, 'POST check kedua 200');
  ok((await notifCount(hr, 'CONTRACT_END')) === 1, 'tanpa duplikasi notifikasi kontrak (penanda bekerja)');
  ok((await notifCount(hr, 'PROBATION_END')) === 1, 'tanpa duplikasi notifikasi probation');
}

// --- Ganti tanggal kontrak -> pengingat baru aktif lagi ---
{
  const r = await request('/api/employees/emp_01', { method: 'PUT', token: hr, body: { contractEndDate: contractDate2 } });
  ok(r.status === 200 && r.body.data.contractEndDate === contractDate2, 'tanggal kontrak diperpanjang');
  await request('/api/hr/contract-alerts/check', { method: 'POST', token: hr });
  ok((await notifCount(hr, 'CONTRACT_END')) === 2, 'tanggal baru memicu notifikasi kontrak baru');
  const list = await request('/api/hr/contract-alerts', { token: hr });
  const c = list.body.data.find(a => a.employeeId === 'emp_01' && a.kind === 'CONTRACT');
  ok(c && c.daysLeft === 20, 'daftar pengingat memakai tanggal kontrak baru (20 hari)');
}

// --- Bersihkan ---
await request('/api/employees/emp_01', { method: 'PUT', token: hr, body: {
  contractEndDate: null, probationEndDate: null, supervisorId: null
} });

console.log('SEMUA LULUS: contract-alerts-test');
