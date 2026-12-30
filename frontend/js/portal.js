// Portal Lowongan Xera HR — SPA publik (tanpa dependensi).
// MODEL INTERNAL UNTUK PUBLIC (Fase P1, 27 Okt 2026): portal hanya
// menampilkan lowongan SATU perusahaan — perusahaan pemilik HRIS ini.
// Tidak ada lagi registrasi/login perusahaan, tidak ada dasbor perusahaan,
// tidak ada dasbor admin portal. Lowongan dikelola HR dari dalam HRIS
// (menu Talent -> Portal Lowongan). Publik HANYA membaca + melapor.
// JEMBATAN P1: cara melamar masih email/link eksternal per lowongan sampai
// P3 menghadirkan apply di dalam portal.
(function () {
  'use strict';
  var API = '/api/portal';
  // Sesi pelamar TERPISAH dari sesi karyawan HRIS dan dari kunci portal lama
  // (kunci lama 'xera_portal_token' sudah mati sejak P1 — kunci baru ini
  // menghindari token usang di browser pengunjung lama ikut terbaca).
  var TOKEN_KEY = 'xera_applicant_token';
  var ME_KEY = 'xera_applicant_me';
  // Ikon mata gaya Bootstrap Icons, path sama persis dengan aplikasi HRIS:
  // mata terbuka untuk keadaan tersembunyi, mata coret untuk keadaan tampil.
  var PORTAL_ICON_EYE = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 16 16" fill="currentColor"><path d="M16 8s-3-5.5-8-5.5S0 8 0 8s3 5.5 8 5.5S16 8 16 8zM1.173 8a13.133 13.133 0 0 1 1.66-2.043C4.12 4.668 5.88 3.5 8 3.5c2.12 0 3.879 1.168 5.168 2.457A13.133 13.133 0 0 1 14.828 8c-.058.087-.122.183-.195.288-.335.48-.83 1.12-1.465 1.755C11.879 11.332 10.119 12.5 8 12.5c-2.12 0-3.879-1.168-5.168-2.457A13.134 13.134 0 0 1 1.172 8z"/><path d="M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM4.5 8a3.5 3.5 0 1 1 7 0 3.5 3.5 0 0 1-7 0z"/></svg>';
  var PORTAL_ICON_EYE_OFF = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 16 16" fill="currentColor"><path d="M16 8s-3-5.5-8-5.5S0 8 0 8s3 5.5 8 5.5S16 8 16 8zM1.173 8a13.133 13.133 0 0 1 1.66-2.043C4.12 4.668 5.88 3.5 8 3.5c2.12 0 3.879 1.168 5.168 2.457A13.133 13.133 0 0 1 14.828 8c-.058.087-.122.183-.195.288-.335.48-.83 1.12-1.465 1.755C11.879 11.332 10.119 12.5 8 12.5c-2.12 0-3.879-1.168-5.168-2.457A13.134 13.134 0 0 1 1.172 8z"/><path d="M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM4.5 8a3.5 3.5 0 1 1 7 0 3.5 3.5 0 0 1-7 0z"/><line x1="2" y1="14" x2="14" y2="2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg>';
  var PORTAL_ICON_BELL = '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 16 16" fill="currentColor"><path d="M8 16a2 2 0 0 0 2-2H6a2 2 0 0 0 2 2zM8 1.918l-.797.161A4.002 4.002 0 0 0 4 6c0 .628-.134 2.197-.459 3.742-.16.767-.376 1.566-.663 2.258h10.244c-.287-.692-.502-1.49-.663-2.258C12.134 8.197 12 6.628 12 6a4.002 4.002 0 0 0-3.203-3.92L8 1.917zM14.22 12c.223.447.481.801.78 1H1c.299-.199.557-.553.78-1C2.68 10.2 3 6.88 3 6c0-2.42 1.72-4.44 4.005-4.901a1 1 0 1 1 1.99 0A5.002 5.002 0 0 1 13 6c0 .88.32 4.2 1.22 6z"/></svg>';
  var PORTAL_ICON_WARN = '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="currentColor" style="vertical-align:-2px;"><path d="M7.938 2.016A.13.13 0 0 1 8.002 2a.13.13 0 0 1 .063.016.146.146 0 0 1 .054.057l6.857 11.667c.036.06.035.124.002.183a.163.163 0 0 1-.054.06.116.116 0 0 1-.066.017H1.146a.115.115 0 0 1-.066-.017.163.163 0 0 1-.054-.06.176.176 0 0 1 .002-.183L7.884 2.073a.147.147 0 0 1 .054-.057zm1.044-.45a1.13 1.13 0 0 0-1.96 0L.165 13.233c-.457.778.091 1.767.98 1.767h13.713c.889 0 1.438-.99.98-1.767L8.982 1.566zM8 5c.535 0 .954.462.9.995l-.35 3.507a.552.552 0 0 1-1.1 0L7.1 5.995A.905.905 0 0 1 8 5zm.002 6a1 1 0 1 1 0 2 1 1 0 0 1 0-2z"/></svg>';
  var OPT_GENDERS = ['Laki-laki', 'Perempuan'];
  var OPT_MARITAL = ['Belum Menikah', 'Menikah', 'Cerai Hidup', 'Cerai Mati'];
  var OPT_ID_TYPES = ['KTP', 'SIM', 'Paspor', 'Lainnya'];
  var OPT_DEGREES = ['SD', 'SMP', 'SMA/SMK', 'D1', 'D2', 'D3', 'D4', 'S1', 'S2', 'S3', 'Lainnya'];
  var OPT_EDU_STATUSES = ['Lulus', 'Sedang Berlangsung', 'Tidak Selesai'];
  var OPT_PROFICIENCIES = ['Dasar', 'Menengah', 'Mahir', 'Fasih'];
  var OPT_LANGUAGES = ['Indonesia', 'Inggris', 'Melayu', 'Mandarin', 'Arab', 'Jepang', 'Korea', 'Jerman', 'Prancis', 'Lainnya'];
  var OPT_CURRENCIES = ['IDR', 'USD', 'SGD', 'MYR', 'Lainnya'];
  var DOC_GROUPS = [
    { cat: 'CV', label: 'CV', required: true, single: true },
    { cat: 'FOTO', label: 'Foto', single: true },
    { cat: 'SERTIFIKAT', label: 'Sertifikat (TOEFL, pelatihan, dll.)' },
    { cat: 'LAINNYA', label: 'Dokumen Lainnya' }
  ];
  var ENTRY_FIELDS = {
    educations: [['degree', 'Jenjang', 'select', OPT_DEGREES], ['school', 'Sekolah/Universitas', 'text'], ['major', 'Jurusan', 'text'], ['gpa', 'IPK', 'text'], ['status', 'Status', 'select', OPT_EDU_STATUSES], ['startYear', 'Tahun Mulai', 'text'], ['endYear', 'Tahun Selesai', 'text']],
    languages: [['language', 'Bahasa', 'select', OPT_LANGUAGES], ['reading', 'Membaca', 'select', OPT_PROFICIENCIES], ['writing', 'Menulis', 'select', OPT_PROFICIENCIES], ['listening', 'Mendengar', 'select', OPT_PROFICIENCIES], ['speaking', 'Berbicara', 'select', OPT_PROFICIENCIES]],
    certifications: [['name', 'Nama Sertifikasi', 'text'], ['number', 'Nomor Sertifikasi', 'text'], ['description', 'Deskripsi', 'text'], ['expiryDate', 'Tanggal Kedaluwarsa', 'date']],
    experiences: [['company', 'Nama Perusahaan', 'text'], ['location', 'Lokasi Perusahaan', 'text'], ['position', 'Posisi/Jabatan', 'text'], ['startDate', 'Tanggal Mulai', 'date'], ['endDate', 'Tanggal Selesai', 'date'], ['currency', 'Mata Uang', 'select', OPT_CURRENCIES], ['lastSalary', 'Gaji Terakhir', 'number']],
    organizations: [['name', 'Nama Organisasi', 'text'], ['position', 'Posisi', 'text'], ['startDate', 'Periode Mulai', 'date'], ['endDate', 'Periode Selesai', 'date'], ['country', 'Negara', 'text'], ['city', 'Kota', 'text']]
  };
  var STAGE_LABELS = { APPLIED: 'Lamaran terkirim', SCREENING: 'Sedang ditinjau', INTERVIEW: 'Tahap interview', OFFER: 'Penawaran kerja', HIRED: 'Diterima', REJECTED: 'Tidak lanjut' };
  function svgIc(paths) { return '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="currentColor" style="vertical-align:-2px;">' + paths + '</svg>'; }
  var PORTAL_ICON_PIN = svgIc('<path d="M12 13.5a5.5 5.5 0 1 1 0-11 5.5 5.5 0 0 1 0 11zm0-11.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z"/><path d="M12 8a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm0 1a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"/>');
  var PORTAL_ICON_TRASH = svgIc('<path d="M5.5 5.5A.5.5 0 0 1 6 6v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5zm2.5 0a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5zm3 .5a.5.5 0 0 0-1 0v6a.5.5 0 0 0 1 0V6z"/><path d="M14.5 3a1 1 0 0 1-1 1H13v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4h-.5a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1H6a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1h3.5a1 1 0 0 1 1 1v1zM4.118 4 4 4.059V13a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V4.059L11.882 4H4.118zM2.5 3V2h11v1h-11z"/>');
  var PORTAL_ICON_PENCIL = svgIc('<path d="M12.146.854a.5.5 0 0 0-.707 0L10.5 1.793 14.207 5.5l1.647-1.646a.5.5 0 0 0 0-.708l-3-3zm.646 6.061L9.793 2.5 3.293 9H3.5a.5.5 0 0 1 .5.5v.5h.5a.5.5 0 0 1 .5.5v.5h.5a.5.5 0 0 1 .5.5v.5h.5a.5.5 0 0 1 .5.5v.207l6.5-6.5zm-7.468 7.468A.5.5 0 0 1 6 13.5V13h-.5a.5.5 0 0 1-.5-.5V12h-.5a.5.5 0 0 1-.5-.5V11h-.5a.5.5 0 0 1-.5-.5V10h-.5a.499.499 0 0 1-.175-.032l-.179.178a.5.5 0 0 0-.11.168l-2 5a.5.5 0 0 0 .65.65l5-2a.5.5 0 0 0 .168-.11l.178-.178z"/>');
  var PORTAL_ICON_PLUS = svgIc('<path d="M8 2a.5.5 0 0 1 .5.5v5h5a.5.5 0 0 1 0 1h-5v5a.5.5 0 0 1-1 0v-5h-5a.5.5 0 0 1 0-1h5v-5A.5.5 0 0 1 8 2z"/>');
  var PORTAL_ICON_BOOKMARK = svgIc('<path d="M2 2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v13.5a.5.5 0 0 1-.777.416L8 13.101l-5.223 2.815A.5.5 0 0 1 2 15.5V2zm2-1a1 1 0 0 0-1 1v12.566l4.723-2.482a.5.5 0 0 1 .554 0L13 14.566V2a1 1 0 0 0-1-1H4z"/>');

  var PORTAL_CHEV = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path fill-rule="evenodd" d="M4.646 1.646a.5.5 0 0 1 .708 0l6 6a.5.5 0 0 1 0 .708l-6 6a.5.5 0 0 1-.708-.708L10.293 8 4.646 2.354a.5.5 0 0 1 0-.708z"/></svg>';
  // Migrasi sesi (F-04, Fase 2 deep scan 1 Nov 2026): token pelamar TIDAK
  // lagi disimpan persisten di localStorage. Token lama dipindahkan sekali
  // ke sessionStorage (tetap divalidasi server lewat freshMe), profil lengkap
  // TIDAK disimpan lagi — yang disimpan hanya nama/email untuk tampilan;
  // profil utuh selalu diambil dari /applicants/me. Kunci localStorage lama
  // selalu dibersihkan saat boot.
  try {
    var legacyToken = localStorage.getItem(TOKEN_KEY);
    if (legacyToken && !sessionStorage.getItem(TOKEN_KEY)) sessionStorage.setItem(TOKEN_KEY, legacyToken);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(ME_KEY);
  } catch (e) { /* storage tidak tersedia: sesi dianggap kosong */ }
  function getToken() { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function getMe() {
    try { return JSON.parse(sessionStorage.getItem(ME_KEY) || 'null'); } catch (e) { return null; }
  }
  function setSession(token, me) {
    try {
      if (token) sessionStorage.setItem(TOKEN_KEY, token); else sessionStorage.removeItem(TOKEN_KEY);
      if (me) sessionStorage.setItem(ME_KEY, JSON.stringify({ name: me.name || '', email: me.email || '' }));
      else sessionStorage.removeItem(ME_KEY);
    } catch (e) { /* storage tidak tersedia */ }
    renderNav();
  }
  function clearSession() { setSession(null, null); }

  function esc(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtRp(n) {
    if (n === null || n === undefined || n === '') return '';
    return 'Rp ' + Number(n).toLocaleString('id-ID');
  }
  function salaryText(job) {
    if (job.salaryMin !== null && job.salaryMin !== undefined && job.salaryMax !== null && job.salaryMax !== undefined) {
      if (job.salaryMin === job.salaryMax) return fmtRp(job.salaryMin) + '/bulan';
      return fmtRp(job.salaryMin) + ' – ' + fmtRp(job.salaryMax) + '/bulan';
    }
    if (job.salaryMin !== null && job.salaryMin !== undefined) return 'Mulai ' + fmtRp(job.salaryMin) + '/bulan';
    if (job.salaryMax !== null && job.salaryMax !== undefined) return 'Hingga ' + fmtRp(job.salaryMax) + '/bulan';
    return 'Gaji tidak dicantumkan';
  }
  function postedText(days) {
    if (days === null || days === undefined) return '';
    if (days <= 0) return 'Diposting hari ini';
    if (days === 1) return 'Diposting kemarin';
    return 'Diposting ' + days + ' hari lalu';
  }
  function fmtDate(s) {
    if (!s) return '-';
    var p = String(s).split('-');
    if (p.length !== 3) return s;
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    return Number(p[2]) + ' ' + months[Number(p[1]) - 1] + ' ' + p[0];
  }
  function toast(msg, isErr) {
    var el = document.createElement('div');
    el.className = 'toast' + (isErr ? ' err' : '');
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 4500);
  }
  async function apiP(path, options) {
    options = options || {};
    var headers = { 'Content-Type': 'application/json' };
    var token = getToken();
    if (token) headers.Authorization = 'Bearer ' + token;
    try {
      var res = await fetch(API + path, { method: options.method || 'GET', headers: headers, body: options.body ? JSON.stringify(options.body) : undefined });
      return await res.json();
    } catch (err) {
      return { success: false, message: err.message };
    }
  }
  // Token usang (mis. akun dinonaktifkan HR) mengoreksi diri saat dipakai:
  // /me gagal -> sesi lokal dibersihkan, pengguna diperlakukan logged-out.
  async function freshMe() {
    if (!getToken()) return null;
    var res = await apiP('/applicants/me');
    if (!res.success) { clearSession(); return null; }
    setSession(getToken(), res.data);
    return res.data;
  }
  function statusBadge(status) {
    if (status === 'AKTIF') return '<span class="badge badge-verified">Aktif</span>';
    if (status === 'DITUTUP') return '<span class="badge badge-closed">Ditutup</span>';
    if (status === 'DRAF') return '<span class="badge badge-draft">Draf</span>';
    if (status === 'TERJADWAL') return '<span class="badge badge-waiting">Terjadwal</span>';
    return '<span class="badge badge-draft">' + esc(status) + '</span>';
  }
  // safeUrl (F-06): allowlist skema untuk sink href/src — http(s), blob,
  // data:image, dan path relatif lolos; javascript:/data:text/dll ditolak.
  function safeUrl(v) {
    var s = String(v === undefined || v === null ? '' : v).trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (/^blob:/i.test(s)) return s;
    if (/^data:image\/[a-z0-9.+-]+[;,]/i.test(s)) return s;
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return '';
    if (s.indexOf('//') === 0) return '';
    return s;
  }
  function companyLogoSrc(logo) {
    if (!logo) return '';
    return safeUrl(typeof logo === 'string' ? logo : (logo.dataUrl || ''));
  }
  function jobCard(job) {
    var c = job.company || {};
    var expiring = job.status === 'AKTIF' && job.daysRemaining !== null && job.daysRemaining <= 3;
    return '<article class="card job-card" onclick="location.hash=\'#/job/' + esc(job.id) + '\'">' +
      (safeUrl(job.image) ? '<img src="' + esc(safeUrl(job.image)) + '" alt="" style="width:100%;height:120px;object-fit:cover;border-radius:8px;margin-bottom:8px;display:block;">' : '') +
      '<h3><a href="#/job/' + esc(job.id) + '" onclick="event.stopPropagation()">' + esc(job.title) + '</a></h3>' +
      '<div class="meta">' + esc(c.name || '') + '</div>' +
      '<div class="salary">' + esc(salaryText(job)) + '</div>' +
      '<div class="meta">' + esc([job.location, job.workMode, job.employmentType, job.classification].filter(Boolean).join(' • ')) + '</div>' +
      '<div class="meta" style="margin-top:6px;">' + esc(postedText(job.postedDaysAgo)) +
      (expiring ? ' <span class="badge badge-expiring">Segera berakhir</span>' : '') + '</div>' +
      '</article>';
  }
  function safetyBox() {
    return '<div class="safety"><b>' + PORTAL_ICON_WARN + ' Tips Keamanan:</b> Perusahaan asli tidak akan meminta Anda bergabung ke grup Telegram, melakukan top-up, atau membayar biaya apa pun. Jangan berikan NIK, nomor rekening, kartu kredit, atau data medis saat melamar. Bila menemukan lowongan mencurigakan, gunakan tombol "Laporkan Lowongan Ini".</div>';
  }

  // ---------------- router ----------------
  // Rute P3: '#/' (pencarian), '#/job/:id' (detail), '#/perusahaan'
  // (profil perusahaan internal), '#/masuk', '#/daftar', '#/profil'
  // (akun pelamar), '#/laporkan/:id' (formulir laporan lowongan).
  // Hash lama (login, register, admin, dasbor-perusahaan)
  // jatuh ke beranda.
  function parseHash() {
    var h = (location.hash || '#/').replace(/^#/, '');
    if (!h.startsWith('/')) h = '/' + h;
    return h.split('/').filter(function (s) { return s !== ''; });
  }
  function renderNav() {
    var el = document.getElementById('portalAuthLinks');
    if (!el) return;
    var bellSlot = document.getElementById('portalBellSlot');
    var me = getMe();
    if (me) {
      el.innerHTML = '<a href="#/lamaran">Lamaran Saya</a><a href="#/profil">Profil Saya</a><a href="#/pengaturan">Pengaturan</a><button class="link" onclick="portalLogout()">Keluar</button>';
      if (bellSlot) bellSlot.innerHTML = '<span id="portalBellWrap"><button type="button" class="nav-bell-btn" onclick="portalToggleBell()" aria-label="Notifikasi">' + PORTAL_ICON_BELL + '<span id="portalBellCount"></span></button><div id="portalBellBox" style="display:none;"></div></span>';
      refreshBellCount();
    } else {
      el.innerHTML = '<a href="#/masuk">Masuk</a><a href="#/daftar">Daftar</a>';
      if (bellSlot) bellSlot.innerHTML = '';
    }
  }
  window.portalToggleMenu = function () {
    var links = document.getElementById('portalNav');
    var btn = document.getElementById('portalMenuBtn');
    if (!links) return;
    var open = links.classList.toggle('open');
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.setAttribute('aria-label', open ? 'Tutup menu navigasi' : 'Buka menu navigasi');
    }
  };
  document.addEventListener('click', function (e) {
    var links = document.getElementById('portalNav');
    if (!links || !links.classList.contains('open')) return;
    var t = e.target;
    if (t && t.closest && t.closest('#portalNav a, #portalNav button.link')) {
      links.classList.remove('open');
      var btn = document.getElementById('portalMenuBtn');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }
  });
  async function refreshBellCount() {
    if (!getToken()) return;
    var res = await apiP('/applicants/notifications');
    var countEl = document.getElementById('portalBellCount');
    if (!countEl || !res.success) return;
    var unread = res.data.filter(function (n) { return !n.isRead; }).length;
    countEl.textContent = unread ? String(unread) : '';
  }
  window.portalToggleBell = async function () {
    var box = document.getElementById('portalBellBox');
    if (!box) return;
    if (box.style.display !== 'none') { box.style.display = 'none'; return; }
    var res = await apiP('/applicants/notifications');
    if (!res.success) box.innerHTML = '<p class="muted">Gagal memuat notifikasi.</p>';
    else if (!res.data.length) box.innerHTML = '<p class="muted">Belum ada notifikasi.</p>';
    else {
      box.innerHTML = res.data.map(function (n) {
        var link = n.type === 'JOB_ALERT' && n.refId ? ' <a href="#/job/' + esc(n.refId) + '">Lihat lowongan →</a>' : '';
        return '<p style="' + (n.isRead ? '' : 'font-weight:700;') + '">' + esc(n.title) + ' — ' + esc(n.body) + link + '</p>';
      }).join('') + '<p><button class="link" onclick="portalReadAllBell()">Tandai semua dibaca</button></p>';
    }
    box.style.display = 'block';
  };
  window.portalReadAllBell = async function () {
    await apiP('/applicants/notifications/read-all', { method: 'POST' });
    refreshBellCount();
    var box = document.getElementById('portalBellBox');
    if (box) box.style.display = 'none';
  };
  async function portalLogout() {
    await apiP('/applicants/logout', { method: 'POST' });
    clearSession();
    toast('Anda sudah keluar.');
    location.hash = '#/';
    render();
  }
  window.portalLogout = portalLogout;
  async function render() {
    var parts = parseHash();
    var app = document.getElementById('app');
    if (!app) return;
    renderNav();
    var view = (parts[0] || '').split('?')[0];
    try {
      if (view === 'job' && parts[1]) await renderJobDetail(app, parts[1]);
      else if (view === 'laporkan' && parts[1]) await renderReportPage(app, parts[1]);
      else if (view === 'perusahaan') await renderCompanyPage(app);
      else if (view === 'masuk') renderLogin(app);
      else if (view === 'daftar') renderRegister(app);
      else if (view === 'aktivasi') await renderActivation(app);
      else if (view === 'lupa-password') renderForgotPassword(app);
      else if (view === 'reset-password') renderResetPassword(app);
      else if (view === 'profil') await renderProfile(app);
      else if (view === 'pengaturan') await renderSettings(app);
      else if (view === 'lamaran') await renderApplications(app);
      else await renderHome(app);
    } catch (e) {
      app.innerHTML = '<div class="banner banner-err">Terjadi kesalahan: ' + esc(e.message) + '</div>';
    }
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', render);

  // ---------------- beranda / pencarian ----------------
  async function renderHome(app) {
    var params = new URLSearchParams(location.hash.split('?')[1] || '');
    var q = params.get('q') || '', locationF = params.get('location') || '', classification = params.get('classification') || '',
      workMode = params.get('workMode') || '', employmentType = params.get('employmentType') || '', minSalary = params.get('minSalary') || '';
    var query = new URLSearchParams();
    if (q) query.set('q', q);
    if (locationF) query.set('location', locationF);
    if (classification) query.set('classification', classification);
    if (workMode) query.set('workMode', workMode);
    if (employmentType) query.set('employmentType', employmentType);
    if (minSalary) query.set('minSalary', minSalary);
    app.innerHTML = '<h1>Cari Lowongan Kerja</h1>' +
      '<p class="sub">Lowongan dikelola langsung oleh tim HR perusahaan dan gratis untuk pelamar.</p>' +
      '<form class="filters" onsubmit="return portalSearch(event)">' +
      '<input id="fQ" placeholder="Kata kunci / jabatan" value="' + esc(q) + '">' +
      '<input id="fLoc" placeholder="Lokasi (mis. Batam)" value="' + esc(locationF) + '">' +
      '<input id="fCls" placeholder="Klasifikasi (mis. HR)" value="' + esc(classification) + '">' +
      '<select id="fMode"><option value="">Semua mode kerja</option>' + ['On-site', 'Hybrid', 'Remote'].map(function (m) { return '<option value="' + m + '"' + (workMode === m ? ' selected' : '') + '>' + m + '</option>'; }).join('') + '</select>' +
      '<select id="fType"><option value="">Semua tipe kerja</option>' + ['Full-time', 'Part-time', 'Freelance', 'Contract', 'Internship'].map(function (t) { return '<option value="' + t + '"' + (employmentType === t ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select>' +
      '<input id="fSal" type="number" min="0" placeholder="Gaji minimum (Rp/bulan)" value="' + esc(minSalary) + '">' +
      '<button class="btn btn-navy" type="submit">Cari</button>' +
      '</form>' +
      '<div id="jobResults"><p class="muted">Memuat lowongan...</p></div>';
    var res = await apiP('/jobs?' + query.toString());
    var box = document.getElementById('jobResults');
    if (!box) return;
    if (!res.success) { box.innerHTML = '<div class="banner banner-err">' + esc(res.message || 'Gagal memuat lowongan.') + '</div>'; return; }
    var jobs = Array.isArray(res.data) ? res.data : [];
    if (!jobs.length) {
      box.innerHTML = '<div class="card"><p>Belum ada lowongan yang cocok dengan pencarian Anda.</p><p class="muted">Coba kata kunci lain, atau hapus filter.</p></div>';
      return;
    }
    box.innerHTML = '<p class="muted" style="margin-bottom:12px;">Menampilkan ' + jobs.length + ' lowongan aktif.</p><div class="jobs">' + jobs.map(jobCard).join('') + '</div>';
  }
  window.portalSearch = function (ev) {
    ev.preventDefault();
    var query = new URLSearchParams();
    var q = document.getElementById('fQ').value.trim();
    var loc = document.getElementById('fLoc').value.trim();
    var cls = document.getElementById('fCls').value.trim();
    var mode = document.getElementById('fMode').value;
    var type = document.getElementById('fType').value;
    var sal = document.getElementById('fSal').value.trim();
    if (q) query.set('q', q);
    if (loc) query.set('location', loc);
    if (cls) query.set('classification', cls);
    if (mode) query.set('workMode', mode);
    if (type) query.set('employmentType', type);
    if (sal) query.set('minSalary', sal);
    location.hash = '#/?' + query.toString();
    return false;
  };

  // ---------------- detail lowongan + lamar + lapor ----------------
  // ---------------- berbagi lowongan (ATM JobStreet) ----------------
  // Lowongan detail yang sedang tampil; dipakai tombol share di baris atas.
  var currentJobDetail = null;
  var SHARE_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="10.5" x2="15.4" y2="6.5"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/></svg>';
  function shareJobUrl(job) { return 'https://recruitment.xerahris.cloud/#/job/' + encodeURIComponent(job.id); }
  function shareJobText(job, companyName) {
    var t = job.title + ' — ' + (companyName || '');
    if (job.location) t += ', ' + job.location;
    return t;
  }
  // Pembangun tautan share murni (tanpa DOM) supaya bisa diuji di node.
  function shareLinks(job, companyName) {
    var url = shareJobUrl(job), text = shareJobText(job, companyName);
    var eu = encodeURIComponent(url), et = encodeURIComponent(text);
    return {
      url: url, text: text,
      whatsapp: 'https://wa.me/?text=' + encodeURIComponent(text + ' ' + url),
      telegram: 'https://t.me/share/url?url=' + eu + '&text=' + et,
      facebook: 'https://www.facebook.com/sharer/sharer.php?u=' + eu,
      x: 'https://twitter.com/intent/tweet?text=' + et + '&url=' + eu,
      linkedin: 'https://www.linkedin.com/sharing/share-offsite/?url=' + eu
    };
  }
  window.portalShareLinks = shareLinks;
  function shareMenuHtml(job, companyName) {
    var l = shareLinks(job, companyName);
    var item = 'display:block;padding:10px 12px;text-decoration:none;color:#0f172a;';
    return '<div id="shareMenu" style="position:absolute;right:0;top:calc(100% + 6px);width:230px;max-width:calc(100vw - 32px);background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:8px;box-shadow:0 8px 24px rgba(0,0,0,.15);z-index:50;">' +
      '<a style="' + item + '" target="_blank" rel="noopener" href="' + esc(l.whatsapp) + '">WhatsApp</a>' +
      '<a style="' + item + '" target="_blank" rel="noopener" href="' + esc(l.telegram) + '">Telegram</a>' +
      '<a style="' + item + '" target="_blank" rel="noopener" href="' + esc(l.facebook) + '">Facebook</a>' +
      '<a style="' + item + '" target="_blank" rel="noopener" href="' + esc(l.x) + '">X</a>' +
      '<a style="' + item + '" target="_blank" rel="noopener" href="' + esc(l.linkedin) + '">LinkedIn</a>' +
      '<button class="link" style="display:block;width:100%;text-align:left;padding:10px 12px;" data-url="' + esc(l.url) + '" onclick="portalCopyShareLink(this)">Salin Tautan</button>' +
      '</div>';
  }
  window.portalShareMenuHtml = shareMenuHtml;
  window.portalToggleShare = function () {
    var wrap = document.getElementById('shareWrap');
    if (!wrap || !currentJobDetail) return;
    var existing = document.getElementById('shareMenu');
    if (existing) { existing.remove(); return; }
    var c = currentJobDetail.company || {};
    if (typeof window !== 'undefined' && window.navigator && window.navigator.share) {
      var l = shareLinks(currentJobDetail, c.name || '');
      window.navigator.share({ title: currentJobDetail.title, text: l.text, url: l.url }).catch(function () {});
      return;
    }
    wrap.insertAdjacentHTML('beforeend', shareMenuHtml(currentJobDetail, c.name || ''));
  };
  window.portalCopyShareLink = async function (btn) {
    var url = btn && btn.getAttribute ? btn.getAttribute('data-url') : '';
    if (!url) return;
    try {
      if (typeof window !== 'undefined' && window.navigator && window.navigator.clipboard && window.navigator.clipboard.writeText) {
        await window.navigator.clipboard.writeText(url);
      } else {
        var ta = document.createElement('textarea');
        ta.value = url; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); ta.remove();
      }
      toast('Tautan disalin.');
    } catch (e) { toast('Gagal menyalin tautan.', true); }
    var m = document.getElementById('shareMenu'); if (m) m.remove();
  };

  async function renderJobDetail(app, id) {
    app.innerHTML = '<p class="muted">Memuat lowongan...</p>';
    var res = await apiP('/jobs/' + encodeURIComponent(id));
    if (!res.success) {
      app.innerHTML = '<div class="banner banner-err">' + esc(res.message || 'Lowongan tidak ditemukan.') + '</div><p><a href="#/">← Kembali ke pencarian</a></p>';
      return;
    }
    var job = res.data;
    currentJobDetail = job;
    var c = job.company || {};
    var closed = job.status === 'DITUTUP';
    var logoSrc = companyLogoSrc(c.logo);
    var html = '<div style="margin-top:16px;display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
      '<a href="#/">← Semua lowongan</a>' +
      '<span id="shareWrap" style="position:relative;flex-shrink:0;"><button class="btn btn-outline" onclick="portalToggleShare()" title="Bagikan lowongan ini" aria-label="Bagikan lowongan ini">' + SHARE_ICON + ' Bagikan</button></span></div>' +
      '<div class="card" style="margin-top:12px;">' +
      (closed ? '<div class="banner banner-err" style="margin-top:0;">Lowongan ini <b>sudah ditutup</b> dan tidak menerima lamaran lagi.</div>' : '') +
      '<h1 style="margin-top:0;">' + esc(job.title) + '</h1>' +
      '<div class="meta"><a href="#/perusahaan">' + esc(c.name || '') + '</a> ' + statusBadge(job.status) + '</div>' +
      '<div class="salary">' + esc(salaryText(job)) + '</div>' +
      '<div class="meta">' + esc([job.location, job.workMode, job.employmentType, job.classification].filter(Boolean).join(' • ')) + '</div>' +
      '<div class="meta">Diposting: ' + esc(fmtDate(job.publishDate)) + ' • <b>Batas lamar: ' + esc(fmtDate(job.closeDate)) + '</b>' +
      (job.status === 'AKTIF' && job.daysRemaining !== null && job.daysRemaining <= 3 ? ' <span class="badge badge-expiring">Segera berakhir (sisa ' + job.daysRemaining + ' hari)</span>' : '') + '</div>' +
      (safeUrl(job.image) ? '<a href="' + esc(safeUrl(job.image)) + '" target="_blank" rel="noopener"><img src="' + esc(safeUrl(job.image)) + '" alt="Flyer lowongan" style="width:100%;height:auto;border-radius:10px;margin:14px 0 2px;display:block;"></a><p class="muted">Klik gambar untuk membuka ukuran penuh.</p>' : '') +
      '<h2>Deskripsi Pekerjaan</h2><p style="white-space:pre-wrap;">' + esc(job.description) + '</p>';
    if (job.qualifications) html += '<h2>Kualifikasi</h2><p style="white-space:pre-wrap;">' + esc(job.qualifications) + '</p>';
    html += '</div>' +
      '<div class="card" style="margin-top:14px;"><h3 style="margin-top:0;">Tentang Perusahaan</h3>' +
      (logoSrc ? '<img class="logo-img" src="' + esc(logoSrc) + '" alt="Logo perusahaan">' : '') +
      '<p><b>' + esc(c.name || '') + '</b></p>' +
      (c.address ? '<p class="meta">Alamat: ' + esc(c.address) + '</p>' : '') +
      '<p><a href="#/perusahaan">Lihat semua lowongan perusahaan ini →</a></p>' +
      '</div>' +
      safetyBox();
    // P3: apply HANYA di dalam portal (tombol email/link eksternal dihapus).
    var me = null, applied = false, savedJob = false;
    if (!closed && getToken()) {
      me = await freshMe();
      if (me) {
        var apps = await apiP('/applicants/applications');
        if (apps.success && Array.isArray(apps.data)) applied = apps.data.some(function (a) { return a.jobId === job.id; });
        var sv = await apiP('/applicants/saved');
        if (sv.success && Array.isArray(sv.data)) savedJob = sv.data.some(function (s) { return s.jobId === job.id; });
      }
    }
    if (!closed) {
      var cta = '';
      if (!me) {
        cta = '<p><a class="btn btn-primary" href="#/masuk">Masuk untuk Melamar</a> <a class="btn btn-navy" href="#/daftar">Daftar Akun Pelamar</a></p><p class="muted">Pelamar wajib daftar akun dan melengkapi profil inti (nama, HP, pendidikan terakhir, CV) sebelum melamar.</p>';
      } else if (me.status !== 'ACTIVE') {
        cta = '<div class="banner banner-warn">Akun Anda belum diaktivasi. Cek email untuk tautan aktivasi, atau kirim ulang dari <a href="#/aktivasi">halaman aktivasi</a>.</div>';
      } else if (applied) {
        cta = '<p><span class="badge badge-verified">✓ Anda sudah melamar lowongan ini.</span></p><p><a href="#/profil">Lihat lamaran saya →</a></p>';
      } else if (!me.complete) {
        cta = '<p class="muted">Lengkapi profil inti dulu: ' + esc((me.missing || []).join(', ')) + '.</p><p><a class="btn btn-navy" href="#/profil">Lengkapi Profil</a></p>';
      } else {
        cta = '<p><button class="btn btn-primary" onclick="portalApply(\'' + esc(job.id) + '\')">Lamar di Portal</button></p><p class="muted">Lamaran masuk langsung ke tim HR sebagai kandidat.</p>';
      }
      var saveBtn = me ? '<p style="margin-top:12px;"><button class="btn btn-outline" data-saved="' + (savedJob ? '1' : '0') + '" onclick="portalToggleSaveJob(\'' + esc(job.id) + '\', this)">' + PORTAL_ICON_BOOKMARK + (savedJob ? ' Tersimpan' : ' Simpan Lowongan') + '</button></p>' : '';
      html += '<div class="card" id="applyBox" style="margin-top:14px;"><h2 style="margin-top:0;">Lamar Lowongan Ini</h2>' + cta + saveBtn + '</div>';
      // P5 fallback: HR boleh menampilkan cara lamar eksternal sebagai
      // alternatif (hanya bila showExternalApply aktif di lowongan).
      if (job.showExternalApply && ((job.applyViaEmail && job.applyEmail) || job.applyUrl)) {
        var ext = '<h3 style="margin-top:0;">Atau Lamar Lewat</h3><p class="muted">Alternatif dari perusahaan (di luar portal):</p>';
        if (job.applyViaEmail && job.applyEmail) ext += '<p><a class="btn btn-outline" href="mailto:' + esc(job.applyEmail) + '?subject=' + encodeURIComponent('Lamaran: ' + job.title) + '">Lamar via Email</a></p>';
        if (job.applyUrl && safeUrl(job.applyUrl)) ext += '<p><a class="btn btn-outline" href="' + esc(safeUrl(job.applyUrl)) + '" target="_blank" rel="noopener">Lamar di situs eksternal ↗</a></p>';
        html += '<div class="card" style="margin-top:14px;">' + ext + '</div>';
      }
    }
    html += '<div class="card" style="margin-top:14px;"><h3 style="margin-top:0;">Laporkan Lowongan Ini</h3>' +
      '<p class="muted">Temukan lowongan mencurigakan? Laporkan ke tim HR lewat halaman khusus.</p>' +
      '<p><a class="btn btn-outline" href="#/laporkan/' + esc(job.id) + '">Laporkan Lowongan Ini</a></p></div>';
    app.innerHTML = html;
  }
  // Halaman laporan sendiri (dulu formulir menumpuk di bawah detail).
  // Formulir + endpoint sama persis; tetap tanpa login.
  async function renderReportPage(app, id) {
    app.innerHTML = '<p class="muted">Memuat lowongan...</p>';
    var res = await apiP('/jobs/' + encodeURIComponent(id));
    if (!res.success) {
      app.innerHTML = '<div class="banner banner-err">Lowongan tidak ditemukan atau sudah tidak tersedia.</div><p><a href="#/">← Kembali ke pencarian</a></p>';
      return;
    }
    var job = res.data;
    var c = job.company || {};
    app.innerHTML = '<p style="margin-top:16px;"><a href="#/job/' + esc(job.id) + '">← Kembali ke lowongan</a></p>' +
      '<div class="card" style="margin-top:12px;"><h1 style="margin-top:0;">Laporkan Lowongan Ini</h1>' +
      '<p class="muted">' + esc(job.title) + (c.name ? ' — ' + esc(c.name) : '') + '</p></div>' +
      '<div class="card" style="margin-top:14px;"><h3 style="margin-top:0;">Formulir Laporan</h3>' +
      '<form class="form" onsubmit="return portalReport(event, \'' + esc(job.id) + '\')">' +
      '<label>Nama Anda <span class="req">*</span></label><input id="repName" required>' +
      '<label>Email Anda <span class="req">*</span></label><input id="repEmail" type="email" required>' +
      '<label>Alasan <span class="req">*</span></label><select id="repReason" required><option value="">Pilih alasan...</option>' +
      ['Lowongan palsu / penipuan', 'Meminta bayaran / top-up', 'Informasi tidak benar', 'Perusahaan tidak dapat dihubungi', 'Lainnya'].map(function (r) { return '<option>' + r + '</option>'; }).join('') + '</select>' +
      '<label>Kronologi / bukti</label><textarea id="repDetails" placeholder="Jelaskan apa yang Anda temukan..."></textarea>' +
      '<button class="btn btn-outline" type="submit" style="margin-top:12px;">Kirim Laporan</button></form>' +
      '<p class="muted">Laporan ditinjau tim HR. Tidak perlu login untuk melapor.</p></div>';
  }
  window.portalApply = async function (jobId) {
    var res = await apiP('/jobs/' + encodeURIComponent(jobId) + '/apply', { method: 'POST', body: {} });
    if (!res.success) { toast(res.message || 'Gagal mengirim lamaran.', true); return; }
    toast('Lamaran terkirim. Tim HR akan meninjau profil Anda.');
    render();
  };
  window.portalReport = async function (ev, jobId) {
    ev.preventDefault();
    var res = await apiP('/jobs/' + encodeURIComponent(jobId) + '/report', {
      method: 'POST',
      body: { reporterName: document.getElementById('repName').value.trim(), reporterEmail: document.getElementById('repEmail').value.trim(), reason: document.getElementById('repReason').value, details: document.getElementById('repDetails').value.trim() }
    });
    if (!res.success) { toast(res.message || 'Gagal mengirim laporan.', true); return false; }
    toast('Laporan terkirim dan akan ditinjau tim HR.');
    ev.target.reset();
    return false;
  };

  // ---------------- halaman perusahaan publik ----------------
  async function renderCompanyPage(app) {
    app.innerHTML = '<p class="muted">Memuat profil perusahaan...</p>';
    var res = await apiP('/company');
    if (!res.success) {
      app.innerHTML = '<div class="banner banner-err">' + esc(res.message || 'Perusahaan tidak ditemukan.') + '</div><p><a href="#/">← Kembali ke pencarian</a></p>';
      return;
    }
    var c = res.data;
    var jobs = Array.isArray(c.jobs) ? c.jobs : [];
    var logoSrc = companyLogoSrc(c.logo);
    app.innerHTML = '<p style="margin-top:16px;"><a href="#/">← Semua lowongan</a></p>' +
      '<div class="card" style="margin-top:12px;">' +
      (logoSrc ? '<img class="logo-img" src="' + esc(logoSrc) + '" alt="Logo perusahaan">' : '') +
      '<h1 style="margin-top:8px;">' + esc(c.name) + '</h1>' +
      (c.address ? '<p class="meta">Alamat: ' + esc(c.address) + '</p>' : '') +
      '</div>' +
      '<h2>Lowongan Aktif (' + jobs.length + ')</h2>' +
      (jobs.length ? '<div class="jobs">' + jobs.map(jobCard).join('') + '</div>' : '<div class="card"><p class="muted">Perusahaan ini belum memiliki lowongan aktif.</p></div>');
  }

  // ---------------- lamaran saya (P5) ----------------
  var STAGE_LABELS = { APPLIED: 'Lamaran Masuk', SCREENING: 'Screening', INTERVIEW: 'Interview', OFFER: 'Penawaran', HIRED: 'Diterima', REJECTED: 'Ditolak' };
  var STAGE_ORDER = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED'];
  async function renderApplications(app) {
    if (!getToken()) { location.hash = '#/masuk'; return; }
    var me = await freshMe();
    if (!me) { location.hash = '#/masuk'; return; }
    var res = await apiP('/applicants/applications');
    var list = res.success && Array.isArray(res.data) ? res.data : [];
    var html = '<h1>Lamaran Saya</h1><p class="muted">Tahap diperbarui oleh tim HR. Tahapan: Lamaran Masuk → Screening → Interview → Penawaran → Diterima.</p>';
    if (!list.length) html += '<div class="card"><p class="muted">Belum ada lamaran. <a href="#/">Cari lowongan →</a></p></div>';
    else html += list.map(function (a) {
      var stage = a.candidateStage || 'APPLIED';
      var idx = STAGE_ORDER.indexOf(stage);
      var track = '';
      if (stage === 'REJECTED') {
        track = '<p><span class="badge badge-rejected">Ditolak</span> <span class="muted">Proses lamaran ini telah berakhir.</span></p>';
      } else {
        track = '<div class="pipeline">' + STAGE_ORDER.map(function (s, i) {
          var cls = i < idx ? 'done' : i === idx ? 'active' : '';
          return '<span class="step ' + cls + '">' + STAGE_LABELS[s] + '</span>' + (i < STAGE_ORDER.length - 1 ? '<span class="sep">›</span>' : '');
        }).join('') + '</div>';
      }
      return '<div class="card" style="margin-top:14px;"><h3 style="margin-top:0;"><a href="#/job/' + esc(a.jobId) + '">' + esc(a.jobTitle) + '</a></h3><p class="muted">Dilamar ' + esc((a.appliedAt || '').slice(0, 10)) + '</p>' + track + '</div>';
    }).join('');
    app.innerHTML = html;
  }

  // ---------------- akun pelamar ----------------
  function renderLogin(app) {
    if (getMe()) { location.hash = '#/profil'; return; }
    var params = new URLSearchParams(location.hash.split('?')[1] || '');
    var gErr = params.get('google') || '';
    var gMsg = { not_configured: 'Masuk dengan Google belum dikonfigurasi perusahaan.', denied: 'Masuk dengan Google dibatalkan.', disabled: 'Akun pelamar Anda dinonaktifkan.', bad_state: 'Sesi masuk Google tidak valid. Coba lagi.', failed: 'Masuk dengan Google gagal. Coba lagi atau masuk dengan email dan kata sandi.' }[gErr] || '';
    app.innerHTML = '<h1>Masuk Akun Pelamar</h1>' +
      '<div class="card form" style="max-width:520px;"><div id="loginMsg">' + (gMsg ? '<div class="banner banner-err">' + esc(gMsg) + '</div>' : '') + '</div>' +
      '<label>Email <span class="req">*</span></label><input id="liEmail" type="email" required>' +
      '<label>Kata sandi <span class="req">*</span></label><span style="display:flex;gap:8px;"><input id="liPass" type="password" required style="flex:1;min-width:0;"><button type="button" class="btn btn-secondary" style="min-width:44px;min-height:44px;padding:10px 12px;" title="Tampilkan kata sandi" aria-label="Tampilkan kata sandi" onclick="portalTogglePass(\'liPass\', this)">' + PORTAL_ICON_EYE + '</button></span>' +
      '<button class="btn btn-primary" style="margin-top:14px;" onclick="portalDoLogin()">Masuk</button>' +
      '<p style="margin-top:10px;"><a href="#/lupa-password">Lupa password?</a></p>' +
      '<div id="googleLoginWrap"></div>' +
      '<p class="muted" style="margin-top:12px;">Belum punya akun? <a href="#/daftar">Daftar di sini</a>.</p></div>';
    portalLoadGoogleButton();
  }
  // Tombol Google HANYA dirender bila server menyatakan sudah dikonfigurasi
  // (tidak pernah ada tombol mati).
  async function portalLoadGoogleButton() {
    var wrap = document.getElementById('googleLoginWrap');
    if (!wrap) return;
    var res = await apiP('/google-config');
    if (!res.success || !res.data || !res.data.googleConfigured) return;
    wrap.innerHTML = '<div style="margin-top:14px; border-top:1px solid #e2e8f0; padding-top:12px;"><p class="muted">Atau masuk dengan</p>' +
      '<a class="btn btn-outline" style="display:block; text-align:center;" href="/api/portal/applicants/google/start">Masuk dengan Google</a></div>';
  }
  window.portalDoLogin = async function () {
    var res = await apiP('/applicants/login', { method: 'POST', body: { email: document.getElementById('liEmail').value.trim(), password: document.getElementById('liPass').value } });
    if (!res.success) {
      document.getElementById('loginMsg').innerHTML = '<div class="banner banner-err">' + esc(res.message || 'Login gagal.') + '</div>';
      return;
    }
    setSession(res.data.token, res.data.user);
    toast('Selamat datang, ' + (res.data.user.name || '') + '.');
    location.hash = '#/profil';
  };
  // P4: halaman aktivasi mandiri via tautan email + form kirim ulang.
  function resendFormHtml(p) {
    return '<div style="margin-top:10px;"><label>Email terdaftar <span class="req">*</span></label><input id="' + p + 'ResendEmail" type="email" placeholder="email@contoh.com">' +
      '<button class="btn btn-primary" style="margin-top:10px;" onclick="portalDoResend(\'' + p + '\')">Kirim Ulang Tautan Aktivasi</button>' +
      '<div id="' + p + 'ResendMsg"></div></div>';
  }
  window.portalDoResend = async function (p) {
    var emailEl = document.getElementById(p + 'ResendEmail');
    var box = document.getElementById(p + 'ResendMsg');
    var res = await apiP('/applicants/resend-activation', { method: 'POST', body: { email: emailEl ? String(emailEl.value).trim() : '' } });
    if (box) box.innerHTML = '<div class="banner ' + (res.success ? 'banner-ok' : 'banner-err') + '" style="margin-top:12px;">' + esc(res.message || (res.success ? 'Tautan aktivasi baru telah dikirim.' : 'Gagal mengirim ulang.')) + '</div>';
  };
  // Kirim ulang dari halaman profil: memakai email akun yang sedang login
  // (tanpa input tambahan); respons endpoint selalu generik.
  window.portalDoProfileResend = async function (email) {
    var box = document.getElementById('pfResendMsg');
    var res = await apiP('/applicants/resend-activation', { method: 'POST', body: { email: email || '' } });
    if (box) box.innerHTML = '<div class="banner ' + (res.success ? 'banner-ok' : 'banner-err') + '" style="margin-top:12px;">' + esc(res.message || (res.success ? 'Tautan aktivasi baru telah dikirim.' : 'Gagal mengirim ulang.')) + '</div>';
  };
  async function renderActivation(app) {
    var params = new URLSearchParams(location.hash.split('?')[1] || '');
    var token = params.get('token') || '';
    if (!token) {
      app.innerHTML = '<h1>Aktivasi Akun</h1>' +
        '<div class="card form" style="max-width:520px;"><p class="muted">Tidak ada tautan aktivasi di alamat ini. Minta tautan baru di bawah ini, atau minta aktivasi manual ke tim HR.</p>' +
        resendFormHtml('ac') + '</div>';
      return;
    }
    app.innerHTML = '<h1>Aktivasi Akun</h1>' +
      '<div class="card form" style="max-width:520px;"><div id="actMsg"><p class="muted">Memverifikasi tautan aktivasi...</p></div></div>';
    var res = await apiP('/applicants/activate-by-token', { method: 'POST', body: { token: token } });
    var box = document.getElementById('actMsg');
    if (!box) return;
    if (res.success) {
      box.innerHTML = '<div class="banner banner-ok">' + esc(res.message || 'Akun berhasil diaktifkan.') + '</div><p style="margin-top:12px;"><a class="btn btn-primary" href="#/masuk">Masuk Sekarang</a></p>';
    } else {
      box.innerHTML = '<div class="banner banner-err">' + esc(res.message || 'Aktivasi gagal.') + '</div><p class="muted" style="margin-top:12px;">Bila tautan kedaluwarsa, minta tautan baru di bawah ini.</p>' + resendFormHtml('ac');
    }
    // Token tidak perlu tinggal di alamat browser setelah dipakai.
    try { history.replaceState(null, '', '#/aktivasi'); } catch (e) {}
  }
  // Lupa password (khusus akun pelamar portal): pesan sukses selalu
  // generik — sama untuk email terdaftar maupun tidak.
  function renderForgotPassword(app) {
    if (getMe()) { location.hash = '#/profil'; return; }
    app.innerHTML = '<h1>Lupa Password</h1>' +
      '<div class="card form" style="max-width:520px;"><div id="fpMsg"></div>' +
      '<p class="muted">Masukkan email akun pelamar Anda. Bila email terdaftar, tautan reset (berlaku 1 jam) akan dikirim ke email tersebut.</p>' +
      '<label>Email terdaftar <span class="req">*</span></label><input id="fpEmail" type="email" required>' +
      '<button class="btn btn-primary" style="margin-top:14px;" onclick="portalDoForgot()">Kirim Tautan Reset</button>' +
      '<p class="muted" style="margin-top:12px;"><a href="#/masuk">Kembali ke halaman masuk</a>.</p></div>';
  }
  window.portalDoForgot = async function () {
    var box = document.getElementById('fpMsg');
    var res = await apiP('/applicants/forgot-password', { method: 'POST', body: { email: document.getElementById('fpEmail').value.trim() } });
    if (box) box.innerHTML = '<div class="banner ' + (res.success ? 'banner-ok' : 'banner-err') + '">' + esc(res.message || (res.success ? 'Bila email terdaftar, tautan reset kata sandi telah dikirim ke email tersebut.' : 'Gagal mengirim. Coba lagi.')) + '</div>';
  };
  function renderResetPassword(app) {
    if (getMe()) { location.hash = '#/profil'; return; }
    var params = new URLSearchParams(location.hash.split('?')[1] || '');
    var token = params.get('token') || '';
    if (!token) {
      app.innerHTML = '<h1>Reset Password</h1>' +
        '<div class="card form" style="max-width:520px;"><div class="banner banner-err">Tautan reset tidak valid.</div><p class="muted" style="margin-top:12px;"><a href="#/lupa-password">Minta tautan baru</a>.</p></div>';
      return;
    }
    window._portalResetToken = token;
    app.innerHTML = '<h1>Reset Password</h1>' +
      '<div class="card form" style="max-width:520px;"><div id="rpMsg"></div>' +
      '<label>Kata sandi baru (min 8 karakter) <span class="req">*</span></label><span style="display:flex;gap:8px;"><input id="rpNew" type="password" required style="flex:1;min-width:0;"><button type="button" class="btn btn-secondary" style="min-width:44px;min-height:44px;padding:10px 12px;" title="Tampilkan kata sandi" aria-label="Tampilkan kata sandi" onclick="portalTogglePass(\'rpNew\', this)">' + PORTAL_ICON_EYE + '</button></span>' +
      '<label>Konfirmasi kata sandi baru <span class="req">*</span></label><span style="display:flex;gap:8px;"><input id="rpConfirm" type="password" required style="flex:1;min-width:0;"><button type="button" class="btn btn-secondary" style="min-width:44px;min-height:44px;padding:10px 12px;" title="Tampilkan kata sandi" aria-label="Tampilkan kata sandi" onclick="portalTogglePass(\'rpConfirm\', this)">' + PORTAL_ICON_EYE + '</button></span>' +
      '<button class="btn btn-primary" style="margin-top:14px;" onclick="portalDoReset()">Simpan Kata Sandi Baru</button>' +
      '<p class="muted" style="margin-top:12px;"><a href="#/masuk">Kembali ke halaman masuk</a>.</p></div>';
  }
  window.portalTogglePass = function (id, btn) {
    var el = document.getElementById(id);
    if (!el) return;
    var show = el.type === 'password';
    el.type = show ? 'text' : 'password';
    btn.innerHTML = show ? PORTAL_ICON_EYE_OFF : PORTAL_ICON_EYE;
    btn.title = show ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi';
    btn.setAttribute('aria-label', btn.title);
  };
  window.portalToggleAcc = function (id) {
    var el = document.getElementById(id);
    if (!el) return;
    var open = el.classList.toggle('open');
    var head = el.querySelector('.acc-head');
    if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  window.portalSetAllAcc = function (open) {
    var list = document.querySelectorAll('.acc');
    for (var i = 0; i < list.length; i++) {
      list[i].classList.toggle('open', !!open);
      var head = list[i].querySelector('.acc-head');
      if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
  };
  window.portalDoReset = async function () {
    var box = document.getElementById('rpMsg');
    var pw = document.getElementById('rpNew').value;
    var cf = document.getElementById('rpConfirm').value;
    if (!pw || pw.length < 8) { if (box) box.innerHTML = '<div class="banner banner-err">Kata sandi baru minimal 8 karakter.</div>'; return; }
    if (pw !== cf) { if (box) box.innerHTML = '<div class="banner banner-err">Konfirmasi kata sandi tidak sama.</div>'; return; }
    var res = await apiP('/applicants/reset-password', { method: 'POST', body: { token: window._portalResetToken || '', newPassword: pw } });
    if (res.success) {
      clearSession();
      toast(res.message || 'Kata sandi berhasil direset. Silakan masuk.');
      location.hash = '#/masuk';
      render();
      return;
    }
    if (box) box.innerHTML = '<div class="banner banner-err">' + esc(res.message || 'Reset gagal.') + '</div>' +
      '<p class="muted" style="margin-top:12px;"><a href="#/lupa-password">Minta tautan baru</a>.</p>';
  };
  // P4: CAPTCHA hitung + honeypot + dua persetujuan terpisah (UU PDP).
  var regCaptchaId = '';
  async function portalLoadCaptcha() {
    var res = await apiP('/captcha');
    if (res.success && res.data) {
      regCaptchaId = res.data.captchaId;
      var q = document.getElementById('rgCaptchaQ');
      if (q) q.textContent = res.data.question;
    }
  }
  function renderRegister(app) {
    if (getMe()) { location.hash = '#/profil'; return; }
    app.innerHTML = '<h1>Daftar Akun Pelamar</h1>' +
      '<div class="card form" style="max-width:520px;"><div id="regMsg"></div>' +
      '<label>Nama lengkap <span class="req">*</span></label><input id="rgName" required>' +
      '<label>Email <span class="req">*</span></label><input id="rgEmail" type="email" required>' +
      '<label>Nomor HP (opsional)</label><input id="rgPhone">' +
      '<label>Kata sandi (min 8 karakter) <span class="req">*</span></label><span style="display:flex;gap:8px;"><input id="rgPass" type="password" required style="flex:1;min-width:0;"><button type="button" class="btn btn-secondary" style="min-width:44px;min-height:44px;padding:10px 12px;" title="Tampilkan kata sandi" aria-label="Tampilkan kata sandi" onclick="portalTogglePass(\'rgPass\', this)">' + PORTAL_ICON_EYE + '</button></span>' +
      '<label>Buktikan Anda manusia <span class="req">*</span>: <span id="rgCaptchaQ">memuat…</span></label><input id="rgCaptchaA" inputmode="numeric" placeholder="Jawaban angka">' +
      '<p class="muted"><button class="link" onclick="portalLoadCaptcha()">Muat soal baru</button></p>' +
      '<label class="check"><input id="rgConsentApp" type="checkbox"> Saya menyetujui data saya diproses untuk keperluan lamaran ini. (wajib)</label>' +
      '<label class="check"><input id="rgConsentPool" type="checkbox"> Saya bersedia data saya disimpan di talent pool untuk lowongan mendatang. (opsional)</label>' +
      '<input id="rgWebsite" type="text" tabindex="-1" autocomplete="off" style="position:absolute; left:-9999px; opacity:0;" aria-hidden="true">' +
      '<button class="btn btn-primary" style="margin-top:14px;" onclick="portalDoRegister()">Daftar</button>' +
      '<p class="muted" style="margin-top:12px;">Sudah punya akun? <a href="#/masuk">Masuk di sini</a>.</p></div>';
    portalLoadCaptcha();
  }
  window.portalLoadCaptcha = portalLoadCaptcha;
  window.portalDoRegister = async function () {
    var res = await apiP('/applicants/register', { method: 'POST', body: { name: document.getElementById('rgName').value.trim(), email: document.getElementById('rgEmail').value.trim(), phone: document.getElementById('rgPhone').value.trim(), password: document.getElementById('rgPass').value, captchaId: regCaptchaId, captchaAnswer: document.getElementById('rgCaptchaA').value.trim(), consentApplication: !!document.getElementById('rgConsentApp').checked, consentTalentPool: !!document.getElementById('rgConsentPool').checked, website: document.getElementById('rgWebsite').value } });
    if (!res.success) {
      document.getElementById('regMsg').innerHTML = '<div class="banner banner-err">' + esc(res.message || 'Pendaftaran gagal.') + '</div>';
      portalLoadCaptcha();
      return;
    }
    document.getElementById('regMsg').innerHTML = '<div class="banner banner-ok">Akun dibuat. Cek email Anda untuk tautan aktivasi (berlaku 24 jam). Bila tidak ada email, kirim ulang dari <a href="#/aktivasi">halaman aktivasi</a> atau minta aktivasi manual ke tim HR.</div>';
  };
  function accHead(id, title, open, danger) {
    return '<button type="button" class="acc-head' + (danger ? ' danger' : '') + '" onclick="portalToggleAcc(\'' + id + '\')" aria-expanded="' + (open ? 'true' : 'false') + '"><span class="chev">' + PORTAL_CHEV + '</span><span>' + title + '</span></button>';
  }
  function selHtml(id, opts, val) {
    return '<select id="' + id + '"><option value="">Pilih</option>' + opts.map(function (o) { return '<option' + (o === val ? ' selected' : '') + '>' + o + '</option>'; }).join('') + '</select>';
  }
  function docsHtml(me) {
    var docs = (me && me.documents) || [];
    var groups = DOC_GROUPS.map(function (g) {
      var mine = docs.filter(function (d) { return d.category === g.cat; });
      var cards = mine.map(function (d) {
        return '<div class="doc-card"><div class="doc-name">' + esc(d.name) + (d.uploadedAt ? '<div class="doc-date">(' + fmtDate(d.uploadedAt) + ')</div>' : '') + '</div>' +
          '<div class="doc-bar">' + (g.single ? '<button type="button" onclick="portalDocPick(\'' + g.cat + '\')" aria-label="Ganti dokumen" title="Ganti dokumen">' + PORTAL_ICON_PENCIL + '</button>' : '') +
          '<button type="button" onclick="portalDocDelete(\'' + d.id + '\', \'' + g.cat + '\')" aria-label="Hapus dokumen" title="Hapus dokumen">' + PORTAL_ICON_TRASH + '</button></div></div>';
      }).join('');
      var addCard = (!g.single || !mine.length) ? '<div class="doc-card add" onclick="portalDocPick(\'' + g.cat + '\')"><div class="doc-name">Tambah Dokumen</div><div class="doc-bar"><span class="doc-add-ic">' + PORTAL_ICON_PLUS + '</span></div></div>' : '';
      return '<div class="doc-group"><h4>' + (g.required ? '<span class="req">*</span> ' : '') + g.label + '</h4><div class="doc-grid">' + cards + addCard + '</div></div>';
    }).join('');
    var inputs = DOC_GROUPS.map(function (g) { return '<input type="file" id="docFile-' + g.cat + '" hidden onchange="portalDocPicked(\'' + g.cat + '\', this)">'; }).join('');
    return groups + inputs;
  }
  function appsHtml(list) {
    if (!list.length) return '<p class="muted" style="margin-top:12px;">Belum ada lamaran.</p>';
    return list.map(function (a) {
      return '<div class="app-card"><h4><a href="#/job/' + esc(a.jobId) + '">' + esc(a.jobTitle) + '</a></h4>' +
        (a.jobLocation ? '<p class="meta">' + PORTAL_ICON_PIN + ' ' + esc(a.jobLocation) + '</p>' : '') +
        '<p>' + esc(STAGE_LABELS[a.candidateStage] || a.candidateStage || 'Lamaran terkirim') + '</p>' +
        '<p class="muted">' + fmtDate(a.appliedAt) + '</p></div>';
    }).join('');
  }
  function savedHtml(saved) {
    if (!saved.length) return '<p class="muted" style="margin-top:12px;">Belum ada lamaran tersimpan. Simpan lowongan dari halaman detail lowongan untuk melihatnya di sini.</p>';
    return saved.map(function (s) {
      return '<div class="app-card"><h4><a href="#/job/' + esc(s.jobId) + '">' + esc(s.jobTitle) + '</a></h4>' +
        (s.location ? '<p class="meta">' + PORTAL_ICON_PIN + ' ' + esc(s.location) + '</p>' : '') +
        '<p style="margin-top:8px;"><a class="btn btn-primary btn-sm" href="#/job/' + esc(s.jobId) + '">Lihat &amp; Lamar</a> <button class="btn btn-outline btn-sm" onclick="portalUnsaveJob(\'' + esc(s.jobId) + '\')">Hapus dari Simpanan</button></p></div>';
    }).join('');
  }
  function entryHtml(kind, e) {
    e = e || {};
    var fields = ENTRY_FIELDS[kind].map(function (f) {
      var val = e[f[0]] || '';
      if (f[2] === 'select') {
        return '<label>' + f[1] + '</label><select class="f-' + f[0] + '"><option value=""></option>' + f[3].map(function (o) { return '<option' + (o === val ? ' selected' : '') + '>' + o + '</option>'; }).join('') + '</select>';
      }
      return '<label>' + f[1] + '</label><input type="' + f[2] + '" class="f-' + f[0] + '" value="' + esc(val) + '">';
    }).join('');
    return '<div class="entry" data-entry="' + kind + '" data-id="' + esc(e.id || '') + '">' + fields + '<p class="entry-del"><button type="button" class="link danger" onclick="portalRemoveEntry(this)">Hapus entri</button></p></div>';
  }
  function sectionForm(kind, list) {
    var items = (list || []).map(function (e) { return entryHtml(kind, e); }).join('');
    return '<form class="form" onsubmit="return portalSaveEntries(event, \'' + kind + '\')"><div id="entries-' + kind + '">' + items + '</div>' +
      '<p style="margin-top:10px;"><button type="button" class="link" onclick="portalAddEntry(\'' + kind + '\')">+ Tambah</button></p>' +
      '<button class="btn btn-primary" type="submit" style="margin-top:6px;">Simpan</button></form>';
  }
  async function renderProfile(app) {
    if (!getToken()) { location.hash = '#/masuk'; return; }
    var me = await freshMe();
    if (!me) { location.hash = '#/masuk'; return; }
    var apps = await apiP('/applicants/applications');
    var list = apps.success && Array.isArray(apps.data) ? apps.data : [];
    var alertsRes = await apiP('/applicants/alerts');
    var alerts = alertsRes.success && Array.isArray(alertsRes.data) ? alertsRes.data : [];
    var savedRes = await apiP('/applicants/saved');
    var saved = savedRes.success && Array.isArray(savedRes.data) ? savedRes.data : [];
    app.innerHTML = '<h1>Profil Saya</h1>' +
      '<div class="card"><p><b>Email:</b> ' + esc(me.email || '') +
      (me.status === 'PENDING_ACTIVATION' ? ' <span class="badge badge-waiting">Belum teraktivasi</span> <button class="btn btn-secondary" onclick="portalDoProfileResend(\'' + esc(me.email || '') + '\')">Kirim Ulang</button><span id="pfResendMsg"></span>' : '') + '</p>' +
      (me.status === 'PENDING_ACTIVATION' ? '<p class="muted">Akun Anda belum diaktivasi sehingga belum bisa melamar. Tautan aktivasi berlaku 24 jam; tombol Kirim Ulang mengirim tautan baru ke email di atas.</p>' : '') + '</div>' +
      '<div class="acc-tools"><button type="button" onclick="portalSetAllAcc(true)">+ Buka semua bagian</button><button type="button" onclick="portalSetAllAcc(false)">− Tutup semua bagian</button></div>' +
      '<div class="acc" id="accDokumen">' + accHead('accDokumen', 'Dokumen Saya', false) + '<div class="acc-body" id="accDokumenBody">' + docsHtml(me) + '</div></div>' +
      '<div class="acc open" id="accInfo">' + accHead('accInfo', 'Informasi Profil', true) + '<div class="acc-body">' +
      '<p style="margin-top:12px;"><b>Kelengkapan profil inti: ' + me.percent + '%</b></p>' +
      (me.complete ? '<p><span class="badge badge-verified">✓ Profil inti lengkap, Anda bisa melamar.</span></p>' : '<p class="muted">Masih kurang: ' + esc(me.missing.join(', ')) + '.</p>') +
      '<p class="muted">Kolom bertanda <span class="req">*</span> merah wajib diisi agar bisa melamar; kolom lain bebas diisi atau dikosongkan.</p>' +
      '<form class="form" onsubmit="return portalSaveProfile(event)">' +
      '<label>Nama lengkap <span class="req">*</span></label><input id="pfName" value="' + esc(me.name || '') + '" required>' +
      '<label>Tanggal lahir</label><input id="pfBirthDate" type="date" value="' + esc(me.birthDate || '') + '">' +
      '<label>Tempat lahir</label><input id="pfBirthPlace" value="' + esc(me.birthPlace || '') + '">' +
      '<label>Jenis kelamin</label>' + selHtml('pfGender', OPT_GENDERS, me.gender || '') +
      '<label>Status pernikahan</label>' + selHtml('pfMarital', OPT_MARITAL, me.maritalStatus || '') +
      '<label>Nomor HP <span class="req">*</span></label><input id="pfPhone" value="' + esc(me.phone || '') + '">' +
      '<label>Tipe ID</label>' + selHtml('pfIdType', OPT_ID_TYPES, me.idType || '') +
      '<label>Nomor ID (NIK / nomor paspor)</label><input id="pfIdNumber" value="' + esc(me.idNumber || '') + '">' +
      '<label>Posisi terakhir</label><input id="pfLastPosition" value="' + esc(me.lastPosition || '') + '">' +
      '<label>Perusahaan terakhir</label><input id="pfLastCompany" value="' + esc(me.lastCompany || '') + '">' +
      '<label>LinkedIn</label><input id="pfLinkedin" placeholder="https://www.linkedin.com/in/anda" value="' + esc(me.linkedin || '') + '">' +
      '<div class="subhead">Informasi Alamat</div>' +
      '<label>Negara tempat tinggal</label><input id="pfCountry" value="' + esc(me.country || '') + '">' +
      '<label>Provinsi</label><input id="pfProvince" value="' + esc(me.province || '') + '">' +
      '<label>Kota / Kabupaten</label><input id="pfCity" value="' + esc(me.city || '') + '">' +
      '<label>Kecamatan</label><input id="pfDistrict" value="' + esc(me.district || '') + '">' +
      '<label>Kelurahan</label><input id="pfVillage" value="' + esc(me.village || '') + '">' +
      '<label>RT / RW</label><input id="pfRtRw" value="' + esc(me.rtRw || '') + '">' +
      '<label>Alamat saat ini</label><textarea id="pfAddress">' + esc(me.address || '') + '</textarea>' +
      '<label>Kode pos</label><input id="pfPostalCode" value="' + esc(me.postalCode || '') + '">' +
      '<button class="btn btn-primary" type="submit" style="margin-top:12px;">Simpan Profil</button></form></div></div>' +
      '<div class="acc" id="accLamaran">' + accHead('accLamaran', 'Lamaran Saya (' + list.length + ')', false) + '<div class="acc-body">' + appsHtml(list) + '</div></div>' +
      '<div class="acc" id="accSaved">' + accHead('accSaved', 'Lamaran Tersimpan', false) + '<div class="acc-body">' + savedHtml(saved) + '</div></div>' +
      '<div class="acc" id="accEdu">' + accHead('accEdu', 'Pendidikan <span class="req">*</span>', false) + '<div class="acc-body">' + '<p class="muted" style="margin-top:12px;">Wajib untuk melamar: isi minimal satu pendidikan, lalu tekan Simpan.</p>' + sectionForm('educations', me.educations) + '</div></div>' +
      '<div class="acc" id="accLang">' + accHead('accLang', 'Kemampuan Bahasa', false) + '<div class="acc-body">' + sectionForm('languages', me.languages) + '</div></div>' +
      '<div class="acc" id="accCert">' + accHead('accCert', 'Sertifikasi', false) + '<div class="acc-body">' + sectionForm('certifications', me.certifications) + '</div></div>' +
      '<div class="acc" id="accExp">' + accHead('accExp', 'Pengalaman Kerja', false) + '<div class="acc-body">' + sectionForm('experiences', me.experiences) + '</div></div>' +
      '<div class="acc" id="accOrg">' + accHead('accOrg', 'Aktivitas Organisasi', false) + '<div class="acc-body">' + sectionForm('organizations', me.organizations) + '</div></div>' +
      '<div class="acc" id="accAlert">' + accHead('accAlert', 'Job Alert', false) + '<div class="acc-body">' +
      '<p class="muted" style="margin-top:12px;">Saat lowongan baru yang cocok diaktifkan HR, Anda menerima notifikasi lonceng di portal ini.</p>' +
      '<form class="form" onsubmit="return portalSaveAlert(event)">' +
      '<label>Kata kunci (judul/deskripsi)</label><input id="alKeyword">' +
      '<label>Lokasi</label><input id="alLocation">' +
      '<label>Klasifikasi</label><input id="alClassification">' +
      '<label>Mode kerja</label><select id="alWorkMode"><option value="">Semua</option><option>On-site</option><option>Hybrid</option><option>Remote</option></select>' +
      '<button class="btn btn-primary" type="submit" style="margin-top:12px;">Simpan Job Alert</button></form>' +
      (alerts.length ? alerts.map(function (al) { return '<p style="margin-top:10px;"><b>' + esc([al.keyword, al.location, al.classification, al.workMode].filter(Boolean).join(' • ') || '(tanpa kriteria)') + '</b> <button class="link" onclick="portalDeleteAlert(\'' + esc(al.id) + '\')">Hapus</button></p>'; }).join('') : '<p class="muted">Belum ada job alert.</p>') + '</div></div>';
  }
  async function renderSettings(app) {
    if (!getToken()) { location.hash = '#/masuk'; return; }
    var me = await freshMe();
    if (!me) { location.hash = '#/masuk'; return; }
    app.innerHTML = '<h1>Pengaturan</h1>' +
      '<div class="acc-tools"><button type="button" onclick="portalSetAllAcc(true)">+ Buka semua bagian</button><button type="button" onclick="portalSetAllAcc(false)">− Tutup semua bagian</button></div>' +
      '<div class="acc open" id="accSetSandi">' + accHead('accSetSandi', 'Ganti Kata Sandi', true) + '<div class="acc-body">' +
      '<form class="form" onsubmit="return portalChangePassword(event)">' +
      '<label>Kata sandi lama <span class="req">*</span></label><span style="display:flex;gap:8px;"><input id="pwOld" type="password" required style="flex:1;min-width:0;"><button type="button" class="btn btn-secondary" style="min-width:44px;min-height:44px;padding:10px 12px;" title="Tampilkan kata sandi" aria-label="Tampilkan kata sandi" onclick="portalTogglePass(\'pwOld\', this)">' + PORTAL_ICON_EYE + '</button></span>' +
      '<label>Kata sandi baru (min 8 karakter) <span class="req">*</span></label><span style="display:flex;gap:8px;"><input id="pwNew" type="password" required style="flex:1;min-width:0;"><button type="button" class="btn btn-secondary" style="min-width:44px;min-height:44px;padding:10px 12px;" title="Tampilkan kata sandi" aria-label="Tampilkan kata sandi" onclick="portalTogglePass(\'pwNew\', this)">' + PORTAL_ICON_EYE + '</button></span>' +
      '<button class="btn btn-outline" type="submit" style="margin-top:12px;">Ganti Kata Sandi</button></form></div></div>' +
      '<div class="acc" id="accSetPrivasi">' + accHead('accSetPrivasi', 'Data & Privasi (UU PDP)', false) + '<div class="acc-body">' +
      (me.consents ? '<p class="muted" style="margin-top:12px;">Persetujuan pemrosesan lamaran: dicatat ' + esc((me.consents.at || '').slice(0, 10)) + '.</p>' : '<p class="muted" style="margin-top:12px;">Akun ini dibuat sebelum fitur persetujuan — simpan persetujuan di bawah untuk mencatatnya.</p>') +
      '<form class="form" onsubmit="return portalSaveConsent(event)">' +
      '<label class="check"><input id="pfPool" type="checkbox"' + (me.consents && me.consents.talentPool ? ' checked' : '') + '> Simpan data saya di talent pool untuk lowongan mendatang.</label>' +
      '<button class="btn btn-outline" type="submit" style="margin-top:12px;">Simpan Persetujuan</button></form>' +
      '<p style="margin-top:14px;"><button class="btn btn-outline" onclick="portalExportData()">Unduh Data Saya (JSON)</button></p></div></div>' +
      '<div class="acc" id="accSetHapus">' + accHead('accSetHapus', 'Hapus Profil', false, true) + '<div class="acc-body">' +
      '<p class="muted" style="margin-top:12px;">Hapus akun: akun, lamaran portal, dan data pribadi Anda dihapus. Riwayat tahap kandidat yang sudah berjalan tetap tercatat tanpa nama (anonim). Tindakan ini tidak bisa dibatalkan.</p>' +
      '<p style="margin-top:14px;"><button class="btn btn-danger" onclick="portalDeleteAccount()">Hapus Profil Saya</button></p></div></div>';
  }
  function portalReadFile(file) {
    return new Promise(function (resolve) {
      if (!file) { resolve(null); return; }
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { resolve(null); };
      r.readAsDataURL(file);
    });
  }
  window.portalSaveProfile = async function (ev) {
    ev.preventDefault();
    function v(id) { var el = document.getElementById(id); return el ? el.value.trim() : ''; }
    var body = {
      name: v('pfName'), phone: v('pfPhone'), birthDate: v('pfBirthDate'), birthPlace: v('pfBirthPlace'),
      gender: v('pfGender'), maritalStatus: v('pfMarital'), idType: v('pfIdType'), idNumber: v('pfIdNumber'),
      lastPosition: v('pfLastPosition'), lastCompany: v('pfLastCompany'), linkedin: v('pfLinkedin'),
      country: v('pfCountry'), province: v('pfProvince'), city: v('pfCity'), district: v('pfDistrict'),
      village: v('pfVillage'), rtRw: v('pfRtRw'), address: v('pfAddress'), postalCode: v('pfPostalCode')
    };
    var res = await apiP('/applicants/me', { method: 'PUT', body: body });
    if (!res.success) { toast(res.message || 'Gagal menyimpan profil.', true); return false; }
    setSession(getToken(), res.data);
    toast('Profil tersimpan.');
    render();
    return false;
  };
  window.portalDocPick = function (cat) {
    var el = document.getElementById('docFile-' + cat);
    if (el) { el.value = ''; el.click(); }
  };
  window.portalDocPicked = async function (cat, input) {
    var file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 2800000) { toast('Ukuran file melebihi batas sekitar 3MB.', true); return; }
    var data = await portalReadFile(file);
    if (!data) { toast('File tidak bisa dibaca.', true); return; }
    var res = await apiP('/applicants/me/documents', { method: 'POST', body: { category: cat, name: file.name, data: data } });
    if (!res.success) { toast(res.message || 'Gagal mengunggah dokumen.', true); return; }
    toast('Dokumen terunggah.');
    if (cat === 'CV') { render(); return; }
    var body = document.getElementById('accDokumenBody');
    if (body) body.innerHTML = docsHtml({ documents: res.data.documents || [] });
  };
  window.portalDocDelete = async function (id, cat) {
    if (!confirm('Hapus dokumen ini?')) return;
    var res = await apiP('/applicants/me/documents/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!res.success) { toast(res.message || 'Gagal menghapus dokumen.', true); return; }
    toast('Dokumen dihapus.');
    if (cat === 'CV') { render(); return; }
    var body = document.getElementById('accDokumenBody');
    if (body) body.innerHTML = docsHtml({ documents: res.data.documents || [] });
  };
  window.portalAddEntry = function (kind) {
    var box = document.getElementById('entries-' + kind);
    if (!box) return;
    var tmp = document.createElement('div');
    tmp.innerHTML = entryHtml(kind, {});
    var node = tmp.firstChild;
    box.appendChild(node);
    var first = node.querySelector('input, select');
    if (first) first.focus();
  };
  window.portalRemoveEntry = function (btn) {
    var entry = btn.closest('[data-entry]');
    if (entry) entry.remove();
  };
  window.portalSaveEntries = async function (ev, kind) {
    ev.preventDefault();
    var box = document.getElementById('entries-' + kind);
    var entries = [];
    if (box) {
      var nodes = box.querySelectorAll('[data-entry]');
      for (var i = 0; i < nodes.length; i++) {
        var e = { id: nodes[i].getAttribute('data-id') || '' };
        ENTRY_FIELDS[kind].forEach(function (f) {
          var input = nodes[i].querySelector('.f-' + f[0]);
          e[f[0]] = input ? input.value : '';
        });
        entries.push(e);
      }
    }
    var body = {}; body[kind] = entries;
    var res = await apiP('/applicants/me', { method: 'PUT', body: body });
    if (!res.success) { toast(res.message || 'Gagal menyimpan.', true); return false; }
    setSession(getToken(), res.data);
    toast('Tersimpan.');
    render();
    return false;
  };
  window.portalUnsaveJob = async function (jobId) {
    var res = await apiP('/applicants/saved/' + encodeURIComponent(jobId), { method: 'DELETE' });
    if (!res.success) { toast(res.message || 'Gagal menghapus simpanan.', true); return; }
    toast('Simpanan dihapus.');
    render();
  };
  window.portalToggleSaveJob = async function (jobId, btn) {
    var saved = btn.getAttribute('data-saved') === '1';
    var res = saved ? await apiP('/applicants/saved/' + encodeURIComponent(jobId), { method: 'DELETE' }) : await apiP('/applicants/saved', { method: 'POST', body: { jobId: jobId } });
    if (!res.success) { toast(res.message || 'Gagal menyimpan lowongan.', true); return; }
    var now = !saved;
    btn.setAttribute('data-saved', now ? '1' : '0');
    btn.innerHTML = PORTAL_ICON_BOOKMARK + (now ? ' Tersimpan' : ' Simpan Lowongan');
    toast(now ? 'Lowongan disimpan.' : 'Lowongan dihapus dari simpanan.');
  };
  window.portalSaveConsent = async function (ev) {
    ev.preventDefault();
    var res = await apiP('/applicants/me', { method: 'PUT', body: { talentPool: !!document.getElementById('pfPool').checked } });
    if (!res.success) { toast(res.message || 'Gagal menyimpan persetujuan.', true); return false; }
    setSession(getToken(), res.data);
    toast('Persetujuan tersimpan.');
    render();
    return false;
  };
  window.portalExportData = async function () {
    var res = await apiP('/applicants/export');
    if (!res.success) { toast(res.message || 'Gagal mengunduh data.', true); return; }
    var blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'data-saya-xera-hr.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
  window.portalDeleteAccount = async function () {
    if (!confirm('Hapus akun pelamar Anda beserta semua data lamaran? Tindakan ini tidak bisa dibatalkan.')) return;
    var res = await apiP('/applicants/me', { method: 'DELETE' });
    if (!res.success) { toast(res.message || 'Gagal menghapus akun.', true); return; }
    clearSession();
    toast('Akun Anda telah dihapus.');
    location.hash = '#/';
    render();
  };
  window.portalSaveAlert = async function (ev) {
    ev.preventDefault();
    var res = await apiP('/applicants/alerts', { method: 'POST', body: { keyword: document.getElementById('alKeyword').value.trim(), location: document.getElementById('alLocation').value.trim(), classification: document.getElementById('alClassification').value.trim(), workMode: document.getElementById('alWorkMode').value } });
    if (!res.success) { toast(res.message || 'Gagal menyimpan job alert.', true); return false; }
    toast('Job alert disimpan.');
    render();
    return false;
  };
  window.portalDeleteAlert = async function (id) {
    var res = await apiP('/applicants/alerts/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!res.success) { toast(res.message || 'Gagal menghapus job alert.', true); return; }
    toast('Job alert dihapus.');
    render();
  };
  window.portalChangePassword = async function (ev) {
    ev.preventDefault();
    var res = await apiP('/applicants/change-password', { method: 'POST', body: { oldPassword: document.getElementById('pwOld').value, newPassword: document.getElementById('pwNew').value } });
    if (!res.success) { toast(res.message || 'Gagal mengganti kata sandi.', true); return false; }
    toast('Kata sandi berhasil diganti.');
    ev.target.reset();
    return false;
  };

  render();
})();
