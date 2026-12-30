// ============================================================================
// JOB PORTAL Xera HR — MODEL INTERNAL UNTUK PUBLIC (Fase P1, 27 Okt 2026).
// Menggantikan model lama "public untuk public" (perusahaan luar daftar ->
// verifikasi admin -> pasang lowongan; pelamar melamar keluar).
//
// MODEL BARU:
//   - SATU perusahaan: Profil Perusahaan HRIS (settings id
//     'company-profile'). Tidak ada lagi registrasi perusahaan publik,
//     tidak ada verifikasi perusahaan oleh admin, tidak ada akun admin
//     portal. Kode model lama DIARSIPKAN di
//     ~/workspace/serahr-backup/portal-lama-2026-10-27/ (bukan dihapus
//     permanen); baris data lama (portal_accounts, portal_companies,
//     portal_jobs perusahaan lama) dibiarkan inert di file data — tidak
//     ada lagi rute yang membacanya, dan P2 memigrasikan draf lama.
//   - Lowongan dibuat & dikelola HR/Superadmin dari dalam HRIS
//     (menu Talent -> Portal Lowongan, rute /api/hr/portal-jobs).
//     Koleksi portal_jobs DIPERTAHANKAN bentuknya; lowongan internal
//     ditandai companyId = 'INTERNAL'.
//   - Publik HANYA membaca: daftar lowongan AKTIF internal, detail,
//     profil perusahaan internal, dan laporan lowongan (tanpa akun).
//   - P3 (27 Okt 2026): pelamar WAJIB daftar akun + isi profil inti,
//     baru bisa apply DI DALAM portal. Aplikasi masuk LANGSUNG ke
//     recruitment sebagai kandidat (source 'portal'); satu profil
//     kandidat untuk banyak lamaran (dedup email, termasuk kandidat
//     manual HR); lamaran ganda ke lowongan sama yang masih aktif
//     ditolak 409. Tombol lamar email/link eksternal DIHAPUS dari
//     detail lowongan; field apply* tetap tersimpan (fallback P5) tapi
//     TIDAK LAGI dikirim di respons job publik. Aktivasi akun di P3
//     masih MANUAL oleh HR (aktivasi email + kirim ulang + 24 jam
//     adalah P4, menunggu SMTP).
//
// Status lowongan yang dihitung saat dibaca (tahan terhadap restart):
//   DRAF      — tersimpan, belum tayang (hanya HR yang melihat)
//   AKTIF     — tersimpan AKTIF + publishDate <= hari ini <= closeDate
//   DITUTUP   — tersimpan DITUTUP, atau AKTIF tapi closeDate sudah lewat
//   TERJADWAL — tersimpan AKTIF tapi publishDate masih di masa depan
// Sapuan harian closeExpiredPortalJobs() mematerialisasi DITUTUP untuk
// lowongan AKTIF yang lewat tanggal tutup (di kedua database, real+demo).
// ============================================================================
const crypto = require('crypto');

// IP asli pengunjung di belakang Nginx (sama seperti clientIp di server.js):
// jangan pakai socket langsung karena selalu terbaca 127.0.0.1.
function clientIp(req) {
  const h = (req && req.headers) || {};
  const xff = String(h['x-forwarded-for'] || '').split(',')[0].trim();
  let ip = xff || String(h['x-real-ip'] || '').trim() || (req && req.socket && req.socket.remoteAddress) || 'unknown';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const REPORT_STATUSES = ['OPEN', 'REVIEWED', 'ACTIONED', 'DISMISSED'];
const WORK_MODES = ['On-site', 'Hybrid', 'Remote'];
const EMPLOYMENT_TYPES = ['Full-time', 'Part-time', 'Freelance', 'Contract', 'Internship'];
const MAX_JOB_IMAGE_CHARS = 2000000; // gambar/flyer lowongan: maks ~2.000.000 karakter data-URI
const MAX_CV_CHARS = 3000000; // CV pelamar: data-URI maks ~3MB (sama seperti batas dokumen lama)
const REGISTER_IP_PER_HOUR = 10; // batas sementara P3 (P4 menambah CAPTCHA)
const INTERNAL_COMPANY_ID = 'INTERNAL';

// ---------------- helpers ----------------
function cleanStr(v, max = 500) {
  if (v === undefined || v === null) return '';
  return String(v).trim().slice(0, max);
}
function isEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());
}
// Tanggal diparse sebagai UTC murni ('T00:00:00Z') — BUKAN tengah malam
// lokal. Alasan: pola 'T00:00:00' lokal + toISOString() (UTC) SELISIH SATU
// HARI bila zona server di depan UTC (mis. WIB, UTC+7): isDateStr menolak
// SEMUA tanggal valid dan addDaysStr meleset sehari. Pola UTC ini hasilnya
// IDENTIK dengan pola lama bila server berzona UTC (kondisi VPS produksi),
// dan benar di zona apa pun (dibuktikan E2E P1 yang berjalan di VM WIB).
function isDateStr(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const d = new Date(String(s) + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === String(s);
}
function addDaysStr(dateStr, days) {
  const t = new Date(dateStr + 'T00:00:00Z').getTime() + days * 864e5;
  return new Date(t).toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 864e5);
}
function computeJobStatus(job, today) {
  if (job.status === 'DITUTUP') return 'DITUTUP';
  if (job.status === 'DRAF') return 'DRAF';
  // Tersimpan AKTIF:
  if (job.closeDate && job.closeDate < today) return 'DITUTUP';
  if (job.publishDate && job.publishDate > today) return 'TERJADWAL';
  return 'AKTIF';
}
// Perusahaan yang tampil di portal = Profil Perusahaan HRIS (satu-satunya
// perusahaan). Dibaca dari settings yang sedang ter-routing (real untuk
// publik; demo untuk sesi demo) — konsisten dengan /api/company-profile.
function internalCompanyView(db) {
  const cfg = db.findOne('settings', s => s.id === 'company-profile') || {};
  return {
    id: INTERNAL_COMPANY_ID,
    name: cfg.companyName || '',
    website: '',
    logo: cfg.companyLogo || null,
    address: cfg.companyAddress || '',
    verified: true
  };
}
function publicJobView(job, company, today) {
  // P3: cara melamar email/link TIDAK LAGI dikirim ke publik — pelamar
  // wajib apply di dalam portal. P5: field apply* HANYA dikirim bila HR
  // mengaktifkan "tampilkan sebagai fallback" per lowongan
  // (job.showExternalApply); ownerJobView selalu membawa semuanya.
  return {
    id: job.id, title: job.title, description: job.description,
    qualifications: job.qualifications || '', salaryMin: job.salaryMin ?? null,
    salaryMax: job.salaryMax ?? null, location: job.location || '',
    workMode: job.workMode || '', employmentType: job.employmentType || '',
    classification: job.classification || '',
    image: job.image || null,
    showExternalApply: !!job.showExternalApply,
    ...(job.showExternalApply
      ? { applyViaEmail: !!job.applyViaEmail, applyEmail: job.applyEmail || '', applyUrl: job.applyUrl || '' }
      : {}),
    publishDate: job.publishDate, closeDate: job.closeDate,
    status: computeJobStatus(job, today),
    postedDaysAgo: job.publishDate ? Math.max(0, daysBetween(job.publishDate, today)) : null,
    daysRemaining: job.closeDate ? Math.max(0, daysBetween(today, job.closeDate)) : null,
    company
  };
}
function ownerJobView(job, today) {
  return { ...job, computedStatus: computeJobStatus(job, today) };
}
function paginate(req, res, list) {
  const total = list.length;
  const limit = Math.min(Math.max(Number(req.query.limit) || 0, 0), 1000);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  if (res && typeof res.setHeader === 'function') res.setHeader('X-Total-Count', String(total));
  if (limit > 0 || offset > 0) return list.slice(offset, limit > 0 ? offset + limit : undefined);
  return list;
}

// ---------------- modul utama ----------------
const GENDERS = ['Laki-laki', 'Perempuan'];
const MARITAL_STATUSES = ['Belum Menikah', 'Menikah', 'Cerai Hidup', 'Cerai Mati'];
const ID_TYPES = ['KTP', 'SIM', 'Paspor', 'Lainnya'];
const DEGREES = ['SD', 'SMP', 'SMA/SMK', 'D1', 'D2', 'D3', 'D4', 'S1', 'S2', 'S3', 'Lainnya'];
const EDU_STATUSES = ['Lulus', 'Sedang Berlangsung', 'Tidak Selesai'];
const PROFICIENCIES = ['Dasar', 'Menengah', 'Mahir', 'Fasih'];
const LANGUAGE_NAMES = ['Indonesia', 'Inggris', 'Melayu', 'Mandarin', 'Arab', 'Jepang', 'Korea', 'Jerman', 'Prancis', 'Lainnya'];
const CURRENCIES = ['IDR', 'USD', 'SGD', 'MYR', 'Lainnya'];
const DOC_CATEGORIES = ['CV', 'FOTO', 'SERTIFIKAT', 'LAINNYA'];
const DOC_SINGLE = ['CV', 'FOTO'];
const DOC_MAX_PER_CAT = { CV: 1, FOTO: 1, SERTIFIKAT: 6, LAINNYA: 6 };
function dataUrlMime(v) { const m = /^data:([^;,]+)?/.exec(String(v || '')); return m ? (m[1] || '') : ''; }
function dataUrlBytes(v) { const s = String(v || ''); const i = s.indexOf(','); const b = i >= 0 ? s.slice(i + 1) : ''; return Math.floor(b.length * 3 / 4); }
// Metadata dokumen pelamar untuk UI (tanpa isi file). CV lama yang belum
// masuk daftar dokumen tampil sebagai entri warisan agar tetap bisa
// dilihat dan dihapus pelamar.
function docsMeta(a) {
  const docs = Array.isArray(a.docs) ? a.docs : [];
  const meta = docs.map(d => ({ id: d.id, category: d.category, name: d.name, mime: d.mime || '', size: d.size || 0, uploadedAt: d.uploadedAt || '' }));
  if (a.cv && !docs.some(d => d.category === 'CV')) {
    meta.unshift({ id: 'legacy-cv', category: 'CV', name: 'CV (dari profil)', mime: dataUrlMime(a.cv), size: dataUrlBytes(a.cv), uploadedAt: '', legacy: true });
  }
  return meta;
}
function validDateStr(v) { const s = String(v || '').trim(); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''; }
function validYear(v) { const s = String(v || '').trim(); return /^\d{4}$/.test(s) ? s : ''; }
function pickEnum(v, list) { return list.includes(v) ? v : ''; }
function cleanEntries(v, maxItems, fn) {
  if (!Array.isArray(v)) return null;
  return v.slice(0, maxItems).map(fn).filter(Boolean);
}
function entryHasAny(e) { return Object.keys(e).some(k => k !== 'id' && e[k] !== '' && e[k] !== null && e[k] !== undefined); }
function sanitizeApplicant(a) {
  if (!a) return null;
  return {
    id: a.id, email: a.email, name: a.name || '', phone: a.phone || '',
    education: a.education || '', hasCv: !!a.cv, hasCvText: !!a.cvText, status: a.status,
    consents: a.consents || null, createdAt: a.createdAt,
    birthDate: a.birthDate || '', birthPlace: a.birthPlace || '', gender: a.gender || '', maritalStatus: a.maritalStatus || '',
    idType: a.idType || '', idNumber: a.idNumber || '', lastPosition: a.lastPosition || '', lastCompany: a.lastCompany || '', linkedin: a.linkedin || '',
    country: a.country || '', province: a.province || '', city: a.city || '', district: a.district || '', village: a.village || '',
    rtRw: a.rtRw || '', address: a.address || '', postalCode: a.postalCode || '',
    educations: Array.isArray(a.educations) ? a.educations : [],
    experiences: Array.isArray(a.experiences) ? a.experiences : [],
    certifications: Array.isArray(a.certifications) ? a.certifications : [],
    languages: Array.isArray(a.languages) ? a.languages : [],
    organizations: Array.isArray(a.organizations) ? a.organizations : [],
    documents: docsMeta(a)
  };
}
// Ringkasan pendidikan satu baris untuk gerbang profil + tampilan HR:
// diambil dari entri pendidikan pertama (jenjang + jurusan + sekolah).
function educationSummary(list) {
  if (!Array.isArray(list) || !list.length) return '';
  const e = list[0];
  const head = [e.degree, e.major].filter(Boolean).join(' ');
  return [head, e.school].filter(Boolean).join(', ');
}
// P5 — Parsing CV: ekstrak teks dari CV teks-polos dan PDF (via pdftotext
// sistem; VPS sudah dipasangi poppler-utils 27 Okt 2026 — bila binary
// tidak ada, hasil null dan fitur pencarian isi CV diam-diam menonaktifkan
// diri untuk CV itu, tanpa menggagalkan unggahan). Teks dipotong 20 ribu
// karakter; tidak pernah mengeksekusi shell (execFileSync tanpa shell).
function extractCvText(dataUrl) {
  try {
    if (!dataUrl || typeof dataUrl !== 'string') return null;
    const m = /^data:([^;,]+)?(;base64)?,/.exec(dataUrl);
    if (!m) return null;
    const mime = (m[1] || '').toLowerCase();
    const body = dataUrl.slice(m[0].length);
    const buf = m[2] ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body), 'utf8');
    if (mime === 'text/plain') {
      const text = buf.toString('utf8').trim();
      return text ? text.slice(0, 20000) : null;
    }
    if (mime === 'application/pdf') {
      const tmp = path.join(os.tmpdir(), `xera-cv-${crypto.randomBytes(8).toString('hex')}.pdf`);
      fs.writeFileSync(tmp, buf);
      try {
        const out = execFileSync('pdftotext', ['-layout', tmp, '-'], { timeout: 10000, maxBuffer: 1024 * 1024 });
        const text = out.toString('utf8').trim();
        return text ? text.slice(0, 20000) : null;
      } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
    }
    return null;
  } catch (_) { return null; }
}
// Gerbang profil inti ala BRI (bukan 100%): apply mensyaratkan 4 field ini.
function profileGate(a) {
  const missing = [];
  if (!a.name) missing.push('nama');
  if (!a.phone) missing.push('nomor HP');
  if (!a.education) missing.push('pendidikan terakhir');
  if (!a.cv) missing.push('CV');
  return { complete: missing.length === 0, missing, percent: Math.round((4 - missing.length) / 4 * 100) };
}
function validCv(v) {
  return typeof v === 'string' && v.startsWith('data:') && v.length <= MAX_CV_CHARS;
}

function registerPortal(app, ctx) {
  const { db, jakartaParts, recordAuditEvent, currentUser, sessions, SESSION_TTL_MS,
    hashPassword, verifyPassword, checkLoginLimit, recordLoginFailure, ensurePosition, notifyUser,
    enqueueOutbox, dispatchOutbox, validWaNumber, normalizeWaNumber } = ctx;
  // Ember kegagalan login global per IP dari server.js (Fase 2-3, M6) —
  // fallback no-op bila konteks tidak menyediakannya.
  const checkGlobalLoginLimit = typeof ctx.checkGlobalLoginLimit === 'function' ? ctx.checkGlobalLoginLimit : () => true;
  const recordGlobalLoginFailure = typeof ctx.recordGlobalLoginFailure === 'function' ? ctx.recordGlobalLoginFailure : () => {};
  // Token tautan email (aktivasi/reset) disimpan sebagai hash SHA-256
  // (Fase 2-3, M7): kebocoran berkas data tidak lagi membocorkan tautan
  // yang masih hidup. Verifikasi menerima DUA bentuk agar tautan lama yang
  // sudah terbit tidak mati: token plaintext lama yang tersimpan apa adanya,
  // dan hash dari token yang dikirim klien.
  const sha256Hex = t => crypto.createHash('sha256').update(String(t)).digest('hex');
  const tokenMatches = (stored, token) => !!stored && !!token && (stored === token || stored === sha256Hex(token));
  const today = () => jakartaParts().date;
  // Hash boneka untuk menyamakan waktu respons login pelamar (lihat
  // LOGIN_DUMMY_HASH di server.js): tanpa ini, email tak terdaftar menjawab
  // jauh lebih cepat daripada email terdaftar dengan kata sandi salah.
  const PORTAL_DUMMY_HASH = hashPassword('xera-portal-dummy-timing-password-do-not-use');
  // Pembatas laju laporan tanpa akun: maks 3 laporan per IP+lowongan per jam.
  const reportRate = new Map();
  // Pembatas laju registrasi pelamar: maks 10 per IP per jam.
  const registerRate = new Map();
  // P4 aktivasi mandiri via email: pembatas laju kirim ulang (maks 3 per
  // email per jam + maks 10 per IP per jam, pola sama seperti registerRate).
  const resendRate = new Map();
  // Masa berlaku tautan aktivasi: 24 jam.
  const ACTIVATION_TTL_MS = 24 * 3600 * 1000;
  const ACTIVATION_LINK_BASE = 'https://recruitment.xerahris.cloud/#/aktivasi?token=';
  // Pembatas laju lamaran: maks 20 per pelamar per hari (rolling).
  const applyRate = new Map();
  // CAPTCHA hitung server-side (P4): tantangan sekali pakai, kedaluwarsa
  // 5 menit. Jawaban TIDAK PERNAH dikirim ke klien — hanya soalnya.
  // Ini penghalang spam ringan, bukan reCAPTCHA; P4 mendokumentasikannya
  // apa adanya.
  const captchaChallenges = new Map();
  function newCaptcha() {
    const a = 2 + Math.floor(Math.random() * 8);
    const b = 2 + Math.floor(Math.random() * 8);
    const plus = Math.random() < 0.5;
    const question = plus ? `${a} + ${b} = ?` : `${Math.max(a, b)} - ${Math.min(a, b)} = ?`;
    const answer = plus ? a + b : Math.max(a, b) - Math.min(a, b);
    const id = crypto.randomBytes(16).toString('hex');
    captchaChallenges.set(id, { answer, expiresAt: Date.now() + 300000 });
    return { captchaId: id, question };
  }
  function verifyCaptcha(body) {
    const ch = captchaChallenges.get(String((body || {}).captchaId || ''));
    if (!ch) return false;
    captchaChallenges.delete(String(body.captchaId));
    if (ch.expiresAt <= Date.now()) return false;
    const given = Number(body.captchaAnswer);
    return Number.isFinite(given) && given === ch.answer;
  }
  function applyRateOk(applicantId) {
    const now = Date.now();
    const hits = (applyRate.get(applicantId) || []).filter(t => now - t < 86400000);
    if (hits.length >= 20) return false;
    hits.push(now);
    applyRate.set(applicantId, hits);
    return true;
  }
  // Honeypot: field tersembunyi yang hanya diisi bot. Pesan error sengaja
  // generik agar tidak memberi tahu bot pemicunya.
  function honeypotTripped(body) {
    return !!(body && body.website);
  }

  // Gerbang admin HRIS untuk rute /api/portal/admin/* (prefiks portal lolos
  // dari requireAuth global, jadi tiap rute portal WAJIB memasang
  // middleware-nya sendiri). Token karyawan HR/SUPERADMIN saja; tidak ada
  // lagi akun admin portal.
  function requireHrisHR(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.error('Unauthorized', 401);
    if (user.role !== 'HR' && user.role !== 'SUPERADMIN') return res.error('Forbidden', 403);
    // Gerbang wajib-ganti kata sandi yang sama dengan requireAuth HRIS:
    // akun HR/Superadmin yang masih memakai kata sandi awal tidak boleh
    // memakai rute admin portal sampai kata sandinya diganti.
    if (user.mustChangePassword === true || !user.passwordChangedAt) {
      return res.error('Anda wajib mengganti kata sandi terlebih dahulu.', 403, { mustChangePassword: true });
    }
    req.user = user;
    return next();
  }

  // ============ LOWONGAN: validasi ============
  function validateJobInput(body, existing) {
    const merged = { ...(existing || {}), ...body };
    const title = cleanStr(merged.title, 200);
    const description = cleanStr(merged.description, 5000);
    if (!title) return { error: 'Judul lowongan wajib diisi.' };
    if (!description) return { error: 'Deskripsi lowongan wajib diisi.' };
    const workMode = merged.workMode ? String(merged.workMode) : '';
    if (workMode && !WORK_MODES.includes(workMode)) return { error: 'Mode kerja harus On-site, Hybrid, atau Remote.' };
    const employmentType = merged.employmentType ? String(merged.employmentType) : '';
    if (employmentType && !EMPLOYMENT_TYPES.includes(employmentType)) return { error: 'Tipe kerja tidak dikenal.' };
    let salaryMin = merged.salaryMin ?? null;
    let salaryMax = merged.salaryMax ?? null;
    if (salaryMin !== null && salaryMin !== '') { salaryMin = Number(salaryMin); if (!Number.isFinite(salaryMin) || salaryMin < 0) return { error: 'Gaji minimal tidak valid.' }; }
    else salaryMin = null;
    if (salaryMax !== null && salaryMax !== '') { salaryMax = Number(salaryMax); if (!Number.isFinite(salaryMax) || salaryMax < 0) return { error: 'Gaji maksimal tidak valid.' }; }
    else salaryMax = null;
    if (salaryMin !== null && salaryMax !== null && salaryMax < salaryMin) return { error: 'Gaji maksimal tidak boleh di bawah gaji minimal.' };
    const publishDate = merged.publishDate ? String(merged.publishDate) : today();
    const closeDate = merged.closeDate ? String(merged.closeDate) : addDaysStr(publishDate, 30);
    if (!isDateStr(publishDate)) return { error: 'Tanggal tayang tidak valid (YYYY-MM-DD).' };
    if (!isDateStr(closeDate)) return { error: 'Tanggal tutup tidak valid (YYYY-MM-DD).' };
    if (closeDate < publishDate) return { error: 'Tanggal tutup tidak boleh sebelum tanggal tayang.' };
    // Gambar/flyer lowongan (opsional, dataUrl string). Semantik PATCH:
    // kunci tidak ada -> merged membawa nilai lama (dipertahankan); null/''
    // -> dihapus; dataUrl baru -> diganti. Bukan gambar / melebihi batas -> 400.
    let image = null;
    const rawImage = merged.image;
    if (rawImage !== undefined && rawImage !== null && rawImage !== '') {
      if (typeof rawImage !== 'string' || !rawImage.startsWith('data:image/') || rawImage.length > MAX_JOB_IMAGE_CHARS) return { error: 'Gambar lowongan tidak valid (harus format gambar, maks ~2MB).' };
      image = rawImage;
    }
    // JEMBATAN P1: cara melamar masih email/link eksternal sampai P3
    // menghadirkan apply di dalam portal — minimal satu wajib diisi.
    const applyViaEmail = merged.applyViaEmail === true || merged.applyViaEmail === 'true';
    const applyEmail = applyViaEmail ? cleanStr(merged.applyEmail, 200) : '';
    const applyUrl = cleanStr(merged.applyUrl, 500);
    if (applyViaEmail && !isEmail(applyEmail)) return { error: 'Email lamaran tidak valid.' };
    if (applyUrl && !/^https?:\/\/\S+$/i.test(applyUrl)) return { error: 'Link lamaran harus URL http(s).' };
    if (!((applyViaEmail && applyEmail) || applyUrl)) return { error: 'Minimal satu cara melamar wajib diisi (email dan/atau link eksternal).' };
    // P5: showExternalApply mengontrol apakah cara eksternal ini TAMPIL
    // di portal publik sebagai fallback (default: tidak tampil).
    const showExternalApply = merged.showExternalApply === true || merged.showExternalApply === 'true';
    return {
      value: {
        title, description,
        showExternalApply,
        qualifications: cleanStr(merged.qualifications, 5000),
        salaryMin, salaryMax, location: cleanStr(merged.location, 200),
        workMode, employmentType, classification: cleanStr(merged.classification, 100),
        image,
        applyViaEmail, applyEmail, applyUrl,
        publishDate, closeDate
      }
    };
  }

  // ============ LOWONGAN: kelola HRIS (HR/SUPERADMIN) ============
  // Rute /api/hr/* TIDAK memakai prefiks portal sehingga requireAuth global
  // berlaku; requireRoles menegaskan peran (pola yang sama dengan rute
  // settings/trainings di server.js).
  const hrisHR = ctx.requireRoles('HR', 'SUPERADMIN');
  app.get('/api/hr/portal-jobs', hrisHR, (req, res) => {
    const t = today();
    let list = db.find('portal_jobs', j => j.companyId === INTERNAL_COMPANY_ID);
    if (req.query.status) list = list.filter(j => computeJobStatus(j, t) === String(req.query.status).toUpperCase());
    list = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(paginate(req, res, list.map(j => ownerJobView(j, t))));
  });
  app.post('/api/hr/portal-jobs', hrisHR, (req, res) => {
    const { value, error } = validateJobInput(req.body, null);
    if (error) return res.error(error, 400);
    const job = db.insert('portal_jobs', { companyId: INTERNAL_COMPANY_ID, status: 'DRAF', ...value });
    recordAuditEvent(req, 'PORTAL_JOB_CREATED', 'portal_job', job.id, { title: job.title });
    res.success(ownerJobView(job, today()), 'Lowongan tersimpan sebagai draf.');
  });
  app.get('/api/hr/portal-jobs/:id', hrisHR, (req, res) => {
    const job = db.findById('portal_jobs', req.params.id);
    if (!job || job.companyId !== INTERNAL_COMPANY_ID) return res.error('Lowongan tidak ditemukan.', 404);
    res.success(ownerJobView(job, today()));
  });
  app.patch('/api/hr/portal-jobs/:id', hrisHR, (req, res) => {
    const job = db.findById('portal_jobs', req.params.id);
    if (!job || job.companyId !== INTERNAL_COMPANY_ID) return res.error('Lowongan tidak ditemukan.', 404);
    const { value, error } = validateJobInput(req.body, job);
    if (error) return res.error(error, 400);
    const updated = db.update('portal_jobs', job.id, value);
    recordAuditEvent(req, 'PORTAL_JOB_UPDATED', 'portal_job', job.id, { title: updated.title });
    res.success(ownerJobView(updated, today()), 'Lowongan diperbarui.');
  });
  function hrisJobTransition(fromStatus, toStatus, auditAction, verb) {
    return (req, res) => {
      const job = db.findById('portal_jobs', req.params.id);
      if (!job || job.companyId !== INTERNAL_COMPANY_ID) return res.error('Lowongan tidak ditemukan.', 404);
      if (toStatus === 'DITUTUP' && job.status === 'DITUTUP') return res.error('Lowongan sudah ditutup.', 400);
      if (fromStatus && job.status !== fromStatus) return res.error(`Hanya lowongan ${fromStatus} yang bisa ${verb} (status: ${job.status}).`, 400);
      const t = today();
      const patch = { status: toStatus };
      if (toStatus === 'AKTIF') {
        if (job.closeDate < t) return res.error('Tanggal tutup sudah lewat. Perpanjang tanggal tutup dulu.', 400);
        if (job.publishDate > t) patch.publishDate = t; // aktif = tayang sekarang
      }
      if (toStatus === 'AKTIF' && req.body.closeDate) {
        const closeDate = String(req.body.closeDate);
        if (!isDateStr(closeDate) || closeDate < t) return res.error('Tanggal tutup baru tidak valid (minimal hari ini).', 400);
        patch.closeDate = closeDate;
      }
      const updated = db.update('portal_jobs', job.id, patch);
      recordAuditEvent(req, auditAction, 'portal_job', job.id, { title: updated.title, status: updated.status });
      if (toStatus === 'AKTIF') notifyJobAlerts(updated); // P5: job alert
      res.success(ownerJobView(updated, t), `Lowongan ${verb}.`);
    };
  }
  app.post('/api/hr/portal-jobs/:id/activate', hrisHR, hrisJobTransition('DRAF', 'AKTIF', 'PORTAL_JOB_ACTIVATED', 'diaktifkan'));
  app.post('/api/hr/portal-jobs/:id/close', hrisHR, hrisJobTransition(null, 'DITUTUP', 'PORTAL_JOB_CLOSED', 'ditutup'));
  app.post('/api/hr/portal-jobs/:id/republish', hrisHR, (req, res) => {
    const job = db.findById('portal_jobs', req.params.id);
    if (!job || job.companyId !== INTERNAL_COMPANY_ID) return res.error('Lowongan tidak ditemukan.', 404);
    if (job.status !== 'DITUTUP') return res.error('Hanya lowongan DITUTUP yang bisa dipasang ulang.', 400);
    const t = today();
    const closeDate = req.body.closeDate ? String(req.body.closeDate) : addDaysStr(t, 30);
    if (!isDateStr(closeDate) || closeDate < t) return res.error('Tanggal tutup baru tidak valid (minimal hari ini).', 400);
    const updated = db.update('portal_jobs', job.id, { status: 'AKTIF', publishDate: t, closeDate });
    recordAuditEvent(req, 'PORTAL_JOB_REPUBLISHED', 'portal_job', job.id, { title: updated.title });
    notifyJobAlerts(updated); // P5: job alert (dedup per pelamar+lowongan)
    res.success(ownerJobView(updated, t), 'Lowongan tayang kembali.');
  });

  // ============ LOWONGAN: publik (tanpa akun) ============
  app.get('/api/portal/jobs', (req, res) => {
    const t = today();
    const company = internalCompanyView(db);
    const q = String(req.query.q || '').trim().toLowerCase();
    const location = String(req.query.location || '').trim().toLowerCase();
    const classification = String(req.query.classification || '').trim().toLowerCase();
    const workMode = String(req.query.workMode || '').trim();
    const employmentType = String(req.query.employmentType || '').trim();
    const minSalary = req.query.minSalary !== undefined && req.query.minSalary !== '' ? Number(req.query.minSalary) : null;
    let list = db.find('portal_jobs', j => j.companyId === INTERNAL_COMPANY_ID).filter(job => {
      if (computeJobStatus(job, t) !== 'AKTIF') return false;
      if (q && !`${job.title} ${job.description} ${job.qualifications || ''} ${company.name}`.toLowerCase().includes(q)) return false;
      if (location && !String(job.location || '').toLowerCase().includes(location)) return false;
      if (classification && !String(job.classification || '').toLowerCase().includes(classification)) return false;
      if (workMode && job.workMode !== workMode) return false;
      if (employmentType && job.employmentType !== employmentType) return false;
      if (minSalary !== null && !Number.isNaN(minSalary)) {
        const top = job.salaryMax ?? job.salaryMin;
        if (top === null || top === undefined || top < minSalary) return false;
      }
      return true;
    });
    list = list.sort((a, b) => String(b.publishDate || '').localeCompare(String(a.publishDate || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(paginate(req, res, list.map(job => publicJobView(job, company, t))));
  });

  app.get('/api/portal/jobs/:id', (req, res) => {
    const job = db.findById('portal_jobs', req.params.id);
    if (!job || job.companyId !== INTERNAL_COMPANY_ID) return res.error('Lowongan tidak ditemukan.', 404);
    const t = today();
    const computed = computeJobStatus(job, t);
    if (computed === 'DRAF' || computed === 'TERJADWAL') return res.error('Lowongan tidak ditemukan.', 404);
    // AKTIF -> tampil penuh; DITUTUP -> tampil sebagai Ditutup (link lama).
    res.success(publicJobView(job, internalCompanyView(db), t));
  });

  // Profil perusahaan internal + lowongan AKTIF-nya (satu-satunya perusahaan
  // di portal; rute lama /api/portal/companies/:id sudah tidak ada).
  app.get('/api/portal/company', (req, res) => {
    const company = internalCompanyView(db);
    const t = today();
    const jobs = db.find('portal_jobs', j => j.companyId === INTERNAL_COMPANY_ID && computeJobStatus(j, t) === 'AKTIF')
      .sort((a, b) => String(b.publishDate || '').localeCompare(String(a.publishDate || '')));
    res.success({ ...company, jobs: jobs.map(j => publicJobView(j, company, t)) });
  });

  // ============ LAPORAN LOWONGAN (TANPA AKUN) ============
  // Pencari kerja belum punya akun (akun pelamar hadir di P3), jadi laporan
  // pun tanpa akun — formulir meminta nama + email pelapor. Anti-spam:
  // pembatas laju per IP+lowongan (maks 3/jam) + satu laporan OPEN per
  // email+lowongan.
  app.post('/api/portal/jobs/:id/report', (req, res) => {
    const job = db.findById('portal_jobs', req.params.id);
    if (!job || job.companyId !== INTERNAL_COMPANY_ID) return res.error('Lowongan tidak ditemukan.', 404);
    const computed = computeJobStatus(job, today());
    if (computed === 'DRAF' || computed === 'TERJADWAL') return res.error('Lowongan tidak ditemukan.', 404);
    const reporterName = cleanStr(req.body.reporterName, 100);
    const reporterEmail = String(req.body.reporterEmail || '').trim().toLowerCase();
    const reason = cleanStr(req.body.reason, 200);
    if (!reporterName) return res.error('Nama pelapor wajib diisi.', 400);
    if (!isEmail(reporterEmail)) return res.error('Email pelapor tidak valid.', 400);
    if (!reason) return res.error('Alasan laporan wajib diisi.', 400);
    const ip = clientIp(req);
    const rateKey = ip + '|' + job.id;
    const now = Date.now();
    const hits = (reportRate.get(rateKey) || []).filter(t => now - t < 3600000);
    if (hits.length >= 3) return res.error('Terlalu banyak laporan dari perangkat ini. Coba lagi nanti.', 429);
    hits.push(now);
    reportRate.set(rateKey, hits);
    const dup = db.findOne('portal_reports', r => r.jobId === job.id && r.reporterEmail === reporterEmail && r.status === 'OPEN');
    if (dup) return res.error('Laporan Anda untuk lowongan ini masih dalam peninjauan.', 409);
    const report = db.insert('portal_reports', {
      jobId: job.id, companyId: INTERNAL_COMPANY_ID, reporterAccountId: null,
      reporterType: 'PUBLIC', reporterName, reporterEmail,
      reason, details: cleanStr(req.body.details, 2000), status: 'OPEN', adminNote: ''
    });
    res.success(report, 'Laporan terkirim dan akan ditinjau admin.');
  });

  // ============ ADMIN PORTAL (HRIS saja): ringkasan, lowongan, laporan ============
  app.get('/api/portal/admin/summary', requireHrisHR, (req, res) => {
    const t = today();
    const jobsByStatus = {};
    for (const j of db.find('portal_jobs', j => j.companyId === INTERNAL_COMPANY_ID)) { const s = computeJobStatus(j, t); jobsByStatus[s] = (jobsByStatus[s] || 0) + 1; }
    const openReports = db.find('portal_reports', r => r.status === 'OPEN').length;
    res.success({ jobsByStatus, openReports, totalJobs: db.find('portal_jobs', j => j.companyId === INTERNAL_COMPANY_ID).length });
  });
  app.get('/api/portal/admin/jobs', requireHrisHR, (req, res) => {
    const t = today();
    const company = internalCompanyView(db);
    let list = db.find('portal_jobs', j => j.companyId === INTERNAL_COMPANY_ID);
    if (req.query.status) list = list.filter(j => computeJobStatus(j, t) === String(req.query.status).toUpperCase());
    list = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(paginate(req, res, list.map(j => ({ ...ownerJobView(j, t), companyName: company.name || '' }))));
  });
  app.get('/api/portal/admin/reports', requireHrisHR, (req, res) => {
    let list = db.find('portal_reports');
    if (req.query.status) list = list.filter(r => r.status === String(req.query.status).toUpperCase());
    if (req.query.jobId) list = list.filter(r => r.jobId === String(req.query.jobId));
    list = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(paginate(req, res, list));
  });
  app.patch('/api/portal/admin/reports/:id', requireHrisHR, (req, res) => {
    const report = db.findById('portal_reports', req.params.id);
    if (!report) return res.error('Laporan tidak ditemukan.', 404);
    const updates = {};
    if (req.body.status !== undefined) {
      if (!REPORT_STATUSES.includes(String(req.body.status).toUpperCase())) return res.error('Status laporan tidak dikenal.', 400);
      updates.status = String(req.body.status).toUpperCase();
    }
    if (req.body.adminNote !== undefined) updates.adminNote = cleanStr(req.body.adminNote, 1000);
    const updated = db.update('portal_reports', report.id, updates);
    recordAuditEvent(req, 'PORTAL_REPORT_REVIEW', 'portal_report', report.id, { status: updated.status });
    res.success(updated, 'Laporan diperbarui.');
  });

  // ============ JOB ALERT (P5) ============
  // Kriteria tersimpan pelamar; saat lowongan AKTIF (activate/republish),
  // pelamar yang kriterianya cocok menerima notifikasi portal (satu
  // notifikasi per pelamar+lowongan — dedup via refId). Email alert
  // menunggu SMTP (sama seperti aktivasi email P4b).
  function alertMatchesJob(alert, job) {
    if (alert.keyword) {
      const hay = `${job.title} ${job.description} ${job.classification || ''}`.toLowerCase();
      if (!hay.includes(String(alert.keyword).toLowerCase())) return false;
    }
    if (alert.location && !String(job.location || '').toLowerCase().includes(String(alert.location).toLowerCase())) return false;
    if (alert.classification && String(job.classification || '').toLowerCase() !== String(alert.classification).toLowerCase()) return false;
    if (alert.workMode && job.workMode !== alert.workMode) return false;
    return true;
  }
  function notifyJobAlerts(job) {
    for (const alert of db.find('portal_job_alerts')) {
      if (!alertMatchesJob(alert, job)) continue;
      const exists = db.findOne('portal_notifications', n => n.applicantId === alert.applicantId && n.refId === job.id && n.type === 'JOB_ALERT');
      if (exists) continue;
      db.insert('portal_notifications', {
        applicantId: alert.applicantId, type: 'JOB_ALERT',
        title: 'Lowongan baru yang cocok', body: `${job.title} — ${job.location || ''}`,
        refId: job.id, isRead: false
      });
    }
  }

  // ============ PELAMAR (P3): akun + profil + apply ============
  // Sesi pelamar kind:'applicant' di Map yang sama (demo:false -> database
  // real, sesuai resolver). Token pelamar DITOLAK endpoint HRIS oleh
  // currentUser (server.js) — dan token HRIS ditolak di sini karena kind
  // sesinya bukan 'applicant'.
  function currentApplicant(req) {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const session = sessions.get(token);
    if (!session || session.kind !== 'applicant' || session.expiresAt <= Date.now()) {
      if (session && session.expiresAt <= Date.now()) sessions.delete(token);
      return null;
    }
    const acc = db.findById('portal_applicants', session.applicantId);
    if (!acc || acc.status === 'DISABLED') return null;
    return { ...acc, sessionToken: token };
  }
  function requireApplicantAuth(req, res, next) {
    const acc = currentApplicant(req);
    if (!acc) return res.error('Unauthorized', 401);
    req.applicant = acc;
    // Identitas sintetis untuk audit (pola yang sama dengan admin portal lama).
    req.user = { id: 'applicant:' + acc.id, name: acc.name || 'Pelamar', role: 'APPLICANT' };
    return next();
  }

  // CAPTCHA publik (tanpa akun): soal hitung sekali pakai.
  app.get('/api/portal/captcha', (req, res) => {
    res.success(newCaptcha());
  });

  // P4: terbitkan token aktivasi acak + antrekan email aktivasi untuk satu
  // pelamar. Token TIDAK PERNAH dikembalikan ke klien lewat respons API —
  // satu-satunya salurannya adalah badan email di outbox. Bila SMTP belum
  // dikonfigurasi, outbox mencatat NOT_CONFIGURED (tidak pernah dipalsukan
  // sebagai terkirim) dan aktivasi manual HR tetap menjadi cadangan.
  function issueActivationEmail(acc) {
    const token = crypto.randomBytes(32).toString('hex');
    const updated = db.update('portal_applicants', acc.id, {
      activationToken: sha256Hex(token), activationExpiresAt: Date.now() + ACTIVATION_TTL_MS
    });
    if (typeof enqueueOutbox === 'function') {
      enqueueOutbox('EMAIL', acc.email, 'Aktivasi Akun Portal Lowongan Xera HR',
        'Halo ' + (acc.name || '') + ',\n\nKlik tautan berikut untuk mengaktifkan akun portal lowongan Xera HR Anda:\n'
        + ACTIVATION_LINK_BASE + token
        + '\n\nTautan berlaku 24 jam. Bila Anda tidak merasa mendaftar, abaikan email ini.'
        + '\n\nBila tautan kedaluwarsa, minta tautan baru dari halaman aktivasi portal atau minta aktivasi manual ke tim HR.',
        'activation', acc.id);
    }
    if (typeof dispatchOutbox === 'function') dispatchOutbox();
    return updated;
  }
  function resendRateOk(email, ip) {
    const now = Date.now();
    const byEmail = (resendRate.get('e:' + email) || []).filter(t => now - t < 3600000);
    if (byEmail.length >= 3) return false;
    const byIp = (resendRate.get('ip:' + ip) || []).filter(t => now - t < 3600000);
    if (byIp.length >= 10) return false;
    byEmail.push(now); resendRate.set('e:' + email, byEmail);
    byIp.push(now); resendRate.set('ip:' + ip, byIp);
    return true;
  }

  app.post('/api/portal/applicants/register', (req, res) => {
    const ip = clientIp(req);
    const now = Date.now();
    const hits = (registerRate.get(ip) || []).filter(t => now - t < 3600000);
    if (hits.length >= REGISTER_IP_PER_HOUR) return res.error('Terlalu banyak pendaftaran dari perangkat ini. Coba lagi nanti.', 429);
    hits.push(now);
    registerRate.set(ip, hits);
    if (honeypotTripped(req.body)) return res.error('Pendaftaran gagal.', 400);
    if (!verifyCaptcha(req.body)) return res.error('Jawaban verifikasi manusia tidak sesuai. Coba lagi.', 400);
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = req.body.password;
    const name = cleanStr(req.body.name, 100);
    const phone = cleanStr(req.body.phone, 30);
    if (!isEmail(email)) return res.error('Format email tidak valid.', 400);
    if (!password || String(password).length < 8) return res.error('Kata sandi minimal 8 karakter.', 400);
    if (String(password).length > 128) return res.error('Kata sandi maksimal 128 karakter.', 400);
    if (!name) return res.error('Nama wajib diisi.', 400);
    // Persetujuan UU PDP: pemrosesan lamaran WAJIB dicentang; talent pool
    // opsional dan terpisah. Dua persetujuan ini dicatat (bukan sekadar
    // dicentang di klien).
    if (req.body.consentApplication !== true) return res.error('Centang persetujuan pemrosesan data untuk lamaran.', 400);
    // Anti-enumerasi email (P4): email yang sudah terdaftar menjawab
    // respons SAMA seperti pendaftaran baru — tidak ada akun kedua yang
    // dibuat, dan penyerang tidak bisa membedakan. Bila akun lama itu
    // masih menunggu aktivasi, tautannya diam-diam diperbarui + email
    // dikirim ulang (respons tetap sama).
    const existing = db.findOne('portal_applicants', a => a.email.toLowerCase() === email);
    if (existing) {
      if (existing.status === 'PENDING_ACTIVATION') issueActivationEmail(existing);
      return res.success(null, 'Akun pelamar dibuat. Cek email Anda untuk tautan aktivasi (berlaku 24 jam); bila tidak ada email, kirim ulang dari halaman aktivasi atau minta aktivasi manual ke tim HR.');
    }
    const acc = db.insert('portal_applicants', {
      email, passwordHash: hashPassword(password), name, phone,
      education: '', cv: null, status: 'PENDING_ACTIVATION',
      activationToken: null, activationExpiresAt: null,
      consents: { application: true, talentPool: req.body.consentTalentPool === true, at: new Date().toISOString() }
    });
    // P4: tautan aktivasi mandiri via email (aktivasi manual HR tetap ada
    // sebagai cadangan bila email tidak sampai / SMTP belum dikonfigurasi).
    issueActivationEmail(acc);
    res.success(sanitizeApplicant(acc), 'Akun pelamar dibuat. Cek email Anda untuk tautan aktivasi (berlaku 24 jam); bila tidak ada email, kirim ulang dari halaman aktivasi atau minta aktivasi manual ke tim HR.');
  });

  // P4: aktivasi mandiri via token dari email. Token sekali pakai (dihapus
  // saat berhasil), kedaluwarsa 24 jam, dan tidak pernah dikembalikan ke
  // klien lewat respons apa pun.
  app.post('/api/portal/applicants/activate-by-token', (req, res) => {
    const token = String((req.body || {}).token || '').trim();
    if (!token) return res.error('Tautan aktivasi tidak valid.', 400);
    const acc = db.findOne('portal_applicants', a => tokenMatches(a.activationToken, token));
    if (!acc) return res.error('Tautan aktivasi tidak valid atau sudah digunakan.', 400);
    if (acc.status === 'DISABLED') return res.error('Tautan aktivasi tidak valid.', 400);
    if (acc.status === 'ACTIVE') {
      db.update('portal_applicants', acc.id, { activationToken: null, activationExpiresAt: null });
      return res.success(sanitizeApplicant(acc), 'Akun sudah aktif. Silakan masuk.');
    }
    if (!acc.activationExpiresAt || acc.activationExpiresAt <= Date.now()) {
      return res.error('Tautan aktivasi sudah kedaluwarsa. Minta tautan baru lewat kirim ulang di halaman aktivasi.', 400);
    }
    const updated = db.update('portal_applicants', acc.id, { status: 'ACTIVE', activationToken: null, activationExpiresAt: null });
    recordAuditEvent(req, 'PORTAL_APPLICANT_ACTIVATED_VIA_EMAIL', 'portal_applicant', acc.id, { email: acc.email });
    res.success(sanitizeApplicant(updated), 'Akun berhasil diaktifkan. Silakan masuk dan melengkapi profil Anda.');
  });

  // P4: kirim ulang tautan aktivasi. Respons SELALU generik (sama untuk
  // email terdaftar, belum terdaftar, maupun sudah aktif) supaya tidak
  // membocorkan apakah email ada di database. Laju dibatasi 3/jam per
  // email + 10/jam per IP; saat dibatasi pun jawabannya tetap generik.
  app.post('/api/portal/applicants/resend-activation', (req, res) => {
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const ip = clientIp(req);
    const generic = 'Bila email terdaftar dan belum aktif, tautan aktivasi baru telah dikirim ke email tersebut.';
    if (!isEmail(email)) return res.success(null, generic);
    if (!resendRateOk(email, ip)) return res.success(null, generic);
    const acc = db.findOne('portal_applicants', a => a.email.toLowerCase() === email);
    if (acc && acc.status === 'PENDING_ACTIVATION') issueActivationEmail(acc);
    res.success(null, generic);
  });

  // 29 Okt 2026 (perubahan login 2/3): lupa password KHUSUS akun pelamar
  // portal (bukan akun HRIS). Pola mengikuti aktivasi P4: respons selalu
  // generik, token acak sekali pakai, tidak pernah dikembalikan ke klien.
  // Bedanya: masa berlaku 1 jam (bukan 24 jam) + pembatas laju sendiri
  // (peta terpisah, bentuk sama: 3/jam per email + 10/jam per IP).
  const forgotRate = new Map();
  const RESET_TTL_MS = 1 * 3600 * 1000;
  const RESET_LINK_BASE = 'https://recruitment.xerahris.cloud/#/reset-password?token=';
  function forgotRateOk(email, ip) {
    const now = Date.now();
    const byEmail = (forgotRate.get('e:' + email) || []).filter(t => now - t < 3600000);
    if (byEmail.length >= 3) return false;
    const byIp = (forgotRate.get('ip:' + ip) || []).filter(t => now - t < 3600000);
    if (byIp.length >= 10) return false;
    byEmail.push(now); forgotRate.set('e:' + email, byEmail);
    byIp.push(now); forgotRate.set('ip:' + ip, byIp);
    return true;
  }
  function issueResetEmail(acc) {
    const token = crypto.randomBytes(32).toString('hex');
    const updated = db.update('portal_applicants', acc.id, {
      resetToken: sha256Hex(token), resetExpiresAt: Date.now() + RESET_TTL_MS
    });
    if (typeof enqueueOutbox === 'function') {
      // Format profesional (perintah user 29 Okt 2026, standar yang sama
      // dengan undangan psikotes & interview: salam resmi, tombol HTML,
      // masa berlaku jelas, penutup Tim Rekrutmen). Subjek dipertahankan
      // seperti semula agar tetap dikenali penerima & filter email mereka.
      const link = RESET_LINK_BASE + token;
      const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const textBody = [
        `Yth. Bapak/Ibu ${acc.name || ''},`,
        '',
        'Kami menerima permintaan untuk mengatur ulang kata sandi akun Portal Lowongan Xera HR Anda. Klik tautan berikut untuk membuat kata sandi baru:',
        '',
        link,
        '',
        'Tautan berlaku 1 jam dan hanya bisa dipakai sekali. Bila tautan kedaluwarsa, minta tautan baru dari halaman lupa password portal.',
        '',
        'Bila Anda tidak merasa meminta reset kata sandi, abaikan email ini. Kata sandi Anda tidak akan berubah selama tautan di atas tidak digunakan.',
        '',
        'Hormat kami,',
        'Tim Rekrutmen',
        'Xera HR',
        'https://recruitment.xerahris.cloud'
      ].join('\n');
      const htmlBody = [
        '<div style="margin:0; padding:24px 12px; background:#f1f5f9; font-family:Arial, Helvetica, sans-serif; color:#0f172a;">',
        '<div style="max-width:600px; margin:0 auto; background:#ffffff; border-radius:12px; overflow:hidden; border:1px solid #e2e8f0;">',
        '<div style="background:#29246C; padding:20px 28px;"><span style="color:#ffffff; font-size:20px; font-weight:bold;">Xera HR</span><span style="color:#c7d2fe; font-size:13px; display:block; margin-top:2px;">Portal Lowongan</span></div>',
        '<div style="padding:28px;">',
        `<p style="margin:0 0 14px; font-size:15px;">Yth. Bapak/Ibu <b>${escHtml(acc.name || '')}</b>,</p>`,
        '<p style="margin:0 0 14px; font-size:15px; line-height:1.6;">Kami menerima permintaan untuk mengatur ulang kata sandi akun Portal Lowongan Xera HR Anda. Klik tombol berikut untuk membuat kata sandi baru:</p>',
        `<div style="text-align:center; margin:24px 0;"><a href="${link}" style="display:inline-block; background:#29246C; color:#ffffff; text-decoration:none; font-weight:bold; font-size:15px; padding:13px 30px; border-radius:9px;">Atur Ulang Kata Sandi</a></div>`,
        '<p style="margin:0 0 14px; font-size:14px; line-height:1.6;">Tautan berlaku <b>1 jam</b> dan hanya bisa dipakai <b>sekali</b>. Bila tautan kedaluwarsa, minta tautan baru dari halaman lupa password portal.</p>',
        '<p style="margin:0 0 14px; font-size:14px; line-height:1.6;">Bila Anda tidak merasa meminta reset kata sandi, abaikan email ini. Kata sandi Anda tidak akan berubah selama tautan di atas tidak digunakan.</p>',
        `<p style="margin:0; font-size:13px; color:#475569; line-height:1.6;">Apabila tombol di atas tidak berfungsi, salin tautan berikut ke browser Anda:<br><a href="${link}" style="color:#0171BF; word-break:break-all;">${link}</a></p>`,
        '</div>',
        '<div style="padding:18px 28px; background:#f8fafc; border-top:1px solid #e2e8f0; font-size:12.5px; color:#64748b; line-height:1.6;">Email ini dikirim otomatis oleh sistem Xera HR.<br><br>Hormat kami,<br><b style="color:#0f172a;">Tim Rekrutmen Xera HR</b></div>',
        '</div></div>'
      ].join('');
      enqueueOutbox('EMAIL', acc.email, 'Reset Kata Sandi Portal Lowongan Xera HR', textBody, 'password_reset', acc.id, htmlBody);
    }
    if (typeof dispatchOutbox === 'function') dispatchOutbox();
    return updated;
  }
  app.post('/api/portal/applicants/forgot-password', (req, res) => {
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const ip = clientIp(req);
    const generic = 'Bila email terdaftar, tautan reset kata sandi telah dikirim ke email tersebut.';
    if (!isEmail(email)) return res.success(null, generic);
    if (!forgotRateOk(email, ip)) return res.success(null, generic);
    const acc = db.findOne('portal_applicants', a => a.email.toLowerCase() === email);
    // Akun DISABLED tidak dikirimi tautan (tapi respons tetap generik).
    if (acc && acc.status !== 'DISABLED') issueResetEmail(acc);
    res.success(null, generic);
  });
  app.post('/api/portal/applicants/reset-password', (req, res) => {
    const token = String((req.body || {}).token || '').trim();
    const newPassword = (req.body || {}).newPassword;
    if (!token) return res.error('Tautan reset tidak valid atau sudah digunakan.', 400);
    const acc = db.findOne('portal_applicants', a => tokenMatches(a.resetToken, token));
    if (!acc || acc.status === 'DISABLED') return res.error('Tautan reset tidak valid atau sudah digunakan.', 400);
    if (!acc.resetExpiresAt || acc.resetExpiresAt <= Date.now()) {
      return res.error('Tautan reset sudah kedaluwarsa. Minta tautan baru lewat lupa password.', 400);
    }
    if (!newPassword || String(newPassword).length < 8) return res.error('Kata sandi baru minimal 8 karakter.', 400);
    if (String(newPassword).length > 128) return res.error('Kata sandi baru maksimal 128 karakter.', 400);
    db.update('portal_applicants', acc.id, {
      passwordHash: hashPassword(newPassword), resetToken: null, resetExpiresAt: null
    });
    // Sesi lama dicabut: kata sandi baru berarti semua perangkat login ulang.
    for (const [t, s] of sessions) { if (s.kind === 'applicant' && s.applicantId === acc.id) sessions.delete(t); }
    recordAuditEvent(req, 'PORTAL_APPLICANT_PASSWORD_RESET', 'portal_applicant', acc.id, { email: acc.email });
    res.success(null, 'Kata sandi berhasil direset. Silakan masuk dengan kata sandi baru.');
  });

  // 29 Okt 2026 (perubahan login 3/3): masuk dengan Google (OAuth 2.0,
  // KHUSUS akun pelamar portal). Kredensial disimpan di settings id
  // 'portal-google' (pola sama seperti SMTP: diedit superadmin lewat
  // /api/settings/notifications, TIDAK PERNAH dikembalikan ke klien).
  // Redirect URI tetap (didaftarkan di Google Cloud Console):
  // https://xerahris.cloud/api/portal/applicants/google/callback
  // Seam uji: GOOGLE_OAUTH_TOKEN_URL / GOOGLE_OAUTH_USERINFO_URL (default
  // endpoint Google) agar harness scratch bisa memakai server OAuth tiruan.
  const GOOGLE_CALLBACK_URL = 'https://xerahris.cloud/api/portal/applicants/google/callback';
  const GOOGLE_TOKEN_URL = process.env.GOOGLE_OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token';
  const GOOGLE_USERINFO_URL = process.env.GOOGLE_OAUTH_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo';
  const googleStates = new Map(); // state -> expiresAt (sekali pakai, 10 menit)
  function getGoogleConfig() {
    const s = db.findOne('settings', x => x.id === 'portal-google') || {};
    return { clientId: s.clientId || '', clientSecret: s.clientSecret || '' };
  }
  function googleConfigured() {
    const c = getGoogleConfig();
    return !!(c.clientId && c.clientSecret);
  }
  function issueApplicantSession(acc) {
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, {
      kind: 'applicant', applicantId: acc.id, demo: false,
      createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS,
      ip: 'google-oauth'
    });
    return token;
  }
  // Konfigurasi publik: hanya boolean, tanpa rahasia apa pun. Dipakai
  // halaman login untuk menampilkan tombol Google HANYA bila sudah
  // dikonfigurasi (tidak pernah ada tombol mati).
  app.get('/api/portal/google-config', (req, res) => {
    res.success({ googleConfigured: googleConfigured() });
  });
  app.get('/api/portal/applicants/google/start', (req, res) => {
    const fail = 'https://xerahris.cloud/portal.html#/masuk?google=not_configured';
    if (!googleConfigured()) { res.writeHead(302, { Location: fail }); return res.end(); }
    const state = crypto.randomBytes(32).toString('hex');
    googleStates.set(state, Date.now() + 600000);
    const q = new URLSearchParams({
      client_id: getGoogleConfig().clientId,
      redirect_uri: GOOGLE_CALLBACK_URL,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      access_type: 'online',
      prompt: 'select_account'
    });
    res.writeHead(302, { Location: 'https://accounts.google.com/o/oauth2/v2/auth?' + q.toString() });
    return res.end();
  });
  app.get('/api/portal/applicants/google/callback', async (req, res) => {
    const toLogin = code => { res.writeHead(302, { Location: 'https://xerahris.cloud/portal.html#/masuk?google=' + code }); return res.end(); };
    try {
      if (req.query.error) return toLogin('denied');
      const state = String(req.query.state || '');
      const code = String(req.query.code || '');
      const expiresAt = googleStates.get(state);
      googleStates.delete(state);
      if (!state || !expiresAt || expiresAt <= Date.now() || !code) return toLogin('bad_state');
      if (!googleConfigured()) return toLogin('not_configured');
      const cfg = getGoogleConfig();
      // Tukar code -> token akses.
      const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code, client_id: cfg.clientId, client_secret: cfg.clientSecret,
          redirect_uri: GOOGLE_CALLBACK_URL, grant_type: 'authorization_code'
        }).toString()
      });
      if (!tokenRes.ok) return toLogin('failed');
      const tokenJson = await tokenRes.json();
      if (!tokenJson.access_token) return toLogin('failed');
      // Ambil identitas terverifikasi Google.
      const meRes = await fetch(GOOGLE_USERINFO_URL, {
        headers: { Authorization: 'Bearer ' + tokenJson.access_token }
      });
      if (!meRes.ok) return toLogin('failed');
      const info = await meRes.json();
      const email = String(info.email || '').trim().toLowerCase();
      if (!email) return toLogin('failed');
      // Akun baru via Google langsung ACTIVE karena emailnya sudah
      // diverifikasi Google (verified_email eksplisit false -> tolak).
      if (info.verified_email === false) return toLogin('failed');
      let acc = db.findOne('portal_applicants', a => a.email.toLowerCase() === email);
      if (acc && acc.status === 'DISABLED') return toLogin('disabled');
      if (!acc) {
        acc = db.insert('portal_applicants', {
          email, passwordHash: null, name: String(info.name || '').slice(0, 100), phone: '',
          education: '', cv: null, status: 'ACTIVE',
          activationToken: null, activationExpiresAt: null,
          resetToken: null, resetExpiresAt: null,
          consents: { application: true, talentPool: false, at: new Date().toISOString(), via: 'google' }
        });
        recordAuditEvent(req, 'PORTAL_APPLICANT_GOOGLE_SIGNUP', 'portal_applicant', acc.id, { email: acc.email });
      } else {
        recordAuditEvent(req, 'PORTAL_APPLICANT_GOOGLE_LOGIN', 'portal_applicant', acc.id, { email: acc.email });
      }
      const token = issueApplicantSession(acc);
      const me = sanitizeApplicant(acc);
      // Token diserahkan lewat halaman perantara (bukan URL): halaman ini
      // menyimpan sesi ke sessionStorage portal lalu pindah ke #/profil.
      // Fase 2-3 (M7/F-04): sessionStorage, BUKAN localStorage persisten —
      // token + profil pelamar tidak lagi bertahan melewati tutup browser.
      // CATATAN KOMPANION: frontend portal (js/portal.js getToken/setSession)
      // harus membaca sessionStorage agar sesi Google ini terbaca — itu
      // perubahan frontend pendamping di luar berkas ini.
      const safeJson = JSON.stringify(me).replace(/</g, '\\u003c');
      const html = '<!doctype html><html><head><meta charset="utf-8"><title>Masuk dengan Google</title></head><body>'
        + '<p>Masuk berhasil, mengalihkan ke profil...</p>'
        + '<script>var _me=' + safeJson + ';try{sessionStorage.setItem("xera_applicant_token",' + JSON.stringify(token) + ');'
        + 'sessionStorage.setItem("xera_applicant_me",JSON.stringify(_me));}catch(e){}'
        + 'location.replace("/portal.html#/profil");</script>'
        + '<p><a href="/portal.html#/profil">Lanjut ke profil</a></p></body></html>';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    } catch (_) {
      return toLogin('failed');
    }
  });

  // Sapuan berkala Map tantangan portal (Fase 2-3, M5): captcha sekali pakai
  // dan state OAuth Google yang kedaluwarsa dibuang berkala agar Map tidak
  // tumbuh tanpa batas oleh request publik tanpa tindak lanjut.
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of captchaChallenges) if (!v || v.expiresAt <= now) captchaChallenges.delete(k);
    for (const [k, v] of googleStates) if (!v || v <= now) googleStates.delete(k);
  }, 10 * 60 * 1000).unref();

  app.post('/api/portal/applicants/login', (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = req.body.password;
    if (!email || !password) return res.error('Email dan kata sandi wajib diisi.', 400);
    const key = `applicant:${clientIp(req)}:${email}`;
    if (!checkGlobalLoginLimit(clientIp(req))) return res.error('Terlalu banyak percobaan login dari jaringan ini. Coba lagi nanti.', 429);
    if (!checkLoginLimit(key)) return res.error('Terlalu banyak percobaan login. Coba lagi 15 menit lagi.', 429);
    const acc = db.findOne('portal_applicants', a => a.email.toLowerCase() === email);
    if (!acc || !verifyPassword(password, acc.passwordHash)) {
      // Samakan waktu respons untuk email yang tidak terdaftar (tanpa scrypt
      // akan jauh lebih cepat) — cegah enumerasi akun via timing.
      if (!acc) { try { verifyPassword(password, PORTAL_DUMMY_HASH); } catch (_) {} }
      recordLoginFailure(key);
      recordGlobalLoginFailure(clientIp(req));
      return res.error('Email atau kata sandi tidak sesuai.', 401);
    }
    if (acc.status === 'DISABLED') return res.error('Akun pelamar Anda dinonaktifkan.', 401);
    // 29 Okt 2026 (perubahan login 1/3): akun PENDING_ACTIVATION BOLEH
    // login — sesi + profil bisa dibuka agar pelamar bisa meminta kirim
    // ulang dari profil. Hanya DISABLED yang ditolak. Gerbang apply tetap
    // wajib ACTIVE (lihat /api/portal/jobs/:id/apply).
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, {
      kind: 'applicant', applicantId: acc.id, demo: false,
      createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS,
      ip: clientIp(req)
    });
    res.success({ token, expiresAt: Date.now() + SESSION_TTL_MS, user: sanitizeApplicant(acc) }, 'Login berhasil.');
  });

  app.post('/api/portal/applicants/logout', requireApplicantAuth, (req, res) => {
    sessions.delete(req.applicant.sessionToken);
    res.success(null, 'Logout berhasil.');
  });

  app.get('/api/portal/applicants/me', requireApplicantAuth, (req, res) => {
    res.success({ ...sanitizeApplicant(req.applicant), ...profileGate(req.applicant) });
  });

  app.put('/api/portal/applicants/me', requireApplicantAuth, (req, res) => {
    const updates = {};
    if (req.body.name !== undefined) {
      updates.name = cleanStr(req.body.name, 100);
      if (!updates.name) return res.error('Nama wajib diisi.', 400);
    }
    if (req.body.phone !== undefined) updates.phone = cleanStr(req.body.phone, 30);
    if (req.body.education !== undefined) updates.education = cleanStr(req.body.education, 200);
    if (req.body.talentPool !== undefined && typeof req.body.talentPool === 'boolean') {
      // Mengubah persetujuan talent pool (UU PDP): dicatat dengan stempel
      // waktu; akun lama tanpa consents ikut tercatat saat pertama kali
      // mengubahnya.
      const prev = req.applicant.consents || { application: true, talentPool: false, at: null };
      updates.consents = { ...prev, talentPool: req.body.talentPool, at: new Date().toISOString() };
    }
    if (req.body.cv !== undefined) {
      if (req.body.cv === null || req.body.cv === '') { updates.cv = null; updates.cvText = null; }
      else {
        if (!validCv(req.body.cv)) return res.error('CV tidak valid (data file, maks ~3MB).', 400);
        updates.cv = req.body.cv;
        updates.cvText = extractCvText(req.body.cv); // P5: null bila tipe tak didukung / pdftotext tak ada
      }
    }
    // Profil lengkap model portal karier: data pribadi + alamat (skalar).
    const STR_FIELDS = { birthPlace: 100, idNumber: 40, lastPosition: 200, lastCompany: 200, linkedin: 300, country: 100, province: 100, city: 100, district: 100, village: 100, rtRw: 20, address: 500, postalCode: 10 };
    for (const k of Object.keys(STR_FIELDS)) {
      if (req.body[k] !== undefined) updates[k] = cleanStr(req.body[k], STR_FIELDS[k]);
    }
    if (req.body.birthDate !== undefined) updates.birthDate = validDateStr(req.body.birthDate);
    if (req.body.gender !== undefined) updates.gender = pickEnum(req.body.gender, GENDERS);
    if (req.body.maritalStatus !== undefined) updates.maritalStatus = pickEnum(req.body.maritalStatus, MARITAL_STATUSES);
    if (req.body.idType !== undefined) updates.idType = pickEnum(req.body.idType, ID_TYPES);
    // Bagian berulang: daftar dikirim utuh per bagian, divalidasi per entri;
    // entri yang semua field-nya kosong dibuang.
    if (req.body.educations !== undefined) {
      const list = cleanEntries(req.body.educations, 10, raw => {
        const e = { id: cleanStr(raw && raw.id, 40) || ('edu_' + Math.random().toString(36).slice(2, 9)), degree: pickEnum(raw && raw.degree, DEGREES), school: cleanStr(raw && raw.school, 200), major: cleanStr(raw && raw.major, 200), gpa: cleanStr(raw && raw.gpa, 10), status: pickEnum(raw && raw.status, EDU_STATUSES), startYear: validYear(raw && raw.startYear), endYear: validYear(raw && raw.endYear) };
        return entryHasAny(e) ? e : null;
      });
      if (!list) return res.error('Data pendidikan tidak valid.', 400);
      updates.educations = list;
      updates.education = educationSummary(list);
    }
    if (req.body.experiences !== undefined) {
      const list = cleanEntries(req.body.experiences, 15, raw => {
        const e = { id: cleanStr(raw && raw.id, 40) || ('exp_' + Math.random().toString(36).slice(2, 9)), company: cleanStr(raw && raw.company, 200), location: cleanStr(raw && raw.location, 200), position: cleanStr(raw && raw.position, 200), startDate: validDateStr(raw && raw.startDate), endDate: validDateStr(raw && raw.endDate), currency: pickEnum(raw && raw.currency, CURRENCIES) || 'IDR', lastSalary: cleanStr(raw && raw.lastSalary, 20).replace(/[^0-9]/g, '') };
        return entryHasAny(e) ? e : null;
      });
      if (!list) return res.error('Data pengalaman kerja tidak valid.', 400);
      updates.experiences = list;
    }
    if (req.body.certifications !== undefined) {
      const list = cleanEntries(req.body.certifications, 15, raw => {
        const e = { id: cleanStr(raw && raw.id, 40) || ('cert_' + Math.random().toString(36).slice(2, 9)), name: cleanStr(raw && raw.name, 200), number: cleanStr(raw && raw.number, 100), description: cleanStr(raw && raw.description, 500), expiryDate: validDateStr(raw && raw.expiryDate) };
        return entryHasAny(e) ? e : null;
      });
      if (!list) return res.error('Data sertifikasi tidak valid.', 400);
      updates.certifications = list;
    }
    if (req.body.languages !== undefined) {
      const list = cleanEntries(req.body.languages, 10, raw => {
        const e = { id: cleanStr(raw && raw.id, 40) || ('lang_' + Math.random().toString(36).slice(2, 9)), language: pickEnum(raw && raw.language, LANGUAGE_NAMES), reading: pickEnum(raw && raw.reading, PROFICIENCIES), writing: pickEnum(raw && raw.writing, PROFICIENCIES), listening: pickEnum(raw && raw.listening, PROFICIENCIES), speaking: pickEnum(raw && raw.speaking, PROFICIENCIES) };
        return e.language ? e : null;
      });
      if (!list) return res.error('Data bahasa tidak valid.', 400);
      updates.languages = list;
    }
    if (req.body.organizations !== undefined) {
      const list = cleanEntries(req.body.organizations, 10, raw => {
        const e = { id: cleanStr(raw && raw.id, 40) || ('org_' + Math.random().toString(36).slice(2, 9)), name: cleanStr(raw && raw.name, 200), position: cleanStr(raw && raw.position, 200), startDate: validDateStr(raw && raw.startDate), endDate: validDateStr(raw && raw.endDate), country: cleanStr(raw && raw.country, 100), city: cleanStr(raw && raw.city, 100) };
        return entryHasAny(e) ? e : null;
      });
      if (!list) return res.error('Data organisasi tidak valid.', 400);
      updates.organizations = list;
    }
    const updated = db.update('portal_applicants', req.applicant.id, updates);
    res.success({ ...sanitizeApplicant(updated), ...profileGate(updated) }, 'Profil pelamar diperbarui.');
  });

  // ---- Dokumen pelamar (Dokumen Saya): file per kategori; kategori
  // satu-slot (CV, Foto) digantikan bila mengunggah baru. Dokumen CV selalu
  // disinkronkan ke field cv lama agar gerbang profil, pencarian isi CV,
  // dan tampilan kandidat HR tetap bekerja seperti sebelumnya.
  app.post('/api/portal/applicants/me/documents', requireApplicantAuth, (req, res) => {
    const category = String(req.body.category || '');
    if (!DOC_CATEGORIES.includes(category)) return res.error('Kategori dokumen tidak dikenal.', 400);
    const name = cleanStr(req.body.name, 200);
    if (!name) return res.error('Nama file wajib diisi.', 400);
    if (!validCv(req.body.data)) return res.error('File tidak valid (data file, maks ~3MB).', 400);
    const docs = Array.isArray(req.applicant.docs) ? req.applicant.docs.slice() : [];
    if (!DOC_SINGLE.includes(category) && docs.filter(d => d.category === category).length >= DOC_MAX_PER_CAT[category]) {
      return res.error('Jumlah dokumen untuk kategori ini sudah mencapai batas.', 400);
    }
    const doc = { id: 'doc_' + Math.random().toString(36).slice(2, 10), category, name, mime: dataUrlMime(req.body.data), size: dataUrlBytes(req.body.data), data: req.body.data, uploadedAt: new Date().toISOString() };
    const next = DOC_SINGLE.includes(category) ? [...docs.filter(d => d.category !== category), doc] : [...docs, doc];
    const updates = { docs: next };
    if (category === 'CV') { updates.cv = req.body.data; updates.cvText = extractCvText(req.body.data); }
    const updated = db.update('portal_applicants', req.applicant.id, updates);
    res.success({ documents: docsMeta(updated) }, 'Dokumen terunggah.');
  });
  app.delete('/api/portal/applicants/me/documents/:id', requireApplicantAuth, (req, res) => {
    if (req.params.id === 'legacy-cv') {
      if (!req.applicant.cv) return res.error('Dokumen tidak ditemukan.', 404);
      const updated = db.update('portal_applicants', req.applicant.id, { cv: null, cvText: null });
      return res.success({ documents: docsMeta(updated) }, 'Dokumen dihapus.');
    }
    const docs = Array.isArray(req.applicant.docs) ? req.applicant.docs : [];
    const target = docs.find(d => d.id === req.params.id);
    if (!target) return res.error('Dokumen tidak ditemukan.', 404);
    const updates = { docs: docs.filter(d => d.id !== target.id) };
    if (target.category === 'CV') { updates.cv = null; updates.cvText = null; }
    const updated = db.update('portal_applicants', req.applicant.id, updates);
    res.success({ documents: docsMeta(updated) }, 'Dokumen dihapus.');
  });

  // ---- Lamaran tersimpan (bookmark lowongan) ----
  app.get('/api/portal/applicants/saved', requireApplicantAuth, (req, res) => {
    const jobs = new Map(db.find('portal_jobs').map(j => [j.id, j]));
    const list = db.find('portal_saved_jobs', s => s.applicantId === req.applicant.id)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .map(s => { const j = jobs.get(s.jobId) || {}; return { jobId: s.jobId, savedAt: s.createdAt, jobTitle: j.title || '(lowongan tidak tersedia)', location: j.location || '', jobStatus: j.status || '' }; });
    res.success(list);
  });
  app.post('/api/portal/applicants/saved', requireApplicantAuth, (req, res) => {
    const job = db.findById('portal_jobs', String(req.body.jobId || ''));
    if (!job) return res.error('Lowongan tidak ditemukan.', 404);
    const existing = db.find('portal_saved_jobs', s => s.applicantId === req.applicant.id && s.jobId === job.id);
    if (!existing.length) db.insert('portal_saved_jobs', { applicantId: req.applicant.id, jobId: job.id });
    res.success(null, 'Lowongan disimpan.');
  });
  app.delete('/api/portal/applicants/saved/:jobId', requireApplicantAuth, (req, res) => {
    for (const s of db.find('portal_saved_jobs', x => x.applicantId === req.applicant.id && x.jobId === req.params.jobId)) db.delete('portal_saved_jobs', s.id);
    res.success(null, 'Lowongan dihapus dari simpanan.');
  });

  app.post('/api/portal/applicants/change-password', requireApplicantAuth, (req, res) => {
    if (!req.body.oldPassword || !verifyPassword(req.body.oldPassword, req.applicant.passwordHash)) return res.error('Kata sandi lama tidak sesuai.', 401);
    if (!req.body.newPassword || String(req.body.newPassword).length < 8) return res.error('Kata sandi baru minimal 8 karakter.', 400);
    if (String(req.body.newPassword).length > 128) return res.error('Kata sandi baru maksimal 128 karakter.', 400);
    db.update('portal_applicants', req.applicant.id, { passwordHash: hashPassword(req.body.newPassword) });
    res.success(null, 'Kata sandi berhasil diganti.');
  });

  app.get('/api/portal/applicants/applications', requireApplicantAuth, (req, res) => {
    const list = db.find('portal_applications', a => a.applicantId === req.applicant.id)
      .sort((a, b) => String(b.appliedAt || '').localeCompare(String(a.appliedAt || '')));
    const candidates = new Map(db.find('recruitment').map(c => [c.id, c]));
    const jobs = new Map(db.find('portal_jobs').map(j => [j.id, j]));
    res.success(list.map(a => ({ ...a, candidateStage: (candidates.get(a.candidateId) || {}).stage || '', jobLocation: (jobs.get(a.jobId) || {}).location || '' })));
  });

  // ---- Job alert: kelola pelamar ----
  app.get('/api/portal/applicants/alerts', requireApplicantAuth, (req, res) => {
    const list = db.find('portal_job_alerts', a => a.applicantId === req.applicant.id)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(list);
  });
  app.post('/api/portal/applicants/alerts', requireApplicantAuth, (req, res) => {
    const keyword = cleanStr(req.body.keyword, 100);
    const location = cleanStr(req.body.location, 200);
    const classification = cleanStr(req.body.classification, 100);
    const workMode = req.body.workMode ? String(req.body.workMode) : '';
    if (!keyword && !location && !classification && !workMode) return res.error('Isi minimal satu kriteria job alert.', 400);
    if (workMode && !WORK_MODES.includes(workMode)) return res.error('Mode kerja tidak dikenal.', 400);
    const alert = db.insert('portal_job_alerts', { applicantId: req.applicant.id, keyword, location, classification, workMode });
    res.success(alert, 'Job alert disimpan.');
  });
  app.delete('/api/portal/applicants/alerts/:id', requireApplicantAuth, (req, res) => {
    const alert = db.findById('portal_job_alerts', req.params.id);
    if (!alert || alert.applicantId !== req.applicant.id) return res.error('Job alert tidak ditemukan.', 404);
    db.delete('portal_job_alerts', alert.id);
    res.success(null, 'Job alert dihapus.');
  });
  // ---- Notifikasi portal pelamar (bell) ----
  app.get('/api/portal/applicants/notifications', requireApplicantAuth, (req, res) => {
    const list = db.find('portal_notifications', n => n.applicantId === req.applicant.id)
      .sort((a, b) => (a.isRead === b.isRead ? String(b.createdAt || '').localeCompare(String(a.createdAt || '')) : (a.isRead ? 1 : -1)))
      .slice(0, 50);
    res.success(list);
  });
  app.post('/api/portal/applicants/notifications/read-all', requireApplicantAuth, (req, res) => {
    for (const n of db.find('portal_notifications', x => x.applicantId === req.applicant.id && !x.isRead)) db.update('portal_notifications', n.id, { isRead: true });
    res.success(null, 'Semua notifikasi ditandai dibaca.');
  });
  app.post('/api/portal/applicants/notifications/:id/read', requireApplicantAuth, (req, res) => {
    const n = db.findById('portal_notifications', req.params.id);
    if (!n || n.applicantId !== req.applicant.id) return res.error('Notifikasi tidak ditemukan.', 404);
    res.success(db.update('portal_notifications', n.id, { isRead: true }));
  });

  // Unduh data sendiri (UU PDP): profil + lamaran, tanpa hash kata sandi.
  app.get('/api/portal/applicants/export', requireApplicantAuth, (req, res) => {
    const list = db.find('portal_applications', a => a.applicantId === req.applicant.id)
      .sort((a, b) => String(b.appliedAt || '').localeCompare(String(a.appliedAt || '')));
    res.success({
      exportedAt: new Date().toISOString(),
      profile: sanitizeApplicant(req.applicant),
      applications: list.map(a => ({ jobId: a.jobId, jobTitle: a.jobTitle, appliedAt: a.appliedAt }))
    });
  });

  // Hapus akun sendiri (UU PDP): akun + sesi + lamaran portal dihapus;
  // kandidat buatan portal DIANONIMKAN (riwayat tahap tetap, PII hilang);
  // kandidat manual HR hanya dilepas tautannya (data HR utuh).
  app.delete('/api/portal/applicants/me', requireApplicantAuth, (req, res) => {
    const acc = req.applicant;
    for (const [token, s] of sessions) { if (s.kind === 'applicant' && s.applicantId === acc.id) sessions.delete(token); }
    for (const a of db.find('portal_applications', x => x.applicantId === acc.id)) db.delete('portal_applications', a.id);
    for (const s of db.find('portal_saved_jobs', x => x.applicantId === acc.id)) db.delete('portal_saved_jobs', s.id);
    for (const al of db.find('portal_job_alerts', x => x.applicantId === acc.id)) db.delete('portal_job_alerts', al.id);
    for (const n of db.find('portal_notifications', x => x.applicantId === acc.id)) db.delete('portal_notifications', n.id);
    const cand = db.findOne('recruitment', c => c.applicantId === acc.id);
    if (cand) {
      if (cand.source === 'portal') {
        db.update('recruitment', cand.id, {
          name: 'Pelamar dihapus', email: '', phone: '', education: '', cv: null, applicantId: '',
          notes: (cand.notes ? cand.notes + '\n' : '') + 'Data pelamar dihapus atas permintaan pelamar (UU PDP).'
        });
      } else {
        db.update('recruitment', cand.id, { applicantId: '' });
      }
    }
    db.delete('portal_applicants', acc.id);
    recordAuditEvent(req, 'PORTAL_APPLICANT_DELETED', 'portal_applicant', acc.id, { email: acc.email });
    res.success(null, 'Akun dan data lamaran Anda telah dihapus.');
  });

  // Apply di dalam portal: gerbang profil inti -> dedup kandidat per email
  // -> satu baris lamaran per (pelamar, lowongan). Kandidat manual HR yang
  // emailnya sama DITAUTKAN (tidak diduplikasi); kandidat baru portal
  // membawa source 'portal' + applicantId + pendidikan + CV.
  app.post('/api/portal/jobs/:id/apply', requireApplicantAuth, (req, res) => {
    const acc = req.applicant;
    if (acc.status !== 'ACTIVE') return res.error('Akun Anda belum diaktivasi. Cek email untuk tautan aktivasi (berlaku 24 jam), atau kirim ulang dari halaman aktivasi.', 403);
    if (honeypotTripped(req.body)) return res.error('Pengiriman lamaran gagal.', 400);
    if (!applyRateOk(acc.id)) return res.error('Batas lamaran harian tercapai (20/hari). Coba lagi besok.', 429);
    const job = db.findById('portal_jobs', req.params.id);
    if (!job || job.companyId !== INTERNAL_COMPANY_ID) return res.error('Lowongan tidak ditemukan.', 404);
    const t = today();
    const computed = computeJobStatus(job, t);
    if (computed === 'DRAF' || computed === 'TERJADWAL') return res.error('Lowongan tidak ditemukan.', 404);
    if (computed === 'DITUTUP') return res.error('Lowongan sudah ditutup.', 400);
    const gate = profileGate(acc);
    if (!gate.complete) return res.error('Lengkapi profil inti dulu: ' + gate.missing.join(', ') + '.', 400);
    const dup = db.findOne('portal_applications', a => a.applicantId === acc.id && a.jobId === job.id);
    if (dup) return res.error('Anda sudah melamar lowongan ini.', 409);
    const emailKey = acc.email.toLowerCase();
    let candidate = db.findOne('recruitment', c => String(c.email || '').toLowerCase() === emailKey);
    if (!candidate) {
      candidate = db.insert('recruitment', {
        name: acc.name, email: acc.email, phone: acc.phone || '', position: job.title,
        stage: 'APPLIED', interviewDate: null, notes: '', ownerId: 'portal',
        source: 'portal', applicantId: acc.id, education: acc.education || '', cv: acc.cv || null
      });
      if (typeof ensurePosition === 'function') ensurePosition(job.title);
    }
    const application = db.insert('portal_applications', {
      applicantId: acc.id, candidateId: candidate.id, jobId: job.id,
      jobTitle: job.title, appliedAt: new Date().toISOString()
    });
    const line = `Melamar portal: ${job.title} (${t})`;
    db.update('recruitment', candidate.id, { notes: candidate.notes ? candidate.notes + '\n' + line : line });
    recordAuditEvent(req, 'PORTAL_APPLY', 'portal_application', application.id, { jobId: job.id, candidateId: candidate.id });
    // Notifikasi HR (P4): bell in-app untuk semua HR/SUPERADMIN aktif.
    if (typeof notifyUser === 'function') {
      for (const hr of db.find('employees', e => ['HR', 'SUPERADMIN'].includes(e.role) && e.active !== false)) {
        notifyUser(hr.id, 'PORTAL_APPLICATION', 'Lamaran portal baru', `${acc.name} melamar ${job.title}.`, candidate.id);
      }
    }
    // WhatsApp HR (B4): selain bell, HR aktif dengan nomor valid juga
    // mendapat pesan WhatsApp — sama seperti pemicu approval.
    if (typeof enqueueOutbox === 'function') {
      for (const hr of db.find('employees', e => ['HR', 'SUPERADMIN'].includes(e.role) && e.active !== false)) {
        if (typeof validWaNumber === 'function' && validWaNumber(hr.phone)) {
          const to = typeof normalizeWaNumber === 'function' ? normalizeWaNumber(hr.phone) : hr.phone;
          enqueueOutbox('WHATSAPP', to, 'Lamaran portal baru', `${acc.name} melamar ${job.title}. Buka XeraHR > Portal Lowongan > Pelamar.`, 'portal_application', application.id);
        }
      }
      if (typeof dispatchOutbox === 'function') dispatchOutbox();
    }
    res.success({ application, candidateId: candidate.id }, 'Lamaran terkirim. Tim HR akan meninjau profil Anda.');
  });

  // ============ PELAMAR: kelola HRIS ============
  app.get('/api/hr/portal-applicants', hrisHR, (req, res) => {
    let list = db.find('portal_applicants');
    if (req.query.status) list = list.filter(a => a.status === String(req.query.status).toUpperCase());
    // P5 talent pool: hanya pelamar yang menyetujui talent pool.
    if (String(req.query.talentPool || '') === 'true') list = list.filter(a => a.consents && a.consents.talentPool === true);
    // P5 pencarian: nama + pendidikan + teks CV terekstrak.
    if (req.query.q) {
      const q = String(req.query.q).trim().toLowerCase();
      if (q) list = list.filter(a => `${a.name || ''} ${a.education || ''} ${a.cvText || ''}`.toLowerCase().includes(q));
    }
    list = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(paginate(req, res, list.map(a => ({ ...sanitizeApplicant(a), ...profileGate(a) }))));
  });
  // Detail pelamar untuk HR (termasuk CV + teks CV terekstrak — daftar di
  // atas sengaja tidak membawa dataUrl CV agar ringan).
  app.get('/api/hr/portal-applicants/:id', hrisHR, (req, res) => {
    const acc = db.findById('portal_applicants', req.params.id);
    if (!acc) return res.error('Pelamar tidak ditemukan.', 404);
    res.success({ ...sanitizeApplicant(acc), ...profileGate(acc), cv: acc.cv || null, cvText: acc.cvText || null });
  });
  app.post('/api/hr/portal-applicants/:id/activate', hrisHR, (req, res) => {
    const acc = db.findById('portal_applicants', req.params.id);
    if (!acc) return res.error('Pelamar tidak ditemukan.', 404);
    if (acc.status === 'ACTIVE') return res.error('Akun sudah aktif.', 400);
    const updated = db.update('portal_applicants', acc.id, { status: 'ACTIVE', activationToken: null, activationExpiresAt: null });
    recordAuditEvent(req, 'PORTAL_APPLICANT_ACTIVATED', 'portal_applicant', acc.id, { email: acc.email });
    res.success(sanitizeApplicant(updated), 'Akun pelamar diaktifkan.');
  });
  app.post('/api/hr/portal-applicants/:id/disable', hrisHR, (req, res) => {
    const acc = db.findById('portal_applicants', req.params.id);
    if (!acc) return res.error('Pelamar tidak ditemukan.', 404);
    const updated = db.update('portal_applicants', acc.id, { status: 'DISABLED' });
    for (const [token, s] of sessions) { if (s.kind === 'applicant' && s.applicantId === acc.id) sessions.delete(token); }
    recordAuditEvent(req, 'PORTAL_APPLICANT_DISABLED', 'portal_applicant', acc.id, { email: acc.email });
    res.success(sanitizeApplicant(updated), 'Akun pelamar dinonaktifkan dan sesinya dicabut.');
  });
  // Laporan retensi (P4, UU PDP): kandidat portal yang tidak aktif > 12
  // bulan (aktivitas terakhir = max(updatedAt kandidat, lamaran terakhir)).
  // Hanya LAPORAN — penghapusan tetap ditinjau & dieksekusi HR per baris.
  app.get('/api/hr/portal-retention', hrisHR, (req, res) => {
    const cutoff = Date.now() - 365 * 86400000;
    const lastApply = new Map();
    for (const a of db.find('portal_applications')) {
      const t = Date.parse(a.appliedAt || '') || 0;
      if (t > (lastApply.get(a.candidateId) || 0)) lastApply.set(a.candidateId, t);
    }
    const rows = [];
    for (const c of db.find('recruitment', x => x.source === 'portal')) {
      const last = Math.max(Date.parse(c.updatedAt || '') || 0, lastApply.get(c.id) || 0);
      if (last && last < cutoff) {
        rows.push({
          candidateId: c.id, name: c.name, email: c.email, position: c.position,
          stage: c.stage, lastActivity: new Date(last).toISOString().slice(0, 10),
          monthsInactive: Math.floor((Date.now() - last) / (30 * 86400000))
        });
      }
    }
    rows.sort((a, b) => a.lastActivity.localeCompare(b.lastActivity));
    res.success(rows);
  });
  // Hapus kandidat portal oleh HR (hanya source 'portal') + lamaran-lamarannya.
  app.delete('/api/hr/portal-retention/:candidateId', hrisHR, (req, res) => {
    const cand = db.findById('recruitment', req.params.candidateId);
    if (!cand) return res.error('Kandidat tidak ditemukan.', 404);
    if (cand.source !== 'portal') return res.error('Hanya kandidat dari portal yang bisa dihapus lewat sini.', 400);
    for (const a of db.find('portal_applications', x => x.candidateId === cand.id)) db.delete('portal_applications', a.id);
    db.delete('recruitment', cand.id);
    recordAuditEvent(req, 'PORTAL_CANDIDATE_DELETED', 'recruitment', cand.id, { email: cand.email });
    res.success(null, 'Kandidat portal dan lamarannya dihapus.');
  });
  app.get('/api/hr/portal-applications', hrisHR, (req, res) => {
    let list = db.find('portal_applications');
    if (req.query.jobId) list = list.filter(a => a.jobId === String(req.query.jobId));
    if (req.query.applicantId) list = list.filter(a => a.applicantId === String(req.query.applicantId));
    if (req.query.candidateId) list = list.filter(a => a.candidateId === String(req.query.candidateId));
    list = list.sort((a, b) => String(b.appliedAt || '').localeCompare(String(a.appliedAt || '')));
    const applicants = new Map(db.find('portal_applicants').map(a => [a.id, a]));
    const candidates = new Map(db.find('recruitment').map(c => [c.id, c]));
    res.success(paginate(req, res, list.map(a => ({
      ...a,
      applicantEmail: (applicants.get(a.applicantId) || {}).email || '',
      applicantName: (applicants.get(a.applicantId) || {}).name || '',
      candidateStage: (candidates.get(a.candidateId) || {}).stage || ''
    }))));
  });
}

// Sapuan berkala: lowongan AKTIF yang lewat tanggal tutup -> DITUTUP.
// Dijalankan di kedua database (real + demo) karena di luar request tidak
// ada konteks; status saat dibaca tetap menjadi penjamin utama.
function closeExpiredPortalJobs(routedDb, jakartaParts) {
  const t = jakartaParts().date;
  let closed = 0;
  for (const store of [routedDb.real, routedDb.demo]) {
    if (!store) continue;
    const expired = store.find('portal_jobs', j => j.status === 'AKTIF' && j.closeDate && j.closeDate < t);
    for (const job of expired) {
      store.update('portal_jobs', job.id, { status: 'DITUTUP' });
      closed++;
    }
  }
  return closed;
}

module.exports = { registerPortal, closeExpiredPortalJobs };
