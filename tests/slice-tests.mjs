// Uji API untuk irisan baru SeraHR (19 Okt 2026): org chart, modul Approval,
// user & role, data privacy, payroll control, backup/restore, shift, notifikasi.
// Prasyarat: server di port 3000 (data salinan uji /tmp/serahr-test).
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
        resolve({ status: res.statusCode, body: parsed, raw: b });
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

// ============ IRISAN 1: struktur organisasi ============
{
  // set atasan: emp_01 -> emp_02
  let r = await request('/api/employees/emp_01', { method: 'PUT', token: hr, body: { supervisorId: 'emp_02' } });
  ok(r.status === 200 && r.body.data.supervisorId === 'emp_02', 'set supervisorId emp_01 -> emp_02');

  // siklus ditolak: emp_02 -> emp_01
  r = await request('/api/employees/emp_02', { method: 'PUT', token: hr, body: { supervisorId: 'emp_01' } });
  ok(r.status === 400, 'siklus hierarki ditolak (400)');

  // diri sendiri ditolak
  r = await request('/api/employees/emp_01', { method: 'PUT', token: hr, body: { supervisorId: 'emp_01' } });
  ok(r.status === 400, 'atasan diri sendiri ditolak (400)');

  // id tak dikenal ditolak
  r = await request('/api/employees/emp_01', { method: 'PUT', token: hr, body: { supervisorId: 'tidak-ada' } });
  ok(r.status === 400, 'atasan tak dikenal ditolak (400)');

  // chart untuk HR
  r = await request('/api/org/chart', { token: hr });
  ok(r.status === 200 && Array.isArray(r.body.data) && r.body.data.length > 0, 'GET /api/org/chart (HR) 200');

  // chart dilarang untuk EMPLOYEE
  r = await request('/api/org/chart', { token: emp });
  ok(r.status === 403, 'GET /api/org/chart (EMPLOYEE) 403');

  // my-chain untuk karyawan: rian -> budi
  r = await request('/api/org/my-chain', { token: emp });
  ok(r.status === 200 && Array.isArray(r.body.data) && r.body.data[0] && r.body.data[0].id === 'emp_02',
    'GET /api/org/my-chain menampilkan atasan (emp_02)');

  // my-chain tanpa atasan: kosong
  r = await request('/api/org/my-chain', { token: spv });
  ok(r.status === 200 && Array.isArray(r.body.data) && r.body.data.length === 0, 'my-chain kosong bila belum diatur');

  // bersihkan
  r = await request('/api/employees/emp_01', { method: 'PUT', token: hr, body: { supervisorId: null } });
  ok(r.status === 200 && !r.body.data.supervisorId, 'supervisorId bisa dikosongkan');
}

// ============ IRISAN 2: modul Approval ============
{
  const dewi = await login('dewi@xerahrs.com'); // MANAGER
  const hrToken = hr, empToken = emp, spvToken = spv;

  // validasi: role tak dikenal ditolak
  let r = await request('/api/approval-flows', { method: 'PUT', token: hrToken, body: { requestType: 'OVERTIME', steps: [{ kind: 'ROLE', role: 'BOSS' }], active: true } });
  ok(r.status === 400, 'flow dengan role invalid ditolak (400)');
  // validasi: tipe tak dikenal ditolak
  r = await request('/api/approval-flows', { method: 'PUT', token: hrToken, body: { requestType: 'NGAWUR', steps: [{ kind: 'SUPERVISOR' }], active: true } });
  ok(r.status === 400, 'flow dengan tipe invalid ditolak (400)');

  // simpan flow kustom OVERTIME: Atasan Langsung -> HR
  r = await request('/api/approval-flows', { method: 'PUT', token: hrToken, body: { requestType: 'OVERTIME', steps: [{ kind: 'SUPERVISOR' }, { kind: 'ROLE', role: 'HR' }], active: true } });
  ok(r.status === 200 && r.body.data.steps.length === 2, 'PUT /api/approval-flows tersimpan');

  // EMPLOYEE tidak boleh mengelola flow
  r = await request('/api/approval-flows', { method: 'PUT', token: empToken, body: { requestType: 'OVERTIME', steps: [{ kind: 'SUPERVISOR' }], active: true } });
  ok(r.status === 403, 'PUT /api/approval-flows (EMPLOYEE) 403');

  // atur atasan rian -> budi
  r = await request('/api/employees/emp_01', { method: 'PUT', token: hrToken, body: { supervisorId: 'emp_02' } });
  ok(r.status === 200, 'supervisorId rian -> budi (untuk uji person-lock)');

  // buat pengajuan OVERTIME -> tahap 1 terkunci ke budi
  r = await request('/api/requests', { method: 'POST', token: empToken, body: { type: 'OVERTIME', title: 'Lembur uji flow', details: 'tes' } });
  ok(r.status === 200, 'pengajuan OVERTIME dibuat');
  const req1 = r.body.data;
  ok(req1.stages[0].personLocked === true && req1.stages[0].approverId === 'emp_02',
    'tahap 1 person-locked ke atasan langsung (emp_02)');

  // orang lain (MANAGER) tidak bisa menyetujui tahap terkunci
  r = await request(`/api/requests/${req1.id}/action`, { method: 'POST', token: dewi, body: { decision: 'APPROVE', note: 'x' } });
  ok(r.status === 400, 'approve tahap terkunci oleh non-atasan ditolak (400)');

  // atasan langsung menyetujui
  r = await request(`/api/requests/${req1.id}/action`, { method: 'POST', token: spvToken, body: { decision: 'APPROVE', note: 'ok' } });
  ok(r.status === 200 && r.body.data.currentLevel === 2, 'atasan langsung menyetujui tahap 1');

  // HR menyelesaikan tahap 2
  r = await request(`/api/requests/${req1.id}/action`, { method: 'POST', token: hrToken, body: { decision: 'APPROVE', note: 'ok' } });
  ok(r.status === 200 && r.body.data.overallStatus === 'APPROVED', 'HR menyelesaikan tahap 2 -> APPROVED');

  // nonaktifkan flow -> kembali ke bawaan (role SPV, bukan person-lock)
  r = await request('/api/approval-flows', { method: 'PUT', token: hrToken, body: { requestType: 'OVERTIME', steps: [{ kind: 'SUPERVISOR' }, { kind: 'ROLE', role: 'HR' }], active: false } });
  ok(r.status === 200 && r.body.data.active === false, 'flow dinonaktifkan');
  r = await request('/api/requests', { method: 'POST', token: empToken, body: { type: 'OVERTIME', title: 'Lembur uji bawaan', details: 'tes' } });
  ok(r.status === 200 && r.body.data.stages[0].personLocked === false && r.body.data.stages[0].roleRequired === 'SPV',
    'flow nonaktif -> perilaku bawaan persis (SPV, tanpa person-lock)');

  // hapus flow
  r = await request('/api/approval-flows/OVERTIME', { method: 'DELETE', token: hrToken });
  ok(r.status === 200, 'DELETE /api/approval-flows/:type 200');
  r = await request('/api/approval-flows', { token: hrToken });
  ok(r.status === 200 && r.body.data.length === 0, 'daftar flow kosong setelah hapus');

  // bersihkan supervisor
  await request('/api/employees/emp_01', { method: 'PUT', token: hrToken, body: { supervisorId: null } });
}

// ============ IRISAN 3: user & role management ============
{
  const admin = await login('admin@xerahrs.com');

  let r = await request('/api/users', { token: admin });
  ok(r.status === 200 && Array.isArray(r.body.data) && r.body.data.length > 0 && 'active' in r.body.data[0], 'GET /api/users (SUPERADMIN) 200');
  r = await request('/api/users', { token: hr });
  ok(r.status === 200, 'GET /api/users (HR, baca) 200');
  r = await request('/api/users', { token: emp });
  ok(r.status === 403, 'GET /api/users (EMPLOYEE) 403');

  // ubah role
  r = await request('/api/users/emp_01', { method: 'PATCH', token: admin, body: { role: 'MANAGER' } });
  ok(r.status === 200 && r.body.data.role === 'MANAGER', 'PATCH role emp_01 -> MANAGER');
  r = await request('/api/auth/me', { token: emp });
  ok(r.status === 200 && r.body.data.role === 'MANAGER', 'role baru berlaku di sesi');

  // HR tidak boleh menulis
  r = await request('/api/users/emp_01', { method: 'PATCH', token: hr, body: { role: 'EMPLOYEE' } });
  ok(r.status === 403, 'PATCH /api/users (HR) 403');
  // role invalid
  r = await request('/api/users/emp_01', { method: 'PATCH', token: admin, body: { role: 'BOSS' } });
  ok(r.status === 400, 'role invalid ditolak (400)');
  // ubah akun sendiri dilarang
  const adminMe = await request('/api/auth/me', { token: admin });
  r = await request(`/api/users/${adminMe.body.data.id}`, { method: 'PATCH', token: admin, body: { role: 'HR' } });
  ok(r.status === 400, 'ubah akun sendiri ditolak (400)');

  // reset password
  r = await request('/api/users/emp_01/reset-password', { method: 'POST', token: admin });
  ok(r.status === 200, 'POST reset-password 200');
  r = await request('/api/auth/login', { method: 'POST', body: { email: 'rian@xerahrs.com', password: 'CHANGE_ME_NOW' } });
  ok(r.status === 200 && r.body.data.user.mustChangePassword === true, 'login setelah reset memakai CHANGE_ME_NOW + flag wajib ganti');

  // nonaktifkan -> login gagal
  r = await request('/api/users/emp_01', { method: 'PATCH', token: admin, body: { active: false } });
  ok(r.status === 200 && r.body.data.active === false, 'akun dinonaktifkan');
  r = await request('/api/auth/login', { method: 'POST', body: { email: 'rian@xerahrs.com', password: 'CHANGE_ME_NOW' } });
  ok(r.status === 401, 'login akun nonaktif ditolak (401)');

  // aktifkan lagi + kembalikan role
  r = await request('/api/users/emp_01', { method: 'PATCH', token: admin, body: { active: true, role: 'EMPLOYEE' } });
  ok(r.status === 200 && r.body.data.active === true && r.body.data.role === 'EMPLOYEE', 'akun diaktifkan + role dikembalikan');
  r = await request('/api/auth/login', { method: 'POST', body: { email: 'rian@xerahrs.com', password: 'CHANGE_ME_NOW' } });
  ok(r.status === 200, 'login kembali normal setelah reaktivasi');
}

// ============ IRISAN 4: data privacy ============
{
  // HR melihat penuh dulu (referensi nilai asli)
  let r = await request('/api/employees/emp_01', { token: hr });
  ok(r.status === 200 && r.body.data.nikKtp, 'HR membaca emp_01');
  const fullNik = String(r.body.data.nikKtp);
  ok(!fullNik.startsWith('••••'), 'HR melihat nikKtp penuh (tidak tersamar)');

  // EMPLOYEE menerima data tersamar: •••• + 4 digit terakhir
  r = await request('/api/employees/emp_01', { token: emp });
  ok(r.status === 200 && r.body.data.nikKtp === '••••' + fullNik.slice(-4),
    `EMPLOYEE menerima nikKtp tersamar (••••${fullNik.slice(-4)})`);
  ok(r.body.data.bankAccountNumber === '-' || String(r.body.data.bankAccountNumber).startsWith('••••'), 'rekening tersamar/kosong untuk EMPLOYEE');
  ok(!('addressKtp' in r.body.data), 'addressKtp disembunyikan untuk EMPLOYEE');

  // daftar direktori juga tersamar untuk EMPLOYEE
  r = await request('/api/employees', { token: emp });
  ok(r.status === 200 && String(r.body.data[0].nikKtp).startsWith('••••'), 'daftar karyawan tersamar untuk EMPLOYEE');

  // ekspor CSV tercatat
  r = await request('/api/export/employees', { token: hr });
  ok(r.status === 200, 'GET /api/export/employees 200');
  r = await request('/api/data-exports', { token: hr });
  ok(r.status === 200 && r.body.data.some(e => e.kind === 'employees' && e.actorName),
    'ekspor tercatat di /api/data-exports');

  // EMPLOYEE dilarang
  r = await request('/api/data-exports', { token: emp });
  ok(r.status === 403, 'GET /api/data-exports (EMPLOYEE) 403');

  // unduh CSV riwayat
  r = await request('/api/data-exports/csv', { token: hr });
  ok(r.status === 200, 'GET /api/data-exports/csv 200');
}

// ============ IRISAN 5: payroll control ============
{
  const fin = await login('hendro.finance@xerahrs.com');

  let r = await request('/api/payroll/periods', { token: fin });
  ok(r.status === 200 && Array.isArray(r.body.data), 'GET /api/payroll/periods 200');
  r = await request('/api/payroll/periods', { token: emp });
  ok(r.status === 403, 'GET /api/payroll/periods (EMPLOYEE) 403');

  // buat periode
  r = await request('/api/payroll/periods', { method: 'POST', token: fin, body: { period: '2026-11' } });
  ok(r.status === 200 && r.body.data.status === 'DRAFT', 'periode 2026-11 dibuat (DRAFT)');
  r = await request('/api/payroll/periods', { method: 'POST', token: fin, body: { period: '2026-11' } });
  ok(r.status === 400, 'duplikat periode ditolak (400)');
  r = await request('/api/payroll/periods', { method: 'POST', token: fin, body: { period: 'november' } });
  ok(r.status === 400, 'format periode invalid ditolak (400)');

  // transisi berurutan
  r = await request('/api/payroll/periods/2026-11/transition', { method: 'POST', token: fin, body: { to: 'IN_REVIEW' } });
  ok(r.status === 200, 'DRAFT -> IN_REVIEW (FINANCE)');
  // lompat tahap ditolak
  await request('/api/payroll/periods', { method: 'POST', token: fin, body: { period: '2026-12' } });
  r = await request('/api/payroll/periods/2026-12/transition', { method: 'POST', token: fin, body: { to: 'APPROVED' } });
  ok(r.status === 400, 'lompat DRAFT -> APPROVED ditolak (400)');
  // gate peran: FINANCE tidak boleh approve
  r = await request('/api/payroll/periods/2026-11/transition', { method: 'POST', token: fin, body: { to: 'APPROVED' } });
  ok(r.status === 403, 'IN_REVIEW -> APPROVED oleh FINANCE ditolak (403)');
  r = await request('/api/payroll/periods/2026-11/transition', { method: 'POST', token: hr, body: { to: 'APPROVED' } });
  ok(r.status === 200, 'IN_REVIEW -> APPROVED (HR)');
  // HR tidak boleh menerbitkan
  r = await request('/api/payroll/periods/2026-11/transition', { method: 'POST', token: hr, body: { to: 'PUBLISHED' } });
  ok(r.status === 403, 'APPROVED -> PUBLISHED oleh HR ditolak (403)');
  r = await request('/api/payroll/periods/2026-11/transition', { method: 'POST', token: fin, body: { to: 'PUBLISHED' } });
  ok(r.status === 200, 'APPROVED -> PUBLISHED (FINANCE)');
  r = await request('/api/payroll/periods/2026-11/transition', { method: 'POST', token: fin, body: { to: 'LOCKED' } });
  ok(r.status === 200, 'PUBLISHED -> LOCKED (FINANCE)');
  r = await request('/api/payroll/periods/2026-11/transition', { method: 'POST', token: fin, body: { to: 'DRAFT' } });
  ok(r.status === 400, 'transisi mundur dari LOCKED ditolak (400)');

  // guard LOCKED menolak tulis
  r = await request('/api/payroll/adjust', { method: 'POST', token: fin, body: { period: '2026-11', employeeId: 'emp_01', bonus: 100 } });
  ok(r.status === 403, 'adjust pada periode LOCKED ditolak (403)');
  r = await request('/api/payroll/reset', { method: 'POST', token: fin, body: { period: '2026-11' } });
  ok(r.status === 403, 'reset pada periode LOCKED ditolak (403)');
  r = await request('/api/payroll/generate?period=2026-11', { token: fin });
  ok(r.status === 403, 'generate pada periode LOCKED ditolak (403)');

  // publish hanya dari APPROVED
  r = await request('/api/payroll/publish', { method: 'POST', token: fin, body: { period: '2026-12', items: [] } });
  ok(r.status === 400, 'publish dari DRAFT ditolak (400, harus APPROVED dulu)');
}

// ============ IRISAN 6: backup & restore ============
{
  const admin = await login('admin@xerahrs.com');

  let r = await request('/api/admin/backups', { token: admin });
  ok(r.status === 200 && Array.isArray(r.body.data), 'GET /api/admin/backups 200');
  r = await request('/api/admin/backups', { token: hr });
  ok(r.status === 403, 'GET /api/admin/backups (HR) 403');

  r = await request('/api/admin/backup', { method: 'POST', token: admin });
  ok(r.status === 200 && r.body.data.folder, 'POST /api/admin/backup 200');
  const folder = r.body.data.folder;

  // buat karyawan uji, lalu restore -> karyawan hilang lagi
  r = await request('/api/employees', { method: 'POST', token: hr, body: { name: 'Uji Restore', email: 'uji.restore@example.com', role: 'EMPLOYEE', department: 'Engineering' } });
  ok(r.status === 200 && r.body.data.id, 'karyawan uji dibuat');
  const testId = r.body.data.id;

  r = await request('/api/admin/backups/restore', { method: 'POST', token: hr, body: { name: folder } });
  ok(r.status === 403, 'restore oleh HR ditolak (403)');
  r = await request('/api/admin/backups/restore', { method: 'POST', token: admin, body: { name: '../data' } });
  ok(r.status === 400, 'restore path traversal ditolak (400)');
  r = await request('/api/admin/backups/restore', { method: 'POST', token: admin, body: { name: 'tidak-ada-123' } });
  ok(r.status === 404, 'restore snapshot tak ada ditolak (404)');

  r = await request('/api/admin/backups/restore', { method: 'POST', token: admin, body: { name: folder } });
  ok(r.status === 200 && r.body.data.restoredFiles > 0 && r.body.data.safetyBackup, 'restore 200 + backup keselamatan dibuat');
  r = await request(`/api/employees/${testId}`, { token: admin });
  ok(r.status === 404, 'karyawan uji hilang setelah restore (data kembali)');
  r = await request('/api/admin/backups', { token: admin });
  ok(r.status === 200 && r.body.data.some(b => String(b.folder).endsWith('pre-restore')), 'backup keselamatan pre-restore tercatat');
}

// ============ IRISAN 7: manajemen shift ============
{
  let r = await request('/api/shifts', { method: 'POST', token: hr, body: { name: 'Pagi', startTime: '08:00', endTime: '17:00' } });
  ok(r.status === 200 && r.body.data.id, 'POST /api/shifts 200');
  const shiftId = r.body.data.id;
  r = await request('/api/shifts', { method: 'POST', token: hr, body: { name: 'X', startTime: '25:00', endTime: '17:00' } });
  ok(r.status === 400, 'jam invalid ditolak (400)');
  r = await request('/api/shifts', { method: 'POST', token: emp, body: { name: 'X', startTime: '08:00', endTime: '17:00' } });
  ok(r.status === 403, 'POST /api/shifts (EMPLOYEE) 403');
  r = await request(`/api/shifts/${shiftId}`, { method: 'PATCH', token: hr, body: { endTime: '16:00' } });
  ok(r.status === 200 && r.body.data.endTime === '16:00', 'PATCH shift 200');

  const jakartaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  r = await request('/api/shift-assignments', { method: 'POST', token: hr, body: { employeeId: 'emp_01', date: jakartaToday, shiftId } });
  ok(r.status === 200, 'penugasan shift dibuat');
  const assignId = r.body.data.id;
  // upsert: tanggal sama -> update, bukan duplikat
  r = await request('/api/shift-assignments', { method: 'POST', token: hr, body: { employeeId: 'emp_01', date: jakartaToday, shiftId } });
  ok(r.status === 200 && r.body.data.id === assignId, 'upsert penugasan (id sama)');
  r = await request('/api/shift-assignments', { method: 'POST', token: hr, body: { employeeId: 'nope', date: jakartaToday, shiftId } });
  ok(r.status === 400, 'penugasan karyawan tak dikenal ditolak (400)');

  // karyawan hanya melihat miliknya
  r = await request('/api/shift-assignments', { token: emp });
  ok(r.status === 200 && r.body.data.every(a => a.employeeId === 'emp_01'), 'EMPLOYEE hanya melihat penugasannya sendiri');

  // shift dipakai penugasan -> hapus ditolak
  r = await request(`/api/shifts/${shiftId}`, { method: 'DELETE', token: hr });
  ok(r.status === 400, 'hapus shift yang dipakai ditolak (400)');

  // clock-in mencatat snapshot shift
  r = await request('/api/attendance/clock', { method: 'POST', token: emp, body: { type: 'IN' } });
  ok(r.status === 200 && r.body.data.shiftId === shiftId && r.body.data.shiftName === 'Pagi', 'clock-in mencatat snapshot shift');
  await request('/api/attendance/clock', { method: 'POST', token: emp, body: { type: 'OUT' } });

  // bersih-bersih
  r = await request(`/api/shift-assignments/${assignId}`, { method: 'DELETE', token: hr });
  ok(r.status === 200, 'hapus penugasan 200');
  r = await request(`/api/shifts/${shiftId}`, { method: 'DELETE', token: hr });
  ok(r.status === 200, 'hapus shift 200 setelah penugasan dihapus');
}

// ============ IRISAN 8: notifikasi keluar ============
{
  // settings: GET default + PUT + masking
  let r = await request('/api/settings/notifications', { token: hr });
  ok(r.status === 200 && r.body.data.email && r.body.data.whatsapp, 'GET /api/settings/notifications 200');
  ok(!('pass' in r.body.data.email) && !('token' in r.body.data.whatsapp), 'password/token tidak dikembalikan API');
  r = await request('/api/settings/notifications', { token: emp });
  ok(r.status === 403, 'GET notif settings (EMPLOYEE) 403');
  r = await request('/api/settings/notifications', { method: 'PUT', token: hr, body: {
    email: { host: '127.0.0.1', port: 9999, user: 'u', pass: 'secret123', from: 'hr@xera.id', secure: 'none' },
    whatsapp: { baseUrl: '', token: '', sender: '' }
  } });
  ok(r.status === 200, 'PUT /api/settings/notifications 200');
  r = await request('/api/settings/notifications', { token: hr });
  ok(r.status === 200 && r.body.data.email.passSet === true, 'passSet=true tanpa nilai password');
  // password lama dipertahankan bila dikirim masker
  r = await request('/api/settings/notifications', { method: 'PUT', token: hr, body: { email: { host: '127.0.0.1', port: 9999, user: 'u', pass: '••••••', from: 'hr@xera.id', secure: 'none' } } });
  ok(r.status === 200, 'PUT dengan password masker 200');
  r = await request('/api/settings/notifications', { token: hr });
  ok(r.status === 200 && r.body.data.email.passSet === true, 'password lama dipertahankan');

  // trigger: pengajuan dibuat -> outbox ke approver
  r = await request('/api/requests', { method: 'POST', token: emp, body: { employeeId: 'emp_01', type: 'IZIN', title: 'Izin tes notif', startDate: '2026-10-21', endDate: '2026-10-21' } });
  ok(r.status === 200, 'POST /api/requests (trigger notif) 200');
  await new Promise(x => setTimeout(x, 4000));
  r = await request('/api/notification-outbox', { token: hr });
  ok(r.status === 200, 'GET /api/notification-outbox 200');
  const reqItems = r.body.data.filter(o => o.refType === 'request');
  ok(reqItems.length > 0, 'pengajuan membuat item outbox ke approver');
  const emailItem = reqItems.find(o => o.channel === 'EMAIL');
  ok(emailItem && emailItem.status === 'FAILED' && emailItem.error, 'SMTP mati -> FAILED + error tercatat (jujur, bukan pura-pura terkirim)');
  const waItem = reqItems.find(o => o.channel === 'WHATSAPP');
  ok(waItem && waItem.status === 'NOT_CONFIGURED', 'WA belum dikonfigurasi -> NOT_CONFIGURED');

  // trigger: pengumuman -> broadcast ke karyawan aktif
  r = await request('/api/announcements', { method: 'POST', token: hr, body: { title: 'Tes Notif Broadcast', content: 'Isi pengumuman tes.' } });
  ok(r.status === 200, 'POST /api/announcements 200');
  await new Promise(x => setTimeout(x, 4000));
  r = await request('/api/notification-outbox', { token: hr });
  const annItems = r.body.data.filter(o => o.refType === 'announcement');
  ok(annItems.length > 0, 'pengumuman membuat item outbox broadcast');

  // retry: FAILED -> PENDING lalu diproses lagi -> FAILED (SMTP tetap mati)
  const failed = r.body.data.find(o => o.status === 'FAILED');
  ok(!!failed, 'ada item FAILED untuk retry');
  r = await request(`/api/notification-outbox/${failed.id}/retry`, { method: 'POST', token: hr });
  ok(r.status === 200, 'POST retry outbox 200');
  await new Promise(x => setTimeout(x, 3000));
  r = await request('/api/notification-outbox', { token: hr });
  const retried = r.body.data.find(o => o.id === failed.id);
  ok(retried && (retried.status === 'FAILED' || retried.status === 'PENDING'), 'retry memproses ulang item');
  r = await request('/api/notification-outbox', { token: emp });
  ok(r.status === 403, 'GET outbox (EMPLOYEE) 403');
}

// ============ IRISAN TAMBAHAN: my-placement + moments + slip + doc-expiry ============
{
  // my-placement: koordinat + fallback
  let r = await request('/api/attendance/my-placement', { token: emp });
  ok(r.status === 200 && 'placement' in r.body.data, 'GET /api/attendance/my-placement 200');
  ok('usingFallbackOffice' in r.body.data && 'fallbackOfficeName' in r.body.data, 'my-placement memuat info fallback');

  // moments
  r = await request('/api/moments', { token: emp });
  ok(r.status === 200 && Array.isArray(r.body.data.birthdays) && Array.isArray(r.body.data.anniversaries), 'GET /api/moments 200');

  // slip gaji: karyawan ditolak melihat milik orang lain
  r = await request('/api/payroll/slip/emp_02', { token: emp });
  ok(r.status === 403, 'GET slip orang lain (EMPLOYEE) 403');
  // HR bisa melihat slip siapa pun (bila ada periode PUBLISHED)
  r = await request('/api/payroll/slip/emp_01', { token: hr });
  ok(r.status === 200 || r.status === 404, 'GET slip (HR) 200/404');
  // my-slip milik sendiri
  r = await request('/api/payroll/my-slip', { token: emp });
  ok(r.status === 200 || r.status === 404, 'GET /api/payroll/my-slip 200/404');

  // doc expiry: buat dokumen hampir kedaluwarsa -> check -> notifikasi terkirim sekali
  const soon = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
  r = await request('/api/documents', { method: 'POST', token: hr, body: { employeeId: 'emp_01', title: 'Tes Kadaluarsa', category: 'Kontrak', expiryDate: soon } });
  ok(r.status === 200, 'POST /api/documents 200');
  const docId = r.body.data.id;
  r = await request('/api/documents/check-expiry', { method: 'POST', token: hr });
  ok(r.status === 200, 'POST /api/documents/check-expiry 200');
  r = await request('/api/notifications', { token: hr });
  const expNotif = (r.body.data || []).filter(n => n.type === 'DOC_EXPIRY' && n.refId === docId);
  ok(expNotif.length > 0, 'notifikasi DOC_EXPIRY terkirim ke HR');
  // tidak spam: jalankan lagi -> tidak ada notifikasi baru
  const before = expNotif.length;
  await request('/api/documents/check-expiry', { method: 'POST', token: hr });
  r = await request('/api/notifications', { token: hr });
  const after = (r.body.data || []).filter(n => n.type === 'DOC_EXPIRY' && n.refId === docId).length;
  ok(after === before, 'tidak ada notifikasi duplikat (sekali per dokumen)');
  await request(`/api/documents/${docId}`, { method: 'DELETE', token: hr });
}

  // Avatar sendiri: karyawan bisa ganti foto profilnya sendiri
  let r2 = await request('/api/employees/me/avatar', { method: 'PUT', token: emp, body: { avatar: 'data:image/png;base64,AAA' } });
  ok(r2.status === 200, 'PUT /api/employees/me/avatar (EMPLOYEE) 200');
  r2 = await request('/api/employees/me/avatar', { method: 'PUT', token: emp, body: { avatar: 'bukan-data-url' } });
  ok(r2.status === 400, 'PUT /api/employees/me/avatar format salah 400');

console.log('slice-tests: SEMUA PASS');
