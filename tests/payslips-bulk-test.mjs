// Uji slip gaji massal + notifikasi slip (fitur #2, 20 Okt 2026).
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
const rp = n => 'Rp ' + Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');

const hr = await login('siti.hr@xerahrs.com');
const fin = await login('hendro.finance@xerahrs.com');
const emp = await login('rian@xerahrs.com');

const PERIOD = '2026-11';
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

// --- Dokumen slip massal ---
{
  const r = await request(`/api/payroll/payslips/print?period=${PERIOD}`, { token: hr });
  ok(r.status === 200, 'print slip massal 200');
  ok((r.headers['content-type'] || '').includes('text/html'), 'konten HTML');
  const sections = (r.raw.match(/<section class="slip">/g) || []).length;
  ok(sections === genItems.length, `jumlah slip == karyawan (${sections} == ${genItems.length})`);
  for (const it of genItems) ok(r.raw.includes(it.name), 'slip memuat nama ' + it.name);
  ok(r.raw.includes(rp(genItems[0].takeHomePay)), 'slip memuat THP terformat ' + rp(genItems[0].takeHomePay));
  ok(r.raw.includes('SLIP GAJI KARYAWAN'), 'judul slip ada');
  const bad = await request('/api/payroll/payslips/print?period=2026-08', { token: hr });
  ok(bad.status === 400, 'periode belum terbit ditolak (400)');
  const forb = await request(`/api/payroll/payslips/print?period=${PERIOD}`, { token: emp });
  ok(forb.status === 403, 'EMPLOYEE ditolak (403)');
}

// --- Notifikasi slip ---
{
  let r = await request('/api/payroll/payslips/notify', { method: 'POST', token: hr, body: { period: PERIOD } });
  ok(r.status === 200 && r.body.success, 'notify pertama 200');
  const d1 = r.body.data;
  ok(d1.employees === genItems.length, 'notify mencakup semua karyawan');
  ok(d1.queuedEmail + d1.queuedWa > 0, `antrean terbentuk (email ${d1.queuedEmail}, WA ${d1.queuedWa})`);

  await new Promise(x => setTimeout(x, 1500)); // beri waktu dispatcher
  const ob = await request('/api/notification-outbox', { token: hr });
  ok(ob.status === 200 && Array.isArray(ob.body.data), 'outbox terbaca HR');
  const slips = ob.body.data.filter(o => o.refType === 'payslip' && String(o.refId).startsWith(PERIOD + ':'));
  ok(slips.length === d1.queuedEmail + d1.queuedWa, 'entri outbox slip == jumlah antrean');
  ok(slips.every(o => ['SENT', 'FAILED', 'NOT_CONFIGURED', 'PENDING'].includes(o.status)), 'status outbox jujur (tidak ada pura-pura terkirim)');
  const sample = slips.find(o => o.channel === 'EMAIL');
  if (sample) ok(sample.body.includes('Take Home Pay'), 'isi notifikasi memuat THP karyawan');

  r = await request('/api/payroll/payslips/notify', { method: 'POST', token: hr, body: { period: PERIOD } });
  ok(r.status === 200, 'notify kedua 200');
  ok(r.body.data.queuedEmail === 0 && r.body.data.queuedWa === 0, 'notify kedua tidak menggandakan (idempoten)');
  ok(r.body.data.alreadyQueued > 0, 'notify kedua melaporkan alreadyQueued');

  const bad = await request('/api/payroll/payslips/notify', { method: 'POST', token: hr, body: { period: '2026-08' } });
  ok(bad.status === 400, 'notify periode belum terbit ditolak (400)');
  const forb = await request('/api/payroll/payslips/notify', { method: 'POST', token: emp, body: { period: PERIOD } });
  ok(forb.status === 403, 'notify EMPLOYEE ditolak (403)');
}

console.log('\nSEMUA TES SLIP MASSAL LULUS');
