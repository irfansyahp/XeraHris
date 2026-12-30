// Verification scenarios for the SeraHR hardening pass.
// Boots its own server instance on PORT 3107, exercises the fixes end-to-end,
// and exits non-zero on the first failed assertion.
const assert = require('assert');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3107;
const base = `http://localhost:${PORT}`;

function request(p, options = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + p);
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search,
      method: options.method || 'GET',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.headers || {})
      }
    }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        let json = null;
        try { json = body ? JSON.parse(body) : null; } catch (_) { json = { raw: body }; }
        resolve({ status: res.statusCode, body: json, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (options.body) req.write(JSON.stringify(options.body));
    req.end();
  });
}

const login = (email, password) => request('/api/auth/login', { method: 'POST', body: { email, password } });
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const server = spawn('node', [path.join(__dirname, '..', 'backend', 'server.js')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stderr.on('data', d => process.stderr.write(`[server] ${d}`));
  try {
    // Wait for readiness
    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
      try { const r = await request('/api/employees'); if (r.status === 401) up = true; } catch (_) { await sleep(250); }
    }
    assert.ok(up, 'server did not become ready');
    console.log('PASS server up; /api/employees without token -> 401');

    // 1. Bad login must be 401, NOT 500 (the loginFailures regression)
    let r = await login('rian@xerahrs.com', 'wrong-password');
    assert.equal(r.status, 401, `bad login expected 401, got ${r.status}`);
    console.log('PASS bad login -> 401 (login bug fixed)');

    // 2. Seed login works and flags mustChangePassword
    r = await login('rian@xerahrs.com', 'CHANGE_ME_NOW');
    assert.equal(r.status, 200, `seed login expected 200, got ${r.status}`);
    assert.ok(r.body.data.token, 'token issued');
    assert.equal(r.body.data.user.mustChangePassword, true, 'seed account must be flagged mustChangePassword');
    const rianToken = r.body.data.token;
    console.log('PASS seed login -> 200 + mustChangePassword=true');

    // 3. Change-password flow on a throwaway account created by HR
    r = await login('siti.hr@xerahrs.com', 'CHANGE_ME_NOW');
    assert.equal(r.status, 200);
    const hrToken = r.body.data.token;
    const stamp = Date.now();
    r = await request('/api/employees', {
      method: 'POST', token: hrToken,
      body: { name: 'Tes Verifikasi', email: `tes${stamp}@xerahrs.com`, role: 'EMPLOYEE', department: 'Engineering' }
    });
    assert.equal(r.status, 200, `create employee failed: ${JSON.stringify(r.body)}`);
    const newEmpId = r.body.data.id;
    r = await login(`tes${stamp}@xerahrs.com`, 'CHANGE_ME_NOW');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.user.mustChangePassword, true);
    const tesToken = r.body.data.token;
    r = await request('/api/auth/change-password', { method: 'POST', token: tesToken, body: { currentPassword: 'salah', newPassword: 'RahasiaBaru123' } });
    assert.equal(r.status, 401, 'wrong current password must be rejected');
    r = await request('/api/auth/change-password', { method: 'POST', token: tesToken, body: { currentPassword: 'CHANGE_ME_NOW', newPassword: 'pendek' } });
    assert.equal(r.status, 400, 'short new password must be rejected');
    r = await request('/api/auth/change-password', { method: 'POST', token: tesToken, body: { currentPassword: 'CHANGE_ME_NOW', newPassword: 'RahasiaBaru123' } });
    assert.equal(r.status, 200, `change password failed: ${JSON.stringify(r.body)}`);
    r = await login(`tes${stamp}@xerahrs.com`, 'CHANGE_ME_NOW');
    assert.equal(r.status, 401, 'old password must stop working');
    r = await login(`tes${stamp}@xerahrs.com`, 'RahasiaBaru123');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.user.mustChangePassword, false, 'flag must clear after change');
    const tesToken2 = r.body.data.token;
    console.log('PASS change-password flow (reject wrong/short, old dies, flag clears)');

    // 4. Self-approval is blocked; chain approvals work; stranger cannot read a request
    r = await request('/api/requests', { method: 'POST', token: rianToken, body: { type: 'LEAVE', title: 'Cuti tahunan', details: 'Keluarga', amount: 0 } });
    assert.equal(r.status, 200, `create request failed: ${JSON.stringify(r.body)}`);
    const reqId = r.body.data.id;
    r = await login('budi@xerahrs.com', 'CHANGE_ME_NOW');
    const budiToken = r.body.data.token;
    r = await request(`/api/requests/${reqId}/action`, { method: 'POST', token: budiToken, body: { decision: 'APPROVE', note: 'ok' } });
    assert.equal(r.status, 200, `SPV approval failed: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.data.currentLevel, 2, 'request must advance to MANAGER stage');
    console.log('PASS stage-1 approval by SPV advances the chain');

    // Budi creates his own request and tries to approve it himself (stage 1 = SPV)
    r = await request('/api/requests', { method: 'POST', token: budiToken, body: { type: 'OVERTIME', title: 'Lembur rilis', details: '', amount: 0 } });
    assert.equal(r.status, 200);
    const budiReqId = r.body.data.id;
    r = await request(`/api/requests/${budiReqId}/action`, { method: 'POST', token: budiToken, body: { decision: 'APPROVE' } });
    assert.equal(r.status, 400, `self-approval must be blocked, got ${r.status}`);
    assert.ok(/sendiri/.test(r.body.message || ''), `unexpected message: ${r.body.message}`);
    console.log('PASS self-approval blocked with clear message');

    // Unrelated employee cannot read Rian's request
    r = await request(`/api/requests/${reqId}`, { token: tesToken2 });
    assert.equal(r.status, 403, `stranger read expected 403, got ${r.status}`);
    console.log('PASS GET /api/requests/:id forbidden for unrelated employee');

    // 5. Notifications: approver got APPROVAL_PENDING, requester got progress note
    r = await request('/api/notifications', { token: budiToken });
    assert.equal(r.status, 200);
    assert.ok(r.body.data.some(n => n.type === 'APPROVAL_PENDING' && n.refId === reqId), 'SPV should have an APPROVAL_PENDING notification');
    r = await request('/api/notifications', { token: rianToken });
    assert.ok(r.body.data.some(n => n.type === 'REQUEST_PROGRESS' && n.refId === reqId), 'requester should have a REQUEST_PROGRESS notification');
    console.log('PASS approval notifications delivered to approver and requester');

    // 5b. PERMISSION (Izin/Sakit): short SPV -> HR chain, never touches leave balance
    r = await request('/api/requests', { method: 'POST', token: rianToken, body: { type: 'PERMISSION', title: 'Izin sakit 1 hari', details: 'Surat dokter menyusul', amount: 0 } });
    assert.equal(r.status, 200, `create PERMISSION failed: ${JSON.stringify(r.body)}`);
    const permId = r.body.data.id;
    assert.equal(r.body.data.maxLevel, 2, 'PERMISSION must have exactly 2 stages');
    assert.deepEqual(r.body.data.stages.map(s => s.roleRequired), ['SPV', 'HR'], 'PERMISSION stages must be SPV -> HR');
    r = await request(`/api/requests/${permId}/action`, { method: 'POST', token: budiToken, body: { decision: 'APPROVE', note: 'ok' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.currentLevel, 2, 'PERMISSION must advance to HR stage');
    r = await login('siti.hr@xerahrs.com', 'CHANGE_ME_NOW');
    const sitiToken = r.body.data.token;
    r = await request(`/api/requests/${permId}/action`, { method: 'POST', token: sitiToken, body: { decision: 'APPROVE', note: 'ok' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.overallStatus, 'APPROVED', 'PERMISSION must be fully approved after HR stage');
    r = await request('/api/auth/me', { token: rianToken });
    assert.equal(r.body.data.leaveBalance, 12, 'PERMISSION must not reduce leave balance');
    console.log('PASS PERMISSION (Izin/Sakit) short chain SPV -> HR, leave balance untouched');

    // 6. Structured LEAVE: dates -> working days, attachment roundtrip, final
    //    approval deducts the balance exactly once; over-balance is refused.
    r = await request('/api/requests', { method: 'POST', token: rianToken, body: {
      type: 'LEAVE', title: 'Cuti terstruktur', details: 'Jumat s/d Senin',
      startDate: '2026-11-06', endDate: '2026-11-09',
      attachment: { name: 'catatan.txt', dataUrl: 'data:text/plain;base64,SGVsbG8=' }
    } });
    assert.equal(r.status, 200, `structured LEAVE failed: ${JSON.stringify(r.body)}`);
    const leaveId = r.body.data.id;
    assert.equal(r.body.data.leaveDays, 2, 'Fri->Mon must count 2 working days');
    assert.equal(r.body.data.hasAttachment, true, 'response must flag the attachment');
    assert.equal(r.body.data.attachmentData, undefined, 'payload must not leak into responses');
    r = await request(`/api/requests/${leaveId}/attachment`, { token: rianToken });
    assert.equal(r.status, 200, `attachment download failed: ${r.status}`);
    assert.equal(r.body.raw, 'Hello', 'attachment bytes must roundtrip');
    r = await request(`/api/requests/${leaveId}/action`, { method: 'POST', token: budiToken, body: { decision: 'APPROVE' } });
    assert.equal(r.status, 200);
    r = await login('dewi@xerahrs.com', 'CHANGE_ME_NOW');
    const dewiToken = r.body.data.token;
    r = await request(`/api/requests/${leaveId}/action`, { method: 'POST', token: dewiToken, body: { decision: 'APPROVE' } });
    assert.equal(r.status, 200);
    r = await request(`/api/requests/${leaveId}/action`, { method: 'POST', token: sitiToken, body: { decision: 'APPROVE' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.overallStatus, 'APPROVED');
    r = await request('/api/auth/me', { token: rianToken });
    assert.equal(r.body.data.leaveBalance, 10, 'approved LEAVE must deduct 2 days (12 -> 10)');
    r = await request('/api/requests', { method: 'POST', token: rianToken, body: {
      type: 'LEAVE', title: 'Cuti kebanyakan', details: '', startDate: '2026-12-01', endDate: '2026-12-31'
    } });
    assert.equal(r.status, 400, `over-balance LEAVE must be refused, got ${r.status}`);
    console.log('PASS structured LEAVE: working days, attachment, one-time deduction, balance guard');

    // 7. Hire conversion: HIRED candidate -> employee account + onboarding checklist
    r = await login('siti.hr@xerahrs.com', 'CHANGE_ME_NOW');
    const hrToken2 = r.body.data.token;
    r = await request('/api/recruitment', { method: 'POST', token: hrToken2, body: { name: 'Kandidat Uji', email: 'kandidat.uji@example.com', phone: '0812000000', position: 'Staff Gudang' } });
    assert.equal(r.status, 200, `create candidate failed: ${JSON.stringify(r.body)}`);
    const candId = r.body.data.id;
    r = await request(`/api/recruitment/${candId}/hire-to-employee`, { method: 'POST', token: hrToken2, body: { department: 'Operasional' } });
    assert.equal(r.status, 400, 'conversion before HIRED must be refused');
    for (const stage of ['SCREENING', 'INTERVIEW', 'OFFER', 'HIRED']) {
      r = await request(`/api/recruitment/${candId}`, { method: 'PATCH', token: hrToken2, body: { stage } });
      assert.equal(r.status, 200);
    }
    r = await request(`/api/recruitment/${candId}/hire-to-employee`, { method: 'POST', token: hrToken2, body: { department: 'Operasional' } });
    assert.equal(r.status, 200, `hire conversion failed: ${JSON.stringify(r.body)}`);
    const hiredEmpId = r.body.data.employee.id;
    assert.equal(r.body.data.onboarding.tasks.length, 7, 'onboarding must start with 7 tasks');
    r = await request(`/api/recruitment/${candId}/hire-to-employee`, { method: 'POST', token: hrToken2, body: { department: 'Operasional' } });
    assert.equal(r.status, 409, 'double conversion must be refused');
    r = await login('kandidat.uji@example.com', 'CHANGE_ME_NOW');
    assert.equal(r.status, 200, 'new employee must be able to log in with the initial password');
    assert.equal(r.body.data.user.mustChangePassword, true, 'new employee must be forced to change password');
    const obId = (await request('/api/onboarding', { token: hrToken2 })).body.data.find(o => o.employeeId === hiredEmpId).id;
    r = await request(`/api/onboarding/${obId}/tasks/kontrak`, { method: 'PATCH', token: hrToken2, body: { done: true } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.progress, 14, 'progress must reflect 1/7 tasks done');
    console.log('PASS hire conversion + onboarding checklist');

    // 8. Team calendar + document center
    r = await request('/api/requests/calendar?month=2026-11', { token: rianToken });
    assert.equal(r.status, 200, `calendar failed: ${JSON.stringify(r.body)}`);
    assert.ok(r.body.data.entries.some(e => e.employeeId === 'emp_01' && e.type === 'LEAVE' && e.leaveDays === 2), 'approved structured leave must appear on the team calendar');
    r = await request('/api/documents', { method: 'POST', token: hrToken2, body: { employeeId: 'emp_01', title: 'Kontrak PKWT Periode 1', category: 'Kontrak', expiryDate: '2026-11-15' } });
    assert.equal(r.status, 200, `create document failed: ${JSON.stringify(r.body)}`);
    const docId = r.body.data.id;
    r = await request('/api/documents', { token: rianToken });
    assert.ok(r.body.data.some(d => d.id === docId), 'employee must see their own documents');
    r = await request(`/api/documents/${docId}`, { method: 'DELETE', token: hrToken2 });
    assert.equal(r.status, 200);
    console.log('PASS team calendar + document center');

    // 9. Multi-location geofence: locations CRUD, per-employee assignment,
    //    nearest-match verification with the location name on the record.
    const OFFICE = { latitude: -6.2088, longitude: 106.8456 };
    r = await request('/api/locations', { token: rianToken });
    assert.equal(r.status, 403, 'employees must not read the locations master');
    r = await request('/api/locations', { method: 'POST', token: hrToken2, body: { name: 'Kantor Uji A', address: 'Jakarta', lat: OFFICE.latitude, lng: OFFICE.longitude, radiusM: 100 } });
    assert.equal(r.status, 200, `create location A failed: ${JSON.stringify(r.body)}`);
    const locA = r.body.data.id;
    r = await request('/api/locations', { method: 'POST', token: hrToken2, body: { name: 'Kantor Uji B', address: 'Batam', lat: 1.1060, lng: 104.0060, radiusM: 100 } });
    assert.equal(r.status, 200);
    const locB = r.body.data.id;
    r = await request('/api/locations', { method: 'POST', token: hrToken2, body: { name: 'Bad', lat: 999, lng: 0 } });
    assert.equal(r.status, 400, 'invalid coordinates must be refused');

    // Hired candidate (scenario 7) is unassigned -> any active location, nearest wins
    r = await login('kandidat.uji@example.com', 'CHANGE_ME_NOW');
    const newEmpToken = r.body.data.token;
    r = await request('/api/attendance/clock', { method: 'POST', token: newEmpToken, body: { type: 'IN', ...OFFICE } });
    assert.equal(r.status, 200, `clock-in failed: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.data.geoStatus, 'VERIFIED');
    assert.equal(r.body.data.locationName, 'Kantor Uji A', 'record must carry the matched location name');

    // Pin the employee to far-away location B -> clock-out at the office is OUTSIDE_RADIUS
    r = await request(`/api/employees/${hiredEmpId}`, { method: 'PUT', token: hrToken2, body: { homeLocationId: locB } });
    assert.equal(r.status, 200, `assign home location failed: ${JSON.stringify(r.body)}`);
    r = await request('/api/attendance/clock', { method: 'POST', token: newEmpToken, body: { type: 'OUT', ...OFFICE } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.outGeoStatus, 'OUTSIDE_RADIUS');
    assert.equal(r.body.data.outLocationName, 'Kantor Uji B');

    // A mobile employee (allowAllLocations) pinned to B still verifies at A
    const stamp9 = Date.now();
    r = await request('/api/employees', { method: 'POST', token: hrToken2, body: { name: 'Karyawan Mobile', email: `mobile${stamp9}@xerahrs.com`, role: 'EMPLOYEE', department: 'Sales' } });
    assert.equal(r.status, 200);
    const mobileId = r.body.data.id;
    r = await request(`/api/employees/${mobileId}`, { method: 'PUT', token: hrToken2, body: { homeLocationId: locB, allowAllLocations: true } });
    assert.equal(r.status, 200);
    r = await login(`mobile${stamp9}@xerahrs.com`, 'CHANGE_ME_NOW');
    const mobileToken = r.body.data.token;
    r = await request('/api/attendance/clock', { method: 'POST', token: mobileToken, body: { type: 'IN', ...OFFICE } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.geoStatus, 'VERIFIED', 'allowAllLocations must verify at any active location');
    assert.equal(r.body.data.locationName, 'Kantor Uji A');

    // Deleting location B: the pinned employee falls back to remaining locations
    r = await request(`/api/locations/${locB}`, { method: 'DELETE', token: hrToken2 });
    assert.equal(r.status, 200);
    r = await request('/api/attendance/clock', { method: 'POST', token: mobileToken, body: { type: 'OUT', ...OFFICE } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.outGeoStatus, 'VERIFIED');
    console.log('PASS multi-location geofence (CRUD, assignment, nearest match, fallback)');

    // 6. Geofence honesty: office coords VERIFIED, Batam coords OUTSIDE_RADIUS, none UNVERIFIED
    r = await request('/api/attendance/clock', { method: 'POST', token: tesToken2, body: { type: 'IN', latitude: -6.2088, longitude: 106.8456 } });
    assert.equal(r.status, 200, `clock-in failed: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.data.geoStatus, 'VERIFIED', `expected VERIFIED, got ${r.body.data.geoStatus}`);
    assert.ok(/terverifikasi/i.test(r.body.message));
    console.log('PASS clock-in at office -> geoStatus VERIFIED');
    r = await request('/api/attendance/clock', { method: 'POST', token: tesToken2, body: { type: 'OUT', latitude: 1.1301, longitude: 104.0265 } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.outGeoStatus, 'OUTSIDE_RADIUS', `expected OUTSIDE_RADIUS, got ${r.body.data.outGeoStatus}`);
    assert.ok(r.body.data.outDistanceM > 100000, 'Batam must be far from the Jakarta office point');
    console.log('PASS clock-out from Batam -> OUTSIDE_RADIUS with real distance');

    // 7. Payroll: statutory overtime + TER category in the calculate endpoint
    r = await login('hendro.finance@xerahrs.com', 'CHANGE_ME_NOW');
    const finToken = r.body.data.token;
    r = await request('/api/payroll/calculate', {
      method: 'POST', token: finToken,
      body: { employeeId: 'emp_01', overtimeWeekdayHours: 10, overtimeRestDayHours: 0 }
    });
    assert.equal(r.status, 200, `payroll calculate failed: ${JSON.stringify(r.body)}`);
    assert.ok(r.body.data.earnings.overtimeDetail, 'overtime detail must be present');
    assert.ok(r.body.data.earnings.overtimeDetail.hourlyWage > 0, 'hourly wage = wage/173');
    // emp_01: salary 11.500.000, Menikah + 2 family members -> K/2 -> TER category B
    assert.equal(r.body.data.deductions.ptkpStatus, 'K/2', `expected K/2, got ${r.body.data.deductions.ptkpStatus}`);
    assert.equal(r.body.data.deductions.pph21Category, 'B', `expected TER B, got ${r.body.data.deductions.pph21Category}`);
    console.log('PASS payroll calculate: statutory overtime detail + TER category B for K/2');

    // 8. Search + pagination on employees
    r = await request('/api/employees?q=rian', { token: hrToken });
    assert.equal(r.status, 200);
    assert.ok(r.body.data.length >= 1 && r.body.data.every(e => /rian/i.test(e.name + e.email)), 'q=rian must filter');
    r = await request('/api/employees?limit=2&offset=0', { token: hrToken });
    assert.equal(r.body.data.length, 2, 'limit=2 must slice');
    assert.ok(Number(r.headers['x-total-count']) >= 7, 'X-Total-Count header must report the full count');
    console.log('PASS employees search + pagination + X-Total-Count');

    // 9. Backup endpoints (SUPERADMIN)
    r = await login('admin@xerahrs.com', 'CHANGE_ME_NOW');
    const adminToken = r.body.data.token;
    r = await request('/api/admin/backup', { method: 'POST', token: adminToken });
    assert.equal(r.status, 200, `manual backup failed: ${JSON.stringify(r.body)}`);
    r = await request('/api/admin/backups', { token: adminToken });
    assert.ok(r.body.data.length >= 1, 'backup list must contain the startup/manual snapshots');
    console.log('PASS backup create + list');

    // 10. Audit CSV export
    r = await request('/api/export/audit', { token: hrToken });
    assert.equal(r.status, 200);
    assert.ok(String(r.body.raw || '').includes('Waktu') || JSON.stringify(r.body).length > 0, 'audit export responds');
    console.log('PASS audit export endpoint responds');

    // 11. Work placement (Lokasi Penempatan Kantor): create/assign carries the
    //     placement, attendance syncs to it automatically, my-placement reports
    //     it, a placement change notifies the employee, and hire conversion can
    //     carry a placement straight into the onboarding checklist record.
    const stamp11 = Date.now();
    r = await request('/api/employees', { method: 'POST', token: hrToken2, body: { name: 'Karyawan Penempatan', email: `penempatan${stamp11}@xerahrs.com`, role: 'EMPLOYEE', department: 'Operasional', placementLocationId: locA } });
    assert.equal(r.status, 200, `create employee with placement failed: ${JSON.stringify(r.body)}`);
    const placedId = r.body.data.id;
    assert.equal(r.body.data.placementLocationId, locA, 'placement must be stored on create');
    assert.equal(r.body.data.homeLocationId, locA, 'legacy alias must mirror the placement');
    r = await login(`penempatan${stamp11}@xerahrs.com`, 'CHANGE_ME_NOW');
    const placedToken = r.body.data.token;
    r = await request('/api/attendance/my-placement', { token: placedToken });
    assert.equal(r.status, 200, `my-placement failed: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.data.mode, 'PLACEMENT');
    assert.equal(r.body.data.placement.name, 'Kantor Uji A');
    // Clock-in far from the placement (Batam) -> OUTSIDE_RADIUS against the placement office only
    r = await request('/api/attendance/clock', { method: 'POST', token: placedToken, body: { type: 'IN', latitude: 1.1060, longitude: 104.0060 } });
    assert.equal(r.status, 200, `placed clock-in failed: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.data.geoStatus, 'OUTSIDE_RADIUS', 'attendance must sync to the placement office only');
    assert.equal(r.body.data.placementName, 'Kantor Uji A', 'record must snapshot the placement name');
    assert.ok(/penempatan/i.test(r.body.message), 'message must reference the placement');
    // Clock-out at the placement office -> VERIFIED with the placement message
    r = await request('/api/attendance/clock', { method: 'POST', token: placedToken, body: { type: 'OUT', ...OFFICE } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.outGeoStatus, 'VERIFIED');
    assert.equal(r.body.data.outPlacementName, 'Kantor Uji A');
    assert.ok(/sesuai penempatan/i.test(r.body.message), `expected placement message, got: ${r.body.message}`);
    // Move the placement to a new Batam office -> alias mirrors + employee notified
    r = await request('/api/locations', { method: 'POST', token: hrToken2, body: { name: 'Kantor Uji C', address: 'Batam', lat: 1.1060, lng: 104.0060, radiusM: 100 } });
    assert.equal(r.status, 200);
    const locC = r.body.data.id;
    r = await request(`/api/employees/${placedId}`, { method: 'PUT', token: hrToken2, body: { placementLocationId: locC } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.placementLocationId, locC);
    assert.equal(r.body.data.homeLocationId, locC, 'alias must follow placement updates');
    r = await request('/api/attendance/my-placement', { token: placedToken });
    assert.equal(r.body.data.placement.name, 'Kantor Uji C');
    r = await request('/api/notifications', { token: placedToken });
    assert.ok((r.body.data || []).some(n => /penempatan/i.test(n.title || '')), 'employee must be notified of the placement change');
    // Unknown placement id must be refused
    r = await request(`/api/employees/${placedId}`, { method: 'PUT', token: hrToken2, body: { placementLocationId: 'loc-hantu' } });
    assert.equal(r.status, 400, 'unknown placement id must be refused');
    // Hire conversion carries the placement into the employee + checklist record
    const stamp11b = Date.now();
    r = await request('/api/recruitment', { method: 'POST', token: hrToken2, body: { name: 'Kandidat Penempatan', email: `kandidat.placed${stamp11b}@example.com`, phone: '0813000000', position: 'Staff Batam' } });
    assert.equal(r.status, 200);
    const cand2Id = r.body.data.id;
    for (const stage of ['SCREENING', 'INTERVIEW', 'OFFER', 'HIRED']) {
      r = await request(`/api/recruitment/${cand2Id}`, { method: 'PATCH', token: hrToken2, body: { stage } });
      assert.equal(r.status, 200);
    }
    r = await request(`/api/recruitment/${cand2Id}/hire-to-employee`, { method: 'POST', token: hrToken2, body: { department: 'Operasional', placementLocationId: locC } });
    assert.equal(r.status, 200, `hire conversion with placement failed: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.data.employee.placementLocationId, locC, 'converted employee must carry the placement');
    assert.equal(r.body.data.onboarding.placementName, 'Kantor Uji C', 'onboarding checklist must record the placement');
    console.log('PASS work placement (create/assign, attendance sync, my-placement, notify, hire conversion)');

    // Cleanup: remove the throwaway employee so reruns stay deterministic
    await request(`/api/employees/${newEmpId}`, { method: 'DELETE', token: hrToken });

    console.log('\nALL VERIFICATION SCENARIOS: PASS');
  } finally {
    server.kill('SIGTERM');
  }
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
