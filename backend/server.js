// Main API Server for XeraHR using native SeraApp and SeraDB
// --- Konfigurasi .env (WAJIB paling atas, sebelum modul lain membaca process.env) ---
// File .env tinggal di root aplikasi (satu tingkat di atas backend/), tidak ikut
// ter-deploy (deploy hanya menyinkronkan backend/, frontend/, android-web/) dan
// tidak boleh dibagikan. Variabel yang sudah diset di environment asli (PM2,
// systemd, shell) selalu menang dan tidak ditimpa isi .env.
(function loadDotEnv() {
  try {
    const fsBoot = require('fs');
    const pathBoot = require('path');
    const envPath = pathBoot.join(__dirname, '..', '.env');
    if (!fsBoot.existsSync(envPath)) return;
    let count = 0;
    for (const rawLine of fsBoot.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if (process.env[key] !== undefined) continue;
      let value = line.slice(eq + 1).trim();
      if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) value = value.slice(1, -1);
      process.env[key] = value;
      count++;
    }
    if (count) console.log(`[Env] ${count} variabel dimuat dari .env`);
  } catch (e) { console.warn('[Env] Gagal membaca .env:', e.message); }
})();

const path = require('path');
const SeraApp = require('./sera_core');
const { createRoutedDb } = require('./sera_db');
const ApprovalEngine = require('./approval_engine');
const payrollCalc = require('./payroll_calc');
const officialExports = require('./exports_official');
const payrollJournal = require('./payroll_journal');
const fs = require('fs');

const app = new SeraApp();
// Database ganda: data asli di ../data, database khusus demo di ../data-demo.
// Semua db.* di dalam satu request otomatis mengarah ke database sesuai sesi
// (lihat request_context + setContextResolver di bawah). Di luar request -> real.
const db = createRoutedDb(path.join(__dirname, '../data'), path.join(__dirname, '../data-demo'));
const approvalEngine = new ApprovalEngine(db);
const portal = require('./portal');
const ga = require('./ga');
const contracts = require('./contracts');
const interview = require('./interview');
const performance = require('./performance');
const expiry = require('./expiry');
const signing = require('./signing');
const fingerprint = require('./fingerprint');
const { parseXlsx } = require('./xlsx');
const bankfile = require('./bankfile');
const psikotes = require('./psikotes');
const ipGeo = require('./ip_geo');

const crypto = require('crypto');
const http = require('http');
const net = require('net');
const tls = require('tls');
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const sessions = new Map();
// Resolver konteks database: sesi bertanda demo -> database demo, sisanya real.
// Sesi kedaluwarsa / tanpa token -> real (login & halaman publik memakai DB asli).
app.setContextResolver((req) => {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const session = sessions.get(token);
  if (!session || session.expiresAt <= Date.now()) return 'real';
  return session.demo ? 'demo' : 'real';
});
const loginFailures = new Map();
const securityEvents = [];
const demoSecurityEvents = [];
// Sama seperti audit: event keamanan dipisah per database.
function securityStore() {
  return requestContext.getStore() === 'demo' ? demoSecurityEvents : securityEvents;
}
const requestContext = require('./request_context');
const auditFile = path.join(__dirname, '../data/audit_log.ndjson');
const demoAuditFile = path.join(__dirname, '../data-demo/audit_log.ndjson');
function loadAuditFile(file) {
  try {
    return require('fs').readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).reverse();
  } catch (_) { return []; }
}
let auditEvents = loadAuditFile(auditFile);
let demoAuditEvents = loadAuditFile(demoAuditFile);
// Audit dipisah per database: user demo hanya membaca & menulis audit demo,
// sehingga nama/aktivitas user asli tidak pernah bocor ke tampilan demo.
// (Event login — sebelum sesi terbentuk — selalu tercatat di audit real.)
function auditStore() {
  return requestContext.getStore() === 'demo'
    ? { events: demoAuditEvents, file: demoAuditFile }
    : { events: auditEvents, file: auditFile };
}
// IP asli pengunjung: aplikasi berjalan di belakang Nginx (proxy lokal),
// jadi socket selalu terbaca 127.0.0.1. Nginx meneruskan IP asli lewat
// X-Forwarded-For / X-Real-IP — pakai itu lebih dulu (perintah user 29 Okt
// 2026: audit log jangan terbaca localhost).
function clientIp(req) {
  const h = (req && req.headers) || {};
  const xff = String(h['x-forwarded-for'] || '').split(',')[0].trim();
  let ip = xff || String(h['x-real-ip'] || '').trim() || (req && req.socket && req.socket.remoteAddress) || 'unknown';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}
function recordAuditEvent(req, action, resource, resourceId = '', details = {}) {
  const ip = clientIp(req);
  // Lokasi akses (IP lookup, perintah user 29 Okt 2026): pakai cache bila ada,
  // panaskan lookup di latar bila belum — endpoint baca ikut memperkaya dari
  // cache yang sama, jadi event lama pun tampil lokasinya.
  const geo = ipGeo.cachedGeo(ip);
  if (!geo) ipGeo.warm(ip);
  const event = {
    id: crypto.randomBytes(8).toString('hex'), action, resource, resourceId, details,
    actorId: req.user?.id || null, actorName: req.user?.name || 'anonymous',
    actorRole: req.user?.role || null, ip,
    ...(geo ? { geo, location: ipGeo.geoLabel(geo) } : {}),
    createdAt: new Date().toISOString()
  };
  const store = auditStore();
  store.events.unshift(event);
  if (store.events.length > 10000) store.events.pop();
  require('fs').appendFileSync(store.file, JSON.stringify(event) + '\n', 'utf8');
}
function recordSecurityEvent(req, action, target = '', details = {}) {
  const store = securityStore();
  const ip = clientIp(req);
  const geo = ipGeo.cachedGeo(ip);
  if (!geo) ipGeo.warm(ip);
  store.unshift({
    id: crypto.randomBytes(8).toString('hex'),
    action, target, details,
    actorId: req.user?.id || null,
    actorName: req.user?.name || 'anonymous',
    ip,
    ...(geo ? { geo, location: ipGeo.geoLabel(geo) } : {}),
    createdAt: new Date().toISOString()
  });
  if (store.length > 5000) store.pop();
}
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
function checkLoginLimit(key) {
  const now = Date.now();
  const item = loginFailures.get(key);
  if (!item || item.resetAt <= now) { loginFailures.set(key, { count: 0, resetAt: now + LOGIN_WINDOW_MS }); return true; }
  return item.count < LOGIN_MAX_FAILURES;
}
function recordLoginFailure(key) {
  const item = loginFailures.get(key) || { count: 0, resetAt: Date.now() + LOGIN_WINDOW_MS };
  item.count += 1;
  loginFailures.set(key, item);
}
// Ember kegagalan login GLOBAL per IP (Fase 2-3, M6): ember per IP+email di
// atas bisa dihindari password spraying (sedikit percobaan untuk banyak akun
// berbeda dari satu IP). Ember ini menghitung SEMUA kegagalan login dari satu
// IP lintas akun: maks 50 kegagalan per jam per IP, sesudah itu IP itu
// diblokir sementara dari endpoint login (HRIS + portal pelamar).
const LOGIN_IP_WINDOW_MS = 60 * 60 * 1000;
const LOGIN_IP_MAX_FAILURES = 50;
const loginFailuresByIp = new Map();
function checkGlobalLoginLimit(ip) {
  const now = Date.now();
  const item = loginFailuresByIp.get(String(ip || 'unknown'));
  if (!item || item.resetAt <= now) return true;
  return item.count < LOGIN_IP_MAX_FAILURES;
}
function recordGlobalLoginFailure(ip) {
  const k = String(ip || 'unknown');
  const now = Date.now();
  const item = loginFailuresByIp.get(k);
  if (!item || item.resetAt <= now) { loginFailuresByIp.set(k, { count: 1, resetAt: now + LOGIN_IP_WINDOW_MS }); return; }
  item.count += 1;
  loginFailuresByIp.set(k, item);
}

// Kata sandi awal acak per akun (menggantikan default global 12345678 yang lama:
// siapa pun yang tahu default itu bisa membajak akun baru sebelum pemiliknya login
// pertama, karena gerbang wajib-ganti justru membiarkan pembajak memilih kata sandi
// baru). Alphabet tanpa karakter ambigu (0/O, 1/l/I) agar mudah dibaca & diketik.
// Kata sandi awal HANYA dikembalikan sekali di respons create/reset/hire untuk HR;
// tidak pernah disimpan plaintext dan tidak pernah dikirim lewat notifikasi in-app.
const INITIAL_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
function generateInitialPassword(length = 12) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += INITIAL_PASSWORD_ALPHABET[bytes[i] % INITIAL_PASSWORD_ALPHABET.length];
  return out;
}
const ROLE_SET = new Set(['EMPLOYEE', 'SPV', 'MANAGER', 'HR', 'FINANCE', 'SUPERADMIN']);
const PUBLIC_ROUTES = new Set(['/api/auth/login', '/api/health', '/api/version', '/api/public/company-profile',
  // 2FA langkah kedua (A7): tanpa Bearer token — token challenge acak di body
  // adalah otorisasinya (baris 1455 akan memaksa requireAuth bila tak terdaftar).
  '/api/auth/2fa/challenge', '/api/auth/2fa/recover',
  // Lupa kata sandi mandiri (tahap 2, 30 Okt 2026): request/verify diotorisasi
  // oleh kecocokan NIK+email dan kode acak 6 digit; confirm oleh token acak
  // sekali pakai di body — pola yang sama dengan challenge 2FA di atas.
  '/api/auth/password-reset/request', '/api/auth/password-reset/verify', '/api/auth/password-reset/confirm']);
// Rute portal (/api/portal/*) mengatur auth-nya sendiri per rute: publik,
// sesi pelamar, atau karyawan HRIS (admin). Karena itu prefiks ini lolos dari
// requireAuth global di bawah — tiap rute portal WAJIB memasang middleware
// auth-nya sendiri.
const PUBLIC_PREFIXES = ['/api/portal/'];

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return `${salt}:${crypto.scryptSync(String(password), salt, 64).toString('hex')}`;
}
function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hex] = stored.split(':');
  const actual = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hex, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}
// Hash boneka untuk menyamakan waktu respons login: tanpa ini, email yang
// tidak terdaftar menjawab jauh lebih cepat (tanpa scrypt) daripada email
// yang terdaftar dengan kata sandi salah — celah enumerasi akun via timing.
const LOGIN_DUMMY_HASH = hashPassword('xera-dummy-timing-password-do-not-use');
function currentUser(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const session = sessions.get(token);
  if (!session || session.expiresAt <= Date.now()) { sessions.delete(token); return null; }
  if (session.kind === 'portal' || session.kind === 'applicant') return null; // Sesi portal/pelamar bukan karyawan HRIS (P3: token pelamar tidak boleh membuka endpoint HRIS).
  // Pencarian eksplisit di database sesi itu — user demo TIDAK PERNAH dibaca dari DB asli.
  const store = session.demo ? db.demo : db.real;
  const user = store.findById('employees', session.userId);
  return user ? { ...user, sessionToken: token } : null;
}
function requireAuth(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.error('Unauthorized', 401);
  req.user = user;
  // Gerbang wajib-ganti kata sandi DI SERVER (bukan hanya di UI): akun yang
  // masih memakai kata sandi awal TIDAK BOLEH memakai API apa pun kecuali
  // ganti kata sandi, logout, dan cek profil — kalau tidak, siapa pun yang
  // memegang kata sandi awal bisa mem-bypass layar ganti-kata-sandi di UI
  // dengan memanggil API langsung memakai token. Akun demo tidak kena
  // gerbang ini (mustChangePassword=false + passwordChangedAt terisi).
  const mustChange = user.mustChangePassword === true || !user.passwordChangedAt;
  const exempt = (req.method === 'POST' && req.pathname === '/api/auth/change-password') ||
    (req.method === 'POST' && req.pathname === '/api/auth/logout') ||
    (req.method === 'GET' && req.pathname === '/api/auth/me');
  if (mustChange && !exempt) {
    return res.error('Anda wajib mengganti kata sandi terlebih dahulu.', 403, { mustChangePassword: true });
  }
  return next();
}
function requireRoles(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) return res.error('Forbidden', 403);
    return next();
  };
}
function validateFiniteNonNegative(value, label) {
  if (value === undefined || value === null || value === '') return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${label} tidak valid`);
  return n;
}
function safeUser(user) {
  // Secret 2FA + hash kode pemulihan TIDAK PERNAH keluar ke klien (A7) —
  // satu titik strip ini menutupi login, daftar karyawan, dan profil.
  // totpEnabled (boolean) sengaja dipertahankan agar UI tahu statusnya.
  // Hash PIN slip (A8) juga tidak pernah keluar; sebagai gantinya klien
  // menerima boolean hasSlipPin (berguna untuk tombol reset admin).
  const { password, passwordHash, sessionToken, totpSecret, totpPendingSecret, totpRecoveryHashes, totpLastStep, slipPinHash, ...safe } = user;
  safe.hasSlipPin = !!slipPinHash;
  return safe;
}
function publicEmployee(user) {
  const safe = safeUser(user);
  delete safe.nikKtp; delete safe.addressKtp; delete safe.addressDomisili;
  delete safe.bankAccountNumber; delete safe.bankAccountHolder; delete safe.npwp;
  delete safe.bpjsTkNumber; delete safe.bpjsKesNumber; delete safe.emergencyContactPhone;
  return safe;
}
function isSelfOrPrivileged(req, employeeId) {
  return req.user && (req.user.id === employeeId || ['HR', 'FINANCE', 'SUPERADMIN'].includes(req.user.role));
}

// Tim yang boleh dilihat/dikelola SPV/MANAGER: satu departemen ATAU karyawan
// yang atasannya langsung adalah user itu. HR/FINANCE/SUPERADMIN tidak dibatasi
// (mengembalikan null = tanpa batas). Dipakai untuk membatasi daftar yang
// sebelumnya terbuka untuk semua SPV/MANAGER (absensi, KPI, OKR, PIP).
function teamEmployeeIdsFor(user) {
  if (!user || !['SPV', 'MANAGER'].includes(user.role)) return null;
  const ids = new Set([user.id]);
  for (const e of db.find('employees')) {
    if (user.department && e.department && e.department === user.department) ids.add(e.id);
    if (e.supervisorId === user.id) ids.add(e.id);
  }
  return ids;
}
function teamGateAllows(user, employeeId) {
  const team = teamEmployeeIdsFor(user);
  return team === null || team.has(employeeId);
}

// --- Data privacy: server-side masking of sensitive identifiers ---
// Roles at HR level and above see full identifiers; everyone below sees them
// masked to the last 4 characters (UU PDP "data minimization" posture).
function maskId(value) {
  const digits = String(value || '').replace(/[^0-9A-Za-z]/g, '');
  if (!digits) return '-';
  return '••••' + digits.slice(-4);
}
function maskedPublicEmployee(user) {
  const safe = safeUser(user);
  safe.nikKtp = maskId(safe.nikKtp);
  safe.bankAccountNumber = maskId(safe.bankAccountNumber);
  safe.npwp = maskId(safe.npwp);
  safe.bpjsTkNumber = maskId(safe.bpjsTkNumber);
  safe.bpjsKesNumber = maskId(safe.bpjsKesNumber);
  delete safe.addressKtp;
  delete safe.addressDomisili;
  delete safe.emergencyContactPhone;
  return safe;
}
function employeeForViewer(user, viewerRole) {
  // HR/FINANCE/SUPERADMIN see the full record (minus credentials); everyone
  // below gets server-side masked identifiers.
  return ['HR', 'FINANCE', 'SUPERADMIN'].includes(viewerRole) ? safeUser(user) : maskedPublicEmployee(user);
}
// Every CSV export in the system must log an entry here (audit trail of
// who exported whose data, when).
function recordDataExport(req, kind, detail = {}) {
  db.insert('data_exports', {
    actorId: req.user?.id || null,
    actorName: req.user?.name || 'anonymous',
    actorRole: req.user?.role || null,
    kind,
    detail
  });
}

// --- Local time helpers (Asia/Jakarta) ---
// Attendance dates and payroll periods must follow the office's local calendar,
// not UTC. Intl with an explicit timeZone is used so this stays correct on any host.
function jakartaParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map(part => [part.type, part.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}:${p.second}`,
    month: `${p.year}-${p.month}`
  };
}

// --- Office geofence configuration (override via environment variables) ---
const OFFICE_GEO = {
  lat: Number(process.env.OFFICE_LAT || -6.2088),
  lng: Number(process.env.OFFICE_LNG || 106.8456),
  radiusM: Number(process.env.OFFICE_RADIUS_M || 100),
  label: process.env.OFFICE_LABEL || 'Kantor Pusat Jakarta'
};
function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

// --- Multi-location geofence -------------------------------------------------
// Locations live in the `locations` collection and are managed from the
// Attendance Control menu. When the collection is empty, the legacy single
// office from the environment acts as one pseudo-location, so existing
// deployments keep working unchanged.
// --- Work placement (Lokasi Penempatan Kantor) ------------------------------
// Every employee can carry ONE placement location (placementLocationId): the
// office they are assigned to. Attendance validation then syncs automatically
// to that office — an employee placed in Jakarta is verified against the
// Jakarta point only, never against another office. homeLocationId is the
// legacy name of the same assignment; both fields are kept in sync so older
// records and clients keep working.
function placementIdOf(employee) {
  if (!employee) return null;
  return employee.placementLocationId || employee.homeLocationId || null;
}
function placementLocationOf(employee) {
  const id = placementIdOf(employee);
  if (!id) return null;
  return db.findById('locations', id) || null;
}

// --- Org hierarchy: supervisorId points at the direct supervisor's employee id ---
function supervisorOf(employee) {
  if (!employee || !employee.supervisorId) return null;
  return db.findById('employees', employee.supervisorId) || null;
}
function supervisorChain(employee, maxDepth = 20) {
  const chain = [];
  const seen = new Set([String(employee.id)]);
  let cur = supervisorOf(employee);
  while (cur && chain.length < maxDepth) {
    if (seen.has(String(cur.id))) break; // corrupted data: stop instead of looping
    chain.push(cur);
    seen.add(String(cur.id));
    cur = supervisorOf(cur);
  }
  return chain;
}
// Validate a new supervisorId for employeeId. Returns the supervisor record or
// null (clearing). Throws on unknown id, self-assignment, or hierarchy cycles.
function validateSupervisor(employeeId, supervisorId) {
  if (!supervisorId) return null;
  const sup = db.findById('employees', supervisorId);
  if (!sup) throw new Error('Atasan tidak ditemukan.');
  if (String(sup.id) === String(employeeId)) throw new Error('Karyawan tidak dapat menjadi atasan bagi dirinya sendiri.');
  const visited = new Set();
  let cur = sup;
  while (cur && cur.supervisorId && visited.size < 50) {
    if (String(cur.supervisorId) === String(employeeId)) {
      throw new Error('Penetapan atasan ini akan menciptakan siklus hierarki (bawahan menjadi atasan bagi atasannya).');
    }
    if (visited.has(String(cur.id))) break;
    visited.add(String(cur.id));
    cur = db.findById('employees', cur.supervisorId);
  }
  return sup;
}

function allowedLocationsFor(employee, fallbackRadiusM) {
  const active = db.find('locations', l => l.isActive !== false);
  if (!active.length) {
    return [{ id: 'env-office', name: OFFICE_GEO.label, address: '', lat: OFFICE_GEO.lat, lng: OFFICE_GEO.lng, radiusM: fallbackRadiusM || OFFICE_GEO.radiusM, isActive: true }];
  }
  if (employee && employee.allowAllLocations) return active;
  const placementId = placementIdOf(employee);
  if (placementId) {
    const home = active.find(l => l.id === placementId);
    if (home) return [home];
  }
  return active;
}

function evaluateGeofence(employee, latitude, longitude, fallbackRadiusM) {
  const locations = allowedLocationsFor(employee, fallbackRadiusM);
  let nearest = null;
  for (const loc of locations) {
    const d = haversineMeters(latitude, longitude, Number(loc.lat), Number(loc.lng));
    if (!nearest || d < nearest.distanceM) nearest = { location: loc, distanceM: d };
  }
  if (!nearest) return { geoStatus: 'UNVERIFIED', distanceM: null, locationId: null, locationName: null, radiusM: null };
  const radiusM = Number(nearest.location.radiusM) || fallbackRadiusM || 100;
  return {
    geoStatus: nearest.distanceM <= radiusM ? 'VERIFIED' : 'OUTSIDE_RADIUS',
    distanceM: nearest.distanceM,
    locationId: nearest.location.id,
    locationName: nearest.location.name,
    radiusM
  };
}

// ==================== PENGATURAN ABSENSI + TUGAS LUAR KOTA ====================
// Settings record (collection 'settings', id 'attendance-settings', routed per
// context: demo users get demo settings, real users get real settings).
// Defaults are LENIENT (behavior unchanged) until HR enables them — safe rollout.
function attendanceSettings() {
  const cfg = db.findOne('settings', s => s.id === 'attendance-settings') || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    faceRequired: cfg.faceRequired === true,
    faceMatchRequired: cfg.faceMatchRequired === true,
    faceMatchThreshold: num(cfg.faceMatchThreshold, 0.6, 0.3, 0.9),
    maxDistanceM: Math.round(num(cfg.maxDistanceM, 100, 10, 5000)),
    outsideRadiusMode: cfg.outsideRadiusMode === 'block' ? 'block' : 'flag',
    outOfTownEnabled: cfg.outOfTownEnabled !== false,
    visitPlanEnforced: cfg.visitPlanEnforced === true
  };
}
// Approved out-of-town assignment covering a date (YYYY-MM-DD), or null.
function activeOutOfTown(employeeId, dateStr) {
  return db.findOne('out_of_town', a =>
    a.employeeId === employeeId && a.status === 'APPROVED' &&
    a.startDate <= dateStr && dateStr <= a.endDate) || null;
}
// Face verdict validation: returns an error message string, or null when OK.
// Server enforces missing/failed verdicts; a forged "passed" verdict from a
// modified client is the documented limitation (photos + verdicts stay auditable).
function faceVerdictError(faceCheck, settings) {
  if (!settings.faceRequired && !settings.faceMatchRequired) return null;
  if (!faceCheck || typeof faceCheck !== 'object') return 'Verifikasi wajah diperlukan — ambil ulang foto selfie di aplikasi terbaru.';
  if (settings.faceRequired) {
    if (faceCheck.faceDetected !== true) {
      if (faceCheck.reason === 'no-camera-capture') return 'Verifikasi wajah gagal: foto tidak diambil dari kamera. Aktifkan kamera dan ambil selfie ulang.';
      if (faceCheck.reason === 'multiple-faces') return 'Verifikasi wajah gagal: lebih dari satu wajah terdeteksi. Pastikan hanya wajah Anda yang terlihat.';
      return 'Verifikasi wajah gagal: wajah tidak terdeteksi. Pastikan wajah terlihat jelas dan pencahayaan cukup.';
    }
    if (Number(faceCheck.faceCount) !== 1) return 'Verifikasi wajah gagal: pastikan hanya satu wajah yang terlihat di foto.';
  }
  if (settings.faceMatchRequired && faceCheck.faceMatched !== true) {
    if (faceCheck.reason === 'not-enrolled') return 'Wajah Anda belum terdaftar — hubungi HR untuk pendaftaran wajah.';
    return 'Verifikasi wajah gagal: wajah tidak cocok dengan foto terdaftar.';
  }
  return null;
}
// Penilaian wajah DI SERVER (Fase 2-3): bila klien mengirim faceDescriptor
// (array 128 angka, format face-api.js yang sama dengan pendaftaran wajah),
// server menghitung sendiri jarak Euclidean ke descriptor referensi milik
// karyawan dan menentukan faceMatched — verdict faceMatched dari klien TIDAK
// lagi dipercaya untuk payload berdescriptor. Ambang memakai
// settings.faceMatchThreshold (bawaan 0.6, sama dengan yang dipakai web).
// Ekstraksi descriptor oleh face-api mensyaratkan tepat satu wajah terdeteksi,
// jadi descriptor yang valid sekaligus menjadi bukti deteksi.
// Bila descriptor tidak dikirim, verdict klien diteruskan apa adanya
// (perilaku lama; keterbatasan terdokumentasi faceVerdictError tetap berlaku).
function validFaceDescriptor(d) {
  return Array.isArray(d) && d.length === 128 && d.every(n => Number.isFinite(Number(n)));
}
function faceDescriptorDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < 128; i++) { const diff = Number(a[i]) - Number(b[i]); sum += diff * diff; }
  return Math.sqrt(sum);
}
function resolveFaceCheck(employeeId, rawFaceCheck, faceDescriptor, settings) {
  const fc = (rawFaceCheck && typeof rawFaceCheck === 'object') ? { ...rawFaceCheck } : {};
  if (!validFaceDescriptor(faceDescriptor)) return fc;
  const emp = db.findById('employees', employeeId);
  const ref = emp && emp.faceDescriptor;
  fc.faceDetected = true;
  fc.faceCount = 1;
  fc.descriptorProvided = true;
  if (!validFaceDescriptor(ref)) {
    fc.faceMatched = false;
    fc.reason = 'not-enrolled';
    fc.serverVerified = true;
    return fc;
  }
  const distance = faceDescriptorDistance(faceDescriptor, ref);
  fc.distance = Math.round(distance * 10000) / 10000;
  fc.faceMatched = distance <= settings.faceMatchThreshold;
  if (!fc.faceMatched) fc.reason = 'mismatch';
  else if (fc.reason === 'mismatch' || fc.reason === 'not-enrolled') delete fc.reason;
  fc.serverVerified = true;
  return fc;
}
// ==================== DETEKSI WAJAH DI SERVER (sidecar YuNet) ====================
// Deteksi wajah tidak boleh bergantung pada ML Kit di HP karyawan: di Poco F3
// user, ML Kit gagal di semua jalur masuk (berkas, bitmap, NV21) pada dua
// generasi plugin, padahal fotonya bagus. Karena itu backend menilai sendiri
// foto presensi lewat layanan deteksi lokal (PM2 "xera-face", YuNet di
// 127.0.0.1:3205) dan hasilnya OTORITATIF untuk faceDetected/faceCount,
// menimpa verdict klien. Pengecualian: bila klien mengirim descriptor
// face-api yang valid, resolveFaceCheck di atas sudah menilainya di server
// (descriptor sekaligus bukti deteksi), jadi sidecar dilewati. Bila sidecar
// tidak terjangkau, verdict klien diteruskan apa adanya (perilaku lama) dan
// flag serverDetect='unavailable' dicatat pada verdict. Pencocokan wajah
// (faceMatched) tidak berubah: tetap dari descriptor klien yang dinilai
// server; deteksi server hanya membuktikan ada tepat satu wajah di foto.
const FACE_SVC_URL = process.env.FACE_SVC_URL || 'http://127.0.0.1:3205';
function detectFaceViaService(photo) {
  return new Promise((resolve) => {
    if (typeof photo !== 'string' || !photo.startsWith('data:image/')) return resolve(null);
    let req;
    try {
      const u = new URL('/detect', FACE_SVC_URL);
      req = http.request({ hostname: u.hostname, port: Number(u.port) || 3205, path: u.pathname, method: 'POST', headers: { 'Content-Type': 'application/json' }, timeout: 6000 }, (resp) => {
        let data = '';
        resp.on('data', (c) => { data += c; if (data.length > 64 * 1024) req.destroy(); });
        resp.on('end', () => {
          try {
            const j = JSON.parse(data);
            if (j && j.ok && Number.isFinite(Number(j.count))) return resolve({ count: Number(j.count), scores: Array.isArray(j.scores) ? j.scores : [], ms: j.ms });
          } catch (_) { /* jatuh ke null */ }
          resolve(null);
        });
      });
    } catch (_) { return resolve(null); }
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.end(JSON.stringify({ image: photo }));
  });
}
async function applyServerFaceDetection(employeeId, rawFaceCheck, faceDescriptor, photo, settings) {
  const fc = resolveFaceCheck(employeeId, rawFaceCheck, faceDescriptor, settings);
  if (fc.descriptorProvided) return fc;
  const det = await detectFaceViaService(photo);
  if (!det) { fc.serverDetect = 'unavailable'; return fc; }
  fc.serverDetect = 'yunet';
  fc.serverVerified = true;
  fc.faceDetected = det.count >= 1;
  fc.faceCount = det.count;
  fc.faceScore = det.scores.length ? det.scores[0] : null;
  if (det.count === 1) {
    if (['detector-error', 'no-face', 'multiple-faces'].includes(fc.reason)) delete fc.reason;
  } else if (det.count === 0) {
    fc.reason = 'no-face';
  } else {
    fc.reason = 'multiple-faces';
  }
  return fc;
}
// Mock location yang dilaporkan klien sendiri (Flutter Geolocator isMocked /
// field mocked): penolakan keras, bukan sekadar penanda — karyawan yang
// memakai lokasi palsu harus mematikan mock-nya, bukan dibiarkan tercatat.
function clientReportsMocked(body) {
  if (!body || typeof body !== 'object') return false;
  return body.isMocked === true || body.mocked === true;
}
const MOCK_LOCATION_MESSAGE = 'Presensi ditolak: lokasi terdeteksi berasal dari lokasi palsu (mock location). Matikan aplikasi lokasi palsu / mock location lalu coba lagi.';

// --- List pagination/search helper: keeps the array response shape, adds X-Total-Count ---
function applyPageQuery(req, res, list) {
  const total = list.length;
  const limit = Math.min(Math.max(Number(req.query.limit) || 0, 0), 1000);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  if (res && typeof res.setHeader === 'function') res.setHeader('X-Total-Count', String(total));
  if (limit > 0 || offset > 0) return list.slice(offset, limit > 0 ? offset + limit : undefined);
  return list;
}

// --- In-app notifications ---
function notifyUser(userId, type, title, body, refId = '') {
  if (!userId) return;
  db.insert('notifications', { userId, type, title, body, refId, isRead: false });
}
// Notifikasi ke seluruh HR/SUPERADMIN aktif (dipakai fitur aset).
function notifyAssetManagers(type, title, body, refId) {
  const managers = db.find('employees', e => ['HR', 'SUPERADMIN'].includes(e.role) && e.active !== false);
  for (const m of managers) notifyUser(m.id, type, title, body, refId || '');
}
function daysBetweenDates(a, b) {
  const da = new Date(a + 'T00:00:00Z').getTime();
  const dbMs = new Date(b + 'T00:00:00Z').getTime();
  if (isNaN(da) || isNaN(dbMs)) return null;
  return Math.round((dbMs - da) / 864e5);
}
// Pengingat perawatan aset terjadwal: jatuh tempo <= 3 hari atau terlambat,
// sekali per jadwal per hari (penanda lastNotifiedOn).
function checkMaintenanceReminders() {
  try {
    const today = jakartaParts().date;
    const items = db.find('asset_maintenance', m => m.status === 'SCHEDULED' && m.dueDate);
    for (const m of items) {
      const days = daysBetweenDates(today, m.dueDate);
      if (days === null || days > 3) continue;
      if (m.lastNotifiedOn === today) continue;
      const asset = db.findById('assets', m.assetId);
      const label = asset ? (asset.name + ' (' + asset.assetTag + ')') : 'Aset';
      notifyAssetManagers('ASSET_MAINTENANCE', days < 0 ? 'Perawatan aset terlambat' : 'Pengingat perawatan aset',
        m.title + ' — ' + label + ' jatuh tempo ' + m.dueDate + (days < 0 ? ' (terlambat ' + Math.abs(days) + ' hari)' : days === 0 ? ' (hari ini)' : ' (' + days + ' hari lagi)'), m.assetId);
      db.update('asset_maintenance', m.id, { lastNotifiedOn: today });
    }
  } catch (e) { /* pengingat tidak boleh menjatuhkan server */ }
}
// Notifikasi dokumen akan kedaluwarsa (<=30 hari): sekali per dokumen per
// periode kedaluwarsa — penanda expiryNotifiedFor mencegah spam harian.
function checkDocumentExpiries() {
  try {
    const today = jakartaParts().date;
    const in30 = new Date(new Date(today + 'T00:00:00').getTime() + 30 * 864e5).toISOString().slice(0, 10);
    const docs = db.find('documents', d => d.expiryDate && d.expiryDate >= today && d.expiryDate <= in30 && d.expiryNotifiedFor !== d.expiryDate);
    if (!docs.length) return;
    const hrUsers = db.find('employees', e => ['HR', 'SUPERADMIN'].includes(e.role) && e.active !== false);
    for (const d of docs) {
      const days = Math.round((new Date(d.expiryDate + 'T00:00:00') - new Date(today + 'T00:00:00')) / 864e5);
      const title = `Dokumen kedaluwarsa ${days} hari lagi`;
      const body = `Dokumen "${d.title}" (${d.employeeName || '-'}) kedaluwarsa pada ${d.expiryDate}. Segera perbarui.`;
      for (const h of hrUsers) notifyUser(h.id, 'DOC_EXPIRY', title, body, d.id);
      if (d.employeeId) notifyUser(d.employeeId, 'DOC_EXPIRY', title, body, d.id);
      db.update('documents', d.id, { expiryNotifiedFor: d.expiryDate });
    }
  } catch (e) { console.error('[DocExpiry]', e.message); }
}
// --- Pengingat akhir kontrak & masa probation (fitur #4) ---
// Daftar siaran (untuk kartu dashboard HR): kontrak <= 60 hari, probation
// <= 30 hari, termasuk yang sudah lewat. Terurut dari yang paling mendesak.
function computeContractAlerts() {
  const today = jakartaParts().date;
  const t0 = new Date(today + 'T00:00:00').getTime();
  const out = [];
  for (const e of db.find('employees', x => x.active !== false)) {
    const mk = (kind, dateStr, windowDays) => {
      if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr))) return;
      const daysLeft = Math.round((new Date(dateStr + 'T00:00:00').getTime() - t0) / 864e5);
      if (daysLeft <= windowDays) out.push({
        employeeId: e.id, name: e.name, department: e.department || '-',
        employmentStatus: e.employmentStatus || '', kind, date: dateStr, daysLeft
      });
    };
    mk('CONTRACT', e.contractEndDate, 60);
    mk('PROBATION', e.probationEndDate, 30);
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft);
}
// Notifikasi: kontrak <= 30 hari (ke HR + karyawan), probation <= 14 hari
// (ke HR + atasan langsung). Sekali per karyawan per tanggal — penanda
// *NotifiedFor mencegah spam harian; mengganti tanggal mengaktifkan ulang.
function checkContractReminders() {
  try {
    const alerts = computeContractAlerts();
    if (!alerts.length) return;
    const hrUsers = db.find('employees', e => ['HR', 'SUPERADMIN'].includes(e.role) && e.active !== false);
    for (const a of alerts) {
      const emp = db.findById('employees', a.employeeId);
      if (!emp) continue;
      const when = a.daysLeft < 0 ? `telah berakhir ${-a.daysLeft} hari lalu (${a.date})`
        : a.daysLeft === 0 ? `berakhir HARI INI (${a.date})`
        : `berakhir ${a.daysLeft} hari lagi (${a.date})`;
      if (a.kind === 'CONTRACT') {
        if (a.daysLeft > 30 || emp.contractNotifiedFor === a.date) continue;
        const title = 'Pengingat akhir kontrak karyawan';
        const body = `Kontrak ${a.name} (${a.department}, ${a.employmentStatus || 'PKWT'}) ${when}. Segera proses perpanjangan atau penutupan kontrak.`;
        for (const h of hrUsers) notifyUser(h.id, 'CONTRACT_END', title, body, a.employeeId);
        notifyUser(a.employeeId, 'CONTRACT_END', title, body, a.employeeId);
        db.update('employees', a.employeeId, { contractNotifiedFor: a.date });
      } else {
        if (a.daysLeft > 14 || emp.probationNotifiedFor === a.date) continue;
        const title = 'Pengingat akhir masa probation';
        const body = `Masa probation ${a.name} (${a.department}) ${when}. Siapkan evaluasi pengangkatan.`;
        for (const h of hrUsers) notifyUser(h.id, 'PROBATION_END', title, body, a.employeeId);
        if (emp.supervisorId) notifyUser(emp.supervisorId, 'PROBATION_END', title, body, a.employeeId);
        db.update('employees', a.employeeId, { probationNotifiedFor: a.date });
      }
    }
  } catch (e) { console.error('[ContractReminder]', e.message); }
}
function notifyApprovers(request) {
  if (!request || request.overallStatus !== 'PENDING') return;
  const stage = request.stages[request.currentLevel - 1];
  if (!stage) return;
  // Person-locked (Atasan Langsung) stages notify only the assigned supervisor.
  if (stage.personLocked && stage.approverId) {
    if (String(stage.approverId) !== String(request.employeeId)) {
      notifyUser(stage.approverId, 'APPROVAL_PENDING', 'Pengajuan menunggu persetujuan Anda',
        `${request.employeeName} mengajukan ${request.type}: "${request.title}" — tahap ${stage.level} (Atasan Langsung).`, request.id);
    }
    return;
  }
  const approvers = db.find('employees', e => e.role === stage.roleRequired || e.role === 'SUPERADMIN');
  for (const approver of approvers) {
    if (String(approver.id) === String(request.employeeId)) continue;
    notifyUser(approver.id, 'APPROVAL_PENDING', 'Pengajuan menunggu persetujuan Anda',
      `${request.employeeName} mengajukan ${request.type}: "${request.title}" — tahap ${stage.level} (${stage.roleTitle}).`, request.id);
  }
}

// --- Data backup snapshots (keeps the newest 10 under ../backups) ---
const DATA_DIR = path.join(__dirname, '../data');
const BACKUP_DIR = path.join(__dirname, '../backups');
// File kunci 2FA (A7) — di root aplikasi, BUKAN di data/ — wajib ikut snapshot,
// kalau tidak restore kehilangan kunci dan semua pengguna 2FA terkunci.
const TOTP_KEY_PATH = path.join(__dirname, '..', '.totp-key');
function createBackup(label = 'auto') {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(BACKUP_DIR, `${stamp}-${label}`);
    fs.mkdirSync(dest, { recursive: true });
    for (const f of fs.readdirSync(DATA_DIR)) {
      if ((f.endsWith('.json') || f.endsWith('.ndjson')) && !f.includes('.tmp.') && !f.includes('.corrupt-')) {
        fs.copyFileSync(path.join(DATA_DIR, f), path.join(dest, f));
      }
    }
    // Kunci 2FA ikut snapshot bila sudah ada (lazy init: belum ada sebelum
    // setup 2FA pertama). Izin file dipertahankan 0600 saat restore.
    if (fs.existsSync(TOTP_KEY_PATH)) {
      fs.copyFileSync(TOTP_KEY_PATH, path.join(dest, '.totp-key'));
    }
    const all = fs.readdirSync(BACKUP_DIR)
      .filter(d => fs.statSync(path.join(BACKUP_DIR, d)).isDirectory())
      .sort();
    while (all.length > 10) {
      const old = all.shift();
      fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true });
    }
    console.log(`[Backup] Snapshot data tersimpan: ${path.basename(dest)}`);
    return dest;
  } catch (e) {
    console.error('[Backup] Gagal membuat snapshot:', e.message);
    return null;
  }
}

// Helper for CSV export with UTF-8 BOM
// Netralisasi formula CSV: sel yang diawali =, +, -, @, tab, atau CR bisa
// dieksekusi sebagai formula saat file dibuka di Excel. Pola yang sama
// dengan yang sudah dipakai toCSV, dipakai ulang oleh ekspor kasbon,
// simpan pinjam, form, dan shift yang sebelumnya hanya meng-escape koma.
function csvSafeText(s) {
  let text = String(s === undefined || s === null ? '' : s);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return text;
}

function toCSV(rows, fields) {
  if (!rows || rows.length === 0) return '\uFEFF';
  const header = fields.map(f => '"' + String(f.label).replace(/"/g, '""') + '"').join(',');
  const body = rows.map(row => {
    return fields.map(f => {
      let val = typeof f.getter === 'function' ? f.getter(row) : row[f.key];
      if (val === null || val === undefined) val = '';
      let text = String(val);
      if (/^[=+\-@]/.test(text)) text = `'${text}`;
      return '"' + text.replace(/"/g, '""') + '"';
    }).join(',');
  }).join('\r\n');
  return '\uFEFF' + header + '\r\n' + body;
}

// Initialize initial seed data
function initSeeds() {
  db.seedIfEmpty('employees', [
    {
      id: 'emp_01',
      nik: 'XHR-2026-001',
      name: 'Rian Pratama',
      email: 'rian@xerahrs.com',
      passwordHash: hashPassword('12345678'),
      role: 'EMPLOYEE',
      roleTitle: 'Frontend Engineer',
      department: 'Engineering',
      phone: '081234567890',
      joinDate: '2024-01-15',
      leaveBalance: 12,
      salary: 11000000,
      avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
      birthPlace: 'Bandung',
      birthDate: '1996-05-14',
      gender: 'Laki-laki',
      bloodType: 'O',
      religion: 'Islam',
      maritalStatus: 'Menikah',
      nikKtp: '3273151405960002',
      addressKtp: 'Jl. Cihampelas No. 120, RT 03/RW 05, Cipaganti, Coblong',
      addressDomisili: 'Apartemen Kalibata City Tower Kemuning Lt. 12, Pancoran, Jakarta Selatan',
      city: 'Jakarta Selatan',
      postalCode: '12750',
      emergencyContactName: 'Ratna Anjani',
      emergencyContactRel: 'Istri',
      emergencyContactPhone: '0812-9988-7711',
      familyMembers: [
        { relation: 'Istri', name: 'Ratna Anjani', birthDate: '1997-08-20', phone: '0812-9988-7711' },
        { relation: 'Anak', name: 'Arkan Pratama', birthDate: '2023-02-10', phone: '-' }
      ],
      bankName: 'Bank Central Asia (BCA)',
      bankAccountNumber: '8720-334-901',
      bankAccountHolder: 'Rian Pratama',
      npwp: '82.491.204.5-402.000',
      bpjsTkNumber: '0002847192841',
      bpjsKesNumber: '0001928374821',
      employmentStatus: 'PKWTT (Karyawan Tetap)',
      workLocation: 'Kantor Pusat Jakarta (WFO)'
    },
    {
      id: 'emp_02',
      nik: 'XHR-2025-014',
      name: 'Budi Santoso',
      email: 'budi@xerahrs.com',
      passwordHash: hashPassword('12345678'),
      role: 'SPV',
      roleTitle: 'Engineering Lead / SPV',
      department: 'Engineering',
      phone: '081234567891',
      joinDate: '2023-03-01',
      leaveBalance: 14,
      salary: 16500000,
      avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80',
      birthPlace: 'Surabaya',
      birthDate: '1991-11-02',
      gender: 'Laki-laki',
      bloodType: 'A',
      religion: 'Islam',
      maritalStatus: 'Menikah',
      nikKtp: '3578010211910004',
      addressKtp: 'Jl. Manyar Kertoarjo No. 45, RT 01/RW 03, Surabaya',
      addressDomisili: 'Jl. Tebet Barat Dalam VII No. 18, Tebet, Jakarta Selatan',
      city: 'Jakarta Selatan',
      postalCode: '12810',
      emergencyContactName: 'Siti Nurhaliza',
      emergencyContactRel: 'Istri',
      emergencyContactPhone: '0813-4455-6677',
      familyMembers: [
        { relation: 'Istri', name: 'Siti Nurhaliza', birthDate: '1992-04-15', phone: '0813-4455-6677' },
        { relation: 'Anak', name: 'Dimas Santoso', birthDate: '2020-09-05', phone: '-' }
      ],
      bankName: 'Bank Mandiri',
      bankAccountNumber: '127-00-1092847-3',
      bankAccountHolder: 'Budi Santoso',
      npwp: '71.382.918.2-014.000',
      bpjsTkNumber: '0003928174829',
      bpjsKesNumber: '0002849182740',
      employmentStatus: 'PKWTT (Karyawan Tetap)',
      workLocation: 'Kantor Pusat Jakarta (Hybrid)'
    },
    {
      id: 'emp_03',
      nik: 'XHR-2023-005',
      name: 'Dewi Lestari',
      email: 'dewi@xerahrs.com',
      passwordHash: hashPassword('12345678'),
      role: 'MANAGER',
      roleTitle: 'Head of Engineering (Manager)',
      department: 'Engineering',
      phone: '081234567892',
      joinDate: '2022-06-10',
      leaveBalance: 15,
      salary: 24000000,
      avatar: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=150&auto=format&fit=crop&q=80',
      birthPlace: 'Semarang',
      birthDate: '1988-03-22',
      gender: 'Perempuan',
      bloodType: 'B',
      religion: 'Kristen',
      maritalStatus: 'Menikah',
      nikKtp: '3374022203880001',
      addressKtp: 'Jl. Pandanaran No. 88, Mugassari, Semarang',
      addressDomisili: 'Cluster Bintaro Jaya Sektor 9, Pondok Aren, Tangerang Selatan',
      city: 'Tangerang Selatan',
      postalCode: '15229',
      emergencyContactName: 'Dr. Irwan Gunadi',
      emergencyContactRel: 'Suami',
      emergencyContactPhone: '0811-2233-4455',
      familyMembers: [
        { relation: 'Suami', name: 'Dr. Irwan Gunadi', birthDate: '1986-10-12', phone: '0811-2233-4455' }
      ],
      bankName: 'Bank Central Asia (BCA)',
      bankAccountNumber: '5420-112-998',
      bankAccountHolder: 'Dewi Lestari',
      npwp: '65.291.847.1-411.000',
      bpjsTkNumber: '0004928192841',
      bpjsKesNumber: '0003928192837',
      employmentStatus: 'PKWTT (Karyawan Tetap)',
      workLocation: 'Kantor Pusat Jakarta (WFO)'
    },
    {
      id: 'emp_04',
      nik: 'XHR-2022-002',
      name: 'Siti Rahmawati',
      email: 'siti.hr@xerahrs.com',
      passwordHash: hashPassword('12345678'),
      role: 'HR',
      roleTitle: 'HR Operations Lead',
      department: 'Human Resources',
      phone: '081234567893',
      joinDate: '2021-08-01',
      leaveBalance: 16,
      salary: 17000000,
      avatar: 'https://images.unsplash.com/photo-1580489944761-15a19d654956?w=150&auto=format&fit=crop&q=80',
      birthPlace: 'Yogyakarta',
      birthDate: '1993-07-19',
      gender: 'Perempuan',
      bloodType: 'AB',
      religion: 'Islam',
      maritalStatus: 'Belum Menikah',
      nikKtp: '3471021907930003',
      addressKtp: 'Jl. Kaliurang KM 5.5 No. 14, Sleman, DI Yogyakarta',
      addressDomisili: 'Jl. Kemang Timur No. 32, Bangka, Mampang Prapatan, Jakarta Selatan',
      city: 'Jakarta Selatan',
      postalCode: '12730',
      emergencyContactName: 'Drs. H. Rahmadi',
      emergencyContactRel: 'Ayah Kandung',
      emergencyContactPhone: '0815-6677-8899',
      familyMembers: [
        { relation: 'Ayah', name: 'Drs. H. Rahmadi', birthDate: '1965-01-15', phone: '0815-6677-8899' },
        { relation: 'Ibu', name: 'Hj. Sumartini', birthDate: '1968-09-08', phone: '0815-6677-8890' }
      ],
      bankName: 'Bank Negara Indonesia (BNI)',
      bankAccountNumber: '038-291-8840',
      bankAccountHolder: 'Siti Rahmawati',
      npwp: '84.102.938.4-023.000',
      bpjsTkNumber: '0005928192840',
      bpjsKesNumber: '0004928192848',
      employmentStatus: 'PKWTT (Karyawan Tetap)',
      workLocation: 'Kantor Pusat Jakarta (WFO)'
    },
    {
      id: 'emp_05',
      nik: 'XHR-2021-008',
      name: 'Hendro Gunawan',
      email: 'hendro.finance@xerahrs.com',
      passwordHash: hashPassword('12345678'),
      role: 'FINANCE',
      roleTitle: 'Finance & Tax Manager',
      department: 'Finance',
      phone: '081234567894',
      joinDate: '2020-02-15',
      leaveBalance: 18,
      salary: 22000000,
      avatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150&auto=format&fit=crop&q=80',
      birthPlace: 'Medan',
      birthDate: '1990-12-05',
      gender: 'Laki-laki',
      bloodType: 'O',
      religion: 'Budha',
      maritalStatus: 'Menikah',
      nikKtp: '1271010512900005',
      addressKtp: 'Jl. Asia No. 201, Sei Rengas II, Medan Kota',
      addressDomisili: 'Gading Serpong Cluster Alicante No. 7, Curug Sangereng, Tangerang',
      city: 'Tangerang',
      postalCode: '15810',
      emergencyContactName: 'Lina Wijaya',
      emergencyContactRel: 'Istri',
      emergencyContactPhone: '0818-7788-9900',
      familyMembers: [
        { relation: 'Istri', name: 'Lina Wijaya', birthDate: '1992-06-18', phone: '0818-7788-9900' },
        { relation: 'Anak', name: 'Kenzo Gunawan', birthDate: '2021-11-25', phone: '-' }
      ],
      bankName: 'Bank Central Asia (BCA)',
      bankAccountNumber: '2180-492-110',
      bankAccountHolder: 'Hendro Gunawan',
      npwp: '76.491.029.3-054.000',
      bpjsTkNumber: '0006928192849',
      bpjsKesNumber: '0005928192850',
      employmentStatus: 'PKWTT (Karyawan Tetap)',
      workLocation: 'Kantor Pusat Jakarta (WFO)'
    },
    {
      id: 'emp_admin',
      nik: 'XHR-SUPER-000',
      name: 'Admin Utama (Superadmin)',
      email: 'admin@xerahrs.com',
      passwordHash: hashPassword('12345678'),
      role: 'SUPERADMIN',
      roleTitle: 'Chief People & Tech Officer',
      department: 'Executive',
      phone: '0811999888',
      joinDate: '2020-01-01',
      leaveBalance: 20,
      salary: 35000000,
      avatar: 'https://images.unsplash.com/photo-1472099645785-5658abf4ff4e?w=150&auto=format&fit=crop&q=80',
      birthPlace: 'Jakarta',
      birthDate: '1985-01-01',
      gender: 'Laki-laki',
      bloodType: 'A',
      religion: 'Islam',
      maritalStatus: 'Menikah',
      nikKtp: '3171010101850001',
      addressKtp: 'Jl. Gatot Subroto Kav. 51, Setiabudi, Jakarta Selatan',
      addressDomisili: 'Jl. Gatot Subroto Kav. 51, Setiabudi, Jakarta Selatan',
      city: 'Jakarta Selatan',
      postalCode: '12930',
      emergencyContactName: 'Sekretariat Superadmin',
      emergencyContactRel: 'Kantor',
      emergencyContactPhone: '0811-0000-9999',
      familyMembers: [],
      bankName: 'Bank Central Asia (BCA)',
      bankAccountNumber: '001-992-8811',
      bankAccountHolder: 'PT Xera Digital Nusantara',
      npwp: '01.000.000.0-000.000',
      bpjsTkNumber: '0000000000000',
      bpjsKesNumber: '0000000000000',
      employmentStatus: 'Superadministrator Eksekutif',
      workLocation: 'Kantor Pusat Jakarta'
    },
    {
      id: 'emp_demo',
      nik: 'XHR-DEMO-001',
      name: 'Demo',
      email: 'demo',
      passwordHash: hashPassword('demo'),
      passwordChangedAt: '2026-10-25T00:00:00.000Z',
      avatar: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=150&auto=format&fit=crop&q=80',
      role: 'EMPLOYEE',
      roleTitle: 'Demo',
      department: 'Umum',
      phone: '-',
      joinDate: '2026-10-25',
      leaveBalance: 0,
      salary: 0,
      city: '-',
      employmentStatus: 'Demo'
    },
    {
      id: 'emp_demohr',
      nik: 'XHR-DEMO-002',
      name: 'Demo HR',
      email: 'demohr',
      passwordHash: hashPassword('demohr'),
      passwordChangedAt: '2026-10-25T00:00:00.000Z',
      avatar: 'https://images.unsplash.com/photo-1560250097-0b93528c311a?w=150&auto=format&fit=crop&q=80',
      role: 'HR',
      roleTitle: 'HR',
      department: 'Human Resources',
      phone: '-',
      joinDate: '2026-10-25',
      leaveBalance: 0,
      salary: 0,
      city: '-',
      employmentStatus: 'Demo'
    }
  ]);

  db.seedIfEmpty('attendance', [
    {
      id: 'att_01',
      employeeId: 'emp_01',
      employeeName: 'Rian Pratama',
      date: jakartaParts().date,
      clockIn: '08:55:12',
      clockOut: '18:02:45',
      status: 'PRESENT',
      location: 'Kantor Pusat Jakarta (-6.2088, 106.8456)',
      photo: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=120'
    },
    {
      id: 'att_02',
      employeeId: 'emp_02',
      employeeName: 'Budi Santoso',
      date: jakartaParts().date,
      clockIn: '08:42:10',
      clockOut: null,
      status: 'WORKING',
      location: 'Work From Anywhere (GPS Verified -6.2088, 106.8456)',
      photo: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=120'
    }
  ]);

  if (db.find('requests').length === 0) {
    approvalEngine.createRequest({
      employeeId: 'emp_01',
      employeeName: 'Rian Pratama',
      department: 'Engineering',
      type: 'LEAVE',
      title: 'Cuti Tahunan (Liburan Keluarga)',
      details: 'Mengajukan cuti 3 hari mulai 24 Oktober hingga 26 Oktober 2026.',
      amount: 0
    });

    approvalEngine.createRequest({
      employeeId: 'emp_01',
      employeeName: 'Rian Pratama',
      department: 'Engineering',
      type: 'REIMBURSEMENT',
      title: 'Klaim Langganan Cloud & Domain Dev',
      details: 'Penggantian biaya server AWS staging dan domain xerahrs-dev.cloud.',
      amount: 1450000
    });

    approvalEngine.createRequest({
      employeeId: 'emp_02',
      employeeName: 'Budi Santoso',
      department: 'Engineering',
      type: 'OVERTIME',
      title: 'Lembur Deployment Release v2.4',
      details: 'Lembur perbaikan database indexing dan migration cutover selama 4 jam.',
      amount: 350000
    });
  }

  db.seedIfEmpty('holidays', [
    { id: 'hol_01', date: '2026-01-01', name: 'Tahun Baru Masehi', type: 'NATIONAL' },
    { id: 'hol_02', date: '2026-01-28', name: "Isra Mi'raj Nabi Muhammad SAW", type: 'NATIONAL' },
    { id: 'hol_03', date: '2026-02-17', name: 'Tahun Baru Imlek 2577 Kongzili', type: 'NATIONAL' },
    { id: 'hol_04', date: '2026-03-20', name: 'Hari Raya Nyepi Saka 1948', type: 'NATIONAL' },
    { id: 'hol_05', date: '2026-03-21', name: 'Hari Raya Idul Fitri 1447 H (Hari 1)', type: 'NATIONAL' },
    { id: 'hol_06', date: '2026-03-22', name: 'Hari Raya Idul Fitri 1447 H (Hari 2)', type: 'NATIONAL' },
    { id: 'hol_07', date: '2026-03-23', name: 'Cuti Bersama Idul Fitri 1447 H', type: 'JOINT_LEAVE' },
    { id: 'hol_08', date: '2026-04-03', name: 'Wafat Yesus Kristus', type: 'NATIONAL' },
    { id: 'hol_09', date: '2026-05-01', name: 'Hari Buruh Internasional', type: 'NATIONAL' },
    { id: 'hol_10', date: '2026-05-14', name: 'Kenaikan Yesus Kristus', type: 'NATIONAL' },
    { id: 'hol_11', date: '2026-05-31', name: 'Hari Raya Waisak 2570 BE', type: 'NATIONAL' },
    { id: 'hol_12', date: '2026-06-01', name: 'Hari Lahir Pancasila', type: 'NATIONAL' },
    { id: 'hol_13', date: '2026-08-17', name: 'Hari Kemerdekaan Republik Indonesia ke-81', type: 'NATIONAL' },
    { id: 'hol_14', date: '2026-12-25', name: 'Hari Raya Natal', type: 'NATIONAL' }
  ]);

  db.seedIfEmpty('announcements', [
    {
      id: 'ann_01',
      title: 'Kebijakan Jam Kerja Fleksibel & Hybrid Office (WFO/WFA)',
      content: 'Mulai kuartal ini diberlakukan jadwal fleksibel 3 hari kerja kantor dan 2 hari remote. Presensi harian wajib dilakukan melalui XeraHR GPS geofence check-in dan foto selfie live.',
      category: 'Kebijakan HR',
      author: 'Siti Rahmawati (HR Lead)',
      isPinned: true,
      publishedAt: '2026-10-15'
    },
    {
      id: 'ann_02',
      title: 'Periode Review KPI & Performance Appraisal Q3 2026',
      content: 'Seluruh karyawan dan atasan divisi diwajibkan menyelesaikan review pencapaian KPI kuartal ini pada modul Kinerja sebelum batas akhir 30 Oktober 2026.',
      category: 'Operasional',
      author: 'Executive & HR',
      isPinned: true,
      publishedAt: '2026-10-10'
    },
    {
      id: 'ann_03',
      title: 'Pemberitahuan Cut-off Payroll & Klaim Operasional',
      content: 'Batas akhir persetujuan klaim reimbursement dan rekap absensi untuk payroll bulan ini jatuh pada tanggal 25. Mohon selesaikan persetujuan sebelum cut-off.',
      category: 'Finance',
      author: 'Hendro Gunawan (Finance)',
      isPinned: false,
      publishedAt: '2026-10-05'
    }
  ]);

  db.seedIfEmpty('kpi', [
    {
      id: 'kpi_01',
      employeeId: 'emp_01',
      employeeName: 'Rian Pratama',
      department: 'Engineering',
      period: 'Q3 2026',
      score: 92,
      grade: 'A',
      status: 'SELESAI',
      reviewerName: 'Budi Santoso (SPV)',
      reviewDate: '2026-10-05',
      feedback: 'Implementasi modul frontend XeraHR sangat cepat, performa UI responsif, dan error rate rendah.',
      goals: [
        { name: 'Implementasi Modul Inti UI', target: '100%', achieved: '100%', weight: 40 },
        { name: 'Code Quality & Error Handling', target: '90%', achieved: '92%', weight: 30 },
        { name: 'Kolaborasi Tim & Agile Standup', target: '85%', achieved: '88%', weight: 30 }
      ]
    },
    {
      id: 'kpi_02',
      employeeId: 'emp_02',
      employeeName: 'Budi Santoso',
      department: 'Engineering',
      period: 'Q3 2026',
      score: 89,
      grade: 'A-',
      status: 'SELESAI',
      reviewerName: 'Dewi Lestari (Manager)',
      reviewDate: '2026-10-08',
      feedback: 'Supervisi tim engineering stabil, arsitektur backend tanpa dependency eksternal bekerja optimal.',
      goals: [
        { name: 'Uptime & SLA Sistem 99.9%', target: '99.9%', achieved: '99.95%', weight: 50 },
        { name: 'Mentoring & Lead Sprint Engineering', target: '4 Sprints', achieved: '4 Sprints', weight: 50 }
      ]
    }
  ]);

  db.seedIfEmpty('assets', [
    {
      id: 'ast_01',
      assetTag: 'AST-NB-042',
      name: 'MacBook Pro 14" M3 Pro 18GB/512GB',
      category: 'Laptop',
      serialNumber: 'C02G90123XYZ',
      assignedToId: 'emp_01',
      assignedToName: 'Rian Pratama',
      assignedDate: '2024-01-16',
      condition: 'Baik',
      status: 'IN_USE'
    },
    {
      id: 'ast_02',
      assetTag: 'AST-NB-028',
      name: 'ThinkPad T14s Gen 4 AMD Ryzen 7 32GB',
      category: 'Laptop',
      serialNumber: 'PF49B890AA',
      assignedToId: 'emp_02',
      assignedToName: 'Budi Santoso',
      assignedDate: '2023-03-05',
      condition: 'Baik',
      status: 'IN_USE'
    },
    {
      id: 'ast_03',
      assetTag: 'AST-MON-105',
      name: 'Dell UltraSharp 27" 4K U2723QE',
      category: 'Monitor',
      serialNumber: 'CN08712399',
      assignedToId: 'emp_01',
      assignedToName: 'Rian Pratama',
      assignedDate: '2024-02-01',
      condition: 'Sangat Baik',
      status: 'IN_USE'
    },
    {
      id: 'ast_04',
      assetTag: 'AST-NB-099',
      name: 'MacBook Air M2 16GB/256GB',
      category: 'Laptop',
      serialNumber: 'C02H11223344',
      assignedToId: null,
      assignedToName: null,
      assignedDate: null,
      condition: 'Baru / Ready Stock Gudang IT',
      status: 'AVAILABLE'
    }
  ]);

  db.seedIfEmpty('letters', [
    {
      id: 'ltr_01',
      refNumber: 'SKK/SHR/X/2026-088',
      type: 'Surat Keterangan Kerja (Paklaring)',
      employeeId: 'emp_01',
      employeeName: 'Rian Pratama',
      position: 'Frontend Engineer',
      department: 'Engineering',
      issueDate: '2026-10-10',
      issuedBy: 'Siti Rahmawati (HR Lead)',
      purpose: 'Pengajuan aplikasi perbankan & fasilitas KPR',
      status: 'TERBIT'
    },
    {
      id: 'ltr_02',
      refNumber: 'ST/SHR/IX/2026-015',
      type: 'Surat Tugas / Perjalanan Dinas',
      employeeId: 'emp_02',
      employeeName: 'Budi Santoso',
      position: 'Engineering Lead / SPV',
      department: 'Engineering',
      issueDate: '2026-09-20',
      issuedBy: 'Dewi Lestari (Manager)',
      purpose: 'Pendampingan infrastruktur Data Center Bandung',
      status: 'SELESAI'
    }
  ]);
}

initSeeds();

try {
  const neverChanged = db.find('employees', e => !e.passwordChangedAt).length;
  if (neverChanged > 0) {
    console.warn(`[Security] ${neverChanged} akun masih memakai kata sandi awal; mereka akan dipaksa mengganti kata sandi saat login pertama.`);
  }
} catch (_) {}

// ==================== AUTH ROUTES ====================
// ==================== 2FA TOTP (A7, 26 Okt 2026) ====================
// Zero-dependency: TOTP RFC 6238 (HMAC-SHA1, 30 detik, 6 digit, jendela ±1
// langkah untuk toleransi jam) + Base32 RFC 4648, dibangun di atas crypto.
// Cakupan: HR + SUPERADMIN, OPT-IN (login hanya menuntut kode bila 2FA aktif
// untuk akun itu; mode wajib untuk semua HR/Superadmin adalah follow-up
// kebijakan satu baris bila user menginginkannya). Secret disimpan TERENKRIPSI
// AES-256-GCM; kuncinya dari env XERA_TOTP_KEY (hex 64) atau file .totp-key
// (0600) di root aplikasi yang dibuat sekali dan dipakai ulang tiap restart.
// ==================== MONITORING: HEALTH + ERROR TRACKING (A10) ====================
// Ring buffer memori (50 terakhir) + file data/server-errors.ndjson (maks 500
// baris, dipangkas malas saat append). Isi: waktu, jenis, path, status, pesan
// terpotong — TIDAK PERNAH body request, token, kata sandi, atau PIN. File ini
// ikut snapshot backup (ndjson di data/) sehingga riwayat error selamat dari
// restart. Crash tak tertangkap: dicatat sinkron lalu proses keluar (PM2
// me-restart otomatis) — proses yang crash tidak boleh dibiarkan berjalan
// dalam keadaan tak diketahui.
const ERROR_LOG_PATH = path.join(__dirname, '../data/server-errors.ndjson');
const serverErrorRing = [];
function recordServerError(entry) {
  try {
    const e = { time: entry.time || new Date().toISOString(), kind: entry.kind || 'api', path: String(entry.path || ''), status: entry.status || 0, message: String(entry.message || '').slice(0, 300) };
    serverErrorRing.push(e);
    while (serverErrorRing.length > 50) serverErrorRing.shift();
    fs.mkdirSync(path.dirname(ERROR_LOG_PATH), { recursive: true });
    fs.appendFileSync(ERROR_LOG_PATH, JSON.stringify(e) + '\n');
    // Pangkas malas: hanya baca+potong bila file sudah besar (~500 baris).
    try {
      if (fs.statSync(ERROR_LOG_PATH).size > 120000) {
        const lines = fs.readFileSync(ERROR_LOG_PATH, 'utf8').split('\n').filter(Boolean);
        if (lines.length > 500) fs.writeFileSync(ERROR_LOG_PATH, lines.slice(-500).join('\n') + '\n');
      }
    } catch (_) {}
  } catch (_) { /* pencatatan tidak boleh merusak request */ }
}
SeraApp.setErrorHook(entry => recordServerError(entry));
process.on('uncaughtException', err => {
  try { recordServerError({ kind: 'uncaught', path: '', status: 0, message: String((err && err.message) || err) }); } catch (_) {}
  console.error('Uncaught Exception:', err);
  process.exit(1); // PM2 me-restart
});
process.on('unhandledRejection', reason => {
  try { recordServerError({ kind: 'unhandled', path: '', status: 0, message: String((reason && reason.message) || reason) }); } catch (_) {}
  console.error('Unhandled Rejection:', reason);
  process.exit(1); // PM2 me-restart
});
const SERVER_STARTED_AT = Date.now();
// Versi aplikasi = hash kode yang sedang berjalan (backend + frontend).
// Dihitung sekali saat server start, bukan dari waktu restart, supaya
// restart tanpa perubahan kode tidak memicu banner update palsu.
// Dipakai pengecek update otomatis di frontend (27 Okt 2026).
function computeAppVersion() {
  try {
    const hash = crypto.createHash('sha256');
    const addDir = (dir, exts) => {
      for (const f of fs.readdirSync(dir)) {
        const full = path.join(dir, f);
        try {
          if (fs.statSync(full).isFile() && exts.some(e => f.endsWith(e))) hash.update(fs.readFileSync(full));
        } catch (_) {}
      }
    };
    addDir(path.join(__dirname), ['.js']);
    addDir(path.join(__dirname, '..', 'frontend', 'js'), ['.js']);
    addDir(path.join(__dirname, '..', 'frontend', 'css'), ['.css']);
    addDir(path.join(__dirname, '..', 'frontend'), ['.html']);
    return hash.digest('hex').slice(0, 16);
  } catch (_) {
    return 'unknown-' + SERVER_STARTED_AT;
  }
}
const APP_VERSION = computeAppVersion();
app.get('/api/version', (req, res) => {
  // Publik, tanpa data sensitif — hanya hash kode untuk pengecek update.
  res.success({ version: APP_VERSION });
});
app.get('/api/health', (req, res) => {
  // Publik, tanpa auth, tanpa data sensitif — untuk pemeriksa uptime luar.
  res.success({ ok: true, uptimeSec: Math.floor(process.uptime()), time: new Date().toISOString() });
});
app.get('/api/admin/health', requireRoles('SUPERADMIN'), (req, res) => {
  let backups = [];
  try { backups = fs.readdirSync(BACKUP_DIR).filter(d => fs.statSync(path.join(BACKUP_DIR, d)).isDirectory()).sort(); } catch (_) {}
  const mem = process.memoryUsage();
  res.success({
    startedAt: new Date(SERVER_STARTED_AT).toISOString(),
    uptimeSec: Math.floor(process.uptime()),
    memoryMB: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
    sessions: sessions.size,
    backups: { count: backups.length, newest: backups.length ? backups[backups.length - 1] : null },
    errors: [...serverErrorRing].reverse(),
  });
});
// File kunci WAJIB ikut backup server — kehilangannya mengunci semua pengguna
// 2FA (jalan keluar: reset 2FA oleh superadmin per pengguna). Kode pemulihan:
// 10 kode sekali pakai, disimpan sebagai hash scrypt (seperti kata sandi).
// Challenge login: token acak sekali pakai, 5 menit, maks 5 kode salah.
// QR code TIDAK dirender di v1 (tidak ada library QR di frontend) — setup
// menampilkan secret + URL otpauth untuk dimasukkan manual / ditempel ke
// aplikasi authenticator.
const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  while (out.length % 8 !== 0) out += '=';
  return out;
}
function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[\s-=]/g, '');
  let bits = 0, value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Base32 tidak valid');
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(bytes);
}
function totpCode(secretBuf, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', secretBuf).update(msg).digest();
  const o = h[h.length - 1] & 0x0f;
  const code = ((h[o] & 0x7f) << 24 | (h[o + 1] & 0xff) << 16 | (h[o + 2] & 0xff) << 8 | (h[o + 3] & 0xff)) % 1000000;
  return String(code).padStart(6, '0');
}
// Mengembalikan nomor langkah (step) yang cocok dengan kode, atau -1.
// Anti-replay (Fase 2-3, M2): pemanggil membandingkan step ini dengan
// totpLastStep tersimpan milik user — kode yang langkahnya sama/lebih lama
// dari yang sudah pernah berhasil TIDAK boleh diterima lagi, meski masih
// di dalam jendela toleransi ±1 langkah.
function matchTotpStep(secretB32, code) {
  const digits = String(code || '').replace(/\D/g, '');
  if (digits.length !== 6) return -1;
  let secret;
  try { secret = base32Decode(secretB32); } catch (_) { return -1; }
  const step = Math.floor(Date.now() / 1000 / 30);
  for (let d = -1; d <= 1; d++) {
    if (crypto.timingSafeEqual(Buffer.from(totpCode(secret, step + d), 'utf8'), Buffer.from(digits, 'utf8'))) return step + d;
  }
  return -1;
}
function verifyTotp(secretB32, code) {
  return matchTotpStep(secretB32, code) >= 0;
}
let _totpKey = null;
function totpKey() {
  if (_totpKey) return _totpKey;
  if (process.env.XERA_TOTP_KEY && /^[0-9a-fA-F]{64}$/.test(process.env.XERA_TOTP_KEY)) { _totpKey = Buffer.from(process.env.XERA_TOTP_KEY, 'hex'); return _totpKey; }
  const keyPath = path.join(__dirname, '..', '.totp-key');
  try {
    if (fs.existsSync(keyPath)) {
      const saved = fs.readFileSync(keyPath, 'utf8').trim();
      if (/^[0-9a-fA-F]{64}$/.test(saved)) { _totpKey = Buffer.from(saved, 'hex'); return _totpKey; }
    }
  } catch (_) {}
  _totpKey = crypto.randomBytes(32);
  try { fs.writeFileSync(keyPath, _totpKey.toString('hex'), { mode: 0o600 }); } catch (_) {}
  return _totpKey;
}
function encryptTotpSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', totpKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
}
function decryptTotpSecret(stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3) throw new Error('Format secret 2FA tidak valid');
  const decipher = crypto.createDecipheriv('aes-256-gcm', totpKey(), Buffer.from(parts[0], 'hex'));
  decipher.setAuthTag(Buffer.from(parts[1], 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(parts[2], 'hex')), decipher.final()]).toString('utf8');
}
const TOTP_SAFE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateRecoveryCodes() {
  const codes = [];
  for (let i = 0; i < 10; i++) {
    let c = '';
    const bytes = crypto.randomBytes(10);
    for (const b of bytes) c += TOTP_SAFE_CHARS[b % TOTP_SAFE_CHARS.length];
    codes.push(c);
  }
  return codes;
}
const twoFactorChallenges = new Map();
const TOTP_CHALLENGE_TTL_MS = 5 * 60 * 1000;
function issueTwoFactorChallenge(user, isDemo) {
  const challenge = crypto.randomBytes(32).toString('hex');
  twoFactorChallenges.set(challenge, { userId: user.id, isDemo, attempts: 0, expiresAt: Date.now() + TOTP_CHALLENGE_TTL_MS });
  return challenge;
}
function issueSessionFor(user, isDemo, req) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId: user.id, demo: isDemo, createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS, ip: clientIp(req) });
  recordAuditEvent(req, 'LOGIN_SUCCESS', 'auth', user.id);
  recordSecurityEvent(req, 'LOGIN_SUCCESS', user.id);
  const userData = safeUser(user);
  userData.mustChangePassword = user.mustChangePassword === true || !user.passwordChangedAt;
  return { token, expiresAt: Date.now() + SESSION_TTL_MS, user: userData };
}

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.error('Email dan kata sandi wajib diisi.', 400);
  }

  const key = `${clientIp(req)}:${String(email).toLowerCase()}`;
  if (!checkGlobalLoginLimit(clientIp(req))) { recordSecurityEvent(req, 'LOGIN_BLOCKED', email); return res.error('Terlalu banyak percobaan login dari jaringan ini. Coba lagi nanti.', 429); }
  if (!checkLoginLimit(key)) { recordSecurityEvent(req, 'LOGIN_BLOCKED', email); return res.error('Terlalu banyak percobaan login. Coba lagi 15 menit lagi.', 429); }
  // Login memeriksa DUA database: asli dulu, lalu demo. Akun demo hanya hidup
  // di database demo — tidak pernah bisa masuk lewat database asli, dan sesi
  // yang dibuat bertanda demo sehingga seluruh request-nya ter-routing ke demo.
  const emailLower = String(email).toLowerCase();
  let user = null;
  let isDemo = false;
  const userReal = db.real.findOne('employees', u => u.email.toLowerCase() === emailLower);
  if (userReal && verifyPassword(password, userReal.passwordHash)) {
    user = userReal;
  } else {
    const userDemo = db.demo.findOne('employees', u => u.email.toLowerCase() === emailLower);
    if (userDemo && verifyPassword(password, userDemo.passwordHash)) { user = userDemo; isDemo = true; }
  }
  if (!user) {
    // Samakan waktu respons dengan kasus kata sandi salah (lihat LOGIN_DUMMY_HASH).
    try { verifyPassword(password, LOGIN_DUMMY_HASH); } catch (_) {}
    recordLoginFailure(key);
    recordGlobalLoginFailure(clientIp(req));
    recordSecurityEvent(req, 'LOGIN_FAILED', email);
    recordAuditEvent(req, 'LOGIN_FAILED', 'auth', email);
    return res.error('Email atau kata sandi tidak sesuai.', 401);
  }
  if (user.active === false) {
    recordSecurityEvent(req, 'LOGIN_FAILED', email);
    recordAuditEvent(req, 'LOGIN_FAILED', 'auth', email, { reason: 'inactive' });
    return res.error('Akun Anda dinonaktifkan. Hubungi HR.', 401);
  }
  // Gerbang akun demo: superadmin bisa menonaktifkan / membatasi masa berlakunya.
  if (DEMO_USER_IDS.has(user.id)) {
    const ds = demoSettings();
    const enabled = user.id === 'emp_demo' ? ds.demoEnabled : ds.demohrEnabled;
    if (!enabled) return res.error('Akun demo sedang dinonaktifkan oleh superadmin.', 401);
    if (ds.expiresAt && Date.now() > Date.parse(ds.expiresAt)) return res.error('Masa berlaku akun demo sudah habis.', 401);
  }
  loginFailures.delete(key);
  // 2FA (A7): kata sandi benar, tetapi akun ini mengaktifkan 2FA — sesi TIDAK
  // diterbitkan di sini; klien melanjutkan ke langkah kode via challenge.
  // Fail-closed: bila secret rusak, challenge akan gagal (bukan bypass).
  if (user.totpEnabled) {
    const challenge = issueTwoFactorChallenge(user, isDemo);
    recordAuditEvent(req, 'LOGIN_2FA_REQUIRED', 'auth', user.id);
    return res.success({ requires2fa: true, challenge }, 'Verifikasi dua faktor diperlukan.');
  }
  recordAuditEvent(req, 'LOGIN_SUCCESS', 'auth', user.id);

  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId: user.id, demo: isDemo, createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS, ip: clientIp(req) });
  recordSecurityEvent(req, 'LOGIN_SUCCESS', user.id);
  const userData = safeUser(user);
  // Accounts still on the seeded/default password (or accounts that predate
  // password tracking) must set their own password before using the app.
  userData.mustChangePassword = user.mustChangePassword === true || !user.passwordChangedAt;

  res.success({ token, expiresAt: Date.now() + SESSION_TTL_MS, user: userData }, 'Login berhasil');
});

// ---------- 2FA endpoints (A7) ----------
function requireTwoFactorRole(req, res) {
  if (!req.user) return false;
  // Fase 2-3 (M2): eligibility 2FA diperluas ke FINANCE — pemegang payroll
  // sama istimewanya dengan HR/SUPERADMIN.
  if (!['HR', 'FINANCE', 'SUPERADMIN'].includes(req.user.role)) { res.error('Forbidden', 403); return false; }
  return true;
}
app.post('/api/auth/2fa/setup', requireAuth, (req, res) => {
  if (!requireTwoFactorRole(req, res)) return;
  const user = db.findById('employees', req.user.id);
  if (!user) return res.error('Unauthorized', 401);
  if (user.totpEnabled) return res.error('Autentikasi dua faktor sudah aktif untuk akun ini.', 400);
  const secret = base32Encode(crypto.randomBytes(20));
  db.update('employees', user.id, { totpPendingSecret: encryptTotpSecret(secret), totpPendingAt: new Date().toISOString() });
  const issuer = 'XeraHR';
  const otpauthUrl = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(user.email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
  recordAuditEvent(req, '2FA_SETUP_STARTED', 'auth', user.id);
  res.success({ secret, otpauthUrl });
});
app.post('/api/auth/2fa/verify', requireAuth, (req, res) => {
  if (!requireTwoFactorRole(req, res)) return;
  const { code } = req.body || {};
  const user = db.findById('employees', req.user.id);
  if (!user || !user.totpPendingSecret) return res.error('Belum ada setup 2FA. Mulai dari tombol Aktifkan 2FA.', 400);
  let secret;
  try { secret = decryptTotpSecret(user.totpPendingSecret); } catch (_) { return res.error('Konfigurasi 2FA rusak. Hubungi superadmin.', 500); }
  const setupStep = matchTotpStep(secret, code);
  if (setupStep < 0) return res.error('Kode verifikasi tidak sesuai.', 401);
  const recoveryCodes = generateRecoveryCodes();
  // Langkah kode konfirmasi setup dicatat sebagai langkah terakhir terpakai:
  // kode yang sama tidak bisa langsung dipakai ulang untuk login (anti-replay).
  db.update('employees', user.id, { totpEnabled: true, totpSecret: user.totpPendingSecret, totpPendingSecret: null, totpPendingAt: null, totpRecoveryHashes: recoveryCodes.map(c => hashPassword(c)), totpLastStep: setupStep });
  recordAuditEvent(req, '2FA_ENABLED', 'auth', user.id);
  res.success({ recoveryCodes }, 'Autentikasi dua faktor aktif. Simpan kode pemulihan di tempat aman — kode ini hanya tampil sekali.');
});
app.post('/api/auth/2fa/disable', requireAuth, (req, res) => {
  if (!requireTwoFactorRole(req, res)) return;
  const { password } = req.body || {};
  const user = db.findById('employees', req.user.id);
  if (!user || !verifyPassword(password, user.passwordHash)) return res.error('Kata sandi tidak sesuai.', 401);
  db.update('employees', user.id, { totpEnabled: false, totpSecret: null, totpPendingSecret: null, totpPendingAt: null, totpRecoveryHashes: [], totpLastStep: null });
  recordAuditEvent(req, '2FA_DISABLED', 'auth', user.id);
  res.success(null, 'Autentikasi dua faktor dinonaktifkan.');
});
app.get('/api/auth/2fa/status', requireAuth, (req, res) => {
  res.success({ enabled: req.user.totpEnabled === true, eligible: ['HR', 'FINANCE', 'SUPERADMIN'].includes(req.user.role) });
});
app.post('/api/users/:id/2fa/disable', requireAuth, (req, res) => {
  if (req.user.role !== 'SUPERADMIN') return res.error('Forbidden', 403);
  const target = db.findById('employees', req.params.id);
  if (!target) return res.error('Pengguna tidak ditemukan.', 404);
  db.update('employees', target.id, { totpEnabled: false, totpSecret: null, totpPendingSecret: null, totpPendingAt: null, totpRecoveryHashes: [], totpLastStep: null });
  for (const [token, session] of sessions) if (session.userId === target.id) sessions.delete(token);
  recordAuditEvent(req, '2FA_RESET_BY_ADMIN', 'auth', target.id);
  res.success(null, 'Autentikasi dua faktor pengguna direset. Sesi aktif pengguna ikut dicabut.');
});
app.post('/api/auth/2fa/challenge', (req, res) => {
  const { challenge, code } = req.body || {};
  const ch = twoFactorChallenges.get(challenge);
  if (!ch || ch.expiresAt <= Date.now()) { twoFactorChallenges.delete(challenge); return res.error('Sesi verifikasi kedaluwarsa. Silakan login ulang.', 401); }
  const store = ch.isDemo ? db.demo : db.real;
  const user = store.findById('employees', ch.userId);
  if (!user || !user.totpEnabled || !user.totpSecret) { twoFactorChallenges.delete(challenge); return res.error('Autentikasi dua faktor sudah diubah. Silakan login ulang.', 401); }
  let secret;
  try { secret = decryptTotpSecret(user.totpSecret); } catch (_) { return res.error('Konfigurasi 2FA rusak. Hubungi superadmin.', 500); }
  const matchedStep = matchTotpStep(secret, code);
  // Anti-replay (M2): langkah yang sama/lebih lama dari keberhasilan terakhir
  // ditolak persis seperti kode salah (tanpa membocorkan bedanya ke penyerang).
  const replayed = matchedStep >= 0 && user.totpLastStep !== null && user.totpLastStep !== undefined && matchedStep <= Number(user.totpLastStep);
  if (matchedStep < 0 || replayed) {
    ch.attempts += 1;
    recordSecurityEvent(req, 'LOGIN_2FA_FAILED', user.id);
    if (ch.attempts >= 5) { twoFactorChallenges.delete(challenge); return res.error('Terlalu banyak kode salah. Silakan login ulang.', 429); }
    return res.error('Kode verifikasi tidak sesuai.', 401);
  }
  store.update('employees', user.id, { totpLastStep: matchedStep });
  twoFactorChallenges.delete(challenge);
  res.success(issueSessionFor(user, ch.isDemo, req), 'Login berhasil');
});
app.post('/api/auth/2fa/recover', (req, res) => {
  const { challenge, code } = req.body || {};
  const ch = twoFactorChallenges.get(challenge);
  if (!ch || ch.expiresAt <= Date.now()) { twoFactorChallenges.delete(challenge); return res.error('Sesi verifikasi kedaluwarsa. Silakan login ulang.', 401); }
  const store = ch.isDemo ? db.demo : db.real;
  const user = store.findById('employees', ch.userId);
  if (!user || !user.totpEnabled || !Array.isArray(user.totpRecoveryHashes)) { twoFactorChallenges.delete(challenge); return res.error('Autentikasi dua faktor sudah diubah. Silakan login ulang.', 401); }
  const normalized = String(code || '').toUpperCase().replace(/[\s-]/g, '');
  const idx = user.totpRecoveryHashes.findIndex(h => verifyPassword(normalized, h));
  if (idx === -1) {
    ch.attempts += 1;
    recordSecurityEvent(req, 'LOGIN_2FA_FAILED', user.id);
    if (ch.attempts >= 5) { twoFactorChallenges.delete(challenge); return res.error('Terlalu banyak kode salah. Silakan login ulang.', 429); }
    return res.error('Kode pemulihan tidak sesuai.', 401);
  }
  const remaining = user.totpRecoveryHashes.filter((_, i) => i !== idx);
  store.update('employees', user.id, { totpRecoveryHashes: remaining });
  twoFactorChallenges.delete(challenge);
  recordAuditEvent(req, '2FA_RECOVERY_USED', 'auth', user.id);
  res.success(issueSessionFor(user, ch.isDemo, req), 'Login berhasil dengan kode pemulihan. Kode tersebut sudah tidak berlaku lagi.');
});

app.post('/api/auth/logout', requireAuth, (req, res) => {
  sessions.delete(req.user.sessionToken);
  recordAuditEvent(req, 'LOGOUT', 'auth', req.user.id);
  res.success(null, 'Logout berhasil');
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const data = safeUser(req.user);
  data.mustChangePassword = req.user.mustChangePassword === true || !req.user.passwordChangedAt;
  res.success(data);
});

app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) {
    return res.error('Kata sandi saat ini dan kata sandi baru wajib diisi.', 400);
  }
  if (String(newPassword).length < 8) {
    return res.error('Kata sandi baru minimal 8 karakter.', 400);
  }
  if (String(newPassword).length > 128) {
    return res.error('Kata sandi baru maksimal 128 karakter.', 400);
  }
  const user = db.findById('employees', req.user.id);
  if (!user || !verifyPassword(currentPassword, user.passwordHash)) {
    return res.error('Kata sandi saat ini tidak sesuai.', 401);
  }
  if (verifyPassword(newPassword, user.passwordHash)) {
    return res.error('Kata sandi baru harus berbeda dari kata sandi saat ini.', 400);
  }
  db.update('employees', user.id, {
    passwordHash: hashPassword(newPassword),
    mustChangePassword: false,
    passwordChangedAt: new Date().toISOString()
  });
  // Fase 2-3 (M3): ganti kata sandi mencabut semua sesi LAIN milik user ini
  // (token yang bocor tidak boleh tetap hidup sesudah pemilik mengganti
  // kata sandinya). Sesi yang sedang dipakai untuk mengganti tetap hidup.
  for (const [token, session] of sessions) {
    if (session.userId === user.id && token !== req.user.sessionToken) sessions.delete(token);
  }
  recordAuditEvent(req, 'CHANGE_PASSWORD', 'auth', user.id);
  res.success(null, 'Kata sandi berhasil diubah.');
});


// ---------- Lupa kata sandi mandiri karyawan (30 Okt 2026) ----------
// Alur 3 langkah mengikuti desain: identifikasi (NIK + email kantor) ->
// kode keamanan 6 digit via email (outbox) -> kata sandi baru + masuk.
// Respons langkah 1 selalu generik agar tidak membocorkan akun terdaftar.
const RESET_CODE_TTL_MS = 10 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 10 * 60 * 1000;
const RESET_RESEND_MS = 45 * 1000;
const resetRequestLog = new Map();
function resetRateOk(key) {
  const now = Date.now();
  const arr = (resetRequestLog.get(key) || []).filter(ts => now - ts < 3600 * 1000);
  resetRequestLog.set(key, arr);
  return arr.length < 5;
}
function resetRateHit(key) {
  const arr = resetRequestLog.get(key) || [];
  arr.push(Date.now());
  resetRequestLog.set(key, arr);
}
function findEmployeeForReset(nik, email) {
  const emailLower = String(email || '').toLowerCase();
  const nikNorm = String(nik || '').trim();
  if (!emailLower || !nikNorm) return null;
  const match = u => !!u && !!u.email && u.email.toLowerCase() === emailLower && String(u.nik || '').trim() === nikNorm && u.active !== false;
  const real = db.real.findOne('employees', match);
  if (real) return { user: real, store: db.real, isDemo: false };
  const demo = db.demo.findOne('employees', match);
  if (demo) return { user: demo, store: db.demo, isDemo: true };
  return null;
}
function sha256Hex(text) { return crypto.createHash('sha256').update(String(text)).digest('hex'); }

app.post('/api/auth/password-reset/request', (req, res) => {
  const { nik, email } = req.body || {};
  if (!nik || !email) return res.error('NIK dan email kantor wajib diisi.', 400);
  const key = clientIp(req) + ':' + String(email).toLowerCase();
  if (!resetRateOk(key)) return res.error('Terlalu banyak permintaan kode. Coba lagi nanti.', 429);
  resetRateHit(key);
  const found = findEmployeeForReset(nik, email);
  if (found) {
    const { user, store } = found;
    const now = Date.now();
    if (!user.resetCodeSentAt || now - Number(user.resetCodeSentAt) >= RESET_RESEND_MS) {
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      store.update('employees', user.id, {
        resetCodeHash: hashPassword(code), resetCodeExpiresAt: now + RESET_CODE_TTL_MS,
        resetCodeSentAt: now, resetCodeAttempts: 0, resetTokenHash: null, resetTokenExpiresAt: null
      });
      const text = 'Halo ' + user.name + ',\n\nKode keamanan untuk mengatur ulang kata sandi akun Xera HR Anda adalah: ' + code + '\n\nKode berlaku 10 menit dan hanya dapat dipakai satu kali. Jangan bagikan kode ini kepada siapa pun, termasuk pihak yang mengaku dari HR atau IT.\n\nBila Anda tidak meminta pengaturan ulang kata sandi, abaikan email ini dan kata sandi Anda tetap sama.\n\nXera HR';
      const html = '<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;color:#0f172a;"><h2 style="color:#29246c;">Reset Kata Sandi Xera HR</h2><p>Halo ' + user.name + ',</p><p>Kode keamanan untuk mengatur ulang kata sandi akun Anda:</p><div style="font-size:32px;font-weight:800;letter-spacing:8px;background:#e3f0fa;border-radius:12px;padding:16px;text-align:center;color:#29246c;">' + code + '</div><p style="font-size:13px;color:#64748b;">Kode berlaku 10 menit dan hanya dapat dipakai satu kali. Jangan bagikan kode ini kepada siapa pun.</p><p style="font-size:13px;color:#64748b;">Bila Anda tidak meminta pengaturan ulang kata sandi, abaikan email ini.</p></div>';
      enqueueOutbox('EMAIL', user.email, 'Kode Keamanan Reset Kata Sandi Xera HR', text, 'password_reset', user.id, html);
      recordAuditEvent(req, 'PASSWORD_RESET_REQUESTED', 'auth', user.id);
    }
  }
  return res.success({ ttlSeconds: RESET_CODE_TTL_MS / 1000, resendAfterSeconds: RESET_RESEND_MS / 1000 }, 'Bila NIK dan email cocok dengan data karyawan, kode keamanan telah dikirim ke email kantor Anda.');
});

app.post('/api/auth/password-reset/verify', (req, res) => {
  const { nik, email, code } = req.body || {};
  const fail = () => res.error('Kode tidak sesuai atau sudah kedaluwarsa.', 401);
  if (!nik || !email || !code) return fail();
  const found = findEmployeeForReset(nik, email);
  if (!found) return fail();
  const { user, store } = found;
  if (!user.resetCodeHash || !user.resetCodeExpiresAt || Date.now() > Number(user.resetCodeExpiresAt)) return fail();
  if (Number(user.resetCodeAttempts || 0) >= 5) {
    store.update('employees', user.id, { resetCodeHash: null, resetCodeExpiresAt: null, resetCodeAttempts: 0 });
    return fail();
  }
  if (!verifyPassword(String(code), user.resetCodeHash)) {
    store.update('employees', user.id, { resetCodeAttempts: Number(user.resetCodeAttempts || 0) + 1 });
    return fail();
  }
  const token = crypto.randomBytes(32).toString('hex');
  store.update('employees', user.id, {
    resetCodeHash: null, resetCodeExpiresAt: null, resetCodeAttempts: 0,
    resetTokenHash: sha256Hex(token), resetTokenExpiresAt: Date.now() + RESET_TOKEN_TTL_MS
  });
  recordAuditEvent(req, 'PASSWORD_RESET_VERIFIED', 'auth', user.id);
  return res.success({ resetToken: token }, 'Kode terverifikasi. Silakan buat kata sandi baru.');
});

app.post('/api/auth/password-reset/confirm', (req, res) => {
  const { resetToken, newPassword, kickOthers } = req.body || {};
  if (!resetToken || !newPassword) return res.error('Token dan kata sandi baru wajib diisi.', 400);
  const pw = String(newPassword);
  if (pw.length < 8) return res.error('Kata sandi baru minimal 8 karakter.', 400);
  if (pw.length > 128) return res.error('Kata sandi baru maksimal 128 karakter.', 400);
  if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/[0-9]/.test(pw) || !/[^A-Za-z0-9]/.test(pw)) {
    return res.error('Kata sandi baru wajib memuat huruf besar, huruf kecil, angka, dan simbol.', 400);
  }
  const tokenHash = sha256Hex(resetToken);
  const match = u => !!u && u.resetTokenHash === tokenHash && u.resetTokenExpiresAt && Date.now() <= Number(u.resetTokenExpiresAt) && u.active !== false;
  let user = db.real.findOne('employees', match);
  let store = db.real, isDemo = false;
  if (!user) { user = db.demo.findOne('employees', match); store = db.demo; isDemo = true; }
  if (!user) return res.error('Sesi pengaturan ulang tidak valid atau sudah kedaluwarsa. Ulangi dari langkah pertama.', 401);
  store.update('employees', user.id, {
    passwordHash: hashPassword(pw), mustChangePassword: false, passwordChangedAt: new Date().toISOString(),
    resetTokenHash: null, resetTokenExpiresAt: null, resetCodeHash: null, resetCodeExpiresAt: null, resetCodeAttempts: 0
  });
  if (kickOthers !== false) {
    for (const [token, session] of sessions) if (session.userId === user.id) sessions.delete(token);
  }
  recordAuditEvent(req, 'PASSWORD_RESET_COMPLETED', 'auth', user.id);
  recordSecurityEvent(req, 'PASSWORD_RESET_COMPLETED', user.id);
  if (user.totpEnabled) {
    const challenge = issueTwoFactorChallenge(user, isDemo);
    return res.success({ requires2fa: true, challenge }, 'Kata sandi baru tersimpan. Verifikasi dua faktor diperlukan.');
  }
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId: user.id, demo: isDemo, createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS, ip: clientIp(req) });
  const userData = safeUser(user);
  userData.mustChangePassword = false;
  return res.success({ token, expiresAt: Date.now() + SESSION_TTL_MS, user: userData }, 'Kata sandi baru tersimpan. Selamat datang kembali.');
});
app.get('/api/audit-log', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const resource = req.query.resource;
  const action = req.query.action;
  let rows = requestContext.getStore() === 'demo' ? demoAuditEvents : auditEvents;
  if (resource) rows = rows.filter(e => e.resource === resource);
  if (action) rows = rows.filter(e => e.action === action);
  const out = rows.slice(0, limit);
  // Perkaya lokasi dari IP (cache ip_geo) — event lama ikut terisi.
  await ipGeo.enrichRows(out);
  res.success(out);
});

app.get('/api/security/overview', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), async (req, res) => {
  const now = Date.now();
  const isDemo = requestContext.getStore() === 'demo';
  // Sesi & event keamanan dipisah: demo hanya melihat sesi/event demo; kunci
  // percobaan login gagal (berisi email) tidak ditampilkan ke konteks demo.
  const activeSessions = [...sessions.values()].filter(s => s.expiresAt > now && !!s.demo === isDemo).map(s => ({ userId: s.userId, createdAt: s.createdAt, expiresAt: s.expiresAt, ip: s.ip }));
  const failedLogins = isDemo ? [] : [...loginFailures.entries()].map(([key, value]) => ({ key: key.replace(/:.+$/, ':masked'), count: value.count, resetAt: value.resetAt }));
  const recentEvents = securityStore().slice(0, 100);
  // Lokasi akses per IP untuk event keamanan + sesi aktif.
  await ipGeo.enrichRows(recentEvents);
  await ipGeo.enrichRows(activeSessions);
  res.success({ activeSessions, failedLogins, recentEvents, policy: { sessionHours: 8, loginMaxFailures: LOGIN_MAX_FAILURES, loginWindowMinutes: 15 } });
});

app.get('/api/security/events', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  const out = securityStore().slice(0, limit);
  await ipGeo.enrichRows(out);
  res.success(out);
});

// IP lookup manual dari Pusat Keamanan / Audit Log: lokasi + ISP sebuah IP.
app.get('/api/security/ip-lookup', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), async (req, res) => {
  const ip = String(req.query.ip || '').trim();
  if (!ip || ip.length > 45 || !/^[0-9a-fA-F.:]+$/.test(ip)) return res.error('Alamat IP tidak valid.', 400);
  const geo = await ipGeo.lookupGeo(ip);
  if (!geo) return res.error('Lookup lokasi IP gagal. Coba lagi nanti.', 502);
  res.success({ ...geo, location: ipGeo.geoLabel(geo) });
});

app.delete('/api/security/sessions/:userId', requireRoles('SUPERADMIN'), (req, res) => {
  let revoked = 0;
  for (const [token, session] of sessions) if (session.userId === req.params.userId) { sessions.delete(token); revoked++; }
  recordSecurityEvent(req, 'SESSIONS_REVOKED', req.params.userId, { count: revoked });
  res.success({ revoked }, 'Session berhasil dicabut');
});

app.post('/api/admin/backup', requireRoles('SUPERADMIN'), (req, res) => {
  const dest = createBackup('manual');
  if (!dest) return res.error('Backup gagal dibuat.', 500);
  recordAuditEvent(req, 'BACKUP', 'system', path.basename(dest));
  res.success({ folder: path.basename(dest) }, 'Backup data berhasil dibuat.');
});

function dirSizeBytes(dir) {
  let total = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      const st = fs.statSync(p);
      if (st.isDirectory()) total += dirSizeBytes(p);
      else total += st.size;
    }
  } catch (_) { /* ignore unreadable entries */ }
  return total;
}
app.get('/api/admin/backups', requireRoles('SUPERADMIN'), (req, res) => {
  let list = [];
  try {
    list = fs.readdirSync(BACKUP_DIR)
      .filter(d => fs.statSync(path.join(BACKUP_DIR, d)).isDirectory())
      .sort().reverse()
      .map(d => {
        const full = path.join(BACKUP_DIR, d);
        return {
          folder: d,
          files: fs.readdirSync(full).length,
          sizeBytes: dirSizeBytes(full),
          createdAt: fs.statSync(full).mtime.toISOString()
        };
      });
  } catch (_) { list = []; }
  res.success(list);
});

// Restore a backup directory into the live data dir. SUPERADMIN only.
// A safety backup is created FIRST; the name is strictly validated to block
// path traversal; only .json/.ndjson data files are copied back.
app.post('/api/admin/backups/restore', requireRoles('SUPERADMIN'), (req, res) => {
  const { name } = req.body;
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(name) || name.includes('..')) {
    return res.error('Nama backup tidak valid.', 400);
  }
  const src = path.join(BACKUP_DIR, name);
  let st;
  try { st = fs.statSync(src); } catch (_) { st = null; }
  if (!st || !st.isDirectory()) return res.error('Backup tidak ditemukan.', 404);

  const safety = createBackup('pre-restore');
  if (!safety) return res.error('Backup keselamatan gagal dibuat — restore dibatalkan.', 500);

  let restored = 0;
  try {
    for (const f of fs.readdirSync(src)) {
      if ((f.endsWith('.json') || f.endsWith('.ndjson')) && !f.includes('.tmp.') && !f.includes('.corrupt-')) {
        fs.copyFileSync(path.join(src, f), path.join(DATA_DIR, f));
        restored++;
      }
    }
    // Kunci 2FA kembali dari snapshot bila ada (A9) — dan cache kunci di memori
    // dibuang supaya verifikasi berikutnya membaca file yang baru direstore,
    // bukan kunci lama yang masih tercache.
    const snapKey = path.join(src, '.totp-key');
    if (fs.existsSync(snapKey)) {
      fs.copyFileSync(snapKey, TOTP_KEY_PATH);
      try { fs.chmodSync(TOTP_KEY_PATH, 0o600); } catch (_) {}
      _totpKey = null;
      restored++;
    }
  } catch (e) {
    return res.error('Restore gagal: ' + e.message, 500);
  }
  db.invalidateAll();
  recordAuditEvent(req, 'RESTORE', 'system', name, { restoredFiles: restored, safetyBackup: path.basename(safety) });
  res.success(
    { restoredFiles: restored, safetyBackup: path.basename(safety) },
    `Restore selesai: ${restored} file dikembalikan dari "${name}". Backup keselamatan: ${path.basename(safety)}.`
  );
});

app.use(async (req, res, next) => {
  if (req.pathname.startsWith('/api/') && !PUBLIC_ROUTES.has(req.pathname) && !PUBLIC_PREFIXES.some(p => req.pathname.startsWith(p))) return requireAuth(req, res, next);
  return next();
});

// ==================== EMPLOYEES CRUD ROUTES ====================
app.get('/api/employees', (req, res) => {
  let list = db.find('employees')
    .filter(emp => isSelfOrPrivileged(req, emp.id) || ['HR', 'FINANCE', 'SUPERADMIN'].includes(req.user.role));
  const q = String(req.query.q || '').trim().toLowerCase();
  if (q) {
    list = list.filter(emp => [emp.name, emp.email, emp.department, emp.nik, emp.roleTitle]
      .some(v => String(v || '').toLowerCase().includes(q)));
  }
  res.success(applyPageQuery(req, res, list.map(e => employeeForViewer(e, req.user.role))));
});

app.get('/api/employees/:id', (req, res) => {
  const emp = db.findById('employees', req.params.id);
  if (!emp) return res.error('Karyawan tidak ditemukan', 404);
  if (!isSelfOrPrivileged(req, emp.id)) return res.error('Forbidden', 403);
  res.success(employeeForViewer(emp, req.user.role));
});

app.post('/api/employees', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { nik, name, email, role, roleTitle, department, phone, salary, leaveBalance, ...extra } = req.body;
  if (!name || !email || !role || !department) {
    return res.error('Data karyawan tidak lengkap.', 400);
  }
  if (!ROLE_SET.has(role)) return res.error('Role tidak valid', 400);
  // Eskalasi yang terkonfirmasi di audit: HR boleh membuat karyawan apa pun
  // KECUALI SUPERADMIN — hanya SUPERADMIN yang boleh membuat SUPERADMIN.
  if (role === 'SUPERADMIN' && req.user.role !== 'SUPERADMIN') {
    return res.error('Hanya Superadmin yang boleh membuat akun Superadmin.', 403);
  }

  const existing = db.findOne('employees', e => e.email.toLowerCase() === email.toLowerCase());
  if (existing) {
    return res.error('Email sudah terdaftar untuk karyawan lain.', 400);
  }

  const count = db.find('employees').length + 1;
  let supervisorId = null;
  if (extra.supervisorId) {
    const sup = db.findById('employees', extra.supervisorId);
    if (!sup) return res.error('Atasan tidak ditemukan.', 400);
    supervisorId = sup.id;
  }
  const initialPassword = generateInitialPassword();
  const newEmp = db.insert('employees', {
    nik: nik || `XHR-2026-${String(count).padStart(3, '0')}`,
    name,
    email,
    passwordHash: hashPassword(initialPassword),
    mustChangePassword: true,
    role,
    roleTitle: roleTitle || `${role} Staff`,
    department,
    phone: phone || '-',
    joinDate: extra.joinDate || jakartaParts().date,
    leaveBalance: Number(leaveBalance) || 12,
    salary: Number(salary) || 8000000,
    avatar: extra.avatar || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
    birthPlace: extra.birthPlace || 'Jakarta',
    birthDate: extra.birthDate || '1995-01-01',
    gender: extra.gender || 'Laki-laki',
    bloodType: extra.bloodType || 'O',
    religion: extra.religion || 'Islam',
    maritalStatus: extra.maritalStatus || 'Belum Menikah',
    nikKtp: extra.nikKtp || '3171000000000001',
    addressKtp: extra.addressKtp || 'Jakarta',
    addressDomisili: extra.addressDomisili || extra.addressKtp || 'Jakarta',
    city: extra.city || 'Jakarta',
    postalCode: extra.postalCode || '10110',
    emergencyContactName: extra.emergencyContactName || '-',
    emergencyContactRel: extra.emergencyContactRel || '-',
    emergencyContactPhone: extra.emergencyContactPhone || '-',
    familyMembers: extra.familyMembers || [],
    bankName: extra.bankName || 'Bank Central Asia (BCA)',
    bankAccountNumber: extra.bankAccountNumber || '-',
    bankAccountHolder: extra.bankAccountHolder || name,
    npwp: extra.npwp || '-',
    bpjsTkNumber: extra.bpjsTkNumber || '-',
    bpjsKesNumber: extra.bpjsKesNumber || '-',
    employmentStatus: extra.employmentStatus || 'PKWTT (Karyawan Tetap)',
    workLocation: extra.workLocation || 'Kantor Pusat Jakarta',
    placementLocationId: extra.placementLocationId || extra.homeLocationId || null,
    homeLocationId: extra.placementLocationId || extra.homeLocationId || null,
    supervisorId,
    active: true,
    allowAllLocations: !!extra.allowAllLocations
  });
  ensurePosition(newEmp.roleTitle);

  recordAuditEvent(req, 'CREATE', 'employee', newEmp.id, { email: newEmp.email, role: newEmp.role });
  res.success({ ...publicEmployee(newEmp), initialPassword }, 'Karyawan baru berhasil ditambahkan');
});

// Ganti foto profil sendiri (semua peran login) — satu-satunya field yang boleh diubah sendiri.
app.put('/api/employees/me/avatar', (req, res) => {
  const { avatar } = req.body || {};
  if (typeof avatar !== 'string' || !avatar.startsWith('data:image/')) return res.error('Format avatar tidak valid.', 400);
  if (avatar.length > 700000) return res.error('Ukuran foto terlalu besar (maks ~500 KB).', 400);
  const updated = db.update('employees', req.user.id, { avatar });
  if (!updated) return res.error('Karyawan tidak ditemukan', 404);
  recordAuditEvent(req, 'UPDATE', 'employee', req.user.id, { field: 'avatar' });
  res.success({ avatar }, 'Foto profil berhasil diperbarui.');
});

app.put('/api/employees/:id', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { id } = req.params;
  const existing = db.findById('employees', id);
  if (!existing) return res.error('Karyawan tidak ditemukan', 404);

  const allowed = ['name','email','roleTitle','department','phone','joinDate','leaveBalance','salary','avatar','birthPlace','birthDate','gender','bloodType','religion','maritalStatus','addressKtp','addressDomisili','city','postalCode','emergencyContactName','emergencyContactRel','emergencyContactPhone','familyMembers','bankName','bankAccountNumber','bankAccountHolder','npwp','bpjsTkNumber','bpjsKesNumber','employmentStatus','contractEndDate','probationEndDate','workLocation','homeLocationId','placementLocationId','supervisorId','allowAllLocations','leaveDebt','branchId'];
  const updates = Object.fromEntries(Object.entries(req.body).filter(([key]) => allowed.includes(key)));
  if (updates.role && !ROLE_SET.has(updates.role)) return res.error('Role tidak valid', 400);
  if (updates.supervisorId !== undefined) {
    if (updates.supervisorId === '' ) updates.supervisorId = null;
    try { validateSupervisor(id, updates.supervisorId); }
    catch (e) { return res.error(e.message, 400); }
  }
  // Placement and its legacy alias always move together.
  if (updates.placementLocationId !== undefined) updates.homeLocationId = updates.placementLocationId;
  else if (updates.homeLocationId !== undefined) updates.placementLocationId = updates.homeLocationId;
  if (updates.placementLocationId) {
    const loc = db.findById('locations', updates.placementLocationId);
    if (!loc) return res.error('Lokasi penempatan tidak ditemukan', 400);
  }
  const oldPlacementId = placementIdOf(existing);
  const updated = db.update('employees', id, updates);
  recordAuditEvent(req, 'UPDATE', 'employee', id, { fields: Object.keys(updates) });
  // A placement change re-syncs attendance immediately — tell the employee.
  const newPlacementId = placementIdOf(updated);
  if (newPlacementId !== oldPlacementId && String(req.user.id) !== String(id)) {
    const loc = newPlacementId ? db.findById('locations', newPlacementId) : null;
    notifyUser(id, 'SYSTEM_ALERT', 'Lokasi penempatan Anda diperbarui',
      loc
        ? `Anda kini ditempatkan di ${loc.name}. Presensi Anda otomatis divalidasi ke lokasi kantor tersebut.`
        : 'Penempatan lokasi Anda dikosongkan. Presensi Anda kini dapat dilakukan di lokasi kantor aktif mana pun.',
      id);
  }
  res.success(publicEmployee(updated), 'Data profil karyawan berhasil diperbarui');
});

app.delete('/api/employees/:id', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { id } = req.params;
  const ok = db.delete('employees', id);
  if (!ok) return res.error('Karyawan tidak ditemukan', 404);
  recordAuditEvent(req, 'DELETE', 'employee', id);
  res.success(null, 'Karyawan berhasil dihapus dari direktori');
});

// ==================== ORGANIZATION CHART ====================
const orgReadRoles = requireRoles('HR', 'SUPERADMIN', 'MANAGER', 'SPV');
function orgNodeOf(e) {
  return { id: e.id, name: e.name, roleTitle: e.roleTitle, role: e.role, department: e.department, supervisorId: e.supervisorId || null, avatar: e.avatar };
}
app.get('/api/org/chart', orgReadRoles, (req, res) => {
  res.success(db.find('employees').map(orgNodeOf));
});
// Every logged-in employee can see their own chain of supervisors.
app.get('/api/org/my-chain', (req, res) => {
  const me = db.findById('employees', req.user.id);
  if (!me) return res.error('Karyawan tidak ditemukan', 404);
  res.success(supervisorChain(me).map(orgNodeOf));
});

// ==================== USER & ROLE MANAGEMENT ====================
// Write actions are SUPERADMIN-only; HR may view (read-only in the UI).
const userAdminRoles = requireRoles('SUPERADMIN');
app.get('/api/users', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  res.success(db.find('employees').map(e => ({
    id: e.id, name: e.name, email: e.email, role: e.role, roleTitle: e.roleTitle,
    department: e.department, active: e.active !== false,
    mustChangePassword: !!e.mustChangePassword, placementLocationId: placementIdOf(e)
  })));
});
app.patch('/api/users/:id', userAdminRoles, (req, res) => {
  const { id } = req.params;
  const target = db.findById('employees', id);
  if (!target) return res.error('Karyawan tidak ditemukan', 404);
  if (String(id) === String(req.user.id)) {
    return res.error('Anda tidak dapat mengubah akun Anda sendiri dari sini.', 400);
  }
  const updates = {};
  if (req.body.role !== undefined) {
    if (!ROLE_SET.has(req.body.role)) return res.error('Role tidak valid', 400);
    updates.role = req.body.role;
  }
  if (req.body.active !== undefined) updates.active = !!req.body.active;
  if (Object.keys(updates).length === 0) return res.error('Tidak ada perubahan.', 400);
  const updated = db.update('employees', id, updates);
  recordAuditEvent(req, 'UPDATE', 'user', id, updates);
  res.success({ id: updated.id, role: updated.role, active: updated.active !== false }, 'Akun berhasil diperbarui.');
});
app.post('/api/users/:id/reset-password', userAdminRoles, (req, res) => {
  const { id } = req.params;
  const target = db.findById('employees', id);
  if (!target) return res.error('Karyawan tidak ditemukan', 404);
  const initialPassword = generateInitialPassword();
  db.update('employees', id, { passwordHash: hashPassword(initialPassword), mustChangePassword: true });
  recordAuditEvent(req, 'RESET_PASSWORD', 'user', id);
  res.success({ initialPassword }, 'Password berhasil di-reset ke kata sandi acak baru. Sampaikan kata sandi awal berikut ke pengguna (hanya tampil sekali).');
});

// ==================== ATTENDANCE ROUTES ====================
app.get('/api/attendance', (req, res) => {
  const { startDate, endDate, month } = req.query;
  let requestedEmployeeId = req.user.role === 'EMPLOYEE' ? req.user.id : req.query.employeeId;
  let list = db.find('attendance');
  // SPV/MANAGER: bila meminta karyawan tertentu di luar timnya -> 403;
  // tanpa filter -> hanya timnya (satu departemen atau bawahan langsung).
  // HR/FINANCE/SUPERADMIN tetap tanpa batas (kebutuhan payroll & audit).
  const team = teamEmployeeIdsFor(req.user);
  if (team !== null) {
    if (requestedEmployeeId) {
      if (!team.has(requestedEmployeeId)) return res.error('Anda hanya dapat melihat absensi tim Anda.', 403);
    } else {
      list = list.filter(a => team.has(a.employeeId));
    }
  }
  const employeeId = requestedEmployeeId;

  if (employeeId) {
    list = list.filter(a => a.employeeId === employeeId);
  }
  if (startDate && endDate) {
    list = list.filter(a => a.date >= startDate && a.date <= endDate);
  } else if (month) {
    list = list.filter(a => a.date.startsWith(month));
  }

  res.success(applyPageQuery(req, res, list));
});

// ==================== SHIFTS ====================
// Reads are open to every logged-in user (server filters by role); writes are
// HR/SUPERADMIN only.
const shiftWriteRoles = requireRoles('HR', 'SUPERADMIN');
function validTimeHHMM(v) {
  return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
}
app.get('/api/shifts', (req, res) => {
  res.success(db.find('shifts'));
});
app.post('/api/shifts', shiftWriteRoles, (req, res) => {
  const { name, startTime, endTime } = req.body;
  if (!name || !validTimeHHMM(startTime) || !validTimeHHMM(endTime)) {
    return res.error('Nama dan jam mulai/selesai (HH:MM) wajib diisi dengan benar.', 400);
  }
  const created = db.insert('shifts', { name: String(name).slice(0, 80), startTime, endTime });
  recordAuditEvent(req, 'CREATE', 'shift', created.id, { name: created.name });
  res.success(created, 'Shift berhasil dibuat.');
});
app.patch('/api/shifts/:id', shiftWriteRoles, (req, res) => {
  const updates = {};
  if (req.body.name !== undefined) updates.name = String(req.body.name).slice(0, 80);
  if (req.body.startTime !== undefined) {
    if (!validTimeHHMM(req.body.startTime)) return res.error('Jam mulai tidak valid (HH:MM).', 400);
    updates.startTime = req.body.startTime;
  }
  if (req.body.endTime !== undefined) {
    if (!validTimeHHMM(req.body.endTime)) return res.error('Jam selesai tidak valid (HH:MM).', 400);
    updates.endTime = req.body.endTime;
  }
  const updated = db.update('shifts', req.params.id, updates);
  if (!updated) return res.error('Shift tidak ditemukan', 404);
  recordAuditEvent(req, 'UPDATE', 'shift', req.params.id, { fields: Object.keys(updates) });
  res.success(updated, 'Shift berhasil diperbarui.');
});
app.delete('/api/shifts/:id', shiftWriteRoles, (req, res) => {
  const used = db.find('shift_assignments', a => a.shiftId === req.params.id);
  if (used.length > 0) return res.error(`Shift masih dipakai ${used.length} penugasan. Hapus penugasannya dulu.`, 400);
  if (!db.delete('shifts', req.params.id)) return res.error('Shift tidak ditemukan', 404);
  recordAuditEvent(req, 'DELETE', 'shift', req.params.id);
  res.success(null, 'Shift berhasil dihapus.');
});

// Shift assignments: one shift per employee per date (upsert).
app.get('/api/shift-assignments', (req, res) => {
  const { date, month } = req.query;
  let list = db.find('shift_assignments');
  const role = req.user.role;
  if (role === 'EMPLOYEE') {
    list = list.filter(a => a.employeeId === req.user.id);
  } else if (role === 'SPV' || role === 'MANAGER') {
    const dept = req.user.department;
    list = list.filter(a => a.employeeId === req.user.id || a.department === dept);
  }
  if (date) list = list.filter(a => a.date === date);
  else if (month) list = list.filter(a => a.date && a.date.startsWith(month));
  list.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const shiftById = Object.fromEntries(db.find('shifts').map(s => [s.id, s]));
  res.success(list.map(a => ({ ...a, shift: shiftById[a.shiftId] || null })));
});
app.post('/api/shift-assignments', shiftWriteRoles, (req, res) => {
  const { employeeId, date, shiftId } = req.body;
  const emp = db.findById('employees', employeeId);
  if (!emp) return res.error('Karyawan tidak ditemukan.', 400);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.error('Tanggal tidak valid (YYYY-MM-DD).', 400);
  const shift = db.findById('shifts', shiftId);
  if (!shift) return res.error('Shift tidak ditemukan.', 400);
  const existing = db.findOne('shift_assignments', a => a.employeeId === employeeId && a.date === date);
  const saved = existing
    ? db.update('shift_assignments', existing.id, { shiftId })
    : db.insert('shift_assignments', { employeeId, employeeName: emp.name, department: emp.department, date, shiftId });
  recordAuditEvent(req, existing ? 'UPDATE' : 'CREATE', 'shift_assignment', saved.id, { employeeId, date, shiftId });
  res.success(saved, 'Penugasan shift berhasil disimpan.');
});
app.delete('/api/shift-assignments/:id', shiftWriteRoles, (req, res) => {
  if (!db.delete('shift_assignments', req.params.id)) return res.error('Penugasan tidak ditemukan', 404);
  recordAuditEvent(req, 'DELETE', 'shift_assignment', req.params.id);
  res.success(null, 'Penugasan shift dihapus.');
});

// ==================== ROLLING SHIFT: POLA, GENERATE, TUKAR, PENGINGAT (Gelombang 21 Okt) ====================
function isNightShift(shift) {
  if (!shift || !shift.startTime || !shift.endTime) return false;
  return shift.endTime <= shift.startTime || shift.startTime >= '21:00';
}
const shiftPatternReadRoles = requireRoles('HR', 'SUPERADMIN', 'MANAGER', 'SPV');

app.get('/api/shift-patterns', shiftPatternReadRoles, (req, res) => res.success(db.find('shift_patterns')));

app.post('/api/shift-patterns', shiftWriteRoles, (req, res) => {
  const { name, sequence } = req.body || {};
  if (!name || !String(name).trim()) return res.error('Nama pola wajib diisi.', 400);
  if (!Array.isArray(sequence) || sequence.length < 2 || sequence.length > 31) {
    return res.error('Urutan pola harus berisi 2–31 hari.', 400);
  }
  const shiftIds = new Set(db.find('shifts').map(s => s.id));
  for (const entry of sequence) {
    if (entry !== 'OFF' && !shiftIds.has(entry)) return res.error('Urutan pola memuat shift yang tidak dikenal: ' + entry, 400);
  }
  const created = db.insert('shift_patterns', {
    name: String(name).trim().slice(0, 80),
    cycleDays: sequence.length,
    sequence,
    createdBy: req.user.id
  });
  recordAuditEvent(req, 'CREATE', 'shift_pattern', created.id, { name: created.name, cycleDays: created.cycleDays });
  res.success(created, 'Pola rolling shift dibuat.');
});

app.delete('/api/shift-patterns/:id', shiftWriteRoles, (req, res) => {
  if (!db.delete('shift_patterns', req.params.id)) return res.error('Pola tidak ditemukan', 404);
  recordAuditEvent(req, 'DELETE', 'shift_pattern', req.params.id);
  res.success(null, 'Pola rolling shift dihapus.');
});

// Terapkan pola ke banyak karyawan untuk rentang tanggal (maks 92 hari).
// Hari 'OFF' menghapus/melewati penugasan; penugasan lama dilewati kecuali overwrite.
app.post('/api/shift-patterns/:id/apply', shiftWriteRoles, (req, res) => {
  const pattern = db.findById('shift_patterns', req.params.id);
  if (!pattern) return res.error('Pola tidak ditemukan', 404);
  const { employeeIds, startDate, endDate, overwrite } = req.body || {};
  if (!Array.isArray(employeeIds) || !employeeIds.length) return res.error('Pilih minimal satu karyawan.', 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(endDate || '') || endDate < startDate) {
    return res.error('Rentang tanggal tidak valid.', 400);
  }
  const days = Math.round((new Date(endDate + 'T00:00:00') - new Date(startDate + 'T00:00:00')) / 864e5) + 1;
  if (days > 92) return res.error('Rentang maksimal 92 hari sekali terapkan.', 400);
  let created = 0, updated = 0, skipped = 0, offDays = 0;
  const t0 = new Date(startDate + 'T00:00:00').getTime();
  for (const empId of employeeIds.slice(0, 100)) {
    const emp = db.findById('employees', empId);
    if (!emp) { skipped++; continue; }
    for (let i = 0; i < days; i++) {
      const date = new Date(t0 + i * 864e5).toISOString().slice(0, 10);
      const entry = pattern.sequence[i % pattern.cycleDays];
      const existing = db.findOne('shift_assignments', a => a.employeeId === empId && a.date === date);
      if (entry === 'OFF') {
        if (existing && overwrite) { db.delete('shift_assignments', existing.id); updated++; }
        else offDays++;
        continue;
      }
      if (existing) {
        if (overwrite) { db.update('shift_assignments', existing.id, { shiftId: entry, patternId: pattern.id }); updated++; }
        else skipped++;
      } else {
        db.insert('shift_assignments', { employeeId: empId, employeeName: emp.name, department: emp.department, date, shiftId: entry, patternId: pattern.id });
        created++;
      }
    }
  }
  recordAuditEvent(req, 'APPLY_PATTERN', 'shift_pattern', pattern.id, { created, updated, skipped, employees: employeeIds.length, startDate, endDate });
  res.success({ created, updated, skipped, offDays }, `Pola diterapkan: ${created} jadwal baru, ${updated} diperbarui, ${skipped} dilewati.`);
});

// ==================== OFFICE TIME / POLA SHIFT (Kolabo HRM, 28 Okt 2026) ====================
// Pola Office Time ala Kolabo: JADWAL PER HARI (bukan satu jam tetap), hari
// libur per hari, toleransi telat per pola, status aktif. Ini BERBEDA dari
// 'shifts' (satu jam mulai/selesai) dan 'shift_patterns' (rolling per tanggal):
// satu karyawan ditugaskan ke SATU pola, dan absensinya dinilai terhadap
// jadwal pola itu pada hari tersebut. Roster grid mingguan, rotasi otomatis,
// dan tukar shift mandiri SENGAJA tidak dibangun di sini (di luar cakupan).
const OT_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const OT_DAY_LABELS = { sun: 'Minggu', mon: 'Senin', tue: 'Selasa', wed: 'Rabu', thu: 'Kamis', fri: 'Jumat', sat: 'Sabtu' };
const officeTimeWriteRoles = requireRoles('HR', 'SUPERADMIN');
const officeTimeReadRoles = requireRoles('HR', 'SUPERADMIN', 'MANAGER', 'SPV');
function normalizeOfficeSchedule(input) {
  const src = (input && typeof input === 'object') ? input : {};
  const schedule = {};
  for (const day of OT_DAYS) {
    const entry = src[day];
    if (!entry) { schedule[day] = null; continue; }
    const start = entry.start !== undefined ? entry.start : entry.mulai;
    const end = entry.end !== undefined ? entry.end : entry.selesai;
    if (!start && !end) { schedule[day] = null; continue; }
    if (!validTimeHHMM(start) || !validTimeHHMM(end)) return null;
    schedule[day] = { start, end };
  }
  return schedule;
}
function officeTimeScheduleFor(pattern, dateStr) {
  if (!pattern || pattern.active === false || !pattern.schedule) return null;
  const parts = String(dateStr || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  const wd = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay();
  const entry = pattern.schedule[OT_DAYS[wd]];
  return entry && entry.start ? entry : null;
}
function officeTimeContext() {
  const patterns = db.find('office_times');
  const byId = Object.fromEntries(patterns.map(p => [p.id, p]));
  const byEmployee = new Map(db.find('office_time_assignments').map(a => [a.employeeId, byId[a.officeTimeId] || null]));
  return { byId, byEmployee };
}
function officeTimeToPublic(p) {
  if (!p) return null;
  const members = db.find('office_time_assignments', a => a.officeTimeId === p.id);
  return { ...p, memberCount: members.length, members: members.map(m => ({ id: m.id, employeeId: m.employeeId, employeeName: m.employeeName, department: m.department })) };
}

app.get('/api/office-times', officeTimeReadRoles, (req, res) => {
  res.success(db.find('office_times').map(officeTimeToPublic));
});
app.get('/api/office-times/my', (req, res) => {
  const asg = db.findOne('office_time_assignments', a => a.employeeId === req.user.id);
  const pattern = asg ? db.findById('office_times', asg.officeTimeId) : null;
  res.success(pattern ? { assignment: asg, pattern, today: officeTimeScheduleFor(pattern, jakartaParts().date) } : null);
});
app.get('/api/office-times/template', officeTimeReadRoles, (req, res) => {
  const header = ['Nama', 'Toleransi Telat (menit)', 'Aktif',
    'Senin Mulai', 'Senin Selesai', 'Selasa Mulai', 'Selasa Selesai', 'Rabu Mulai', 'Rabu Selesai',
    'Kamis Mulai', 'Kamis Selesai', 'Jumat Mulai', 'Jumat Selesai', 'Sabtu Mulai', 'Sabtu Selesai',
    'Minggu Mulai', 'Minggu Selesai'].join(',');
  const example = ['Shift Pagi Kantor', '15', 'YA', '08:00', '17:00', '08:00', '17:00', '08:00', '17:00', '08:00', '17:00', '08:00', '17:00', '', '', '', ''].join(',');
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="template-pola-shift.csv"' });
  res.end(header + '\n' + example + '\n');
});
app.post('/api/office-times', officeTimeWriteRoles, (req, res) => {
  const name = String((req.body || {}).name || '').trim();
  if (!name) return res.error('Nama pola wajib diisi.', 400);
  const schedule = normalizeOfficeSchedule((req.body || {}).schedule);
  if (!schedule) return res.error('Jadwal per hari tidak valid (pakai HH:MM; kosongkan hari libur).', 400);
  if (!Object.values(schedule).some(Boolean)) return res.error('Minimal satu hari kerja harus diisi.', 400);
  const tol = Number((req.body || {}).lateToleranceMinutes);
  const created = db.insert('office_times', {
    name: name.slice(0, 80),
    schedule,
    lateToleranceMinutes: Number.isFinite(tol) ? Math.min(120, Math.max(0, Math.round(tol))) : 15,
    active: (req.body || {}).active !== false,
    createdBy: req.user.id
  });
  recordAuditEvent(req, 'CREATE', 'office_time', created.id, { name: created.name });
  res.success(officeTimeToPublic(created), 'Pola shift berhasil dibuat.');
});
app.patch('/api/office-times/:id', officeTimeWriteRoles, (req, res) => {
  const updates = {};
  if (req.body.name !== undefined) {
    if (!String(req.body.name).trim()) return res.error('Nama pola wajib diisi.', 400);
    updates.name = String(req.body.name).trim().slice(0, 80);
  }
  if (req.body.schedule !== undefined) {
    const schedule = normalizeOfficeSchedule(req.body.schedule);
    if (!schedule) return res.error('Jadwal per hari tidak valid (pakai HH:MM; kosongkan hari libur).', 400);
    updates.schedule = schedule;
  }
  if (req.body.lateToleranceMinutes !== undefined) {
    const tol = Number(req.body.lateToleranceMinutes);
    if (!Number.isFinite(tol)) return res.error('Toleransi telat harus angka menit.', 400);
    updates.lateToleranceMinutes = Math.min(120, Math.max(0, Math.round(tol)));
  }
  if (req.body.active !== undefined) updates.active = req.body.active !== false;
  const updated = db.update('office_times', req.params.id, updates);
  if (!updated) return res.error('Pola shift tidak ditemukan', 404);
  recordAuditEvent(req, 'UPDATE', 'office_time', req.params.id, { fields: Object.keys(updates) });
  res.success(officeTimeToPublic(updated), 'Pola shift berhasil diperbarui.');
});
app.delete('/api/office-times/:id', officeTimeWriteRoles, (req, res) => {
  const used = db.find('office_time_assignments', a => a.officeTimeId === req.params.id);
  if (used.length > 0) return res.error(`Pola masih dipakai ${used.length} penugasan. Hapus penugasannya dulu.`, 400);
  if (!db.delete('office_times', req.params.id)) return res.error('Pola shift tidak ditemukan', 404);
  recordAuditEvent(req, 'DELETE', 'office_time', req.params.id);
  res.success(null, 'Pola shift berhasil dihapus.');
});
app.get('/api/office-times/:id/members', officeTimeReadRoles, (req, res) => {
  const pattern = db.findById('office_times', req.params.id);
  if (!pattern) return res.error('Pola shift tidak ditemukan', 404);
  res.success(officeTimeToPublic(pattern));
});
app.post('/api/office-times/import', officeTimeWriteRoles, (req, res) => {
  const csv = (req.body || {}).csv;
  if (typeof csv !== 'string' || !csv.trim()) return res.error('Isi CSV wajib diisi.', 400);
  if (csv.length > 2_000_000) return res.error('CSV melebihi batas 2 MB.', 400);
  const text = csv.replace(/^\uFEFF/, '');
  const parseWith = (delim) => {
    const rows = []; let row = []; let field = ''; let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false; }
        else field += ch;
      } else if (ch === '"') inQuotes = true;
      else if (ch === delim) { row.push(field); field = ''; }
      else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else if (ch !== '\r') field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.some(c => String(c).trim() !== ''));
  };
  const firstLine = text.split('\n')[0] || '';
  const parsed = parseWith((firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',');
  if (!parsed.length) return res.error('CSV kosong.', 400);
  if (parsed.length > 5000) return res.error('CSV melebihi batas 5000 baris per impor.', 400);
  const NORM = (s) => String(s || '').trim().toLowerCase().replace(/[\s._-]+/g, ' ');
  const dayCols = {
    mon: ['senin mulai', 'monday start', 'mon start'], monEnd: ['senin selesai', 'monday end', 'mon end'],
    tue: ['selasa mulai', 'tuesday start', 'tue start'], tueEnd: ['selasa selesai', 'tuesday end', 'tue end'],
    wed: ['rabu mulai', 'wednesday start', 'wed start'], wedEnd: ['rabu selesai', 'wednesday end', 'wed end'],
    thu: ['kamis mulai', 'thursday start', 'thu start'], thuEnd: ['kamis selesai', 'thursday end', 'thu end'],
    fri: ['jumat mulai', 'friday start', 'fri start'], friEnd: ['jumat selesai', 'friday end', 'fri end'],
    sat: ['sabtu mulai', 'saturday start', 'sat start'], satEnd: ['sabtu selesai', 'saturday end', 'sat end'],
    sun: ['minggu mulai', 'sunday start', 'sun start'], sunEnd: ['minggu selesai', 'sunday end', 'sun end']
  };
  const cols = { name: -1, tol: -1, active: -1 };
  for (const k of Object.keys(dayCols)) cols[k] = -1;
  const first = parsed[0].map(NORM);
  const hasHeader = first.some(h => ['nama', 'name', 'toleransi telat menit', 'tolerance', 'aktif', 'active', ...Object.values(dayCols).flat()].includes(h));
  if (hasHeader) {
    parsed[0].forEach((h, i) => {
      const n = NORM(h);
      if (cols.name < 0 && ['nama', 'name'].includes(n)) cols.name = i;
      if (cols.tol < 0 && ['toleransi telat menit', 'toleransi', 'tolerance', 'late tolerance minutes', 'late tolerance'].includes(n)) cols.tol = i;
      if (cols.active < 0 && ['aktif', 'active'].includes(n)) cols.active = i;
      for (const k of Object.keys(dayCols)) if (cols[k] < 0 && dayCols[k].includes(n)) cols[k] = i;
    });
  } else { cols.name = 0; cols.tol = 1; cols.active = 2; }
  if (cols.name < 0) return res.error('Kolom Nama wajib ada. Unduh template di halaman Pola Shift.', 400);
  const dataRows = hasHeader ? parsed.slice(1) : parsed;
  const existingByName = new Map(db.find('office_times').map(p => [String(p.name || '').toLowerCase(), p]));
  let created = 0, updated = 0; const errors = [];
  dataRows.forEach((r, idx) => {
    const rowNo = (hasHeader ? 2 : 1) + idx;
    const get = (c) => c >= 0 ? String(r[c] || '').trim() : '';
    const name = get(cols.name);
    if (!name) { errors.push({ row: rowNo, reason: 'Nama wajib diisi.' }); return; }
    const schedule = {};
    let bad = null;
    for (const day of OT_DAYS) {
      const s = get(cols[day]), e = get(cols[day + 'End']);
      if (!s && !e) { schedule[day] = null; continue; }
      if (!validTimeHHMM(s) || !validTimeHHMM(e)) { bad = `Jadwal ${OT_DAY_LABELS[day]} tidak valid (pakai HH:MM).`; break; }
      schedule[day] = { start: s, end: e };
    }
    if (bad) { errors.push({ row: rowNo, reason: bad }); return; }
    if (!Object.values(schedule).some(Boolean)) { errors.push({ row: rowNo, reason: 'Minimal satu hari kerja harus diisi.' }); return; }
    const tolRaw = Number(get(cols.tol));
    const tol = Number.isFinite(tolRaw) && get(cols.tol) !== '' ? Math.min(120, Math.max(0, Math.round(tolRaw))) : 15;
    const activeRaw = get(cols.active).toUpperCase();
    const active = activeRaw === '' ? true : !['TIDAK', 'NONAKTIF', 'NO', 'FALSE', '0'].includes(activeRaw);
    const key = name.toLowerCase();
    const existing = existingByName.get(key);
    if (existing) {
      db.update('office_times', existing.id, { schedule, lateToleranceMinutes: tol, active });
      updated++;
    } else {
      const rec = db.insert('office_times', { name: name.slice(0, 80), schedule, lateToleranceMinutes: tol, active, createdBy: req.user.id });
      existingByName.set(key, rec);
      created++;
    }
  });
  recordAuditEvent(req, 'OFFICE_TIME_IMPORT', 'office_time_import', 'import-' + Date.now(), { created, updated, errors: errors.length });
  res.success({ totalRows: dataRows.length, created, updated, errors }, `Impor selesai: ${created} pola baru, ${updated} pola diperbarui (nama sama), ${errors.length} baris gagal.`);
});

// Penugasan pola ke karyawan: satu pola aktif per karyawan (upsert).
app.get('/api/office-time-assignments', officeTimeReadRoles, (req, res) => {
  const patterns = Object.fromEntries(db.find('office_times').map(p => [p.id, p]));
  res.success(db.find('office_time_assignments').map(a => ({ ...a, pattern: patterns[a.officeTimeId] || null })));
});
app.post('/api/office-time-assignments', officeTimeWriteRoles, (req, res) => {
  const { employeeId, officeTimeId } = req.body || {};
  const emp = db.findById('employees', employeeId);
  if (!emp) return res.error('Karyawan tidak ditemukan.', 400);
  const pattern = db.findById('office_times', officeTimeId);
  if (!pattern) return res.error('Pola shift tidak ditemukan.', 400);
  const existing = db.findOne('office_time_assignments', a => a.employeeId === employeeId);
  const saved = existing
    ? db.update('office_time_assignments', existing.id, { officeTimeId, employeeName: emp.name, department: emp.department })
    : db.insert('office_time_assignments', { employeeId, employeeName: emp.name, department: emp.department, officeTimeId });
  recordAuditEvent(req, existing ? 'UPDATE' : 'CREATE', 'office_time_assignment', saved.id, { employeeId, officeTimeId });
  res.success(saved, 'Penugasan pola shift berhasil disimpan.');
});
app.delete('/api/office-time-assignments/:id', officeTimeWriteRoles, (req, res) => {
  if (!db.delete('office_time_assignments', req.params.id)) return res.error('Penugasan tidak ditemukan', 404);
  recordAuditEvent(req, 'DELETE', 'office_time_assignment', req.params.id);
  res.success(null, 'Penugasan pola shift dihapus.');
});

// ==================== CASH ADVANCE / KASBON (Kolabo HRM, 28 Okt 2026) ====================
// Meniru Kolabo Reimburse & Cash Advance, tapi TERHUBUNG ke reimbursement dan
// payroll Xera yang sudah ada — bukan duplikat reimbursement:
//  - Approval memakai approval engine yang sama (Manager -> Finance, +Director
//    bila nominal > Rp 5.000.000, sama seperti REIMBURSEMENT; bisa ditimpa
//    lewat modul Approval bila HR membuat flow CASH_ADVANCE custom).
//  - Pencairan dicatat via Add Payment (tanggal auto-tercatat; status menjadi
//    PARTIAL bila belum lunas).
//  - Settlement menutup kasbon: bukti pengeluaran + uang kembali tunai +
//    potongan payroll. Potongan payroll HANYA muncul di payroll periode yang
//    dipilih (lihat kalkulasi payroll di computeEmployeePayrollRecord) dan
//    ditandai APPLIED saat periode itu PUBLISHED — tidak pernah dihitung di
//    periode lain, dan tidak pernah mengubah slip yang sudah PUBLISHED.
//  - Batas maksimum per karyawan diatur HR di settings 'cash-advance-config'
//    (default awal Rp 1.000.000 — BUKAN kebijakan perusahaan, hanya nilai
//    awal yang aman dan bisa diubah HR kapan saja; pengajuan di atas batas
//    ditolak dengan pesan yang menyebut batas dan total berjalan karyawan itu).
// Status kasbon: PENDING (diajukan, menunggu approval), APPROVED (disetujui,
// belum dicairkan), PARTIAL (sudah dicairkan sebagian/sepenuhnya tapi masih
// ada sisa), SETTLED (lunas), REJECTED (ditolak).
// Sengaja TIDAK dibangun di sini: Simpan Pinjam, Form Builder, dan
// Visit Expenses/Per Diem yang rinci.
const CA_DEFAULT_MAX = 1000000;
function caConfig() {
  const cfg = db.findOne('settings', s => s.id === 'cash-advance-config') || {};
  const max = Number(cfg.maxPerEmployee);
  return { maxPerEmployee: Number.isFinite(max) && max > 0 ? Math.round(max) : CA_DEFAULT_MAX };
}
function caTotals(advanceId) {
  const disbursed = (db.find('cash_advance_payments') || []).filter(p => p.advanceId === advanceId && p.type === 'DISBURSEMENT').reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const returnedPayments = (db.find('cash_advance_payments') || []).filter(p => p.advanceId === advanceId && p.type === 'RETURN').reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const settlements = db.find('cash_advance_settlements') || [];
  const settled = settlements.filter(s => s.advanceId === advanceId).reduce((s, x) => s + (Number(x.expenseAmount) || 0), 0);
  const returnedSettlements = settlements.filter(s => s.advanceId === advanceId).reduce((s, x) => s + (Number(x.returnedAmount) || 0), 0);
  const deductions = db.find('cash_advance_deductions') || [];
  const payrollPending = deductions.filter(d => d.advanceId === advanceId && d.status === 'PENDING').reduce((s, d) => s + (Number(d.amount) || 0), 0);
  const payrollApplied = deductions.filter(d => d.advanceId === advanceId && d.status === 'APPLIED').reduce((s, d) => s + (Number(d.amount) || 0), 0);
  return {
    disbursed, settled, returned: returnedPayments + returnedSettlements,
    payrollPending, payrollApplied,
    outstanding: disbursed - settled - (returnedPayments + returnedSettlements) - payrollApplied
  };
}
function caEffectiveOutstanding(adv) {
  if (!adv || adv.status === 'REJECTED' || adv.status === 'SETTLED') return 0;
  if ((adv.status === 'PENDING' || adv.status === 'APPROVED') && caTotals(adv.id).disbursed === 0) return Number(adv.amountApproved || adv.amountRequested || 0);
  return Math.max(0, caTotals(adv.id).outstanding);
}
function caRecompute(advId) {
  const adv = db.findById('cash_advances', advId);
  if (!adv) return null;
  const t = caTotals(advId);
  let status = adv.status;
  if (adv.approvalStatus === 'REJECTED') status = 'REJECTED';
  else if (adv.approvalStatus === 'PENDING') status = 'PENDING';
  else if (t.disbursed === 0) status = 'APPROVED';
  else if (t.outstanding > 0) status = 'PARTIAL';
  else status = 'SETTLED';
  const updated = db.update('cash_advances', advId, {
    amountDisbursed: t.disbursed, amountSettled: t.settled, amountReturned: t.returned,
    amountPayrollPending: t.payrollPending, amountPayrollApplied: t.payrollApplied,
    outstanding: Math.max(0, t.outstanding), status
  });
  return updated;
}
function caToPublic(adv) {
  if (!adv) return null;
  const t = caTotals(adv.id);
  const deductions = (db.find('cash_advance_deductions') || []).filter(d => d.advanceId === adv.id);
  return { ...adv, ...t, outstanding: Math.max(0, t.outstanding), deductions };
}
function caToDetail(adv) {
  const base = caToPublic(adv);
  if (!base) return null;
  return {
    ...base,
    payments: (db.find('cash_advance_payments') || []).filter(p => p.advanceId === adv.id).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))),
    settlements: (db.find('cash_advance_settlements') || []).filter(s => s.advanceId === adv.id),
    request: adv.requestId ? db.findById('requests', adv.requestId) : null
  };
}
function caIsPrivileged(req) { return ['HR', 'FINANCE', 'SUPERADMIN'].includes(req.user.role); }
function caValidPeriod(v) { return typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) && Number(v.slice(5, 7)) >= 1 && Number(v.slice(5, 7)) <= 12; }
function caNextMonth(monthStr) {
  const [y, m] = String(monthStr).split('-').map(Number);
  const nm = m === 12 ? 1 : m + 1;
  const ny = m === 12 ? y + 1 : y;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}
function caCsvCell(v) {
  const s = csvSafeText(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

app.get('/api/cash-advances/config', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  res.success(caConfig());
});
app.put('/api/cash-advances/config', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const max = Number((req.body || {}).maxPerEmployee);
  if (!Number.isFinite(max) || max <= 0) return res.error('Batas maksimum per karyawan harus angka lebih dari 0.', 400);
  const existing = db.findOne('settings', s => s.id === 'cash-advance-config');
  const saved = existing
    ? db.update('settings', existing.id, { maxPerEmployee: Math.round(max) })
    : db.insert('settings', { id: 'cash-advance-config', maxPerEmployee: Math.round(max) });
  recordAuditEvent(req, 'UPDATE', 'cash_advance_config', 'cash-advance-config', { maxPerEmployee: Math.round(max) });
  res.success({ maxPerEmployee: saved.maxPerEmployee }, 'Batas kasbon per karyawan berhasil diperbarui.');
});

app.get('/api/cash-advances', (req, res) => {
  let list = db.find('cash_advances');
  if (!caIsPrivileged(req)) list = list.filter(a => a.employeeId === req.user.id);
  else if (req.query.employeeId) list = list.filter(a => a.employeeId === req.query.employeeId);
  if (req.query.status) list = list.filter(a => a.status === String(req.query.status).toUpperCase());
  if (req.query.from) list = list.filter(a => String(a.requestedDate || '').slice(0, 10) >= String(req.query.from));
  if (req.query.to) list = list.filter(a => String(a.requestedDate || '').slice(0, 10) <= String(req.query.to));
  list = list.map(caToPublic).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  res.success(list);
});
app.get('/api/cash-advances/my', (req, res) => {
  const list = db.find('cash_advances', a => a.employeeId === req.user.id)
    .map(caToPublic).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  res.success(list);
});
app.get('/api/cash-advances/export', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  let list = db.find('cash_advances');
  if (req.query.status) list = list.filter(a => a.status === String(req.query.status).toUpperCase());
  if (req.query.employeeId) list = list.filter(a => a.employeeId === req.query.employeeId);
  if (req.query.from) list = list.filter(a => String(a.requestedDate || '').slice(0, 10) >= String(req.query.from));
  if (req.query.to) list = list.filter(a => String(a.requestedDate || '').slice(0, 10) <= String(req.query.to));
  const rows = list.map(caToPublic).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const header = ['Tanggal', 'Karyawan', 'Departemen', 'Alasan', 'Diminta', 'Disetujui', 'Dicairkan', 'Bukti Pengeluaran', 'Dikembalikan', 'Potongan Payroll (Menunggu)', 'Potongan Payroll (Teraplikasi)', 'Sisa', 'Status', 'Periode Potongan'];
  const lines = [header.join(',')];
  for (const r of rows) {
    const dedPeriod = (r.deductions || []).map(d => d.period).join(';');
    lines.push([r.requestedDate || '', r.employeeName || '', r.department || '', r.reason || '', r.amountRequested || 0, r.amountApproved || 0, r.disbursed || 0, r.settled || 0, r.returned || 0, r.payrollPending || 0, r.payrollApplied || 0, r.outstanding || 0, r.status || '', dedPeriod].map(caCsvCell).join(','));
  }
  recordDataExport(req, 'cash-advances', { count: rows.length });
  recordAuditEvent(req, 'EXPORT', 'cash_advances', 'export', { count: rows.length });
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="cash-advance.csv"' });
  res.end(lines.join('\n') + '\n');
});
app.get('/api/cash-advances/:id', (req, res) => {
  const adv = db.findById('cash_advances', req.params.id);
  if (!adv) return res.error('Kasbon tidak ditemukan.', 404);
  if (!caIsPrivileged(req) && adv.employeeId !== req.user.id) return res.error('Forbidden', 403);
  res.success(caToDetail(adv));
});

app.post('/api/cash-advances', (req, res) => {
  const body = req.body || {};
  let target = null;
  if (body.employeeId && body.employeeId !== req.user.id) {
    if (!['HR', 'SUPERADMIN'].includes(req.user.role)) return res.error('Hanya HR/Superadmin yang boleh mengajukan atas nama karyawan lain.', 403);
    target = db.findById('employees', body.employeeId);
    if (!target) return res.error('Karyawan tidak ditemukan.', 400);
  } else {
    target = db.findById('employees', req.user.id) || { id: req.user.id, name: req.user.name, department: req.user.department || 'General' };
  }
  const reason = String(body.reason || '').trim();
  const amount = Number(body.amountRequested);
  if (!reason) return res.error('Alasan kasbon wajib diisi.', 400);
  if (reason.length > 500) return res.error('Alasan maksimal 500 karakter.', 400);
  if (!Number.isFinite(amount) || amount <= 0) return res.error('Nominal yang diminta harus lebih dari 0.', 400);
  const requestedDate = body.requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(body.requestedDate) ? body.requestedDate : jakartaParts().date;
  // Batas per karyawan: total berjalan (pengajuan pending + disetujui yang
  // belum dicairkan + sisa kasbon berjalan) + nominal baru tidak boleh
  // melebihi batas. Kasbon LUNAS dan DITOLAK tidak dihitung.
  const cfg = caConfig();
  const running = db.find('cash_advances', a => a.employeeId === target.id).reduce((s, a) => s + caEffectiveOutstanding(a), 0);
  if (amount > cfg.maxPerEmployee || running + amount > cfg.maxPerEmployee) {
    return res.error(`Melebihi batas kasbon per karyawan Rp ${cfg.maxPerEmployee.toLocaleString('id-ID')}. Total kasbon berjalan karyawan ini Rp ${running.toLocaleString('id-ID')}, ditambah Rp ${Math.round(amount).toLocaleString('id-ID')} menjadi Rp ${(running + amount).toLocaleString('id-ID')}. Naikkan batas di pengaturan kasbon atau selesaikan kasbon berjalan dulu.`, 400);
  }
  let request;
  try {
    request = approvalEngine.createRequest({
      employeeId: target.id, employeeName: target.name,
      department: target.department || 'General', type: 'CASH_ADVANCE',
      title: `Cash Advance: ${reason.slice(0, 200)}`,
      details: `Alasan: ${reason}`,
      amount: Math.round(amount)
    });
  } catch (e) { return res.error(e.message, 400); }
  const adv = db.insert('cash_advances', {
    employeeId: target.id, employeeName: target.name, department: target.department || 'General',
    reason, amountRequested: Math.round(amount), amountApproved: Math.round(amount),
    requestedDate, requestId: request.id, approvalStatus: 'PENDING', status: 'PENDING',
    amountDisbursed: 0, amountSettled: 0, amountReturned: 0, amountPayrollPending: 0, amountPayrollApplied: 0,
    outstanding: Math.round(amount), createdBy: req.user.id, settlementFinalized: false
  });
  recordAuditEvent(req, 'CREATE', 'cash_advance', adv.id, { employeeId: target.id, amount: Math.round(amount) });
  notifyApprovers(request);
  outboxToApprovers(request);
  dispatchOutbox();
  res.success(caToDetail(adv), 'Pengajuan kasbon masuk antrean approval (Manager → Finance; nominal di atas Rp 5.000.000 menambah tahap Direktur).');
});

app.post('/api/cash-advances/:id/payments', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const adv = db.findById('cash_advances', req.params.id);
  if (!adv) return res.error('Kasbon tidak ditemukan.', 404);
  const type = String((req.body || {}).type || '').toUpperCase();
  const amount = Number((req.body || {}).amount);
  const note = String((req.body || {}).note || '').trim().slice(0, 500);
  if (!['DISBURSEMENT', 'RETURN'].includes(type)) return res.error('Jenis pembayaran harus DISBURSEMENT (pencairan) atau RETURN (pengembalian).', 400);
  if (!Number.isFinite(amount) || amount <= 0) return res.error('Nominal pembayaran harus lebih dari 0.', 400);
  if (adv.status === 'PENDING') return res.error('Kasbon masih menunggu approval — belum bisa dicairkan.', 400);
  if (adv.status === 'REJECTED') return res.error('Kasbon ditolak — tidak bisa dicairkan.', 400);
  if (adv.status === 'SETTLED') return res.error('Kasbon sudah lunas — tidak ada pembayaran lagi.', 400);
  const t = caTotals(adv.id);
  if (type === 'DISBURSEMENT') {
    if (t.disbursed + amount > Number(adv.amountApproved || 0)) return res.error(`Pencairan melebihi nominal yang disetujui Rp ${Number(adv.amountApproved || 0).toLocaleString('id-ID')}. Sudah dicairkan Rp ${t.disbursed.toLocaleString('id-ID')}.`, 400);
  } else {
    const maxReturn = t.disbursed - t.settled - t.returned - t.payrollApplied - t.payrollPending;
    if (amount > maxReturn) return res.error(`Pengembalian melebihi sisa yang bisa dikembalikan Rp ${Math.max(0, maxReturn).toLocaleString('id-ID')}.`, 400);
  }
  const payment = db.insert('cash_advance_payments', {
    advanceId: adv.id, employeeId: adv.employeeId, type, amount: Math.round(amount), note,
    paymentDate: (req.body || {}).paymentDate && /^\d{4}-\d{2}-\d{2}$/.test((req.body || {}).paymentDate) ? (req.body || {}).paymentDate : jakartaParts().date,
    createdBy: req.user.id
  });
  const updated = caRecompute(adv.id);
  recordAuditEvent(req, 'CREATE', 'cash_advance_payment', payment.id, { advanceId: adv.id, type, amount: Math.round(amount) });
  res.success({ payment, advance: caToDetail(updated) }, type === 'DISBURSEMENT' ? 'Pencairan kasbon dicatat (tanggal otomatis tercatat).' : 'Pengembalian kasbon dicatat.');
});

app.post('/api/cash-advances/:id/settle', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const adv = db.findById('cash_advances', req.params.id);
  if (!adv) return res.error('Kasbon tidak ditemukan.', 404);
  if (adv.settlementFinalized) return res.error('Kasbon ini sudah pernah di-settlement final. Sisa yang ada adalah potongan payroll yang menunggu payroll periode tersebut terbit.', 400);
  if (adv.status === 'PENDING') return res.error('Kasbon masih menunggu approval — belum bisa di-settlement.', 400);
  if (adv.status === 'REJECTED') return res.error('Kasbon ditolak — tidak bisa di-settlement.', 400);
  if (adv.status === 'SETTLED') return res.error('Kasbon sudah lunas.', 400);
  const t = caTotals(adv.id);
  if (t.disbursed === 0) return res.error('Kasbon belum dicairkan — belum ada yang bisa di-settlement.', 400);
  const expenseAmount = Math.round(Number((req.body || {}).expenseAmount) || 0);
  const returnedAmount = Math.round(Number((req.body || {}).returnedAmount) || 0);
  const payrollDeductionAmount = Math.round(Number((req.body || {}).payrollDeductionAmount) || 0);
  const expenseNote = String((req.body || {}).expenseNote || '').trim().slice(0, 500);
  if (expenseAmount < 0 || returnedAmount < 0 || payrollDeductionAmount < 0) return res.error('Nominal settlement tidak boleh negatif.', 400);
  const remaining = t.disbursed - t.settled - t.returned - t.payrollApplied - t.payrollPending;
  if (expenseAmount + returnedAmount + payrollDeductionAmount !== remaining) {
    return res.error(`Settlement harus menutup penuh sisa Rp ${remaining.toLocaleString('id-ID')}: bukti pengeluaran + uang kembali + potongan payroll harus sama dengan sisa itu (saat ini Rp ${(expenseAmount + returnedAmount + payrollDeductionAmount).toLocaleString('id-ID')}).`, 400);
  }
  let period = null;
  if (payrollDeductionAmount > 0) {
    period = (req.body || {}).payrollPeriod && caValidPeriod((req.body || {}).payrollPeriod) ? (req.body || {}).payrollPeriod : caNextMonth(jakartaParts().month);
    if (!caValidPeriod(period)) return res.error('Periode payroll tidak valid (YYYY-MM).', 400);
    if (payrollLockedError(period)) return res.error(payrollLockedError(period), 403);
    const rec = payrollRecordFor(period);
    if (rec && (rec.status === 'PUBLISHED' || rec.status === 'LOCKED')) {
      return res.error(`Payroll periode ${period} sudah ${rec.status} — potongan kasbon tidak bisa ditambahkan ke periode itu. Pilih periode lain atau selesaikan dengan uang kembali.`, 400);
    }
    const dup = (db.find('cash_advance_deductions') || []).find(d => d.advanceId === adv.id && d.period === period);
    if (dup) return res.error(`Potongan payroll untuk kasbon ini di periode ${period} sudah ada.`, 400);
  }
  const settlement = db.insert('cash_advance_settlements', {
    advanceId: adv.id, employeeId: adv.employeeId, expenseAmount, returnedAmount,
    payrollDeductionAmount, payrollPeriod: period, expenseNote, settledBy: req.user.id
  });
  let deduction = null;
  if (payrollDeductionAmount > 0) {
    deduction = db.insert('cash_advance_deductions', {
      advanceId: adv.id, employeeId: adv.employeeId, period, amount: payrollDeductionAmount, status: 'PENDING'
    });
  }
  db.update('cash_advances', adv.id, { settlementFinalized: true });
  const updated = caRecompute(adv.id);
  recordAuditEvent(req, 'SETTLE', 'cash_advance', adv.id, { expenseAmount, returnedAmount, payrollDeductionAmount, payrollPeriod: period });
  res.success({ settlement, deduction, advance: caToDetail(updated) }, payrollDeductionAmount > 0
    ? `Settlement final tersimpan. Potongan Rp ${payrollDeductionAmount.toLocaleString('id-ID')} akan muncul otomatis di payroll periode ${period} (bukan di periode lain) dan ditandai teraplikasi saat periode itu PUBLISHED.`
    : 'Settlement final tersimpan dan kasbon lunas.');
});

// ==================== SIMPAN PINJAM / KOPERASI (Kolabo HRM, 28 Okt 2026) ====================
// Meniru Kolabo Saving & Loans, tapi TERHUBUNG ke payroll Xera dengan pola
// yang SAMA seperti kasbon (bukan duplikat logika, bukan hitung ulang bebas):
//  - Simpanan bulanan: karyawan menetapkan nominal; nominal itu muncul di
//    payroll periode yang diterbitkan sebagai potongan, dan BARU menjadi saldo
//    tabungan saat periode itu PUBLISHED (lihat handler publish di bawah).
//    Generate/pratinjau sebelum publish tidak menambah saldo.
//  - Cicilan pinjaman: saat pencairan, dibuat SATU record potongan per cicilan
//    per periode (savings_loan_deductions, status PENDING). Kalkulasi payroll
//    hanya memuat record periode itu saja; publish menandai APPLIED dan
//    memperbarui sisa pinjaman. Satu record tidak pernah terpotong dua kali,
//    dan periode PUBLISHED/LOCKED tidak bisa ditambahi potongan baru.
//  - Penarikan simpanan: pengajuan karyawan, diputus langsung HR/SUPERADMIN
//    (bukan approval engine multi-tahap — ini uang karyawan sendiri, dan
//    penolakan tidak boleh mengubah saldo). Penarikan yang disetujui baru
//    mengurangi saldo, dengan pengecekan saldo ulang saat approval.
//  - Saldo adalah jumlah transaksi (OPENING + DEPOSIT + DEPOSIT_MONTHLY -
//    WITHDRAWAL) dan disimpan juga di field balance akun sebagai snapshot;
//    setiap perubahan saldo selalu lewat satu transaksi, tidak pernah edit
//    saldo langsung tanpa transaksi.
//  - Filter perusahaan induk/anak/cabang ala Kolabo TIDAK bisa ditiru persis:
//    karyawan Xera tidak punya field cabang (hanya departemen), jadi filter
//    yang disediakan adalah departemen + karyawan + status. Ini dicatat jujur
//    di laporan, bukan dikarang.
//  - Sengaja TIDAK dibangun di sini: Form Builder dan fitur Kolabo lain.
const SV_PRIV = ['HR', 'FINANCE', 'SUPERADMIN'];
function svIsPriv(req) { return SV_PRIV.includes(req.user.role); }
function svValidPeriod(v) { return typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) && Number(v.slice(5, 7)) >= 1 && Number(v.slice(5, 7)) <= 12; }
function svNextMonth(monthStr) {
  const [y, m] = String(monthStr).split('-').map(Number);
  const nm = m === 12 ? 1 : m + 1;
  const ny = m === 12 ? y + 1 : y;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}
function svAddMonths(monthStr, n) {
  let [y, m] = String(monthStr).split('-').map(Number);
  m += n; while (m > 12) { m -= 12; y++; }
  return `${y}-${String(m).padStart(2, '0')}`;
}
function svCsvCell(v) {
  const s = csvSafeText(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function svAccountFor(employeeId) { return db.findOne('savings_accounts', a => a.employeeId === employeeId) || null; }
function svTx(account, employeeId, type, amount, note, period) {
  const tx = db.insert('savings_transactions', {
    accountId: account ? account.id : null, employeeId, type, amount: Math.round(amount),
    note: String(note || '').slice(0, 500), period: period || null, createdBy: null
  });
  if (account) {
    const sum = (db.find('savings_transactions', t => t.accountId === account.id) || [])
      .reduce((s, t) => s + (t.type === 'WITHDRAWAL' ? -Number(t.amount || 0) : Number(t.amount || 0)), 0);
    db.update('savings_accounts', account.id, { balance: sum });
  }
  return tx;
}
function svAccountToPublic(a) {
  if (!a) return null;
  const txs = db.find('savings_transactions', t => t.accountId === a.id);
  const computed = txs.reduce((s, t) => s + (t.type === 'WITHDRAWAL' ? -Number(t.amount || 0) : Number(t.amount || 0)), 0);
  return { ...a, computedBalance: computed, txCount: txs.length };
}
function svLoanInstallments(loanId) {
  return (db.find('savings_loan_deductions', d => d.loanId === loanId) || [])
    .sort((a, b) => (a.installmentNo || 0) - (b.installmentNo || 0));
}
function svLoanToPublic(loan) {
  if (!loan) return null;
  const deds = svLoanInstallments(loan.id);
  const applied = deds.filter(d => d.status === 'APPLIED').reduce((s, d) => s + Number(d.amount || 0), 0);
  const pending = deds.filter(d => d.status === 'PENDING').reduce((s, d) => s + Number(d.amount || 0), 0);
  return { ...loan, installments: deds, paidAmount: applied, pendingAmount: pending, remaining: Math.max(0, Number(loan.amountDisbursed || 0) - applied) };
}
function svLoanToDetail(loan) {
  const base = svLoanToPublic(loan);
  if (!base) return null;
  return { ...base, request: loan.requestId ? db.findById('requests', loan.requestId) : null };
}
function svResolveTarget(req) {
  const body = req.body || {};
  if (body.employeeId && body.employeeId !== req.user.id) {
    if (!['HR', 'SUPERADMIN'].includes(req.user.role)) return { error: 'Hanya HR/Superadmin yang boleh bertindak atas nama karyawan lain.', status: 403 };
    const emp = db.findById('employees', body.employeeId);
    if (!emp) return { error: 'Karyawan tidak ditemukan.', status: 400 };
    return { emp };
  }
  const emp = db.findById('employees', req.user.id) || { id: req.user.id, name: req.user.name, department: req.user.department || 'General' };
  return { emp };
}

// ---------- Rekening tabungan ----------
app.get('/api/savings/accounts', (req, res) => {
  let list = db.find('savings_accounts');
  if (!svIsPriv(req)) list = list.filter(a => a.employeeId === req.user.id);
  else {
    if (req.query.employeeId) list = list.filter(a => a.employeeId === req.query.employeeId);
    if (req.query.department) list = list.filter(a => a.department === req.query.department);
    if (req.query.active !== undefined) list = list.filter(a => String(a.active) === String(req.query.active));
  }
  res.success(list.map(svAccountToPublic).sort((a, b) => String(a.employeeName || '').localeCompare(String(b.employeeName || ''))));
});
app.get('/api/savings/accounts/my', (req, res) => {
  res.success(svAccountToPublic(svAccountFor(req.user.id)));
});
app.post('/api/savings/accounts', (req, res) => {
  const { emp, error, status } = svResolveTarget(req);
  if (error) return res.error(error, status);
  const body = req.body || {};
  const monthly = Number(body.monthlyAmount);
  if (!Number.isFinite(monthly) || monthly < 0) return res.error('Simpanan bulanan harus angka 0 atau lebih.', 400);
  const existing = svAccountFor(emp.id);
  if (existing) {
    // Saldo awal hanya saat pembuatan; update tidak boleh mengubah saldo.
    const updated = db.update('savings_accounts', existing.id, {
      monthlyAmount: Math.round(monthly),
      ...(body.active !== undefined && ['HR', 'SUPERADMIN'].includes(req.user.role) ? { active: body.active !== false } : {})
    });
    recordAuditEvent(req, 'UPDATE', 'savings_account', existing.id, { employeeId: emp.id, monthlyAmount: Math.round(monthly) });
    return res.success(svAccountToPublic(updated), 'Simpanan bulanan berhasil diperbarui.');
  }
  const opening = Number(body.openingBalance);
  if (body.openingBalance !== undefined && (!Number.isFinite(opening) || opening < 0)) return res.error('Saldo awal harus angka 0 atau lebih.', 400);
  const acc = db.insert('savings_accounts', {
    employeeId: emp.id, employeeName: emp.name, department: emp.department || 'General',
    monthlyAmount: Math.round(monthly), openingBalance: Math.round(opening || 0), balance: 0,
    active: body.active !== false, createdBy: req.user.id
  });
  if (opening > 0) svTx(acc, emp.id, 'OPENING', opening, 'Saldo awal tabungan');
  recordAuditEvent(req, 'CREATE', 'savings_account', acc.id, { employeeId: emp.id, openingBalance: Math.round(opening || 0) });
  res.success(svAccountToPublic(db.findById('savings_accounts', acc.id)), 'Rekening tabungan berhasil dibuat.');
});
app.patch('/api/savings/accounts/:id', (req, res) => {
  const acc = db.findById('savings_accounts', req.params.id);
  if (!acc) return res.error('Rekening tabungan tidak ditemukan.', 404);
  const isHr = ['HR', 'SUPERADMIN'].includes(req.user.role);
  if (!isHr && acc.employeeId !== req.user.id) return res.error('Forbidden', 403);
  const updates = {};
  if (req.body.monthlyAmount !== undefined) {
    const m = Number(req.body.monthlyAmount);
    if (!Number.isFinite(m) || m < 0) return res.error('Simpanan bulanan harus angka 0 atau lebih.', 400);
    updates.monthlyAmount = Math.round(m);
  }
  if (req.body.active !== undefined) {
    if (!isHr) return res.error('Hanya HR/Superadmin yang boleh mengaktifkan/menonaktifkan rekening.', 403);
    updates.active = req.body.active !== false;
  }
  if (!Object.keys(updates).length) return res.error('Tidak ada perubahan.', 400);
  const updated = db.update('savings_accounts', acc.id, updates);
  recordAuditEvent(req, 'UPDATE', 'savings_account', acc.id, { fields: Object.keys(updates) });
  res.success(svAccountToPublic(updated), 'Rekening tabungan berhasil diperbarui.');
});
app.post('/api/savings/accounts/:id/deposit', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const acc = db.findById('savings_accounts', req.params.id);
  if (!acc) return res.error('Rekening tabungan tidak ditemukan.', 404);
  const amount = Number((req.body || {}).amount);
  if (!Number.isFinite(amount) || amount <= 0) return res.error('Nominal setoran harus lebih dari 0.', 400);
  const tx = svTx(acc, acc.employeeId, 'DEPOSIT', amount, (req.body || {}).note || 'Setoran manual oleh HR');
  recordAuditEvent(req, 'CREATE', 'savings_transaction', tx.id, { accountId: acc.id, type: 'DEPOSIT', amount: Math.round(amount) });
  res.success({ transaction: tx, account: svAccountToPublic(db.findById('savings_accounts', acc.id)) }, 'Setoran berhasil dicatat.');
});

// ---------- Riwayat transaksi ----------
app.get('/api/savings/transactions', (req, res) => {
  let list = db.find('savings_transactions');
  if (!svIsPriv(req)) list = list.filter(t => t.employeeId === req.user.id);
  else if (req.query.employeeId) list = list.filter(t => t.employeeId === req.query.employeeId);
  if (req.query.type) list = list.filter(t => t.type === String(req.query.type).toUpperCase());
  if (req.query.period) list = list.filter(t => t.period === req.query.period);
  list = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  res.success(list);
});

// ---------- Pinjaman ----------
app.get('/api/savings/loans', (req, res) => {
  let list = db.find('savings_loans');
  if (!svIsPriv(req)) list = list.filter(l => l.employeeId === req.user.id);
  else {
    if (req.query.employeeId) list = list.filter(l => l.employeeId === req.query.employeeId);
    if (req.query.department) list = list.filter(l => l.department === req.query.department);
    if (req.query.status) list = list.filter(l => l.status === String(req.query.status).toUpperCase());
  }
  res.success(list.map(svLoanToPublic).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))));
});
app.get('/api/savings/loans/my', (req, res) => {
  res.success(db.find('savings_loans', l => l.employeeId === req.user.id).map(svLoanToPublic)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))));
});
app.get('/api/savings/loans/:id', (req, res) => {
  const loan = db.findById('savings_loans', req.params.id);
  if (!loan) return res.error('Pinjaman tidak ditemukan.', 404);
  if (!svIsPriv(req) && loan.employeeId !== req.user.id) return res.error('Forbidden', 403);
  res.success(svLoanToDetail(loan));
});
app.post('/api/savings/loans', (req, res) => {
  const { emp, error, status } = svResolveTarget(req);
  if (error) return res.error(error, status);
  const body = req.body || {};
  const amount = Number(body.amountRequested);
  const tenor = Number(body.tenor);
  const reason = String(body.reason || '').trim();
  if (!reason) return res.error('Alasan pinjaman wajib diisi.', 400);
  if (reason.length > 500) return res.error('Alasan maksimal 500 karakter.', 400);
  if (!Number.isFinite(amount) || amount <= 0) return res.error('Nominal pinjaman harus lebih dari 0.', 400);
  if (!Number.isInteger(tenor) || tenor < 1 || tenor > 36) return res.error('Tenor harus bilangan bulat 1–36 bulan.', 400);
  let request;
  try {
    request = approvalEngine.createRequest({
      employeeId: emp.id, employeeName: emp.name, department: emp.department || 'General', type: 'SAVINGS_LOAN',
      title: `Pinjaman Koperasi: ${reason.slice(0, 200)}`,
      details: `Alasan: ${reason} | Tenor: ${tenor} bulan`,
      amount: Math.round(amount)
    });
  } catch (e) { return res.error(e.message, 400); }
  const loan = db.insert('savings_loans', {
    employeeId: emp.id, employeeName: emp.name, department: emp.department || 'General',
    amountRequested: Math.round(amount), amountApproved: Math.round(amount), tenor,
    reason, requestedDate: body.requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(body.requestedDate) ? body.requestedDate : jakartaParts().date,
    requestId: request.id, approvalStatus: 'PENDING', status: 'PENDING',
    amountDisbursed: 0, installmentAmount: 0, firstPeriod: null, createdBy: req.user.id
  });
  recordAuditEvent(req, 'CREATE', 'savings_loan', loan.id, { employeeId: emp.id, amount: Math.round(amount), tenor });
  notifyApprovers(request);
  outboxToApprovers(request);
  dispatchOutbox();
  res.success(svLoanToDetail(loan), 'Pengajuan pinjaman masuk antrean approval (Manager → Finance; nominal di atas Rp 5.000.000 menambah tahap Direktur).');
});
app.post('/api/savings/loans/:id/disburse', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const loan = db.findById('savings_loans', req.params.id);
  if (!loan) return res.error('Pinjaman tidak ditemukan.', 404);
  if (loan.status !== 'APPROVED') return res.error(`Pinjaman berstatus ${loan.status} — hanya pinjaman yang sudah disetujui yang bisa dicairkan.`, 400);
  if (svLoanInstallments(loan.id).length > 0) return res.error('Pinjaman ini sudah pernah dicairkan (jadwal cicilan sudah dibuat).', 400);
  const firstPeriod = (req.body || {}).firstPeriod && svValidPeriod((req.body || {}).firstPeriod)
    ? (req.body || {}).firstPeriod : svNextMonth(jakartaParts().month);
  if (!svValidPeriod(firstPeriod)) return res.error('Periode pertama tidak valid (YYYY-MM).', 400);
  // Guardrail seperti kasbon: periode PUBLISHED/LOCKED tidak bisa ditambahi potongan.
  for (let i = 0; i < loan.tenor; i++) {
    const per = svAddMonths(firstPeriod, i);
    if (payrollLockedError(per)) return res.error(payrollLockedError(per), 403);
    const rec = payrollRecordFor(per);
    if (rec && (rec.status === 'PUBLISHED' || rec.status === 'LOCKED')) {
      return res.error(`Payroll periode ${per} sudah ${rec.status} — cicilan tidak bisa dijadwalkan ke periode itu. Pilih periode pertama yang lebih baru.`, 400);
    }
  }
  const total = Number(loan.amountApproved || 0);
  const perInstallment = Math.floor(total / loan.tenor);
  const lastAmount = total - perInstallment * (loan.tenor - 1);
  for (let i = 0; i < loan.tenor; i++) {
    db.insert('savings_loan_deductions', {
      loanId: loan.id, employeeId: loan.employeeId, period: svAddMonths(firstPeriod, i),
      installmentNo: i + 1, amount: i === loan.tenor - 1 ? lastAmount : perInstallment, status: 'PENDING'
    });
  }
  const updated = db.update('savings_loans', loan.id, {
    status: 'ACTIVE', amountDisbursed: total, installmentAmount: perInstallment, firstPeriod
  });
  recordAuditEvent(req, 'DISBURSE', 'savings_loan', loan.id, { firstPeriod, tenor: loan.tenor, total });
  res.success(svLoanToDetail(updated), `Pinjaman dicairkan. ${loan.tenor} cicilan dijadwalkan mulai periode ${firstPeriod} dan akan terpotong otomatis di payroll periode masing-masing.`);
});

// ---------- Penarikan simpanan ----------
app.get('/api/savings/withdrawals', (req, res) => {
  let list = db.find('savings_withdrawals');
  if (!svIsPriv(req)) list = list.filter(w => w.employeeId === req.user.id);
  else {
    if (req.query.employeeId) list = list.filter(w => w.employeeId === req.query.employeeId);
    if (req.query.status) list = list.filter(w => w.status === String(req.query.status).toUpperCase());
  }
  res.success(list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))));
});
app.post('/api/savings/withdrawals', (req, res) => {
  const { emp, error, status } = svResolveTarget(req);
  if (error) return res.error(error, status);
  const amount = Number((req.body || {}).amount);
  const reason = String((req.body || {}).reason || '').trim();
  if (!reason) return res.error('Alasan penarikan wajib diisi.', 400);
  if (!Number.isFinite(amount) || amount <= 0) return res.error('Nominal penarikan harus lebih dari 0.', 400);
  const acc = svAccountFor(emp.id);
  if (!acc) return res.error('Karyawan belum punya rekening tabungan.', 400);
  if (amount > Number(acc.balance || 0)) return res.error(`Penarikan melebihi saldo Rp ${Number(acc.balance || 0).toLocaleString('id-ID')}.`, 400);
  const w = db.insert('savings_withdrawals', {
    accountId: acc.id, employeeId: emp.id, employeeName: emp.name, department: emp.department || 'General',
    amount: Math.round(amount), reason, status: 'PENDING', decidedBy: null, note: ''
  });
  recordAuditEvent(req, 'CREATE', 'savings_withdrawal', w.id, { employeeId: emp.id, amount: Math.round(amount) });
  res.success(w, 'Pengajuan penarikan masuk antrean persetujuan HR/Superadmin.');
});
app.post('/api/savings/withdrawals/:id/decision', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const w = db.findById('savings_withdrawals', req.params.id);
  if (!w) return res.error('Penarikan tidak ditemukan.', 404);
  if (w.status !== 'PENDING') return res.error(`Penarikan sudah berstatus ${w.status}.`, 400);
  const decision = String((req.body || {}).decision || '').toUpperCase();
  const note = String((req.body || {}).note || '').trim().slice(0, 500);
  if (decision === 'REJECT') {
    const updated = db.update('savings_withdrawals', w.id, { status: 'REJECTED', decidedBy: req.user.id, note });
    recordAuditEvent(req, 'REJECT', 'savings_withdrawal', w.id, { note });
    return res.success(updated, 'Penarikan ditolak. Saldo tidak berubah.');
  }
  if (decision !== 'APPROVE') return res.error('Keputusan harus APPROVE atau REJECT.', 400);
  const acc = db.findById('savings_accounts', w.accountId);
  if (!acc) return res.error('Rekening tabungan tidak ditemukan.', 404);
  // Pengecekan saldo ulang saat approval: saldo bisa berubah sejak pengajuan.
  if (Number(w.amount || 0) > Number(acc.balance || 0)) {
    return res.error(`Saldo saat ini Rp ${Number(acc.balance || 0).toLocaleString('id-ID')} tidak cukup untuk penarikan Rp ${Number(w.amount || 0).toLocaleString('id-ID')}.`, 400);
  }
  const tx = svTx(acc, w.employeeId, 'WITHDRAWAL', w.amount, w.reason);
  const updated = db.update('savings_withdrawals', w.id, { status: 'APPROVED', decidedBy: req.user.id, note, transactionId: tx.id });
  recordAuditEvent(req, 'APPROVE', 'savings_withdrawal', w.id, { amount: Number(w.amount || 0) });
  res.success({ withdrawal: updated, transaction: tx, account: svAccountToPublic(db.findById('savings_accounts', acc.id)) }, 'Penarikan disetujui. Saldo berkurang dan tercatat di riwayat transaksi.');
});

// ---------- Ekspor ----------
app.get('/api/savings/export', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const type = String(req.query.type || 'accounts').toLowerCase();
  let lines = [];
  if (type === 'loans') {
    lines.push(['Tanggal', 'Karyawan', 'Departemen', 'Alasan', 'Diminta', 'Disetujui', 'Tenor', 'Cicilan', 'Dicairkan', 'Terpotong (APPLIED)', 'Menunggu (PENDING)', 'Sisa', 'Status', 'Periode Pertama'].join(','));
    for (const l of db.find('savings_loans').map(svLoanToPublic).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))) {
      lines.push([l.requestedDate || '', l.employeeName || '', l.department || '', l.reason || '', l.amountRequested || 0, l.amountApproved || 0, l.tenor || 0, l.installmentAmount || 0, l.amountDisbursed || 0, l.paidAmount || 0, l.pendingAmount || 0, l.remaining || 0, l.status || '', l.firstPeriod || ''].map(svCsvCell).join(','));
    }
  } else if (type === 'transactions') {
    lines.push(['Tanggal', 'Karyawan', 'Jenis', 'Nominal', 'Periode', 'Catatan'].join(','));
    const empFilter = req.query.employeeId;
    let txs = db.find('savings_transactions');
    if (empFilter) txs = txs.filter(t => t.employeeId === empFilter);
    for (const t of txs.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))) {
      const emp = db.findById('employees', t.employeeId);
      lines.push([(t.createdAt || '').slice(0, 10), emp ? emp.name : t.employeeId, t.type, t.amount || 0, t.period || '', t.note || ''].map(svCsvCell).join(','));
    }
  } else {
    lines.push(['Karyawan', 'Departemen', 'Simpanan Bulanan', 'Saldo Awal', 'Saldo', 'Status', 'Jumlah Transaksi'].join(','));
    for (const a of db.find('savings_accounts').map(svAccountToPublic).sort((a, b) => String(a.employeeName || '').localeCompare(String(b.employeeName || '')))) {
      lines.push([a.employeeName || '', a.department || '', a.monthlyAmount || 0, a.openingBalance || 0, a.balance || 0, a.active !== false ? 'Aktif' : 'Nonaktif', a.txCount || 0].map(svCsvCell).join(','));
    }
  }
  recordDataExport(req, 'savings-' + type, { count: lines.length - 1 });
  recordAuditEvent(req, 'EXPORT', 'savings', 'export-' + type, { count: lines.length - 1 });
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="simpan-pinjam-${type}.csv"` });
  res.end(lines.join('\n') + '\n');
});


// ==================== CUSTOM FORM BUILDER (Kolabo Form, 28 Okt 2026) ====================
// Meniru Kolabo Form, tapi TERHUBUNG ke approval engine Xera yang sudah ada —
// bukan mesin approval kedua:
//  - HR/Superadmin membuat form: judul, deskripsi, daftar field (teks, angka,
//    tanggal, pilihan, ya/tidak, file/lampiran), tiap field wajib/opsional.
//  - HR menentukan pengisi (semua karyawan, departemen tertentu, atau karyawan
//    tertentu) dan approver-nya: approval TUNGGAL (1 tahap, role pilihan HR)
//    atau MULTI-LEVEL (Manager -> Finance, opsional + Direktur). Tahapan itu
//    disimpan di form dan diteruskan ke approvalEngine.createRequest sebagai
//    workflowStages — Antrean Approval yang sama yang memprosesnya, dengan
//    segregation of duties dan log yang sama. Flow custom modul Approval untuk
//    CUSTOM_FORM sengaja TIDAK didaftarkan di REQUEST_TYPES, supaya tidak ada
//    dua sumber kebenaran approver untuk satu form.
//  - Pengisian yang melewatkan field wajib DITOLAK server (400). Karyawan
//    hanya bisa mengisi form yang ditugaskan kepadanya, hanya melihat
//    pengisiannya sendiri; pengajuan kedua ke form yang sama diblokir selama
//    masih ada pengisian PENDING/APPROVED (boleh mengisi lagi setelah DITOLAK).
//  - Status pengisian disinkronkan dari hasil approval di handler
//    /api/requests/:id/action (mirip kasbon & simpan pinjam): PENDING tetap,
//    APPROVED final -> APPROVED, REJECTED -> REJECTED. Yang ditolak tidak
//    pernah bisa dianggap disetujui.
//  - Tidak ada endpoint hapus: form dinonaktifkan (active=false) bila sudah
//    tidak dipakai; riwayat pengisian tidak pernah dihapus.
// Sengaja TIDAK dibangun di sini: pengisian/approval dari Android (baca-saja),
// fitur Kolabo lain, dan perubahan menu lain apa pun.
const CF_FIELD_TYPES = ['text', 'number', 'date', 'select', 'boolean', 'file'];
const CF_APPROVER_ROLES = ['SPV', 'MANAGER', 'HR', 'FINANCE'];
const CF_MAX_FILE_CHARS = 2000000; // ~1,5 MB data URL — cukup untuk lampiran kecil, tidak menggembungkan DB JSON
function cfIsPriv(req) { return ['HR', 'SUPERADMIN'].includes(req.user.role); }
function cfCsvCell(v) {
  const s = csvSafeText(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function cfValidateFields(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 50) throw new Error('Form harus punya 1–50 field.');
  return raw.map((f, i) => {
    const label = String(f.label || '').trim();
    if (!label || label.length > 100) throw new Error(`Field ke-${i + 1}: label wajib diisi (maks 100 karakter).`);
    if (!CF_FIELD_TYPES.includes(f.type)) throw new Error(`Field "${label}": tipe tidak dikenal.`);
    let options = null;
    if (f.type === 'select') {
      if (!Array.isArray(f.options) || f.options.length < 2 || f.options.length > 50) throw new Error(`Field "${label}": pilihan wajib 2–50 opsi.`);
      options = f.options.map(o => String(o || '').trim());
      if (options.some(o => !o || o.length > 100)) throw new Error(`Field "${label}": tiap opsi wajib diisi (maks 100 karakter).`);
      if (new Set(options).size !== options.length) throw new Error(`Field "${label}": opsi tidak boleh duplikat.`);
    }
    return { id: `f${i + 1}`, label, type: f.type, required: f.required === true, options };
  });
}
function cfValidateApproval(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Pengaturan approval wajib diisi.');
  if (raw.mode === 'SINGLE') {
    if (!CF_APPROVER_ROLES.includes(raw.singleRole)) throw new Error('Approval tunggal: role approver tidak valid.');
    return { mode: 'SINGLE', steps: [{ kind: 'ROLE', role: raw.singleRole }] };
  }
  if (raw.mode === 'MULTI') {
    const steps = [{ kind: 'ROLE', role: 'MANAGER' }, { kind: 'ROLE', role: 'FINANCE' }];
    if (raw.includeDirector === true) steps.push({ kind: 'ROLE', role: 'DIRECTOR' });
    return { mode: 'MULTI', includeDirector: raw.includeDirector === true, steps };
  }
  throw new Error('Mode approval harus SINGLE (tunggal) atau MULTI (multi-level).');
}
function cfValidateAssignees(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Penugasan pengisi wajib diisi.');
  if (raw.scope === 'ALL') return { scope: 'ALL', departments: [], employeeIds: [] };
  if (raw.scope === 'DEPARTMENT') {
    if (!Array.isArray(raw.departments) || raw.departments.length < 1) throw new Error('Penugasan departemen: pilih minimal 1 departemen.');
    const deps = raw.departments.map(d => String(d || '').trim()).filter(Boolean);
    if (!deps.length) throw new Error('Penugasan departemen: pilih minimal 1 departemen.');
    return { scope: 'DEPARTMENT', departments: deps, employeeIds: [] };
  }
  if (raw.scope === 'EMPLOYEES') {
    if (!Array.isArray(raw.employeeIds) || raw.employeeIds.length < 1) throw new Error('Penugasan karyawan: pilih minimal 1 karyawan.');
    const ids = raw.employeeIds.map(String);
    const missing = ids.filter(id => !db.findById('employees', id));
    if (missing.length) throw new Error('Penugasan karyawan: ada karyawan yang tidak ditemukan.');
    return { scope: 'EMPLOYEES', departments: [], employeeIds: ids };
  }
  throw new Error('Cakupan pengisi harus ALL, DEPARTMENT, atau EMPLOYEES.');
}
function cfAssigneeIds(form) {
  const all = (db.find('employees') || []).filter(e => e.active !== false);
  if (form.assignees.scope === 'ALL') return all.map(e => e.id);
  if (form.assignees.scope === 'DEPARTMENT') return all.filter(e => form.assignees.departments.includes(e.department)).map(e => e.id);
  return (form.assignees.employeeIds || []).filter(id => all.some(e => e.id === id));
}
function cfValidateAnswers(form, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Jawaban harus berupa objek.');
  const known = new Set(form.fields.map(f => f.id));
  for (const k of Object.keys(raw)) if (!known.has(k)) throw new Error(`Jawaban mengandung field yang tidak dikenal (${k}).`);
  const out = {};
  for (const f of form.fields) {
    const v = raw[f.id];
    const absent = v === undefined || v === null || (f.type === 'text' && String(v).trim() === '');
    if (absent) {
      if (f.required) throw new Error(`Field wajib belum diisi: ${f.label}.`);
      continue;
    }
    if (f.type === 'text') {
      if (typeof v !== 'string' || v.length > 2000) throw new Error(`Field "${f.label}": teks maksimal 2000 karakter.`);
      out[f.id] = v;
    } else if (f.type === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Field "${f.label}": harus berupa angka.`);
      out[f.id] = v;
    } else if (f.type === 'date') {
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new Error(`Field "${f.label}": tanggal harus format YYYY-MM-DD yang valid.`);
      out[f.id] = v;
    } else if (f.type === 'select') {
      if (typeof v !== 'string' || !f.options.includes(v)) throw new Error(`Field "${f.label}": pilihan tidak valid.`);
      out[f.id] = v;
    } else if (f.type === 'boolean') {
      if (typeof v !== 'boolean') throw new Error(`Field "${f.label}": harus ya/tidak.`);
      out[f.id] = v;
    } else if (f.type === 'file') {
      if (!v || typeof v !== 'object' || typeof v.name !== 'string' || !v.name.trim() || typeof v.data !== 'string' || !v.data) throw new Error(`Field "${f.label}": lampiran harus punya nama file dan isi.`);
      if (v.name.length > 200 || v.data.length > CF_MAX_FILE_CHARS) throw new Error(`Field "${f.label}": lampiran terlalu besar (maks ~1,5 MB).`);
      out[f.id] = { name: v.name.trim(), data: v.data };
    }
  }
  return out;
}
function cfAnswerText(form, answers) {
  return form.fields.map(f => {
    const v = answers[f.id];
    if (v === undefined) return `${f.label}: -`;
    if (f.type === 'file') return `${f.label}: ${v.name} (lampiran)`;
    if (f.type === 'boolean') return `${f.label}: ${v ? 'Ya' : 'Tidak'}`;
    return `${f.label}: ${String(v)}`;
  }).join('\n');
}
function cfSubmissionToPublic(sub, includeFiles = false) {
  const form = db.findById('custom_forms', sub.formId);
  const answers = {};
  if (form) {
    for (const f of form.fields) {
      const v = (sub.answers || {})[f.id];
      if (v === undefined) continue;
      answers[f.id] = (f.type === 'file' && !includeFiles) ? { name: v.name || '', hasData: true } : v;
    }
  }
  return { ...sub, answers };
}
function cfFormToPublic(form) {
  const subs = db.find('custom_form_submissions', s => s.formId === form.id) || [];
  return { ...form, assigneeCount: cfAssigneeIds(form).length, submissionCount: subs.length, pendingCount: subs.filter(s => s.status === 'PENDING').length };
}

// ---------- Form (HR/Superadmin kelola; karyawan hanya melihat yang ditugaskan) ----------
app.get('/api/custom-forms', (req, res) => {
  let list = db.find('custom_forms') || [];
  if (!cfIsPriv(req)) {
    list = list.filter(f => f.active !== false && cfAssigneeIds(f).includes(req.user.id));
  }
  res.success(list.map(cfFormToPublic).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))));
});
app.post('/api/custom-forms', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  try {
    const title = String(req.body.title || '').trim();
    if (!title || title.length > 150) return res.error('Judul form wajib diisi (maks 150 karakter).', 400);
    const description = String(req.body.description || '');
    if (description.length > 1000) return res.error('Deskripsi maksimal 1000 karakter.', 400);
    const fields = cfValidateFields(req.body.fields);
    const assignees = cfValidateAssignees(req.body.assignees);
    const approval = cfValidateApproval(req.body.approval);
    const form = db.insert('custom_forms', {
      title, description, fields, assignees, approval,
      active: req.body.active !== false, createdBy: req.user.id, createdByName: req.user.name
    });
    recordAuditEvent(req, 'CREATE', 'custom_form', form.id, { title, fields: fields.length });
    res.success(cfFormToPublic(form), 'Form custom berhasil dibuat.');
  } catch (e) { return res.error(e.message, 400); }
});
app.get('/api/custom-forms/:id', (req, res) => {
  const form = db.findById('custom_forms', req.params.id);
  if (!form) return res.error('Form tidak ditemukan.', 404);
  if (!cfIsPriv(req) && !cfAssigneeIds(form).includes(req.user.id)) return res.error('Forbidden', 403);
  res.success(cfFormToPublic(form));
});
app.patch('/api/custom-forms/:id', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const form = db.findById('custom_forms', req.params.id);
  if (!form) return res.error('Form tidak ditemukan.', 404);
  try {
    const updates = {};
    if (req.body.title !== undefined) {
      const t = String(req.body.title || '').trim();
      if (!t || t.length > 150) return res.error('Judul form wajib diisi (maks 150 karakter).', 400);
      updates.title = t;
    }
    if (req.body.description !== undefined) {
      if (String(req.body.description).length > 1000) return res.error('Deskripsi maksimal 1000 karakter.', 400);
      updates.description = String(req.body.description);
    }
    if (req.body.active !== undefined) updates.active = req.body.active === true;
    const wantsStructure = req.body.fields !== undefined || req.body.assignees !== undefined || req.body.approval !== undefined;
    if (wantsStructure) {
      const subs = db.find('custom_form_submissions', s => s.formId === form.id) || [];
      if (subs.length) return res.error('Struktur form (field/pengisi/approval) tidak bisa diubah karena sudah ada pengisian. Nonaktifkan form ini dan buat form baru bila perlu perubahan struktur.', 400);
      if (req.body.fields !== undefined) updates.fields = cfValidateFields(req.body.fields);
      if (req.body.assignees !== undefined) updates.assignees = cfValidateAssignees(req.body.assignees);
      if (req.body.approval !== undefined) updates.approval = cfValidateApproval(req.body.approval);
    }
    const updated = db.update('custom_forms', form.id, updates);
    recordAuditEvent(req, 'UPDATE', 'custom_form', form.id, { fields: Object.keys(updates) });
    res.success(cfFormToPublic(updated), 'Form berhasil diperbarui.');
  } catch (e) { return res.error(e.message, 400); }
});

// ---------- Pengisian (karyawan mengisi form yang ditugaskan kepadanya) ----------
app.get('/api/custom-form-submissions', (req, res) => {
  let list = db.find('custom_form_submissions') || [];
  if (!cfIsPriv(req)) list = list.filter(s => s.employeeId === req.user.id);
  else {
    if (req.query.formId) list = list.filter(s => s.formId === String(req.query.formId));
    if (req.query.employeeId) list = list.filter(s => s.employeeId === String(req.query.employeeId));
    if (req.query.status) list = list.filter(s => s.status === String(req.query.status).toUpperCase());
    if (req.query.from) list = list.filter(s => String(s.submittedAt || '').slice(0, 10) >= String(req.query.from));
    if (req.query.to) list = list.filter(s => String(s.submittedAt || '').slice(0, 10) <= String(req.query.to));
  }
  res.success(list.map(s => cfSubmissionToPublic(s)).sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''))));
});
app.get('/api/custom-form-submissions/my', (req, res) => {
  res.success((db.find('custom_form_submissions', s => s.employeeId === req.user.id) || [])
    .map(s => cfSubmissionToPublic(s)).sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''))));
});
app.get('/api/custom-form-submissions/export', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  let list = db.find('custom_form_submissions') || [];
  if (req.query.formId) list = list.filter(s => s.formId === String(req.query.formId));
  if (req.query.status) list = list.filter(s => s.status === String(req.query.status).toUpperCase());
  if (req.query.employeeId) list = list.filter(s => s.employeeId === String(req.query.employeeId));
  list = list.sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));
  const lines = [];
  const form = req.query.formId ? db.findById('custom_forms', req.query.formId) : null;
  if (form) {
    lines.push(['Tanggal', 'Karyawan', 'Departemen', 'Status', ...form.fields.map(f => f.label)].join(','));
    for (const s of list) {
      const cells = [(s.submittedAt || '').slice(0, 10), s.employeeName || '', s.department || '', s.status || ''];
      for (const f of form.fields) {
        const v = (s.answers || {})[f.id];
        cells.push(v === undefined ? '' : (f.type === 'file' ? (v.name || '') : (f.type === 'boolean' ? (v ? 'Ya' : 'Tidak') : String(v))));
      }
      lines.push(cells.map(cfCsvCell).join(','));
    }
  } else {
    lines.push(['Tanggal', 'Form', 'Karyawan', 'Departemen', 'Status'].join(','));
    for (const s of list) lines.push([(s.submittedAt || '').slice(0, 10), s.formTitle || '', s.employeeName || '', s.department || '', s.status || ''].map(cfCsvCell).join(','));
  }
  recordDataExport(req, 'custom-form-submissions', { count: list.length, formId: req.query.formId || null });
  recordAuditEvent(req, 'EXPORT', 'custom_form_submissions', 'export', { count: list.length });
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="form-builder-pengisian.csv"' });
  res.end(lines.join('\n') + '\n');
});
app.get('/api/custom-form-submissions/:id', (req, res) => {
  const sub = db.findById('custom_form_submissions', req.params.id);
  if (!sub) return res.error('Pengisian tidak ditemukan.', 404);
  if (!cfIsPriv(req) && sub.employeeId !== req.user.id) return res.error('Forbidden', 403);
  res.success(cfSubmissionToPublic(sub, true));
});
app.post('/api/custom-form-submissions', (req, res) => {
  try {
    const form = db.findById('custom_forms', req.body.formId);
    if (!form) return res.error('Form tidak ditemukan.', 404);
    if (form.active === false) return res.error('Form sudah nonaktif dan tidak bisa diisi.', 400);
    const me = db.findById('employees', req.user.id);
    if (!me) return res.error('Data karyawan tidak ditemukan.', 400);
    if (!cfAssigneeIds(form).includes(req.user.id)) return res.error('Form ini tidak ditugaskan kepada Anda.', 403);
    const existing = (db.find('custom_form_submissions', s => s.formId === form.id && s.employeeId === req.user.id) || [])
      .find(s => ['PENDING', 'APPROVED'].includes(s.status));
    if (existing) return res.error('Anda sudah mengisi form ini (status: ' + existing.status + '). Pengisian baru hanya bisa dilakukan setelah pengisian sebelumnya ditolak.', 400);
    const answers = cfValidateAnswers(form, req.body.answers || {});
    let request;
    try {
      request = approvalEngine.createRequest({
        employeeId: me.id, employeeName: me.name,
        department: me.department || 'General', type: 'CUSTOM_FORM',
        title: `Form: ${form.title}`,
        details: cfAnswerText(form, answers),
        workflowStages: form.approval.steps
      });
    } catch (e) { return res.error(e.message, 400); }
    const sub = db.insert('custom_form_submissions', {
      formId: form.id, formTitle: form.title, employeeId: me.id, employeeName: me.name,
      department: me.department || 'General', answers, requestId: request.id,
      approvalStatus: 'PENDING', status: 'PENDING', submittedAt: new Date().toISOString(), decidedAt: null
    });
    recordAuditEvent(req, 'CREATE', 'custom_form_submission', sub.id, { formId: form.id });
    notifyApprovers(request);
    outboxToApprovers(request);
    dispatchOutbox();
    res.success(cfSubmissionToPublic(sub), 'Pengisian form masuk antrean approval.');
  } catch (e) { return res.error(e.message, 400); }
});

// ---------- Tukar shift ----------
app.get('/api/shift-swaps', (req, res) => {
  let list = db.find('shift_swaps');
  const me = req.user;
  if (me.role === 'EMPLOYEE') list = list.filter(s => s.requesterId === me.id || s.partnerId === me.id);
  else if (['SPV', 'MANAGER'].includes(me.role)) list = list.filter(s => s.requesterId === me.id || s.partnerId === me.id || s.department === me.department);
  list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  res.success(list);
});

app.post('/api/shift-swaps', (req, res) => {
  const { date, partnerId } = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return res.error('Tanggal tidak valid.', 400);
  if (!partnerId || partnerId === req.user.id) return res.error('Pilih rekan tukar yang valid.', 400);
  const mine = db.findOne('shift_assignments', a => a.employeeId === req.user.id && a.date === date);
  const theirs = db.findOne('shift_assignments', a => a.employeeId === partnerId && a.date === date);
  if (!mine || !theirs) return res.error('Kedua karyawan harus punya jadwal shift pada tanggal itu.', 400);
  if (mine.shiftId === theirs.shiftId) return res.error('Shift kedua karyawan sama — tidak perlu ditukar.', 400);
  const dup = db.findOne('shift_swaps', s => s.status === 'PENDING' && s.date === date && (s.requesterId === req.user.id || s.partnerId === req.user.id));
  if (dup) return res.error('Masih ada pengajuan tukar shift yang menunggu pada tanggal itu.', 409);
  const partner = db.findById('employees', partnerId);
  const created = db.insert('shift_swaps', {
    requesterId: req.user.id, requesterName: req.user.name,
    partnerId, partnerName: partner ? partner.name : '-',
    department: req.user.department || '',
    date,
    requesterShiftId: mine.shiftId, partnerShiftId: theirs.shiftId,
    status: 'PENDING',
    createdAt: new Date().toISOString()
  });
  notifyUser(partnerId, 'SHIFT_SWAP', 'Pengajuan tukar shift', `${req.user.name} mengajak Anda tukar shift pada ${date}. Menunggu persetujuan atasan/HR.`, created.id);
  recordAuditEvent(req, 'CREATE', 'shift_swap', created.id, { date, partnerId });
  res.success(created, 'Pengajuan tukar shift dibuat — menunggu persetujuan atasan/HR.');
});

app.patch('/api/shift-swaps/:id', (req, res) => {
  const swap = db.findById('shift_swaps', req.params.id);
  if (!swap) return res.error('Pengajuan tidak ditemukan', 404);
  if (swap.status !== 'PENDING') return res.error('Pengajuan sudah diproses.', 409);
  const me = req.user;
  const canDecide = ['HR', 'SUPERADMIN'].includes(me.role) ||
    (['SPV', 'MANAGER'].includes(me.role) && swap.department === me.department);
  if (!canDecide) return res.error('Hanya atasan satu departemen atau HR yang dapat memproses tukar shift ini.', 403);
  // Segregation of duties (Fase 2-3, M8): pihak yang terlibat tukar shift
  // tidak boleh memutuskannya sendiri, apa pun role-nya.
  if (String(me.id) === String(swap.requesterId) || String(me.id) === String(swap.partnerId)) {
    return res.error('Anda tidak dapat memutuskan pengajuan tukar shift yang melibatkan Anda sendiri.', 403);
  }
  const decision = String((req.body || {}).decision || '').toUpperCase();
  if (!['APPROVE', 'REJECT'].includes(decision)) return res.error('Keputusan harus APPROVE atau REJECT.', 400);
  if (decision === 'REJECT') {
    const updated = db.update('shift_swaps', swap.id, { status: 'REJECTED', decidedBy: me.id, decidedAt: new Date().toISOString() });
    notifyUser(swap.requesterId, 'SHIFT_SWAP', 'Tukar shift ditolak', `Pengajuan tukar shift Anda pada ${swap.date} ditolak.`, swap.id);
    return res.success(updated, 'Pengajuan tukar shift ditolak.');
  }
  const a = db.findOne('shift_assignments', x => x.employeeId === swap.requesterId && x.date === swap.date);
  const b = db.findOne('shift_assignments', x => x.employeeId === swap.partnerId && x.date === swap.date);
  if (!a || !b || a.shiftId !== swap.requesterShiftId || b.shiftId !== swap.partnerShiftId) {
    return res.error('Jadwal sudah berubah sejak pengajuan dibuat — tukar dibatalkan demi keamanan data.', 409);
  }
  db.update('shift_assignments', a.id, { shiftId: swap.partnerShiftId });
  db.update('shift_assignments', b.id, { shiftId: swap.requesterShiftId });
  const updated = db.update('shift_swaps', swap.id, { status: 'APPROVED', decidedBy: me.id, decidedAt: new Date().toISOString() });
  notifyUser(swap.requesterId, 'SHIFT_SWAP', 'Tukar shift disetujui', `Shift Anda pada ${swap.date} sudah tertukar dengan ${swap.partnerName}.`, swap.id);
  notifyUser(swap.partnerId, 'SHIFT_SWAP', 'Tukar shift disetujui', `Shift Anda pada ${swap.date} sudah tertukar dengan ${swap.requesterName}.`, swap.id);
  recordAuditEvent(req, 'APPROVE', 'shift_swap', swap.id, { date: swap.date });
  res.success(updated, 'Tukar shift disetujui dan jadwal sudah tertukar.');
});

// ---------- Pengingat shift besok ----------
function checkShiftReminders() {
  try {
    const tomorrow = new Date(new Date(jakartaParts().date + 'T00:00:00').getTime() + 864e5).toISOString().slice(0, 10);
    const list = db.find('shift_assignments', a => a.date === tomorrow && a.remindedFor !== tomorrow);
    if (!list.length) return 0;
    const shiftById = Object.fromEntries(db.find('shifts').map(s => [s.id, s]));
    let sent = 0;
    for (const a of list) {
      const shift = shiftById[a.shiftId];
      notifyUser(a.employeeId, 'SHIFT_REMINDER', 'Shift Anda besok', `Besok (${tomorrow}) Anda bertugas shift ${shift ? shift.name : ''} (${shift ? shift.startTime + '–' + shift.endTime : ''}).`, a.id);
      db.update('shift_assignments', a.id, { remindedFor: tomorrow });
      sent++;
    }
    return sent;
  } catch (e) { console.error('[ShiftReminder]', e.message); return 0; }
}
app.post('/api/shifts/remind-tomorrow', shiftWriteRoles, (req, res) => {
  const sent = checkShiftReminders();
  res.success({ sent }, `Pengingat shift besok terkirim ke ${sent} karyawan.`);
});

// ---------- Ekspor jadwal & ringkasan per shift ----------
app.get('/api/shift-assignments/export', shiftPatternReadRoles, (req, res) => {
  const month = req.query.month || jakartaParts().month;
  const list = db.find('shift_assignments', a => a.date && a.date.startsWith(month))
    .sort((x, y) => (x.date + x.employeeName).localeCompare(y.date + y.employeeName));
  const shiftById = Object.fromEntries(db.find('shifts').map(s => [s.id, s]));
  const esc = v => `"${csvSafeText(v).replace(/"/g, '""')}"`;
  const rows = list.map(a => {
    const s = shiftById[a.shiftId] || {};
    return [a.date, a.employeeName, a.department || '', s.name || '', s.startTime || '', s.endTime || '', isNightShift(s) ? 'Malam' : 'Reguler'].map(esc).join(',');
  });
  const body = 'Tanggal,Nama,Departemen,Shift,Mulai,Selesai,Jenis\n' + rows.join('\n') + '\n';
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="jadwal-shift-${month}.csv"` });
  res.end(body);
});

app.get('/api/attendance/summary-by-shift', shiftPatternReadRoles, (req, res) => {
  const month = req.query.month || jakartaParts().month;
  const assignments = db.find('shift_assignments', a => a.date && a.date.startsWith(month));
  const key = (eid, d) => eid + '|' + d;
  const shiftOf = new Map(assignments.map(a => [key(a.employeeId, a.date), a.shiftId]));
  const shiftById = Object.fromEntries(db.find('shifts').map(s => [s.id, s]));
  const buckets = new Map();
  for (const att of db.find('attendance', a => a.date && a.date.startsWith(month))) {
    const sid = shiftOf.get(key(att.employeeId, att.date)) || 'UNSCHEDULED';
    const name = sid === 'UNSCHEDULED' ? 'Tanpa Jadwal' : (shiftById[sid] ? shiftById[sid].name : sid);
    if (!buckets.has(sid)) buckets.set(sid, { shiftId: sid, name, present: 0, late: 0 });
    const b = buckets.get(sid);
    if (att.clockIn) { b.present++; if (lateMinutesFor(att, shiftOf, shiftById, officeTimeContext()) > 0) b.late++; }
  }
  res.success({ month, rows: [...buckets.values()] });
});

// ==================== KETERLAMBATAN, SKOR & KOREKSI PRESENSI (Gelombang 21 Okt) ====================
// Aturan terlambat (ditetapkan gelombang ini — sebelumnya produk tidak
// menghitung keterlambatan sama sekali): clock-in melewati jam mulai shift
// yang ditugaskan hari itu + toleransi 5 menit. Tanpa penugasan shift,
// keterlambatan tidak dinilai (null).
function lateMinutesFor(att, assignmentByKey, shiftById, officeCtx) {
  if (!att || !att.clockIn || !att.date) return null;
  const toMin = t => { const p = String(t).split(':'); return Number(p[0]) * 60 + Number(p[1] || 0); };
  // Pola Office Time yang ditugaskan mengalahkan shift harian: bila karyawan
  // punya penugasan pola, keterlambatan = jam masuk pola hari itu +
  // toleransi pola. Hari libur pola (tanpa jadwal) tidak dinilai (null).
  // Tanpa penugasan pola, perilaku lama dipertahankan: shift harian + 5 menit.
  if (officeCtx && officeCtx.byEmployee) {
    const pat = officeCtx.byEmployee.get(att.employeeId);
    if (pat && pat.active !== false) {
      const sched = officeTimeScheduleFor(pat, att.date);
      if (!sched) return null;
      const tol = pat.lateToleranceMinutes;
      const diff = toMin(att.clockIn) - (toMin(sched.start) + (Number.isFinite(Number(tol)) ? Number(tol) : 15));
      return diff > 0 ? diff : 0;
    }
    // Pola tidak ada / nonaktif: jatuh ke logika shift harian di bawah.
  }
  const shiftId = att.shiftId || assignmentByKey.get(att.employeeId + '|' + att.date);
  const shift = shiftId ? shiftById[shiftId] : null;
  if (!shift || !shift.startTime) return null;
  const diff = toMin(att.clockIn) - (toMin(shift.startTime) + 5);
  return diff > 0 ? diff : 0;
}
function shiftContext() {
  const shiftById = Object.fromEntries(db.find('shifts').map(s => [s.id, s]));
  const assignmentByKey = new Map(db.find('shift_assignments').map(a => [a.employeeId + '|' + a.date, a.shiftId]));
  return { shiftById, assignmentByKey, officeCtx: officeTimeContext() };
}

app.get('/api/hr/attendance-scores', requireRoles('HR', 'SUPERADMIN', 'MANAGER', 'SPV'), (req, res) => {
  const month = req.query.month || jakartaParts().month;
  const today = jakartaParts().date;
  const monthStart = month + '-01';
  const monthEnd = today.startsWith(month) ? today : month + '-31';
  const workingDays = Math.max(0, workingDaysBetween(monthStart, monthEnd));
  const { shiftById, assignmentByKey, officeCtx } = shiftContext();
  const attendance = db.find('attendance', a => a.date && a.date.startsWith(month));
  const leaves = db.find('requests', r => r.overallStatus === 'APPROVED' && ['LEAVE', 'PERMISSION'].includes(r.type) && r.startDate && r.startDate.startsWith(month));
  const rows = db.find('employees', e => e.active !== false).map(emp => {
    const mine = attendance.filter(a => a.employeeId === emp.id && a.clockIn);
    let late = 0, lateMinutes = 0, evaluated = 0;
    for (const att of mine) {
      const lm = lateMinutesFor(att, assignmentByKey, shiftById, officeCtx);
      if (lm !== null) { evaluated++; if (lm > 0) { late++; lateMinutes += lm; } }
    }
    const leaveDays = leaves.filter(r => r.employeeId === emp.id).reduce((s, r) => s + (parseInt(r.days, 10) || 1), 0);
    const present = mine.length;
    const base = workingDays ? Math.min(100, Math.round(((present + Math.min(leaveDays, workingDays)) / workingDays) * 100)) : 0;
    const score = Math.max(0, base - late * 2);
    return {
      employeeId: emp.id, name: emp.name, department: emp.department || '',
      present, late, lateMinutes, evaluatedDays: evaluated, leaveDays, workingDays,
      score, repeatedLate: late >= 3
    };
  }).sort((a, b) => a.score - b.score);
  res.success({ month, workingDays, formula: 'skor = min(100, (hadir + izin disetujui) / hari kerja x 100) - 2 per keterlambatan; terlambat = clock-in > mulai shift + 5 menit', rows });
});

// ==================== LAPORAN EKSEKUTIF, DIGEST HR, KARTU ID (Gelombang 21 Okt) ====================
app.get('/api/hr/executive-report', requireRoles('HR', 'FINANCE', 'MANAGER', 'SUPERADMIN'), (req, res) => {
  const month = req.query.month || jakartaParts().month;
  const employees = db.find('employees');
  const profile = db.findOne('settings', s => s.id === 'company-profile') || {};
  const company = profile.companyName || 'Xera HR';
  const joins = employees.filter(e => e.joinDate && e.joinDate.startsWith(month));
  const offb = db.find('offboarding') || [];
  const exits = offb.filter(o => (o.lastWorkingDay || o.lastWorkingDate || '').startsWith(month));
  const actives = employees.filter(e => e.active !== false);
  const att = db.find('attendance', a => a.date && a.date.startsWith(month) && a.clockIn);
  const reqs = db.find('requests', r => r.overallStatus === 'APPROVED' && ['LEAVE', 'PERMISSION'].includes(r.type) && r.startDate && r.startDate.startsWith(month));
  const leaveDays = reqs.reduce((s, r) => s + (parseInt(r.days, 10) || 1), 0);
  const payroll = (db.find('payrolls') || []).find(p => p.period === month && p.status === 'PUBLISHED');
  const payItems = payroll ? (payroll.items || []) : [];
  const sum = (list, f) => list.reduce((s, x) => s + (Number(f(x)) || 0), 0);
  const escH = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const rp = n => 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');
  const { shiftById, assignmentByKey, officeCtx } = shiftContext();
  const lateByEmp = new Map();
  for (const a of att) {
    const lm = lateMinutesFor(a, assignmentByKey, shiftById, officeCtx);
    if (lm > 0) lateByEmp.set(a.employeeName, (lateByEmp.get(a.employeeName) || 0) + 1);
  }
  const topLate = [...lateByEmp.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5);
  const kv = (k, v) => `<tr><td style="padding:7px 10px; color:#475569;">${k}</td><td style="padding:7px 10px; font-weight:700; text-align:right;">${v}</td></tr>`;
  const html = `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Laporan Eksekutif SDM ${escH(month)}</title>
<style>body{font-family:Arial,Helvetica,sans-serif; color:#0f172a; margin:28px;} h1{font-size:20px; margin:0;} .sub{color:#64748b; font-size:12px; margin-top:4px;}
.head{border-bottom:3px solid #0171bf; padding-bottom:12px; margin-bottom:16px;} table{border-collapse:collapse; width:100%; margin-bottom:18px;}
td,th{border-bottom:1px solid #e2e8f0; font-size:13px;} h2{font-size:14px; color:#29246c; margin:16px 0 6px;}
@media print{body{margin:12px;}}</style></head><body>
<div class="head"><h1>${escH(company)} — Laporan Eksekutif SDM</h1><div class="sub">Periode ${escH(month)} • dibuat ${escH(jakartaParts().date)} • angka dihitung dari data operasional aplikasi</div></div>
<h2>SDM</h2><table>
${kv('Karyawan aktif saat ini', actives.length)}
${kv('Bergabung pada ' + month, joins.length)}
${kv('Keluar pada ' + month, exits.length)}
${kv('Rata-rata masa kerja', (() => { const t0 = new Date(jakartaParts().date + 'T00:00:00').getTime(); const ys = actives.filter(e => e.joinDate).map(e => Math.max(0, (t0 - new Date(e.joinDate + 'T00:00:00').getTime()) / (365.25 * 864e5))); return ys.length ? (Math.round(ys.reduce((s, x) => s + x, 0) / ys.length * 10) / 10) + ' tahun' : '-'; })())}
</table>
<h2>Kehadiran & Cuti</h2><table>
${kv('Total check-in bulan ini', att.length)}
${kv('Hari cuti/izin disetujui', leaveDays)}
${kv('Keterlambatan terbanyak', topLate.length ? topLate.map(([n, c]) => `${escH(n)} (${c}x)`).join(', ') : 'tidak ada yang dinilai/di bawah ambang')}
</table>
<h2>Payroll</h2><table>
${payroll ? kv('Status periode', 'Terpublikasi') + kv('Karyawan digaji', payItems.length) + kv('Total bruto', rp(sum(payItems, i => i.grossSalary))) + kv('Total THP', rp(sum(payItems, i => i.takeHomePay))) : kv('Status periode', 'Belum ada payroll terpublikasi untuk periode ini')}
</table>
<h2>Tindak Lanjut</h2><table>
${kv('Kontrak berakhir ≤ 30 hari', computeContractAlerts().filter(a => a.kind === 'CONTRACT' && a.daysLeft <= 30).length + ' karyawan')}
${kv('Probation berakhir ≤ 14 hari', computeContractAlerts().filter(a => a.kind === 'PROBATION' && a.daysLeft <= 14).length + ' karyawan')}
${kv('Arsip dokumen belum lengkap', computeDocumentCompleteness().filter(x => x.percent < 100).length + ' karyawan')}
</table>
<p class="sub">Dokumen ini dihasilkan otomatis oleh Xera HR. Keterlambatan dinilai dari jam mulai shift penugasan + toleransi 5 menit.</p>
</body></html>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});

// ---------- Digest HR ----------
function buildHrDigest() {
  const pendingReqs = db.find('requests', r => r.overallStatus === 'PENDING');
  const onboardings = db.find('onboardings') || [];
  return {
    generatedAt: new Date().toISOString(),
    contractsExpiring30: computeContractAlerts().filter(a => a.kind === 'CONTRACT' && a.daysLeft <= 30).length,
    probationEnding14: computeContractAlerts().filter(a => a.kind === 'PROBATION' && a.daysLeft <= 14).length,
    documentsIncomplete: computeDocumentCompleteness().filter(x => x.percent < 100).length,
    pendingApprovals: pendingReqs.length,
    pendingSwaps: db.find('shift_swaps', s => s.status === 'PENDING').length,
    onboardingIncomplete: onboardings.filter(o => !o.completedAt).length
  };
}
app.get('/api/hr/digest', requireRoles('HR', 'SUPERADMIN'), (req, res) => res.success(buildHrDigest()));
function sendHrDigest(force) {
  const today = jakartaParts().date;
  const weekKey = today.slice(0, 4) + '-W' + Math.ceil(Number(today.slice(8, 10)) / 7) + '-' + today.slice(5, 7);
  const row = db.findOne('settings', s => s.id === 'hr-digest') || {};
  if (!force && row.lastWeekKey === weekKey) return 0;
  const d = buildHrDigest();
  const hrUsers = db.find('employees', e => ['HR', 'SUPERADMIN'].includes(e.role) && e.active !== false);
  const body = `Kontrak ≤30 hari: ${d.contractsExpiring30} • Probation ≤14 hari: ${d.probationEnding14} • Dokumen belum lengkap: ${d.documentsIncomplete} • Persetujuan menunggu: ${d.pendingApprovals} • Tukar shift menunggu: ${d.pendingSwaps} • Onboarding belum tuntas: ${d.onboardingIncomplete}.`;
  for (const h of hrUsers) notifyUser(h.id, 'HR_DIGEST', 'Digest HR mingguan', body, null);
  if (row.id) db.update('settings', 'hr-digest', { lastWeekKey: weekKey, lastSentAt: new Date().toISOString() });
  else db.insert('settings', { id: 'hr-digest', lastWeekKey: weekKey, lastSentAt: new Date().toISOString() });
  return hrUsers.length;
}
app.post('/api/hr/digest/notify', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const sent = sendHrDigest(true);
  res.success({ sent }, `Digest HR terkirim ke ${sent} pengguna HR/Superadmin.`);
});
function checkWeeklyDigest() {
  try {
    const dow = new Date(jakartaParts().date + 'T00:00:00').getDay();
    if (dow === 1) sendHrDigest(false); // Senin (waktu Jakarta)
  } catch (e) { console.error('[HrDigest]', e.message); }
}

// ---------- Kartu ID karyawan ----------
app.get('/api/employees/:id/id-card', (req, res) => {
  const emp = db.findById('employees', req.params.id);
  if (!emp) return res.error('Karyawan tidak ditemukan', 404);
  if (!isSelfOrPrivileged(req, emp.id) && req.user.role !== 'MANAGER' && req.user.role !== 'SPV') {
    return res.error('Tidak berhak mencetak kartu ID karyawan lain.', 403);
  }
  const profile = db.findOne('settings', s => s.id === 'company-profile') || {};
  const company = profile.companyName || 'Xera HR';
  const escH = v => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const code = String(emp.nik || emp.id);
  const bars = [...code].map(c => {
    const w = (c.charCodeAt(0) % 4) + 1;
    return `<span style="display:inline-block; width:${w}px; height:34px; background:#0f172a; margin-right:2px;"></span>`;
  }).join('');
  const html = `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Kartu ID ${escH(emp.name)}</title>
<style>body{font-family:Arial,Helvetica,sans-serif; margin:24px;} .card{width:85.6mm; height:54mm; border-radius:4mm; overflow:hidden; border:1px solid #cbd5e1; display:flex; flex-direction:column;}
.head{background:linear-gradient(120deg,#29246c,#0171bf); color:#fff; padding:8px 12px; font-weight:800; font-size:13px; display:flex; justify-content:space-between;}
.body{flex:1; display:flex; gap:10px; padding:10px 12px;} img{width:22mm; height:27mm; object-fit:cover; border-radius:2mm; border:1px solid #e2e8f0;}
.name{font-size:14px; font-weight:800;} .meta{font-size:10.5px; color:#334155; line-height:1.5;} .foot{padding:6px 12px 8px; text-align:center;}
@media print{body{margin:0;}}</style></head><body>
<div class="card"><div class="head"><span>${escH(company)}</span><span>KARTU KARYAWAN</span></div>
<div class="body">${emp.avatar ? `<img src="${escH(emp.avatar)}" alt="">` : ''}
<div><div class="name">${escH(emp.name)}</div><div class="meta">${escH(emp.roleTitle || emp.role || '')}<br>${escH(emp.department || '')}<br>Bergabung: ${escH(emp.joinDate || '-')}</div></div></div>
<div class="foot"><div>${bars}</div><div style="font-size:10px; letter-spacing:2px; margin-top:2px;">${escH(code)}</div></div></div>
<p style="font-size:11px; color:#64748b;">Gunakan tombol Cetak / Simpan sebagai PDF pada peramban. Pola garis di atas adalah representasi kode karyawan, bukan barcode tersertifikasi.</p>
</body></html>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});

app.patch('/api/attendance/:id/correction', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const att = db.findById('attendance', req.params.id);
  if (!att) return res.error('Catatan presensi tidak ditemukan', 404);
  const { clockIn, clockOut, reason } = req.body || {};
  if (!reason || !String(reason).trim()) return res.error('Alasan koreksi wajib diisi (jejak audit).', 400);
  const timeOk = v => v === undefined || v === null || v === '' || /^\d{2}:\d{2}(:\d{2})?$/.test(String(v));
  if (!timeOk(clockIn) || !timeOk(clockOut)) return res.error('Format jam harus HH:MM.', 400);
  const before = { clockIn: att.clockIn || null, clockOut: att.clockOut || null };
  const patch = {};
  if (clockIn !== undefined) patch.clockIn = clockIn || null;
  if (clockOut !== undefined) patch.clockOut = clockOut || null;
  const merged = { ...att, ...patch };
  const { shiftById, assignmentByKey, officeCtx } = shiftContext();
  const lm = lateMinutesFor(merged, assignmentByKey, shiftById, officeCtx);
  if (lm !== null) patch.isLate = lm > 0;
  patch.corrections = [...(att.corrections || []), {
    by: req.user.id, byName: req.user.name, at: new Date().toISOString(),
    reason: String(reason).trim().slice(0, 300), before, after: { clockIn: merged.clockIn || null, clockOut: merged.clockOut || null }
  }];
  const updated = db.update('attendance', att.id, patch);
  recordAuditEvent(req, 'CORRECT_ATTENDANCE', 'attendance', att.id, { employeeId: att.employeeId, date: att.date, reason: patch.corrections[patch.corrections.length - 1].reason });
  res.success(updated, 'Presensi dikoreksi dan tercatat di jejak audit.');
});

// ==================== OFFICE LOCATIONS (GEOFENCE) ====================
const locationReadRoles = requireRoles('HR', 'SUPERADMIN', 'MANAGER', 'SPV');
const locationWriteRoles = requireRoles('HR', 'SUPERADMIN');
app.get('/api/locations', locationReadRoles, (req, res) => res.success(db.find('locations')));

function validateLocationPayload(body) {
  const name = String(body.name || '').trim();
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  const radiusM = body.radiusM === undefined ? 100 : Number(body.radiusM);
  if (!name) return { error: 'Nama lokasi wajib diisi.' };
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return { error: 'Latitude tidak valid (-90 s/d 90).' };
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) return { error: 'Longitude tidak valid (-180 s/d 180).' };
  if (!Number.isFinite(radiusM) || radiusM < 10 || radiusM > 5000) return { error: 'Radius harus antara 10 dan 5000 meter.' };
  return { value: { name, address: String(body.address || '').trim(), lat, lng, radiusM, isActive: body.isActive !== false } };
}

app.post('/api/locations', locationWriteRoles, (req, res) => {
  const { error, value } = validateLocationPayload(req.body);
  if (error) return res.error(error, 400);
  const created = db.insert('locations', { ...value, createdBy: req.user.id });
  recordAuditEvent(req, 'CREATE', 'location', created.id, { name: value.name });
  res.success(created, 'Lokasi kantor berhasil ditambahkan.');
});

app.patch('/api/locations/:id', locationWriteRoles, (req, res) => {
  const existing = db.findById('locations', req.params.id);
  if (!existing) return res.error('Lokasi tidak ditemukan', 404);
  const merged = { ...existing, ...req.body };
  const { error, value } = validateLocationPayload(merged);
  if (error) return res.error(error, 400);
  const updated = db.update('locations', req.params.id, value);
  recordAuditEvent(req, 'UPDATE', 'location', req.params.id, { name: value.name });
  res.success(updated, 'Lokasi kantor berhasil diperbarui.');
});

app.delete('/api/locations/:id', locationWriteRoles, (req, res) => {
  const existing = db.findById('locations', req.params.id);
  if (!existing) return res.error('Lokasi tidak ditemukan', 404);
  db.delete('locations', req.params.id);
  recordAuditEvent(req, 'DELETE', 'location', req.params.id, { name: existing.name });
  res.success({ id: req.params.id }, 'Lokasi kantor berhasil dihapus. Karyawan yang ditugaskan ke lokasi ini kembali ke mode semua lokasi aktif.');
});

// Reverse geocoding untuk formulir lokasi kantor (30 Okt 2026, permintaan
// user): tombol "Pakai Lokasi Saya Saat Ini" harus mengisi Alamat juga, bukan
// hanya lintang/bujur. Konversi koordinat menjadi alamat dilakukan di server
// lewat OpenStreetMap Nominatim supaya tetap jalan walau jaringan klien
// terbatas dan User-Agent teridentifikasi jelas. Kegagalan layanan alamat
// TIDAK menggagalkan pengisian koordinat di klien (address dikembalikan '').
app.get('/api/geocode/reverse', locationWriteRoles, async (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return res.error('Koordinat tidak valid.', 400);
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`, {
      headers: { 'User-Agent': 'XeraHR/1.0 (https://xerahris.cloud)' },
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (!r.ok) return res.success({ address: '' });
    const j = await r.json();
    const a = (j && j.address) || {};
    const parts = [];
    const push = (v) => { if (v && !parts.some(p => p.toLowerCase() === String(v).toLowerCase())) parts.push(String(v)); };
    if (a.road) push(a.house_number ? `${a.road} No. ${a.house_number}` : a.road);
    push(a.neighbourhood); push(a.suburb); push(a.village); push(a.quarter);
    push(a.city_district); push(a.city || a.town || a.municipality); push(a.state); push(a.postcode); push(a.country);
    const composed = parts.join(', ');
    res.success({ address: composed.length >= 8 ? composed : (j.display_name || '') });
  } catch (e) {
    res.success({ address: '' });
  }
});

// The signed-in employee's placement context: which office their attendance
// syncs to. Available to every role (the locations master itself stays
// HR/SPV+) so web and mobile can show "Penempatan: …" to the employee.
app.get('/api/attendance/my-placement', (req, res) => {
  const employee = db.findById('employees', req.user.id);
  const active = db.find('locations', l => l.isActive !== false);
  const placement = placementLocationOf(employee);
  let mode = 'UNSET';
  if (employee && employee.allowAllLocations) mode = 'ALL';
  else if (placement && active.some(l => l.id === placement.id)) mode = 'PLACEMENT';
  res.success({
    mode,
    placement: placement ? { id: placement.id, name: placement.name, address: placement.address || '', radiusM: placement.radiusM, lat: placement.lat, lng: placement.lng } : null,
    placementName: placement ? placement.name : null,
    activeLocationNames: active.map(l => l.name),
    usingFallbackOffice: active.length === 0,
    fallbackOfficeName: OFFICE_GEO.label,
    fallbackOffice: active.length === 0 ? { name: OFFICE_GEO.label, lat: OFFICE_GEO.lat, lng: OFFICE_GEO.lng, radiusM: OFFICE_GEO.radiusM } : null
  });
});

// ===== FLAG ANOMALI LOKASI (A6, 26 Okt 2026) =====
// Heuristik server-side untuk peninjauan HR — BUKAN bukti pemalsuan dan
// TIDAK PERNAH memblokir clock (keputusan blokir tetap hanya dari jarak).
// Deteksi mock murni TIDAK dimungkinkan dari browser: Web Geolocation tidak
// menyediakan API mock-provider (hanya aplikasi native Android yang punya
// Location.isFromMockProvider). Yang bisa dideteksi dari server:
// - null-island: (0,0) — koordinat default yang tidak pernah menjadi kantor.
// - zero-accuracy / coarse-accuracy: akurasi 0 atau > 2000 m.
// - impossible-travel: kecepatan > 1000 km/jam dari titik absensi sebelumnya
//   (di atas kecepatan pesawat komersial; waktu memakai jam server lokal
//   date+time, selisih dibulatkan ke bawah minimal 1 menit agar jitter menit
//   tidak meledakkan kecepatan). Waktu mundur / parse gagal → dilewati.
// Jalur sinkronisasi offline TIDAK diberi flag ini (v1): entri offline membawa
// capturedAt dari perangkat (tidak tepercaya untuk uji travel) dan sinkron
// tertunda adalah perilaku normal — geofence tetap dinilai seperti biasa.
function computeGpsFlags(curr, prev) {
  const flags = [];
  if (!curr) return flags;
  if (curr.latitude === 0 && curr.longitude === 0) flags.push('null-island');
  if (curr.accuracy !== undefined && curr.accuracy !== null && Number.isFinite(Number(curr.accuracy))) {
    const acc = Number(curr.accuracy);
    if (acc === 0) flags.push('zero-accuracy');
    else if (acc > 2000) flags.push('coarse-accuracy');
  }
  if (prev && prev.latitude != null && prev.longitude != null && prev.date && prev.time && curr.date && curr.time) {
    // Jam absensi tersimpan HH:MM:SS (bukan HH:MM) — normalisasi dulu,
    // kalau tidak Date.parse mengembalikan NaN dan uji travel dilewati diam-diam.
    const toMs = (date, time) => Date.parse(`${date}T${time.length === 5 ? `${time}:00` : time}+07:00`);
    const prevMs = toMs(prev.date, prev.time);
    const nowMs = toMs(curr.date, curr.time);
    if (Number.isFinite(prevMs) && Number.isFinite(nowMs) && nowMs >= prevMs) {
      const mins = Math.max((nowMs - prevMs) / 60000, 1);
      const kmh = (haversineMeters(curr.latitude, curr.longitude, prev.latitude, prev.longitude) / 1000) / (mins / 60);
      if (kmh > 1000) flags.push('impossible-travel');
    }
  }
  return flags;
}

// Titik absensi terakhir karyawan (IN atau OUT terbaru) untuk uji travel.
// Record lama (pra-A6) tanpa latitude tersimpan dilewati otomatis.
function latestGpsPoint(employeeId) {
  let best = null;
  for (const a of db.find('attendance', x => x.employeeId === employeeId)) {
    const candidates = [];
    if (a.outLatitude != null && a.outLongitude != null && a.clockOut) candidates.push({ latitude: Number(a.outLatitude), longitude: Number(a.outLongitude), date: a.date, time: a.clockOut });
    if (a.latitude != null && a.longitude != null && a.clockIn) candidates.push({ latitude: Number(a.latitude), longitude: Number(a.longitude), date: a.date, time: a.clockIn });
    for (const c of candidates) {
      const t = `${c.date}T${c.time}`;
      if (!best || t > best.t) best = { ...c, t };
    }
  }
  return best;
}

const GPS_FLAG_LABELS = { 'null-island': 'koordinat (0,0)', 'zero-accuracy': 'akurasi GPS 0', 'coarse-accuracy': 'akurasi GPS > 2 km', 'impossible-travel': 'perpindahan mustahil (>1000 km/jam dari absensi sebelumnya)' };

// Cek deteksi wajah di server untuk pratinjau aplikasi (sesudah ambil foto,
// sebelum kirim presensi): aplikasi menampilkan hasil deteksi server, bukan
// deteksi di perangkat. Tidak menulis data apa pun. Dibatasi 20x/menit/user.
const faceCheckHits = new Map();
app.post('/api/attendance/face-check', async (req, res) => {
  const userId = req.user && req.user.id;
  if (!userId) return res.error('Tidak terautentikasi.', 401);
  const nowMs = Date.now();
  const hits = (faceCheckHits.get(userId) || []).filter(t => nowMs - t < 60000);
  if (hits.length >= 20) return res.error('Terlalu banyak permintaan cek wajah. Coba lagi sebentar lagi.', 429);
  hits.push(nowMs); faceCheckHits.set(userId, hits);
  const det = await detectFaceViaService(req.body && req.body.photo);
  if (!det) return res.success({ available: false, faceDetected: false, faceCount: 0 }, 'Layanan deteksi wajah server sedang tidak tersedia.');
  const msg = det.count === 1 ? 'Wajah terdeteksi oleh server.' : det.count === 0 ? 'Wajah tidak terdeteksi oleh server.' : 'Lebih dari satu wajah terdeteksi oleh server.';
  return res.success({ available: true, serverVerified: true, faceDetected: det.count >= 1, faceCount: det.count, score: det.scores.length ? det.scores[0] : null }, msg);
});

app.post('/api/attendance/clock', async (req, res) => {
  const { type, location, photo, latitude, longitude, accuracy } = req.body;
  const employeeId = req.user.id;
  const employeeName = req.user.name;
  if (!employeeId || !type) {
    return res.error('Parameter clock-in/out tidak lengkap', 400);
  }
  // Mock location yang diakui klien: ditolak sebelum penilaian apa pun.
  if (clientReportsMocked(req.body)) return res.error(MOCK_LOCATION_MESSAGE, 400);
  // Pengaturan absensi + verifikasi wajah: verdict hilang/gagal ditolak saat
  // setting aktif (sebelum ada perubahan data apa pun). Bila payload membawa
  // faceDescriptor, verdict dinilai ulang oleh server (resolveFaceCheck).
  const attSettings = attendanceSettings();
  const faceCheck = await applyServerFaceDetection(employeeId, req.body.faceCheck, req.body.faceDescriptor, photo, attSettings);
  const faceErr = faceVerdictError(faceCheck, attSettings);
  if (faceErr) return res.error(faceErr, 400);

  // Local (Asia/Jakarta) calendar date & time — never UTC, so an early-morning
  // clock-in is never recorded against yesterday's date.
  const nowLocal = jakartaParts();
  const today = nowLocal.date;
  const nowTime = nowLocal.time;

  let record = db.findOne('attendance', a => a.employeeId === employeeId && a.date === today);

  // Honest geofence validation: coordinates are checked server-side against the
  // configured office radius. No coordinates -> the record is marked UNVERIFIED
  // instead of claiming a verification that never happened.
  const hasCoords = latitude !== undefined && latitude !== null && longitude !== undefined && longitude !== null
    && Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude));
  let geoStatus = 'UNVERIFIED';
  let distanceM = null;
  let matchedLocationId = null;
  let matchedLocationName = null;
  let matchedRadiusM = null;
  // Placement snapshot: attendance syncs to the employee's placement office.
  const employeeForPlacement = db.findById('employees', employeeId);
  const placementLoc = placementLocationOf(employeeForPlacement);
  const placementLocationId = placementLoc ? placementLoc.id : null;
  const placementName = placementLoc ? placementLoc.name : null;
  let assignment = null;
  if (hasCoords) {
    let verdict = evaluateGeofence(employeeForPlacement, Number(latitude), Number(longitude), attSettings.maxDistanceM);
    // Tugas luar kota yang disetujui: cek jarak kantor ditangguhkan (atau
    // dialihkan ke titik tugas bila ada), dan record ditandai untuk HR.
    assignment = attSettings.outOfTownEnabled ? activeOutOfTown(employeeId, today) : null;
    if (assignment) {
      if (assignment.tempLat !== undefined && assignment.tempLat !== null && assignment.tempLng !== undefined && assignment.tempLng !== null) {
        const d = haversineMeters(Number(latitude), Number(longitude), Number(assignment.tempLat), Number(assignment.tempLng));
        const r = Number(assignment.tempRadiusM) || attSettings.maxDistanceM;
        verdict = { geoStatus: d <= r ? 'VERIFIED' : 'OUTSIDE_RADIUS', distanceM: d, locationId: assignment.id, locationName: assignment.city || 'Titik tugas luar kota', radiusM: r };
      } else {
        verdict = { geoStatus: 'OUT_OF_TOWN', distanceM: verdict.distanceM, locationId: assignment.id, locationName: assignment.city || 'Tugas luar kota', radiusM: null };
      }
    }
    if (!assignment && verdict.geoStatus === 'OUTSIDE_RADIUS' && attSettings.outsideRadiusMode === 'block') {
      return res.error(`Clock ditolak: lokasi Anda ${verdict.distanceM} m dari ${verdict.locationName || 'kantor'} (batas ${verdict.radiusM} m). Dekati lokasi penempatan Anda atau ajukan Tugas Luar Kota.`, 400);
    }
    geoStatus = verdict.geoStatus;
    distanceM = verdict.distanceM;
    matchedLocationId = verdict.locationId;
    matchedLocationName = verdict.locationName;
    matchedRadiusM = verdict.radiusM;
  }
  // Flag anomali lokasi (A6): dihitung dari titik absensi sebelumnya + data
  // kiriman ini; tidak mengubah geoStatus maupun keputusan blokir.
  const gpsFlags = hasCoords ? computeGpsFlags(
    { latitude: Number(latitude), longitude: Number(longitude), accuracy: accuracy !== undefined && accuracy !== null ? Number(accuracy) : null, date: today, time: nowTime },
    latestGpsPoint(employeeId)) : [];
  const flagNote = gpsFlags.length ? ` Ditandai untuk peninjauan HR (anomali lokasi: ${gpsFlags.map(f => GPS_FLAG_LABELS[f] || f).join(', ')}).` : '';
  const locString = hasCoords
    ? `${location || matchedLocationName || OFFICE_GEO.label} (Lat: ${Number(latitude).toFixed(4)}, Long: ${Number(longitude).toFixed(4)}, ${distanceM} m dari ${matchedLocationName || 'kantor'})`
    : (location || matchedLocationName || OFFICE_GEO.label);
  const geoMessage = geoStatus === 'OUT_OF_TOWN'
    ? `Tugas luar kota (${matchedLocationName || 'penugasan disetujui'}) — cek jarak kantor ditangguhkan selama penugasan.`
    : geoStatus === 'VERIFIED'
    ? (placementName && matchedLocationId === placementLocationId
      ? `Lokasi terverifikasi — sesuai penempatan Anda di ${placementName}.`
      : `Lokasi terverifikasi di dalam radius ${matchedLocationName || 'kantor'}.`)
    : geoStatus === 'OUTSIDE_RADIUS'
      ? (placementName
        ? `Lokasi berada ${distanceM} m dari ${placementName} — lokasi penempatan Anda (di luar radius ${matchedRadiusM} m) dan ditandai untuk peninjauan HR.`
        : `Lokasi berada ${distanceM} m dari ${matchedLocationName || 'kantor'} (di luar radius ${matchedRadiusM} m) dan ditandai untuk peninjauan HR.`)
      : 'Lokasi tidak terverifikasi (koordinat tidak tersedia).';

  if (type === 'IN') {
    if (record) {
      return res.error('Anda sudah melakukan Clock-In hari ini.', 400);
    }
    // Shift snapshot: record today's assigned shift (if any) on the attendance record.
    const todayAssignment = db.findOne('shift_assignments', a => a.employeeId === employeeId && a.date === today);
    const shiftDef = todayAssignment ? db.findById('shifts', todayAssignment.shiftId) : null;
    // Office Time snapshot: pola yang ditugaskan (bila ada) ikut tercatat.
    const otAsg = db.findOne('office_time_assignments', a => a.employeeId === employeeId);
    const otPat = otAsg ? db.findById('office_times', otAsg.officeTimeId) : null;
    const created = db.insert('attendance', {
      employeeId,
      employeeName: employeeName || 'Employee',
      date: today,
      clockIn: nowTime,
      clockOut: null,
      status: 'WORKING',
      location: locString,
      geoStatus,
      distanceM,
      locationId: matchedLocationId,
      locationName: matchedLocationName,
      placementLocationId,
      placementName,
      shiftId: shiftDef ? shiftDef.id : null,
      shiftName: shiftDef ? shiftDef.name : null,
      officeTimeId: otPat ? otPat.id : null,
      officeTimeName: otPat ? otPat.name : null,
      photo: photo || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=120',
      faceCheck: faceCheck || null,
      outOfTownId: assignment ? assignment.id : null,
      attendanceMode: assignment ? 'OUT_OF_TOWN' : 'OFFICE',
      latitude: hasCoords ? Number(latitude) : null,
      longitude: hasCoords ? Number(longitude) : null,
      accuracyM: accuracy !== undefined && accuracy !== null ? Number(accuracy) : null,
      gpsFlags
    });
    return res.success(created, `Clock-In berhasil dicatat. ${geoMessage}${flagNote}`);
  } else if (type === 'OUT') {
    if (!record) {
      return res.error('Anda belum melakukan Clock-In hari ini.', 400);
    }
    if (record.clockOut) {
      return res.error('Anda sudah melakukan Clock-Out hari ini.', 400);
    }
    const updated = db.update('attendance', record.id, {
      clockOut: nowTime,
      status: 'PRESENT',
      outLocation: locString,
      outGeoStatus: geoStatus,
      outDistanceM: distanceM,
      outLocationId: matchedLocationId,
      outLocationName: matchedLocationName,
      outPlacementLocationId: placementLocationId,
      outPlacementName: placementName,
      outPhoto: photo || record.photo,
      outFaceCheck: faceCheck || null,
      outLatitude: hasCoords ? Number(latitude) : null,
      outLongitude: hasCoords ? Number(longitude) : null,
      outAccuracyM: accuracy !== undefined && accuracy !== null ? Number(accuracy) : null,
      outGpsFlags: gpsFlags,
      ...(assignment ? { outOfTownId: assignment.id, attendanceMode: 'OUT_OF_TOWN' } : {})
    });
    return res.success(updated, `Clock-Out berhasil dicatat. ${geoMessage}${flagNote}`);
  }

  res.error('Jenis aksi absensi tidak dikenali.', 400);
});

// ==================== OFFLINE ATTENDANCE SYNC (fitur #8) ====================
// Presensi yang dicatat aplikasi mobile saat tidak ada koneksi dikirim ulang
// lewat endpoint ini dengan waktu tangkap ASLI dari perangkat (capturedAt).
// Setiap entri idempoten via clientId (sinkron ulang tidak menggandakan),
// geofence dinilai sama seperti presensi online, dan record ditandai
// source='OFFLINE_SYNC' + syncedAt agar HR tahu asal datanya. Batas: waktu
// tangkap tidak boleh di masa depan (> 10 menit) atau lebih lama dari 3 hari
// (dipersempit dari 31 hari, Fase 2-3/M4).
app.post('/api/attendance/sync', async (req, res) => {
  const entries = Array.isArray(req.body && req.body.entries) ? req.body.entries : null;
  if (!entries || !entries.length) return res.error('Daftar presensi offline kosong.', 400);
  if (entries.length > 50) return res.error('Maksimal 50 entri per sinkronisasi.', 400);
  const employeeId = req.user.id;
  const employeeName = req.user.name;
  const employee = db.findById('employees', employeeId);
  const placementLoc = placementLocationOf(employee);
  // Sinkronisasi offline menilai verdict wajah dengan aturan yang sama
  // seperti presensi online bila mode wajah aktif (Fase 2-3/M4): entri yang
  // gagal DITOLAK per entri (dilaporkan di results), entri lain tetap jalan —
  // sinkronisasi tidak pernah memblokir seluruh batch, hanya entri bermasalah.
  const attSettings = attendanceSettings();
  const nowMs = Date.now();
  const results = [];

  for (const e of entries) {
    const clientId = typeof e.clientId === 'string' ? e.clientId.slice(0, 80) : '';
    const fail = message => results.push({ clientId, status: 'REJECTED', message });
    if (!clientId) { results.push({ clientId: '', status: 'REJECTED', message: 'clientId wajib ada.' }); continue; }
    const dup = db.findOne('attendance', a => a.employeeId === employeeId && (a.inSyncClientId === clientId || a.outSyncClientId === clientId));
    if (dup) { results.push({ clientId, status: 'DUPLICATE', recordId: dup.id }); continue; }
    if (!['IN', 'OUT'].includes(e.type)) { fail('Jenis presensi tidak dikenal.'); continue; }
    const captured = new Date(e.capturedAt);
    if (isNaN(captured.getTime())) { fail('Waktu tangkap tidak valid.'); continue; }
    if (captured.getTime() > nowMs + 10 * 60 * 1000) { fail('Waktu tangkap berada di masa depan — periksa jam perangkat Anda.'); continue; }
    if (captured.getTime() < nowMs - 3 * 864e5) { fail('Presensi lebih dari 3 hari tidak dapat disinkronkan — hubungi HR.'); continue; }
    if (clientReportsMocked(e)) { fail(MOCK_LOCATION_MESSAGE); continue; }
    const entryFaceCheck = await applyServerFaceDetection(employeeId, e.faceCheck, e.faceDescriptor, e.photo, attSettings);
    const entryFaceErr = faceVerdictError(entryFaceCheck, attSettings);
    if (entryFaceErr) { fail(entryFaceErr); continue; }
    const parts = jakartaParts(captured);
    const date = parts.date, time = parts.time;

    const hasCoords = e.latitude !== undefined && e.latitude !== null && e.longitude !== undefined && e.longitude !== null
      && Number.isFinite(Number(e.latitude)) && Number.isFinite(Number(e.longitude));
    let geoStatus = 'UNVERIFIED', distanceM = null, matchedLocationId = null, matchedLocationName = null;
    let syncAssignment = null;
    if (hasCoords) {
      let verdict = evaluateGeofence(employee, Number(e.latitude), Number(e.longitude), attSettings.maxDistanceM);
      syncAssignment = attSettings.outOfTownEnabled ? activeOutOfTown(employeeId, date) : null;
      if (syncAssignment) {
        if (syncAssignment.tempLat !== undefined && syncAssignment.tempLat !== null && syncAssignment.tempLng !== undefined && syncAssignment.tempLng !== null) {
          const d = haversineMeters(Number(e.latitude), Number(e.longitude), Number(syncAssignment.tempLat), Number(syncAssignment.tempLng));
          const r = Number(syncAssignment.tempRadiusM) || attSettings.maxDistanceM;
          verdict = { geoStatus: d <= r ? 'VERIFIED' : 'OUTSIDE_RADIUS', distanceM: d, locationId: syncAssignment.id, locationName: syncAssignment.city || 'Titik tugas luar kota', radiusM: r };
        } else {
          verdict = { geoStatus: 'OUT_OF_TOWN', distanceM: verdict.distanceM, locationId: syncAssignment.id, locationName: syncAssignment.city || 'Tugas luar kota', radiusM: null };
        }
      }
      geoStatus = verdict.geoStatus;
      distanceM = verdict.distanceM;
      matchedLocationId = verdict.locationId;
      matchedLocationName = verdict.locationName;
    }
    const locString = hasCoords
      ? `${e.location || matchedLocationName || OFFICE_GEO.label} (Lat: ${Number(e.latitude).toFixed(4)}, Long: ${Number(e.longitude).toFixed(4)}, ${distanceM} m dari ${matchedLocationName || 'kantor'})`
      : (e.location || matchedLocationName || OFFICE_GEO.label);
    const syncMeta = { capturedAt: captured.toISOString(), syncedAt: new Date().toISOString() };

    const record = db.findOne('attendance', a => a.employeeId === employeeId && a.date === date);
    if (e.type === 'IN') {
      if (record) { fail(`Sudah ada Clock-In pada ${date}.`); continue; }
      const assignment = db.findOne('shift_assignments', a => a.employeeId === employeeId && a.date === date);
      const shiftDef = assignment ? db.findById('shifts', assignment.shiftId) : null;
      const created = db.insert('attendance', {
        employeeId,
        employeeName: employeeName || 'Employee',
        date,
        clockIn: time,
        clockOut: null,
        status: 'WORKING',
        location: locString,
        geoStatus,
        distanceM,
        locationId: matchedLocationId,
        locationName: matchedLocationName,
        placementLocationId: placementLoc ? placementLoc.id : null,
        placementName: placementLoc ? placementLoc.name : null,
        shiftId: shiftDef ? shiftDef.id : null,
        shiftName: shiftDef ? shiftDef.name : null,
        photo: e.photo || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=120',
        faceCheck: entryFaceCheck,
        outOfTownId: syncAssignment ? syncAssignment.id : null,
        attendanceMode: syncAssignment ? 'OUT_OF_TOWN' : 'OFFICE',
        source: 'OFFLINE_SYNC',
        inSyncClientId: clientId,
        outSyncClientId: null,
        ...syncMeta
      });
      results.push({ clientId, status: 'SYNCED', recordId: created.id });
    } else {
      if (!record || !record.clockIn) { fail(`Belum ada Clock-In pada ${date} untuk dipasangkan Clock-Out.`); continue; }
      if (record.clockOut) { fail(`Sudah ada Clock-Out pada ${date}.`); continue; }
      const updated = db.update('attendance', record.id, {
        clockOut: time,
        status: 'PRESENT',
        outLocation: locString,
        outGeoStatus: geoStatus,
        outDistanceM: distanceM,
        outLocationId: matchedLocationId,
        outLocationName: matchedLocationName,
        outPlacementLocationId: placementLoc ? placementLoc.id : null,
        outPlacementName: placementLoc ? placementLoc.name : null,
        outPhoto: e.photo || record.photo,
        outFaceCheck: entryFaceCheck,
        ...(syncAssignment ? { outOfTownId: syncAssignment.id, attendanceMode: 'OUT_OF_TOWN' } : {}),
        outSource: 'OFFLINE_SYNC',
        outSyncClientId: clientId,
        outCapturedAt: captured.toISOString(),
        outSyncedAt: new Date().toISOString()
      });
      results.push({ clientId, status: 'SYNCED', recordId: updated.id });
    }
  }
  const synced = results.filter(r => r.status === 'SYNCED').length;
  const duplicates = results.filter(r => r.status === 'DUPLICATE').length;
  const rejected = results.filter(r => r.status === 'REJECTED').length;
  res.success({ results, synced, duplicates, rejected },
    `Sinkronisasi selesai: ${synced} tercatat, ${duplicates} duplikat dilewati, ${rejected} ditolak.`);
});

// ==================== PENGATURAN ABSENSI ====================
// Dibaca semua user login (klien butuh untuk gating tombol); diubah HR saja.
app.get('/api/settings/attendance', (req, res) => {
  res.success(attendanceSettings());
});
app.put('/api/settings/attendance', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (typeof b.faceRequired === 'boolean') patch.faceRequired = b.faceRequired;
  if (typeof b.faceMatchRequired === 'boolean') patch.faceMatchRequired = b.faceMatchRequired;
  if (b.faceMatchThreshold !== undefined) {
    const n = Number(b.faceMatchThreshold);
    if (Number.isFinite(n) && n >= 0.3 && n <= 0.9) patch.faceMatchThreshold = n;
  }
  if (b.maxDistanceM !== undefined) {
    const n = Number(b.maxDistanceM);
    if (Number.isFinite(n) && n >= 10 && n <= 5000) patch.maxDistanceM = Math.round(n);
  }
  if (b.outsideRadiusMode === 'flag' || b.outsideRadiusMode === 'block') patch.outsideRadiusMode = b.outsideRadiusMode;
  if (typeof b.outOfTownEnabled === 'boolean') patch.outOfTownEnabled = b.outOfTownEnabled;
  if (typeof b.visitPlanEnforced === 'boolean') patch.visitPlanEnforced = b.visitPlanEnforced;
  const existing = db.findOne('settings', s => s.id === 'attendance-settings');
  if (existing) db.update('settings', existing.id, patch);
  else db.insert('settings', { id: 'attendance-settings', ...patch });
  res.success(attendanceSettings(), 'Pengaturan absensi disimpan.');
});

// ==================== KELOLA MENU & TOOLS ====================
// HR/SUPERADMIN dapat menyembunyikan (visible) atau menonaktifkan (enabled)
// menu sidebar HRIS dari halaman Kelola Menu & Tools. Dibaca semua user
// login karena sidebar setiap klien menerapkannya. Menu inti (dashboard,
// menuSettings) tidak pernah bisa dimatikan: server membuangnya dari
// konfigurasi tersimpan. Entri yang sama dengan default (tampil + aktif)
// tidak disimpan supaya record tetap kecil.
const MENU_IDS = ['dashboard', 'attendance', 'attendanceSummary', 'requests', 'approvalFlows', 'customForms', 'leaveCalendar', 'employees', 'importEmployees', 'payroll', 'payrollCalc', 'payrollControl', 'mySlip', 'cashAdvances', 'savings', 'overtimeRates', 'assets', 'letters', 'documentCenter', 'contracts', 'kpi', 'okrPip', 'recruitment', 'onboarding', 'offboarding', 'portalAdmin', 'psikotes', 'trainings', 'branches', 'reviews360', 'surveys', 'orgChart', 'shifts', 'officeTimes', 'attendanceControl', 'attendanceSettings', 'ga-tiket', 'ga-travel', 'ga-kendaraan', 'ga-ruangan', 'ga-vendor', 'ga-barang', 'ga-reimb', 'reports', 'analytics', 'export', 'security', 'auditLog', 'userRoles', 'positions', 'expiryCenter', 'backupRestore', 'dataPrivacy', 'notifSettings', 'companyProfile', 'menuSettings'];
const MENU_PROTECTED = ['dashboard', 'menuSettings'];
function menuVisibilityConfig() {
  const rec = db.findOne('settings', s => s.id === 'menu-visibility');
  return { menus: (rec && rec.menus) || {} };
}
app.get('/api/settings/menus', (req, res) => {
  res.success(menuVisibilityConfig());
});
app.put('/api/settings/menus', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const incoming = (req.body && req.body.menus) || {};
  const clean = {};
  for (const [id, cfg] of Object.entries(incoming)) {
    if (!MENU_IDS.includes(id)) continue;
    if (MENU_PROTECTED.includes(id)) continue;
    const entry = { visible: !cfg || cfg.visible !== false, enabled: !cfg || cfg.enabled !== false };
    if (entry.visible && entry.enabled) continue;
    clean[id] = entry;
  }
  const existing = db.findOne('settings', s => s.id === 'menu-visibility');
  if (existing) db.update('settings', existing.id, { menus: clean });
  else db.insert('settings', { id: 'menu-visibility', menus: clean });
  recordAuditEvent(req, 'UPDATE', 'menu_visibility', 'menu-visibility', { menus: Object.keys(clean) });
  res.success({ menus: clean }, 'Pengaturan menu disimpan.');
});

// ==================== TUGAS LUAR KOTA ====================
app.get('/api/out-of-town', (req, res) => {
  const isHR = ['HR', 'SUPERADMIN'].includes(req.user.role);
  const all = db.find('out_of_town', () => true);
  const list = isHR ? all : all.filter(a => a.employeeId === req.user.id);
  list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  res.success(list);
});
app.get('/api/out-of-town/my-active', (req, res) => {
  const today = jakartaParts().date;
  const a = attendanceSettings().outOfTownEnabled ? activeOutOfTown(req.user.id, today) : null;
  res.success(a || null);
});
app.post('/api/out-of-town', (req, res) => {
  const b = req.body || {};
  const isHR = ['HR', 'SUPERADMIN'].includes(req.user.role);
  const employeeId = (isHR && b.employeeId) ? b.employeeId : req.user.id;
  const emp = db.findById('employees', employeeId);
  if (!emp) return res.error('Karyawan tidak ditemukan', 404);
  if (!b.city || !b.startDate || !b.endDate) return res.error('Kota tujuan, tanggal mulai, dan tanggal selesai wajib diisi.', 400);
  if (b.endDate < b.startDate) return res.error('Tanggal selesai tidak boleh sebelum tanggal mulai.', 400);
  const created = db.insert('out_of_town', {
    employeeId,
    employeeName: emp.name,
    city: String(b.city).slice(0, 100),
    purpose: String(b.purpose || '').slice(0, 300),
    startDate: b.startDate,
    endDate: b.endDate,
    tempLat: (b.tempLat !== undefined && b.tempLat !== null && b.tempLat !== '') ? Number(b.tempLat) : null,
    tempLng: (b.tempLng !== undefined && b.tempLng !== null && b.tempLng !== '') ? Number(b.tempLng) : null,
    tempRadiusM: (b.tempRadiusM !== undefined && b.tempRadiusM !== null && b.tempRadiusM !== '') ? Math.round(Number(b.tempRadiusM)) : null,
    status: (isHR && b.status === 'APPROVED') ? 'APPROVED' : 'PENDING',
    createdBy: req.user.id,
    approvedBy: null
  });
  res.success(created, 'Pengajuan Tugas Luar Kota dibuat.');
});
app.put('/api/out-of-town/:id/approve', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const a = db.findOne('out_of_town', x => x.id === req.params.id);
  if (!a) return res.error('Pengajuan tidak ditemukan', 404);
  res.success(db.update('out_of_town', a.id, { status: 'APPROVED', approvedBy: req.user.id }));
});
app.put('/api/out-of-town/:id/reject', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const a = db.findOne('out_of_town', x => x.id === req.params.id);
  if (!a) return res.error('Pengajuan tidak ditemukan', 404);
  res.success(db.update('out_of_town', a.id, { status: 'REJECTED', approvedBy: req.user.id }));
});

// ==================== VISIT PLAN (Kolabo HRM, 28 Okt 2026) ====================
// Modul TERPISAH dari Tugas Luar Kota, dengan alasan yang jelas:
// - Tugas Luar Kota = pengajuan karyawan per kota, alur approval
//   PENDING -> APPROVED, yang menangguhkan cek jarak kantor (radius null
//   kecuali titik temp disertakan). Cocok untuk dinas ad-hoc.
// - Visit Plan = rencana HR per titik kunjungan: grup per perusahaan/cabang,
//   titik dengan lat/long + radius meter, penugasan multi-karyawan, periode
//   aktif, dan mode enforcement rute/rencana. Memaksakan titik/radius/
//   enforcement ke out_of_town akan mengubah semantik approval-nya dan
//   merusak perilaku clock-in lama, jadi koleksi baru dipakai:
//   visit_groups, visit_points, visit_assignments, visit_attendance.
// - Check-in/out kunjungan adalah aksi TERPISAH dari clock-in/out kantor:
//   tidak menulis koleksi 'attendance', sehingga payroll dan rekap absensi
//   tidak berubah. HR memantau lewat daftar Visit Attendance.
// - Mode enforcement disimpan di attendance-settings sebagai visitPlanEnforced
//   (default false = MATI, perilaku lama dipertahankan: kunjungan diterima
//   tanpa validasi titik). Bila AKTIF, check-in/out hanya diterima di dalam
//   radius titik yang ditugaskan pada periode aktif; di luar itu DITOLAK
//   dengan pesan jelas, dan percobaan check-in yang ditolak tetap tercatat
//   di visit_attendance berstatus REJECTED agar HR melihatnya.
const visitPlanWriteRoles = requireRoles('HR', 'SUPERADMIN');
const visitPlanReadRoles = requireRoles('HR', 'SUPERADMIN', 'MANAGER', 'SPV');
function visitGroupToPublic(g) {
  if (!g) return null;
  const points = db.find('visit_points', p => p.groupId === g.id);
  const assigns = db.find('visit_assignments', a => a.groupId === g.id);
  return { ...g, points, pointCount: points.length, assignments: assigns, memberCount: assigns.length };
}
function visitAssignmentActiveOn(a, dateStr) {
  if (!a || a.active === false) return false;
  if (a.startDate && dateStr < a.startDate) return false;
  if (a.endDate && dateStr > a.endDate) return false;
  return true;
}
function visitMyAssignments(employeeId, dateStr) {
  const date = dateStr || jakartaParts().date;
  const out = [];
  for (const a of db.find('visit_assignments', x => x.employeeId === employeeId)) {
    if (!visitAssignmentActiveOn(a, date)) continue;
    const g = db.findById('visit_groups', a.groupId);
    if (!g || g.active === false) continue;
    const points = db.find('visit_points', p => p.groupId === g.id && p.active !== false);
    out.push({ assignment: a, group: g, points });
  }
  return out;
}
app.get('/api/visit-groups', visitPlanReadRoles, (req, res) => {
  res.success(db.find('visit_groups').map(visitGroupToPublic));
});
app.get('/api/visit-groups/:id', visitPlanReadRoles, (req, res) => {
  const g = db.findById('visit_groups', req.params.id);
  if (!g) return res.error('Grup kunjungan tidak ditemukan', 404);
  res.success(visitGroupToPublic(g));
});
app.post('/api/visit-groups', visitPlanWriteRoles, (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.error('Nama grup kunjungan wajib diisi.', 400);
  const created = db.insert('visit_groups', {
    name: name.slice(0, 100),
    company: String(b.company || '').slice(0, 100),
    branch: String(b.branch || '').slice(0, 100),
    description: String(b.description || '').slice(0, 300),
    active: b.active !== false,
    createdBy: req.user.id
  });
  recordAuditEvent(req, 'CREATE', 'visit_group', created.id, { name: created.name });
  res.success(visitGroupToPublic(created), 'Grup kunjungan berhasil dibuat.');
});
app.patch('/api/visit-groups/:id', visitPlanWriteRoles, (req, res) => {
  const b = req.body || {}; const updates = {};
  if (b.name !== undefined) {
    if (!String(b.name).trim()) return res.error('Nama grup kunjungan wajib diisi.', 400);
    updates.name = String(b.name).trim().slice(0, 100);
  }
  if (b.company !== undefined) updates.company = String(b.company).slice(0, 100);
  if (b.branch !== undefined) updates.branch = String(b.branch).slice(0, 100);
  if (b.description !== undefined) updates.description = String(b.description).slice(0, 300);
  if (b.active !== undefined) updates.active = b.active !== false;
  const updated = db.update('visit_groups', req.params.id, updates);
  if (!updated) return res.error('Grup kunjungan tidak ditemukan', 404);
  recordAuditEvent(req, 'UPDATE', 'visit_group', req.params.id, { fields: Object.keys(updates) });
  res.success(visitGroupToPublic(updated), 'Grup kunjungan berhasil diperbarui.');
});
app.delete('/api/visit-groups/:id', visitPlanWriteRoles, (req, res) => {
  const used = db.find('visit_assignments', a => a.groupId === req.params.id);
  if (used.length > 0) return res.error(`Grup masih dipakai ${used.length} penugasan. Hapus penugasannya dulu.`, 400);
  if (!db.delete('visit_groups', req.params.id)) return res.error('Grup kunjungan tidak ditemukan', 404);
  for (const p of db.find('visit_points', x => x.groupId === req.params.id)) db.delete('visit_points', p.id);
  recordAuditEvent(req, 'DELETE', 'visit_group', req.params.id);
  res.success(null, 'Grup kunjungan berhasil dihapus.');
});
app.post('/api/visit-groups/:id/points', visitPlanWriteRoles, (req, res) => {
  const g = db.findById('visit_groups', req.params.id);
  if (!g) return res.error('Grup kunjungan tidak ditemukan', 404);
  const b = req.body || {};
  const title = String(b.title || '').trim();
  if (!title) return res.error('Judul titik kunjungan wajib diisi.', 400);
  const lat = Number(b.latitude), lng = Number(b.longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180)
    return res.error('Latitude (-90 s/d 90) dan longitude (-180 s/d 180) wajib diisi dengan angka yang valid.', 400);
  const radius = Number(b.radiusM);
  if (!Number.isFinite(radius) || radius < 10 || radius > 5000)
    return res.error('Radius wajib diisi 10 s/d 5000 meter.', 400);
  const created = db.insert('visit_points', {
    groupId: g.id, groupName: g.name, title: title.slice(0, 100),
    address: String(b.address || '').slice(0, 200),
    latitude: lat, longitude: lng, radiusM: Math.round(radius),
    active: b.active !== false, createdBy: req.user.id
  });
  recordAuditEvent(req, 'CREATE', 'visit_point', created.id, { groupId: g.id, title: created.title });
  res.success(created, 'Titik kunjungan berhasil ditambahkan.');
});
app.patch('/api/visit-points/:id', visitPlanWriteRoles, (req, res) => {
  const b = req.body || {}; const updates = {};
  if (b.title !== undefined) {
    if (!String(b.title).trim()) return res.error('Judul titik kunjungan wajib diisi.', 400);
    updates.title = String(b.title).trim().slice(0, 100);
  }
  if (b.address !== undefined) updates.address = String(b.address).slice(0, 200);
  if (b.latitude !== undefined) {
    const lat = Number(b.latitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) return res.error('Latitude tidak valid.', 400);
    updates.latitude = lat;
  }
  if (b.longitude !== undefined) {
    const lng = Number(b.longitude);
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) return res.error('Longitude tidak valid.', 400);
    updates.longitude = lng;
  }
  if (b.radiusM !== undefined) {
    const radius = Number(b.radiusM);
    if (!Number.isFinite(radius) || radius < 10 || radius > 5000) return res.error('Radius wajib 10 s/d 5000 meter.', 400);
    updates.radiusM = Math.round(radius);
  }
  if (b.active !== undefined) updates.active = b.active !== false;
  const updated = db.update('visit_points', req.params.id, updates);
  if (!updated) return res.error('Titik kunjungan tidak ditemukan', 404);
  recordAuditEvent(req, 'UPDATE', 'visit_point', req.params.id, { fields: Object.keys(updates) });
  res.success(updated, 'Titik kunjungan berhasil diperbarui.');
});
app.delete('/api/visit-points/:id', visitPlanWriteRoles, (req, res) => {
  if (!db.delete('visit_points', req.params.id)) return res.error('Titik kunjungan tidak ditemukan', 404);
  recordAuditEvent(req, 'DELETE', 'visit_point', req.params.id);
  res.success(null, 'Titik kunjungan berhasil dihapus. Riwayat Visit Attendance tetap tersimpan.');
});
app.get('/api/visit-assignments', (req, res) => {
  const isHR = ['HR', 'SUPERADMIN', 'MANAGER', 'SPV'].includes(req.user.role);
  const all = db.find('visit_assignments', () => true);
  const list = isHR ? all : all.filter(a => a.employeeId === req.user.id);
  const groups = Object.fromEntries(db.find('visit_groups').map(g => [g.id, g]));
  res.success(list.map(a => ({ ...a, group: groups[a.groupId] || null })));
});
app.post('/api/visit-assignments', visitPlanWriteRoles, (req, res) => {
  const b = req.body || {};
  const g = db.findById('visit_groups', b.groupId);
  if (!g) return res.error('Grup kunjungan tidak ditemukan', 404);
  const employeeIds = Array.isArray(b.employeeIds) ? b.employeeIds : (b.employeeId ? [b.employeeId] : []);
  if (!employeeIds.length) return res.error('Pilih minimal satu karyawan.', 400);
  if (b.startDate && b.endDate && b.endDate < b.startDate) return res.error('Tanggal selesai tidak boleh sebelum tanggal mulai.', 400);
  const saved = [];
  for (const employeeId of employeeIds) {
    const emp = db.findById('employees', employeeId);
    if (!emp) continue;
    const existing = db.findOne('visit_assignments', a => a.groupId === g.id && a.employeeId === employeeId);
    const rec = existing
      ? db.update('visit_assignments', existing.id, { employeeName: emp.name, department: emp.department, startDate: b.startDate || existing.startDate || null, endDate: b.endDate || existing.endDate || null, active: b.active !== false })
      : db.insert('visit_assignments', { groupId: g.id, groupName: g.name, employeeId, employeeName: emp.name, department: emp.department, startDate: b.startDate || null, endDate: b.endDate || null, active: b.active !== false, createdBy: req.user.id });
    saved.push(rec);
  }
  if (!saved.length) return res.error('Tidak ada karyawan valid yang ditugaskan.', 400);
  recordAuditEvent(req, 'CREATE', 'visit_assignment', g.id, { groupId: g.id, count: saved.length });
  res.success(saved, `${saved.length} penugasan kunjungan berhasil disimpan.`);
});
app.delete('/api/visit-assignments/:id', visitPlanWriteRoles, (req, res) => {
  if (!db.delete('visit_assignments', req.params.id)) return res.error('Penugasan kunjungan tidak ditemukan', 404);
  recordAuditEvent(req, 'DELETE', 'visit_assignment', req.params.id);
  res.success(null, 'Penugasan kunjungan dihapus.');
});
app.get('/api/visit-plans/my', (req, res) => {
  res.success(visitMyAssignments(req.user.id));
});
app.get('/api/visit-attendance', (req, res) => {
  const isHR = ['HR', 'SUPERADMIN', 'MANAGER', 'SPV'].includes(req.user.role);
  const all = db.find('visit_attendance', () => true);
  const list = isHR ? all : all.filter(a => a.employeeId === req.user.id);
  list.sort((a, b) => `${b.date || ''} ${b.attemptedAt || ''}`.localeCompare(`${a.date || ''} ${a.attemptedAt || ''}`));
  res.success(list);
});
app.post('/api/visit-attendance/check-in', (req, res) => {
  const b = req.body || {};
  const employeeId = req.user.id;
  const today = jakartaParts().date, nowTime = jakartaParts().time;
  const point = db.findById('visit_points', b.pointId);
  if (!point || point.active === false) return res.error('Titik kunjungan tidak ditemukan atau tidak aktif.', 404);
  const g = db.findById('visit_groups', point.groupId);
  if (!g || g.active === false) return res.error('Grup kunjungan tidak aktif.', 400);
  const asg = db.findOne('visit_assignments', a => a.groupId === g.id && a.employeeId === employeeId);
  if (!asg || !visitAssignmentActiveOn(asg, today))
    return res.error('Tidak ada penugasan visit plan aktif untuk titik ini hari ini.', 403);
  const open = db.findOne('visit_attendance', a => a.employeeId === employeeId && a.pointId === point.id && a.date === today && a.status === 'IN_RADIUS' && !a.checkOutTime);
  if (open) return res.error('Anda sudah check-in di titik ini hari ini dan belum check-out.', 400);
  const enforced = attendanceSettings().visitPlanEnforced;
  const hasCoords = b.latitude !== undefined && b.latitude !== null && b.longitude !== undefined && b.longitude !== null
    && Number.isFinite(Number(b.latitude)) && Number.isFinite(Number(b.longitude));
  const distanceM = hasCoords ? haversineMeters(Number(b.latitude), Number(b.longitude), point.latitude, point.longitude) : null;
  const base = { employeeId, employeeName: req.user.name, groupId: g.id, groupName: g.name, pointId: point.id, pointTitle: point.title, date: today, attemptedAt: new Date().toISOString(), latitude: hasCoords ? Number(b.latitude) : null, longitude: hasCoords ? Number(b.longitude) : null, distanceM, radiusM: point.radiusM };
  if (enforced) {
    if (!hasCoords) {
      const rec = db.insert('visit_attendance', { ...base, status: 'REJECTED', reason: 'Koordinat tidak tersedia — check-in kunjungan ditolak saat mode rute/rencana aktif.' });
      return res.error('Check-in kunjungan ditolak: koordinat tidak tersedia. Aktifkan GPS dan coba lagi di titik yang ditugaskan.', 400);
    }
    if (distanceM > point.radiusM) {
      db.insert('visit_attendance', { ...base, status: 'REJECTED', reason: `Di luar radius (${distanceM} m dari titik, batas ${point.radiusM} m).` });
      return res.error(`Check-in kunjungan ditolak: Anda ${distanceM} m dari titik ${point.title} (batas ${point.radiusM} m). Datang ke titik yang ditugaskan lalu coba lagi.`, 400);
    }
  }
  const created = db.insert('visit_attendance', { ...base, status: enforced ? 'IN_RADIUS' : 'UNVALIDATED', checkInTime: nowTime, checkOutTime: null });
  recordAuditEvent(req, 'CREATE', 'visit_attendance', created.id, { pointId: point.id, distanceM, enforced });
  res.success(created, enforced ? `Check-in kunjungan berhasil di ${point.title} (${distanceM} m dari titik, dalam radius ${point.radiusM} m).` : `Check-in kunjungan berhasil di ${point.title} (mode rute/rencana nonaktif — tanpa validasi titik).`);
});
app.post('/api/visit-attendance/check-out', (req, res) => {
  const b = req.body || {};
  const employeeId = req.user.id;
  const today = jakartaParts().date, nowTime = jakartaParts().time;
  const session = b.attendanceId
    ? db.findById('visit_attendance', b.attendanceId)
    : db.findOne('visit_attendance', a => a.employeeId === employeeId && a.pointId === b.pointId && a.date === today && (a.status === 'IN_RADIUS' || a.status === 'UNVALIDATED') && !a.checkOutTime);
  if (!session || session.employeeId !== employeeId || session.checkOutTime)
    return res.error('Tidak ada sesi kunjungan terbuka untuk di-check-out.', 404);
  const point = db.findById('visit_points', session.pointId);
  const enforced = attendanceSettings().visitPlanEnforced;
  const hasCoords = b.latitude !== undefined && b.latitude !== null && b.longitude !== undefined && b.longitude !== null
    && Number.isFinite(Number(b.latitude)) && Number.isFinite(Number(b.longitude));
  const distanceM = (hasCoords && point) ? haversineMeters(Number(b.latitude), Number(b.longitude), point.latitude, point.longitude) : null;
  if (enforced && point) {
    if (!hasCoords) return res.error('Check-out kunjungan ditolak: koordinat tidak tersedia. Aktifkan GPS dan coba lagi di titik yang ditugaskan.', 400);
    if (distanceM > point.radiusM) return res.error(`Check-out kunjungan ditolak: Anda ${distanceM} m dari titik ${point.title} (batas ${point.radiusM} m). Kembali ke titik yang ditugaskan lalu coba lagi.`, 400);
  }
  const updated = db.update('visit_attendance', session.id, { checkOutTime: nowTime, checkOutLatitude: hasCoords ? Number(b.latitude) : null, checkOutLongitude: hasCoords ? Number(b.longitude) : null, checkOutDistanceM: distanceM });
  recordAuditEvent(req, 'UPDATE', 'visit_attendance', session.id, { checkOut: true, distanceM });
  res.success(updated, `Check-out kunjungan berhasil di ${session.pointTitle}.`);
});

// ==================== PENDAFTARAN WAJAH ====================
// Reference descriptor milik sendiri (untuk pencocokan di perangkat karyawan).
app.get('/api/attendance/face-reference', (req, res) => {
  const emp = db.findById('employees', req.user.id);
  const ok = !!(emp && Array.isArray(emp.faceDescriptor) && emp.faceDescriptor.length === 128);
  res.success({ enrolled: ok, descriptor: ok ? emp.faceDescriptor : null });
});
app.put('/api/employees/:id/face', (req, res) => {
  const target = db.findById('employees', req.params.id);
  if (!target) return res.error('Karyawan tidak ditemukan', 404);
  const isSelf = req.user.id === req.params.id;
  const isHR = ['HR', 'SUPERADMIN'].includes(req.user.role);
  if (!isSelf && !isHR) return res.error('Hanya HR atau karyawan yang bersangkutan yang boleh mendaftarkan wajah.', 403);
  const d = req.body && req.body.descriptor;
  if (!Array.isArray(d) || d.length !== 128 || !d.every(n => Number.isFinite(Number(n)))) return res.error('Descriptor wajah tidak valid (harus 128 angka).', 400);
  db.update('employees', target.id, { faceDescriptor: d.map(Number), faceEnrolledAt: new Date().toISOString() });
  res.success({ enrolled: true }, 'Wajah berhasil didaftarkan.');
});

// ==================== MULTI-LEVEL APPROVAL ROUTES ====================
// Strip the (potentially large) attachment payload from API responses; clients
// download it through GET /api/requests/:id/attachment instead.
function publicRequest(r) {
  if (!r) return r;
  const { attachmentData, ...rest } = r;
  return { ...rest, hasAttachment: !!attachmentData };
}

// Working days (Mon-Fri, excluding company holidays) between two YYYY-MM-DD
// dates, inclusive. Plain calendar math in UTC avoids timezone drift.
function workingDaysBetween(startDate, endDate) {
  if (!startDate || !endDate || endDate < startDate) return 0;
  const holidayDates = new Set(db.find('holidays').map(h => h.date));
  let days = 0;
  const cursor = new Date(startDate + 'T00:00:00Z');
  const end = new Date(endDate + 'T00:00:00Z');
  while (cursor <= end) {
    const dow = cursor.getUTCDay();
    const iso = cursor.toISOString().slice(0, 10);
    if (dow !== 0 && dow !== 6 && !holidayDates.has(iso)) days += 1;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

// Gerbang baca SATU pengajuan (Fase 2-3, H3): dulu cukup role pemanggil sama
// dengan roleRequired tahap mana pun — SPV lintas departemen bisa membaca
// detail + lampiran (termasuk surat dokter) pengajuan siapa pun. Sekarang:
// pemilik, HR, SUPERADMIN; FINANCE bila ada tahap FINANCE di rantai (tahap
// finansial relevan); approver yang benar-benar terikat — person-locked
// (stage.approverId = user) pada tahap mana pun, atau tahap BERJALAN yang
// roleRequired-nya cocok DAN pemohon satu tim/departemen dengan pemanggil
// (pola teamGateAllows). SUPERADMIN lolos lewat jalur HR/SUPERADMIN di atas.
function requestReadAllowed(req, request) {
  const user = req.user;
  if (!user || !request) return false;
  if (String(request.employeeId) === String(user.id)) return true;
  if (['HR', 'SUPERADMIN'].includes(user.role)) return true;
  const stages = Array.isArray(request.stages) ? request.stages : [];
  if (user.role === 'FINANCE' && stages.some(s => s.roleRequired === 'FINANCE')) return true;
  if (stages.some(s => s.approverId && String(s.approverId) === String(user.id))) return true;
  const current = stages[(Number(request.currentLevel) || 1) - 1];
  if (request.overallStatus === 'PENDING' && current && current.roleRequired === user.role) {
    if (current.approverId) return String(current.approverId) === String(user.id);
    if (teamGateAllows(user, request.employeeId)) return true;
  }
  return false;
}

app.get('/api/requests', (req, res) => {
  const { role, status, startDate, endDate } = req.query;
  const employeeId = ['EMPLOYEE', 'SPV'].includes(req.user.role) ? req.user.id : req.query.employeeId;
  let requests = db.find('requests');

  // Fase 2-3 (M9): MANAGER tidak lagi menerima seluruh pengajuan perusahaan
  // tanpa filter — dibatasi ke timnya (teamEmployeeIdsFor) ditambah pengajuan
  // yang tahap berjalannya benar-benar terikat padanya (person-locked).
  if (req.user.role === 'MANAGER') {
    const team = teamEmployeeIdsFor(req.user);
    requests = requests.filter(r => (team && team.has(r.employeeId)) ||
      (Array.isArray(r.stages) && r.stages.some(s => s.approverId && String(s.approverId) === String(req.user.id))));
  }

  if (employeeId) {
    if (req.user.role === 'SPV') {
      // An SPV sees their own requests PLUS requests currently waiting at an
      // SPV stage — otherwise the first approval stage (LEAVE/OVERTIME start
      // at SPV) could never appear in the supervisor's queue.
      requests = requests.filter(r =>
        r.employeeId === employeeId ||
        (r.overallStatus === 'PENDING' && r.stages && r.stages[r.currentLevel - 1] && r.stages[r.currentLevel - 1].roleRequired === 'SPV')
      );
    } else {
      requests = requests.filter(r => r.employeeId === employeeId);
    }
  }
  if (status && status !== 'ALL') {
    requests = requests.filter(r => r.overallStatus === status);
  }
  if (startDate && endDate) {
    requests = requests.filter(r => {
      const d = (r.createdAt || '').slice(0, 10);
      return d >= startDate && d <= endDate;
    });
  }

  if (role) {
    requests = requests.map(r => {
      const isMyTurn = r.overallStatus === 'PENDING' && (
        role === 'SUPERADMIN' ||
        (r.stages[r.currentLevel - 1] && r.stages[r.currentLevel - 1].roleRequired === role)
      );
      return { ...r, isMyTurnToApprove: isMyTurn };
    });
  }

  res.success(applyPageQuery(req, res, requests).map(publicRequest));
});

// Approved LEAVE / PERMISSION entries overlapping a month — the data source
// for the team leave calendar (web + mobile). Visible to every employee.
// NOTE: registered BEFORE /api/requests/:id so "calendar" is not read as an id.
app.get('/api/requests/calendar', (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : jakartaParts().date.slice(0, 7);
  const monthStart = month + '-01';
  const monthEnd = month + '-31';
  const entries = db.find('requests', r =>
    r.overallStatus === 'APPROVED' &&
    ['LEAVE', 'PERMISSION'].includes(r.type) &&
    r.startDate && r.endDate &&
    r.startDate <= monthEnd && r.endDate >= monthStart
  ).map(r => ({
    id: r.id, employeeId: r.employeeId, employeeName: r.employeeName,
    type: r.type, title: r.title, startDate: r.startDate, endDate: r.endDate, leaveDays: r.leaveDays || 0
  }));
  const holidays = db.find('holidays', h => (h.date || '').startsWith(month))
    .map(h => ({ date: h.date, name: h.name, type: h.type }));
  res.success({ month, entries, holidays });
});

app.get('/api/requests/:id', (req, res) => {
  const request = db.findById('requests', req.params.id);
  if (!request) return res.error('Data pengajuan tidak ditemukan', 404);
  // Hanya pemilik, peran istimewa, atau approver yang benar-benar terikat
  // pada rantai pengajuan ini (requestReadAllowed, H3) — alasan cuti dan
  // nominal pengajuan bersifat pribadi.
  if (!requestReadAllowed(req, request)) return res.error('Forbidden', 403);
  res.success(publicRequest(request));
});

app.get('/api/requests/:id/attachment', (req, res) => {
  const request = db.findById('requests', req.params.id);
  if (!request || !request.attachmentData) return res.error('Lampiran tidak ditemukan', 404);
  if (!requestReadAllowed(req, request)) return res.error('Forbidden', 403);
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(request.attachmentData);
  if (!match) return res.error('Format lampiran tidak valid', 400);
  const buffer = match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3]));
  const safeName = String(request.attachmentName || 'lampiran').replace(/[\r\n"]/g, '_');
  res.writeHead(200, {
    'Content-Type': match[1] || 'application/octet-stream',
    'Content-Length': buffer.length,
    'Content-Disposition': `attachment; filename="${safeName}"`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(buffer);
});



// ==================== TARIF LEMBUR PER JABATAN ====================
// Koleksi overtime_rates: { position (roleTitle), ratePerHour } — diatur HR.
// Klien butuh tarif sendiri untuk estimasi live, jadi GET boleh dibaca semua
// user login; ubah hanya HR/SUPERADMIN.
function overtimeRateFor(roleTitle) {
  if (!roleTitle) return null;
  const row = db.findOne('overtime_rates', r => r.position === roleTitle);
  return row ? Number(row.ratePerHour) : null;
}
// "HH:MM" -> { hours } atau { error }. end<=start berarti lewat tengah malam
// (+24 jam); batas atas 24 jam mengikuti validasi durasi yang sudah ada.
function parseOvertimeRange(start, end) {
  const re = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (typeof start !== 'string' || !re.test(start) || typeof end !== 'string' || !re.test(end)) {
    return { error: 'Format jam lembur tidak valid (HH:MM 24 jam).' };
  }
  const toMin = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  let diff = toMin(end) - toMin(start);
  if (diff <= 0) diff += 24 * 60;
  const hours = Math.round((diff / 60) * 100) / 100;
  if (hours <= 0 || hours > 24) return { error: 'Durasi lembur harus lebih dari 0 dan maksimal 24 jam.' };
  return { hours };
}
app.get('/api/overtime-rates', (req, res) => {
  const rows = db.find('overtime_rates', () => true);
  rows.sort((a, b) => String(a.position).localeCompare(String(b.position)));
  res.success(rows);
});
app.put('/api/overtime-rates', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const input = Array.isArray(req.body && req.body.rates) ? req.body.rates : null;
  if (!input) return res.error('Daftar tarif tidak valid.', 400);
  if (input.length > 200) return res.error('Maksimal 200 baris tarif.', 400);
  const seen = new Map();
  for (const r of input) {
    const position = typeof r.position === 'string' ? r.position.trim() : '';
    const rate = Number(r.ratePerHour);
    if (!position || position.length > 100) return res.error('Nama jabatan tarif tidak valid.', 400);
    if (!Number.isFinite(rate) || rate <= 0 || rate > 10000000) return res.error('Tarif per jam harus di antara Rp 1 dan Rp 10.000.000.', 400);
    seen.set(position, Math.round(rate));
  }
  const rows = [...seen.entries()].map(([position, ratePerHour]) => ({ position, ratePerHour }))
    .sort((a, b) => a.position.localeCompare(b.position));
  const existing = db.find('overtime_rates', () => true);
  for (const row of existing) db.delete('overtime_rates', row.id);
  for (const row of rows) db.insert('overtime_rates', row);
  res.success(rows, 'Tarif lembur disimpan.');
});

app.post('/api/requests', (req, res) => {
  const { type, title, details, amount, startDate, endDate, attachment, subType, borrowLeave, overtimeDate, overtimeHours, overtimeStart, overtimeEnd } = req.body;
  const cleanBorrow = type === 'LEAVE' && borrowLeave === true;
  const REQUEST_SUBTYPES = ['CUTI_TAHUNAN', 'SAKIT', 'IZIN_PRIBADI', 'MELAHIRKAN', 'KEGUGURAN', 'HAID', 'MENIKAH', 'ISTRI_MELAHIRKAN', 'ANAK_MENIKAH', 'KHITAN_BAPTIS', 'KELUARGA_INTI_MENINGGAL', 'KELUARGA_SERUMAH_MENINGGAL', 'IBADAH'];
  let cleanSubType = REQUEST_SUBTYPES.includes(subType) ? subType : null;
  if (type === 'LEAVE') cleanSubType = 'CUTI_TAHUNAN';
  if (type === 'PERMISSION' && cleanSubType === 'CUTI_TAHUNAN') cleanSubType = null;
  if (!['LEAVE', 'PERMISSION'].includes(type)) cleanSubType = null;
  const employeeId = req.user.id;
  const employeeName = req.user.name;
  const department = req.user.department;
  if (!employeeId || !type || !title) {
    return res.error('Mohon lengkapi formulir pengajuan.', 400);
  }

  const hasDates = typeof startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(startDate) &&
    typeof endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(endDate);
  if (['LEAVE', 'PERMISSION'].includes(type) && startDate && !hasDates) {
    return res.error('Format tanggal mulai/selesai tidak valid (YYYY-MM-DD).', 400);
  }
  if (hasDates && endDate < startDate) {
    return res.error('Tanggal selesai tidak boleh sebelum tanggal mulai.', 400);
  }
  // Lembur terstruktur (fitur #3): bila klien mengirim tanggal/durasi lembur,
  // keduanya wajib lengkap & valid agar upah lembur bisa dihitung otomatis ke
  // payroll. Bila keduanya tidak dikirim (klien lama), pengajuan diterima
  // sebagai format lama dan tidak ikut hitungan otomatis (legacySkipped).
  // Antarmuka web selalu mengirim keduanya dan mewajibkannya di formulir.
  let cleanOvertimeDate = null;
  let cleanOvertimeHours = null;
  let cleanOvertimeStart = null;
  let cleanOvertimeEnd = null;
  let cleanOvertimeRate = null;
  let cleanOvertimeEstimate = null;
  if (type === 'OVERTIME') {
    const hasOtDate = overtimeDate !== undefined && overtimeDate !== null && overtimeDate !== '';
    const hasStart = overtimeStart !== undefined && overtimeStart !== null && overtimeStart !== '';
    const hasEnd = overtimeEnd !== undefined && overtimeEnd !== null && overtimeEnd !== '';
    const hasOtHours = overtimeHours !== undefined && overtimeHours !== null && overtimeHours !== '';
    if (hasStart !== hasEnd) {
      return res.error('Jam mulai dan jam selesai lembur harus diisi berpasangan.', 400);
    }
    let computedHours = null;
    if (hasStart) {
      const range = parseOvertimeRange(overtimeStart, overtimeEnd);
      if (range.error) return res.error(range.error, 400);
      computedHours = range.hours;
      cleanOvertimeStart = overtimeStart;
      cleanOvertimeEnd = overtimeEnd;
    }
    const effHours = computedHours !== null ? computedHours : (hasOtHours ? overtimeHours : null);
    if (hasOtDate !== (effHours !== null)) {
      return res.error('Tanggal dan durasi lembur harus diisi berpasangan.', 400);
    }
    if (hasOtDate) {
      if (typeof overtimeDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(overtimeDate)) {
        return res.error('Format tanggal lembur tidak valid (YYYY-MM-DD).', 400);
      }
      const hrs = Number(effHours);
      if (!Number.isFinite(hrs) || hrs <= 0 || hrs > 24) {
        return res.error('Durasi lembur harus lebih dari 0 dan maksimal 24 jam.', 400);
      }
      cleanOvertimeDate = overtimeDate;
      cleanOvertimeHours = Math.round(hrs * 100) / 100;
      // Snapshot tarif jabatan pemohon: estimasi tersimpan; tanpa tarif,
      // estimasi null dan payroll fallback ke rumus Kepmenaker (bukan blokir).
      const me = db.findById('employees', employeeId);
      const rate = me ? overtimeRateFor(me.roleTitle) : null;
      if (rate !== null && Number.isFinite(rate) && rate > 0) {
        cleanOvertimeRate = rate;
        cleanOvertimeEstimate = Math.round(cleanOvertimeHours * rate);
      }
    }
  }
  const leaveDays = hasDates ? workingDaysBetween(startDate, endDate) : 0;
  if (type === 'LEAVE' && hasDates) {
    if (leaveDays === 0) return res.error('Rentang tanggal tidak memuat hari kerja.', 400);
    const me = db.findById('employees', employeeId);
    if (me && leaveDays > Number(me.leaveBalance || 0) && !cleanBorrow) {
      return res.error(`Sisa cuti tidak mencukupi: pengajuan ${leaveDays} hari kerja, sisa cuti Anda ${me.leaveBalance} hari. Centang opsi hutang cuti untuk meminjam jatah tahun depan (perlu persetujuan HR).`, 400);
    }
  }

  let attachmentName = null;
  let attachmentData = null;
  if (attachment && attachment.dataUrl) {
    if (typeof attachment.dataUrl !== 'string' || !attachment.dataUrl.startsWith('data:') || attachment.dataUrl.length > 3_000_000) {
      return res.error('Lampiran tidak valid atau melebihi batas 2 MB.', 400);
    }
    attachmentName = String(attachment.name || 'lampiran').slice(0, 120);
    attachmentData = attachment.dataUrl;
  }

  try {
    const item = approvalEngine.createRequest({
      employeeId,
      employeeName,
      department: department || 'General',
      type,
      subType: cleanSubType,
      borrowLeave: cleanBorrow,
      title,
      details: details || '',
      amount: Number(amount) || 0,
      overtimeDate: cleanOvertimeDate,
      overtimeHours: cleanOvertimeHours,
      overtimeStart: cleanOvertimeStart,
      overtimeEnd: cleanOvertimeEnd,
      overtimeRatePerHour: cleanOvertimeRate,
      overtimeEstimate: cleanOvertimeEstimate,
      startDate: type === 'OVERTIME' ? cleanOvertimeDate : (hasDates ? startDate : null),
      endDate: type === 'OVERTIME' ? cleanOvertimeDate : (hasDates ? endDate : null),
      leaveDays,
      attachmentName,
      attachmentData
    });
    recordAuditEvent(req, 'CREATE', 'request', item.id, { type, amount: Number(amount) || 0 });
    notifyApprovers(item);
    outboxToApprovers(item);
    dispatchOutbox();
    res.success(publicRequest(item), 'Pengajuan baru berhasil dibuat dan masuk antrean approval.');
  } catch (e) {
    res.error(e.message, 400);
  }
});

app.post('/api/requests/:id/action', (req, res) => {
  const { decision, note } = req.body;
  if (!['APPROVE', 'REJECT'].includes(decision)) return res.error('Decision tidak valid', 400);
  const approverId = req.user.id;
  const approverName = req.user.name;
  const approverRole = req.user.role;
  if (!approverRole || !decision) {
    return res.error('Data approval tidak lengkap.', 400);
  }

  try {
    const updated = approvalEngine.processStep(req.params.id, {
        approverId,
        approverName,
        approverRole,
        decision,
        note
      });
      recordAuditEvent(req, decision, 'approval', req.params.id, { note: note || '' });
      // Final approval of a LEAVE deducts the computed working days from the
      // employee's leave balance — exactly once.
      if (updated.overallStatus === 'APPROVED' && updated.type === 'LEAVE' && (updated.leaveDays || 0) > 0 && !updated.leaveDeducted) {
        const emp = db.findById('employees', updated.employeeId);
        if (emp) {
          const avail = Number(emp.leaveBalance || 0);
          const need = Number(updated.leaveDays || 0);
          const borrowed = updated.borrowLeave ? Math.max(0, need - avail) : 0;
          const patch = { leaveBalance: Math.max(0, avail - need) };
          if (borrowed > 0) patch.leaveDebt = Number(emp.leaveDebt || 0) + borrowed;
          db.update('employees', emp.id, patch);
          db.update('requests', updated.id, { leaveDeducted: true, borrowedDays: borrowed });
          updated.leaveDeducted = true;
          updated.borrowedDays = borrowed;
        }
      }
      // Final approval of a GA_ITEM request fulfills it from stock —
      // exactly once. Approval itself has already happened at this
      // point, so a shortfall never blocks it: fulfill what's available
      // and record the shortfall honestly on the move + request.
      if (updated.overallStatus === 'APPROVED' && updated.type === 'GA_ITEM' && !updated.gaStockDeducted) {
        const link = db.findOne('ga_request_links', l => l.requestId === updated.id);
        if (link) {
          const item = db.findById('ga_items', link.itemId);
          if (!item) {
            db.update('requests', updated.id, { gaStockDeducted: true, gaStockNote: 'Barang sudah tidak terdaftar — stok tidak dipenuhi.' });
            updated.gaStockDeducted = true;
            updated.gaStockNote = 'Barang sudah tidak terdaftar — stok tidak dipenuhi.';
          } else {
            const avail = Number(item.stock || 0);
            const fulfilled = Math.min(avail, Number(link.qty || 0));
            const shortfall = Number(link.qty || 0) - fulfilled;
            db.update('ga_items', item.id, { stock: avail - fulfilled });
            db.insert('ga_stock_moves', {
              itemId: item.id, itemName: item.name, requestId: updated.id, kind: 'OUT',
              delta: -fulfilled, requestedQty: Number(link.qty || 0), fulfilledQty: fulfilled,
              note: shortfall > 0 ? `Disetujui tapi stok kurang ${shortfall} ${link.unit}` : 'Pemenuhan permintaan barang',
              byId: approverId, byName: approverName
            });
            const note = shortfall > 0
              ? `Stok keluar ${fulfilled} dari ${link.qty} ${link.unit} diminta (kurang ${shortfall}).`
              : `Stok keluar ${fulfilled} ${link.unit}.`;
            db.update('requests', updated.id, { gaStockDeducted: true, gaStockNote: note });
            updated.gaStockDeducted = true;
            updated.gaStockNote = note;
          }
        } else {
          db.update('requests', updated.id, { gaStockDeducted: true, gaStockNote: 'Tautan barang tidak ditemukan — stok tidak dipenuhi.' });
          updated.gaStockDeducted = true;
          updated.gaStockNote = 'Tautan barang tidak ditemukan — stok tidak dipenuhi.';
        }
      }
      // Sinkron status kasbon dari hasil approval (Cash Advance, 28 Okt 2026):
      // request PENDING -> kasbon tetap PENDING; APPROVED final -> kasbon
      // APPROVED (siap dicairkan); REJECTED -> kasbon REJECTED. Tahap
      // intermediate tidak mengubah status kasbon.
      if (updated.type === 'CASH_ADVANCE') {
        const adv = db.findOne('cash_advances', a => a.requestId === updated.id);
        if (adv && (updated.overallStatus === 'APPROVED' || updated.overallStatus === 'REJECTED')) {
          db.update('cash_advances', adv.id, {
            approvalStatus: updated.overallStatus,
            status: updated.overallStatus === 'REJECTED' ? 'REJECTED' : 'APPROVED'
          });
        }
      }
      if (updated.type === 'SAVINGS_LOAN') {
        const loan = db.findOne('savings_loans', l => l.requestId === updated.id);
        if (loan && (updated.overallStatus === 'APPROVED' || updated.overallStatus === 'REJECTED')) {
          db.update('savings_loans', loan.id, {
            approvalStatus: updated.overallStatus,
            status: updated.overallStatus === 'REJECTED' ? 'REJECTED' : 'APPROVED'
          });
        }
      }
      // Sinkron status pengisian form custom dari hasil approval (Form Builder,
      // 28 Okt 2026) — pola yang sama: tahap intermediate tidak mengubah status;
      // APPROVED final -> APPROVED, REJECTED -> REJECTED (tidak pernah sebaliknya).
      if (updated.type === 'CUSTOM_FORM') {
        const sub = db.findOne('custom_form_submissions', s => s.requestId === updated.id);
        if (sub && (updated.overallStatus === 'APPROVED' || updated.overallStatus === 'REJECTED')) {
          db.update('custom_form_submissions', sub.id, {
            approvalStatus: updated.overallStatus,
            status: updated.overallStatus,
            decidedAt: new Date().toISOString()
          });
        }
      }
      if (updated.overallStatus === 'APPROVED') {
        notifyUser(updated.employeeId, 'REQUEST_DECIDED', 'Pengajuan Anda disetujui', `Pengajuan ${updated.type} "${updated.title}" telah disetujui sepenuhnya.`, updated.id);
        outboxToRequester(updated, 'disetujui');
      } else if (updated.overallStatus === 'REJECTED') {
        notifyUser(updated.employeeId, 'REQUEST_DECIDED', 'Pengajuan Anda ditolak', `Pengajuan ${updated.type} "${updated.title}" ditolak. Catatan approver: ${note || '-'}`, updated.id);
        outboxToRequester(updated, 'ditolak');
      } else {
        notifyUser(updated.employeeId, 'REQUEST_PROGRESS', 'Pengajuan Anda maju ke tahap berikutnya', `Pengajuan ${updated.type} "${updated.title}" lolos satu tahap dan kini menunggu persetujuan tahap ${updated.currentLevel}.`, updated.id);
        notifyApprovers(updated);
        outboxToApprovers(updated);
      }
      dispatchOutbox();
    res.success(publicRequest(updated), `Pengajuan berhasil diproses: ${decision === 'APPROVE' ? 'Disetujui' : 'Ditolak'}`);
  } catch (e) {
    res.error(e.message, 400);
  }
});

// ==================== APPROVAL FLOWS (modul "Approval") ====================
const REQUEST_TYPES = ['LEAVE', 'PERMISSION', 'REIMBURSEMENT', 'OVERTIME', 'ASSET', 'GA_ITEM', 'CASH_ADVANCE', 'SAVINGS_LOAN'];
const APPROVABLE_ROLES = ['SPV', 'MANAGER', 'HR', 'FINANCE'];
const approvalFlowsReadWrite = requireRoles('HR', 'SUPERADMIN');

app.get('/api/approval-flows', approvalFlowsReadWrite, (req, res) => {
  res.success(db.find('approval_flows'));
});

app.put('/api/approval-flows', approvalFlowsReadWrite, (req, res) => {
  const { requestType, steps, active } = req.body;
  if (!REQUEST_TYPES.includes(requestType)) return res.error('Jenis pengajuan tidak dikenal.', 400);
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 6) {
    return res.error('Langkah flow harus berupa array 1–6 langkah.', 400);
  }
  for (const [i, s] of steps.entries()) {
    if (s.kind !== 'SUPERVISOR' && s.kind !== 'ROLE') {
      return res.error(`Langkah ${i + 1}: kind harus SUPERVISOR atau ROLE.`, 400);
    }
    if (s.kind === 'ROLE' && !APPROVABLE_ROLES.includes(s.role)) {
      return res.error(`Langkah ${i + 1}: role tidak valid.`, 400);
    }
  }
  const clean = steps.map(s => s.kind === 'SUPERVISOR' ? { kind: 'SUPERVISOR' } : { kind: 'ROLE', role: s.role });
  const existing = db.findOne('approval_flows', f => f.requestType === requestType);
  const saved = existing
    ? db.update('approval_flows', existing.id, { steps: clean, active: active !== false })
    : db.insert('approval_flows', { requestType, steps: clean, active: active !== false });
  recordAuditEvent(req, 'UPDATE', 'approval_flow', requestType, { steps: clean.length, active: saved.active });
  res.success(saved, `Flow approval ${requestType} berhasil disimpan.`);
});

app.delete('/api/approval-flows/:requestType', approvalFlowsReadWrite, (req, res) => {
  const { requestType } = req.params;
  const existing = db.findOne('approval_flows', f => f.requestType === requestType);
  if (!existing) return res.error('Flow tidak ditemukan', 404);
  db.delete('approval_flows', existing.id);
  recordAuditEvent(req, 'DELETE', 'approval_flow', requestType);
  res.success(null, `Flow approval ${requestType} dihapus — kembali ke perilaku bawaan.`);
});

// ==================== OUTBOUND NOTIFICATIONS (email/WhatsApp) ====================
// Outbox pattern: triggers only ENQUEUE (never block the main operation); a
// fire-and-forget dispatcher attempts delivery and records the honest outcome:
// SENT, FAILED (with error), or NOT_CONFIGURED (channel not set up — never
// faked as sent).
function getNotifEmailConfig() {
  const s = db.findOne('settings', x => x.id === 'notif-email') || {};
  return { host: s.host || '', port: Number(s.port) || 587, user: s.user || '', pass: s.pass || '', from: s.from || '', secure: s.secure || 'starttls' };
}
function getNotifWaConfig() {
  const s = db.findOne('settings', x => x.id === 'notif-whatsapp') || {};
  return { baseUrl: s.baseUrl || '', token: s.token || '', sender: s.sender || '' };
}
function enqueueOutbox(channel, to, subject, body, refType = '', refId = '', html = '') {
  if (!to) return null;
  return db.insert('notification_outbox', {
    channel, to: String(to), subject: String(subject || ''), body: String(body || ''),
    html: String(html || ''),
    status: 'PENDING', error: '', sentAt: null, refType, refId
  });
}
// Minimal SMTP sender (EHLO / STARTTLS / AUTH LOGIN / MAIL / RCPT / DATA),
// using only Node's built-in net/tls modules.
function smtpSend(cfg, { to, subject, body, html }) {
  return new Promise((resolve, reject) => {
    const useTls = cfg.secure === 'ssl' || Number(cfg.port) === 465;
    let sock;
    try {
      sock = useTls ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }) : net.connect({ host: cfg.host, port: cfg.port });
    } catch (e) { return reject(e); }
    sock.setTimeout(20000);
    let buffer = '';
    let upgraded = false;
    const b64 = s => Buffer.from(String(s), 'utf8').toString('base64');
    const send = line => sock.write(line + '\r\n');
    const fail = msg => { try { sock.destroy(); } catch (_) {} reject(new Error(msg)); };
    let message;
    if (html) {
      const boundary = '----=_XeraHR_' + crypto.randomBytes(12).toString('hex');
      message = [
        `From: ${cfg.from.includes('<') ? cfg.from : 'Xera HR <' + cfg.from + '>'}`, `To: ${to}`, `Subject: ${subject}`,
        'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
        `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', body, '',
        `--${boundary}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', html, '',
        `--${boundary}--`, ''
      ].join('\r\n');
    } else {
      message = [
        `From: ${cfg.from.includes('<') ? cfg.from : 'Xera HR <' + cfg.from + '>'}`, `To: ${to}`, `Subject: ${subject}`,
        'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: 8bit', '', body
      ].join('\r\n');
    }
    function step(code) {
      try {
        switch (stage) {
          case 'greet':
            if (code !== '220') return fail(`SMTP greet gagal (${code}).`);
            stage = 'ehlo'; send('EHLO xerahrs');
            break;
          case 'ehlo':
            if (code !== '250') return fail(`SMTP EHLO gagal (${code}).`);
            if (!useTls && cfg.secure === 'starttls' && !upgraded) { stage = 'starttls'; send('STARTTLS'); }
            else if (!cfg.user) { stage = 'mail'; send(`MAIL FROM:<${cfg.from}>`); }
            else { stage = 'auth'; send('AUTH LOGIN'); }
            break;
          case 'starttls':
            if (code !== '220') return fail(`SMTP STARTTLS gagal (${code}).`);
            upgraded = true;
            sock.removeAllListeners('data');
            sock = tls.connect({ socket: sock, servername: cfg.host });
            sock.setTimeout(20000);
            sock.on('data', onData); sock.on('error', e => fail('SMTP: ' + e.message)); sock.on('timeout', () => fail('SMTP timeout.'));
            stage = 'ehlo'; buffer = ''; send('EHLO xerahrs');
            break;
          case 'auth':
            if (code === '334') { stage = 'authUser'; send(b64(cfg.user)); }
            else return fail(`SMTP AUTH gagal (${code}).`);
            break;
          case 'authUser':
            if (code === '334') { stage = 'authPass'; send(b64(cfg.pass)); }
            else return fail(`SMTP username ditolak (${code}).`);
            break;
          case 'authPass':
            if (code !== '235') return fail(`SMTP login gagal (${code}).`);
            stage = 'mail'; send(`MAIL FROM:<${cfg.from}>`);
            break;
          case 'mail':
            if (code !== '250') return fail(`SMTP MAIL FROM ditolak (${code}).`);
            stage = 'rcpt'; send(`RCPT TO:<${to}>`);
            break;
          case 'rcpt':
            if (code !== '250' && code !== '251') return fail(`SMTP RCPT ditolak (${code}).`);
            stage = 'data'; send('DATA');
            break;
          case 'data':
            if (code !== '354') return fail(`SMTP DATA ditolak (${code}).`);
            stage = 'body'; send(message + '\r\n.');
            break;
          case 'body':
            if (code !== '250') return fail(`SMTP pengiriman ditolak (${code}).`);
            stage = 'quit'; send('QUIT');
            break;
          case 'quit':
            try { sock.end(); } catch (_) {}
            resolve();
            break;
        }
      } catch (e) { fail('SMTP: ' + e.message); }
    }
    let stage = 'greet';
    function onData(chunk) {
      buffer += chunk.toString('utf8');
      if (!/(\r\n|\n)$/.test(buffer)) return;
      const lines = buffer.trim().split(/\r?\n/);
      const last = lines[lines.length - 1];
      buffer = '';
      step(last.slice(0, 3));
    }
    sock.on('data', onData);
    sock.on('error', e => fail('SMTP: ' + e.message));
    sock.on('timeout', () => fail('SMTP timeout.'));
  });
}
function waSend(cfg, { to, body }) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(cfg.baseUrl); } catch (e) { return reject(new Error('baseUrl gateway WhatsApp tidak valid.')); }
    const payload = JSON.stringify({ to, message: body, sender: cfg.sender || undefined });
    const mod = u.protocol === 'https:' ? require('https') : require('http');
    const req = mod.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}) },
      timeout: 15000
    }, res => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve();
        else reject(new Error(`Gateway WhatsApp HTTP ${res.statusCode}: ${b.slice(0, 200)}`));
      });
    });
    req.on('error', e => reject(new Error('WhatsApp: ' + e.message)));
    req.on('timeout', () => { req.destroy(); reject(new Error('WhatsApp timeout.')); });
    req.write(payload);
    req.end();
  });
}
async function processOutboxItem(item) {
  try {
    if (item.channel === 'EMAIL') {
      const cfg = getNotifEmailConfig();
      if (!cfg.host || !cfg.user || !cfg.pass || !cfg.from) {
        db.update('notification_outbox', item.id, { status: 'NOT_CONFIGURED', error: 'SMTP belum dikonfigurasi di menu Notifikasi.' });
        return;
      }
      await smtpSend(cfg, { to: item.to, subject: item.subject, body: item.body, html: item.html || '' });
    } else if (item.channel === 'WHATSAPP') {
      const cfg = getNotifWaConfig();
      if (!cfg.baseUrl || !cfg.token) {
        db.update('notification_outbox', item.id, { status: 'NOT_CONFIGURED', error: 'Gateway WhatsApp belum dikonfigurasi di menu Notifikasi.' });
        return;
      }
      await waSend(cfg, { to: item.to, body: item.body });
    } else {
      db.update('notification_outbox', item.id, { status: 'FAILED', error: 'Channel tidak dikenal.' });
      return;
    }
    db.update('notification_outbox', item.id, { status: 'SENT', sentAt: new Date().toISOString(), error: '' });
  } catch (e) {
    db.update('notification_outbox', item.id, { status: 'FAILED', error: String(e.message || e).slice(0, 500) });
  }
}
function dispatchOutbox() {
  setImmediate(async () => {
    try {
      const pending = db.find('notification_outbox', o => o.status === 'PENDING').slice(0, 25);
      for (const item of pending) await processOutboxItem(item);
    } catch (e) { console.error('[Outbox] dispatcher error:', e.message); }
  });
}
// Recipients for the current approval stage (mirrors notifyApprovers).
function currentStageApprovers(request) {
  const stage = request.stages[request.currentLevel - 1];
  if (!stage) return [];
  if (stage.personLocked && stage.approverId) {
    const p = db.findById('employees', stage.approverId);
    return p ? [p] : [];
  }
  return db.find('employees', e => e.role === stage.roleRequired || e.role === 'SUPERADMIN');
}
function validWaNumber(phone) {
  return typeof phone === 'string' && /^\+?[0-9]{9,16}$/.test(phone.replace(/[\s\-().]/g, ''));
}
// Gateway WhatsApp umumnya memakai format kode negara (628xx), bukan
// 08xx. Normalisasi ini hanya mengubah awalan 0 -> 62 (asumsi nomor
// Indonesia, sesuai basis pengguna); nomor yang sudah berformat
// internasional (+62, 62, atau kode lain) dipertahankan digitnya.
function normalizeWaNumber(phone) {
  const d = String(phone || '').replace(/[^0-9+]/g, '').replace(/^\+/, '');
  if (d.startsWith('0')) return '62' + d.slice(1);
  return d;
}
function outboxToApprovers(request) {
  const approvers = currentStageApprovers(request);
  const subject = `Pengajuan menunggu persetujuan Anda (${request.type})`;
  const body = `${request.employeeName} mengajukan ${request.type}: "${request.title}". Buka XeraHR untuk memprosesnya.`;
  for (const a of approvers) {
    if (String(a.id) === String(request.employeeId)) continue;
    if (a.email) enqueueOutbox('EMAIL', a.email, subject, body, 'request', request.id);
    if (validWaNumber(a.phone)) enqueueOutbox('WHATSAPP', normalizeWaNumber(a.phone), subject, body, 'request', request.id);
  }
}
function outboxToRequester(request, verdict) {
  const emp = db.findById('employees', request.employeeId);
  if (!emp) return;
  const subject = `Pengajuan Anda ${verdict} (${request.type})`;
  const body = `Pengajuan ${request.type} "${request.title}" telah ${verdict}. Buka XeraHR untuk detailnya.`;
  if (emp.email) enqueueOutbox('EMAIL', emp.email, subject, body, 'request', request.id);
  if (validWaNumber(emp.phone)) enqueueOutbox('WHATSAPP', normalizeWaNumber(emp.phone), subject, body, 'request', request.id);
}

// ==================== NOTIFICATIONS ====================
app.get('/api/notifications', (req, res) => {
  const list = db.find('notifications', n => n.userId === req.user.id).slice(0, 50);
  res.success(list);
});

app.post('/api/notifications/read-all', (req, res) => {
  const mine = db.find('notifications', n => n.userId === req.user.id && !n.isRead);
  for (const n of mine) db.update('notifications', n.id, { isRead: true });
  res.success({ updated: mine.length }, 'Semua notifikasi ditandai sudah dibaca.');
});

app.post('/api/notifications/:id/read', (req, res) => {
  const n = db.findById('notifications', req.params.id);
  if (!n || n.userId !== req.user.id) return res.error('Notifikasi tidak ditemukan', 404);
  res.success(db.update('notifications', n.id, { isRead: true }));
});

// ==================== ANNOUNCEMENTS (HR-ONLY PUBLISH) ====================
app.get('/api/announcements', (req, res) => {
  const list = db.find('announcements').map(a => ({
    ...a,
    readCount: (a.readBy || []).length,
    readByMe: (a.readBy || []).includes(req.user.id),
    // isRead: alias aditif dari readByMe — sumber utama status baca Android
    // (26 Okt 2026: sebelumnya Android hanya memakai localStorage HP).
    isRead: (a.readBy || []).includes(req.user.id)
  }));
  res.success(list);
});

// Tandai SEMUA pengumuman sebagai dibaca untuk user peminta (26 Okt 2026,
// perbaikan bug Android: status baca pengumuman kini terekam di server,
// bukan hanya localStorage HP). Idempotent: user yang sudah ada di readBy
// tidak ditulis ulang, jadi pemanggilan ulang tidak menduplikasi.
app.post('/api/announcements/read-all', (req, res) => {
  const list = db.find('announcements');
  let marked = 0;
  for (const ann of list) {
    const readBy = new Set(ann.readBy || []);
    if (!readBy.has(req.user.id)) {
      readBy.add(req.user.id);
      db.update('announcements', ann.id, { readBy: [...readBy] });
      marked++;
    }
  }
  res.success({ marked, total: list.length }, 'Semua pengumuman ditandai sudah dibaca.');
});

// Tanda baca pengumuman (Gelombang 21 Okt)
app.post('/api/announcements/:id/read', (req, res) => {
  const ann = db.findById('announcements', req.params.id);
  if (!ann) return res.error('Pengumuman tidak ditemukan', 404);
  const readBy = new Set(ann.readBy || []);
  readBy.add(req.user.id);
  const updated = db.update('announcements', ann.id, { readBy: [...readBy] });
  res.success({ id: ann.id, readCount: updated.readBy.length, readByMe: true }, 'Pengumuman ditandai sudah dibaca.');
});

// ==================== PENCARIAN GLOBAL (Gelombang 21 Okt) ====================
app.get('/api/search', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (q.length < 2) return res.success({ employees: [], candidates: [], documents: [], assets: [] });
  const hit = (...fields) => fields.some(f => String(f || '').toLowerCase().includes(q));
  const privileged = ['HR', 'FINANCE', 'SUPERADMIN'].includes(req.user.role);
  const employees = db.find('employees')
    .filter(e => (privileged || e.id === req.user.id) && hit(e.name, e.nik, e.department, e.roleTitle))
    .slice(0, 8).map(e => ({ id: e.id, name: e.name, department: e.department || '', roleTitle: e.roleTitle || '' }));
  const canRecruit = ['HR', 'SUPERADMIN', 'MANAGER'].includes(req.user.role);
  const candidates = canRecruit ? db.find('recruitment')
    .filter(c => hit(c.name, c.position, c.email))
    .slice(0, 8).map(c => ({ id: c.id, name: c.name, position: c.position || '', stage: c.stage || '' })) : [];
  const documents = db.find('documents')
    .filter(d => (privileged || d.employeeId === req.user.id) && hit(d.title, d.category, d.employeeName))
    .slice(0, 8).map(d => ({ id: d.id, title: d.title, category: d.category || '', employeeName: d.employeeName || '' }));
  const assets = db.find('assets')
    .filter(a => hit(a.name, a.code, a.category))
    .slice(0, 8).map(a => ({ id: a.id, name: a.name, code: a.code || '', status: a.status || '' }));
  res.success({ employees, candidates, documents, assets });
});

app.post('/api/announcements', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { title, content, category, isPinned } = req.body;
  const author = req.user.name;
  const authorRole = req.user.role;
  if (!title || !content) return res.error('Judul dan isi pengumuman wajib diisi', 400);

  // Verification: only HR or SUPERADMIN can publish official company announcements
  if (!['HR', 'SUPERADMIN'].includes(authorRole)) {
    return res.error('Hanya departemen HR atau Superadmin yang berwenang menerbitkan pengumuman resmi perusahaan.', 403);
  }

  const created = db.insert('announcements', {
    title,
    content,
    category: category || 'Umum',
    author: author || 'HR Operations',
    isPinned: Boolean(isPinned),
    publishedAt: jakartaParts().date
  });
  // Outbound: broadcast the announcement to every active employee.
  const actives = db.find('employees', e => e.active !== false);
  for (const e of actives) {
    if (e.email) enqueueOutbox('EMAIL', e.email, `Pengumuman: ${title}`, `${content}\n\n— ${author || 'HR Operations'} (XeraHR)`, 'announcement', created.id);
    if (validWaNumber(e.phone)) enqueueOutbox('WHATSAPP', normalizeWaNumber(e.phone), `Pengumuman: ${title}`, `*${title}*\n${content}`, 'announcement', created.id);
  }
  dispatchOutbox();
  res.success(created, 'Pengumuman resmi berhasil diterbitkan.');
});

// ==================== NOTIFICATION SETTINGS & OUTBOX ====================
const notifSettingsRoles = requireRoles('HR', 'SUPERADMIN');
app.get('/api/settings/notifications', notifSettingsRoles, (req, res) => {
  const email = db.findOne('settings', s => s.id === 'notif-email') || {};
  const wa = db.findOne('settings', s => s.id === 'notif-whatsapp') || {};
  const google = db.findOne('settings', s => s.id === 'portal-google') || {};
  // Secrets are never returned whole — only whether they are set.
  res.success({
    email: { host: email.host || '', port: email.port || 587, user: email.user || '', from: email.from || '', secure: email.secure || 'starttls', passSet: !!email.pass },
    whatsapp: { baseUrl: wa.baseUrl || '', sender: wa.sender || '', tokenSet: !!wa.token },
    google: { clientId: google.clientId || '', clientSecretSet: !!google.clientSecret }
  });
});
app.put('/api/settings/notifications', notifSettingsRoles, (req, res) => {
  const { email, whatsapp, google } = req.body || {};
  if (email) {
    const prev = db.findOne('settings', s => s.id === 'notif-email');
    const doc = {
      id: 'notif-email',
      host: String(email.host || '').slice(0, 200),
      port: Math.min(Math.max(Number(email.port) || 587, 1), 65535),
      user: String(email.user || '').slice(0, 200),
      from: String(email.from || '').slice(0, 200),
      secure: ['starttls', 'ssl', 'none'].includes(email.secure) ? email.secure : 'starttls'
    };
    // Keep the old password unless a new (non-masked) value is supplied.
    if (email.pass && email.pass !== '••••••') doc.pass = String(email.pass).slice(0, 500);
    else if (prev && prev.pass) doc.pass = prev.pass;
    if (prev) db.update('settings', prev.id, doc); else db.insert('settings', doc);
  }
  if (whatsapp) {
    const prev = db.findOne('settings', s => s.id === 'notif-whatsapp');
    const doc = {
      id: 'notif-whatsapp',
      baseUrl: String(whatsapp.baseUrl || '').slice(0, 500),
      sender: String(whatsapp.sender || '').slice(0, 100)
    };
    if (whatsapp.token && whatsapp.token !== '••••••') doc.token = String(whatsapp.token).slice(0, 500);
    else if (prev && prev.token) doc.token = prev.token;
    if (prev) db.update('settings', prev.id, doc); else db.insert('settings', doc);
  }
  // Login Google portal (29 Okt 2026): pola masking yang sama seperti
  // password SMTP / token WA — secret tidak pernah dikembalikan utuh.
  if (google) {
    const prev = db.findOne('settings', s => s.id === 'portal-google');
    const doc = {
      id: 'portal-google',
      clientId: String(google.clientId || '').slice(0, 500)
    };
    if (google.clientSecret && google.clientSecret !== '••••••') doc.clientSecret = String(google.clientSecret).slice(0, 500);
    else if (prev && prev.clientSecret) doc.clientSecret = prev.clientSecret;
    if (prev) db.update('settings', prev.id, doc); else db.insert('settings', doc);
  }
  recordAuditEvent(req, 'UPDATE', 'notification_settings', 'notifications');
  res.success(null, 'Pengaturan notifikasi berhasil disimpan.');
});
// Fase 2-3 (H1): daftar outbox TIDAK lagi mengembalikan body/html utuh —
// badan email memuat rahasia hidup (kode reset kata sandi 6 digit, tautan
// aktivasi/reset portal bertoken, tautan psikotes), dan rute ini sebelumnya
// bisa dibaca HR sehingga rantai ambil-alih SUPERADMIN terbuka. Sekarang:
// hanya SUPERADMIN, dan yang dikembalikan hanya ringkasan metadata.
function maskOutboxRecipient(to) {
  const s = String(to || '');
  if (s.includes('@')) {
    const [local, domain] = s.split('@');
    return (local.slice(0, 2) || '*') + '***@' + (domain || '');
  }
  if (!s) return '';
  return '***' + s.slice(-3);
}
function outboxSummary(item) {
  return {
    id: item.id,
    channel: item.channel,
    to: maskOutboxRecipient(item.to),
    subject: item.subject,
    status: item.status,
    error: item.error || '',
    refType: item.refType || '',
    refId: item.refId || '',
    createdAt: item.createdAt || null,
    sentAt: item.sentAt || null,
    bodyLength: String(item.body || '').length,
    hasHtml: !!item.html
  };
}
app.get('/api/notification-outbox', requireRoles('SUPERADMIN'), (req, res) => {
  const list = db.find('notification_outbox').slice(0, 200).map(outboxSummary);
  res.success(list);
});
app.post('/api/notification-outbox/:id/retry', notifSettingsRoles, (req, res) => {
  const item = db.findById('notification_outbox', req.params.id);
  if (!item) return res.error('Item tidak ditemukan', 404);
  db.update('notification_outbox', item.id, { status: 'PENDING', error: '' });
  recordAuditEvent(req, 'RETRY', 'notification_outbox', item.id);
  dispatchOutbox();
  res.success(null, 'Item dimasukkan kembali ke antrean kirim.');
});

// Uji kirim WhatsApp (B4): HR memverifikasi gateway tanpa menunggu
// event nyata. Hasilnya jujur: SENT, FAILED (dengan pesan gateway),
// atau NOT_CONFIGURED bila gateway belum diatur — tidak pernah
// diklaim terkirim bila tidak. Dibatasi 5 kali per jam per pengguna
// agar tidak dipakai spam.
const waTestRate = new Map();
app.post('/api/notifications/test-whatsapp', notifSettingsRoles, async (req, res) => {
  const toRaw = String((req.body && req.body.to) || '').trim();
  if (!validWaNumber(toRaw)) return res.error('Nomor WhatsApp tidak valid (9–16 digit, boleh diawali + atau 0).', 400);
  const now = Date.now();
  const hits = (waTestRate.get(req.user.id) || []).filter(t => now - t < 3600000);
  if (hits.length >= 5) return res.error('Batas uji WhatsApp: 5 kali per jam.', 429);
  hits.push(now);
  waTestRate.set(req.user.id, hits);
  const to = normalizeWaNumber(toRaw);
  const item = enqueueOutbox('WHATSAPP', to, 'Uji WhatsApp XeraHR', 'Ini pesan uji dari XeraHR. Jika Anda menerima pesan ini, gateway WhatsApp sudah berfungsi.', 'wa_test', '');
  if (!item) return res.error('Nomor tujuan kosong.', 400);
  await processOutboxItem(item);
  const done = db.findById('notification_outbox', item.id);
  recordAuditEvent(req, 'WA_TEST', 'notification_outbox', item.id, { to, status: done.status });
  if (done.status === 'SENT') return res.success({ to, status: done.status }, 'Pesan uji terkirim.');
  if (done.status === 'NOT_CONFIGURED') return res.success({ to, status: done.status, error: done.error }, 'Gateway WhatsApp belum dikonfigurasi di menu Notifikasi.');
  return res.error('Pesan uji gagal: ' + (done.error || 'tidak diketahui.'), 502);
});

app.delete('/api/announcements/:id', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const ok = db.delete('announcements', req.params.id);
  if (!ok) return res.error('Pengumuman tidak ditemukan', 404);
  res.success(null, 'Pengumuman berhasil dihapus');
});

// ==================== HOLIDAYS ====================
app.get('/api/holidays', (req, res) => {
  const list = db.find('holidays');
  res.success(list);
});

// ==================== KPI / APPRAISALS CRUD ====================
app.get('/api/kpi', (req, res) => {
  // Privasi KPI (30 Okt 2026, permintaan user): selain HR/SUPERADMIN, karyawan
  // hanya boleh melihat KPI miliknya sendiri. SPV/MANAGER pengecualian terbatas
  // pada timnya sendiri (mereka yang menilai tim). Semua peran lain (EMPLOYEE,
  // FINANCE, dan peran apa pun di luar itu) selalu difilter ke req.user.id,
  // apa pun nilai query employeeId yang dikirim.
  const role = req.user.role;
  let list = db.find('kpi');
  if (role === 'HR' || role === 'SUPERADMIN') {
    if (req.query.employeeId) list = list.filter(k => k.employeeId === req.query.employeeId);
    return res.success(list);
  }
  const team = teamEmployeeIdsFor(req.user);
  if (team !== null) {
    const requested = req.query.employeeId;
    if (requested) {
      if (!team.has(requested)) return res.error('Anda hanya dapat melihat KPI tim Anda.', 403);
      list = list.filter(k => k.employeeId === requested);
    } else {
      list = list.filter(k => team.has(k.employeeId));
    }
    return res.success(list);
  }
  res.success(list.filter(k => k.employeeId === req.user.id));
});

app.post('/api/kpi', requireRoles('MANAGER', 'HR', 'SUPERADMIN'), (req, res) => {
  const { employeeId, employeeName, department, period, score, grade, reviewerName, feedback, goals } = req.body;
  if (!employeeId || !period || score === undefined) {
    return res.error('Data evaluasi KPI belum lengkap', 400);
  }
  const targetEmp = db.findById('employees', employeeId);
  if (!targetEmp) return res.error('Karyawan tidak ditemukan', 400);
  if (!teamGateAllows(req.user, employeeId)) return res.error('Anda hanya dapat menilai KPI tim Anda.', 403);
  const numScore = Number(score);
  if (!Number.isFinite(numScore) || numScore < 0 || numScore > 100) return res.error('Score harus 0 sampai 100', 400);
  const calculatedGrade = grade || (numScore >= 90 ? 'A' : numScore >= 80 ? 'B' : numScore >= 70 ? 'C' : 'D');

  const created = db.insert('kpi', {
    employeeId,
    employeeName: employeeName || targetEmp.name,
    department: department || targetEmp.department || 'General',
    period,
    score: numScore,
    grade: calculatedGrade,
    status: 'SELESAI',
    reviewerName: reviewerName || 'Reviewer Atasan',
    reviewDate: jakartaParts().date,
    feedback: feedback || '',
    goals: goals || [
      { name: 'Target Capaian Kuartal', target: '100%', achieved: `${numScore}%`, weight: 100 }
    ]
  });
  recordAuditEvent(req, 'CREATE', 'kpi', created.id, { employeeId, period });
  res.success(created, 'Penilaian KPI berhasil disimpan');
});

app.put('/api/kpi/:id', requireRoles('MANAGER', 'HR', 'SUPERADMIN'), (req, res) => {
  const existing = db.findById('kpi', req.params.id);
  if (!existing) return res.error('Data KPI tidak ditemukan', 404);
  if (!teamGateAllows(req.user, existing.employeeId)) return res.error('Anda hanya dapat mengubah KPI tim Anda.', 403);
  // Whitelist field: employeeId (dan id/createdAt) tidak boleh diubah lewat
  // endpoint ini — sebelumnya seluruh body diteruskan mentah ke db.update.
  const allowed = ['period', 'score', 'grade', 'feedback', 'goals', 'reviewerName', 'status', 'reviewDate'];
  const patch = {};
  for (const f of allowed) if (req.body[f] !== undefined) patch[f] = req.body[f];
  if (patch.score !== undefined) {
    const s = Number(patch.score);
    if (!Number.isFinite(s) || s < 0 || s > 100) return res.error('Score harus 0 sampai 100', 400);
    patch.score = s;
  }
  const updated = db.update('kpi', req.params.id, patch);
  recordAuditEvent(req, 'UPDATE', 'kpi', req.params.id, { fields: Object.keys(patch) });
  res.success(updated, 'Evaluasi KPI berhasil diperbarui');
});

app.delete('/api/kpi/:id', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const ok = db.delete('kpi', req.params.id);
  if (!ok) return res.error('Data KPI tidak ditemukan', 404);
  res.success(null, 'Data KPI berhasil dihapus');
});

// ==================== ASSETS MANAGEMENT CRUD ====================
// Riwayat per aset (30 Okt 2026, pola Aseta): setiap perubahan penting pada
// record aset dicatat sebagai entri timeline di koleksi asset_history agar
// detail aset bisa menampilkan jejak lengkap (dibuat, diserahkan, pindah
// lokasi, berubah status/kondisi, dikembalikan). Kegagalan mencatat riwayat
// TIDAK boleh menggagalkan operasi utama.
function recordAssetHistory(req, assetId, type, description) {
  try {
    db.insert('asset_history', {
      assetId,
      type,
      description,
      byUserId: req && req.user ? req.user.id : null,
      byUserName: req && req.user ? (req.user.name || '') : ''
    });
  } catch (e) { /* riwayat bersifat pelengkap */ }
}
function assetHistoryFor(asset) {
  const stored = db.find('asset_history', h => h.assetId === asset.id)
    .slice()
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  // Aset lama yang dibuat sebelum fitur riwayat ada: lengkapi awal timeline
  // dari data record itu sendiri (tanggal daftar + pemegang saat ini) supaya
  // riwayat tidak mulai di tengah. Entri sintetis hanya ditambahkan bila
  // jenisnya belum tercatat sama sekali.
  const out = stored.slice();
  if (!out.some(h => h.type === 'CREATED')) {
    out.push({
      id: 'synth-created-' + asset.id, assetId: asset.id, type: 'CREATED',
      description: 'Aset terdaftar di inventaris', byUserName: '',
      createdAt: asset.createdAt || null
    });
  }
  if (asset.assignedToName && asset.assignedDate && !out.some(h => h.type === 'ASSIGNED')) {
    out.push({
      id: 'synth-assigned-' + asset.id, assetId: asset.id, type: 'ASSIGNED',
      description: 'Dipegang oleh ' + asset.assignedToName + ' sejak ' + asset.assignedDate,
      byUserName: '', createdAt: asset.assignedDate + 'T00:00:00.000Z'
    });
  }
  return out.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

app.get('/api/assets', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const list = db.find('assets');
  res.success(list);
});

app.post('/api/assets', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const { assetTag, name, category, serialNumber, assignedToId, assignedToName, condition, status, location } = req.body;
  if (!assetTag || !name) return res.error('Tag aset dan nama perangkat wajib diisi', 400);

  const created = db.insert('assets', {
    assetTag,
    name,
    category: category || 'Laptop',
    serialNumber: serialNumber || '-',
    assignedToId: assignedToId || null,
    assignedToName: assignedToName || null,
    assignedDate: assignedToId ? jakartaParts().date : null,
    condition: condition || 'Baik',
    status: status || (assignedToId ? 'IN_USE' : 'AVAILABLE'),
    location: typeof location === 'string' ? location.trim() : '',
    purchasePrice: Number(req.body.purchasePrice) > 0 ? Number(req.body.purchasePrice) : null,
    purchaseDate: /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.purchaseDate || '')) ? req.body.purchaseDate : null,
    usefulLifeYears: Number(req.body.usefulLifeYears) > 0 ? Number(req.body.usefulLifeYears) : null
  });
  recordAuditEvent(req, 'CREATE', 'asset', created.id, { assetTag, name });
  recordAssetHistory(req, created.id, 'CREATED', 'Aset terdaftar di inventaris' + (created.location ? ' di ' + created.location : ''));
  if (created.assignedToName) recordAssetHistory(req, created.id, 'ASSIGNED', 'Diserahkan ke ' + created.assignedToName);
  res.success(created, 'Data aset berhasil ditambahkan');
});

app.post('/api/assets/import', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  // Impor aset dari spreadsheet: file CSV yang diekspor dari Excel
  // (Save As > CSV UTF-8) atau Google Sheets (Download > CSV), ATAU file
  // .xlsx langsung (dibaca pembaca XLSX minimal backend/xlsx.js, tanpa
  // library luar). Parser sadar-kutip, delimiter koma atau titik-koma,
  // header fleksibel (Indonesia/Inggris). TIDAK PERNAH menimpa: tag yang
  // sudah ada dilewati sebagai duplikat, baris tanpa tag/nama dilaporkan.
  let parsed = null;
  if (typeof req.body.xlsxBase64 === 'string' && req.body.xlsxBase64) {
    try {
      const buf = Buffer.from(req.body.xlsxBase64, 'base64');
      if (buf.length > 2_000_000) return res.error('File XLSX melebihi batas 2 MB.', 400);
      parsed = parseXlsx(buf);
    } catch (e) {
      return res.error('File XLSX tidak bisa dibaca: ' + (e.message || 'format tidak didukung'), 400);
    }
  }
  if (parsed) {
    // Lanjut ke deteksi header di bawah dengan `parsed` sudah terisi.
    const NORM_X = (s) => String(s || '').trim().toLowerCase().replace(/[\s._-]+/g, ' ');
    const ALIASES_X = {
      assetTag: ['tag aset', 'tag', 'asset tag', 'assettag', 'kode aset', 'kode', 'id aset', 'asset id'],
      name: ['nama', 'nama perangkat', 'nama perangkat fasilitas', 'name', 'perangkat', 'nama aset', 'asset name'],
      category: ['kategori', 'category', 'jenis', 'jenis aset'],
      serialNumber: ['serial number', 'serial', 'nomor seri', 'sn', 's n'],
      assignedToName: ['pemegang', 'pemegang saat ini', 'assigned', 'nama pemegang', 'karyawan', 'assigned to', 'assignedto', 'pemakai'],
      condition: ['kondisi', 'condition', 'kondisi fisik'],
      status: ['status'],
      location: ['lokasi', 'location', 'ruangan', 'gedung', 'tempat penyimpanan']
    };
    const firstX = parsed[0].map(NORM_X);
    const hasHeaderX = firstX.some(h => Object.values(ALIASES_X).flat().includes(h));
    const colsX = { assetTag: -1, name: -1, category: -1, serialNumber: -1, assignedToName: -1, condition: -1, status: -1, location: -1 };
    if (hasHeaderX) {
      parsed[0].forEach((h, i) => {
        const n = NORM_X(h);
        for (const k of Object.keys(colsX)) if (colsX[k] < 0 && ALIASES_X[k].includes(n)) colsX[k] = i;
      });
    } else {
      colsX.assetTag = 0; colsX.name = 1; colsX.category = 2; colsX.serialNumber = 3; colsX.assignedToName = 4; colsX.condition = 5; colsX.status = 6;
    }
    if (colsX.assetTag < 0 || colsX.name < 0) return res.error('Kolom Tag Aset dan Nama wajib ada. Unduh template di halaman Inventaris.', 400);
    const dataRowsX = hasHeaderX ? parsed.slice(1) : parsed;
    const employeesX = db.find('employees');
    const byNameX = new Map();
    for (const e of employeesX) { const n = String(e.name || '').toLowerCase(); if (n && !byNameX.has(n)) byNameX.set(n, e); }
    const existingTagsX = new Set(db.find('assets').map(a => String(a.assetTag || '').toLowerCase()));
    const seenTagsX = new Set();
    let importedX = 0; let skippedDuplicateX = 0; const errorsX = [];
    dataRowsX.forEach((r, idx) => {
      const rowNo = (hasHeaderX ? 2 : 1) + idx;
      const get = (c) => c >= 0 ? String(r[c] || '').trim() : '';
      const assetTag = get(colsX.assetTag);
      const name = get(colsX.name);
      if (!assetTag || !name) { errorsX.push({ row: rowNo, reason: 'Tag aset dan nama wajib diisi.' }); return; }
      const tagKey = assetTag.toLowerCase();
      if (existingTagsX.has(tagKey) || seenTagsX.has(tagKey)) { skippedDuplicateX++; return; }
      seenTagsX.add(tagKey);
      const assignedToName = get(colsX.assignedToName);
      const emp = assignedToName ? byNameX.get(assignedToName.toLowerCase()) : null;
      const rawStatus = get(colsX.status).toUpperCase();
      const statusMap = { TERSEDIA: 'AVAILABLE', AVAILABLE: 'AVAILABLE', DIPAKAI: 'IN_USE', IN_USE: 'IN_USE', INUSE: 'IN_USE', PERBAIKAN: 'MAINTENANCE', MAINTENANCE: 'MAINTENANCE' };
      const status = statusMap[rawStatus] || (assignedToName ? 'IN_USE' : 'AVAILABLE');
      db.insert('assets', {
        assetTag, name,
        category: get(colsX.category) || 'Laptop',
        serialNumber: get(colsX.serialNumber) || '-',
        assignedToId: emp ? emp.id : null,
        assignedToName: assignedToName || null,
        assignedDate: emp ? jakartaParts().date : null,
        condition: get(colsX.condition) || 'Baik',
        status,
        location: get(colsX.location) || ''
      });
      importedX++;
    });
    recordAuditEvent(req, 'ASSET_IMPORT', 'asset_import', 'import-' + Date.now(), { imported: importedX, skippedDuplicate: skippedDuplicateX, errors: errorsX.length, format: 'xlsx' });
    return res.success({ totalRows: dataRowsX.length, imported: importedX, skippedDuplicate: skippedDuplicateX, errors: errorsX }, `Impor selesai: ${importedX} aset baru, ${skippedDuplicateX} duplikat dilewati, ${errorsX.length} baris gagal.`);
  }
  const csv = req.body.csv;
  if (typeof csv !== 'string' || !csv.trim()) return res.error('Isi CSV atau file XLSX wajib diisi.', 400);
  if (csv.length > 2_000_000) return res.error('CSV melebihi batas 2 MB.', 400);
  const text = csv.replace(/^\uFEFF/, '');
  const parseWith = (delim) => {
    const rows = []; let row = []; let field = ''; let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false; }
        else field += ch;
      } else if (ch === '"') inQuotes = true;
      else if (ch === delim) { row.push(field); field = ''; }
      else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else if (ch !== '\r') field += ch;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows.filter(r => r.some(c => String(c).trim() !== ''));
  };
  const firstLineRaw = text.split('\n')[0] || '';
  const semi = (firstLineRaw.match(/;/g) || []).length;
  const comma = (firstLineRaw.match(/,/g) || []).length;
  const parsedCsv = parseWith(semi > comma ? ';' : ',');
  if (!parsedCsv.length) return res.error('CSV kosong.', 400);
  if (parsedCsv.length > 5000) return res.error('CSV melebihi batas 5000 baris per impor.', 400);
  const NORM = (s) => String(s || '').trim().toLowerCase().replace(/[\s._-]+/g, ' ');
  const ALIASES = {
    assetTag: ['tag aset', 'tag', 'asset tag', 'assettag', 'kode aset', 'kode', 'id aset', 'asset id'],
    name: ['nama', 'nama perangkat', 'nama perangkat fasilitas', 'name', 'perangkat', 'nama aset', 'asset name'],
    category: ['kategori', 'category', 'jenis', 'jenis aset'],
    serialNumber: ['serial number', 'serial', 'nomor seri', 'sn', 's n'],
    assignedToName: ['pemegang', 'pemegang saat ini', 'assigned', 'nama pemegang', 'karyawan', 'assigned to', 'assignedto', 'pemakai'],
    condition: ['kondisi', 'condition', 'kondisi fisik'],
    status: ['status'],
    location: ['lokasi', 'location', 'ruangan', 'gedung', 'tempat penyimpanan']
  };
  const first = parsedCsv[0].map(NORM);
  const hasHeader = first.some(h => Object.values(ALIASES).flat().includes(h));
  const cols = { assetTag: -1, name: -1, category: -1, serialNumber: -1, assignedToName: -1, condition: -1, status: -1, location: -1 };
  if (hasHeader) {
    parsedCsv[0].forEach((h, i) => {
      const n = NORM(h);
      for (const k of Object.keys(cols)) if (cols[k] < 0 && ALIASES[k].includes(n)) cols[k] = i;
    });
  } else {
    cols.assetTag = 0; cols.name = 1; cols.category = 2; cols.serialNumber = 3; cols.assignedToName = 4; cols.condition = 5; cols.status = 6;
  }
  if (cols.assetTag < 0 || cols.name < 0) return res.error('Kolom Tag Aset dan Nama wajib ada. Unduh template CSV di halaman Inventaris.', 400);
  const dataRows = hasHeader ? parsedCsv.slice(1) : parsedCsv;
  const employees = db.find('employees');
  const byName = new Map();
  for (const e of employees) { const n = String(e.name || '').toLowerCase(); if (n && !byName.has(n)) byName.set(n, e); }
  const existingTags = new Set(db.find('assets').map(a => String(a.assetTag || '').toLowerCase()));
  const seenTags = new Set();
  let imported = 0; let skippedDuplicate = 0; const errors = [];
  dataRows.forEach((r, idx) => {
    const rowNo = (hasHeader ? 2 : 1) + idx;
    const get = (c) => c >= 0 ? String(r[c] || '').trim() : '';
    const assetTag = get(cols.assetTag);
    const name = get(cols.name);
    if (!assetTag || !name) { errors.push({ row: rowNo, reason: 'Tag aset dan nama wajib diisi.' }); return; }
    const tagKey = assetTag.toLowerCase();
    if (existingTags.has(tagKey) || seenTags.has(tagKey)) { skippedDuplicate++; return; }
    seenTags.add(tagKey);
    const assignedToName = get(cols.assignedToName);
    const emp = assignedToName ? byName.get(assignedToName.toLowerCase()) : null;
    const rawStatus = get(cols.status).toUpperCase();
    const statusMap = { TERSEDIA: 'AVAILABLE', AVAILABLE: 'AVAILABLE', DIPAKAI: 'IN_USE', IN_USE: 'IN_USE', INUSE: 'IN_USE', PERBAIKAN: 'MAINTENANCE', MAINTENANCE: 'MAINTENANCE' };
    const status = statusMap[rawStatus] || (assignedToName ? 'IN_USE' : 'AVAILABLE');
    db.insert('assets', {
      assetTag, name,
      category: get(cols.category) || 'Laptop',
      serialNumber: get(cols.serialNumber) || '-',
      assignedToId: emp ? emp.id : null,
      assignedToName: assignedToName || null,
      assignedDate: emp ? jakartaParts().date : null,
      condition: get(cols.condition) || 'Baik',
      status,
      location: get(cols.location) || ''
    });
    imported++;
  });
  recordAuditEvent(req, 'ASSET_IMPORT', 'asset_import', 'import-' + Date.now(), { imported, skippedDuplicate, errors: errors.length });
  res.success({ totalRows: dataRows.length, imported, skippedDuplicate, errors }, `Impor selesai: ${imported} aset baru, ${skippedDuplicate} duplikat dilewati, ${errors.length} baris gagal.`);
});

app.put('/api/assets/:id', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  // Whitelist field: sebelumnya seluruh body diteruskan mentah ke db.update.
  const allowed = ['assetTag', 'name', 'category', 'serialNumber', 'assignedToId', 'assignedToName', 'assignedDate', 'condition', 'status', 'location', 'purchasePrice', 'purchaseDate', 'usefulLifeYears'];
  const patch = {};
  for (const f of allowed) if (req.body[f] !== undefined) patch[f] = req.body[f];
  const before = db.findById('assets', req.params.id);
  if (!before) return res.error('Aset tidak ditemukan', 404);
  const updated = db.update('assets', req.params.id, patch);
  if (!updated) return res.error('Aset tidak ditemukan', 404);
  recordAuditEvent(req, 'UPDATE', 'asset', req.params.id, { fields: Object.keys(patch) });
  // Catat perubahan bermakna ke timeline riwayat aset.
  const holderChanged = patch.assignedToId !== undefined && (patch.assignedToId || null) !== (before.assignedToId || null);
  if (holderChanged) {
    if (updated.assignedToName) recordAssetHistory(req, updated.id, 'ASSIGNED', 'Diserahkan ke ' + updated.assignedToName + (before.assignedToName ? ' (sebelumnya ' + before.assignedToName + ')' : ''));
    else recordAssetHistory(req, updated.id, 'RETURNED', 'Dikembalikan' + (before.assignedToName ? ' dari ' + before.assignedToName : '') + ' ke gudang/stok');
  }
  if (patch.location !== undefined && String(patch.location || '') !== String(before.location || '')) {
    recordAssetHistory(req, updated.id, 'LOCATION', 'Lokasi berubah: ' + (before.location || '-') + ' → ' + (updated.location || '-'));
  }
  if (patch.status !== undefined && patch.status !== before.status && !holderChanged) {
    recordAssetHistory(req, updated.id, 'STATUS', 'Status berubah: ' + before.status + ' → ' + updated.status);
  }
  if (patch.condition !== undefined && patch.condition !== before.condition) {
    recordAssetHistory(req, updated.id, 'CONDITION', 'Kondisi berubah: ' + before.condition + ' → ' + updated.condition);
  }
  const meaningful = holderChanged || (patch.location !== undefined && String(patch.location || '') !== String(before.location || '')) || (patch.status !== undefined && patch.status !== before.status) || (patch.condition !== undefined && patch.condition !== before.condition);
  if (!meaningful && Object.keys(patch).length) {
    recordAssetHistory(req, updated.id, 'UPDATED', 'Data aset diperbarui (' + Object.keys(patch).join(', ') + ')');
  }
  res.success(updated, 'Data aset berhasil diperbarui');
});

app.delete('/api/assets/:id', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const ok = db.delete('assets', req.params.id);
  if (!ok) return res.error('Aset tidak ditemukan', 404);
  res.success(null, 'Aset berhasil dihapus');
});

// Lookup aset dari hasil pindai QR / ketik kode manual (semua user login).
// HR/FINANCE/SUPERADMIN dan pemegang aset mendapat record penuh + riwayat;
// karyawan lain hanya info dasar (nama, kategori, status, lokasi, pemegang).
app.get('/api/assets/by-tag/:tag', (req, res) => {
  const tag = String(req.params.tag || '').trim();
  if (!tag) return res.error('Kode aset kosong', 400);
  const asset = db.findOne('assets', a => String(a.assetTag || '').toLowerCase() === tag.toLowerCase());
  if (!asset) return res.error('Aset dengan kode ' + tag + ' tidak ditemukan', 404);
  const fullAccess = ['HR', 'FINANCE', 'SUPERADMIN'].includes(req.user.role) || asset.assignedToId === req.user.id;
  if (!fullAccess) {
    return res.success({
      id: asset.id, assetTag: asset.assetTag, name: asset.name, category: asset.category,
      status: asset.status, condition: asset.condition, location: asset.location || '',
      assignedToName: asset.assignedToName || null, limited: true
    });
  }
  res.success({ ...asset, history: assetHistoryFor(asset) });
});

// Aset yang sedang dipegang user yang login (untuk layar "Aset Saya").
app.get('/api/assets/mine', (req, res) => {
  res.success(db.find('assets', a => a.assignedToId === req.user.id));
});

// Timeline riwayat satu aset (peran pengelola aset).
app.get('/api/assets/:id/history', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const asset = db.findById('assets', req.params.id);
  if (!asset) return res.error('Aset tidak ditemukan', 404);
  res.success(assetHistoryFor(asset));
});

// Mutasi aset terikat record (30 Okt 2026): pindah pemegang dan/atau lokasi
// dalam satu tindakan resmi; semua perubahan masuk timeline riwayat aset.
app.post('/api/assets/:id/transfer', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const asset = db.findById('assets', req.params.id);
  if (!asset) return res.error('Aset tidak ditemukan', 404);
  const { assignedToId, location, note } = req.body || {};
  const patch = {};
  let holderChanged = false;
  if (assignedToId !== undefined) {
    if (assignedToId) {
      const emp = db.findById('employees', assignedToId);
      if (!emp) return res.error('Karyawan tujuan tidak ditemukan', 400);
      if (asset.assignedToId !== emp.id) {
        patch.assignedToId = emp.id;
        patch.assignedToName = emp.name;
        patch.assignedDate = jakartaParts().date;
        patch.status = 'IN_USE';
        holderChanged = true;
      }
    } else if (asset.assignedToId) {
      patch.assignedToId = null;
      patch.assignedToName = null;
      patch.assignedDate = null;
      patch.status = 'AVAILABLE';
      holderChanged = true;
    }
  }
  const locChanged = typeof location === 'string' && location.trim() !== (asset.location || '');
  if (locChanged) patch.location = location.trim();
  const noteText = typeof note === 'string' ? note.trim() : '';
  if (!holderChanged && !locChanged && !noteText) return res.error('Tidak ada perubahan mutasi: pilih pemegang/lokasi baru atau isi catatan.', 400);
  const updated = db.update('assets', asset.id, patch);
  const suffix = noteText ? ' — ' + noteText : '';
  if (holderChanged) {
    recordAssetHistory(req, asset.id, updated.assignedToName ? 'ASSIGNED' : 'RETURNED',
      updated.assignedToName
        ? 'Mutasi: diserahkan ke ' + updated.assignedToName + (asset.assignedToName ? ' (sebelumnya ' + asset.assignedToName + ')' : '') + suffix
        : 'Mutasi: dikembalikan' + (asset.assignedToName ? ' dari ' + asset.assignedToName : '') + ' ke gudang/stok' + suffix);
  }
  if (locChanged) {
    recordAssetHistory(req, asset.id, 'LOCATION', 'Mutasi lokasi: ' + (asset.location || '-') + ' → ' + updated.location + suffix);
  }
  if (!holderChanged && !locChanged && noteText) {
    recordAssetHistory(req, asset.id, 'UPDATED', 'Catatan mutasi: ' + noteText);
  }
  recordAuditEvent(req, 'ASSET_TRANSFER', 'asset', asset.id, { assignedToId: patch.assignedToId, location: patch.location });
  res.success(updated, 'Mutasi aset berhasil dicatat');
});

// ==================== STOCK OPNAME ASET ====================
// Sesi opname membekukan daftar aset yang diharapkan (snapshot) saat dibuat;
// setiap aset yang ditemukan ditandai lewat pindai/ketik kode. Saat sesi
// ditutup, selisih dihitung: belum ditemukan, lokasi tidak sesuai, dan kode
// asing (ada fisiknya tapi tidak termasuk snapshot / tidak dikenal).
function opnameReport(session) {
  // Snapshot berisi SEMUA aset; yang "diharapkan" adalah aset yang tercatat
  // berada di lokasi opname (atau semua aset bila sesi tanpa lokasi).
  const all = session.expected || [];
  const checks = session.checks || [];
  const expected = session.location ? all.filter(e => (e.location || '') === session.location) : all;
  const checkedIds = new Set(checks.filter(c => c.assetId && !c.unregistered).map(c => c.assetId));
  const found = expected.filter(e => checkedIds.has(e.assetId));
  const notFound = expected.filter(e => !checkedIds.has(e.assetId));
  const mismatches = checks.filter(c => c.locationMismatch);
  const unregistered = checks.filter(c => c.unregistered);
  return { found, notFound, mismatches, unregistered, expectedCount: expected.length, foundCount: found.length };
}
const opnameRoles = requireRoles('HR', 'FINANCE', 'SUPERADMIN');

app.get('/api/assets/opname', opnameRoles, (req, res) => {
  let list = db.find('asset_opname');
  if (req.query.status) list = list.filter(s => s.status === req.query.status);
  res.success(list.map(s => {
    const r = opnameReport(s);
    return { ...s, expectedCount: r.expectedCount, foundCount: r.foundCount };
  }));
});

app.post('/api/assets/opname', opnameRoles, (req, res) => {
  const { title, location } = req.body || {};
  if (!title || !String(title).trim()) return res.error('Judul sesi opname wajib diisi', 400);
  const scope = typeof location === 'string' ? location.trim() : '';
  const pool = db.find('assets');
  const created = db.insert('asset_opname', {
    title: String(title).trim(),
    location: scope,
    status: 'OPEN',
    expected: pool.map(a => ({ assetId: a.id, assetTag: a.assetTag, name: a.name, location: a.location || '', assignedToName: a.assignedToName || null })),
    checks: [],
    createdByName: req.user.name || '',
    closedAt: null
  });
  const scopedCount = scope ? created.expected.filter(e => (e.location || '') === scope).length : created.expected.length;
  recordAuditEvent(req, 'CREATE', 'asset_opname', created.id, { title: created.title, expected: scopedCount });
  res.success(created, 'Sesi opname dibuat: ' + scopedCount + ' aset tercatat di lokasi ini');
});

app.get('/api/assets/opname/:id', opnameRoles, (req, res) => {
  const session = db.findById('asset_opname', req.params.id);
  if (!session) return res.error('Sesi opname tidak ditemukan', 404);
  res.success({ ...session, report: opnameReport(session) });
});

app.post('/api/assets/opname/:id/check', opnameRoles, (req, res) => {
  const session = db.findById('asset_opname', req.params.id);
  if (!session) return res.error('Sesi opname tidak ditemukan', 404);
  if (session.status !== 'OPEN') return res.error('Sesi opname sudah ditutup', 400);
  const tag = String((req.body || {}).tag || '').trim();
  if (!tag) return res.error('Kode aset kosong', 400);
  const checks = session.checks || [];
  const exp = (session.expected || []).find(e => String(e.assetTag).toLowerCase() === tag.toLowerCase());
  if (exp) {
    if (checks.some(c => c.assetId === exp.assetId && !c.unregistered)) {
      return res.success({ already: true }, 'Aset ' + exp.assetTag + ' sudah ditandai sebelumnya');
    }
    const locationMismatch = !!session.location && (exp.location || '') !== session.location;
    checks.push({ assetId: exp.assetId, assetTag: exp.assetTag, at: new Date().toISOString(), byUserName: req.user.name || '', locationMismatch, unregistered: false });
    db.update('asset_opname', session.id, { checks });
    recordAssetHistory(req, exp.assetId, 'OPNAME', 'Ditemukan saat opname "' + session.title + '"' + (locationMismatch ? ' — lokasi tercatat "' + (exp.location || '-') + '", berbeda dari lokasi opname "' + session.location + '"' : ''));
    return res.success({ found: true, locationMismatch }, 'Aset ' + exp.assetTag + ' ditandai ditemukan' + (locationMismatch ? ' (lokasi tidak sesuai)' : ''));
  }
  const asset = db.findOne('assets', a => String(a.assetTag || '').toLowerCase() === tag.toLowerCase());
  checks.push({ assetId: asset ? asset.id : null, assetTag: tag, at: new Date().toISOString(), byUserName: req.user.name || '', locationMismatch: false, unregistered: true, unknown: !asset });
  db.update('asset_opname', session.id, { checks });
  res.success({ unregistered: true, unknown: !asset }, asset ? 'Aset ' + tag + ' ada fisiknya tapi tidak termasuk daftar opname ini' : 'Kode ' + tag + ' tidak dikenal di inventaris');
});

app.post('/api/assets/opname/:id/close', opnameRoles, (req, res) => {
  const session = db.findById('asset_opname', req.params.id);
  if (!session) return res.error('Sesi opname tidak ditemukan', 404);
  if (session.status !== 'OPEN') return res.error('Sesi opname sudah ditutup', 400);
  const updated = db.update('asset_opname', session.id, { status: 'CLOSED', closedAt: new Date().toISOString() });
  recordAuditEvent(req, 'CLOSE', 'asset_opname', session.id, { title: session.title });
  res.success({ ...updated, report: opnameReport(updated) }, 'Sesi opname ditutup');
});

// ==================== PERAWATAN TERJADWAL & LAPOR RUSAK ====================
// Jadwal perawatan per aset (preventive maintenance): pengingat masuk
// lonceng HR/SUPERADMIN lewat checkMaintenanceReminders (harian + start).
app.get('/api/assets/maintenance', opnameRoles, (req, res) => {
  const today = jakartaParts().date;
  let list = db.find('asset_maintenance');
  if (req.query.assetId) list = list.filter(m => m.assetId === req.query.assetId);
  if (req.query.status) list = list.filter(m => m.status === req.query.status);
  const out = list.map(m => {
    const asset = db.findById('assets', m.assetId);
    return { ...m, assetTag: asset ? asset.assetTag : '', assetName: asset ? asset.name : '', daysUntil: m.dueDate ? daysBetweenDates(today, m.dueDate) : null };
  }).sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')));
  res.success(out);
});

app.post('/api/assets/maintenance', opnameRoles, (req, res) => {
  const { assetId, title, dueDate, intervalMonths, note } = req.body || {};
  const asset = db.findById('assets', assetId);
  if (!asset) return res.error('Aset tidak ditemukan', 404);
  if (!title || !String(title).trim()) return res.error('Nama perawatan wajib diisi', 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dueDate || ''))) return res.error('Tanggal jatuh tempo wajib diisi (YYYY-MM-DD)', 400);
  const interval = Math.max(0, Math.min(60, parseInt(intervalMonths, 10) || 0));
  const created = db.insert('asset_maintenance', {
    assetId: asset.id, title: String(title).trim(), dueDate, intervalMonths: interval,
    note: typeof note === 'string' ? note.trim() : '', status: 'SCHEDULED',
    lastNotifiedOn: null, createdByName: req.user.name || '', completedAt: null, completedByName: ''
  });
  recordAssetHistory(req, asset.id, 'MAINTENANCE', 'Perawatan terjadwal: ' + created.title + ' pada ' + dueDate + (interval ? ' (berulang tiap ' + interval + ' bulan)' : ''));
  recordAuditEvent(req, 'CREATE', 'asset_maintenance', created.id, { assetId: asset.id, dueDate });
  res.success(created, 'Jadwal perawatan ditambahkan');
});

app.post('/api/assets/maintenance/:id/done', opnameRoles, (req, res) => {
  const item = db.findById('asset_maintenance', req.params.id);
  if (!item) return res.error('Jadwal perawatan tidak ditemukan', 404);
  if (item.status !== 'SCHEDULED') return res.error('Jadwal ini sudah selesai', 400);
  const updated = db.update('asset_maintenance', item.id, { status: 'DONE', completedAt: new Date().toISOString(), completedByName: req.user.name || '' });
  recordAssetHistory(req, item.assetId, 'MAINTENANCE', 'Perawatan selesai: ' + item.title);
  let next = null;
  if (item.intervalMonths > 0) {
    const d = new Date(item.dueDate + 'T00:00:00');
    d.setMonth(d.getMonth() + item.intervalMonths);
    const nextDue = d.toISOString().slice(0, 10);
    next = db.insert('asset_maintenance', {
      assetId: item.assetId, title: item.title, dueDate: nextDue, intervalMonths: item.intervalMonths,
      note: item.note || '', status: 'SCHEDULED', lastNotifiedOn: null,
      createdByName: req.user.name || '', completedAt: null, completedByName: ''
    });
    recordAssetHistory(req, item.assetId, 'MAINTENANCE', 'Perawatan terjadwal berikutnya: ' + item.title + ' pada ' + nextDue);
  }
  res.success({ done: updated, next }, 'Perawatan ditandai selesai' + (next ? '; jadwal berikutnya ' + next.dueDate : ''));
});

app.delete('/api/assets/maintenance/:id', opnameRoles, (req, res) => {
  const ok = db.delete('asset_maintenance', req.params.id);
  if (!ok) return res.error('Jadwal perawatan tidak ditemukan', 404);
  res.success(null, 'Jadwal perawatan dihapus');
});

// Lapor aset rusak (pemegang aset atau pengelola): membuat tiket GA kategori
// PERAWATAN yang tertaut ke aset, mengubah status aset jadi MAINTENANCE,
// mencatat riwayat, dan memberitahu HR/SUPERADMIN.
app.post('/api/assets/:id/report-damage', (req, res) => {
  const asset = db.findById('assets', req.params.id);
  if (!asset) return res.error('Aset tidak ditemukan', 404);
  const isManager = ['HR', 'FINANCE', 'SUPERADMIN'].includes(req.user.role);
  if (!isManager && asset.assignedToId !== req.user.id) {
    return res.error('Hanya pemegang aset atau tim HR/GA yang dapat melaporkan kerusakan aset ini', 403);
  }
  const note = String((req.body || {}).note || '').trim().slice(0, 1000);
  const ticket = db.insert('ga_tickets', {
    title: 'Aset rusak: ' + asset.name + ' (' + asset.assetTag + ')',
    description: note || 'Dilaporkan rusak dari aplikasi Xera HR.',
    category: 'PERAWATAN', priority: 'SEDANG', assetId: asset.id,
    status: 'BARU', requesterId: req.user.id, requesterName: req.user.name || '',
    assigneeName: '', note: ''
  });
  if (asset.status !== 'MAINTENANCE') db.update('assets', asset.id, { status: 'MAINTENANCE' });
  recordAssetHistory(req, asset.id, 'DAMAGE', 'Dilaporkan rusak' + (note ? ': ' + note : '') + ' — tiket GA dibuat, status menjadi Perawatan');
  recordAuditEvent(req, 'ASSET_DAMAGE_REPORT', 'asset', asset.id, { ticketId: ticket.id });
  notifyAssetManagers('ASSET_DAMAGE', 'Aset dilaporkan rusak', asset.name + ' (' + asset.assetTag + ') dilaporkan rusak oleh ' + (req.user.name || '') + '. Tiket GA PERAWATAN dibuat.', asset.id);
  res.success({ ticket, asset: db.findById('assets', asset.id) }, 'Laporan kerusakan terkirim: tiket GA dibuat dan status aset menjadi Perawatan');
});

// ==================== LETTERS & DOCUMENTS CRUD ====================
app.get('/api/letters', (req, res) => {
  const { employeeId } = req.query;
  let list = db.find('letters');
  // Sebelumnya TANPA filter role: karyawan mana pun bisa membaca semua surat
  // resmi semua karyawan. Sekarang non-HR/SUPERADMIN hanya suratnya sendiri.
  if (!['HR', 'SUPERADMIN'].includes(req.user.role)) {
    list = list.filter(l => l.employeeId === req.user.id);
  } else if (employeeId) {
    list = list.filter(l => l.employeeId === employeeId);
  }
  res.success(list);
});

app.post('/api/letters', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { type, employeeId, purpose, issuedBy } = req.body;
  if (!type || !employeeId) return res.error('Jenis surat dan karyawan wajib dipilih', 400);

  const emp = db.findById('employees', employeeId);
  if (!emp) return res.error('Karyawan tidak ditemukan', 404);

  const count = db.find('letters').length + 1;
  const year = new Date().getFullYear();
  const romanMonths = ['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'];
  const monthRoman = romanMonths[new Date().getMonth()];
  const prefix = type.includes('Keterangan') ? 'SKK' : type.includes('Tugas') ? 'ST' : 'SP';
  const refNumber = `${prefix}/XHR/${monthRoman}/${year}-${String(count).padStart(3, '0')}`;

  const created = db.insert('letters', {
    refNumber,
    type,
    employeeId: emp.id,
    employeeName: emp.name,
    position: emp.roleTitle,
    department: emp.department,
    issueDate: jakartaParts().date,
    issuedBy: issuedBy || 'Siti Rahmawati (HR Lead)',
    purpose: purpose || 'Keperluan administrasi resmi',
    status: 'TERBIT'
  });
  res.success(created, 'Surat resmi berhasil diterbitkan.');
});

app.delete('/api/letters/:id', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const ok = db.delete('letters', req.params.id);
  if (!ok) return res.error('Dokumen surat tidak ditemukan', 404);
  res.success(null, 'Dokumen surat berhasil dihapus');
});

// ==================== CSV / EXCEL EXPORT CENTER WITH FILTERS ====================
// Helper: Attendance-linked payroll computation with Adjustment & THR support
function computeEmployeePayrollRecord(emp, targetPeriod, workingDays = 22) {
  const attendance = db.find('attendance');
  const requests = db.find('requests');
  const adjustments = db.find('payroll_adjustments') || [];
  const adj = adjustments.find(a => a.period === targetPeriod && a.employeeId === emp.id);

  // Kehadiran bulan berjalan
  const empAtt = attendance.filter(a => a.employeeId === emp.id && a.date && a.date.startsWith(targetPeriod));
  const presentCount = empAtt.length;

  // Izin / Cuti / Sakit yang disetujui
  const empLeaves = requests.filter(r => 
    r.employeeId === emp.id && 
    r.overallStatus === 'APPROVED' &&
    ((r.startDate && r.startDate.startsWith(targetPeriod)) || (r.createdAt && r.createdAt.startsWith(targetPeriod)))
  );
  const leaveCount = empLeaves.reduce((sum, r) => sum + (parseInt(r.days, 10) || 1), 0);

  // Alfa kalkulasi awal dari absensi
  const rawAbsentCount = Math.max(0, workingDays - (presentCount + leaveCount));
  
  // Jika ada koreksi manual jumlah alfa dari HR:
  const absentCount = (adj && adj.absentCount !== undefined && adj.absentCount !== null && adj.absentCount !== '')
    ? Number(adj.absentCount)
    : rawAbsentCount;

  const alfaRate = 30000;
  const alfaDeduction = absentCount * alfaRate;
  const leaveDeduction = 0;

  const baseSalary = (adj && adj.baseSalary) ? Number(adj.baseSalary) : (Number(emp.salary) || 6000000);
  let posAllowance = 500000;
  if (emp.role === 'MANAGER' || (emp.roleTitle && emp.roleTitle.toLowerCase().includes('head'))) posAllowance = 3000000;
  else if (emp.role === 'SPV' || (emp.roleTitle && emp.roleTitle.toLowerCase().includes('lead'))) posAllowance = 1500000;
  else if (emp.department === 'Finance' || emp.department === 'Human Resources') posAllowance = 1000000;

  const mealAllowance = 800000;
  const transportAllowance = 700000;
  // ===== Lembur otomatis (fitur #3) =====
  // Jumlahkan pengajuan lembur APPROVED yang terstruktur (tanggal + jam) pada
  // periode ini; klasifikasikan jam hari kerja vs hari libur (Minggu, Sabtu
  // untuk pola 5 hari, dan hari libur nasional); hitung dengan rumus
  // Kepmenakertrans 102/2004 (payroll_calc.overtimePay). Penyesuaian manual
  // HR bernilai > 0 menimpa hasil otomatis.
  const payrollCfg = db.findOne('settings', s => s.id === 'payroll-config') || {};
  const workDaysPerWeek = Number(payrollCfg.workDaysPerWeek) === 5 ? 5 : 6;
  const holidayDates = new Set((db.find('holidays') || []).map(h => h.date));
  const otRequests = requests.filter(r =>
    r.employeeId === emp.id && r.type === 'OVERTIME' && r.overallStatus === 'APPROVED' &&
    r.overtimeDate && r.overtimeDate.startsWith(targetPeriod) && Number(r.overtimeHours) > 0
  );
  let otWeekdayHours = 0, otRestHours = 0;
  let otHrHours = 0, otHrTotal = 0;
  for (const r of otRequests) {
    const hrs = Number(r.overtimeHours);
    // Bertarif HR (snapshot saat pengajuan): jam x tarif jabatan, tanpa
    // klasifikasi weekday/rest. Tanpa snapshot: jalur Kepmenaker lama.
    if (Number(r.overtimeRatePerHour) > 0) {
      otHrHours += hrs;
      otHrTotal += Math.round(hrs * Number(r.overtimeRatePerHour));
      continue;
    }
    const dow = new Date(`${r.overtimeDate}T12:00:00`).getDay();
    const isRest = dow === 0 || (workDaysPerWeek === 5 && dow === 6) || holidayDates.has(r.overtimeDate);
    if (isRest) otRestHours += hrs; else otWeekdayHours += hrs;
  }
  const legacyOtCount = requests.filter(r =>
    r.employeeId === emp.id && r.type === 'OVERTIME' && r.overallStatus === 'APPROVED' &&
    !(Number(r.overtimeHours) > 0) &&
    ((r.startDate && r.startDate.startsWith(targetPeriod)) || (r.createdAt && r.createdAt.startsWith(targetPeriod)))
  ).length;
  const otAuto = payrollCalc.overtimePay({
    wageBase: baseSalary + posAllowance,
    weekdayHours: otWeekdayHours,
    restDayHours: otRestHours,
    workDaysPerWeek
  });
  const kepTotal = otAuto.total;
  const overtimeDetail = (otRequests.length || legacyOtCount) ? {
    ...otAuto,
    total: otHrTotal + kepTotal,
    requestCount: otRequests.length,
    legacySkipped: legacyOtCount,
    workDaysPerWeek,
    hrHours: Math.round(otHrHours * 100) / 100,
    hrTotal: otHrTotal,
    kepmenakerTotal: kepTotal
  } : null;
  const overtimeManual = adj ? (Number(adj.overtimePay) || 0) : 0;
  const overtimePay = overtimeManual > 0 ? overtimeManual : otHrTotal + kepTotal;
  const overtimeSource = overtimeManual > 0 ? 'MANUAL' : (otRequests.length ? 'AUTO' : 'NONE');
  // ===== Tunjangan shift malam (Gelombang 21 Okt) =====
  // Hari dihitung dari penugasan shift malam (isNightShift) yang berpasangan
  // dengan presensi masuk pada tanggal yang sama di periode ini. Tarif per
  // hari dari settings payroll-config.nightShiftRate (bawaan 0 = nonaktif
  // sampai HR menetapkan tarif).
  const nightRate = Number(payrollCfg.nightShiftRate) || 0;
  let nightShiftDays = 0;
  if (nightRate > 0) {
    const shiftById = Object.fromEntries(db.find('shifts').map(s => [s.id, s]));
    const presentDates = new Set(empAtt.filter(x => x.clockIn).map(x => x.date));
    for (const asg of db.find('shift_assignments', x => x.employeeId === emp.id && x.date && x.date.startsWith(targetPeriod))) {
      if (presentDates.has(asg.date) && isNightShift(shiftById[asg.shiftId])) nightShiftDays++;
    }
  }
  const nightAllowance = nightShiftDays * nightRate;
  const thr = adj ? (Number(adj.thr) || 0) : 0;
  const bonus = adj ? (Number(adj.bonus) || 0) : 0;
  const totalExtra = thr + bonus + overtimePay + nightAllowance;

  const grossSalary = baseSalary + posAllowance + mealAllowance + transportAllowance + totalExtra;

  // Iuran BPJS Karyawan (dihitung dari Gaji Pokok)
  const bpjs = payrollCalc.bpjsShares(baseSalary);
  const bpjsJHT = bpjs.jht;
  const bpjsJP = bpjs.jp;
  const bpjsTK = bpjs.tk;
  const bpjsKes = bpjs.kes;

  // Pajak Penghasilan PPh 21 — TER per kategori PTKP karyawan (PP 58/2023)
  const tax = payrollCalc.pph21Monthly(emp, grossSalary);
  const terRate = tax.rate;
  const pph21 = tax.amount;
  const deductionsOther = adj ? (Number(adj.deductionsOther) || 0) : 0;
  // Potongan kasbon (Cash Advance, Kolabo HRM, 28 Okt 2026): settlement kasbon
  // yang memilih potongan payroll membuat satu record PENDING per kasbon per
  // periode di 'cash_advance_deductions'. Record itu dihitung DI SINI, di
  // periode itu saja — bukan di periode lain — sehingga satu kasbon tidak
  // pernah terpotong dua kali. Saat payroll periode itu PUBLISHED, handler
  // publish menandai record tersebut APPLIED; generate ulang periode yang
  // sama tetap menghitungnya (karena slip terbit sudah memuatnya), sedangkan
  // periode lain tidak pernah memuatnya. Periode PUBLISHED/LOCKED tidak bisa
  // ditambahi potongan baru (dicegah di handler settlement).
  const caDeductions = (db.find('cash_advance_deductions') || []).filter(d =>
    d.employeeId === emp.id && d.period === targetPeriod && (d.status === 'PENDING' || d.status === 'APPLIED'));
  const cashAdvanceDeduction = caDeductions.reduce((s, d) => s + (Number(d.amount) || 0), 0);
  const cashAdvanceDeductionIds = caDeductions.map(d => d.id);
  // Potongan Simpan Pinjam (Kolabo HRM, 28 Okt 2026): simpanan bulanan dari
  // rekening AKTIF karyawan (nominal saat generate) + cicilan pinjaman yang
  // dijadwalkan untuk periode ini (PENDING/APPLIED, pola yang sama seperti
  // kasbon). Generate saja tidak menambah saldo; saldo tabungan baru
  // bertambah saat periode ini PUBLISHED (lihat handler publish).
  const svAccount = (db.find('savings_accounts') || []).find(a => a.employeeId === emp.id && a.active !== false);
  const savingsMonthlyAmount = svAccount ? (Number(svAccount.monthlyAmount) || 0) : 0;
  const svLoanDeds = (db.find('savings_loan_deductions') || []).filter(d =>
    d.employeeId === emp.id && d.period === targetPeriod && (d.status === 'PENDING' || d.status === 'APPLIED'));
  const loanInstallmentDeduction = svLoanDeds.reduce((sm, d) => sm + (Number(d.amount) || 0), 0);
  const savingsLoanDeductionIds = svLoanDeds.map(d => d.id);
  const savingsDeduction = savingsMonthlyAmount + loanInstallmentDeduction;
  const totalDeductions = alfaDeduction + bpjsTK + bpjsKes + pph21 + deductionsOther + cashAdvanceDeduction + savingsDeduction;
  const takeHomePay = grossSalary - totalDeductions;

  return {
    employeeId: emp.id,
    nik: emp.nik,
    name: emp.name,
    email: emp.email,
    department: emp.department,
    roleTitle: emp.roleTitle,
    bankName: emp.bankName || 'Bank Central Asia (BCA)',
    // B5: JANGAN fallback ke nomor rekening orang lain. Karyawan tanpa
    // rekening harus terlihat kosong (lalu disaring + dilaporkan oleh
    // file transfer) — bukan diam-diam dibayar ke rekening seed.
    bankAccountNumber: emp.bankAccountNumber || '',
    bankAccountHolder: emp.bankAccountHolder || emp.name,
    workingDays,
    presentCount,
    leaveCount,
    absentCount,
    rawAbsentCount,
    alfaRate,
    alfaDeduction,
    leaveDeduction,
    baseSalary,
    posAllowance,
    mealAllowance,
    transportAllowance,
    overtimePay,
    overtimeManual,
    overtimeDetail,
    overtimeSource,
    nightShiftDays,
    nightAllowance,
    thr,
    bonus,
    deductionsOther,
    cashAdvanceDeduction,
    cashAdvanceDeductionIds,
    savingsMonthlyAmount,
    savingsDeduction,
    loanInstallmentDeduction,
    savingsLoanDeductionIds,
    notes: adj ? (adj.notes || '') : '',
    isAdjusted: !!(adj && (adj.thr > 0 || adj.bonus > 0 || adj.overtimePay > 0 || adj.deductionsOther > 0 || adj.notes || (adj.absentCount !== undefined && adj.absentCount !== rawAbsentCount))),
    grossSalary,
    bpjsJHT,
    bpjsJP,
    bpjsTK,
    bpjsKes,
    pph21,
    pph21Rate: `${(terRate * 100).toFixed(2)}%`,
    pph21Category: tax.category,
    ptkpStatus: tax.ptkpStatus,
    totalDeductions,
    takeHomePay,
    status: 'DRAFT',
    period: targetPeriod
  };
}

app.get('/api/export/:type', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const { type } = req.params;
  const { startDate, endDate, month, year } = req.query;
  let rows = [];
  let fields = [];

  if (type === 'employees') {
    rows = db.find('employees');
    fields = [
      { label: 'NIK', key: 'nik' },
      { label: 'Nama Lengkap', key: 'name' },
      { label: 'Email', key: 'email' },
      { label: 'Departemen', key: 'department' },
      { label: 'Jabatan', key: 'roleTitle' },
      { label: 'Status Kepegawaian', key: 'employmentStatus' },
      { label: 'Tanggal Bergabung', key: 'joinDate' },
      { label: 'Gaji Pokok (IDR)', key: 'salary' },
      { label: 'Sisa Cuti', key: 'leaveBalance' },
      { label: 'No Telepon', key: 'phone' },
      { label: 'NIK KTP', key: 'nikKtp' },
      { label: 'Alamat Domisili', key: 'addressDomisili' },
      { label: 'Kontak Darurat', key: 'emergencyContactName' },
      { label: 'Hubungan Darurat', key: 'emergencyContactRel' },
      { label: 'No HP Darurat', key: 'emergencyContactPhone' },
      { label: 'Bank', key: 'bankName' },
      { label: 'No Rekening', key: 'bankAccountNumber' },
      { label: 'NPWP', key: 'npwp' },
      { label: 'BPJS TK', key: 'bpjsTkNumber' },
      { label: 'BPJS Kesehatan', key: 'bpjsKesNumber' }
    ];
  } else if (type === 'attendance') {
    rows = db.find('attendance');
    if (startDate && endDate) {
      rows = rows.filter(a => a.date >= startDate && a.date <= endDate);
    } else if (month) {
      rows = rows.filter(a => a.date.startsWith(month));
    }
    fields = [
      { label: 'ID Presensi', key: 'id' },
      { label: 'Nama Karyawan', key: 'employeeName' },
      { label: 'Tanggal', key: 'date' },
      { label: 'Clock In', key: 'clockIn' },
      { label: 'Clock Out', key: 'clockOut' },
      { label: 'Status Kehadiran', key: 'status' },
      { label: 'Lokasi & Koordinat', key: 'location' }
    ];
  } else if (type === 'requests') {
    rows = db.find('requests');
    if (startDate && endDate) {
      rows = rows.filter(r => {
        const d = (r.createdAt || '').slice(0, 10);
        return d >= startDate && d <= endDate;
      });
    }
    fields = [
      { label: 'ID Pengajuan', key: 'id' },
      { label: 'Karyawan', key: 'employeeName' },
      { label: 'Departemen', key: 'department' },
      { label: 'Tipe Permohonan', key: 'type' },
      { label: 'Judul Permohonan', key: 'title' },
      { label: 'Nominal Biaya (IDR)', key: 'amount' },
      { label: 'Status Final', key: 'overallStatus' },
      { label: 'Level Berjalan', key: 'currentLevel' },
      { label: 'Tanggal Pengajuan', key: 'createdAt' }
    ];
  } else if (type === 'assets') {
    rows = db.find('assets');
    fields = [
      { label: 'Tag Aset', key: 'assetTag' },
      { label: 'Nama Perangkat', key: 'name' },
      { label: 'Kategori', key: 'category' },
      { label: 'Serial Number', key: 'serialNumber' },
      { label: 'Pemegang Saat Ini', key: 'assignedToName' },
      { label: 'Tanggal Serah Terima', key: 'assignedDate' },
      { label: 'Kondisi Fisik', key: 'condition' },
      { label: 'Status Operasional', key: 'status' }
    ];
  } else if (type === 'audit') {
    rows = auditEvents.map(e => ({
      waktu: e.createdAt, aktor: e.actorName, role: e.actorRole, aksi: e.action,
      sumber: e.resource, idSumber: e.resourceId, ip: e.ip
    }));
    if (startDate && endDate) {
      rows = rows.filter(r => r.waktu >= startDate && r.waktu <= `${endDate}T23:59:59`);
    }
    fields = [
      { label: 'Waktu', key: 'waktu' },
      { label: 'Aktor', key: 'aktor' },
      { label: 'Role', key: 'role' },
      { label: 'Aksi', key: 'aksi' },
      { label: 'Sumber', key: 'sumber' },
      { label: 'ID Sumber', key: 'idSumber' },
      { label: 'IP', key: 'ip' }
    ];
  } else if (type === 'payroll' || type === 'payroll-bank') {
    const targetPeriod = (year && month) ? `${year}-${String(month).padStart(2, '0')}` : (req.query.period || jakartaParts().month);
    const employees = db.find('employees');
    rows = employees.map(emp => computeEmployeePayrollRecord(emp, targetPeriod));
    fields = [
      { label: 'Nomor Rekening', key: 'bankAccountNumber' },
      { label: 'Nama Pemilik Rekening', key: 'bankAccountHolder' },
      { label: 'Nama Bank', key: 'bankName' },
      { label: 'Nominal Transfer (THP IDR)', key: 'takeHomePay' },
      { label: 'Keterangan Transfer', getter: r => `Payroll ${targetPeriod} XeraHR - ${r.nik}` },
      { label: 'NIK Karyawan', key: 'nik' },
      { label: 'Nama Karyawan', key: 'name' },
      { label: 'Departemen', key: 'department' },
      { label: 'Jabatan', key: 'roleTitle' },
      { label: 'Gaji Pokok', key: 'baseSalary' },
      { label: 'Hari Hadir', key: 'presentCount' },
      { label: 'Hari Izin/Sakit (Bebas Potong)', key: 'leaveCount' },
      { label: 'Hari Alfa', key: 'absentCount' },
      { label: 'Potongan Alfa (Rp 30.000/hari)', key: 'alfaDeduction' },
      { label: 'Potongan BPJS & Pajak', getter: r => r.bpjsTK + r.bpjsKes + r.pph21 },
      { label: 'Total Pemotongan', key: 'totalDeductions' },
      { label: 'Gaji Bersih Diterima', key: 'takeHomePay' }
    ];
  } else {
    return res.error('Tipe export tidak didukung', 400);
  }

  recordAuditEvent(req, 'EXPORT', 'export', type, { rowCount: rows.length });
  recordDataExport(req, type, { rowCount: rows.length });

  const csv = toCSV(rows, fields);
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="xerahrs-${type}-${jakartaParts().date}.csv"`
  });
  res.end(csv);
});

// ==================== DATA PRIVACY: export history ====================
const dataPrivacyRoles = requireRoles('HR', 'SUPERADMIN');
app.get('/api/data-exports', dataPrivacyRoles, (req, res) => {
  const list = db.find('data_exports').slice(0, 500);
  res.success(list);
});
app.get('/api/data-exports/csv', dataPrivacyRoles, (req, res) => {
  const rows = db.find('data_exports');
  recordAuditEvent(req, 'EXPORT', 'data_exports', 'csv', { rowCount: rows.length });
  recordDataExport(req, 'data_exports', { rowCount: rows.length });
  const csv = toCSV(rows, [
    { label: 'ID', key: 'id' },
    { label: 'Waktu', key: 'createdAt' },
    { label: 'Pelaku', key: 'actorName' },
    { label: 'Role', key: 'actorRole' },
    { label: 'Jenis Ekspor', key: 'kind' },
    { label: 'Detail', getter: r => JSON.stringify(r.detail || {}) }
  ]);
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="xerahrs-data-exports-${jakartaParts().date}.csv"`
  });
  res.end(csv);
});

// ==================== EMPLOYEE IMPORT (CSV / SPREADSHEET) ====================
app.post('/api/employees/import', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { rows } = req.body;
  if (!Array.isArray(rows) || rows.length === 0) {
    return res.error('Format data import tidak valid atau baris kosong', 400);
  }
  if (rows.length > 5000) return res.error('Maksimal 5000 baris per impor.', 400);

  let imported = 0;
  let updated = 0;
  const errors = [];

  rows.forEach((row, idx) => {
    try {
      if (!row.name || !row.email) {
        errors.push(`Baris ${idx + 1}: Nama dan Email wajib diisi`);
        return;
      }
      // Validasi role per baris: tolak role di luar ROLE_SET dan tolak
      // eskalasi ke SUPERADMIN oleh non-SUPERADMIN (jalur insert maupun update).
      let rowRole = null;
      if (row.role !== undefined && row.role !== null && String(row.role).trim() !== '') {
        rowRole = String(row.role).trim().toUpperCase();
        if (!ROLE_SET.has(rowRole)) { errors.push(`Baris ${idx + 1}: Role tidak valid`); return; }
        if (rowRole === 'SUPERADMIN' && req.user.role !== 'SUPERADMIN') { errors.push(`Baris ${idx + 1}: Hanya Superadmin yang boleh mengatur role Superadmin`); return; }
      }
      const existing = db.find('employees').find(e => e.email.toLowerCase() === row.email.toLowerCase() || (row.nik && e.nik === row.nik));
      if (existing) {
        const patch = {
          name: row.name,
          phone: row.phone || existing.phone,
          department: row.department || existing.department,
          roleTitle: row.roleTitle || existing.roleTitle,
          salary: Number(row.salary) || existing.salary,
          status: row.status || existing.status
        };
        if (rowRole) patch.role = rowRole;
        db.update('employees', existing.id, patch);
        updated++;
      } else {
        const count = db.find('employees').length + 1;
        const newNik = row.nik || `XHR-2026-${String(count).padStart(3, '0')}`;
        db.insert('employees', {
          nik: newNik,
          name: row.name,
          email: row.email,
          phone: row.phone || '-',
          department: row.department || 'Operations',
          roleTitle: row.roleTitle || 'Staff',
          role: rowRole || 'EMPLOYEE',
          level: row.level || 'Junior',
          joinDate: row.joinDate || jakartaParts().date,
          salary: Number(row.salary) || 6000000,
          status: row.status || 'TETAP',
          avatar: row.avatar || `https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150`,
          leaveBalance: Number(row.leaveBalance) || 12
        });
        imported++;
      }
    } catch (err) {
      errors.push(`Baris ${idx + 1}: ${err.message}`);
    }
  });

  rows.forEach(r => ensurePosition(r && r.roleTitle));
  recordAuditEvent(req, 'IMPORT', 'employee', '', { imported, updated, total: rows.length, errorCount: errors.length });
  res.success({ imported, updated, total: rows.length, errors }, `Berhasil mengimpor ${imported} karyawan baru dan memperbarui ${updated} data.`);
});

// ==================== ATTENDANCE SUMMARY (REKAP ABSENSI) ====================
app.get('/api/attendance/summary', requireRoles('HR', 'MANAGER', 'SUPERADMIN'), (req, res) => {
  const { month, year } = req.query;
  const currentYear = year || new Date().getFullYear().toString();
  const currentMonth = month ? String(month).padStart(2, '0') : String(new Date().getMonth() + 1).padStart(2, '0');
  const targetPrefix = `${currentYear}-${currentMonth}`;

  const employees = db.find('employees');
  const attendance = db.find('attendance');
  const requests = db.find('requests');
  const workingDays = 22;

  const records = employees.map(emp => {
    const empAtt = attendance.filter(a => a.employeeId === emp.id && a.date && a.date.startsWith(targetPrefix));
    const presentCount = empAtt.length;
    
    const lateCount = empAtt.filter(a => {
      if (!a.clockIn) return false;
      const parts = a.clockIn.split(':');
      const hour = parseInt(parts[0], 10);
      const min = parseInt(parts[1], 10);
      return hour > 9 || (hour === 9 && min > 0);
    }).length;

    const empLeaves = requests.filter(r => 
      r.employeeId === emp.id && 
      r.overallStatus === 'APPROVED' &&
      r.startDate && r.startDate.startsWith(targetPrefix)
    );
    const leaveCount = empLeaves.reduce((sum, r) => sum + (parseInt(r.days, 10) || 1), 0);
    const absentCount = Math.max(0, workingDays - (presentCount + leaveCount));
    const attendanceRate = Math.min(100, Math.round((presentCount / workingDays) * 100));

    return {
      employeeId: emp.id,
      nik: emp.nik,
      name: emp.name,
      department: emp.department,
      roleTitle: emp.roleTitle,
      workingDays,
      present: presentCount,
      late: lateCount,
      leave: leaveCount,
      absent: absentCount,
      rate: attendanceRate,
      status: attendanceRate >= 90 ? 'Sangat Baik' : attendanceRate >= 75 ? 'Cukup' : 'Perlu Evaluasi'
    };
  });

  res.success({
    period: `${currentYear}-${currentMonth}`,
    workingDays,
    records
  });
});

// ==================== EKSPOR RESMI (BPJS TK/KESEHATAN + PPh 21 BPMP) ====================
// Berkas pelaporan negara dihasilkan HANYA dari payroll yang sudah dipublikasikan (final).
app.get('/api/payroll/exports/validate', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const period = req.query.period || jakartaParts().month;
  res.success(officialExports.validate(db, period));
});

app.get('/api/settings/company-profile', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const cfg = db.findOne('settings', s => s.id === 'company-profile') || {};
  res.success({
    companyName: cfg.companyName || '',
    companyNpwp: cfg.companyNpwp || '',
    companyAddress: cfg.companyAddress || '',
    companyLogo: cfg.companyLogo || ''
  });
});

// Profil perusahaan untuk user yang SUDAH login (ter-routing: demo -> perusahaan
// demo, asli -> perusahaan asli). Halaman login pra-login tetap memakai endpoint
// publik di bawah (selalu perusahaan asli).
app.get('/api/company-profile', requireAuth, (req, res) => {
  const cfg = db.findOne('settings', s => s.id === 'company-profile') || {};
  res.success({
    companyName: cfg.companyName || '',
    companyLogo: cfg.companyLogo || ''
  });
});

// Logo & nama perusahaan untuk halaman login (publik: hanya nama + logo, tanpa NPWP/alamat).
app.get('/api/public/company-profile', (req, res) => {
  const cfg = db.findOne('settings', s => s.id === 'company-profile') || {};
  res.success({
    companyName: cfg.companyName || '',
    companyLogo: cfg.companyLogo || ''
  });
});

// ===== Fitur 25 Okt: Training, Cabang, Penilaian 360, Survei, Reset Demo =====
const TRAINING_STATUSES = new Set(['PLANNED', 'ONGOING', 'COMPLETED', 'CANCELLED']);
app.get('/api/trainings', requireAuth, (req, res) => {
  res.success(db.find('trainings', () => true));
});
app.post('/api/trainings', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { title, provider, category, startDate, endDate, cost, location, participantIds, status } = req.body || {};
  if (!title) return res.error('Judul training wajib diisi.', 400);
  const doc = db.insert('trainings', {
    title: String(title).slice(0, 200), provider: String(provider || '').slice(0, 160),
    category: String(category || '').slice(0, 100), startDate: startDate || '', endDate: endDate || '',
    cost: Number(cost) || 0, location: String(location || '').slice(0, 200),
    participantIds: Array.isArray(participantIds) ? participantIds.filter(x => typeof x === 'string') : [],
    status: TRAINING_STATUSES.has(status) ? status : 'PLANNED'
  });
  recordAuditEvent(req, 'CREATE', 'training', doc.id, { title: doc.title });
  res.success(doc, 'Training berhasil ditambahkan.');
});
app.put('/api/trainings/:id', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { title, provider, category, startDate, endDate, cost, location, participantIds, status } = req.body || {};
  const updates = {};
  if (title !== undefined) updates.title = String(title).slice(0, 200);
  if (provider !== undefined) updates.provider = String(provider || '').slice(0, 160);
  if (category !== undefined) updates.category = String(category || '').slice(0, 100);
  if (startDate !== undefined) updates.startDate = startDate || '';
  if (endDate !== undefined) updates.endDate = endDate || '';
  if (cost !== undefined) updates.cost = Number(cost) || 0;
  if (location !== undefined) updates.location = String(location || '').slice(0, 200);
  if (Array.isArray(participantIds)) updates.participantIds = participantIds.filter(x => typeof x === 'string');
  if (status !== undefined && TRAINING_STATUSES.has(status)) updates.status = status;
  const doc = db.update('trainings', req.params.id, updates);
  if (!doc) return res.error('Training tidak ditemukan.', 404);
  res.success(doc, 'Training berhasil diperbarui.');
});
app.delete('/api/trainings/:id', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  if (!db.delete('trainings', req.params.id)) return res.error('Training tidak ditemukan.', 404);
  res.success(null, 'Training berhasil dihapus.');
});

app.get('/api/branches', requireAuth, (req, res) => {
  res.success(db.find('branches', () => true));
});
app.post('/api/branches', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { name, code, city, address, phone } = req.body || {};
  if (!name) return res.error('Nama cabang wajib diisi.', 400);
  const doc = db.insert('branches', {
    name: String(name).slice(0, 160), code: String(code || '').slice(0, 40),
    city: String(city || '').slice(0, 100), address: String(address || '').slice(0, 300),
    phone: String(phone || '').slice(0, 40)
  });
  recordAuditEvent(req, 'CREATE', 'branch', doc.id, { name: doc.name });
  res.success(doc, 'Cabang berhasil ditambahkan.');
});
app.put('/api/branches/:id', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { name, code, city, address, phone } = req.body || {};
  const updates = {};
  if (name !== undefined) updates.name = String(name).slice(0, 160);
  if (code !== undefined) updates.code = String(code || '').slice(0, 40);
  if (city !== undefined) updates.city = String(city || '').slice(0, 100);
  if (address !== undefined) updates.address = String(address || '').slice(0, 300);
  if (phone !== undefined) updates.phone = String(phone || '').slice(0, 40);
  const doc = db.update('branches', req.params.id, updates);
  if (!doc) return res.error('Cabang tidak ditemukan.', 404);
  res.success(doc, 'Cabang berhasil diperbarui.');
});
app.delete('/api/branches/:id', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  if (!db.delete('branches', req.params.id)) return res.error('Cabang tidak ditemukan.', 404);
  res.success(null, 'Cabang berhasil dihapus.');
});

const REVIEW_SCORES = ['kinerja', 'kerjasama', 'komunikasi', 'inisiatif'];
app.get('/api/reviews360', requireAuth, (req, res) => {
  const all = db.find('reviews360', () => true);
  if (['HR', 'SUPERADMIN'].includes(req.user.role)) return res.success(all);
  res.success(all.filter(r => r.employeeId === req.user.id).map(r => ({
    id: r.id, employeeId: r.employeeId, period: r.period, scores: r.scores,
    comment: r.comment, createdAt: r.createdAt
  })));
});
app.post('/api/reviews360', requireAuth, (req, res) => {
  const { employeeId, period, scores, comment } = req.body || {};
  if (!employeeId || !period) return res.error('Karyawan dan periode wajib diisi.', 400);
  if (employeeId === req.user.id) return res.error('Tidak bisa menilai diri sendiri.', 400);
  if (!db.findById('employees', employeeId)) return res.error('Karyawan tidak ditemukan.', 404);
  const clean = {};
  for (const k of REVIEW_SCORES) {
    const v = Number((scores || {})[k]);
    if (!Number.isFinite(v) || v < 1 || v > 5) return res.error('Setiap nilai harus 1–5.', 400);
    clean[k] = v;
  }
  const doc = db.insert('reviews360', {
    employeeId, reviewerId: req.user.id, period: String(period).slice(0, 20),
    scores: clean, comment: String(comment || '').slice(0, 500)
  });
  res.success(doc, 'Penilaian 360 berhasil dikirim.');
});

app.get('/api/surveys', requireAuth, (req, res) => {
  res.success(db.find('surveys', () => true));
});
app.post('/api/surveys', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { title, questions, active } = req.body || {};
  if (!title) return res.error('Judul survei wajib diisi.', 400);
  const qs = (Array.isArray(questions) ? questions : []).map(q => String(q || '').slice(0, 300)).filter(Boolean).slice(0, 10);
  if (!qs.length) return res.error('Minimal satu pertanyaan.', 400);
  const doc = db.insert('surveys', { title: String(title).slice(0, 200), questions: qs, active: active !== false });
  res.success(doc, 'Survei berhasil dibuat.');
});
app.put('/api/surveys/:id', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { title, questions, active } = req.body || {};
  const updates = {};
  if (title !== undefined) updates.title = String(title).slice(0, 200);
  if (Array.isArray(questions)) updates.questions = questions.map(q => String(q || '').slice(0, 300)).filter(Boolean).slice(0, 10);
  if (active !== undefined) updates.active = !!active;
  const doc = db.update('surveys', req.params.id, updates);
  if (!doc) return res.error('Survei tidak ditemukan.', 404);
  res.success(doc, 'Survei berhasil diperbarui.');
});
app.get('/api/surveys/:id/responses', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  res.success(db.find('surveyResponses', r => r.surveyId === req.params.id));
});
app.get('/api/surveys/:id/my-response', requireAuth, (req, res) => {
  res.success(db.findOne('surveyResponses', r => r.surveyId === req.params.id && r.employeeId === req.user.id) || null);
});
app.post('/api/surveys/:id/responses', requireAuth, (req, res) => {
  const survey = db.findById('surveys', req.params.id);
  if (!survey) return res.error('Survei tidak ditemukan.', 404);
  if (!survey.active) return res.error('Survei sudah tidak aktif.', 400);
  const { answers, comment } = req.body || {};
  if (!Array.isArray(answers) || answers.length !== survey.questions.length) return res.error('Jawaban harus sesuai jumlah pertanyaan.', 400);
  const clean = answers.map(v => Number(v));
  if (clean.some(v => !Number.isFinite(v) || v < 1 || v > 5)) return res.error('Setiap jawaban harus 1–5.', 400);
  const prev = db.findOne('surveyResponses', r => r.surveyId === survey.id && r.employeeId === req.user.id);
  const doc = prev
    ? db.update('surveyResponses', prev.id, { answers: clean, comment: String(comment || '').slice(0, 500) })
    : db.insert('surveyResponses', { surveyId: survey.id, employeeId: req.user.id, answers: clean, comment: String(comment || '').slice(0, 500) });
  res.success(doc, 'Jawaban survei tersimpan.');
});

app.post('/api/admin/reset-demo', requireRoles('SUPERADMIN'), (req, res) => {
  const defs = [
    { id: 'emp_demo', name: 'Demo', email: 'demo', pass: 'demo', role: 'EMPLOYEE', roleTitle: 'Demo', department: 'Umum', avatar: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=150&auto=format&fit=crop&q=80' },
    { id: 'emp_demohr', name: 'Demo HR', email: 'demohr', pass: 'demohr', role: 'HR', roleTitle: 'HR', department: 'Human Resources', avatar: 'https://images.unsplash.com/photo-1560250097-0b93528c311a?w=150&auto=format&fit=crop&q=80' }
  ];
  const reset = [];
  // Reset menyasar DATABASE DEMO (akun demo tidak lagi tinggal di database asli).
  for (const d of defs) {
    const cur = db.demo.findById('employees', d.id);
    const patch = {
      name: d.name, email: d.email, passwordHash: hashPassword(d.pass),
      passwordChangedAt: new Date().toISOString(), avatar: d.avatar,
      role: d.role, roleTitle: d.roleTitle, department: d.department
    };
    if (cur) db.demo.update('employees', d.id, patch);
    else db.demo.insert('employees', { id: d.id, nik: d.id === 'emp_demo' ? 'XHR-DEMO-001' : 'XHR-DEMO-002', phone: '-', joinDate: '2026-10-25', leaveBalance: 0, salary: 0, city: '-', employmentStatus: 'Demo', ...patch });
    reset.push(d.email);
  }
  recordAuditEvent(req, 'UPDATE', 'demo-accounts', 'reset', { accounts: reset });
  res.success({ reset }, 'Akun demo berhasil direset ke kondisi awal.');
});

app.put('/api/settings/company-profile', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const { companyName, companyNpwp, companyAddress, companyLogo } = req.body || {};
  const logoOk = companyLogo === undefined || companyLogo === '' || (typeof companyLogo === 'string' && companyLogo.length <= 700000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(companyLogo));
  if (!logoOk) return res.error('Logo perusahaan harus berupa gambar PNG/JPG/WebP (maks ~500 KB).', 400);
  const npwpDigits = String(companyNpwp || '').replace(/[^0-9]/g, '');
  if (companyNpwp && (npwpDigits.length < 15 || npwpDigits.length > 16)) {
    return res.error('NPWP perusahaan harus 15 atau 16 digit.', 400);
  }
  const prev = db.findOne('settings', s => s.id === 'company-profile');
  const doc = {
    id: 'company-profile',
    companyName: String(companyName || '').slice(0, 160),
    companyNpwp: npwpDigits,
    companyAddress: String(companyAddress || '').slice(0, 300),
    companyLogo: companyLogo === undefined ? (prev?.companyLogo || '') : (companyLogo || '')
  };
  if (prev) db.update('settings', prev.id, doc); else db.insert('settings', doc);
  recordAuditEvent(req, 'UPDATE', 'settings', 'company-profile', { companyNpwpSet: !!npwpDigits });
  res.success(doc, 'Profil perusahaan tersimpan.');
});

// ===== Pengaturan Akun Demo (SUPERADMIN, 25 Okt) =====
// Akun demo TIDAK diumumkan di landing page — dibagikan manual oleh pengelola.
// Superadmin mengatur: akun demo aktif/nonaktif (per akun) + masa berlaku (kosong = tanpa batas).
const DEMO_USER_IDS = new Set(['emp_demo', 'emp_demohr']);
function demoSettings() {
  // Panel kendali demo tinggal di database ASLI (bukan demo) — user demo tidak
  // bisa mengubah gerbangnya sendiri.
  const cfg = db.real.findOne('settings', s => s.id === 'demo-settings') || {};
  return {
    demoEnabled: cfg.demoEnabled !== false,
    demohrEnabled: cfg.demohrEnabled !== false,
    expiresAt: cfg.expiresAt || ''
  };
}
app.get('/api/settings/demo', requireRoles('SUPERADMIN'), (req, res) => {
  res.success(demoSettings());
});
app.put('/api/settings/demo', requireRoles('SUPERADMIN'), (req, res) => {
  const { demoEnabled, demohrEnabled, expiresAt } = req.body || {};
  const exp = (typeof expiresAt === 'string' ? expiresAt : '').slice(0, 32);
  if (exp && isNaN(Date.parse(exp))) return res.error('Tanggal masa berlaku tidak valid.', 400);
  const prev = db.real.findOne('settings', s => s.id === 'demo-settings');
  const doc = { id: 'demo-settings', demoEnabled: demoEnabled !== false, demohrEnabled: demohrEnabled !== false, expiresAt: exp };
  if (prev) db.real.update('settings', prev.id, doc); else db.real.insert('settings', doc);
  recordAuditEvent(req, 'UPDATE', 'settings', 'demo-settings', { demoEnabled: doc.demoEnabled, demohrEnabled: doc.demohrEnabled, expiresAt: doc.expiresAt });
  res.success(doc, 'Pengaturan akun demo tersimpan.');
});

app.get('/api/payroll/exports/bpmp-xml', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const period = req.query.period || jakartaParts().month;
  const out = officialExports.buildBpmpXml(db, period);
  if (out.error) return res.error(out.error, 400);
  recordAuditEvent(req, 'EXPORT_OFFICIAL', 'payroll', period, { kind: 'pph21-bpmp-xml', file: out.filename });
  res.writeHead(200, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Content-Disposition': `attachment; filename="${out.filename}"`
  });
  res.end(out.body);
});

app.get('/api/payroll/exports/:kind', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const period = req.query.period || jakartaParts().month;
  const out = officialExports.buildExport(db, req.params.kind, period);
  if (!out) return res.error(`Jenis ekspor tidak dikenal: ${req.params.kind}`, 404);
  if (out.error) return res.error(out.error, 400);
  recordAuditEvent(req, 'EXPORT_OFFICIAL', 'payroll', period, { kind: req.params.kind, file: out.filename });
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${out.filename}"`
  });
  res.end(out.body);
});

app.get('/api/payroll/journal', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const period = req.query.period || jakartaParts().month;
  const journal = payrollJournal.buildJournal(db, period);
  if (!journal) return res.error('Belum ada payroll terpublikasi untuk periode ' + period + '. Jurnal hanya dibuat dari payroll final yang sudah diterbitkan.', 400);
  res.success(journal);
});

// File transfer gaji massal (B5): pratinjau + unduh CSV bank.
app.get('/api/payroll/bank-file/preview', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const period = req.query.period || jakartaParts().month;
  const out = bankfile.buildBankFile(db, period);
  if (out.error) return res.error(out.error, 400);
  res.success({ period: out.period, rows: out.rows, total: out.total, totalItems: out.totalItems, missingBank: out.missingBank, zeroThp: out.zeroThp });
});
app.get('/api/payroll/bank-file', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const period = req.query.period || jakartaParts().month;
  const out = bankfile.buildBankFile(db, period);
  if (out.error) return res.error(out.error, 400);
  if (!out.rows.length) return res.error(`Tidak ada baris transfer yang valid untuk periode ${period} (semua baris bermasalah — lihat pratinjau).`, 400);
  recordAuditEvent(req, 'EXPORT_BANK_FILE', 'payroll', period, { rows: out.rows.length, total: out.total, missingBank: out.missingBank.length, zeroThp: out.zeroThp.length });
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${out.filename}"`
  });
  res.end(out.csv);
});

app.get('/api/payroll/journal/export', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const period = req.query.period || jakartaParts().month;
  const journal = payrollJournal.buildJournal(db, period);
  if (!journal) return res.error('Belum ada payroll terpublikasi untuk periode ' + period + '.', 400);
  recordAuditEvent(req, 'EXPORT_JOURNAL', 'payroll', period, { ref: journal.ref });
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="jurnal-gaji-${period}.csv"`
  });
  res.end(payrollJournal.journalCsv(journal));
});

// ==================== PAYROLL ENGINE (ATTENDANCE-LINKED & MASS GENERATION) ====================
// 1. Single Calc (Simulation / API)
app.post('/api/payroll/calculate', requireRoles('FINANCE', 'HR', 'SUPERADMIN'), (req, res) => {
  const { employeeId, basicSalary, positionAllowance, mealAllowance, transportAllowance, overtimeHours, overtimeRate, bonus, deductionsOther } = req.body;
  const emp = employeeId ? db.findById('employees', employeeId) : null;
  const base = Number(basicSalary) || (emp ? emp.salary : 0);
  const pos = Number(positionAllowance) || 0;
  const meal = Number(mealAllowance) || 0;
  const trans = Number(transportAllowance) || 0;
  const otH = Number(overtimeHours) || 0;
  const otR = Number(overtimeRate) || 50000;
  // Statutory overtime (Kepmenaker 102/2004) when hour breakdowns are provided;
  // otherwise keep the legacy flat-rate simulation for backward compatibility.
  let otPay = otH * otR;
  let otDetail = null;
  if (req.body.overtimeWeekdayHours !== undefined || req.body.overtimeRestDayHours !== undefined) {
    otDetail = payrollCalc.overtimePay({
      wageBase: base + pos,
      weekdayHours: Number(req.body.overtimeWeekdayHours) || 0,
      restDayHours: Number(req.body.overtimeRestDayHours) || 0,
      workDaysPerWeek: Number(req.body.workDaysPerWeek) || 6
    });
    otPay = otDetail.total;
  }
  const bon = Number(bonus) || 0;
  const dedOther = Number(deductionsOther) || 0;

  const grossSalary = base + pos + meal + trans + otPay + bon;
  const bpjs = payrollCalc.bpjsShares(base);
  const bpjsJHT = bpjs.jht;
  const bpjsJP = bpjs.jp;
  const bpjsTK = bpjs.tk;
  const bpjsKes = bpjs.kes;

  const tax = payrollCalc.pph21Monthly(emp || {}, grossSalary);
  const terRate = tax.rate;
  const pph21 = tax.amount;
  const totalDeductions = bpjsTK + bpjsKes + pph21 + dedOther;
  const takeHomePay = grossSalary - totalDeductions;

  res.success({
    employeeId: emp ? emp.id : null,
    employeeName: emp ? emp.name : 'Simulasi Karyawan',
    nik: emp ? emp.nik : '-',
    department: emp ? emp.department : '-',
    earnings: { basicSalary: base, positionAllowance: pos, mealAllowance: meal, transportAllowance: trans, overtimeHours: otH, overtimePay: otPay, overtimeDetail: otDetail, bonus: bon, grossTotal: grossSalary },
    deductions: { bpjsJHT, bpjsJP, bpjsTKTotal: bpjsTK, bpjsKes, pph21Rate: `${(terRate * 100).toFixed(2)}%`, pph21Category: tax.category, ptkpStatus: tax.ptkpStatus, terTableVerified: tax.tableVerified, pph21, deductionsOther: dedOther, deductionsTotal: totalDeductions },
    takeHomePay,
    currency: 'IDR',
    calculatedAt: new Date().toISOString()
  });
});

// 2. Mass Payroll Generation (Attendance Linked + Adjustments)
app.get('/api/payroll/generate', requireRoles('FINANCE', 'HR', 'SUPERADMIN'), (req, res) => {
  const { period } = req.query;
  const targetPeriod = period || jakartaParts().month;
  const lockedErr = payrollLockedError(targetPeriod);
  if (lockedErr) return res.error(lockedErr, 403);
  const employees = db.find('employees');
  
  // Check if published
  const publishedList = db.find('payrolls') || [];
  const publishedRecord = publishedList.find(p => p.period === targetPeriod);

  const items = employees.map(emp => {
    const calc = computeEmployeePayrollRecord(emp, targetPeriod);
    if (publishedRecord) {
      const match = publishedRecord.items.find(pi => pi.employeeId === emp.id);
      if (match) calc.status = match.status || 'TERKIRIM';
    }
    return calc;
  });

  const totalGross = items.reduce((sum, i) => sum + i.grossSalary, 0);
  const totalDeductions = items.reduce((sum, i) => sum + i.totalDeductions, 0);
  const totalTHP = items.reduce((sum, i) => sum + i.takeHomePay, 0);
  const totalAlfaDeductions = items.reduce((sum, i) => sum + i.alfaDeduction, 0);
  const totalTHR = items.reduce((sum, i) => sum + (i.thr || 0), 0);

  res.success({
    period: targetPeriod,
    isPublished: !!publishedRecord,
    count: items.length,
    summary: {
      totalGross,
      totalDeductions,
      totalTHP,
      totalAlfaDeductions,
      totalTHR,
      currency: 'IDR'
    },
    items
  });
});

// 2b. My Payslip — the logged-in employee's own slip from a PUBLISHED payroll
// run. Any authenticated role may read ONLY their own item; unpublished or
// missing periods return 404 so the mobile app can say so honestly.
// ==================== GERBANG PIN SLIP GAJI (A8, 26 Okt 2026) ====================
// Cakupan: HANYA slip mandiri (GET /api/payroll/my-slip) — slip karyawan lain
// via HR/FINANCE (GET /api/payroll/slip/:id) tetap memakai otorisasi peran +
// audit yang sudah ada, tanpa PIN. PIN 4-6 digit numerik, disimpan sebagai
// hash scrypt (seperti kata sandi; PIN pendek mengandalkan rate limit, bukan
// kerahasiaan hash semata). Setup/ubah PIN wajib kata sandi saat ini
// (mencegah pencuri sesi mengunci pemilik akun). Verifikasi yang benar membuka
// kunci 15 menit per sesi (session.slipUnlockedUntil); 5 PIN salah → kunci
// verifikasi 15 menit per pengguna (slipPinFailures, cerminan loginFailures).
// Lupa PIN: reset oleh superadmin (menghapus PIN → karyawan wajib buat baru).
// Klien membedakan keadaan lewat details error: pinSetupRequired (belum ada
// PIN) vs pinRequired (sudah ada PIN, sesi belum terbuka).
const SLIP_UNLOCK_TTL_MS = 15 * 60 * 1000;
const SLIP_PIN_LOCK_MS = 15 * 60 * 1000;
const slipPinFailures = new Map();
function slipPinLocked(userId) {
  const e = slipPinFailures.get(userId);
  if (!e) return false;
  if (e.lockedUntil && e.lockedUntil > Date.now()) return true;
  if (e.lockedUntil && e.lockedUntil <= Date.now()) slipPinFailures.delete(userId);
  return false;
}
function recordSlipPinFailure(userId) {
  const e = slipPinFailures.get(userId) || { count: 0, lockedUntil: 0 };
  e.count += 1;
  if (e.count >= 5) e.lockedUntil = Date.now() + SLIP_PIN_LOCK_MS;
  slipPinFailures.set(userId, e);
  return e;
}
function validSlipPin(pin) { return /^\d{4,6}$/.test(String(pin || '')); }
function slipSessionUnlocked(req) {
  const session = sessions.get(req.user.sessionToken);
  return !!(session && session.slipUnlockedUntil && session.slipUnlockedUntil > Date.now());
}
app.get('/api/payroll/slip-pin/status', (req, res) => {
  const me = db.findById('employees', req.user.id);
  res.success({ hasPin: !!(me && me.slipPinHash), unlocked: slipSessionUnlocked(req), locked: slipPinLocked(req.user.id) });
});
app.post('/api/payroll/slip-pin/setup', (req, res) => {
  const { pin, password } = req.body || {};
  const me = db.findById('employees', req.user.id);
  if (!me) return res.error('Unauthorized', 401);
  if (me.slipPinHash) return res.error('PIN slip sudah ada. Gunakan ubah PIN.', 400);
  if (!validSlipPin(pin)) return res.error('PIN harus 4-6 digit angka.', 400);
  if (!verifyPassword(password, me.passwordHash)) return res.error('Kata sandi tidak sesuai.', 401);
  db.update('employees', me.id, { slipPinHash: hashPassword(String(pin)) });
  recordAuditEvent(req, 'SLIP_PIN_SETUP', 'auth', me.id);
  res.success(null, 'PIN slip dibuat. Masukkan PIN untuk membuka slip.');
});
app.post('/api/payroll/slip-pin/verify', (req, res) => {
  const { pin } = req.body || {};
  const me = db.findById('employees', req.user.id);
  if (!me || !me.slipPinHash) return res.error('PIN slip belum diatur.', 400);
  if (slipPinLocked(me.id)) return res.error('Verifikasi PIN terkunci 15 menit karena terlalu banyak PIN salah.', 429);
  if (!verifyPassword(String(pin), me.slipPinHash)) {
    const e = recordSlipPinFailure(me.id);
    recordSecurityEvent(req, 'SLIP_PIN_FAILED', me.id);
    return res.error(e.lockedUntil ? 'PIN salah. Verifikasi PIN terkunci 15 menit.' : 'PIN slip tidak sesuai.', 401);
  }
  slipPinFailures.delete(me.id);
  const session = sessions.get(req.user.sessionToken);
  if (session) session.slipUnlockedUntil = Date.now() + SLIP_UNLOCK_TTL_MS;
  recordAuditEvent(req, 'SLIP_PIN_VERIFIED', 'auth', me.id);
  res.success({ unlocked: true }, 'PIN benar. Slip terbuka 15 menit.');
});
app.post('/api/payroll/slip-pin/change', (req, res) => {
  const { currentPin, newPin, password } = req.body || {};
  const me = db.findById('employees', req.user.id);
  if (!me || !me.slipPinHash) return res.error('PIN slip belum diatur.', 400);
  if (!validSlipPin(newPin)) return res.error('PIN baru harus 4-6 digit angka.', 400);
  if (!verifyPassword(password, me.passwordHash)) return res.error('Kata sandi tidak sesuai.', 401);
  if (!verifyPassword(String(currentPin), me.slipPinHash)) return res.error('PIN saat ini tidak sesuai.', 401);
  db.update('employees', me.id, { slipPinHash: hashPassword(String(newPin)) });
  recordAuditEvent(req, 'SLIP_PIN_CHANGED', 'auth', me.id);
  res.success(null, 'PIN slip diubah.');
});
app.post('/api/users/:id/slip-pin/reset', requireAuth, (req, res) => {
  if (req.user.role !== 'SUPERADMIN') return res.error('Forbidden', 403);
  const target = db.findById('employees', req.params.id);
  if (!target) return res.error('Pengguna tidak ditemukan.', 404);
  db.update('employees', target.id, { slipPinHash: null });
  recordAuditEvent(req, 'SLIP_PIN_RESET_BY_ADMIN', 'auth', target.id);
  res.success(null, 'PIN slip pengguna direset. Pengguna wajib membuat PIN baru saat membuka slip.');
});
app.get('/api/payroll/my-slip', (req, res) => {
  // Gerbang PIN (A8) — berjalan SEBELUM logika slip; tanpa kunci, data gaji
  // tidak pernah keluar, lewat jalur apa pun yang memanggil endpoint ini.
  const me = db.findById('employees', req.user.id);
  if (!me || !me.slipPinHash) return res.error('Slip gaji dilindungi PIN. Buat PIN slip Anda terlebih dahulu.', 403, { pinSetupRequired: true });
  if (!slipSessionUnlocked(req)) {
    if (slipPinLocked(req.user.id)) return res.error('Verifikasi PIN terkunci 15 menit karena terlalu banyak PIN salah.', 429);
    return res.error('Masukkan PIN slip gaji untuk melihat slip ini.', 403, { pinRequired: true });
  }
  const published = (db.find('payrolls') || [])
    .filter(p => p.status === 'PUBLISHED')
    .sort((a, b) => String(b.period).localeCompare(String(a.period)));
  const target = req.query.period
    ? published.find(p => p.period === req.query.period)
    : published[0];
  if (!target) {
    return res.error('Slip gaji belum diterbitkan untuk periode ini.', 404);
  }
  const item = (target.items || []).find(i => i.employeeId === req.user.id);
  if (!item) {
    return res.error('Slip gaji Anda tidak ditemukan pada periode ini.', 404);
  }
  res.success({
    period: target.period,
    publishedAt: target.publishedAt,
    publishedBy: target.publishedBy,
    slip: item,
    availablePeriods: published.map(p => p.period)
  });
});

// Slip gaji karyawan lain (HR/FINANCE/SUPERADMIN) — periode PUBLISHED saja.
app.get('/api/payroll/slip/:employeeId', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const published = (db.find('payrolls') || [])
    .filter(p => p.status === 'PUBLISHED')
    .sort((a, b) => String(b.period).localeCompare(String(a.period)));
  const target = req.query.period
    ? published.find(p => p.period === req.query.period)
    : published[0];
  if (!target) return res.error('Slip gaji belum diterbitkan untuk periode ini.', 404);
  const item = (target.items || []).find(i => String(i.employeeId) === String(req.params.employeeId));
  if (!item) return res.error('Slip gaji karyawan tidak ditemukan pada periode ini.', 404);
  recordDataExport(req, 'payroll-slip', { employeeId: req.params.employeeId, period: target.period });
  res.success({ period: target.period, publishedAt: target.publishedAt, publishedBy: target.publishedBy, slip: item, availablePeriods: published.map(p => p.period) });
});

// 2c. Slip gaji MASSAL satu berkas (HTML siap cetak/PDF) + kirim notifikasi slip ke karyawan.
// PDF dihasilkan lewat mekanisme cetak peramban dari satu dokumen HTML berisi semua slip
// periode terpublikasi — satu slip per halaman A4. Notifikasi memakai outbox yang sama
// dengan pengumuman: email + WhatsApp berisi pemberitahuan + nominal THP milik karyawan itu
// sendiri; slip lengkapnya dibuka karyawan di aplikasi (menu Slip Gaji Saya).
function rpFmt(n) {
  const v = Math.round(Number(n) || 0);
  return 'Rp ' + v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}
function escHtml(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function publishedRecordFor(period) {
  return (db.find('payrolls') || []).find(p => p.period === period && p.status === 'PUBLISHED') || null;
}

app.get('/api/payroll/payslips/print', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const period = req.query.period || jakartaParts().month;
  const record = publishedRecordFor(period);
  if (!record) return res.error(`Belum ada payroll terpublikasi untuk periode ${period}. Slip massal hanya dibuat dari payroll final.`, 400);
  const cfg = db.findOne('settings', s => s.id === 'company-profile') || {};
  const companyName = cfg.companyName || 'PT Xera Digital Nusantara';
  const logoOk = typeof cfg.companyLogo === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(cfg.companyLogo);
  const logoHtml = logoOk ? `<img src="${cfg.companyLogo}" alt="" style="height:48px; max-width:200px; object-fit:contain; margin-bottom:6px;">` : `<div class="brand">Xera HR</div>`;
  const addressHtml = cfg.companyAddress ? `<div class="company">${escHtml(cfg.companyAddress)}</div>` : '';
  const monthNames = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const [yy, mm] = String(period).split('-');
  const periodLabel = `${monthNames[Number(mm) - 1] || mm} ${yy}`;
  const slips = (record.items || []).map(item => {
    const earnings = [
      ['Gaji Pokok', item.baseSalary], ['Tunjangan Jabatan', item.posAllowance],
      ['Tunjangan Makan', item.mealAllowance], ['Tunjangan Transportasi', item.transportAllowance],
      ['Upah Lembur', item.overtimePay], ['Tunjangan Shift Malam', item.nightAllowance], ['THR', item.thr], ['Bonus', item.bonus]
    ].filter(r => Number(r[1]) > 0);
    const deductions = [
      ['Potongan Ketidakhadiran (Alfa)', item.alfaDeduction],
      ['BPJS Ketenagakerjaan (JHT + JP)', item.bpjsTK],
      ['BPJS Kesehatan', item.bpjsKes],
      ['PPh 21', item.pph21],
      ['Potongan Lainnya', item.deductionsOther]
    ].filter(r => Number(r[1]) > 0);
    const rowHtml = (rows, neg) => rows.map(r =>
      `<tr><td>${escHtml(r[0])}</td><td class="num">${neg ? '−' : ''}${rpFmt(r[1])}</td></tr>`).join('');
    return `<section class="slip">
      <header>
        ${logoHtml}
        <div class="company">${escHtml(companyName)}</div>
        ${addressHtml}
        <h1>SLIP GAJI KARYAWAN</h1>
        <div class="period">Periode: ${escHtml(periodLabel)}</div>
      </header>
      <table class="ident">
        <tr><td>Nama</td><td><strong>${escHtml(item.name)}</strong></td><td>ID Karyawan</td><td>${escHtml(item.nik)}</td></tr>
        <tr><td>Jabatan</td><td>${escHtml(item.roleTitle)}</td><td>Departemen</td><td>${escHtml(item.department)}</td></tr>
        <tr><td>Bank</td><td>${escHtml(item.bankName || '-')}</td><td>No. Rekening</td><td>${escHtml(item.bankAccountNumber || '-')}</td></tr>
      </table>
      <h2>Pendapatan</h2>
      <table class="money">${rowHtml(earnings, false)}
        <tr class="total"><td>Total Pendapatan (Bruto)</td><td class="num">${rpFmt(item.grossSalary)}</td></tr>
      </table>
      <h2>Potongan</h2>
      <table class="money">${rowHtml(deductions, true)}
        <tr class="total"><td>Total Potongan</td><td class="num">−${rpFmt(item.totalDeductions)}</td></tr>
      </table>
      <div class="thp"><span>TAKE HOME PAY</span><strong>${rpFmt(item.takeHomePay)}</strong></div>
      <footer>Slip ini diterbitkan secara elektronik oleh ${escHtml(companyName)} melalui Xera HR dan sah tanpa tanda tangan basah.</footer>
    </section>`;
  }).join('\n');
  const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8"><title>Slip Gaji Massal ${escHtml(period)}</title>
<style>
  body { font-family: 'Segoe UI', Arial, sans-serif; color: #1f2430; margin: 0; }
  .toolbar { padding: 12px 16px; background: #29246C; color: #fff; display: flex; gap: 12px; align-items: center; }
  .toolbar button { background: #F15B4B; color: #fff; border: 0; border-radius: 8px; padding: 8px 14px; cursor: pointer; font-weight: 600; }
  .slip { max-width: 760px; margin: 24px auto; padding: 28px 32px; border: 1px solid #e2e4ea; border-radius: 12px; page-break-after: always; }
  .brand { font-weight: 800; color: #29246C; letter-spacing: .5px; }
  .company { font-size: 13px; color: #5a6070; }
  h1 { font-size: 19px; margin: 10px 0 2px; }
  .period { font-size: 13px; color: #5a6070; margin-bottom: 14px; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .6px; color: #29246C; margin: 18px 0 6px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  table.ident td { padding: 3px 6px; }
  table.ident td:nth-child(odd) { color: #5a6070; width: 110px; }
  table.money td { padding: 5px 6px; border-bottom: 1px dashed #e2e4ea; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  tr.total td { font-weight: 700; border-top: 2px solid #29246C; border-bottom: none; }
  .thp { margin-top: 18px; background: #eef7f4; border: 1px solid #009487; border-radius: 10px; padding: 12px 16px; display: flex; justify-content: space-between; align-items: center; }
  .thp strong { font-size: 18px; color: #0b6e63; }
  footer { margin-top: 16px; font-size: 11px; color: #8a90a0; }
  @media print { .toolbar { display: none; } .slip { border: none; margin: 0 auto; } @page { size: A4; margin: 14mm; } }
</style></head><body>
<div class="toolbar"><strong>${(record.items || []).length} slip gaji — periode ${escHtml(periodLabel)}</strong>
<button onclick="window.print()">Cetak / Simpan sebagai PDF</button></div>
${slips}
</body></html>`;
  recordAuditEvent(req, 'PRINT_PAYSLIPS_BULK', 'payroll', period, { count: (record.items || []).length });
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});

app.post('/api/payroll/payslips/notify', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const period = (req.body && req.body.period) || jakartaParts().month;
  const record = publishedRecordFor(period);
  if (!record) return res.error(`Belum ada payroll terpublikasi untuk periode ${period}. Notifikasi slip hanya dikirim dari payroll final.`, 400);
  const employees = db.find('employees') || [];
  const byId = new Map(employees.map(e => [e.id, e]));
  const outbox = db.find('notification_outbox') || [];
  let queuedEmail = 0, queuedWa = 0, alreadyQueued = 0, noContact = 0;
  for (const item of record.items || []) {
    const emp = byId.get(item.employeeId) || {};
    const refId = `${period}:${item.employeeId}`;
    const dup = outbox.some(o => o.refType === 'payslip' && o.refId === refId && (o.status === 'PENDING' || o.status === 'SENT' || o.status === 'NOT_CONFIGURED'));
    if (dup) { alreadyQueued++; continue; }
    const subject = `Slip Gaji Periode ${period} Telah Terbit`;
    const body = `Halo ${item.name}, slip gaji Anda untuk periode ${period} telah diterbitkan.\nTake Home Pay: ${rpFmt(item.takeHomePay)}\nBuka aplikasi Xera HR, menu "Slip Gaji Saya", untuk melihat rincian dan mengunduh slip Anda.\n\n— HR / Finance (Xera HR)`;
    let any = false;
    if (emp.email) { enqueueOutbox('EMAIL', emp.email, subject, body, 'payslip', refId); queuedEmail++; any = true; }
    if (validWaNumber(emp.phone)) { enqueueOutbox('WHATSAPP', normalizeWaNumber(emp.phone), subject, `*${subject}*\n${body}`, 'payslip', refId); queuedWa++; any = true; }
    if (!any) noContact++;
  }
  dispatchOutbox();
  recordAuditEvent(req, 'NOTIFY_PAYSLIPS', 'payroll', period, { queuedEmail, queuedWa, alreadyQueued, noContact });
  res.success({ period, employees: (record.items || []).length, queuedEmail, queuedWa, alreadyQueued, noContact },
    `Notifikasi slip periode ${period}: ${queuedEmail} email dan ${queuedWa} WhatsApp masuk antrean kirim.`);
});

// 3. Save & Publish Payroll (Broadcast to Employees)
app.post('/api/payroll/publish', requireRoles('FINANCE', 'SUPERADMIN'), (req, res) => {
  const { period, items } = req.body;
  if (!period || !Array.isArray(items)) {
    return res.error('Data payroll dan periode wajib disertakan', 400);
  }
  // Sequential lifecycle: publishing an existing record is only valid from APPROVED.
  const existingRecord = payrollRecordFor(period);
  if (existingRecord) {
    const st = existingRecord.status || 'PUBLISHED';
    if (st === 'LOCKED') return res.error(payrollLockedError(period), 403);
    if (st !== 'APPROVED') {
      return res.error(`Periode ${period} berstatus ${st}. Terbitkan hanya dari status APPROVED via Payroll Control.`, 400);
    }
  }

  const publishedItems = items.map(i => ({ ...i, status: 'TERKIRIM' }));
  const record = {
    period,
    publishedAt: new Date().toISOString(),
    publishedBy: 'Finance & HR XeraHR',
    status: 'PUBLISHED',
    totalEmployees: publishedItems.length,
    totalTHP: publishedItems.reduce((sum, i) => sum + (i.takeHomePay || 0), 0),
    items: publishedItems
  };

  const publishedList = db.find('payrolls') || [];
  const existing = publishedList.find(p => p.period === period);
  if (existing) {
    db.update('payrolls', existing.id, record);
  } else {
    db.insert('payrolls', record);
  }

  // Potongan kasbon (28 Okt 2026): tandai APPLIED HANYA untuk deduction yang
  // benar-benar termuat di slip terbit ini (cashAdvanceDeductionIds di item
  // karyawan itu). Deduction PENDING yang tidak termuat (generate basi)
  // tetap PENDING dan akan muncul di generate berikutnya untuk periode yang
  // sama — tidak pernah hilang diam-diam, dan tidak pernah terpotong di
  // periode lain karena kalkulasi payroll hanya memuat periode yang sama.
  for (const item of publishedItems) {
    const ids = Array.isArray(item.cashAdvanceDeductionIds) ? item.cashAdvanceDeductionIds : [];
    for (const dedId of ids) {
      const ded = db.findById('cash_advance_deductions', dedId);
      if (ded && ded.period === period && ded.status === 'PENDING') {
        db.update('cash_advance_deductions', dedId, { status: 'APPLIED', appliedAt: new Date().toISOString() });
        const adv = db.findById('cash_advances', ded.advanceId);
        if (adv) {
          const appliedTotal = (db.find('cash_advance_deductions') || []).filter(d => d.advanceId === adv.id && d.status === 'APPLIED').reduce((s, d) => s + (Number(d.amount) || 0), 0);
          const settledTotal = (db.find('cash_advance_settlements') || []).filter(s => s.advanceId === adv.id).reduce((s, x) => s + (Number(x.expenseAmount) || 0), 0);
          const returnedTotal = (db.find('cash_advance_payments') || []).filter(p => p.advanceId === adv.id && p.type === 'RETURN').reduce((s, x) => s + (Number(x.amount) || 0), 0)
            + (db.find('cash_advance_settlements') || []).filter(s => s.advanceId === adv.id).reduce((s, x) => s + (Number(x.returnedAmount) || 0), 0);
          const disbursedTotal = (db.find('cash_advance_payments') || []).filter(p => p.advanceId === adv.id && p.type === 'DISBURSEMENT').reduce((s, x) => s + (Number(x.amount) || 0), 0);
          if (disbursedTotal > 0 && disbursedTotal - settledTotal - returnedTotal - appliedTotal === 0) {
            db.update('cash_advances', adv.id, { status: 'SETTLED' });
          }
        }
      }
    }
  }

  // Potongan Simpan Pinjam (28 Okt 2026): pola yang sama seperti kasbon.
  // Cicilan pinjaman: tandai APPLIED hanya deduction yang benar-benar
  // termuat di slip terbit ini; perbarui sisa pinjaman (PAID bila lunas).
  // Simpanan bulanan: item terbit memuat snapshot nominal bulanan; saat
  // publish, buat SATU record APPLIED per karyawan per periode (bila belum
  // ada) dan kreditkan saldo lewat transaksi DEPOSIT_MONTHLY — generate
  // ulang atau publish ulang periode yang sama tidak mengkredit dua kali,
  // karena record APPLIED yang sudah ada dilewati.
  for (const item of publishedItems) {
    const loanIds = Array.isArray(item.savingsLoanDeductionIds) ? item.savingsLoanDeductionIds : [];
    for (const dedId of loanIds) {
      const ded = db.findById('savings_loan_deductions', dedId);
      if (ded && ded.period === period && ded.status === 'PENDING') {
        db.update('savings_loan_deductions', dedId, { status: 'APPLIED', appliedAt: new Date().toISOString() });
        const loan = db.findById('savings_loans', ded.loanId);
        if (loan) {
          const paid = (db.find('savings_loan_deductions', d => d.loanId === loan.id && d.status === 'APPLIED') || [])
            .reduce((sm, d) => sm + Number(d.amount || 0), 0);
          const remaining = Math.max(0, Number(loan.amountDisbursed || 0) - paid);
          db.update('savings_loans', loan.id, { status: remaining === 0 && Number(loan.amountDisbursed || 0) > 0 ? 'PAID' : loan.status });
        }
      }
    }
    const monthlyAmt = Number(item.savingsMonthlyAmount || 0);
    if (monthlyAmt > 0) {
      const existingSv = (db.find('savings_deductions') || []).find(d => d.employeeId === item.employeeId && d.period === period && d.status === 'APPLIED');
      if (!existingSv) {
        const acc = (db.find('savings_accounts') || []).find(a => a.employeeId === item.employeeId);
        db.insert('savings_deductions', { accountId: acc ? acc.id : null, employeeId: item.employeeId, period, amount: monthlyAmt, status: 'APPLIED', appliedAt: new Date().toISOString() });
        if (acc) svTx(acc, item.employeeId, 'DEPOSIT_MONTHLY', monthlyAmt, `Simpanan bulanan periode ${period} (payroll terbit)`, period);
      }
    }
  }

  // Notifikasi Pengumuman Resmi
  db.insert('announcements', {
    title: `Penerbitan Slip Gaji & Transfer Payroll Periode ${period}`,
    content: `Proses penggajian seluruh karyawan untuk periode ${period} telah selesai diproses dan disetujui. Potongan ketidakhadiran (alfa Rp 30.000/hari, izin/sakit bebas potong), iuran BPJS, dan PPh 21 TER telah diaplikasikan. Dana gaji telah ditransfer ke rekening bank masing-masing.`,
    category: 'Finance',
    author: 'Finance & Tax Division',
    publishedAt: jakartaParts().date,
    isPinned: true
  });

  recordAuditEvent(req, 'PUBLISH', 'payroll', period, { count: publishedItems.length });
  res.success(record, `Payroll periode ${period} berhasil disimpan dan slip gaji resmi telah dikirimkan ke ${publishedItems.length} karyawan.`);
});

// 4. Koreksi & Penyesuaian Gaji per Karyawan (Single Adjustment)
app.post('/api/payroll/adjust', requireRoles('FINANCE', 'HR', 'SUPERADMIN'), (req, res) => {
  const { period, employeeId, thr, bonus, overtimePay, absentCount, deductionsOther, notes } = req.body;
  if (!period || !employeeId) {
    return res.error('Periode dan ID karyawan wajib disertakan', 400);
  }
  const lockedErr = payrollLockedError(period);
  if (lockedErr) return res.error(lockedErr, 403);

  let list = db.find('payroll_adjustments') || [];
  const existingIdx = list.findIndex(a => a.period === period && a.employeeId === employeeId);
  const record = {
    period,
    employeeId,
    thr: Number(thr) || 0,
    bonus: Number(bonus) || 0,
    overtimePay: Number(overtimePay) || 0,
    absentCount: (absentCount !== undefined && absentCount !== null && absentCount !== '') ? Number(absentCount) : undefined,
    deductionsOther: Number(deductionsOther) || 0,
    notes: notes || '',
    updatedAt: new Date().toISOString()
  };

  if (existingIdx >= 0) {
    db.update('payroll_adjustments', list[existingIdx].id, record);
  } else {
    db.insert('payroll_adjustments', record);
  }

  const emp = db.findById('employees', employeeId);
  const updatedCalc = computeEmployeePayrollRecord(emp, period);
  recordAuditEvent(req, 'ADJUST', 'payroll', `${period}:${employeeId}`, { fields: Object.keys(req.body) });
  res.success(updatedCalc, `Perbaikan & penyesuaian gaji untuk ${emp.name} berhasil disimpan.`);
});

// 5. Input THR / Event Massal ke Semua Karyawan
app.post('/api/payroll/apply-thr', requireRoles('FINANCE', 'HR', 'SUPERADMIN'), (req, res) => {
  const { period, thrType, fixedAmount, percentage, eventName } = req.body;
  if (!period) return res.error('Periode wajib disertakan', 400);
  const lockedErr = payrollLockedError(period);
  if (lockedErr) return res.error(lockedErr, 403);

  const employees = db.find('employees');
  const list = db.find('payroll_adjustments') || [];
  const eventDesc = eventName || 'Tunjangan Hari Raya (THR)';

  employees.forEach(emp => {
    let thrAmount = 0;
    const base = Number(emp.salary) || 6000000;
    if (thrType === 'fixed_amount') {
      thrAmount = Number(fixedAmount) || 0;
    } else if (thrType === 'percentage') {
      thrAmount = Math.round(base * ((Number(percentage) || 100) / 100));
    } else {
      // Default: 1x Basic Salary (100% Gaji Pokok Penuh)
      thrAmount = base;
    }

    const existingIdx = list.findIndex(a => a.period === period && a.employeeId === emp.id);
    const existing = existingIdx >= 0 ? list[existingIdx] : {};
    const record = {
      ...existing,
      period,
      employeeId: emp.id,
      thr: thrAmount,
      notes: eventDesc,
      updatedAt: new Date().toISOString()
    };

    if (existingIdx >= 0) {
      db.update('payroll_adjustments', list[existingIdx].id, record);
    } else {
      db.insert('payroll_adjustments', record);
    }
  });

  recordAuditEvent(req, 'APPLY_THR', 'payroll', period, { count: employees.length, eventDesc });
  res.success({ count: employees.length }, `THR / Event "${eventDesc}" berhasil diterapkan serentak untuk ${employees.length} karyawan!`);
});

// 6. Reset Penyesuaian ke Data Murni Absensi
// ==================== PAYROLL CONTROL: period lifecycle ====================
// DRAFT -> IN_REVIEW -> APPROVED -> PUBLISHED -> LOCKED (sequential only).
// A LOCKED period rejects every payroll write for that period.
const PAYROLL_NEXT = { DRAFT: 'IN_REVIEW', IN_REVIEW: 'APPROVED', APPROVED: 'PUBLISHED', PUBLISHED: 'LOCKED', LOCKED: null };
const PAYROLL_TRANSITION_ROLES = {
  'DRAFT>IN_REVIEW': ['FINANCE', 'HR', 'SUPERADMIN'],
  'IN_REVIEW>APPROVED': ['HR', 'SUPERADMIN'],
  'APPROVED>PUBLISHED': ['FINANCE', 'SUPERADMIN'],
  'PUBLISHED>LOCKED': ['FINANCE', 'SUPERADMIN']
};
function payrollRecordFor(period) {
  return db.findOne('payrolls', p => p.period === period) || null;
}
function payrollStatusOf(period) {
  const rec = payrollRecordFor(period);
  return rec ? (rec.status || 'PUBLISHED') : null;
}
function payrollLockedError(period) {
  return payrollStatusOf(period) === 'LOCKED' ? `Periode payroll ${period} sudah LOCKED dan tidak dapat diubah.` : null;
}

const payrollControlRead = requireRoles('FINANCE', 'HR', 'SUPERADMIN');
app.get('/api/payroll/periods', payrollControlRead, (req, res) => {
  const list = db.find('payrolls')
    .map(p => ({ id: p.id, period: p.period, status: p.status || 'PUBLISHED', totalEmployees: p.totalEmployees, totalTHP: p.totalTHP, publishedAt: p.publishedAt || null, updatedAt: p.updatedAt }));
  list.sort((a, b) => String(b.period).localeCompare(String(a.period)));
  res.success(list);
});
app.post('/api/payroll/periods', requireRoles('FINANCE', 'SUPERADMIN'), (req, res) => {
  const { period } = req.body;
  if (!period || !/^\d{4}-\d{2}$/.test(period)) return res.error('Periode tidak valid (format YYYY-MM).', 400);
  if (payrollRecordFor(period)) return res.error('Periode ini sudah ada.', 400);
  const rec = db.insert('payrolls', { period, status: 'DRAFT', totalEmployees: 0, totalTHP: 0, items: [] });
  recordAuditEvent(req, 'CREATE', 'payroll_period', period);
  res.success(rec, `Periode ${period} dibuat dengan status DRAFT.`);
});
app.post('/api/payroll/periods/:period/transition', (req, res) => {
  const { period } = req.params;
  const { to } = req.body;
  const rec = payrollRecordFor(period);
  if (!rec) return res.error('Periode tidak ditemukan.', 404);
  const from = rec.status || 'PUBLISHED';
  if (PAYROLL_NEXT[from] !== to) {
    return res.error(`Transisi ${from} → ${to || '?'} tidak diizinkan. Urutan: DRAFT → IN_REVIEW → APPROVED → PUBLISHED → LOCKED.`, 400);
  }
  const gate = PAYROLL_TRANSITION_ROLES[`${from}>${to}`] || [];
  if (!req.user || !gate.includes(req.user.role)) {
    return res.error('Role Anda tidak berwenang untuk transisi ini.', 403);
  }
  const updated = db.update('payrolls', rec.id, { status: to });
  recordAuditEvent(req, 'TRANSITION', 'payroll_period', period, { from, to });
  res.success(updated, `Periode ${period}: ${from} → ${to}.`);
});

app.post('/api/payroll/reset', requireRoles('FINANCE', 'SUPERADMIN'), (req, res) => {
  const { period } = req.body;
  const lockedErr = period && payrollLockedError(period);
  if (lockedErr) return res.error(lockedErr, 403);
  const list = db.find('payroll_adjustments') || [];
  const toDelete = list.filter(a => a.period === period);
  toDelete.forEach(a => db.delete('payroll_adjustments', a.id));
  recordAuditEvent(req, 'RESET', 'payroll', period);
  res.success(null, `Seluruh penyesuaian periode ${period} berhasil di-reset kembali ke data absensi awal.`);
});

// 7. Export CSV Bank & Finance Transfer Format
app.get('/api/export/payroll-bank', requireRoles('FINANCE', 'SUPERADMIN'), (req, res) => {
  const { period } = req.query;
  const targetPeriod = period || jakartaParts().month;
  const employees = db.find('employees');
  const items = employees.map(emp => computeEmployeePayrollRecord(emp, targetPeriod));

  const fields = [
    { label: 'Nomor Rekening', key: 'bankAccountNumber' },
    { label: 'Nama Pemilik Rekening', key: 'bankAccountHolder' },
    { label: 'Nama Bank', key: 'bankName' },
    { label: 'Nominal Transfer (THP IDR)', key: 'takeHomePay' },
    { label: 'Keterangan Transfer', getter: r => `Payroll ${targetPeriod} XeraHR - ${r.nik}` },
    { label: 'NIK', key: 'nik' },
    { label: 'Nama Karyawan', key: 'name' },
    { label: 'Departemen', key: 'department' },
    { label: 'Gaji Pokok', key: 'baseSalary' },
    { label: 'THR / Event', key: 'thr' },
    { label: 'Bonus / Lembur', getter: r => r.bonus + r.overtimePay },
    { label: 'Hari Hadir', key: 'presentCount' },
    { label: 'Hari Izin/Sakit (Bebas Potong)', key: 'leaveCount' },
    { label: 'Hari Alfa', key: 'absentCount' },
    { label: 'Potongan Alfa (Rp 30.000/hari)', key: 'alfaDeduction' },
    { label: 'Potongan BPJS & Pajak', getter: r => r.bpjsTK + r.bpjsKes + r.pph21 },
    { label: 'Total Pemotongan', key: 'totalDeductions' },
    { label: 'Gaji Bersih Diterima', key: 'takeHomePay' },
    { label: 'Catatan Penyesuaian', key: 'notes' }
  ];

  recordAuditEvent(req, 'EXPORT', 'export', 'payroll-bank', { period: targetPeriod, rowCount: items.length });
  recordDataExport(req, 'payroll-bank', { period: targetPeriod, rowCount: items.length });

  const csv = toCSV(items, fields);
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="transfer-payroll-bank-${targetPeriod}.csv"`
  });
  res.end(csv);
});


// ==================== EXECUTIVE & CONSOLIDATED REPORT ====================
app.get('/api/reports/executive', requireRoles('MANAGER', 'HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const employees = db.find('employees');
  const attendance = db.find('attendance');
  const requests = db.find('requests');
  const assets = db.find('assets');
  const movements = db.find('asset_movements');
  const announcements = db.find('announcements');
  const letters = db.find('letters');

  const totalHeadcount = employees.length;
  const deptBreakdown = {};
  employees.forEach(e => {
    deptBreakdown[e.department] = (deptBreakdown[e.department] || 0) + 1;
  });

  const totalMonthlyPayroll = employees.reduce((sum, e) => sum + (e.salary || 0), 0);
  const avgSalary = totalHeadcount > 0 ? Math.round(totalMonthlyPayroll / totalHeadcount) : 0;

  const today = jakartaParts().date;
  const presentToday = attendance.filter(a => a.date === today).length;
  const attendanceRateToday = totalHeadcount > 0 ? Math.round((presentToday / totalHeadcount) * 100) : 0;

  const pendingApprovals = requests.filter(r => r.overallStatus === 'PENDING').length;
  const approvedTotal = requests.filter(r => r.overallStatus === 'APPROVED').length;
  const rejectedTotal = requests.filter(r => r.overallStatus === 'REJECTED').length;

  const totalAssetsCount = assets.length;
  const inUseAssets = assets.filter(a => a.status === 'IN_USE').length;
  const totalMovements = movements.length;

  res.success({
    companyName: 'PT Xera Digital Nusantara',
    generatedDate: new Date().toISOString(),
    metrics: {
      headcount: {
        total: totalHeadcount,
        departments: deptBreakdown
      },
      payroll: {
        totalMonthly: totalMonthlyPayroll,
        averageSalary: avgSalary,
        currency: 'IDR'
      },
      attendance: {
        presentToday,
        rateToday: `${attendanceRateToday}%`
      },
      approvals: {
        pending: pendingApprovals,
        approved: approvedTotal,
        rejected: rejectedTotal,
        totalRequests: requests.length
      },
      assets: {
        total: totalAssetsCount,
        inUse: inUseAssets,
        utilizationRate: totalAssetsCount > 0 ? `${Math.round((inUseAssets / totalAssetsCount) * 100)}%` : '0%',
        totalMovements
      },
      letters: {
        totalIssued: letters.length
      }
    }
  });
});

// ==================== ASSET MOVEMENTS & BAST ====================
app.get('/api/assets/movements', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const movements = db.find('asset_movements');
  res.success(movements);
});

app.post('/api/assets/movements', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const { date, type, itemName, brand, quantity, unit, recipientId, recipientName, department, purpose, notes, documentProof } = req.body;
  if (!itemName || !quantity || !recipientName) {
    return res.error('Nama barang, jumlah, dan penerima wajib diisi', 400);
  }

  const count = db.find('asset_movements').length + 1;
  const bastNumber = `BAST/XHR/${new Date().getFullYear()}/${String(new Date().getMonth() + 1).padStart(2, '0')}/${String(count).padStart(3, '0')}`;

  const created = db.insert('asset_movements', {
    date: date || jakartaParts().date,
    type: type || 'OUT',
    itemName,
    brand: brand || 'Standard',
    quantity: Number(quantity) || 1,
    unit: unit || 'Unit',
    recipientId: recipientId || null,
    recipientName,
    department: department || 'Umum',
    purpose: purpose || 'Operasional Perusahaan',
    bastNumber,
    status: 'COMPLETED',
    signedBy: recipientName,
    notes: notes || '-',
    documentProof: documentProof || null
  });

  recordAuditEvent(req, 'CREATE', 'asset_movement', created.id, { itemName, recipientId });
  res.success(created, 'Laporan mutasi barang dan BAST serah terima berhasil dibuat.');
});

app.delete('/api/assets/movements/:id', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const ok = db.delete('asset_movements', req.params.id);
  if (!ok) return res.error('Log mutasi tidak ditemukan', 404);
  res.success(null, 'Log mutasi berhasil dihapus.');
});

app.post('/api/assets/movements/:id/sign', requireRoles('HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const { signature, documentProof } = req.body;
  const updated = db.update('asset_movements', req.params.id, {
    signedAt: new Date().toISOString(),
    signature: signature || null,
    documentProof: documentProof || null,
    status: 'VERIFIED'
  });
  if (!updated) return res.error('Log mutasi tidak ditemukan', 404);
  res.success(updated, 'Tanda tangan dan bukti serah terima berhasil diunggah.');
});

// ==================== RECRUITMENT & OFFBOARDING ====================
// ===== Master Jabatan (Positions) =====
function ensurePosition(name) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  const existing = db.findOne('positions', p => p.name.toLowerCase() === clean.toLowerCase());
  if (existing) return existing;
  return db.insert('positions', { name: clean, isActive: true });
}
function seedPositions() {
  if (db.find('positions').length) return;
  const names = new Set();
  db.find('employees').forEach(e => { if (e.roleTitle) names.add(String(e.roleTitle).trim()); });
  db.find('recruitment').forEach(r => { if (r.position) names.add(String(r.position).trim()); });
  ['Staff', 'Supervisor', 'Manager', 'HR Officer', 'Finance Staff', 'Field Collection'].forEach(n => names.add(n));
  names.forEach(name => { if (name) db.insert('positions', { name, isActive: true }); });
}
const positionRoles = requireRoles('HR', 'SUPERADMIN');
app.get('/api/positions', (req, res) => res.success(db.find('positions').slice().sort((a, b) => a.name.localeCompare(b.name))));
app.post('/api/positions', positionRoles, (req, res) => {
  const name = String((req.body && req.body.name) || '').trim();
  if (!name) return res.error('Nama jabatan wajib diisi', 400);
  const existing = db.findOne('positions', p => p.name.toLowerCase() === name.toLowerCase());
  if (existing) return res.success(existing, 'Jabatan sudah ada di daftar');
  const created = db.insert('positions', { name, isActive: true });
  recordAuditEvent(req, 'CREATE', 'position', created.id, { name });
  res.success(created, 'Jabatan ditambahkan');
});
app.patch('/api/positions/:id', positionRoles, (req, res) => {
  const updates = {};
  if (typeof req.body.name === 'string' && req.body.name.trim()) updates.name = req.body.name.trim();
  if (typeof req.body.isActive === 'boolean') updates.isActive = req.body.isActive;
  const updated = db.update('positions', req.params.id, updates);
  if (!updated) return res.error('Jabatan tidak ditemukan', 404);
  res.success(updated, 'Jabatan diperbarui');
});
app.delete('/api/positions/:id', positionRoles, (req, res) => {
  const found = db.findById('positions', req.params.id);
  if (!found) return res.error('Jabatan tidak ditemukan', 404);
  if (!db.delete('positions', req.params.id)) return res.error('Gagal menghapus jabatan', 500);
  recordAuditEvent(req, 'DELETE', 'position', req.params.id, { name: found.name });
  res.success(null, 'Jabatan dihapus');
});

const recruitmentRoles = requireRoles('HR', 'SUPERADMIN');
app.get('/api/recruitment', recruitmentRoles, (req, res) => res.success(db.find('recruitment')));
app.post('/api/recruitment', recruitmentRoles, (req, res) => {
  const { name, email, phone, position, stage, interviewDate, notes } = req.body;
  if (!name || !email || !position) return res.error('Nama, email, dan posisi wajib diisi', 400);
  const created = db.insert('recruitment', { name, email, phone: phone || '', position, stage: stage || 'APPLIED', interviewDate: interviewDate || null, notes: notes || '', ownerId: req.user.id });
  recordAuditEvent(req, 'CREATE', 'recruitment', created.id, { position, stage: created.stage });
  ensurePosition(position);
  res.success(created, 'Kandidat berhasil ditambahkan');
});
app.post('/api/recruitment/import', recruitmentRoles, (req, res) => {
  const rows = Array.isArray(req.body && req.body.rows) ? req.body.rows : [];
  const STAGES = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED'];
  const existing = new Set(db.find('recruitment').map(r => String(r.email || '').toLowerCase()));
  const seen = new Set(); const errors = []; let imported = 0;
  rows.slice(0, 500).forEach((row, i) => {
    const name = String((row && row.name) || '').trim();
    const email = String((row && row.email) || '').trim();
    const position = String((row && row.position) || '').trim();
    if (!name || !email || !position) { errors.push(`Baris ${i + 1}: nama, email, dan posisi wajib diisi`); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { errors.push(`Baris ${i + 1}: format email tidak valid (${email})`); return; }
    const key = email.toLowerCase();
    if (existing.has(key) || seen.has(key)) { errors.push(`Baris ${i + 1}: email duplikat dilewati (${email})`); return; }
    seen.add(key);
    const stageRaw = String(row.stage || '').toUpperCase();
    const stage = STAGES.includes(stageRaw) ? stageRaw : 'APPLIED';
    db.insert('recruitment', { name, email, phone: String(row.phone || '').trim(), position, stage, interviewDate: row.interviewDate || null, notes: String(row.notes || '').trim(), ownerId: req.user.id });
    ensurePosition(position);
    imported++;
  });
  recordAuditEvent(req, 'IMPORT', 'recruitment', '', { imported, total: rows.length, errorCount: errors.length });
  res.success({ imported, skipped: errors.length, total: rows.length, errors: errors.slice(0, 10) }, `Impor selesai: ${imported} kandidat masuk, ${errors.length} dilewati.`);
});
app.patch('/api/recruitment/:id', recruitmentRoles, (req, res) => {
  const allowed = ['stage', 'interviewDate', 'notes', 'position'];
  const updates = Object.fromEntries(Object.entries(req.body).filter(([key]) => allowed.includes(key)));
  const updated = db.update('recruitment', req.params.id, updates);
  if (!updated) return res.error('Kandidat tidak ditemukan', 404);
  recordAuditEvent(req, 'UPDATE', 'recruitment', req.params.id, { fields: Object.keys(updates) });
  res.success(updated, 'Kandidat berhasil diperbarui');
});
// Undangan interview via email (perintah user 29 Okt 2026: fitur ini sebelumnya
// TIDAK ada; format email disetujui user dari draf yang ditampilkan di chat,
// mengikuti standar profesional yang sama dengan undangan psikotes: teks
// terstruktur + HTML kepala navy + rincian jadwal). Mengirim undangan ikut
// menyimpan tanggal ke interviewDate kandidat + jejak lastInterviewInvite;
// tahap kandidat TIDAK diubah otomatis (HR memajukan tahap lewat tombol
// pipeline yang sudah ada).
app.post('/api/recruitment/:id/interview-invite', recruitmentRoles, (req, res) => {
  const candidate = db.findById('recruitment', req.params.id);
  if (!candidate) return res.error('Kandidat tidak ditemukan', 404);
  if (!candidate.email) return res.error('Email kandidat kosong, undangan tidak dapat dikirim.', 400);
  const body = req.body || {};
  const date = String(body.date || '').trim();
  const time = String(body.time || '').trim();
  const location = String(body.location || '').trim().slice(0, 500);
  const mode = String(body.mode || '').toUpperCase() === 'ONLINE' || /^https?:\/\//i.test(location) ? 'ONLINE' : 'OFFLINE';
  const interviewer = String(body.interviewer || '').trim().slice(0, 120);
  const note = String(body.note || '').trim().slice(0, 500);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.error('Tanggal interview wajib diisi.', 400);
  if (!/^\d{2}:\d{2}$/.test(time)) return res.error('Jam interview wajib diisi.', 400);
  if (!location) return res.error(mode === 'ONLINE' ? 'Tautan meeting wajib diisi.' : 'Tempat interview wajib diisi (alamat lokasi).', 400);
  const dateLong = new Date(date + 'T00:00:00+07:00').toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' });
  if (dateLong === 'Invalid Date') return res.error('Tanggal interview tidak valid.', 400);
  const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const position = String(candidate.position || '').trim();
  const subject = position ? `Undangan Interview untuk Posisi ${position} | Xera HR` : 'Undangan Interview | Xera HR';
  const detailRows = [
    ['Hari/Tanggal', dateLong],
    ['Waktu', `${time} WIB`],
    [mode === 'ONLINE' ? 'Tautan meeting' : 'Tempat', location],
    ...(interviewer ? [['Bertemu dengan', interviewer]] : [])
  ];
  const textBody = [
    `Yth. Bapak/Ibu ${candidate.name},`,
    '',
    position
      ? `Terima kasih atas lamaran Anda untuk posisi ${position}. Berdasarkan hasil seleksi administrasi, kami mengundang Anda untuk mengikuti interview pada:`
      : 'Terima kasih atas lamaran Anda. Berdasarkan hasil seleksi administrasi, kami mengundang Anda untuk mengikuti interview pada:',
    '',
    ...detailRows.map(([k, v]) => `${k}: ${v}`),
    '',
    'Mohon membawa dokumen berikut:',
    '- CV terbaru',
    '- Fotokopi KTP',
    '- Fotokopi ijazah dan transkrip nilai',
    ...(note ? ['', `Catatan: ${note}`] : []),
    '',
    'Mohon konfirmasi kehadiran Anda dengan membalas email ini. Bila jadwal di atas berhalangan, sampaikan usulan jadwal alternatif Anda.',
    '',
    'Email ini dikirim otomatis oleh sistem Xera HR. Apabila Anda merasa tidak pernah melamar posisi ini, abaikan email ini.',
    '',
    'Hormat kami,',
    'Tim Rekrutmen',
    'Xera HR',
    'https://recruitment.xerahris.cloud'
  ].join('\n');
  const htmlBody = [
    '<div style="margin:0; padding:24px 12px; background:#f1f5f9; font-family:Arial, Helvetica, sans-serif; color:#0f172a;">',
    '<div style="max-width:600px; margin:0 auto; background:#ffffff; border-radius:12px; overflow:hidden; border:1px solid #e2e8f0;">',
    '<div style="background:#29246C; padding:20px 28px;"><span style="color:#ffffff; font-size:20px; font-weight:bold;">Xera HR</span><span style="color:#c7d2fe; font-size:13px; display:block; margin-top:2px;">Undangan Interview Kandidat</span></div>',
    '<div style="padding:28px;">',
    `<p style="margin:0 0 14px; font-size:15px;">Yth. Bapak/Ibu <b>${escHtml(candidate.name)}</b>,</p>`,
    `<p style="margin:0 0 14px; font-size:15px; line-height:1.6;">Terima kasih atas lamaran Anda${position ? ` untuk posisi <b>${escHtml(position)}</b>` : ''}. Berdasarkan hasil seleksi administrasi, kami mengundang Anda untuk mengikuti interview pada:</p>`,
    `<div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:9px; padding:16px 18px; margin:0 0 16px;"><table style="border-collapse:collapse; font-size:14px; line-height:1.7;">${detailRows.map(([k, v]) => `<tr><td style="padding-right:16px; color:#475569; vertical-align:top;">${escHtml(k)}</td><td style="font-weight:bold;">${k === 'Tautan meeting' ? `<a href="${escHtml(v)}" style="color:#0171BF; word-break:break-all;">${escHtml(v)}</a>` : escHtml(v)}</td></tr>`).join('')}</table></div>`,
    '<p style="margin:0 0 6px; font-size:14px; font-weight:bold;">Mohon membawa dokumen berikut:</p>',
    '<ul style="margin:0 0 14px; padding-left:20px; font-size:14px; line-height:1.6;"><li>CV terbaru</li><li>Fotokopi KTP</li><li>Fotokopi ijazah dan transkrip nilai</li></ul>',
    ...(note ? [`<p style="margin:0 0 14px; font-size:14px; line-height:1.6;">Catatan: ${escHtml(note)}</p>`] : []),
    '<p style="margin:0; font-size:14px; line-height:1.6;">Mohon konfirmasi kehadiran Anda dengan membalas email ini. Bila jadwal di atas berhalangan, sampaikan usulan jadwal alternatif Anda.</p>',
    '</div>',
    '<div style="padding:18px 28px; background:#f8fafc; border-top:1px solid #e2e8f0; font-size:12.5px; color:#64748b; line-height:1.6;">Email ini dikirim otomatis oleh sistem Xera HR. Apabila Anda merasa tidak pernah melamar posisi ini, abaikan email ini.<br><br>Hormat kami,<br><b style="color:#0f172a;">Tim Rekrutmen Xera HR</b></div>',
    '</div></div>'
  ].join('');
  const item = enqueueOutbox('EMAIL', candidate.email, subject, textBody, 'interview_invite', candidate.id, htmlBody);
  dispatchOutbox();
  db.update('recruitment', candidate.id, {
    interviewDate: date,
    lastInterviewInvite: { date, time, location, mode, interviewer, note, sentAt: new Date().toISOString(), by: req.user.id }
  });
  recordAuditEvent(req, 'INTERVIEW_INVITE_SENT', 'recruitment', candidate.id, { email: candidate.email, date, time, location, mode });
  res.success({ candidateId: candidate.id, outboxId: item && item.id }, `Undangan interview dikirim ke ${candidate.email}.`);
});
app.get('/api/offboarding', recruitmentRoles, (req, res) => res.success(db.find('offboarding')));
app.post('/api/offboarding', recruitmentRoles, (req, res) => {
  const { employeeId, lastWorkingDay, reason, notes } = req.body;
  const employee = db.findById('employees', employeeId);
  if (!employee || !lastWorkingDay) return res.error('Employee dan tanggal terakhir wajib diisi', 400);
  const created = db.insert('offboarding', { employeeId, employeeName: employee.name, department: employee.department, lastWorkingDay, reason: reason || '', notes: notes || '', stage: 'RESIGNED', assetStatus: 'PENDING', ownerId: req.user.id });
  recordAuditEvent(req, 'CREATE', 'offboarding', created.id, { employeeId, lastWorkingDay });
  res.success(created, 'Proses offboarding berhasil dibuat');
});
app.patch('/api/offboarding/:id', recruitmentRoles, (req, res) => {
  const allowed = ['stage', 'assetStatus', 'exitInterviewNotes', 'notes'];
  const updates = Object.fromEntries(Object.entries(req.body).filter(([key]) => allowed.includes(key)));
  const updated = db.update('offboarding', req.params.id, updates);
  if (!updated) return res.error('Data offboarding tidak ditemukan', 404);
  recordAuditEvent(req, 'UPDATE', 'offboarding', req.params.id, { fields: Object.keys(updates) });
  res.success(updated, 'Data offboarding berhasil diperbarui');
});

// ==================== HIRE CONVERSION & ONBOARDING ====================
const ONBOARDING_TASK_DEFS = [
  { key: 'dokumen', label: 'Dokumen lengkap (KTP, KK, ijazah, NPWP)', owner: 'EMPLOYEE' },
  { key: 'kontrak', label: 'Kontrak / surat pengangkatan ditandatangani', owner: 'HR' },
  { key: 'akun', label: 'Akun & akses sistem dibuat', owner: 'HR' },
  { key: 'aset', label: 'Aset diserahkan (laptop, ID card, ATK)', owner: 'HR' },
  { key: 'bpjs', label: 'Rekening payroll & BPJS terdaftar', owner: 'HR' },
  { key: 'buddy', label: 'Buddy / mentor ditunjuk', owner: 'SUPERVISOR' },
  { key: 'orientasi', label: 'Orientasi hari pertama selesai', owner: 'SUPERVISOR' }
];
const ONBOARDING_OWNER_LABEL = { HR: 'HR', SUPERVISOR: 'Atasan', EMPLOYEE: 'Karyawan Baru' };
function onboardingOwnerOf(key) {
  const d = ONBOARDING_TASK_DEFS.find(t => t.key === key);
  return d ? d.owner : 'HR';
}
function withOnboardingOwners(record) {
  if (!record) return record;
  return { ...record, tasks: (record.tasks || []).map(t => ({ ...t, owner: t.owner || onboardingOwnerOf(t.key) })) };
}
function onboardingProgress(tasks) {
  const list = tasks || [];
  return list.length ? Math.round(list.filter(t => t.done).length / list.length * 100) : 0;
}

// Convert a HIRED candidate into a real employee account + onboarding checklist.
app.post('/api/recruitment/:id/hire-to-employee', recruitmentRoles, (req, res) => {
  const candidate = db.findById('recruitment', req.params.id);
  if (!candidate) return res.error('Kandidat tidak ditemukan', 404);
  if (candidate.stage !== 'HIRED') return res.error('Hanya kandidat berstatus HIRED yang dapat dikonversi menjadi karyawan.', 400);
  if (candidate.employeeId) return res.error('Kandidat ini sudah dikonversi menjadi karyawan.', 409);
  const offeringDoc = candidate.offeringDocId ? db.findById('contract_docs', candidate.offeringDocId) : null;
  const offering = (offeringDoc && offeringDoc.fields) || {};
  const department = (req.body.department || '').trim() || String(offering.department || '').trim();
  if (!department) return res.error('Departemen wajib diisi untuk karyawan baru.', 400);
  const placementLocationId = req.body.placementLocationId || null;
  let placementLoc = null;
  if (placementLocationId) {
    placementLoc = db.findById('locations', placementLocationId);
    if (!placementLoc) return res.error('Lokasi penempatan tidak ditemukan.', 400);
  }
  const role = ['EMPLOYEE', 'SPV', 'MANAGER', 'HR', 'FINANCE'].includes(req.body.role) ? req.body.role : 'EMPLOYEE';
  const existing = db.findOne('employees', e => e.email.toLowerCase() === String(candidate.email).toLowerCase());
  if (existing) return res.error('Email kandidat sudah terdaftar sebagai karyawan.', 409);

  const count = db.find('employees').length + 1;
  const initialPassword = generateInitialPassword();
  const applicant = candidate.applicantId ? db.findById('portal_applicants', candidate.applicantId) : null;
  const newEmp = db.insert('employees', {
    nik: `XHR-2026-${String(count).padStart(3, '0')}`,
    name: candidate.name,
    email: candidate.email,
    passwordHash: hashPassword(initialPassword),
    mustChangePassword: true,
    role,
    roleTitle: candidate.position,
    department,
    phone: candidate.phone || '-',
    joinDate: req.body.joinDate || offering.joinDate || jakartaParts().date,
    leaveBalance: 12,
    salary: Number(req.body.salary) || Number(offering.salary) || 8000000,
    avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
    birthPlace: (applicant && applicant.birthPlace) || 'Jakarta', birthDate: (applicant && applicant.birthDate) || '1995-01-01', gender: (applicant && applicant.gender) || 'Laki-laki', bloodType: 'O', religion: 'Islam',
    maritalStatus: (applicant && applicant.maritalStatus) || 'Belum Menikah', nikKtp: (applicant && applicant.idNumber) || '3171000000000001', addressKtp: (applicant && applicant.address) || 'Jakarta', addressDomisili: (applicant && applicant.address) || 'Jakarta',
    city: (applicant && applicant.city) || 'Jakarta', postalCode: (applicant && applicant.postalCode) || '10110',
    emergencyContactName: '-', emergencyContactRel: '-', emergencyContactPhone: '-',
    familyMembers: [], bankName: 'Bank Central Asia (BCA)', bankAccountNumber: '-', bankAccountHolder: candidate.name,
    npwp: '-', bpjsTkNumber: '-', bpjsKesNumber: '-',
    employmentStatus: ['PKWT', 'PKWTT'].includes(offering.contractType) ? offering.contractType : 'PKWT', workLocation: placementLoc ? placementLoc.name : (offering.workLocation || 'Head Office'),
    placementLocationId: placementLoc ? placementLoc.id : null,
    homeLocationId: placementLoc ? placementLoc.id : null
  });
  db.update('recruitment', candidate.id, { employeeId: newEmp.id, convertedAt: new Date().toISOString(), convertedBy: req.user.id });
  const onboarding = db.insert('onboardings', {
    employeeId: newEmp.id,
    employeeName: newEmp.name,
    candidateId: candidate.id,
    department,
    placementLocationId: placementLoc ? placementLoc.id : null,
    placementName: placementLoc ? placementLoc.name : null,
    joinDate: newEmp.joinDate,
    tasks: ONBOARDING_TASK_DEFS.map(t => ({ ...t, done: false, doneBy: null, doneAt: null })),
    createdBy: req.user.id
  });
  recordAuditEvent(req, 'HIRE_CONVERT', 'recruitment', candidate.id, { employeeId: newEmp.id });
  notifyUser(newEmp.id, 'SYSTEM_ALERT', 'Selamat bergabung di SeraHR', `Akun Anda telah dibuat. Minta kata sandi awal kepada HR, lalu ganti saat login pertama.`, newEmp.id);
  // DRAF kontrak kerja otomatis dari data offering (jenis perjanjian PKWT/PKWTT) —
  // tetap DRAF, wajib ditinjau HR di menu Template Kontrak sebelum diterbitkan.
  let contractDoc = null;
  if (['PKWT', 'PKWTT'].includes(offering.contractType) && offering.companyRepName && offering.companyRepTitle && (offering.contractType !== 'PKWT' || offering.endDate)) {
    const created = contracts.createContractDoc(db, { jakartaParts }, offering.contractType, newEmp.id, {
      companyRepName: offering.companyRepName, companyRepTitle: offering.companyRepTitle,
      startDate: newEmp.joinDate, endDate: offering.endDate || undefined,
      salary: newEmp.salary, workLocation: newEmp.workLocation
    }, req.user);
    if (!created.error) {
      contractDoc = created.doc;
      recordAuditEvent(req, 'CONTRACT_FROM_HIRE', 'contract_doc', created.doc.id, { employeeId: newEmp.id, candidateId: candidate.id, refNumber: created.doc.refNumber });
    }
  }
  // Email selamat bergabung ke karyawan baru (standar profesional yang sama
  // dengan undangan interview: teks terstruktur + HTML navy).
  const companyCfg = db.findOne('settings', s => s.id === 'company-profile') || {};
  const companyName = companyCfg.companyName || '';
  const escHtmlW = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const joinLong = new Date(newEmp.joinDate + 'T00:00:00+07:00').toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' });
  const statusLabel = newEmp.employmentStatus === 'PKWTT' ? 'Perjanjian Kerja Waktu Tidak Tertentu (PKWTT)' : 'Perjanjian Kerja Waktu Tertentu (PKWT)';
  const welcomeSubject = companyName ? `Selamat, Anda Diterima di ${companyName} | Xera HR` : 'Selamat, Anda Diterima | Xera HR';
  const welcomeRows = [
    ['Nama', newEmp.name],
    ['Posisi', candidate.position],
    ['Departemen', department],
    ['Tanggal Bergabung', joinLong],
    ['Lokasi Kerja', newEmp.workLocation],
    ['Status Karyawan', statusLabel]
  ];
  const welcomeText = [
    `Yth. Bapak/Ibu ${newEmp.name},`,
    '',
    `Selamat! Anda dinyatakan DITERIMA sebagai ${candidate.position} di ${companyName || 'perusahaan kami'}. Kami senang menyambut Anda sebagai bagian dari tim kami.`,
    '',
    'Rincian penerimaan Anda:',
    ...welcomeRows.map(([k, v]) => `${k}: ${v}`),
    '',
    'Akun HRIS Anda telah dibuat. Anda dapat masuk ke https://xerahris.cloud/hris menggunakan alamat email ini. Kata sandi awal akan disampaikan langsung oleh tim HR dan wajib Anda ganti saat login pertama.',
    '',
    'Selanjutnya, tim HR akan memandu proses onboarding Anda. Pada hari pertama, mohon membawa dokumen asli berikut untuk verifikasi:',
    '- KTP',
    '- Ijazah dan transkrip nilai',
    '- Dokumen pendukung lain sesuai data lamaran Anda',
    '',
    'Apabila ada pertanyaan, balas email ini atau hubungi tim HR kami. Selamat bergabung, kami menantikan kontribusi Anda.',
    '',
    'Email ini dikirim otomatis oleh sistem Xera HR.',
    '',
    'Hormat kami,',
    'Tim HR',
    'Xera HR',
    'https://recruitment.xerahris.cloud'
  ].join('\n');
  const welcomeHtml = [
    '<div style="margin:0; padding:24px 12px; background:#f1f5f9; font-family:Arial, Helvetica, sans-serif; color:#0f172a;">',
    '<div style="max-width:600px; margin:0 auto; background:#ffffff; border-radius:12px; overflow:hidden; border:1px solid #e2e8f0;">',
    '<div style="background:#29246C; padding:20px 28px;"><span style="color:#ffffff; font-size:20px; font-weight:bold;">Xera HR</span><span style="color:#c7d2fe; font-size:13px; display:block; margin-top:2px;">Selamat Bergabung</span></div>',
    '<div style="padding:28px;">',
    `<p style="margin:0 0 14px; font-size:15px;">Yth. Bapak/Ibu <b>${escHtmlW(newEmp.name)}</b>,</p>`,
    `<p style="margin:0 0 14px; font-size:15px; line-height:1.6;">Selamat! Anda dinyatakan <b>DITERIMA</b> sebagai <b>${escHtmlW(candidate.position)}</b> di <b>${escHtmlW(companyName || 'perusahaan kami')}</b>. Kami senang menyambut Anda sebagai bagian dari tim kami.</p>`,
    `<div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:9px; padding:16px 18px; margin:0 0 16px;"><table style="border-collapse:collapse; font-size:14px; line-height:1.7;">${welcomeRows.map(([k, v]) => `<tr><td style="padding-right:16px; color:#475569; vertical-align:top;">${escHtmlW(k)}</td><td style="font-weight:bold;">${escHtmlW(v)}</td></tr>`).join('')}</table></div>`,
    '<p style="margin:0 0 14px; font-size:14px; line-height:1.6;">Akun HRIS Anda telah dibuat. Anda dapat masuk ke <a href="https://xerahris.cloud/hris" style="color:#0171BF;">xerahris.cloud/hris</a> menggunakan alamat email ini. Kata sandi awal akan disampaikan langsung oleh tim HR dan wajib Anda ganti saat login pertama.</p>',
    '<p style="margin:0 0 6px; font-size:14px; font-weight:bold;">Pada hari pertama, mohon membawa dokumen asli berikut untuk verifikasi:</p>',
    '<ul style="margin:0 0 14px; padding-left:20px; font-size:14px; line-height:1.6;"><li>KTP</li><li>Ijazah dan transkrip nilai</li><li>Dokumen pendukung lain sesuai data lamaran Anda</li></ul>',
    '<p style="margin:0; font-size:14px; line-height:1.6;">Tim HR akan memandu proses onboarding Anda. Apabila ada pertanyaan, balas email ini atau hubungi tim HR kami. Selamat bergabung, kami menantikan kontribusi Anda.</p>',
    '</div>',
    '<div style="padding:18px 28px; background:#f8fafc; border-top:1px solid #e2e8f0; font-size:12.5px; color:#64748b; line-height:1.6;">Email ini dikirim otomatis oleh sistem Xera HR.<br><br>Hormat kami,<br><b style="color:#0f172a;">Tim HR Xera HR</b></div>',
    '</div></div>'
  ].join('');
  const welcomeItem = enqueueOutbox('EMAIL', candidate.email, welcomeSubject, welcomeText, 'welcome_employee', newEmp.id, welcomeHtml);
  dispatchOutbox();
  db.update('recruitment', candidate.id, { lastWelcomeEmail: { sentAt: new Date().toISOString(), by: req.user.id, outboxId: welcomeItem && welcomeItem.id } });
  recordAuditEvent(req, 'WELCOME_EMAIL_SENT', 'recruitment', candidate.id, { email: candidate.email, employeeId: newEmp.id });
  const extraMsg = [contractDoc ? `DRAF kontrak ${offering.contractType} ${contractDoc.refNumber} dibuat di menu Template Kontrak.` : null, `Email selamat bergabung dikirim ke ${candidate.email}.`].filter(Boolean).join(' ');
  res.success({ employee: publicEmployee(newEmp), onboarding, initialPassword, contractDocId: contractDoc ? contractDoc.id : null, welcomeOutboxId: welcomeItem && welcomeItem.id }, `Kandidat berhasil dikonversi menjadi karyawan dan checklist onboarding dibuat. ${extraMsg}`);
});

const onboardingReadRoles = requireRoles('HR', 'SUPERADMIN', 'MANAGER', 'SPV');
app.get('/api/onboarding', onboardingReadRoles, (req, res) => {
  const list = db.find('onboardings').map(o => {
    const withOwners = withOnboardingOwners(o);
    return { ...withOwners, progress: onboardingProgress(withOwners.tasks) };
  });
  res.success(list);
});

app.get('/api/onboarding/mine', (req, res) => {
  const list = db.find('onboardings', o => o.employeeId === req.user.id).map(o => {
    const withOwners = withOnboardingOwners(o);
    return { ...withOwners, progress: onboardingProgress(withOwners.tasks) };
  });
  res.success(list);
});

app.post('/api/onboarding', recruitmentRoles, (req, res) => {
  const { employeeId } = req.body || {};
  const employee = employeeId ? db.findById('employees', employeeId) : null;
  if (!employee) return res.error('Karyawan tidak ditemukan.', 404);
  const existing = db.findOne('onboardings', o => o.employeeId === employee.id);
  if (existing) return res.error('Karyawan ini sudah memiliki checklist onboarding.', 409);
  const created = db.insert('onboardings', {
    employeeId: employee.id,
    employeeName: employee.name,
    candidateId: null,
    department: employee.department || '',
    placementLocationId: employee.placementLocationId || null,
    placementName: employee.workLocation || null,
    joinDate: employee.joinDate || jakartaParts().date,
    tasks: ONBOARDING_TASK_DEFS.map(t => ({ ...t, done: false, doneBy: null, doneAt: null })),
    createdBy: req.user.id,
    manual: true
  });
  recordAuditEvent(req, 'CREATE', 'onboarding', created.id, { employeeId: employee.id });
  notifyUser(employee.id, 'SYSTEM_ALERT', 'Checklist onboarding Anda dibuat', 'Selamat datang! Checklist onboarding Anda tersedia di aplikasi — selesaikan tugas berlabel "Karyawan Baru".', created.id);
  res.success(withOnboardingOwners(created), 'Checklist onboarding dibuat untuk ' + employee.name + '.');
});

// ==================== DOCUMENT CENTER ====================
function publicDocument(d) {
  if (!d) return d;
  const { fileData, ...rest } = d;
  return { ...rest, hasFile: !!fileData };
}

app.get('/api/documents', (req, res) => {
  let list = db.find('documents');
  if (req.user.role === 'EMPLOYEE') list = list.filter(d => d.employeeId === req.user.id);
  res.success(list.map(publicDocument));
});

app.post('/api/documents', recruitmentRoles, (req, res) => {
  const { employeeId, title, category, expiryDate, note, file } = req.body;
  const employee = db.findById('employees', employeeId);
  if (!employee || !title) return res.error('Karyawan dan judul dokumen wajib diisi.', 400);
  if (expiryDate && !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) return res.error('Format tanggal kedaluwarsa tidak valid.', 400);
  // Berkas arsip digital (fitur #5): dataUrl base64, maks ~2 MB — pola yang
  // sama dengan lampiran pengajuan.
  let fileName = null, fileData = null, fileSize = 0;
  if (file && file.dataUrl) {
    if (typeof file.dataUrl !== 'string' || !file.dataUrl.startsWith('data:') || file.dataUrl.length > 3_000_000) {
      return res.error('Berkas tidak valid atau melebihi batas 2 MB.', 400);
    }
    fileName = String(file.name || 'berkas').slice(0, 120);
    fileData = file.dataUrl;
    const b64 = fileData.slice(fileData.indexOf(',') + 1);
    fileSize = Math.floor(b64.length * 3 / 4);
  }
  const created = db.insert('documents', {
    employeeId, employeeName: employee.name,
    title: String(title).slice(0, 160),
    category: category || 'Lainnya',
    expiryDate: expiryDate || null,
    note: note || '',
    fileName, fileData, fileSize,
    createdBy: req.user.id
  });
  recordAuditEvent(req, 'CREATE', 'document', created.id, { employeeId, title: created.title, hasFile: !!fileData });
  res.success(publicDocument(created), 'Dokumen berhasil dicatat.');
});

// Unduh berkas arsip: pemilik dokumen atau HR/SUPERADMIN.
app.get('/api/documents/:id/file', (req, res) => {
  const doc = db.findById('documents', req.params.id);
  if (!doc || !doc.fileData) return res.error('Berkas dokumen tidak ditemukan', 404);
  const isOwner = String(doc.employeeId) === String(req.user.id);
  const isPrivileged = ['HR', 'SUPERADMIN'].includes(req.user.role);
  if (!isOwner && !isPrivileged) return res.error('Forbidden', 403);
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(doc.fileData);
  if (!match) return res.error('Format berkas tidak valid', 400);
  const buffer = match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3]));
  const safeName = String(doc.fileName || 'dokumen').replace(/[\r\n"]/g, '_');
  res.writeHead(200, {
    'Content-Type': match[1] || 'application/octet-stream',
    'Content-Length': buffer.length,
    'Content-Disposition': `attachment; filename="${safeName}"`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(buffer);
});

// --- Kelengkapan arsip dokumen per karyawan (fitur #5) ---
const DOC_REQUIRED_CATEGORIES = [
  { key: 'KTP', label: 'KTP', match: c => c.includes('KTP') },
  { key: 'KK', label: 'Kartu Keluarga', match: c => c.includes(' KK ') || c.includes('KARTU KELUARGA') },
  { key: 'IJAZAH', label: 'Ijazah', match: c => c.includes('IJAZAH') },
  { key: 'TRANSKRIP', label: 'Transkrip Nilai', match: c => c.includes('TRANSKRIP') },
  { key: 'NPWP', label: 'NPWP', match: c => c.includes('NPWP') },
  { key: 'BPJS_TK', label: 'BPJS Ketenagakerjaan', match: c => c.includes('BPJS') && (c.includes(' TK') || c.startsWith('BPJS TK') || c.includes('KETENAGAKERJAAN') || c.includes('JAMSOSTEK') || c.includes('JHT')) },
  { key: 'BPJS_KES', label: 'BPJS Kesehatan', match: c => c.includes('BPJS') && c.includes('KESEHATAN') },
  { key: 'KONTRAK', label: 'Kontrak Kerja', match: c => c.includes('KONTRAK') || c.includes('PKWT') }
];
function normalizeDocCategory(c) {
  return String(c || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
}
function computeDocumentCompleteness() {
  const docs = db.find('documents');
  return db.find('employees', e => e.active !== false).map(e => {
    const mine = docs.filter(d => d.employeeId === e.id);
    const cats = mine.map(d => ' ' + normalizeDocCategory(d.category) + ' ');
    const present = [], missing = [];
    for (const reqCat of DOC_REQUIRED_CATEGORIES) {
      (cats.some(c => reqCat.match(c)) ? present : missing).push(reqCat.label);
    }
    return {
      employeeId: e.id, name: e.name, department: e.department || '-',
      totalDocuments: mine.length,
      present, missing,
      percent: Math.round(present.length / DOC_REQUIRED_CATEGORIES.length * 100)
    };
  }).sort((a, b) => a.percent - b.percent || a.name.localeCompare(b.name));
}

// Momen personal hari ini (ulang tahun & anniversary) — nama saja, tanpa data sensitif.
app.get('/api/moments', (req, res) => {
  const md = jakartaParts().date.slice(5);
  const year = Number(jakartaParts().date.slice(0, 4));
  const actives = db.find('employees', e => e.active !== false);
  const birthdays = actives.filter(e => e.birthDate && String(e.birthDate).slice(5) === md)
    .map(e => ({ name: e.name, avatar: e.avatar || null }));
  const anniversaries = actives.filter(e => e.joinDate && String(e.joinDate).slice(5) === md && Number(String(e.joinDate).slice(0, 4)) < year)
    .map(e => ({ name: e.name, avatar: e.avatar || null, years: year - Number(String(e.joinDate).slice(0, 4)) }));
  res.success({ birthdays, anniversaries });
});

// --- Check-in mood harian (30 Okt 2026): ikon sapaan Beranda jadi tombol mood. ---
// Satu entri per karyawan per hari (zona Asia/Jakarta); check-in ulang di hari
// yang sama memperbarui entri. Koleksi mood_checkins dibuat otomatis SeraDB.
const MOOD_LEVELS = ['GREAT', 'GOOD', 'NEUTRAL', 'BAD', 'TERRIBLE'];
app.post('/api/mood', (req, res) => {
  const me = db.findById('employees', req.user.id);
  if (!me) return res.error('Unauthorized', 401);
  const { mood, note } = req.body || {};
  if (!MOOD_LEVELS.includes(mood)) return res.error('Pilihan mood tidak valid.', 400);
  const today = jakartaParts().date;
  const cleanNote = String(note || '').trim().slice(0, 250);
  const existing = db.findOne('mood_checkins', m => m.employeeId === me.id && m.date === today);
  if (existing) {
    const updated = db.update('mood_checkins', existing.id, { mood, note: cleanNote });
    return res.success(updated, 'Mood hari ini diperbarui.');
  }
  const created = db.insert('mood_checkins', {
    employeeId: me.id, employeeName: me.name, department: me.department || '',
    date: today, mood, note: cleanNote
  });
  recordAuditEvent(req, 'MOOD_CHECKIN', 'mood', created.id);
  return res.success(created, 'Mood hari ini tersimpan. Terima kasih sudah check-in.');
});
app.get('/api/mood/today', (req, res) => {
  const today = jakartaParts().date;
  const mine = db.findOne('mood_checkins', m => m.employeeId === req.user.id && m.date === today);
  res.success(mine || null);
});
app.get('/api/mood/mine', (req, res) => {
  const month = String(req.query.month || jakartaParts().month);
  const rows = db.find('mood_checkins', m => m.employeeId === req.user.id && String(m.date).startsWith(month))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  res.success(rows);
});
app.get('/api/mood/overview', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  const date = String(req.query.date || jakartaParts().date);
  const rows = db.find('mood_checkins', m => m.date === date);
  const counts = { GREAT: 0, GOOD: 0, NEUTRAL: 0, BAD: 0, TERRIBLE: 0 };
  rows.forEach(r => { if (counts[r.mood] !== undefined) counts[r.mood] += 1; });
  const activeEmployees = db.find('employees', e => e.active !== false).length;
  res.success({
    date, total: rows.length, activeEmployees, counts,
    entries: rows.map(r => ({ employeeName: r.employeeName, department: r.department || '', mood: r.mood, note: r.note || '' }))
  });
});

app.post('/api/documents/check-expiry', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  checkDocumentExpiries();
  res.success(null, 'Pemeriksaan kedaluwarsa dokumen dijalankan.');
});

app.get('/api/hr/contract-alerts', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  res.success(computeContractAlerts());
});

app.post('/api/hr/contract-alerts/check', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  checkContractReminders();
  res.success(null, 'Pemeriksaan pengingat kontrak & probation dijalankan.');
});

app.get('/api/hr/document-completeness', requireRoles('HR', 'SUPERADMIN'), (req, res) => {
  res.success(computeDocumentCompleteness());
});

// --- Dashboard analitik HR (fitur #6) ---
// Agregasi langsung dari data operasional: komposisi headcount, masa kerja,
// tren kehadiran & cuti 6 bulan, tren payroll terpublikasi, corong rekrutmen.
app.get('/api/hr/analytics', requireRoles('MANAGER', 'HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const today = jakartaParts().date;
  const thisMonth = today.slice(0, 7);
  const employees = db.find('employees');
  const actives = employees.filter(e => e.active !== false);
  const attendance = db.find('attendance');
  const requests = db.find('requests');
  const payrolls = db.find('payrolls') || [];
  const candidates = db.find('recruitment') || [];
  const offboardings = db.find('offboarding') || [];

  const countBy = (list, keyFn) => {
    const m = new Map();
    for (const x of list) { const k = keyFn(x) || '-'; m.set(k, (m.get(k) || 0) + 1); }
    return [...m.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  };

  // Masa kerja
  const t0 = new Date(today + 'T00:00:00').getTime();
  const tenureYears = actives.filter(e => e.joinDate).map(e =>
    Math.max(0, (t0 - new Date(e.joinDate + 'T00:00:00').getTime()) / (365.25 * 864e5)));
  const buckets = [
    { label: '< 1 tahun', count: tenureYears.filter(y => y < 1).length },
    { label: '1–3 tahun', count: tenureYears.filter(y => y >= 1 && y < 3).length },
    { label: '3–5 tahun', count: tenureYears.filter(y => y >= 3 && y < 5).length },
    { label: '> 5 tahun', count: tenureYears.filter(y => y >= 5).length }
  ];
  const avgTenure = tenureYears.length ? Math.round(tenureYears.reduce((a, b) => a + b, 0) / tenureYears.length * 10) / 10 : 0;

  // 6 bulan terakhir (termasuk bulan berjalan)
  const months = [];
  {
    const d = new Date(today.slice(0, 7) + '-01T12:00:00');
    for (let i = 5; i >= 0; i--) {
      const m = new Date(d.getFullYear(), d.getMonth() - i, 1);
      months.push(`${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`);
    }
  }
  const leaveDaysOf = r => Number(r.leaveDays) || Number(r.days) ||
    (r.startDate && r.endDate ? workingDaysBetween(r.startDate, r.endDate) : 0);
  const trend = months.map(m => {
    const monthEnd = m === thisMonth ? today : (() => { const d = new Date(m + '-01T12:00:00'); d.setMonth(d.getMonth() + 1); d.setDate(0); return d.toISOString().slice(0, 10); })();
    const headcount = employees.filter(e => e.joinDate && e.joinDate <= monthEnd &&
      !offboardings.some(o => o.employeeId === e.id && o.lastWorkingDate && o.lastWorkingDate < m + '-01')).length;
    return {
      month: m,
      checkIns: attendance.filter(a => a.date && a.date.startsWith(m)).length,
      leaveDays: requests.filter(r => r.overallStatus === 'APPROVED' && ['LEAVE', 'PERMISSION'].includes(r.type) &&
        r.startDate && r.startDate.startsWith(m)).reduce((s, r) => s + leaveDaysOf(r), 0),
      headcount
    };
  });

  // Kehadiran bulan berjalan
  const monthStart = thisMonth + '-01';
  const workingDaysSoFar = Math.max(0, workingDaysBetween(monthStart, today));
  const checkInsThisMonth = attendance.filter(a => a.date && a.date.startsWith(thisMonth)).length;
  const attendanceRate = actives.length && workingDaysSoFar
    ? Math.min(100, Math.round(checkInsThisMonth / (actives.length * workingDaysSoFar) * 100)) : 0;

  // Cuti bulan berjalan per keperluan
  const leaveByKindMap = new Map();
  for (const r of requests) {
    if (r.overallStatus !== 'APPROVED' || !['LEAVE', 'PERMISSION'].includes(r.type)) continue;
    if (!r.startDate || !r.startDate.startsWith(thisMonth)) continue;
    const k = r.subType || r.type;
    leaveByKindMap.set(k, (leaveByKindMap.get(k) || 0) + leaveDaysOf(r));
  }
  const leaveByKind = [...leaveByKindMap.entries()].map(([name, days]) => ({ name, days })).sort((a, b) => b.days - a.days);

  // Payroll terpublikasi (punya items) — tren maks 6 periode
  const payrollTrend = payrolls.filter(p => Array.isArray(p.items) && p.items.length)
    .sort((a, b) => String(a.period).localeCompare(String(b.period)))
    .slice(-6)
    .map(p => ({
      period: p.period, status: p.status || '',
      employees: p.items.length,
      gross: p.items.reduce((s, i) => s + (Number(i.grossSalary) || 0), 0),
      deductions: p.items.reduce((s, i) => s + (Number(i.totalDeductions) || 0), 0),
      thp: p.items.reduce((s, i) => s + (Number(i.takeHomePay) || 0), 0)
    }));

  // ===== Fitur baru (28 Okt 2026): metrik otomatis dari data operasional =====
  // Semua angka dihitung langsung dari koleksi yang sama dengan modulnya;
  // koleksi kosong menghasilkan 0/nol yang jujur, bukan angka karangan.
  const num = v => Number(v) || 0;
  const sumBy = (list, fn) => (list || []).reduce((s, x) => s + num(fn(x)), 0);
  const byStatus = list => countBy(list || [], x => x.status);
  // Pola Shift (Office Time)
  const officePatterns = db.find('office_times') || [];
  const officeAssignments = db.find('office_time_assignments') || [];
  const officeAssignedIds = [...new Set(officeAssignments.map(a => a.employeeId))];
  const activePatternIds = new Set(officePatterns.filter(p => p.active !== false).map(p => p.id));
  const officeAssignedActive = [...new Set(officeAssignments.filter(a => activePatternIds.has(a.officeTimeId)).map(a => a.employeeId))];
  // Visit Plan
  const visitGroups = db.find('visit_groups') || [];
  const visitPoints = db.find('visit_points') || [];
  const visitAtt = db.find('visit_attendance') || [];
  const visitThisMonth = visitAtt.filter(v => v.date && v.date.startsWith(thisMonth));
  // Cash Advance (kasbon)
  const cashAdvances = db.find('cash_advances') || [];
  const caApproved = cashAdvances.filter(a => ['APPROVED', 'PARTIAL', 'SETTLED'].includes(a.status));
  // Simpan Pinjam
  const svAccounts = db.find('savings_accounts') || [];
  const svTxs = db.find('savings_transactions') || [];
  const svBalanceOf = accId => svTxs.filter(t => t.accountId === accId)
    .reduce((s, t) => s + (t.type === 'WITHDRAWAL' ? -num(t.amount) : num(t.amount)), 0);
  const svLoans = db.find('savings_loans') || [];
  const svWithdrawals = db.find('savings_withdrawals') || [];
  const svLoanRemaining = l => {
    const deds = db.find('savings_loan_deductions', d => d.loanId === l.id) || [];
    const applied = deds.filter(d => d.status === 'APPLIED').reduce((s, d) => s + num(d.amount), 0);
    return Math.max(0, num(l.amountDisbursed) - applied);
  };
  // Form Builder
  const customForms = db.find('custom_forms') || [];
  const customSubs = db.find('custom_form_submissions') || [];
  // General Affairs
  const gaTickets = db.find('ga_tickets') || [];
  const gaVehicleLoans = db.find('ga_vehicle_loans') || [];
  const gaBookings = db.find('ga_bookings') || [];
  const gaReimbLinkIds = new Set((db.find('ga_reimb_links') || []).map(l => l.requestId));
  const gaReimbPending = requests.filter(r => r.type === 'REIMBURSEMENT' && r.overallStatus === 'PENDING' && gaReimbLinkIds.has(r.id));
  // Pengembangan: Training, 360, Survei
  const trainings = db.find('trainings') || [];
  const reviews360 = db.find('reviews360') || [];
  const surveys = db.find('surveys') || [];
  const surveyResponses = db.find('surveyResponses') || [];
  // OKR & PIP
  const okrObjectives = db.find('okr_objectives') || [];
  const pips = db.find('pips') || [];
  // Pusat Kedaluwarsa (jendela 30 hari + yang sudah lewat)
  let expirySummary = { total: 0, expired: 0, urgent: 0, soon: 0, ok: 0 };
  try { expirySummary = expiry.buildExpiryList(db, today, 30).summary || expirySummary; } catch (_) { /* modul expiry tidak tersedia: laporkan nol */ }
  const newFeatures = {
    officeTime: {
      totalPatterns: officePatterns.length,
      activePatterns: officePatterns.filter(p => p.active !== false).length,
      assignedEmployees: officeAssignedIds.length,
      assignedToActivePattern: officeAssignedActive.length,
      unassignedActiveEmployees: actives.filter(e => !officeAssignedIds.includes(e.id)).length
    },
    visitPlan: {
      totalGroups: visitGroups.length,
      activeGroups: visitGroups.filter(g => g.active !== false).length,
      totalPoints: visitPoints.length,
      visitsThisMonth: visitThisMonth.length,
      visitsInRadius: visitThisMonth.filter(v => v.status === 'IN_RADIUS').length,
      visitsUnvalidated: visitThisMonth.filter(v => v.status === 'UNVALIDATED').length,
      visitsRejected: visitThisMonth.filter(v => v.status === 'REJECTED').length,
      visitsTotal: visitAtt.length
    },
    cashAdvance: {
      total: cashAdvances.length,
      byStatus: byStatus(cashAdvances),
      totalRequested: sumBy(cashAdvances, a => a.amountRequested),
      totalApproved: sumBy(caApproved, a => a.amountApproved),
      totalDisbursed: sumBy(cashAdvances, a => caTotals(a.id).disbursed),
      totalOutstanding: sumBy(cashAdvances, a => caEffectiveOutstanding(a)),
      settledCount: cashAdvances.filter(a => a.status === 'SETTLED').length,
      runningCount: cashAdvances.filter(a => a.status !== 'REJECTED' && a.status !== 'SETTLED').length
    },
    savings: {
      totalAccounts: svAccounts.length,
      activeAccounts: svAccounts.filter(a => a.active !== false).length,
      totalBalance: svAccounts.reduce((s, a) => s + svBalanceOf(a.id), 0),
      monthlyRunning: sumBy(svAccounts.filter(a => a.active !== false), a => a.monthlyAmount),
      loansTotal: svLoans.length,
      loansActive: svLoans.filter(l => l.status === 'ACTIVE').length,
      loansRemaining: svLoans.filter(l => l.status === 'ACTIVE').reduce((s, l) => s + svLoanRemaining(l), 0),
      withdrawalsApproved: svWithdrawals.filter(w => w.status === 'APPROVED').length,
      withdrawalsApprovedAmount: sumBy(svWithdrawals.filter(w => w.status === 'APPROVED'), w => w.amount),
      withdrawalsPending: svWithdrawals.filter(w => w.status === 'PENDING').length
    },
    customForms: {
      totalForms: customForms.length,
      activeForms: customForms.filter(f => f.active !== false).length,
      totalSubmissions: customSubs.length,
      byStatus: byStatus(customSubs)
    },
    generalAffairs: {
      ticketsOpen: gaTickets.filter(t => !['SELESAI', 'DITOLAK', 'BATAL'].includes(t.status)).length,
      ticketsByStatus: byStatus(gaTickets),
      vehicleLoansActive: gaVehicleLoans.filter(l => l.status === 'DIPINJAM').length,
      roomBookingsActive: gaBookings.filter(b => b.status === 'AKTIF').length,
      roomBookingsUpcoming: gaBookings.filter(b => b.status === 'AKTIF' && b.date && b.date >= today).length,
      reimbPending: gaReimbPending.length,
      reimbPendingAmount: sumBy(gaReimbPending, r => r.amount)
    },
    development: {
      trainingsTotal: trainings.length,
      trainingsByStatus: byStatus(trainings),
      reviews360Total: reviews360.length,
      reviews360Employees: [...new Set(reviews360.map(r => r.employeeId))].length,
      surveysTotal: surveys.length,
      surveysActive: surveys.filter(s => s.active !== false).length,
      surveyResponses: surveyResponses.length
    },
    okrPip: {
      okrTotal: okrObjectives.length,
      okrActive: okrObjectives.filter(o => o.status === 'AKTIF').length,
      pipTotal: pips.length,
      pipActive: pips.filter(p => p.status === 'AKTIF').length
    },
    expiry: {
      within30: expirySummary.total,
      expired: expirySummary.expired,
      urgent: expirySummary.urgent,
      soon: expirySummary.soon
    }
  };

  // ===== Analitik Pro (31 Okt 2026): KPI pembanding, per departemen, corong terurut =====
  // Semua pembanding dihitung dari data operasional yang sama; tidak ada angka contoh.
  const empById = Object.fromEntries(employees.map(e => [e.id, e]));
  const deptOfEmp = id => (empById[id] && empById[id].department) || '-';
  const prevMonthDate = new Date(thisMonth + '-01T12:00:00'); prevMonthDate.setMonth(prevMonthDate.getMonth() - 1);
  const prevMonth = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth() + 1).padStart(2, '0')}`;
  const prevMonthEnd = (() => { const d = new Date(prevMonth + '-01T12:00:00'); d.setMonth(d.getMonth() + 1); d.setDate(0); return d.toISOString().slice(0, 10); })();
  const workingDaysPrevMonth = Math.max(0, workingDaysBetween(prevMonth + '-01', prevMonthEnd));
  const checkInsPrevMonth = attendance.filter(a => a.date && a.date.startsWith(prevMonth)).length;
  const attendanceRatePrev = actives.length && workingDaysPrevMonth
    ? Math.min(100, Math.round(checkInsPrevMonth / (actives.length * workingDaysPrevMonth) * 100)) : 0;
  const leaveDaysPrevMonth = requests.filter(r => r.overallStatus === 'APPROVED' && ['LEAVE', 'PERMISSION'].includes(r.type) &&
    r.startDate && r.startDate.startsWith(prevMonth)).reduce((s, r) => s + leaveDaysOf(r), 0);

  // Keterlambatan bulan berjalan memakai aturan resmi lateMinutesFor (pola/shift + toleransi)
  let lateThisMonth = { count: 0, percentOfCheckIns: 0, judgedCheckIns: 0, avgMinutes: 0 };
  const lateCountByDept = new Map();
  try {
    const assignmentByKey = new Map((db.find('shift_assignments') || []).map(x => [x.employeeId + '|' + x.date, x.shiftId]));
    const shiftById = Object.fromEntries((db.find('shifts') || []).map(s => [s.id, s]));
    const officeCtx = officeTimeContext();
    let lateCount = 0, lateMinutesSum = 0, judged = 0;
    for (const att of attendance) {
      if (!att.date || !att.date.startsWith(thisMonth) || !att.clockIn) continue;
      const lm = lateMinutesFor(att, assignmentByKey, shiftById, officeCtx);
      if (lm === null) continue;
      judged++;
      if (lm > 0) {
        lateCount++; lateMinutesSum += lm;
        const dep = deptOfEmp(att.employeeId);
        lateCountByDept.set(dep, (lateCountByDept.get(dep) || 0) + 1);
      }
    }
    lateThisMonth = {
      count: lateCount,
      percentOfCheckIns: judged ? Math.round(lateCount / judged * 1000) / 10 : 0,
      judgedCheckIns: judged,
      avgMinutes: lateCount ? Math.round(lateMinutesSum / lateCount) : 0
    };
  } catch (_) { /* keterlambatan tidak dapat dinilai: laporkan nol */ }

  const otApproved = requests.filter(r => r.type === 'OVERTIME' && r.overallStatus === 'APPROVED' &&
    ((r.overtimeDate && r.overtimeDate.startsWith(thisMonth)) || (r.startDate && r.startDate.startsWith(thisMonth))));
  const latestPayroll = payrollTrend.length ? payrollTrend[payrollTrend.length - 1] : null;
  const kpis = {
    attendanceRatePrevMonth: attendanceRatePrev,
    leaveDaysPrevMonth,
    late: lateThisMonth,
    overtime: { requests: otApproved.length, hours: Math.round(otApproved.reduce((s, r) => s + (Number(r.overtimeHours) || 0), 0) * 10) / 10 },
    hiresThisMonth: employees.filter(e => e.joinDate && e.joinDate.startsWith(thisMonth)).length,
    exitsThisMonth: offboardings.filter(o => { const d = o.lastWorkingDay || o.lastWorkingDate || ''; return d.startsWith(thisMonth); }).length,
    costPerEmployee: latestPayroll && latestPayroll.employees ? Math.round(latestPayroll.thp / latestPayroll.employees) : null
  };

  // Per departemen: komposisi, masa kerja, kehadiran, terlambat, cuti, THP periode terakhir
  const latestPayrollFull = latestPayroll ? payrolls.find(p => p.period === latestPayroll.period && Array.isArray(p.items) && p.items.length) : null;
  const departments = countBy(actives, e => e.department).map(d => {
    const members = actives.filter(e => (e.department || '-') === d.name);
    const memberIds = new Set(members.map(e => e.id));
    const deptCheckIns = attendance.filter(a => memberIds.has(a.employeeId) && a.date && a.date.startsWith(thisMonth)).length;
    const deptTenures = members.filter(e => e.joinDate).map(e => Math.max(0, (t0 - new Date(e.joinDate + 'T00:00:00').getTime()) / (365.25 * 864e5)));
    return {
      name: d.name,
      headcount: d.count,
      sharePercent: actives.length ? Math.round(d.count / actives.length * 1000) / 10 : 0,
      avgTenureYears: deptTenures.length ? Math.round(deptTenures.reduce((s, x) => s + x, 0) / deptTenures.length * 10) / 10 : 0,
      attendanceRate: members.length && workingDaysSoFar ? Math.min(100, Math.round(deptCheckIns / (members.length * workingDaysSoFar) * 100)) : 0,
      lateCount: lateCountByDept.get(d.name) || 0,
      leaveDays: requests.filter(r => memberIds.has(r.employeeId) && r.overallStatus === 'APPROVED' &&
        ['LEAVE', 'PERMISSION'].includes(r.type) && r.startDate && r.startDate.startsWith(thisMonth)).reduce((s, r) => s + leaveDaysOf(r), 0),
      thpLatest: latestPayrollFull ? latestPayrollFull.items.filter(i => (i.department || deptOfEmp(i.employeeId)) === d.name)
        .reduce((s, i) => s + (Number(i.takeHomePay) || 0), 0) : 0
    };
  });

  // Corong rekrutmen sesuai urutan tahap resmi (bukan urutan jumlah)
  const STAGE_ORDER = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED'];
  const stageCountMap = Object.fromEntries(countBy(candidates, c => c.stage).map(x => [x.name, x.count]));
  const byStageOrdered = STAGE_ORDER.filter(s => stageCountMap[s]).map(s => ({ name: s, count: stageCountMap[s] }));
  for (const [name, count] of Object.entries(stageCountMap)) if (!STAGE_ORDER.includes(name)) byStageOrdered.push({ name, count });

  res.success({
    generatedAt: new Date().toISOString(),
    period: thisMonth,
    newFeatures,
    kpis,
    departments,
    headcount: {
      total: actives.length,
      byDepartment: countBy(actives, e => e.department),
      byStatus: countBy(actives, e => e.employmentStatus),
      byGender: countBy(actives, e => e.gender)
    },
    tenure: { avgYears: avgTenure, buckets },
    attendance: { workingDaysSoFar, checkInsThisMonth, ratePercent: attendanceRate, trend },
    leave: { thisMonthDays: leaveByKind.reduce((s, x) => s + x.days, 0), byKind: leaveByKind },
    payroll: { latest: payrollTrend.length ? payrollTrend[payrollTrend.length - 1] : null, trend: payrollTrend },
    recruitment: {
      total: candidates.length,
      byStage: countBy(candidates, c => c.stage),
      byStageOrdered,
      hired: candidates.filter(c => c.stage === 'HIRED').length,
      avgDaysToHire: (() => {
        const hired = candidates.filter(c => c.stage === 'HIRED' && c.createdAt && (c.updatedAt || c.hiredAt));
        if (!hired.length) return null;
        const days = hired.map(c => Math.max(0, (new Date(c.hiredAt || c.updatedAt) - new Date(c.createdAt)) / 864e5));
        return { days: Math.round(days.reduce((s, x) => s + x, 0) / days.length * 10) / 10, sample: hired.length, basis: 'tanggal kandidat dibuat s/d status HIRED terakhir diperbarui' };
      })()
    },
    turnover: (() => {
      const since = new Date(t0 - 365 * 864e5).toISOString().slice(0, 10);
      const exits = offboardings.filter(o => {
        const d = o.lastWorkingDay || o.lastWorkingDate || '';
        return d && d >= since && d <= today;
      }).length;
      const joined = employees.filter(e => e.joinDate && e.joinDate >= since && e.joinDate <= today).length;
      const rate = actives.length ? Math.round((exits / actives.length) * 1000) / 10 : 0;
      return { exits12: exits, joined12: joined, ratePercent: rate, basis: 'keluar 12 bulan / karyawan aktif saat ini' };
    })(),
    followUps: {
      contractsExpiring30: computeContractAlerts().filter(a => a.kind === 'CONTRACT' && a.daysLeft <= 30).length,
      probationEnding14: computeContractAlerts().filter(a => a.kind === 'PROBATION' && a.daysLeft <= 14).length,
      documentsIncomplete: computeDocumentCompleteness().filter(x => x.percent < 100).length
    }
  });
});

app.delete('/api/documents/:id', recruitmentRoles, (req, res) => {
  const existing = db.findById('documents', req.params.id);
  if (!existing) return res.error('Dokumen tidak ditemukan', 404);
  db.delete('documents', req.params.id);
  recordAuditEvent(req, 'DELETE', 'document', req.params.id, { title: existing.title });
  res.success({ id: req.params.id }, 'Dokumen berhasil dihapus.');
});

app.patch('/api/onboarding/:id/tasks/:key', (req, res) => {
  const record = db.findById('onboardings', req.params.id);
  if (!record) return res.error('Data onboarding tidak ditemukan', 404);
  const existing = (record.tasks || []).find(t => t.key === req.params.key);
  if (!existing) return res.error('Tugas onboarding tidak ditemukan', 404);
  const owner = existing.owner || onboardingOwnerOf(existing.key);
  const me = req.user;
  let allowed = ['HR', 'SUPERADMIN'].includes(me.role);
  if (!allowed && owner === 'EMPLOYEE') allowed = record.employeeId === me.id;
  if (!allowed && owner === 'SUPERVISOR' && ['SPV', 'MANAGER'].includes(me.role)) {
    const emp = db.findById('employees', record.employeeId);
    allowed = !!emp && (emp.supervisorId === me.id || (emp.department && emp.department === me.department));
  }
  if (!allowed) {
    return res.error(`Tugas ini menjadi tanggung jawab ${ONBOARDING_OWNER_LABEL[owner] || owner} — Anda tidak berwenang menandainya.`, 403);
  }
  const done = (req.body || {}).done !== false;
  // Penugasan aset: aset AVAILABLE yang dipilih HR ikut terdaftar atas nama
  // karyawan baru saat tugas 'aset' ditandai selesai.
  const assignedAssets = [];
  if (req.params.key === 'aset' && done && Array.isArray((req.body || {}).assetIds)) {
    for (const aid of req.body.assetIds.slice(0, 10)) {
      const asset = db.findById('assets', aid);
      if (asset && asset.status === 'AVAILABLE') {
        db.update('assets', asset.id, {
          status: 'IN_USE',
          assignedToId: record.employeeId,
          assignedToName: record.employeeName,
          assignedDate: jakartaParts().date
        });
        assignedAssets.push(asset.id);
      }
    }
  }
  const tasks = (record.tasks || []).map(t => t.key === req.params.key
    ? { ...t, owner, done, doneBy: done ? me.id : null, doneAt: done ? new Date().toISOString() : null }
    : t);
  const progress = onboardingProgress(tasks);
  const patch = { tasks };
  if (progress === 100 && !record.completedAt) {
    patch.completedAt = new Date().toISOString();
    notifyUser(record.employeeId, 'SYSTEM_ALERT', 'Onboarding selesai', 'Selamat — seluruh checklist onboarding Anda telah selesai. Selamat bekerja!', record.id);
  }
  const updated = db.update('onboardings', record.id, patch);
  recordAuditEvent(req, 'UPDATE', 'onboarding', record.id, { task: req.params.key, done, owner, assignedAssets });
  res.success({ ...withOnboardingOwners(updated), progress, assignedAssets }, 'Checklist onboarding diperbarui.');
});

// ==================== DASHBOARD STATS ====================
app.get('/api/dashboard/stats', requireRoles('EMPLOYEE', 'SPV', 'MANAGER', 'HR', 'FINANCE', 'SUPERADMIN'), (req, res) => {
  const employees = db.find('employees');
  const attendance = db.find('attendance');
  const requests = db.find('requests');
  const assets = db.find('assets');
  const announcements = db.find('announcements');

  const today = jakartaParts().date;
  const presentToday = attendance.filter(a => a.date === today).length;
  const pendingRequests = requests.filter(r => r.overallStatus === 'PENDING').length;
  const approvedRequests = requests.filter(r => r.overallStatus === 'APPROVED').length;

  res.success({
    totalEmployees: employees.length,
    presentToday,
    attendanceRate: employees.length > 0 ? Math.round((presentToday / employees.length) * 100) : 0,
    pendingApprovals: pendingRequests,
    approvedThisMonth: approvedRequests,
    totalAssets: assets.length,
    activeAnnouncements: announcements.length,
    recentRequests: requests.slice(0, 5),
    departmentDistribution: [
      { dept: 'Engineering', count: employees.filter(e => e.department === 'Engineering').length },
      { dept: 'Human Resources', count: employees.filter(e => e.department === 'Human Resources').length },
      { dept: 'Finance', count: employees.filter(e => e.department === 'Finance').length },
      { dept: 'Executive', count: employees.filter(e => e.department === 'Executive').length }
    ]
  });
});

// ==================== JOB PORTAL v1 (gratis penuh) ====================
// Akun portal terpisah dari karyawan HRIS; seluruh logika di backend/portal.js.
portal.registerPortal(app, {
  db, sessions, SESSION_TTL_MS, hashPassword, verifyPassword, jakartaParts,
  ensurePosition, recordAuditEvent, currentUser, requireAuth, requireRoles,
  checkLoginLimit, recordLoginFailure, checkGlobalLoginLimit, recordGlobalLoginFailure,
  enqueueOutbox, dispatchOutbox, notifyUser,
  validWaNumber, normalizeWaNumber
});

// ==================== GENERAL AFFAIRS (B1a) ====================
// Tiket, kendaraan + logbook + pengingat, ruangan + booking, vendor.
// Rute /api/ga/* lewat requireAuth global (bukan prefiks portal).
ga.registerGA(app, {
  db, jakartaParts, recordAuditEvent, requireRoles,
  approvalEngine, notifyApprovers, outboxToApprovers, dispatchOutbox, publicRequest
});

// ==================== TEMPLATE KONTRAK (B2) ====================
contracts.registerContracts(app, {
  db, jakartaParts, recordAuditEvent, requireRoles
});
interview.registerInterview(app, {
  db, jakartaParts, recordAuditEvent, requireRoles, createContractDoc: contracts.createContractDoc
});
performance.registerPerformance(app, {
  db, jakartaParts, recordAuditEvent, requireRoles
});
expiry.registerExpiry(app, {
  db, jakartaParts, recordAuditEvent, requireRoles
});
signing.registerSigning(app, {
  db, jakartaParts, recordAuditEvent, verifyPassword
});

// ==================== IMPOR FINGERPRINT (B3) ====================
fingerprint.registerFingerprint(app, {
  db, jakartaParts, recordAuditEvent, requireRoles
});

// ==================== PSIKOTES ONLINE KANDIDAT ====================
// Rute di bawah /api/portal/psikotes/* (prefiks portal, auth per rute).
psikotes.registerPsikotes(app, {
  db, sessions, recordAuditEvent, requireAuth, requireRoles, enqueueOutbox, dispatchOutbox
});

// Static directories serving Frontend and Android web version
app.static('/', path.join(__dirname, '../frontend'));
app.static('/android', path.join(__dirname, '../android-web'));

// Aplikasi HRIS tinggal di /hris; root (/) adalah landing page (index.html).
// Catatan: SeraCore tidak punya res.sendFile — pakai pola yang sama dengan SPA fallback-nya.
app.get('/hris', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' });
  fs.createReadStream(path.join(__dirname, '../frontend/hris.html')).pipe(res);
});

// Halaman tes psikotes kandidat dibuka lewat link undangan bertoken
// (/portal/psikotes/t/:token) — token dibaca dari path oleh JS halaman.
app.get('/portal/psikotes/t/:token', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' });
  fs.createReadStream(path.join(__dirname, '../frontend/psikotes.html')).pipe(res);
});

// Start HTTP server on port 3000
const PORT = process.env.PORT || 3000;
createBackup('startup');
setInterval(() => createBackup('otomatis'), 6 * 60 * 60 * 1000).unref();
setTimeout(() => { checkDocumentExpiries(); checkContractReminders(); checkShiftReminders(); checkWeeklyDigest(); checkMaintenanceReminders(); portal.closeExpiredPortalJobs(db, jakartaParts); }, 15000).unref(); // sekali saat start
setInterval(() => { checkDocumentExpiries(); checkContractReminders(); checkShiftReminders(); checkWeeklyDigest(); checkMaintenanceReminders(); portal.closeExpiredPortalJobs(db, jakartaParts); }, 24 * 60 * 60 * 1000).unref(); // cek harian
seedPositions();
// Sapuan berkala Map pembatas/tantangan (Fase 2-3, M5): tanpa ini entri
// kedaluwarsa yang tidak pernah diakses lagi menumpuk selamanya di memori
// (captcha & state Google disapu di dalam portal.js oleh intervalnya sendiri).
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of loginFailures) if (!v || v.resetAt <= now) loginFailures.delete(k);
  for (const [k, v] of loginFailuresByIp) if (!v || v.resetAt <= now) loginFailuresByIp.delete(k);
  for (const [k, v] of twoFactorChallenges) if (!v || v.expiresAt <= now) twoFactorChallenges.delete(k);
  for (const [k, arr] of resetRequestLog) {
    const fresh = (arr || []).filter(ts => now - ts < 3600 * 1000);
    if (fresh.length) resetRequestLog.set(k, fresh); else resetRequestLog.delete(k);
  }
}, 10 * 60 * 1000).unref();
app.listen(PORT, () => {
  dispatchOutbox(); // flush antrean email/WA yang tertahan dari sesi sebelumnya
  setInterval(() => dispatchOutbox(), 10 * 60 * 1000).unref(); // sapuan berkala: tidak ada antrean yang tertahan selamanya
  console.log(`[SeraCore] XeraHR Server running on http://localhost:${PORT}`);
  console.log(`[SeraCore] Web Portal: http://localhost:${PORT}/`);
  console.log(`[SeraCore] Android Mobile Webview / PWA: http://localhost:${PORT}/android`);
});
