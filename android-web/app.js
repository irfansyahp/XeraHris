'use strict';
/* ============================== helpers ============================== */
const $ = s => document.querySelector(s);
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function initials(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
}
function rp(n) { return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Number(n) || 0); }
function fmtDate(iso) {
  if (!iso) return '-';
  const d = new Date(String(iso).slice(0, 10) + 'T00:00:00');
  return isNaN(d) ? esc(iso) : d.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}
function fmtDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  return isNaN(d) ? esc(iso) : d.toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
let snackTimer = null;
/* Ikon Material Symbols Outlined (sama dengan berkas desain referensi, 30 Okt 2026) */
function msi(name, size, filled) {
  return '<span class="material-symbols-outlined' + (filled ? ' ms-fill' : '') + '" style="font-size:' + (size || 20) + 'px;" aria-hidden="true">' + name + '</span>';
}
function fmtFullDate(d) {
  const loc = curLang() === 'en' ? 'en-US' : curLang() === 'zh' ? 'zh-CN' : 'id-ID';
  return d.toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
function updateAppbarAvatar() {
  const el = document.getElementById('appbarAvatar');
  if (!el || !M.user) return;
  if (M.user.avatar) el.innerHTML = '<img src="' + esc(M.user.avatar) + '" alt="">';
  else el.textContent = initials(M.user.name || '');
}
function snack(msg, ms = 3400) {
  const el = $('#snackbar');
  if (!el) return;
  el.textContent = msg;
  // Purpose: removing and re-adding .show after a reflow restarts the
  // snackbar entrance, so a second message arriving while one is still
  // visible is noticed instead of silently replacing the text.
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(snackTimer);
  snackTimer = setTimeout(() => el.classList.remove('show'), ms);
}
/* [motion-port 11 Nov 2026, all menus] beUI animated-number pattern, ported
   to vanilla JS. Stat numbers count up once per render on every tab and
   sub-page; reduced-motion users keep the static final values.
   Purpose: counting numbers mark the figures as freshly loaded data, so a
   reopened tab reads as current instead of a static snapshot. */
function xeraParseCountText(text) {
  // Only a pure number with an optional trailing % is accepted: composites
  // such as 5/30 and currency keep their exact text untouched.
  const m = /^(\d+)(?:([.,])(\d+))?(%)?$/.exec(String(text == null ? '' : text).trim());
  if (!m) return null;
  const decimals = m[3] ? m[3].length : 0;
  const target = parseFloat(m[1] + '.' + (m[3] || '0'));
  if (!isFinite(target)) return null;
  return { target, decimals, sep: m[2] || '.', suffix: m[4] || '', raw: String(text).trim() };
}
function xeraFormatCount(parsed, v) {
  let s = parsed.decimals > 0 ? v.toFixed(parsed.decimals) : String(Math.round(v));
  if (parsed.sep === ',') s = s.replace('.', ',');
  return s + parsed.suffix;
}
function xeraCountUp(el, parsed) {
  const dur = 700;
  const start = performance.now();
  const tick = (now) => {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = xeraFormatCount(parsed, parsed.target * eased);
    if (p < 1) requestAnimationFrame(tick);
    else el.textContent = parsed.raw; // final frame restores the exact original text
  };
  el.textContent = xeraFormatCount(parsed, 0);
  requestAnimationFrame(tick);
}
function xeraTryCountUp(el) {
  if (!el || el.dataset.xeraCounted) return;
  if (el.children && el.children.length > 0) return; // composite markup stays exact
  const parsed = xeraParseCountText(el.textContent);
  if (!parsed) return;
  el.dataset.xeraCounted = '1';
  xeraCountUp(el, parsed);
}
function initAndroidMotion() {
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.querySelectorAll('.stat-box .num').forEach(xeraTryCountUp);
  document.querySelectorAll('.leave-stat-val').forEach((wrap) => {
    // The leave figures live in an inner span set after render; fall back to
    // the wrapper itself when it holds plain text only.
    xeraTryCountUp(wrap.querySelector(':scope > span') || wrap);
  });
  xeraEnsureAndroidMotionObserver();
}
let xeraAndroidMotionObserver = null;
function xeraEnsureAndroidMotionObserver() {
  // Purpose: tabs render asynchronously into #tabContent and the leave
  // figures are filled in after render, so a DOM observer is what lets
  // those numbers count up too instead of only the first screen.
  if (xeraAndroidMotionObserver || !window.MutationObserver) return;
  let scheduled = false;
  xeraAndroidMotionObserver = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      try { initAndroidMotion(); } catch (_) {}
    });
  });
  xeraAndroidMotionObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
}
try { initAndroidMotion(); } catch (_) {}
function statusBadge(st) {
  const cls = st === 'APPROVED' ? 'badge-approved' : st === 'REJECTED' ? 'badge-rejected' : st === 'PENDING' ? 'badge-pending' : 'badge-neutral';
  const lbl = st === 'APPROVED' ? t('st.approved') : st === 'REJECTED' ? t('st.rejected') : st === 'PENDING' ? t('st.pending') : st;
  return `<span class="badge ${cls}">${esc(lbl)}</span>`;
}
function geoBadge(g) {
  if (g === 'VERIFIED') return '<span class="badge badge-approved">' + t('geo.badgeVerified') + '</span>';
  if (g === 'OUTSIDE_RADIUS') return '<span class="badge badge-rejected">' + t('geo.badgeOutside') + '</span>';
  return '<span class="badge badge-neutral">' + t('geo.badgeUnverified') + '</span>';
}
// Badge flag anomali lokasi (A6) — anotasi untuk peninjauan HR, bukan bukti pemalsuan.
function gpsFlagsBadge(a) {
  const flags = (a.gpsFlags || []).concat(a.outGpsFlags || []);
  if (!flags.length) return '';
  const labels = { 'null-island': t('flag.nullIsland'), 'zero-accuracy': t('flag.zeroAcc'), 'coarse-accuracy': t('flag.coarse'), 'impossible-travel': t('flag.impossible') };
  return '<span class="badge" style="background:#fef3c7; color:#92400e; margin-left:4px;">' + t('geo.anomalyPrefix') + esc(flags.map(f => labels[f] || f).join(', ')) + '</span>';
}
const TYPE_LABELS = { LEAVE: 'type.leave', PERMISSION: 'type.leave', REIMBURSEMENT: 'type.reimb', OVERTIME: 'type.overtime' };
const LEAVE_KINDS = {
  CUTI_TAHUNAN: { type: 'LEAVE' },
  SAKIT: { type: 'PERMISSION' },
  IZIN_PRIBADI: { type: 'PERMISSION' },
  MELAHIRKAN: { type: 'PERMISSION' },
  KEGUGURAN: { type: 'PERMISSION' },
  HAID: { type: 'PERMISSION' },
  MENIKAH: { type: 'PERMISSION' },
  ISTRI_MELAHIRKAN: { type: 'PERMISSION' },
  ANAK_MENIKAH: { type: 'PERMISSION' },
  KHITAN_BAPTIS: { type: 'PERMISSION' },
  KELUARGA_INTI_MENINGGAL: { type: 'PERMISSION' },
  KELUARGA_SERUMAH_MENINGGAL: { type: 'PERMISSION' },
  IBADAH: { type: 'PERMISSION' },
};
function leaveKindLabel(st) { return LEAVE_KINDS[st] ? t('lk.' + st) : ''; }
function leaveKindInfo(st) { return LEAVE_KINDS[st] ? t('lk.' + st + '.info') : ''; }
function reqTypeText(r) { const key = TYPE_LABELS[r.type]; const base = key ? t(key) : r.type; const k = (r.type === 'LEAVE' || r.type === 'PERMISSION') ? leaveKindLabel(r.subType) : ''; return k ? base + ' • ' + k : base; }

/* ============================== bahasa (29 Okt 2026) ============================== */
/* Pilihan bahasa tersimpan di localStorage key 'xera-lang' (dipakai bersama web).
   Tahap 1: navigasi, layar masuk, Beranda, dan Profil. String lain fallback ke Indonesia. */
const LANGS = { id: 'Indonesia', en: 'English', zh: '中文' };
const LANG_DICT = {
  id: {
    'nav.home': 'Beranda', 'nav.approvals': 'Approval', 'nav.attendance': 'Presensi', 'nav.profile': 'Profil',
    'login.sub': 'Masuk dengan akun kantor Anda untuk presensi, pengajuan, approval, dan slip gaji.',
    'login.email': 'Email Kantor / Username', 'login.password': 'Kata Sandi', 'login.btn': 'Masuk',
    'login.forgot': 'Lupa kata sandi? Hubungi tim HR untuk reset.',
    'login.title': 'Masuk ke Akun Anda', 'login.secure': 'Koneksi terenkripsi • Data Anda terlindungi',
    'login.support': 'Kendala akses? Hubungi HR Support perusahaan Anda.', 'login.forgotLink': 'Lupa Sandi?',
    'fp.back': 'Kembali ke Login', 'fp.proto': 'Protokol Pemulihan Akun ESS',
    'fp.t1': 'Lupa Kata Sandi?', 'fp.s1': 'Masukkan ID Karyawan/NIK dan email kantor yang terdaftar. Kode keamanan akan dikirim ke email tersebut.',
    'fp.nik': 'ID Karyawan / NIK', 'fp.nikPh': 'Contoh: EMP-001 atau NIK KTP',
    'fp.email': 'Email Kantor Terdaftar', 'fp.emailPh': 'nama@perusahaan.com',
    'fp.note1': 'Kode hanya dikirim bila ID dan email cocok dengan data karyawan.',
    'fp.send': 'Kirim Kode Verifikasi', 'fp.supportT': 'Butuh bantuan?',
    'fp.supportD': 'Hubungi HR perusahaan Anda bila ID karyawan atau email tidak dikenali.',
    'fp.step2': 'Langkah 2 dari 3', 'fp.t2': 'Verifikasi Email Kantor',
    'fp.s2': 'Kode keamanan 6 digit telah dikirim ke', 'fp.validFor': 'Kode berlaku',
    'fp.code': 'Kode Keamanan', 'fp.codePh': '6 digit', 'fp.verify': 'Verifikasi & Lanjutkan',
    'fp.resendQ': 'Tidak menerima kode?', 'fp.resend': 'Kirim Ulang',
    'fp.spam': 'Periksa juga folder Spam atau Promosi bila kode belum muncul.',
    'fp.step3': 'Langkah 3 dari 3', 'fp.t3': 'Buat Kata Sandi Baru',
    'fp.s3': 'Kata sandi baru harus memenuhi semua ketentuan berikut.',
    'fp.new': 'Kata Sandi Baru', 'fp.confirm': 'Konfirmasi Kata Sandi Baru',
    'fp.ruleLen': 'Minimal 8 karakter', 'fp.ruleCase': 'Huruf besar dan huruf kecil',
    'fp.ruleDigit': 'Minimal 1 angka', 'fp.ruleSymbol': 'Minimal 1 simbol (!@#$%^&*)',
    'fp.match': 'Kata sandi cocok', 'fp.kick': 'Keluarkan akun dari semua perangkat lain',
    'fp.save': 'Simpan Sandi & Masuk ke Akun', 'fp.audit': 'Perubahan kata sandi tercatat di log keamanan.',
    'fp.expired': 'Kode kedaluwarsa. Minta kode baru.', 'fp.needRules': 'Kata sandi baru belum memenuhi semua ketentuan.',
    'fp.mismatch': 'Konfirmasi kata sandi tidak sama.',
    'pw.strength': 'Kekuatan', 'pw.weak': 'Lemah', 'pw.fair': 'Sedang', 'pw.good': 'Baik', 'pw.strong': 'Kuat',
    'appr.fAll': 'Semua', 'appr.fLeave': 'Cuti & Izin', 'appr.fReimb': 'Klaim Biaya', 'appr.fOt': 'Lembur',
    'appr.sumQueue': 'Antrean', 'appr.sumMine': 'Pengajuan Saya', 'appr.sumPending': 'Menunggu',
    'fin.outstanding': 'Sisa Tagihan',
    'mood.title': 'Check-in Mood Harian', 'mood.q': 'Bagaimana perasaanmu hari ini?',
    'mood.note': 'Catatan (opsional)', 'mood.notePh': 'Ceritakan singkat bila berkenan',
    'mood.save': 'Simpan Mood', 'mood.pickFirst': 'Pilih mood dulu ya.',
    'mood.history': 'Mood Saya Bulan Ini', 'mood.empty': 'Belum ada check-in bulan ini.',
    'mood.GREAT': 'Sangat Baik', 'mood.GOOD': 'Baik', 'mood.NEUTRAL': 'Biasa Saja', 'mood.BAD': 'Kurang Baik', 'mood.TERRIBLE': 'Buruk',
    'mood.team': 'Mood Tim Hari Ini', 'mood.teamCount': '{n} dari {total} karyawan sudah check-in',
    'let.searchPh': 'Cari surat (jenis, keperluan, nomor)',
    'let.fAll': 'Semua', 'let.fResmi': 'Surat Resmi', 'let.fTugas': 'Surat Tugas', 'let.fKontrak': 'Kontrak & Legal', 'let.fOther': 'Lainnya',
    'let.noResult': 'Tidak ada surat yang cocok dengan pencarian.',
    'let.reqNote': 'Butuh surat baru? Sampaikan keperluanmu ke HR, surat diterbitkan HR lewat HRIS web.',
    'ovt.title': 'Lembur Saya', 'ovt.recap': 'Rekap Lembur Bulan Ini',
    'ovt.approvedHours': 'Jam Disetujui', 'ovt.pendingHours': 'Jam Menunggu', 'ovt.est': 'Estimasi Kompensasi',
    'ovt.estNote': 'Estimasi dari tarif per jam yang tercatat pada pengajuan yang disetujui.',
    'ovt.new': 'Buat Pengajuan Lembur', 'ovt.history': 'Riwayat Pengajuan Lembur', 'ovt.empty': 'Belum ada pengajuan lembur.',
    'ovt.hours': 'jam',
    'swp.title': 'Tukar Shift', 'swp.empty': 'Belum ada pengajuan tukar shift.',
    'swp.note': 'Pengajuan tukar shift baru dibuat lewat HRIS web. Di sini kamu memantau status pengajuanmu dan memproses pengajuan di departemenmu bila berwenang.',
    'kpi.feedback': 'Catatan Reviewer', 'ot.todayBadge': 'Hari Ini',
    'lv.title': 'Kredit Cuti Tahunan', 'lv.hak': 'Hak Cuti', 'lv.pakai': 'Terpakai', 'lv.sisa': 'Sisa Cuti',
    'lv.usage': 'Tingkat Penggunaan', 'lv.period': 'Periode Kerja',
    'form.calDays': 'hari kalender', 'form.histTitle': 'Riwayat & Status Pengajuan', 'form.waiting': 'Menunggu', 'form.by': 'oleh',
    'login.emailPh': 'nama@perusahaan.com atau username',
    'cp.title': 'Ganti Kata Sandi',
    'cp.initialSub': 'Akun Anda masih memakai kata sandi awal. Buat kata sandi baru (minimal 8 karakter) untuk melanjutkan.',
    'cp.confirmFull': 'Konfirmasi Kata Sandi Baru',
    'cp.saveBtn': 'Simpan & Masuk',
    'tf.title': 'Verifikasi Dua Faktor',
    'tf.sub': 'Akun Anda memakai autentikasi dua faktor. Masukkan kode 6 digit dari aplikasi authenticator, atau kode pemulihan bila perangkat tidak tersedia.',
    'tf.code': 'Kode Authenticator / Pemulihan',
    'tf.btn': 'Verifikasi & Masuk',
    'tf.back': 'Kembali ke login',
    'tf.codePh': '123456 atau kode pemulihan',
    'greet.morning': 'Selamat pagi', 'greet.afternoon': 'Selamat siang', 'greet.evening': 'Selamat sore', 'greet.night': 'Selamat malam',
    'clock.label': 'PRESENSI', 'clock.in': 'Clock-In Masuk', 'clock.out': 'Clock-Out Pulang',
    'clock.notIn': 'Belum absen masuk', 'clock.working': 'Sedang bekerja — masuk ', 'clock.outDone': 'Sudah clock-out (',
    'clock.doneA': 'Presensi hari ini selesai — masuk ', 'clock.doneB': ', pulang ',
    'geo.verified': 'Lokasi terverifikasi dalam radius kantor', 'geo.outside': 'Lokasi di luar radius ', 'geo.flagged': ' — ditandai untuk HR', 'geo.unverified': 'Lokasi tidak terverifikasi (tanpa GPS)', 'geo.office': 'kantor',
    'place.label': 'Penempatan: ',
    'ot.patternWord': 'Pola', 'ot.title': 'Pola Shift Saya',
    'ot.loadFail': 'Pola shift gagal dimuat. Tarik untuk muat ulang atau ketuk tombol muat ulang di atas.',
    'ot.none': 'Belum ada pola shift yang ditugaskan untuk Anda. Hubungi HR bila Anda seharusnya sudah punya jadwal shift.',
    'ot.reload': 'Muat Ulang Pola Shift', 'ot.week': 'Lihat Jadwal Seminggu', 'ot.inactive': 'Nonaktif',
    'ot.inactiveLine': ' saat ini nonaktif — hubungi HR bila jadwal Anda tidak sesuai.',
    'ot.inAt': ' — masuk ', 'ot.tolerance': ', toleransi telat ', 'ot.toleranceMin': ' menit (terlambat bila masuk setelah ', 'ot.closeParen': ').', 'ot.dayOff': ' — hari ini libur pola.',
    'ca.title': 'Kasbon Saya', 'ca.empty': 'Belum ada kasbon. Ketuk tombol Ajukan Kasbon untuk membuat pengajuan baru.',
    'ca.detail': 'Lihat Detail', 'ca.note': 'Pencairan dan settlement kasbon ditangani HR/Finance lewat web HRIS.',
    'ca.active': n => ' — ' + n + ' aktif',
    'ca.applyBtn': 'Ajukan Kasbon', 'ca.formTitle': 'Pengajuan Kasbon Baru',
    'ca.amountLabel': 'Nominal (Rp)', 'ca.amountPh': 'cth: 500000',
    'ca.reasonLabel': 'Keperluan / Alasan', 'ca.reasonPh': 'Jelaskan keperluan kasbon ini',
    'ca.errAmount': 'Nominal kasbon harus lebih dari 0.', 'ca.errReason': 'Keperluan/alasan kasbon wajib diisi.', 'ca.errReasonLong': 'Keperluan/alasan maksimal 500 karakter.',
    'sv.title': 'Simpan Pinjam Saya', 'sv.empty': 'Belum ada rekening tabungan atau pinjaman. Ketuk tombol Ajukan Pinjaman untuk mengajukan pinjaman baru.',
    'sv.balance': 'Saldo Tabungan', 'sv.monthly': 'Simpanan bulanan ', 'sv.inactiveAcc': ' • Rekening nonaktif',
    'sv.loans': 'Pinjaman', 'sv.tx': 'Transaksi Terbaru', 'sv.noTx': 'Belum ada transaksi.', 'sv.noLoan': 'Belum ada pinjaman.',
    'sv.note': 'Setoran dan penarikan simpanan ditangani HR/Finance lewat web HRIS.',
    'sv.full': 'Lihat Riwayat Lengkap', 'sv.active': n => ' — ' + n + ' pinjaman aktif',
    'sv.applyBtn': 'Ajukan Pinjaman', 'sv.formTitle': 'Pengajuan Pinjaman Baru',
    'sv.amountLabel': 'Nominal Pinjaman (Rp)', 'sv.amountPh': 'cth: 2000000',
    'sv.tenorLabel': 'Tenor (bulan)', 'sv.tenorPh': '1-36, cth: 12', 'sv.tenorSuffix': n => ' • Tenor ' + n + ' bulan',
    'sv.reasonLabel': 'Keperluan / Alasan', 'sv.reasonPh': 'Jelaskan keperluan pinjaman ini',
    'sv.errAmount': 'Nominal pinjaman harus lebih dari 0.', 'sv.errReason': 'Keperluan/alasan pinjaman wajib diisi.', 'sv.errReasonLong': 'Keperluan/alasan maksimal 500 karakter.', 'sv.errTenor': 'Tenor harus bilangan bulat 1-36 bulan.',
    'cf.title': 'Form Saya', 'cf.empty': 'Tidak ada form custom yang ditugaskan kepada Anda. Pengisian form dilakukan lewat web HRIS.',
    'cf.note': 'Pengisian form dilakukan lewat web HRIS; di sini Anda bisa memantau statusnya.',
    'cf.pending': 'Menunggu approval', 'cf.approved': 'Disetujui', 'cf.rejected': 'Ditolak', 'cf.unfilled': 'Belum diisi',
    'on.title': 'Onboarding Saya', 'on.pct': '% selesai', 'on.done': 'Selamat — onboarding Anda selesai!', 'on.myTask': 'Tugas Anda',
    'stats.title': 'Ringkasan Perusahaan Hari Ini', 'stats.present': 'Hadir hari ini (', 'stats.approveWait': 'Pengajuan menunggu approval',
    'act.leave': 'Cuti & Izin', 'act.sick': 'Sakit', 'act.teamCal': 'Kalender Tim', 'act.reimb': 'Klaim Biaya', 'act.overtime': 'Lembur',
    'act.payslip': 'Slip Gaji', 'act.kpi': 'KPI Saya', 'act.letters': 'Surat Saya', 'act.holidays': 'Hari Libur', 'act.shift': 'Pola Shift', 'act.cash': 'Kasbon', 'act.savings': 'Simpan Pinjam', 'act.forms': 'Form Saya', 'act.scan': 'Pindai Aset',
    'act.more': 'Lainnya', 'act.allMenu': 'Semua Menu',
    'ast.title': 'Pindai Aset', 'ast.hint': 'Arahkan kamera ke kode QR pada label aset, atau ketik kodenya di bawah.', 'ast.camStarting': 'Menyiapkan kamera…', 'ast.camUnsupported': 'Kamera tidak tersedia di perangkat ini. Ketik kode aset secara manual.', 'ast.camDenied': 'Izin kamera ditolak. Ketik kode aset secara manual.',
    'ast.manualPh': 'Kode aset, cth: AST-NB-001', 'ast.lookup': 'Cari', 'ast.mine': 'Aset Saya', 'ast.mineEmpty': 'Tidak ada aset yang tercatat atas nama Anda.', 'ast.loading': 'Memuat…',
    'ast.notFoundTitle': 'Aset Tidak Ditemukan', 'ast.rescan': 'Pindai Lagi', 'ast.status': 'Status', 'ast.condition': 'Kondisi', 'ast.location': 'Lokasi', 'ast.holder': 'Pemegang', 'ast.noHolder': 'Di gudang/stok', 'ast.serial': 'Nomor Seri', 'ast.heldSince': 'Dipegang sejak', 'ast.history': 'Riwayat',
    'ast.limitedNote': 'Anda melihat info dasar aset ini. Detail penuh hanya untuk pemegang aset dan tim HR/GA.',
    'ast.opnameMark': 'Tandai Ditemukan di Opname', 'ast.opnameDone': 'Sudah ditandai ditemukan di sesi opname ini.',
    'ast.damage': 'Laporkan Rusak', 'ast.damageTitle': 'Lapor Aset Rusak', 'ast.damagePh': 'Jelaskan kerusakannya, cth: layar berkedip, baterai cepat habis', 'ast.damageSend': 'Kirim Laporan', 'ast.damageOk': 'Laporan terkirim. Tiket GA dibuat dan status aset menjadi Perawatan.', 'ast.price': 'Harga Beli', 'ast.bookValue': 'Nilai Buku',
    'appr.queue': 'Antrean Saya', 'appr.mine': 'Pengajuan Saya',
    'prof.data': 'Data Kepegawaian', 'prof.nik': 'NIK Karyawan', 'prof.email': 'Email', 'prof.dept': 'Departemen',
    'prof.placement': 'Lokasi Penempatan', 'prof.leaveLeft': 'Sisa Cuti', 'prof.days': 'hari', 'prof.leaveDebt': 'Hutang Cuti',
    'prof.marital': 'Status Pernikahan', 'prof.family': 'Anggota Keluarga Terdaftar', 'prof.people': 'orang', 'prof.familyTitle': 'Keluarga Terdaftar',
    'prof.payslip': 'Slip Gaji Saya', 'prof.kpi': 'KPI & Penilaian Kinerja', 'prof.letters': 'Dokumen & Surat', 'prof.changePw': 'Ganti Kata Sandi',
    'prof.attSettings': 'Pengaturan Absensi', 'prof.logout': 'Keluar dari Akun', 'prof.footer': 'XeraHR Mobile • Terhubung ke server perusahaan',
    'prof.placementAll': 'Semua lokasi (mobile)', 'prof.placementNone': 'Belum diatur',
    'prof.language': 'Bahasa', 'prof.languageNote': 'Pilihan bahasa berlaku juga di web HRIS.',
    'common.close': "Tutup",
    'common.cancel': "Batal",
    'common.confirm': "Konfirmasi",
    'common.processing': "Memproses…",
    'common.success': "Berhasil.",
    'common.save': "Simpan",
    'common.sendReq': "Kirim Pengajuan",
    'common.sendFail': "Pengajuan gagal dikirim.",
    'common.backProfile': "← Kembali ke Profil",
    'common.notFound': "Tidak ditemukan",
    'common.loadFailReq': "Gagal memuat data pengajuan.",
    'common.gpsFetching': "Mengambil lokasi GPS…",
    'common.clockFail': "Gagal mencatat presensi.",
    'common.to': " s/d ",
    'common.welcome': n => 'Selamat datang, ' + n + '.',
    'api.noConn': "Tidak dapat terhubung ke server.",
    'api.sessionEnd': "Sesi berakhir.",
    'api.sessionEndSnack': "Sesi berakhir. Silakan masuk kembali.",
    'api.reqFail': s => 'Permintaan gagal (' + s + ')',
    'st.approved': "Disetujui",
    'st.rejected': "Ditolak",
    'st.pending': "Menunggu",
    'st.submitted': "Diajukan",
    'geo.badgeVerified': "Lokasi Terverifikasi",
    'geo.badgeOutside': "Di Luar Radius",
    'geo.badgeUnverified': "Lokasi Tak Terverifikasi",
    'geo.anomalyPrefix': "⚠ Anomali lokasi: ",
    'flag.nullIsland': "koordinat (0,0)",
    'flag.zeroAcc': "akurasi GPS 0",
    'flag.coarse': "akurasi GPS > 2 km",
    'flag.impossible': "perpindahan mustahil (>1000 km/jam)",
    'type.leave': "Cuti & Izin",
    'type.reimb': "Klaim Reimbursement",
    'type.overtime': "Lembur",
    'oot.stPending': "Menunggu persetujuan",
    'sv.loanActive': "Aktif (dicicil)",
    'sv.loanPaid': "Lunas",
    'ca.partial': "Dibayar Sebagian",
    'ca.settled': "Lunas",
    'ot.day.mon': "Senin",
    'ot.day.tue': "Selasa",
    'ot.day.wed': "Rabu",
    'ot.day.thu': "Kamis",
    'ot.day.fri': "Jumat",
    'ot.day.sat': "Sabtu",
    'ot.day.sun': "Minggu",
    'ot.sheetFail': "Pola shift gagal dimuat. Periksa koneksi Anda lalu coba lagi.",
    'ot.weekOff': "Libur",
    'exit.title': "Keluar dari aplikasi?",
    'exit.desc': "Anda akan meninggalkan XeraHR Mobile dan kembali ke halaman sebelumnya.",
    'exit.stay': "Tetap di Aplikasi",
    'exit.yes': "Ya, Keluar",
    'queue.chip': n => '⏳ ' + n + ' presensi offline menunggu sinkron — terkirim otomatis saat ada koneksi.',
    'sync.done': n => n + ' presensi offline berhasil tersinkron.',
    'sync.rejectedPrefix': "Presensi offline ditolak server: ",
    'sync.contactHR': "hubungi HR",
    'sync.offline': "Tidak ada koneksi — presensi tersimpan di perangkat dan tersinkron otomatis saat online.",
    'onb.updated': "Checklist diperbarui.",
    'onb.updateFail': "Gagal memperbarui.",
    'auth.loginFail': "Login gagal.",
    'auth.saving': "Menyimpan…",
    'auth.saveLogin': "Simpan & Masuk",
    'auth.pwChanged': "Kata sandi berhasil diubah.",
    'auth.pwChangeFail': "Gagal mengganti kata sandi.",
    'auth.pwConfirmMismatchNew': "Konfirmasi kata sandi baru tidak sama.",
    'auth.pwConfirmMismatch': "Konfirmasi kata sandi tidak sama.",
    'auth.pwChangedShort': "Kata sandi diubah.",
    'auth.pwChangeFailShort': "Gagal mengubah kata sandi.",
    'auth.verifying': "Memverifikasi…",
    'auth.verifyLogin': "Verifikasi & Masuk",
    'auth.verifyFail': "Verifikasi gagal.",
    'auth.pinConfirmMismatch': "Konfirmasi PIN tidak sama.",
    'auth.pinCreated': "PIN dibuat.",
    'auth.pinCreateFail': "Gagal membuat PIN.",
    'auth.slipOpened': "Slip terbuka.",
    'auth.pinWrong': "PIN tidak sesuai.",
    'attSet.onlyHR': "Menu ini hanya untuk HR dan Superadmin.",
    'attSet.desc': "Batas jarak presensi dan Tugas Luar Kota. Hanya HR & Superadmin. Berlaku langsung untuk absen di Android maupun web.",
    'attSet.maxDist': "Jarak maksimum absen dari lokasi penempatan (meter, 10–5000)",
    'attSet.outside': "Bila di luar radius",
    'attSet.outsideFlag': "Tandai untuk HR (absen tetap tercatat)",
    'attSet.outsideBlock': "Blokir total (tombol absen ditolak server)",
    'attSet.ootActive': "Tugas Luar Kota aktif — penugasan yang disetujui menangguhkan cek jarak.",
    'attSet.saveBtn': "Simpan Pengaturan Absensi",
    'attSet.saved': "Pengaturan absensi tersimpan.",
    'attSet.saveFail': "Gagal menyimpan.",
    'face.loadFail': "FaceVerify tidak tersedia setelah dimuat.",
    'face.scriptFail': "Gagal memuat FaceVerify.",
    'face.stVerifying': "Memeriksa wajah…",
    'face.stSelfieRequired': "Foto selfie wajib — ambil foto, periksa hasilnya, lalu gunakan foto untuk verifikasi.",
    'face.stWaiting': "Menunggu verifikasi wajah…",
    'face.stFailRun': e => 'Verifikasi wajah gagal dijalankan (' + e + '). Coba ambil ulang foto.',
    'face.stNoFace': "Wajah tidak terdeteksi — pastikan wajah terlihat jelas dan pencahayaan cukup.",
    'face.stMulti': "Lebih dari satu wajah terdeteksi — pastikan hanya wajah Anda yang terlihat.",
    'face.stNotEnrolled': "Wajah Anda belum terdaftar — hubungi HR untuk pendaftaran wajah.",
    'face.stMismatch': "Wajah tidak cocok dengan foto terdaftar.",
    'face.stMatched': "Wajah terdeteksi dan cocok dengan foto terdaftar.",
    'face.stDetected': "Wajah terdeteksi.",
    'face.notPassed': "Verifikasi wajah belum lolos.",
    'clk.gpsNone': "GPS tidak tersedia — lokasi dicatat tanpa koordinat.",
    'cam.deniedFace': "Kamera tidak dapat diakses (izin ditolak / tidak ada kamera). Verifikasi wajah aktif, jadi presensi tidak bisa dilanjutkan tanpa foto.",
    'cam.deniedOpt': "Kamera tidak dapat diakses (izin ditolak / tidak ada kamera). Anda tetap bisa melanjutkan presensi tanpa foto.",
    'cam.unsupportedFace': "Perangkat ini tidak mendukung akses kamera. Verifikasi wajah aktif, jadi presensi tidak bisa dilanjutkan tanpa foto.",
    'cam.unsupportedOpt': "Perangkat ini tidak mendukung akses kamera. Anda tetap bisa melanjutkan presensi tanpa foto.",
    'cam.notReadyFace': "Kamera belum siap. Coba lagi.",
    'cam.notReadyOpt': "Kamera belum siap. Coba lagi, atau lanjutkan tanpa foto.",
    'cam.deniedSimple': "Kamera tidak dapat diakses.",
    'clk.reviewTitle': "Periksa Foto Anda",
    'clk.reviewDesc': "Periksa foto Anda sebelum dikirim.",
    'clk.retake': "Ambil Ulang",
    'clk.usePhoto': "Gunakan Foto Ini",
    'clk.selfieSuffix': " + Foto Selfie",
    'clk.selfieDesc': "Ambil foto selfie sebagai bukti presensi, seperti di web.",
    'clk.retakePhoto': "Ulangi Foto",
    'clk.takePhoto': "Ambil Foto",
    'clk.confirmPrefix': "Konfirmasi ",
    'clk.faceRequiredNote': "Foto selfie wajib — tombol Konfirmasi aktif setelah wajah terverifikasi.",
    'clk.faceOptionalNote': "Foto bersifat opsional — Anda bisa konfirmasi tanpa foto bila kamera bermasalah.",
    'lk.CUTI_TAHUNAN': "Cuti Tahunan",
    'lk.CUTI_TAHUNAN.info': "Memotong saldo cuti tahunanmu. Alur persetujuan: Atasan → Manager → HR. Bila sisa cuti tidak mencukupi, centang opsi Hutang Cuti untuk meminjam jatah tahun depan (wajib persetujuan HR).",
    'lk.SAKIT': "Sakit",
    'lk.SAKIT.info': "Tidak memotong saldo cuti. Alur: Atasan → HR. Lampirkan foto surat keterangan dokter, terutama bila lebih dari 1 hari.",
    'lk.IZIN_PRIBADI': "Izin Pribadi / Keperluan Mendesak",
    'lk.IZIN_PRIBADI.info': "Tidak memotong saldo cuti. Alur: Atasan → HR. Tulis keperluannya di keterangan.",
    'lk.MELAHIRKAN': "Cuti Melahirkan",
    'lk.MELAHIRKAN.info': "Hak menurut UU: 3 bulan dengan gaji penuh (UU KIA memungkinkan perpanjangan s/d 6 bulan sesuai ketentuan). Tidak memotong saldo cuti tahunan. Alur: Atasan → HR.",
    'lk.KEGUGURAN': "Cuti Keguguran",
    'lk.KEGUGURAN.info': "Hak menurut UU: 1,5 bulan. Tidak memotong saldo cuti tahunan. Alur: Atasan → HR.",
    'lk.HAID': "Izin Haid",
    'lk.HAID.info': "Hak menurut UU: 2 hari (hari pertama dan kedua masa haid). Tidak memotong saldo cuti. Alur: Atasan → HR.",
    'lk.MENIKAH': "Menikah",
    'lk.MENIKAH.info': "Hak menurut UU: 3 hari. Tidak memotong saldo cuti tahunan. Alur: Atasan → HR.",
    'lk.ISTRI_MELAHIRKAN': "Istri Melahirkan / Keguguran",
    'lk.ISTRI_MELAHIRKAN.info': "Hak menurut UU: 2 hari. Tidak memotong saldo cuti tahunan. Alur: Atasan → HR.",
    'lk.ANAK_MENIKAH': "Anak Menikah",
    'lk.ANAK_MENIKAH.info': "Hak menurut UU: 2 hari. Tidak memotong saldo cuti tahunan. Alur: Atasan → HR.",
    'lk.KHITAN_BAPTIS': "Khitanan / Baptis Anak",
    'lk.KHITAN_BAPTIS.info': "Hak menurut UU: 2 hari. Tidak memotong saldo cuti tahunan. Alur: Atasan → HR.",
    'lk.KELUARGA_INTI_MENINGGAL': "Keluarga Inti Meninggal Dunia",
    'lk.KELUARGA_INTI_MENINGGAL.info': "Suami/istri, orang tua, anak, atau mertua. Hak menurut UU: 2 hari. Tidak memotong saldo cuti tahunan. Alur: Atasan → HR.",
    'lk.KELUARGA_SERUMAH_MENINGGAL': "Anggota Keluarga Serumah Meninggal",
    'lk.KELUARGA_SERUMAH_MENINGGAL.info': "Hak menurut UU: 1 hari. Tidak memotong saldo cuti tahunan. Alur: Atasan → HR.",
    'lk.IBADAH': "Ibadah (termasuk Haji)",
    'lk.IBADAH.info': "Jatah sesuai kebijakan perusahaan; ibadah haji umumnya diberikan sekali selama masa kerja. Tidak memotong saldo cuti tahunan. Alur: Atasan → HR.",
    'oot.title': "Ajukan Tugas Luar Kota",
    'oot.desc': "Selama penugasan yang disetujui, cek jarak kantor ditangguhkan (atau dialihkan ke titik tugas bila diisi). Cek wajah tetap berlaku.",
    'oot.city': "Kota tujuan *",
    'oot.purpose': "Keperluan",
    'oot.start': "Tanggal mulai *",
    'oot.end': "Tanggal selesai *",
    'oot.lat': "Latitude titik tugas (opsional)",
    'oot.lng': "Longitude titik tugas (opsional)",
    'oot.radius': "Radius titik tugas (meter, opsional)",
    'oot.phCity': "Contoh: Jakarta",
    'oot.phPurpose': "Contoh: Kunjungan klien",
    'oot.phLat': "Contoh: -6.2088",
    'oot.phLng': "Contoh: 106.8456",
    'oot.phRadius': "Default 100",
    'oot.sending': "Mengirim…",
    'oot.required': "Kota tujuan, tanggal mulai, dan tanggal selesai wajib diisi.",
    'oot.dateOrder': "Tanggal selesai tidak boleh sebelum tanggal mulai.",
    'oot.sent': "Pengajuan terkirim.",
    'oot.sendFail': "Gagal mengirim pengajuan.",
    'oot.loadFail': "Gagal memuat pengajuan.",
    'oot.empty': "Belum ada pengajuan.",
    'visit.inOk': "Check-in kunjungan berhasil.",
    'visit.inFail': "Check-in kunjungan gagal.",
    'visit.outOk': "Check-out kunjungan berhasil.",
    'visit.outFail': "Check-out kunjungan gagal.",
    'visit.checkIn': "Check-In",
    'visit.checkOut': "Check-Out",
    'fin.reqLine': "Diminta ",
    'fin.approvedPrefix': "Disetujui ",
    'fin.disbMid': " • Dicairkan ",
    'fin.disbLine': "Dicairkan ",
    'fin.tenorMid': " • Tenor ",
    'fin.afterTenor': " bln • ",
    'fin.remainLabel': "Sisa ",
    'fin.sheetApproved': " • Disetujui ",
    'fin.sheetPaid': " • Terpotong ",
    'fin.periodOpen': " (periode ",
    'fin.periodClose': ")",
    'fin.periodOpenSheet': "(periode ",
    'sv.sheetBalA': "Saldo ",
    'sv.sheetBalB': " • Simpanan bulanan ",
    'sv.noAccount': "Belum ada rekening tabungan.",
    'sv.txFull': "Riwayat Transaksi",
    'ca.detailFail': "Detail kasbon gagal dimuat.",
    'ca.sheetTitlePrefix': "Kasbon — ",
    'ca.statusLabel': "Status: ",
    'ca.approvalLabel': " • Approval: ",
    'ca.proofLine': "Bukti pengeluaran ",
    'ca.returnedLine': "Dikembalikan ",
    'ca.payTitle': "Pembayaran",
    'ca.setTitle': "Settlement",
    'ca.dedTitle': "Potongan Payroll",
    'ca.payDisb': "Pencairan",
    'ca.payReturn': "Pengembalian",
    'ca.noPay': "Belum ada pembayaran.",
    'ca.noSet': "Belum ada settlement.",
    'ca.noDed': "Belum ada potongan payroll.",
    'ca.dedPeriod': "Periode ",
    'ca.dedApplied': "Teraplikasi di payroll terbit",
    'ca.dedPending': "Menunggu payroll terbit",
    'ca.setProof': "Bukti ",
    'ca.setReturn': " • Kembali ",
    'ca.setDed': " • Potongan payroll ",
    'home.placeAll': "Semua lokasi kantor",
    'home.picHR': "PIC: HR",
    'home.picSup': "PIC: Atasan",
    'home.waitTitle': n => 'Menunggu Persetujuan Anda (' + n + ')',
    'home.openQueue': "Buka Antrean Approval",
    'home.lastReq': "Pengajuan Terakhir Saya",
    'home.noReq': "Belum ada pengajuan. Ketuk tombol + untuk membuat pengajuan pertama Anda.",
    'home.statusLabel': "Status: ",
    'home.moments': "Momen Personal Hari Ini",
    'home.bday': "Ulang tahun hari ini — selamat ulang tahun! 🎂",
    'home.anniv': y => y + ' tahun masa kerja — terima kasih! 🌟',
    'ann.latest': "Pengumuman Terbaru",
    'v2.shiftToday': "Shift Kerja Hari Ini", 'v2.now': "Waktu Sekarang", 'v2.sched': "Jadwal Kantor",
    'v2.pillNotIn': "Belum Absen Masuk", 'v2.pillIn': "Sudah Absen Masuk", 'v2.pillDone': "Presensi Selesai",
    'v2.gpsTitle': "PRESENSI PINTAR GPS", 'v2.arrivedQ': "Sudah Tiba di Lokasi?", 'v2.heroIn': "Kamu Sudah Clock In", 'v2.heroDone': "Presensi Hari Ini Selesai",
    'v2.detectedAt': "Terdeteksi di area", 'v2.radiusChip': (r) => 'Radius ' + r + ' m', 'v2.tolerance': (m) => 'Toleransi ' + m + ' mnt',
    'v2.quotaTitle': "Ringkasan Kuota & Saldo", 'v2.leaveYear': (y) => 'Kuota tahun ' + y, 'v2.presentMonth': "Hadir Bulan Ini",
    'v2.caActive': "Kasbon Aktif", 'v2.activeCount': (n) => n + ' kasbon berjalan', 'v2.caNone': "Tidak ada kasbon aktif",
    'v2.menuTitle': "Menu Cepat Karyawan", 'v2.services': (n) => n + ' Layanan', 'v2.recentAtt': "Aktivitas Presensi Terakhir", 'v2.seeAll': "Lihat Semua",
    'v2.locTitle': "Verifikasi Lokasi GPS", 'v2.typeTitle': "Jenis Presensi", 'v2.confirmNow': "Konfirmasi Presensi Sekarang",
    'v2.openSheetNote': "Tombol konfirmasi membuka lembar presensi (GPS + foto bila diwajibkan perusahaan).",
    'v2.todayAct': "Aktivitas Hari Ini", 'v2.inTime': "Jam Masuk (In)", 'v2.outTime': "Jam Pulang (Out)", 'v2.success': "Sukses",
    'v2.waitOut': "Menunggu Jam Pulang", 'v2.outSched': (x) => 'Jadwal pulang: ' + x,
    'ann.none': "Belum ada pengumuman perusahaan.",
    'ann.general': "Umum",
    'appr.emptyQueue': "Tidak ada pengajuan yang menunggu persetujuan Anda saat ini.",
    'appr.emptyMine': "Anda belum memiliki pengajuan. Ketuk tombol + untuk membuat baru.",
    'appr.stage': "Tahap ",
    'appr.stageOf': " dari ",
    'appr.approve': "Setujui",
    'appr.reject': "Tolak",
    'appr.decApproveTitle': "Setujui Pengajuan",
    'appr.decRejectTitle': "Tolak Pengajuan",
    'appr.decNote': "Catatan (opsional)",
    'appr.decNotePh': "Tulis catatan untuk pengaju…",
    'appr.decDone': "Berhasil diproses.",
    'appr.decFail': "Gagal memproses.",
    'det.stageA': "Tahap ",
    'det.approvedBy': "Disetujui oleh ",
    'det.rejectedBy': "Ditolak oleh ",
    'det.waitingStage': "Sedang menunggu persetujuan tahap ini",
    'det.waitingPrev': "Menunggu tahap sebelumnya",
    'det.amount': "Nominal",
    'det.period': "Periode",
    'det.workdays': n => ' (' + n + ' hari kerja)',
    'det.download': "Unduh Lampiran (",
    'det.flow': "Alur Persetujuan",
    'det.submittedA': " • Diajukan ",
    'attach.downloadFail': "Lampiran gagal diunduh",
    'form.title': "Pengajuan Baru",
    'form.sub': "Pengajuan akan diteruskan ke atasan sesuai alur persetujuan perusahaan.",
    'form.type': "Jenis Pengajuan",
    'form.kind': "Keperluan",
    'form.groupLeave': "Cuti",
    'form.groupSick': "Izin & Sakit",
    'form.groupSpecial': "Cuti Khusus — hak menurut UU, tidak memotong saldo cuti tahunan",
    'form.borrowBold': "Hutang cuti",
    'form.borrowDesc': " — saldo saya tidak mencukupi. Pinjam jatah cuti tahun depan; kekurangannya tercatat sebagai hutang cuti dan wajib persetujuan HR.",
    'form.titleLabel': "Judul Pengajuan",
    'form.titlePh': "Contoh: Cuti tahunan 3 hari / Izin sakit 1 hari",
    'form.amount': "Nominal Estimasi (Rp)",
    'form.start': "Tanggal Mulai",
    'form.end': "Tanggal Selesai",
    'form.workdayNote': "Hari kerja dihitung otomatis. Keperluan Cuti Tahunan memotong sisa cuti; keperluan lain tidak.",
    'form.otDate': "Tanggal Lembur",
    'form.otStart': "Jam Mulai",
    'form.otEnd': "Jam Selesai",
    'form.attach': "Lampiran (opsional, maks 2 MB)",
    'form.details': "Rincian & Keterangan",
    'form.detailsPh': "Tanggal, keperluan, dan keterangan lain…",
    'form.dateOrder': "Tanggal selesai tidak boleh sebelum tanggal mulai",
    'form.dateRequired': "Isi tanggal mulai dan selesai dulu ya",
    'form.otRequired': "Isi tanggal lembur, jam mulai, dan jam selesai dulu ya",
    'form.attachTooBig': "Ukuran lampiran melebihi 2 MB",
    'form.attachReadFail': "Gagal membaca berkas lampiran",
    'form.sent': "Pengajuan terkirim.",
    'form.sendFail': "Pengajuan gagal.",
    'form.otNoRate': "Tarif lembur untuk jabatan Anda belum diatur HR — estimasi kosong, pengajuan tetap bisa dikirim (payroll memakai hitungan standar).",
    'form.otDuration': "Durasi: ",
    'form.otHours': " jam",
    'form.otRate': "Tarif: ",
    'form.otPerHour': "/jam &bull; ",
    'form.otEst': "Estimasi: ",
    'form.leaveSummary': o => 'Sisa cuti tahunan: ' + (o.balance ?? '-') + ' hari • Terpakai ' + o.year + ' — Cuti: ' + o.cuti + ' • Sakit: ' + o.sakit + ' • Izin: ' + o.izin + ' • Khusus: ' + o.khusus + ' hari.' + ((o.debt || 0) > 0 ? ' Hutang cuti: ' + o.debt + ' hari (memotong jatah tahun depan).' : ''),
    'att.live': "Lokasi Live",
    'att.liveWaiting': "Mengunci posisi GPS…",
    'att.liveActivating': "Mengaktifkan pemantauan posisi…",
    'att.geoDenied': "Izin lokasi ditolak. Browser tidak akan meminta izin lagi setelah sekali ditolak, jadi tombol Coba Lagi saja tidak cukup — aktifkan manual: ketuk ikon gembok di address bar, pilih Izin, ubah Lokasi menjadi Izinkan, lalu ketuk Coba Lagi. Bila opsi Lokasi tidak muncul, cek Setelan HP, Aplikasi, Chrome, Izin, Lokasi.",
    'att.geoFail': "Gagal membaca lokasi. Pastikan GPS HP aktif, lalu coba lagi.",
    'att.retry': "Coba Lagi",
    'att.noTarget': "Belum ada kantor penempatan — jarak tidak dihitung.",
    'att.fallbackNote': " (lokasi default sistem)",
    'att.from': "dari ",
    'att.radiusOpen': " (radius ",
    'att.radiusClose': " m)",
    'att.inside': "Di dalam area kantor",
    'att.outsidePrefix': "Di luar area — ±",
    'att.outsideSuffix': " m dari kantor",
    'att.allMode': "Mode semua lokasi (mobile)",
    'att.accWarnA': "Akurasi buruk (±",
    'att.accWarnB': " m) — mendekatlah ke area terbuka.",
    'att.agoNow': "posisi diperbarui barusan",
    'att.agoSec': s => 'posisi diperbarui ' + s + ' detik lalu',
    'att.indicative': " • indikatif — validasi resmi tetap di server saat check-in/out",
    'att.shiftTitle': "Shift Saya",
    'att.shiftEmpty': "Belum ada penugasan shift.",
    'att.placeTitle': "Lokasi Penempatan Saya",
    'att.placeAll': "Semua lokasi kantor (mobile)",
    'att.placeRadius': " • Radius absen ",
    'att.placeRadiusUnit': " m",
    'att.placeDesc': "Presensi Anda otomatis sinkron ke lokasi penempatan ini — Anda hanya terverifikasi saat absen di kantor tersebut.",
    'att.ootCard': "Tugas Luar Kota",
    'att.ootDesc': "Ajukan penugasan luar kota agar absen dari luar kota tidak ditandai di luar radius — cek wajah tetap berlaku.",
    'att.ootLoading': "Memuat pengajuan…",
    'att.visitTitle': "Visit Plan Saya",
    'att.visitNoPoints': "Belum ada titik di grup ini.",
    'att.visitNone': "Belum ada penugasan visit plan aktif. Hubungi HR bila seharusnya ada.",
    'att.visitRadius': " • Radius ",
    'att.visitRadiusUnit': " m",
    'att.monthDays': "Hari tercatat bulan ini",
    'att.monthDone': "Hari selesai (clock-out) bulan ini",
    'att.history': "Riwayat Presensi Saya",
    'att.inLabel': "Masuk ",
    'att.outLabel': " • Pulang ",
    'att.outPending': "belum",
    'att.distFrom': " m dari titik absen",
    'att.placementLabel': " • Penempatan: ",
    'att.noHistory': "Belum ada catatan presensi.",
    'att.footer': "Presensi dilakukan dari kartu di Beranda. Status lokasi ditentukan server dari jarak GPS Anda ke lokasi penempatan Anda — di luar radius kantor penempatan akan ditandai untuk peninjauan HR.",
    'cal.title': "Kalender Tim",
    'cal.loadFail': "Gagal memuat kalender.",
    'cal.sub': "Cuti & izin yang sudah disetujui bulan ini.",
    'cal.none': "Tidak ada rekan yang cuti/izin bulan ini.",
    'cal.holidays': "Hari Libur Bulan Ini",
    'cal.workdays': n => ' • ' + n + ' hari kerja',
    'hol.title': "Hari Libur Mendatang",
    'hol.sub': "Libur nasional & cuti bersama yang akan datang.",
    'hol.joint': "Cuti Bersama",
    'hol.national': "Libur Nasional",
    'hol.none': "Tidak ada hari libur mendatang yang tercatat.",
    'photo.invalid': "Pilih file gambar yang valid.",
    'photo.title': "Ganti Foto Profil",
    'photo.preview': "Pratinjau — foto tersimpan ke data karyawan yang sama dengan web.",
    'photo.save': "Simpan Foto",
    'photo.saved': "Foto profil berhasil diperbarui.",
    'photo.saveFail': "Gagal menyimpan foto.",
    'photo.readFail': "Gagal membaca file gambar.",
    'photo.changeTitle': "Ganti foto profil",
    'cp.note': "Kata sandi baru minimal 8 karakter dan berbeda dari yang lama.",
    'cp.current': "Kata Sandi Saat Ini",
    'cp.new': "Kata Sandi Baru",
    'cp.confirm': "Konfirmasi",
    'notif.title': "Notifikasi & Pengumuman",
    'notif.unread': n => n + ' belum dibaca',
    'notif.forYou': "Untuk Anda",
    'notif.fallback': "Notifikasi",
    'notif.nonePersonal': "Tidak ada notifikasi personal.",
    'notif.company': "Pengumuman Perusahaan",
    'notif.markAll': "Tandai Semua Sudah Dibaca",
    'notif.markFailA': "Gagal menandai sudah dibaca (",
    'notif.markFailB': "): ",
    'notif.failPersonal': "notifikasi personal",
    'notif.failAnn': "pengumuman",
    'notif.markOk': "Semua notifikasi & pengumuman ditandai sudah dibaca.",
    'pin.setupTitle': "Buat PIN Slip Gaji",
    'pin.setupDesc': "Slip gaji dilindungi PIN 4-6 digit. Buat PIN sekali — setiap sesi wajib memasukkan PIN sebelum slip tampil (kunci terbuka 15 menit). Pembuatan PIN wajib kata sandi saat ini.",
    'pin.new': "PIN Baru (4-6 digit angka)",
    'pin.confirm': "Konfirmasi PIN",
    'pin.current': "Kata Sandi Saat Ini",
    'pin.createBtn': "Buat PIN & Lanjutkan",
    'pin.lockTitle': "Slip Terkunci — Masukkan PIN",
    'pin.lockDesc': "Masukkan PIN slip gaji Anda. PIN yang benar membuka slip selama 15 menit pada sesi ini. Lupa PIN? Minta reset ke superadmin.",
    'pin.verifyLabel': "PIN Slip (4-6 digit)",
    'pin.openBtn': "Buka Slip",
    'pin.errTitle': "Slip Gaji",
    'kpi.sheetTitle': "KPI Saya",
    'kpi.empty': "Belum ada penilaian kinerja yang tercatat untuk Anda.",
    'kpi.sub': "Hasil penilaian resmi dari atasan Anda.",
    'kpi.reviewedBy': "Direview oleh ",
    'kpi.weight': "Bobot ",
    'kpi.weightUnit': "%",
    'kpi.targetA': "Target ",
    'kpi.achievedA': " • Tercapai ",
    'kpi.scoreSuffix': " / 100 • Grade ",
    'let.sheetTitle': "Dokumen & Surat Saya",
    'let.sub': "Surat resmi yang diterbitkan HR untuk Anda.",
    'let.noLabel': "No. ",
    'let.purpose': " • Keperluan: ",
    'let.issuedBy': "Diterbitkan oleh ",
    'let.none': "Belum ada surat yang diterbitkan untuk Anda. Ajukan permohonan surat ke HR bila diperlukan.",
  },
  en: {
    'nav.home': 'Home', 'nav.approvals': 'Approvals', 'nav.attendance': 'Attendance', 'nav.profile': 'Profile',
    'login.sub': 'Sign in with your company account for attendance, requests, approvals, and payslips.',
    'login.email': 'Work Email / Username', 'login.password': 'Password', 'login.btn': 'Sign In',
    'login.forgot': 'Forgot your password? Contact the HR team to reset it.',
    'login.title': 'Sign In to Your Account', 'login.secure': 'Encrypted connection • Your data is protected',
    'login.support': 'Access problems? Contact your company HR Support.', 'login.forgotLink': 'Forgot Password?',
    'fp.back': 'Back to Sign In', 'fp.proto': 'ESS Account Recovery Protocol',
    'fp.t1': 'Forgot Your Password?', 'fp.s1': 'Enter your Employee ID/NIK and registered work email. A security code will be sent to that email.',
    'fp.nik': 'Employee ID / NIK', 'fp.nikPh': 'Example: EMP-001 or ID number',
    'fp.email': 'Registered Work Email', 'fp.emailPh': 'name@company.com',
    'fp.note1': 'The code is only sent when the ID and email match employee records.',
    'fp.send': 'Send Verification Code', 'fp.supportT': 'Need help?',
    'fp.supportD': 'Contact your company HR if your employee ID or email is not recognized.',
    'fp.step2': 'Step 2 of 3', 'fp.t2': 'Verify Your Work Email',
    'fp.s2': 'A 6-digit security code has been sent to', 'fp.validFor': 'Code valid for',
    'fp.code': 'Security Code', 'fp.codePh': '6 digits', 'fp.verify': 'Verify & Continue',
    'fp.resendQ': 'Did not receive the code?', 'fp.resend': 'Resend',
    'fp.spam': 'Also check your Spam or Promotions folder if the code has not arrived.',
    'fp.step3': 'Step 3 of 3', 'fp.t3': 'Create a New Password',
    'fp.s3': 'Your new password must meet all of the following requirements.',
    'fp.new': 'New Password', 'fp.confirm': 'Confirm New Password',
    'fp.ruleLen': 'At least 8 characters', 'fp.ruleCase': 'Uppercase and lowercase letters',
    'fp.ruleDigit': 'At least 1 number', 'fp.ruleSymbol': 'At least 1 symbol (!@#$%^&*)',
    'fp.match': 'Passwords match', 'fp.kick': 'Sign out this account from all other devices',
    'fp.save': 'Save Password & Sign In', 'fp.audit': 'Password changes are recorded in the security log.',
    'fp.expired': 'The code has expired. Request a new code.', 'fp.needRules': 'The new password does not meet all requirements yet.',
    'fp.mismatch': 'Password confirmation does not match.',
    'pw.strength': 'Strength', 'pw.weak': 'Weak', 'pw.fair': 'Fair', 'pw.good': 'Good', 'pw.strong': 'Strong',
    'appr.fAll': 'All', 'appr.fLeave': 'Leave & Permission', 'appr.fReimb': 'Expense Claims', 'appr.fOt': 'Overtime',
    'appr.sumQueue': 'Queue', 'appr.sumMine': 'My Requests', 'appr.sumPending': 'Pending',
    'fin.outstanding': 'Outstanding Balance',
    'mood.title': 'Daily Mood Check-in', 'mood.q': 'How are you feeling today?',
    'mood.note': 'Note (optional)', 'mood.notePh': 'Share a little if you like',
    'mood.save': 'Save Mood', 'mood.pickFirst': 'Please pick a mood first.',
    'mood.history': 'My Mood This Month', 'mood.empty': 'No check-ins this month yet.',
    'mood.GREAT': 'Great', 'mood.GOOD': 'Good', 'mood.NEUTRAL': 'Neutral', 'mood.BAD': 'Bad', 'mood.TERRIBLE': 'Terrible',
    'mood.team': "Team Mood Today", 'mood.teamCount': '{n} of {total} employees have checked in',
    'let.searchPh': 'Search letters (type, purpose, number)',
    'let.fAll': 'All', 'let.fResmi': 'Official Letters', 'let.fTugas': 'Assignment Letters', 'let.fKontrak': 'Contracts & Legal', 'let.fOther': 'Others',
    'let.noResult': 'No letters match your search.',
    'let.reqNote': 'Need a new letter? Tell HR what you need, letters are issued by HR from the HRIS web app.',
    'ovt.title': 'My Overtime', 'ovt.recap': 'Overtime Recap This Month',
    'ovt.approvedHours': 'Approved Hours', 'ovt.pendingHours': 'Pending Hours', 'ovt.est': 'Estimated Compensation',
    'ovt.estNote': 'Estimated from the hourly rate recorded on approved requests.',
    'ovt.new': 'New Overtime Request', 'ovt.history': 'Overtime Request History', 'ovt.empty': 'No overtime requests yet.',
    'ovt.hours': 'hrs',
    'swp.title': 'Shift Swaps', 'swp.empty': 'No shift swap requests.',
    'swp.note': 'New shift swap requests are created from the HRIS web app. Here you can track your requests and process swaps in your department if authorized.',
    'kpi.feedback': 'Reviewer Notes', 'ot.todayBadge': 'Today',
    'lv.title': 'Annual Leave Credit', 'lv.hak': 'Entitlement', 'lv.pakai': 'Used', 'lv.sisa': 'Remaining',
    'lv.usage': 'Usage Rate', 'lv.period': 'Work Period',
    'form.calDays': 'calendar days', 'form.histTitle': 'Request History & Status', 'form.waiting': 'Waiting', 'form.by': 'by',
    'login.emailPh': 'name@company.com or username',
    'cp.title': 'Change Password',
    'cp.initialSub': 'Your account still uses the initial password. Create a new password (at least 8 characters) to continue.',
    'cp.confirmFull': 'Confirm New Password',
    'cp.saveBtn': 'Save & Sign In',
    'tf.title': 'Two-Factor Verification',
    'tf.sub': 'Your account uses two-factor authentication. Enter the 6-digit code from your authenticator app, or a recovery code if your device is unavailable.',
    'tf.code': 'Authenticator / Recovery Code',
    'tf.btn': 'Verify & Sign In',
    'tf.back': 'Back to login',
    'tf.codePh': '123456 or recovery code',
    'greet.morning': 'Good morning', 'greet.afternoon': 'Good afternoon', 'greet.evening': 'Good evening', 'greet.night': 'Good night',
    'clock.label': 'ATTENDANCE', 'clock.in': 'Clock In', 'clock.out': 'Clock Out',
    'clock.notIn': 'Not clocked in yet', 'clock.working': 'Working — clocked in at ', 'clock.outDone': 'Clocked out (',
    'clock.doneA': 'Attendance done today — in ', 'clock.doneB': ', out ',
    'geo.verified': 'Location verified within office radius', 'geo.outside': 'Location outside radius ', 'geo.flagged': ' — flagged for HR', 'geo.unverified': 'Location not verified (no GPS)', 'geo.office': 'office',
    'place.label': 'Placement: ',
    'ot.patternWord': 'Pattern', 'ot.title': 'My Shift Pattern',
    'ot.loadFail': 'Shift pattern failed to load. Pull to refresh or tap the reload button above.',
    'ot.none': 'No shift pattern assigned to you yet. Contact HR if you should already have a shift schedule.',
    'ot.reload': 'Reload Shift Pattern', 'ot.week': 'View Week Schedule', 'ot.inactive': 'Inactive',
    'ot.inactiveLine': ' is currently inactive — contact HR if your schedule is wrong.',
    'ot.inAt': ' — in at ', 'ot.tolerance': ', late tolerance ', 'ot.toleranceMin': ' min (late if clocking in after ', 'ot.closeParen': ').', 'ot.dayOff': ' — today is a pattern day off.',
    'ca.title': 'My Cash Advance', 'ca.empty': 'No cash advance yet. Tap the Request Cash Advance button to create a new request.',
    'ca.detail': 'View Detail', 'ca.note': 'Cash advance disbursement and settlement are handled by HR/Finance via the HRIS web.',
    'ca.active': n => ' — ' + n + (n === 1 ? ' active' : ' active'),
    'ca.applyBtn': 'Request Cash Advance', 'ca.formTitle': 'New Cash Advance Request',
    'ca.amountLabel': 'Amount (Rp)', 'ca.amountPh': 'e.g. 500000',
    'ca.reasonLabel': 'Purpose / Reason', 'ca.reasonPh': 'Describe what this advance is for',
    'ca.errAmount': 'The advance amount must be greater than 0.', 'ca.errReason': 'A purpose/reason for the advance is required.', 'ca.errReasonLong': 'The purpose/reason may be at most 500 characters.',
    'sv.title': 'My Savings & Loans', 'sv.empty': 'No savings account or loan yet. Tap the Request a Loan button to apply for a new loan.',
    'sv.balance': 'Savings Balance', 'sv.monthly': 'Monthly savings ', 'sv.inactiveAcc': ' • Inactive account',
    'sv.loans': 'Loans', 'sv.tx': 'Recent Transactions', 'sv.noTx': 'No transactions yet.', 'sv.noLoan': 'No loans yet.',
    'sv.note': 'Savings deposits and withdrawals are handled by HR/Finance via the HRIS web.',
    'sv.full': 'View Full History', 'sv.active': n => ' — ' + n + (n === 1 ? ' active loan' : ' active loans'),
    'sv.applyBtn': 'Request a Loan', 'sv.formTitle': 'New Loan Request',
    'sv.amountLabel': 'Loan Amount (Rp)', 'sv.amountPh': 'e.g. 2000000',
    'sv.tenorLabel': 'Tenor (months)', 'sv.tenorPh': '1-36, e.g. 12', 'sv.tenorSuffix': n => ' • Tenor ' + n + ' months',
    'sv.reasonLabel': 'Purpose / Reason', 'sv.reasonPh': 'Describe what this loan is for',
    'sv.errAmount': 'The loan amount must be greater than 0.', 'sv.errReason': 'A purpose/reason for the loan is required.', 'sv.errReasonLong': 'The purpose/reason may be at most 500 characters.', 'sv.errTenor': 'The tenor must be a whole number between 1 and 36 months.',
    'cf.title': 'My Forms', 'cf.empty': 'No custom form assigned to you. Forms are filled in via the HRIS web.',
    'cf.note': 'Forms are filled in via the HRIS web; here you can monitor their status.',
    'cf.pending': 'Awaiting approval', 'cf.approved': 'Approved', 'cf.rejected': 'Rejected', 'cf.unfilled': 'Not filled yet',
    'on.title': 'My Onboarding', 'on.pct': '% complete', 'on.done': 'Congratulations — your onboarding is complete!', 'on.myTask': 'Your Task',
    'stats.title': "Today's Company Summary", 'stats.present': 'Present today (', 'stats.approveWait': 'Requests awaiting approval',
    'act.leave': 'Leave', 'act.sick': 'Sick Leave', 'act.teamCal': 'Team Calendar', 'act.reimb': 'Reimbursement', 'act.overtime': 'Overtime',
    'act.payslip': 'Payslip', 'act.kpi': 'My KPI', 'act.letters': 'My Letters', 'act.holidays': 'Holidays', 'act.shift': 'Shift Pattern', 'act.cash': 'Cash Advance', 'act.savings': 'Savings & Loans', 'act.forms': 'My Forms', 'act.scan': 'Scan Asset',
    'act.more': 'More', 'act.allMenu': 'All Menus',
    'ast.title': 'Scan Asset', 'ast.hint': 'Point the camera at the QR code on the asset label, or type the code below.', 'ast.camStarting': 'Starting camera…', 'ast.camUnsupported': 'Camera is not available on this device. Type the asset code manually.', 'ast.camDenied': 'Camera permission denied. Type the asset code manually.',
    'ast.manualPh': 'Asset code, e.g. AST-NB-001', 'ast.lookup': 'Search', 'ast.mine': 'My Assets', 'ast.mineEmpty': 'No assets are recorded under your name.', 'ast.loading': 'Loading…',
    'ast.notFoundTitle': 'Asset Not Found', 'ast.rescan': 'Scan Again', 'ast.status': 'Status', 'ast.condition': 'Condition', 'ast.location': 'Location', 'ast.holder': 'Holder', 'ast.noHolder': 'In storage', 'ast.serial': 'Serial Number', 'ast.heldSince': 'Held since', 'ast.history': 'History',
    'ast.limitedNote': 'You are seeing basic info for this asset. Full details are for the asset holder and the HR/GA team.',
    'ast.opnameMark': 'Mark Found in Stock Count', 'ast.opnameDone': 'Already marked found in this stock count session.',
    'ast.damage': 'Report Damage', 'ast.damageTitle': 'Report Asset Damage', 'ast.damagePh': 'Describe the damage, e.g. screen flickers, battery drains fast', 'ast.damageSend': 'Send Report', 'ast.damageOk': 'Report sent. A GA ticket was created and the asset status is now Maintenance.', 'ast.price': 'Purchase Price', 'ast.bookValue': 'Book Value',
    'appr.queue': 'My Queue', 'appr.mine': 'My Requests',
    'prof.data': 'Employment Data', 'prof.nik': 'Employee ID', 'prof.email': 'Email', 'prof.dept': 'Department',
    'prof.placement': 'Placement Location', 'prof.leaveLeft': 'Leave Balance', 'prof.days': 'days', 'prof.leaveDebt': 'Leave Debt',
    'prof.marital': 'Marital Status', 'prof.family': 'Registered Family Members', 'prof.people': 'people', 'prof.familyTitle': 'Registered Family',
    'prof.payslip': 'My Payslip', 'prof.kpi': 'KPI & Performance Review', 'prof.letters': 'Documents & Letters', 'prof.changePw': 'Change Password',
    'prof.attSettings': 'Attendance Settings', 'prof.logout': 'Log Out', 'prof.footer': 'XeraHR Mobile • Connected to the company server',
    'prof.placementAll': 'All locations (mobile)', 'prof.placementNone': 'Not set yet',
    'prof.language': 'Language', 'prof.languageNote': 'The language choice also applies to the HRIS web.',
    'common.close': "Close",
    'common.cancel': "Cancel",
    'common.confirm': "Confirm",
    'common.processing': "Processing…",
    'common.success': "Done.",
    'common.save': "Save",
    'common.sendReq': "Submit Request",
    'common.sendFail': "Failed to submit the request.",
    'common.backProfile': "← Back to Profile",
    'common.notFound': "Not Found",
    'common.loadFailReq': "Failed to load request data.",
    'common.gpsFetching': "Fetching GPS location…",
    'common.clockFail': "Failed to record attendance.",
    'common.to': " to ",
    'common.welcome': n => 'Welcome, ' + n + '.',
    'api.noConn': "Cannot connect to the server.",
    'api.sessionEnd': "Session ended.",
    'api.sessionEndSnack': "Session ended. Please sign in again.",
    'api.reqFail': s => 'Request failed (' + s + ')',
    'st.approved': "Approved",
    'st.rejected': "Rejected",
    'st.pending': "Pending",
    'st.submitted': "Submitted",
    'geo.badgeVerified': "Location Verified",
    'geo.badgeOutside': "Outside Radius",
    'geo.badgeUnverified': "Location Not Verified",
    'geo.anomalyPrefix': "⚠ Location anomaly: ",
    'flag.nullIsland': "coordinates (0,0)",
    'flag.zeroAcc': "GPS accuracy 0",
    'flag.coarse': "GPS accuracy > 2 km",
    'flag.impossible': "impossible travel (>1000 km/h)",
    'type.leave': "Leave",
    'type.reimb': "Reimbursement Claim",
    'type.overtime': "Overtime",
    'oot.stPending': "Awaiting approval",
    'sv.loanActive': "Active (in instalments)",
    'sv.loanPaid': "Paid Off",
    'ca.partial': "Partially Paid",
    'ca.settled': "Settled",
    'ot.day.mon': "Monday",
    'ot.day.tue': "Tuesday",
    'ot.day.wed': "Wednesday",
    'ot.day.thu': "Thursday",
    'ot.day.fri': "Friday",
    'ot.day.sat': "Saturday",
    'ot.day.sun': "Sunday",
    'ot.sheetFail': "Shift pattern failed to load. Check your connection and try again.",
    'ot.weekOff': "Day off",
    'exit.title': "Leave the app?",
    'exit.desc': "You will leave XeraHR Mobile and return to the previous page.",
    'exit.stay': "Stay in App",
    'exit.yes': "Yes, Leave",
    'queue.chip': n => '⏳ ' + n + ' offline attendance record(s) waiting to sync — sent automatically when online.',
    'sync.done': n => n + ' offline attendance record(s) synced successfully.',
    'sync.rejectedPrefix': "Offline attendance rejected by server: ",
    'sync.contactHR': "contact HR",
    'sync.offline': "No connection — attendance saved on device and synced automatically when online.",
    'onb.updated': "Checklist updated.",
    'onb.updateFail': "Failed to update.",
    'auth.loginFail': "Login failed.",
    'auth.saving': "Saving…",
    'auth.saveLogin': "Save & Sign In",
    'auth.pwChanged': "Password changed successfully.",
    'auth.pwChangeFail': "Failed to change password.",
    'auth.pwConfirmMismatchNew': "New password confirmation does not match.",
    'auth.pwConfirmMismatch': "Password confirmation does not match.",
    'auth.pwChangedShort': "Password changed.",
    'auth.pwChangeFailShort': "Failed to change password.",
    'auth.verifying': "Verifying…",
    'auth.verifyLogin': "Verify & Sign In",
    'auth.verifyFail': "Verification failed.",
    'auth.pinConfirmMismatch': "PIN confirmation does not match.",
    'auth.pinCreated': "PIN created.",
    'auth.pinCreateFail': "Failed to create PIN.",
    'auth.slipOpened': "Slip unlocked.",
    'auth.pinWrong': "PIN does not match.",
    'attSet.onlyHR': "This menu is for HR and Superadmin only.",
    'attSet.desc': "Attendance distance limits and Out-of-Town Duty. HR & Superadmin only. Applies immediately to attendance on Android and web.",
    'attSet.maxDist': "Maximum attendance distance from placement (metres, 10–5000)",
    'attSet.outside': "If outside radius",
    'attSet.outsideFlag': "Flag for HR (attendance still recorded)",
    'attSet.outsideBlock': "Block entirely (attendance button rejected by server)",
    'attSet.ootActive': "Out-of-Town Duty active — approved assignments suspend the distance check.",
    'attSet.saveBtn': "Save Attendance Settings",
    'attSet.saved': "Attendance settings saved.",
    'attSet.saveFail': "Failed to save.",
    'face.loadFail': "FaceVerify unavailable after loading.",
    'face.scriptFail': "Failed to load FaceVerify.",
    'face.stVerifying': "Verifying face…",
    'face.stSelfieRequired': "Selfie photo required — take a photo, review it, then use it for verification.",
    'face.stWaiting': "Waiting for face verification…",
    'face.stFailRun': e => 'Face verification failed to run (' + e + '). Please retake the photo.',
    'face.stNoFace': "Face not detected — make sure your face is clearly visible with enough light.",
    'face.stMulti': "More than one face detected — make sure only your face is visible.",
    'face.stNotEnrolled': "Your face is not registered yet — contact HR for face registration.",
    'face.stMismatch': "Face does not match the registered photo.",
    'face.stMatched': "Face detected and matched with the registered photo.",
    'face.stDetected': "Face detected.",
    'face.notPassed': "Face verification has not passed yet.",
    'clk.gpsNone': "GPS unavailable — location recorded without coordinates.",
    'cam.deniedFace': "Camera cannot be accessed (permission denied / no camera). Face verification is active, so attendance cannot continue without a photo.",
    'cam.deniedOpt': "Camera cannot be accessed (permission denied / no camera). You can still continue attendance without a photo.",
    'cam.unsupportedFace': "This device does not support camera access. Face verification is active, so attendance cannot continue without a photo.",
    'cam.unsupportedOpt': "This device does not support camera access. You can still continue attendance without a photo.",
    'cam.notReadyFace': "Camera not ready. Please try again.",
    'cam.notReadyOpt': "Camera not ready. Please try again, or continue without a photo.",
    'cam.deniedSimple': "Camera cannot be accessed.",
    'clk.reviewTitle': "Review Your Photo",
    'clk.reviewDesc': "Please review your photo before sending.",
    'clk.retake': "Retake",
    'clk.usePhoto': "Use This Photo",
    'clk.selfieSuffix': " + Selfie Photo",
    'clk.selfieDesc': "Take a selfie photo as attendance proof, as on the web.",
    'clk.retakePhoto': "Retake Photo",
    'clk.takePhoto': "Take Photo",
    'clk.confirmPrefix': "Confirm ",
    'clk.faceRequiredNote': "Selfie photo required — the Confirm button activates after face verification.",
    'clk.faceOptionalNote': "Photo is optional — you can confirm without a photo if the camera has problems.",
    'lk.CUTI_TAHUNAN': "Annual Leave",
    'lk.CUTI_TAHUNAN.info': "Deducts your annual leave balance. Approval flow: Supervisor → Manager → HR. If your balance is insufficient, tick the Leave Debt option to borrow next year's allowance (requires HR approval).",
    'lk.SAKIT': "Sick Leave",
    'lk.SAKIT.info': "Does not deduct leave balance. Flow: Supervisor → HR. Attach a photo of the doctor's note, especially if more than 1 day.",
    'lk.IZIN_PRIBADI': "Personal Leave / Urgent Matters",
    'lk.IZIN_PRIBADI.info': "Does not deduct leave balance. Flow: Supervisor → HR. State the reason in the notes.",
    'lk.MELAHIRKAN': "Maternity Leave",
    'lk.MELAHIRKAN.info': "Statutory entitlement: 3 months on full pay (the KIA Law allows extension up to 6 months as applicable). Does not deduct annual leave. Flow: Supervisor → HR.",
    'lk.KEGUGURAN': "Miscarriage Leave",
    'lk.KEGUGURAN.info': "Statutory entitlement: 1.5 months. Does not deduct annual leave. Flow: Supervisor → HR.",
    'lk.HAID': "Menstrual Leave",
    'lk.HAID.info': "Statutory entitlement: 2 days (the first and second days of menstruation). Does not deduct leave. Flow: Supervisor → HR.",
    'lk.MENIKAH': "Marriage Leave",
    'lk.MENIKAH.info': "Statutory entitlement: 3 days. Does not deduct annual leave. Flow: Supervisor → HR.",
    'lk.ISTRI_MELAHIRKAN': "Wife's Maternity / Miscarriage Leave",
    'lk.ISTRI_MELAHIRKAN.info': "Statutory entitlement: 2 days. Does not deduct annual leave. Flow: Supervisor → HR.",
    'lk.ANAK_MENIKAH': "Child's Marriage Leave",
    'lk.ANAK_MENIKAH.info': "Statutory entitlement: 2 days. Does not deduct annual leave. Flow: Supervisor → HR.",
    'lk.KHITAN_BAPTIS': "Child's Circumcision / Baptism Leave",
    'lk.KHITAN_BAPTIS.info': "Statutory entitlement: 2 days. Does not deduct annual leave. Flow: Supervisor → HR.",
    'lk.KELUARGA_INTI_MENINGGAL': "Immediate Family Bereavement Leave",
    'lk.KELUARGA_INTI_MENINGGAL.info': "Spouse, parent, child, or parent-in-law. Statutory entitlement: 2 days. Does not deduct annual leave. Flow: Supervisor → HR.",
    'lk.KELUARGA_SERUMAH_MENINGGAL': "Household Member Bereavement Leave",
    'lk.KELUARGA_SERUMAH_MENINGGAL.info': "Statutory entitlement: 1 day. Does not deduct annual leave. Flow: Supervisor → HR.",
    'lk.IBADAH': "Religious Leave (including Hajj)",
    'lk.IBADAH.info': "Allowance follows company policy; Hajj is generally granted once during employment. Does not deduct annual leave. Flow: Supervisor → HR.",
    'oot.title': "Request Out-of-Town Duty",
    'oot.desc': "During an approved assignment, the office distance check is suspended (or redirected to the duty point if filled in). Face check still applies.",
    'oot.city': "Destination city *",
    'oot.purpose': "Purpose",
    'oot.start': "Start date *",
    'oot.end': "End date *",
    'oot.lat': "Duty point latitude (optional)",
    'oot.lng': "Duty point longitude (optional)",
    'oot.radius': "Duty point radius (metres, optional)",
    'oot.phCity': "Example: Jakarta",
    'oot.phPurpose': "Example: Client visit",
    'oot.phLat': "Example: -6.2088",
    'oot.phLng': "Example: 106.8456",
    'oot.phRadius': "Default 100",
    'oot.sending': "Sending…",
    'oot.required': "Destination city, start date, and end date are required.",
    'oot.dateOrder': "End date must not be before start date.",
    'oot.sent': "Request submitted.",
    'oot.sendFail': "Failed to submit request.",
    'oot.loadFail': "Failed to load requests.",
    'oot.empty': "No requests yet.",
    'visit.inOk': "Visit check-in successful.",
    'visit.inFail': "Visit check-in failed.",
    'visit.outOk': "Visit check-out successful.",
    'visit.outFail': "Visit check-out failed.",
    'visit.checkIn': "Check-In",
    'visit.checkOut': "Check-Out",
    'fin.reqLine': "Requested ",
    'fin.approvedPrefix': "Approved ",
    'fin.disbMid': " • Disbursed ",
    'fin.disbLine': "Disbursed ",
    'fin.tenorMid': " • Tenor ",
    'fin.afterTenor': " months • ",
    'fin.remainLabel': "Remaining ",
    'fin.sheetApproved': " • Approved ",
    'fin.sheetPaid': " • Deducted ",
    'fin.periodOpen': " (period ",
    'fin.periodClose': ")",
    'fin.periodOpenSheet': "(period ",
    'sv.sheetBalA': "Balance ",
    'sv.sheetBalB': " • Monthly savings ",
    'sv.noAccount': "No savings account yet.",
    'sv.txFull': "Transaction History",
    'ca.detailFail': "Cash advance detail failed to load.",
    'ca.sheetTitlePrefix': "Cash Advance — ",
    'ca.statusLabel': "Status: ",
    'ca.approvalLabel': " • Approval: ",
    'ca.proofLine': "Expense proof ",
    'ca.returnedLine': "Returned ",
    'ca.payTitle': "Payments",
    'ca.setTitle': "Settlements",
    'ca.dedTitle': "Payroll Deductions",
    'ca.payDisb': "Disbursement",
    'ca.payReturn': "Repayment",
    'ca.noPay': "No payments yet.",
    'ca.noSet': "No settlements yet.",
    'ca.noDed': "No payroll deductions yet.",
    'ca.dedPeriod': "Period ",
    'ca.dedApplied': "Applied in published payroll",
    'ca.dedPending': "Awaiting published payroll",
    'ca.setProof': "Proof ",
    'ca.setReturn': " • Returned ",
    'ca.setDed': " • Payroll deduction ",
    'home.placeAll': "All office locations",
    'home.picHR': "PIC: HR",
    'home.picSup': "PIC: Supervisor",
    'home.waitTitle': n => 'Awaiting Your Approval (' + n + ')',
    'home.openQueue': "Open Approval Queue",
    'home.lastReq': "My Recent Requests",
    'home.noReq': "No requests yet. Tap the + button to create your first request.",
    'home.statusLabel': "Status: ",
    'home.moments': "Today's Personal Moments",
    'home.bday': "Birthday today — happy birthday! 🎂",
    'home.anniv': y => y + ' years of service — thank you! 🌟',
    'ann.latest': "Latest Announcements",
    'v2.shiftToday': "Today's Shift", 'v2.now': "Current Time", 'v2.sched': "Office Hours",
    'v2.pillNotIn': "Not Clocked In", 'v2.pillIn': "Clocked In", 'v2.pillDone': "Attendance Complete",
    'v2.gpsTitle': "SMART GPS ATTENDANCE", 'v2.arrivedQ': "Have You Arrived at the Office?", 'v2.heroIn': "You Are Clocked In", 'v2.heroDone': "Today's Attendance Is Complete",
    'v2.detectedAt': "Detected around", 'v2.radiusChip': (r) => 'Radius ' + r + ' m', 'v2.tolerance': (m) => 'Tolerance ' + m + ' min',
    'v2.quotaTitle': "Quota & Balance Summary", 'v2.leaveYear': (y) => 'Quota year ' + y, 'v2.presentMonth': "Present This Month",
    'v2.caActive': "Active Cash Advances", 'v2.activeCount': (n) => n + ' active advances', 'v2.caNone': "No active advances",
    'v2.menuTitle': "Employee Quick Menu", 'v2.services': (n) => n + ' Services', 'v2.recentAtt': "Recent Attendance Activity", 'v2.seeAll': "See All",
    'v2.locTitle': "GPS Location Verification", 'v2.typeTitle': "Attendance Type", 'v2.confirmNow': "Confirm Attendance Now",
    'v2.openSheetNote': "The confirm button opens the attendance sheet (GPS + photo when required by company policy).",
    'v2.todayAct': "Today's Activity", 'v2.inTime': "Clock-In (In)", 'v2.outTime': "Clock-Out (Out)", 'v2.success': "Success",
    'v2.waitOut': "Waiting for Clock-Out", 'v2.outSched': (x) => 'Scheduled out: ' + x,
    'ann.none': "No company announcements yet.",
    'ann.general': "General",
    'appr.emptyQueue': "No requests awaiting your approval right now.",
    'appr.emptyMine': "You have no requests yet. Tap the + button to create a new one.",
    'appr.stage': "Stage ",
    'appr.stageOf': " of ",
    'appr.approve': "Approve",
    'appr.reject': "Reject",
    'appr.decApproveTitle': "Approve Request",
    'appr.decRejectTitle': "Reject Request",
    'appr.decNote': "Note (optional)",
    'appr.decNotePh': "Write a note for the requester…",
    'appr.decDone': "Processed successfully.",
    'appr.decFail': "Failed to process.",
    'det.stageA': "Stage ",
    'det.approvedBy': "Approved by ",
    'det.rejectedBy': "Rejected by ",
    'det.waitingStage': "Awaiting approval at this stage",
    'det.waitingPrev': "Waiting for previous stage",
    'det.amount': "Amount",
    'det.period': "Period",
    'det.workdays': n => ' (' + n + ' working days)',
    'det.download': "Download Attachment (",
    'det.flow': "Approval Flow",
    'det.submittedA': " • Submitted ",
    'attach.downloadFail': "Attachment failed to download",
    'form.title': "New Request",
    'form.sub': "Your request will be forwarded to your supervisor following the company approval flow.",
    'form.type': "Request Type",
    'form.kind': "Purpose",
    'form.groupLeave': "Leave",
    'form.groupSick': "Leave & Sick",
    'form.groupSpecial': "Special Leave — statutory entitlement, does not deduct annual leave balance",
    'form.borrowBold': "Leave debt",
    'form.borrowDesc': " — my balance is insufficient. Borrow next year's leave allowance; the shortfall is recorded as leave debt and requires HR approval.",
    'form.titleLabel': "Request Title",
    'form.titlePh': "Example: 3 days annual leave / 1 day sick leave",
    'form.amount': "Estimated Amount (Rp)",
    'form.start': "Start Date",
    'form.end': "End Date",
    'form.workdayNote': "Working days are calculated automatically. Annual Leave deducts your remaining leave; other types do not.",
    'form.otDate': "Overtime Date",
    'form.otStart': "Start Time",
    'form.otEnd': "End Time",
    'form.attach': "Attachment (optional, max 2 MB)",
    'form.details': "Details & Notes",
    'form.detailsPh': "Dates, purpose, and other notes…",
    'form.dateOrder': "End date must not be before start date",
    'form.dateRequired': "Please fill in the start and end dates first",
    'form.otRequired': "Please fill in the overtime date, start time, and end time first",
    'form.attachTooBig': "Attachment size exceeds 2 MB",
    'form.attachReadFail': "Failed to read the attachment file",
    'form.sent': "Request submitted.",
    'form.sendFail': "Request failed.",
    'form.otNoRate': "Overtime rate for your position has not been set by HR — estimate is empty, but the request can still be submitted (payroll uses the standard calculation).",
    'form.otDuration': "Duration: ",
    'form.otHours': " hours",
    'form.otRate': "Rate: ",
    'form.otPerHour': "/hour &bull; ",
    'form.otEst': "Estimate: ",
    'form.leaveSummary': o => 'Annual leave balance: ' + (o.balance ?? '-') + ' days • Used in ' + o.year + ' — Leave: ' + o.cuti + ' • Sick: ' + o.sakit + ' • Personal: ' + o.izin + ' • Special: ' + o.khusus + ' days.' + ((o.debt || 0) > 0 ? ' Leave debt: ' + o.debt + ' days (deducted from next year\'s allowance).' : ''),
    'att.live': "Live Location",
    'att.liveWaiting': "Locking GPS position…",
    'att.liveActivating': "Activating position tracking…",
    'att.geoDenied': "Location permission denied. The browser will not ask again after one refusal, so the Retry button alone is not enough — enable it manually: tap the lock icon in the address bar, choose Permissions, set Location to Allow, then tap Retry. If the Location option does not appear, check Phone Settings, Apps, Chrome, Permissions, Location.",
    'att.geoFail': "Failed to read location. Make sure the phone GPS is on, then try again.",
    'att.retry': "Retry",
    'att.noTarget': "No placement office yet — distance is not calculated.",
    'att.fallbackNote': " (system default location)",
    'att.from': "from ",
    'att.radiusOpen': " (radius ",
    'att.radiusClose': " m)",
    'att.inside': "Inside office area",
    'att.outsidePrefix': "Outside area — ±",
    'att.outsideSuffix': " m from office",
    'att.allMode': "All-locations mode (mobile)",
    'att.accWarnA': "Poor accuracy (±",
    'att.accWarnB': " m) — move to an open area.",
    'att.agoNow': "position updated just now",
    'att.agoSec': s => 'position updated ' + s + ' seconds ago',
    'att.indicative': " • indicative — official validation remains on the server at check-in/out",
    'att.shiftTitle': "My Shifts",
    'att.shiftEmpty': "No shift assignments yet.",
    'att.placeTitle': "My Placement Location",
    'att.placeAll': "All office locations (mobile)",
    'att.placeRadius': " • Attendance radius ",
    'att.placeRadiusUnit': " m",
    'att.placeDesc': "Your attendance automatically syncs to this placement — you are only verified when clocking in at that office.",
    'att.ootCard': "Out-of-Town Duty",
    'att.ootDesc': "Request an out-of-town assignment so attendance from outside town is not flagged as outside radius — face check still applies.",
    'att.ootLoading': "Loading requests…",
    'att.visitTitle': "My Visit Plans",
    'att.visitNoPoints': "No points in this group yet.",
    'att.visitNone': "No active visit plan assignments. Contact HR if there should be one.",
    'att.visitRadius': " • Radius ",
    'att.visitRadiusUnit': " m",
    'att.monthDays': "Days recorded this month",
    'att.monthDone': "Days completed (clock-out) this month",
    'att.history': "My Attendance History",
    'att.inLabel': "In ",
    'att.outLabel': " • Out ",
    'att.outPending': "not yet",
    'att.distFrom': " m from clock point",
    'att.placementLabel': " • Placement: ",
    'att.noHistory': "No attendance records yet.",
    'att.footer': "Attendance is done from the card on Home. Location status is determined by the server from your GPS distance to your placement — outside your placement office radius it will be flagged for HR review.",
    'cal.title': "Team Calendar",
    'cal.loadFail': "Failed to load calendar.",
    'cal.sub': "Approved leave & permits this month.",
    'cal.none': "No colleagues on leave this month.",
    'cal.holidays': "Holidays This Month",
    'cal.workdays': n => ' • ' + n + ' working days',
    'hol.title': "Upcoming Holidays",
    'hol.sub': "Upcoming national holidays & joint leave.",
    'hol.joint': "Joint Leave",
    'hol.national': "National Holiday",
    'hol.none': "No upcoming holidays recorded.",
    'photo.invalid': "Please choose a valid image file.",
    'photo.title': "Change Profile Photo",
    'photo.preview': "Preview — the photo is saved to the same employee record as on the web.",
    'photo.save': "Save Photo",
    'photo.saved': "Profile photo updated successfully.",
    'photo.saveFail': "Failed to save photo.",
    'photo.readFail': "Failed to read the image file.",
    'photo.changeTitle': "Change profile photo",
    'cp.note': "New password must be at least 8 characters and different from the old one.",
    'cp.current': "Current Password",
    'cp.new': "New Password",
    'cp.confirm': "Confirm",
    'notif.title': "Notifications & Announcements",
    'notif.unread': n => n + ' unread',
    'notif.forYou': "For You",
    'notif.fallback': "Notification",
    'notif.nonePersonal': "No personal notifications.",
    'notif.company': "Company Announcements",
    'notif.markAll': "Mark All as Read",
    'notif.markFailA': "Failed to mark as read (",
    'notif.markFailB': "): ",
    'notif.failPersonal': "personal notifications",
    'notif.failAnn': "announcements",
    'notif.markOk': "All notifications & announcements marked as read.",
    'pin.setupTitle': "Create Payslip PIN",
    'pin.setupDesc': "Payslips are protected by a 4-6 digit PIN. Create a PIN once — every session requires the PIN before the slip appears (unlocked for 15 minutes). Creating a PIN requires your current password.",
    'pin.new': "New PIN (4-6 digits)",
    'pin.confirm': "Confirm PIN",
    'pin.current': "Current Password",
    'pin.createBtn': "Create PIN & Continue",
    'pin.lockTitle': "Slip Locked — Enter PIN",
    'pin.lockDesc': "Enter your payslip PIN. A correct PIN unlocks the slip for 15 minutes in this session. Forgot your PIN? Ask a superadmin for a reset.",
    'pin.verifyLabel': "Payslip PIN (4-6 digits)",
    'pin.openBtn': "Open Slip",
    'pin.errTitle': "Payslip",
    'kpi.sheetTitle': "My KPI",
    'kpi.empty': "No performance review recorded for you yet.",
    'kpi.sub': "Official review results from your supervisor.",
    'kpi.reviewedBy': "Reviewed by ",
    'kpi.weight': "Weight ",
    'kpi.weightUnit': "%",
    'kpi.targetA': "Target ",
    'kpi.achievedA': " • Achieved ",
    'kpi.scoreSuffix': " / 100 • Grade ",
    'let.sheetTitle': "My Documents & Letters",
    'let.sub': "Official letters issued by HR for you.",
    'let.noLabel': "No. ",
    'let.purpose': " • Purpose: ",
    'let.issuedBy': "Issued by ",
    'let.none': "No letters issued for you yet. Request a letter from HR if needed.",
  },
  zh: {
    'nav.home': '首页', 'nav.approvals': '审批', 'nav.attendance': '考勤', 'nav.profile': '个人资料',
    'login.sub': '请使用公司账号登录，以进行考勤、申请、审批和工资单查询。',
    'login.email': '公司邮箱 / 用户名', 'login.password': '密码', 'login.btn': '登录',
    'login.forgot': '忘记密码？请联系 HR 团队重置。',
    'login.title': '登录您的账号', 'login.secure': '加密连接 • 您的数据受到保护',
    'login.support': '无法登录？请联系公司的 HR 支持。', 'login.forgotLink': '忘记密码？',
    'fp.back': '返回登录', 'fp.proto': 'ESS 账号恢复流程',
    'fp.t1': '忘记密码？', 'fp.s1': '请输入员工编号/身份证号和已登记的公司邮箱，安全代码将发送到该邮箱。',
    'fp.nik': '员工编号 / 身份证号', 'fp.nikPh': '例如：EMP-001 或身份证号',
    'fp.email': '已登记的公司邮箱', 'fp.emailPh': 'name@company.com',
    'fp.note1': '仅当编号和邮箱与员工记录匹配时才会发送代码。',
    'fp.send': '发送验证码', 'fp.supportT': '需要帮助？',
    'fp.supportD': '如果员工编号或邮箱无法识别，请联系公司的 HR。',
    'fp.step2': '第 2 步，共 3 步', 'fp.t2': '验证公司邮箱',
    'fp.s2': '6 位安全代码已发送至', 'fp.validFor': '代码有效期',
    'fp.code': '安全代码', 'fp.codePh': '6 位数字', 'fp.verify': '验证并继续',
    'fp.resendQ': '没有收到代码？', 'fp.resend': '重新发送',
    'fp.spam': '如果代码还没到，也请检查垃圾邮件或推广文件夹。',
    'fp.step3': '第 3 步，共 3 步', 'fp.t3': '设置新密码',
    'fp.s3': '新密码必须满足以下所有要求。',
    'fp.new': '新密码', 'fp.confirm': '确认新密码',
    'fp.ruleLen': '至少 8 个字符', 'fp.ruleCase': '大写和小写字母',
    'fp.ruleDigit': '至少 1 个数字', 'fp.ruleSymbol': '至少 1 个符号 (!@#$%^&*)',
    'fp.match': '密码一致', 'fp.kick': '将此账号从所有其他设备退出',
    'fp.save': '保存密码并登录', 'fp.audit': '密码更改会记录在安全日志中。',
    'fp.expired': '代码已过期，请重新获取。', 'fp.needRules': '新密码尚未满足所有要求。',
    'fp.mismatch': '两次输入的密码不一致。',
    'pw.strength': '强度', 'pw.weak': '弱', 'pw.fair': '一般', 'pw.good': '良好', 'pw.strong': '强',
    'appr.fAll': '全部', 'appr.fLeave': '休假与请假', 'appr.fReimb': '费用报销', 'appr.fOt': '加班',
    'appr.sumQueue': '待审批', 'appr.sumMine': '我的申请', 'appr.sumPending': '处理中',
    'fin.outstanding': '待还余额',
    'mood.title': '每日心情签到', 'mood.q': '你今天感觉如何？',
    'mood.note': '备注（可选）', 'mood.notePh': '愿意的话可以简单写一句',
    'mood.save': '保存心情', 'mood.pickFirst': '请先选择心情。',
    'mood.history': '我本月的心情', 'mood.empty': '本月暂无签到。',
    'mood.GREAT': '非常好', 'mood.GOOD': '好', 'mood.NEUTRAL': '一般', 'mood.BAD': '不太好', 'mood.TERRIBLE': '很差',
    'mood.team': '今日团队心情', 'mood.teamCount': '{n} / {total} 名员工已签到',
    'let.searchPh': '搜索信函（类型、用途、编号）',
    'let.fAll': '全部', 'let.fResmi': '正式信函', 'let.fTugas': '出差委派信', 'let.fKontrak': '合同与法务', 'let.fOther': '其他',
    'let.noResult': '没有符合搜索条件的信函。',
    'let.reqNote': '需要新的信函？请告诉 HR 你的需求，信函由 HR 通过 HRIS 网页版签发。',
    'ovt.title': '我的加班', 'ovt.recap': '本月加班汇总',
    'ovt.approvedHours': '已批准小时', 'ovt.pendingHours': '待审批小时', 'ovt.est': '预计补偿',
    'ovt.estNote': '按已批准申请记录的时薪估算。',
    'ovt.new': '新建加班申请', 'ovt.history': '加班申请记录', 'ovt.empty': '暂无加班申请。',
    'ovt.hours': '小时',
    'swp.title': '换班', 'swp.empty': '暂无换班申请。',
    'swp.note': '新的换班申请请通过 HRIS 网页版创建。在这里可以查看自己的申请状态，并在有权时处理本部门的换班申请。',
    'kpi.feedback': '评审备注', 'ot.todayBadge': '今天',
    'lv.title': '年假额度', 'lv.hak': '应享假期', 'lv.pakai': '已用', 'lv.sisa': '剩余',
    'lv.usage': '使用率', 'lv.period': '工作期间',
    'form.calDays': '个日历日', 'form.histTitle': '申请记录与状态', 'form.waiting': '等待', 'form.by': '经办',
    'login.emailPh': 'name@company.com 或用户名',
    'cp.title': '修改密码',
    'cp.initialSub': '您的账号仍在使用初始密码。请创建新密码（至少 8 个字符）以继续。',
    'cp.confirmFull': '确认新密码',
    'cp.saveBtn': '保存并登录',
    'tf.title': '双重验证',
    'tf.sub': '您的账号已启用双重验证。请输入身份验证器应用中的 6 位验证码，或在设备不可用时输入恢复码。',
    'tf.code': '身份验证器 / 恢复码',
    'tf.btn': '验证并登录',
    'tf.back': '返回登录',
    'tf.codePh': '123456 或恢复码',
    'greet.morning': '早上好', 'greet.afternoon': '中午好', 'greet.evening': '下午好', 'greet.night': '晚上好',
    'clock.label': '考勤', 'clock.in': '上班打卡', 'clock.out': '下班打卡',
    'clock.notIn': '尚未打卡', 'clock.working': '工作中 — 上班打卡 ', 'clock.outDone': '已下班打卡 (',
    'clock.doneA': '今日考勤已完成 — 上班 ', 'clock.doneB': '，下班 ',
    'geo.verified': '位置已验证，在办公范围内', 'geo.outside': '位置超出范围 ', 'geo.flagged': ' — 已标记给HR', 'geo.unverified': '位置未验证（无GPS）', 'geo.office': '办公室',
    'place.label': '工作地点：',
    'ot.patternWord': '班次', 'ot.title': '我的班次',
    'ot.loadFail': '班次加载失败。请下拉刷新或点击上方的重新加载按钮。',
    'ot.none': '尚未为您安排班次。如您应已有排班，请联系HR。',
    'ot.reload': '重新加载班次', 'ot.week': '查看本周排班', 'ot.inactive': '未启用',
    'ot.inactiveLine': ' 目前未启用 — 如排班有误请联系HR。',
    'ot.inAt': ' — 上班 ', 'ot.tolerance': '，迟到宽限 ', 'ot.toleranceMin': ' 分钟（晚于以下时间打卡算迟到 ', 'ot.closeParen': '）。', 'ot.dayOff': ' — 今天是排班休息日。',
    'ca.title': '我的预支款', 'ca.empty': '暂无预支款。点击"申请预支款"按钮创建新申请。',
    'ca.detail': '查看详情', 'ca.note': '预支款的发放和结算由HR/财务通过HRIS网页处理。',
    'ca.active': n => ' — ' + n + ' 条进行中',
    'ca.applyBtn': '申请预支款', 'ca.formTitle': '新的预支款申请',
    'ca.amountLabel': '金额（印尼盾）', 'ca.amountPh': '例如：500000',
    'ca.reasonLabel': '用途/原因', 'ca.reasonPh': '请说明预支用途',
    'ca.errAmount': '预支金额必须大于0。', 'ca.errReason': '预支用途/原因必填。', 'ca.errReasonLong': '用途/原因最多500个字符。',
    'sv.title': '我的存贷', 'sv.empty': '暂无储蓄账户或贷款。点击"申请贷款"按钮申请新贷款。',
    'sv.balance': '储蓄余额', 'sv.monthly': '每月储蓄 ', 'sv.inactiveAcc': ' • 账户未启用',
    'sv.loans': '贷款', 'sv.tx': '最新交易', 'sv.noTx': '暂无交易。', 'sv.noLoan': '暂无贷款。',
    'sv.note': '储蓄存款和取款由HR/财务通过HRIS网页处理。',
    'sv.full': '查看完整记录', 'sv.active': n => ' — ' + n + ' 条进行中贷款',
    'sv.applyBtn': '申请贷款', 'sv.formTitle': '新的贷款申请',
    'sv.amountLabel': '贷款金额（印尼盾）', 'sv.amountPh': '例如：2000000',
    'sv.tenorLabel': '期限（月）', 'sv.tenorPh': '1-36，例如：12', 'sv.tenorSuffix': n => ' • 期限 ' + n + ' 个月',
    'sv.reasonLabel': '用途/原因', 'sv.reasonPh': '请说明贷款用途',
    'sv.errAmount': '贷款金额必须大于0。', 'sv.errReason': '贷款用途/原因必填。', 'sv.errReasonLong': '用途/原因最多500个字符。', 'sv.errTenor': '期限必须是1至36之间的整数。',
    'cf.title': '我的表单', 'cf.empty': '暂无分配给您的自定义表单。表单填写通过HRIS网页进行。',
    'cf.note': '表单填写通过HRIS网页进行；您可在此查看状态。',
    'cf.pending': '等待审批', 'cf.approved': '已批准', 'cf.rejected': '已拒绝', 'cf.unfilled': '未填写',
    'on.title': '我的入职', 'on.pct': '% 已完成', 'on.done': '恭喜 — 您的入职已完成！', 'on.myTask': '您的任务',
    'stats.title': '今日公司概览', 'stats.present': '今日出勤（', 'stats.approveWait': '等待审批的申请',
    'act.leave': '休假', 'act.sick': '病假', 'act.teamCal': '团队日历', 'act.reimb': '费用报销', 'act.overtime': '加班',
    'act.payslip': '工资单', 'act.kpi': '我的KPI', 'act.letters': '我的信件', 'act.holidays': '节假日', 'act.shift': '班次', 'act.cash': '预支款', 'act.savings': '储蓄与贷款', 'act.forms': '我的表单', 'act.scan': '扫描资产',
    'act.more': '更多', 'act.allMenu': '全部菜单',
    'ast.title': '扫描资产', 'ast.hint': '将相机对准资产标签上的二维码，或在下方输入编码。', 'ast.camStarting': '正在启动相机…', 'ast.camUnsupported': '此设备无可用相机，请手动输入资产编码。', 'ast.camDenied': '相机权限被拒绝，请手动输入资产编码。',
    'ast.manualPh': '资产编码，如 AST-NB-001', 'ast.lookup': '搜索', 'ast.mine': '我的资产', 'ast.mineEmpty': '暂无登记在您名下的资产。', 'ast.loading': '加载中…',
    'ast.notFoundTitle': '未找到资产', 'ast.rescan': '重新扫描', 'ast.status': '状态', 'ast.condition': '状况', 'ast.location': '位置', 'ast.holder': '持有人', 'ast.noHolder': '仓库中', 'ast.serial': '序列号', 'ast.heldSince': '持有自', 'ast.history': '历史',
    'ast.limitedNote': '您查看的是该资产的基本信息，完整详情仅供持有人及HR/GA团队查看。',
    'ast.opnameMark': '标记为盘点已找到', 'ast.opnameDone': '已在此盘点会话中标记为找到。',
    'ast.damage': '报告损坏', 'ast.damageTitle': '报告资产损坏', 'ast.damagePh': '描述损坏情况，如屏幕闪烁、电池耗电快', 'ast.damageSend': '发送报告', 'ast.damageOk': '报告已发送，已创建GA工单，资产状态变为维护中。', 'ast.price': '购买价格', 'ast.bookValue': '账面价值',
    'appr.queue': '我的审批队列', 'appr.mine': '我的申请',
    'prof.data': '员工资料', 'prof.nik': '员工编号', 'prof.email': '邮箱', 'prof.dept': '部门',
    'prof.placement': '工作地点', 'prof.leaveLeft': '剩余年假', 'prof.days': '天', 'prof.leaveDebt': '年假欠假',
    'prof.marital': '婚姻状况', 'prof.family': '已登记家属', 'prof.people': '人', 'prof.familyTitle': '已登记家属',
    'prof.payslip': '工资单', 'prof.kpi': 'KPI与绩效评估', 'prof.letters': '文件与信件', 'prof.changePw': '修改密码',
    'prof.attSettings': '考勤设置', 'prof.logout': '退出登录', 'prof.footer': 'XeraHR Mobile • 已连接至公司服务器',
    'prof.placementAll': '所有地点（移动版）', 'prof.placementNone': '未设置',
    'prof.language': '语言', 'prof.languageNote': '语言选择将同时应用于网页版HRIS。',
    'common.close': "关闭",
    'common.cancel': "取消",
    'common.confirm': "确认",
    'common.processing': "处理中…",
    'common.success': "成功。",
    'common.save': "保存",
    'common.sendReq': "提交申请",
    'common.sendFail': "申请提交失败。",
    'common.backProfile': "← 返回个人资料",
    'common.notFound': "未找到",
    'common.loadFailReq': "加载申请数据失败。",
    'common.gpsFetching': "正在获取GPS位置…",
    'common.clockFail': "考勤记录失败。",
    'common.to': "至",
    'common.welcome': n => '欢迎，' + n + '。',
    'api.noConn': "无法连接服务器。",
    'api.sessionEnd': "会话已结束。",
    'api.sessionEndSnack': "会话已结束，请重新登录。",
    'api.reqFail': s => '请求失败（' + s + '）',
    'st.approved': "已批准",
    'st.rejected': "已拒绝",
    'st.pending': "待处理",
    'st.submitted': "已提交",
    'geo.badgeVerified': "位置已验证",
    'geo.badgeOutside': "超出范围",
    'geo.badgeUnverified': "位置未验证",
    'geo.anomalyPrefix': "⚠ 位置异常：",
    'flag.nullIsland': "坐标 (0,0)",
    'flag.zeroAcc': "GPS精度为0",
    'flag.coarse': "GPS精度大于2公里",
    'flag.impossible': "不可能的移动（>1000公里/小时）",
    'type.leave': "休假",
    'type.reimb': "费用报销",
    'type.overtime': "加班",
    'oot.stPending': "等待审批",
    'sv.loanActive': "进行中（分期）",
    'sv.loanPaid': "已还清",
    'ca.partial': "部分支付",
    'ca.settled': "已结清",
    'ot.day.mon': "星期一",
    'ot.day.tue': "星期二",
    'ot.day.wed': "星期三",
    'ot.day.thu': "星期四",
    'ot.day.fri': "星期五",
    'ot.day.sat': "星期六",
    'ot.day.sun': "星期日",
    'ot.sheetFail': "班次加载失败。请检查网络后重试。",
    'ot.weekOff': "休息",
    'exit.title': "退出应用？",
    'exit.desc': "您将离开XeraHR Mobile并返回上一页。",
    'exit.stay': "留在应用",
    'exit.yes': "是，退出",
    'queue.chip': n => '⏳ ' + n + ' 条离线考勤等待同步 — 联网后自动发送。',
    'sync.done': n => n + ' 条离线考勤同步成功。',
    'sync.rejectedPrefix': "离线考勤被服务器拒绝：",
    'sync.contactHR': "联系HR",
    'sync.offline': "无网络 — 考勤已保存在设备上，联网后自动同步。",
    'onb.updated': "清单已更新。",
    'onb.updateFail': "更新失败。",
    'auth.loginFail': "登录失败。",
    'auth.saving': "保存中…",
    'auth.saveLogin': "保存并登录",
    'auth.pwChanged': "密码修改成功。",
    'auth.pwChangeFail': "修改密码失败。",
    'auth.pwConfirmMismatchNew': "新密码确认不一致。",
    'auth.pwConfirmMismatch': "密码确认不一致。",
    'auth.pwChangedShort': "密码已修改。",
    'auth.pwChangeFailShort': "修改密码失败。",
    'auth.verifying': "验证中…",
    'auth.verifyLogin': "验证并登录",
    'auth.verifyFail': "验证失败。",
    'auth.pinConfirmMismatch': "PIN确认不一致。",
    'auth.pinCreated': "PIN已创建。",
    'auth.pinCreateFail': "创建PIN失败。",
    'auth.slipOpened': "工资单已解锁。",
    'auth.pinWrong': "PIN不正确。",
    'attSet.onlyHR': "此菜单仅限HR和超级管理员。",
    'attSet.desc': "考勤距离限制与出差任务。仅限HR与超级管理员。立即适用于安卓与网页考勤。",
    'attSet.maxDist': "距工作地点的最大考勤距离（米，10–5000）",
    'attSet.outside': "超出范围时",
    'attSet.outsideFlag': "标记给HR（考勤仍会记录）",
    'attSet.outsideBlock': "完全阻止（服务器拒绝打卡）",
    'attSet.ootActive': "出差任务已启用 — 已批准的任务将暂停距离检查。",
    'attSet.saveBtn': "保存考勤设置",
    'attSet.saved': "考勤设置已保存。",
    'attSet.saveFail': "保存失败。",
    'face.loadFail': "FaceVerify加载后不可用。",
    'face.scriptFail': "加载FaceVerify失败。",
    'face.stVerifying': "正在验证人脸…",
    'face.stSelfieRequired': "需要自拍照片 — 请拍照、检查后用于验证。",
    'face.stWaiting': "等待人脸验证…",
    'face.stFailRun': e => '人脸验证运行失败（' + e + '）。请重新拍照。',
    'face.stNoFace': "未检测到人脸 — 请确保面部清晰可见且光线充足。",
    'face.stMulti': "检测到多张人脸 — 请确保只有您的面部可见。",
    'face.stNotEnrolled': "您的人脸尚未登记 — 请联系HR进行人脸登记。",
    'face.stMismatch': "人脸与登记照片不匹配。",
    'face.stMatched': "人脸已检测并与登记照片匹配。",
    'face.stDetected': "已检测到人脸。",
    'face.notPassed': "人脸验证尚未通过。",
    'clk.gpsNone': "GPS不可用 — 位置将在无坐标的情况下记录。",
    'cam.deniedFace': "无法访问相机（权限被拒 / 无相机）。人脸验证已启用，没有照片无法继续考勤。",
    'cam.deniedOpt': "无法访问相机（权限被拒 / 无相机）。您仍可无照片继续考勤。",
    'cam.unsupportedFace': "此设备不支持相机访问。人脸验证已启用，没有照片无法继续考勤。",
    'cam.unsupportedOpt': "此设备不支持相机访问。您仍可无照片继续考勤。",
    'cam.notReadyFace': "相机未就绪，请重试。",
    'cam.notReadyOpt': "相机未就绪，请重试，或无照片继续。",
    'cam.deniedSimple': "无法访问相机。",
    'clk.reviewTitle': "检查您的照片",
    'clk.reviewDesc': "发送前请检查您的照片。",
    'clk.retake': "重拍",
    'clk.usePhoto': "使用这张照片",
    'clk.selfieSuffix': " + 自拍照片",
    'clk.selfieDesc': "请拍摄自拍照片作为考勤证明，与网页版相同。",
    'clk.retakePhoto': "重拍照片",
    'clk.takePhoto': "拍照",
    'clk.confirmPrefix': "确认",
    'clk.faceRequiredNote': "需要自拍照片 — 人脸验证通过后确认按钮才会启用。",
    'clk.faceOptionalNote': "照片为可选项 — 如相机有问题，您可无照片确认。",
    'lk.CUTI_TAHUNAN': "年假",
    'lk.CUTI_TAHUNAN.info': "扣除年假余额。审批流程：主管 → 经理 → HR。如余额不足，请勾选年假欠假选项以借用明年额度（须经HR批准）。",
    'lk.SAKIT': "病假",
    'lk.SAKIT.info': "不扣年假。流程：主管 → HR。请附上医生证明照片，尤其超过1天时。",
    'lk.IZIN_PRIBADI': "事假 / 紧急事务",
    'lk.IZIN_PRIBADI.info': "不扣年假。流程：主管 → HR。请在说明中写明事由。",
    'lk.MELAHIRKAN': "产假",
    'lk.MELAHIRKAN.info': "法定权利：3个月全薪（《KIA法》允许按规定延长至6个月）。不扣年假。流程：主管 → HR。",
    'lk.KEGUGURAN': "流产假",
    'lk.KEGUGURAN.info': "法定权利：1.5个月。不扣年假。流程：主管 → HR。",
    'lk.HAID': "经期假",
    'lk.HAID.info': "法定权利：2天（经期第一天和第二天）。不扣年假。流程：主管 → HR。",
    'lk.MENIKAH': "婚假",
    'lk.MENIKAH.info': "法定权利：3天。不扣年假。流程：主管 → HR。",
    'lk.ISTRI_MELAHIRKAN': "妻子生育 / 流产假",
    'lk.ISTRI_MELAHIRKAN.info': "法定权利：2天。不扣年假。流程：主管 → HR。",
    'lk.ANAK_MENIKAH': "子女婚假",
    'lk.ANAK_MENIKAH.info': "法定权利：2天。不扣年假。流程：主管 → HR。",
    'lk.KHITAN_BAPTIS': "子女割礼 / 洗礼假",
    'lk.KHITAN_BAPTIS.info': "法定权利：2天。不扣年假。流程：主管 → HR。",
    'lk.KELUARGA_INTI_MENINGGAL': "直系亲属丧假",
    'lk.KELUARGA_INTI_MENINGGAL.info': "配偶、父母、子女或岳父母/公婆。法定权利：2天。不扣年假。流程：主管 → HR。",
    'lk.KELUARGA_SERUMAH_MENINGGAL': "同住家属丧假",
    'lk.KELUARGA_SERUMAH_MENINGGAL.info': "法定权利：1天。不扣年假。流程：主管 → HR。",
    'lk.IBADAH': "宗教假（包括朝觐）",
    'lk.IBADAH.info': "额度按公司政策执行；朝觐一般在职期间给予一次。不扣年假。流程：主管 → HR。",
    'oot.title': "申请出差任务",
    'oot.desc': "在已批准的任务期间，办公距离检查将被暂停（或在填写后转向任务地点）。人脸检查仍然适用。",
    'oot.city': "目的地城市 *",
    'oot.purpose': "事由",
    'oot.start': "开始日期 *",
    'oot.end': "结束日期 *",
    'oot.lat': "任务地点纬度（可选）",
    'oot.lng': "任务地点经度（可选）",
    'oot.radius': "任务地点范围（米，可选）",
    'oot.phCity': "例如：雅加达",
    'oot.phPurpose': "例如：拜访客户",
    'oot.phLat': "例如：-6.2088",
    'oot.phLng': "例如：106.8456",
    'oot.phRadius': "默认100",
    'oot.sending': "发送中…",
    'oot.required': "目的地城市、开始日期和结束日期为必填项。",
    'oot.dateOrder': "结束日期不得早于开始日期。",
    'oot.sent': "申请已提交。",
    'oot.sendFail': "提交申请失败。",
    'oot.loadFail': "加载申请失败。",
    'oot.empty': "暂无申请。",
    'visit.inOk': "拜访签到成功。",
    'visit.inFail': "拜访签到失败。",
    'visit.outOk': "拜访签退成功。",
    'visit.outFail': "拜访签退失败。",
    'visit.checkIn': "签到",
    'visit.checkOut': "签退",
    'fin.reqLine': "已申请 ",
    'fin.approvedPrefix': "已批准 ",
    'fin.disbMid': " • 已发放 ",
    'fin.disbLine': "已发放 ",
    'fin.tenorMid': " • 期限 ",
    'fin.afterTenor': " 个月 • ",
    'fin.remainLabel': "剩余 ",
    'fin.sheetApproved': " • 已批准 ",
    'fin.sheetPaid': " • 已扣 ",
    'fin.periodOpen': " （期间 ",
    'fin.periodClose': "）",
    'fin.periodOpenSheet': "（期间 ",
    'sv.sheetBalA': "余额 ",
    'sv.sheetBalB': " • 每月储蓄 ",
    'sv.noAccount': "暂无储蓄账户。",
    'sv.txFull': "交易记录",
    'ca.detailFail': "预支款详情加载失败。",
    'ca.sheetTitlePrefix': "预支款 — ",
    'ca.statusLabel': "状态：",
    'ca.approvalLabel': " • 审批：",
    'ca.proofLine': "支出凭证 ",
    'ca.returnedLine': "已归还 ",
    'ca.payTitle': "付款",
    'ca.setTitle': "结算",
    'ca.dedTitle': "工资扣款",
    'ca.payDisb': "发放",
    'ca.payReturn': "还款",
    'ca.noPay': "暂无付款。",
    'ca.noSet': "暂无结算。",
    'ca.noDed': "暂无工资扣款。",
    'ca.dedPeriod': "期间 ",
    'ca.dedApplied': "已在已发布工资中应用",
    'ca.dedPending': "等待工资发布",
    'ca.setProof': "凭证 ",
    'ca.setReturn': " • 已归还 ",
    'ca.setDed': " • 工资扣款 ",
    'home.placeAll': "所有办公地点",
    'home.picHR': "负责人：HR",
    'home.picSup': "负责人：主管",
    'home.waitTitle': n => '等待您审批（' + n + '）',
    'home.openQueue': "打开审批队列",
    'home.lastReq': "我最近的申请",
    'home.noReq': "暂无申请。点击+按钮创建您的首个申请。",
    'home.statusLabel': "状态：",
    'home.moments': "今日个人时刻",
    'home.bday': "今天生日 — 生日快乐！🎂",
    'home.anniv': y => y + ' 年工龄 — 谢谢！🌟',
    'ann.latest': "最新公告",
    'v2.shiftToday': "今日班次", 'v2.now': "当前时间", 'v2.sched': "办公时间",
    'v2.pillNotIn': "尚未打卡", 'v2.pillIn': "已打卡上班", 'v2.pillDone': "今日打卡完成",
    'v2.gpsTitle': "GPS 智能打卡", 'v2.arrivedQ': "您到达办公地点了吗？", 'v2.heroIn': "您已打卡上班", 'v2.heroDone': "今日打卡已完成",
    'v2.detectedAt': "检测到您位于", 'v2.radiusChip': (r) => '半径 ' + r + ' 米', 'v2.tolerance': (m) => '迟到宽容 ' + m + ' 分钟',
    'v2.quotaTitle': "额度与余额概览", 'v2.leaveYear': (y) => y + ' 年度额度', 'v2.presentMonth': "本月出勤",
    'v2.caActive': "进行中的预支工资", 'v2.activeCount': (n) => n + ' 笔进行中', 'v2.caNone': "无进行中的预支",
    'v2.menuTitle': "员工快捷菜单", 'v2.services': (n) => n + ' 项服务', 'v2.recentAtt': "最近打卡记录", 'v2.seeAll': "查看全部",
    'v2.locTitle': "GPS 位置验证", 'v2.typeTitle': "打卡类型", 'v2.confirmNow': "立即确认打卡",
    'v2.openSheetNote': "确认按钮将打开打卡表（GPS + 公司要求时拍照）。",
    'v2.todayAct': "今日记录", 'v2.inTime': "上班打卡 (In)", 'v2.outTime': "下班打卡 (Out)", 'v2.success': "成功",
    'v2.waitOut': "等待下班打卡", 'v2.outSched': (x) => '下班时间：' + x,
    'ann.none': "暂无公司公告。",
    'ann.general': "综合",
    'appr.emptyQueue': "目前没有等待您审批的申请。",
    'appr.emptyMine': "您暂无申请。点击+按钮新建申请。",
    'appr.stage': "阶段 ",
    'appr.stageOf': " / ",
    'appr.approve': "批准",
    'appr.reject': "拒绝",
    'appr.decApproveTitle': "批准申请",
    'appr.decRejectTitle': "拒绝申请",
    'appr.decNote': "备注（可选）",
    'appr.decNotePh': "给申请人写备注…",
    'appr.decDone': "处理成功。",
    'appr.decFail': "处理失败。",
    'det.stageA': "阶段 ",
    'det.approvedBy': "批准人：",
    'det.rejectedBy': "拒绝人：",
    'det.waitingStage': "等待本阶段审批",
    'det.waitingPrev': "等待上一阶段",
    'det.amount': "金额",
    'det.period': "期间",
    'det.workdays': n => '（' + n + '个工作日）',
    'det.download': "下载附件（",
    'det.flow': "审批流程",
    'det.submittedA': " • 已提交 ",
    'attach.downloadFail': "附件下载失败",
    'form.title': "新建申请",
    'form.sub': "申请将按公司审批流程转发给您的上级。",
    'form.type': "申请类型",
    'form.kind': "事由",
    'form.groupLeave': "休假",
    'form.groupSick': "请假与病假",
    'form.groupSpecial': "特殊假 — 法定权利，不扣年假余额",
    'form.borrowBold': "年假欠假",
    'form.borrowDesc': " — 我的余额不足。借用明年的年假额度；差额将记为年假欠假并须经HR批准。",
    'form.titleLabel': "申请标题",
    'form.titlePh': "例如：3天年假 / 1天病假",
    'form.amount': "预估金额（印尼盾）",
    'form.start': "开始日期",
    'form.end': "结束日期",
    'form.workdayNote': "工作日自动计算。年假将扣除剩余年假；其他类型不扣除。",
    'form.otDate': "加班日期",
    'form.otStart': "开始时间",
    'form.otEnd': "结束时间",
    'form.attach': "附件（可选，最大2 MB）",
    'form.details': "详情与说明",
    'form.detailsPh': "日期、事由及其他说明…",
    'form.dateOrder': "结束日期不得早于开始日期",
    'form.dateRequired': "请先填写开始和结束日期",
    'form.otRequired': "请先填写加班日期、开始和结束时间",
    'form.attachTooBig': "附件大小超过2 MB",
    'form.attachReadFail': "读取附件文件失败",
    'form.sent': "申请已提交。",
    'form.sendFail': "申请失败。",
    'form.otNoRate': "HR尚未设置您职位的加班费率 — 估算为空，但仍可提交申请（工资将按标准计算）。",
    'form.otDuration': "时长：",
    'form.otHours': " 小时",
    'form.otRate': "费率：",
    'form.otPerHour': "/小时 &bull; ",
    'form.otEst': "预估：",
    'form.leaveSummary': o => '年假余额：' + (o.balance ?? '-') + '天 • ' + o.year + '年已用 — 年假：' + o.cuti + ' • 病假：' + o.sakit + ' • 事假：' + o.izin + ' • 特殊假：' + o.khusus + '天。' + ((o.debt || 0) > 0 ? ' 年假欠假：' + o.debt + '天（从明年额度中扣除）。' : ''),
    'att.live': "实时位置",
    'att.liveWaiting': "正在锁定GPS位置…",
    'att.liveActivating': "正在启用位置追踪…",
    'att.geoDenied': "位置权限被拒绝。浏览器在一次拒绝后不会再次询问，因此仅点击重试是不够的 — 请手动启用：点击地址栏的锁形图标，选择权限，将位置设为允许，然后点击重试。如未出现位置选项，请检查手机设置、应用、Chrome、权限、位置。",
    'att.geoFail': "读取位置失败。请确保手机GPS已开启，然后重试。",
    'att.retry': "重试",
    'att.noTarget': "暂无工作地点办公室 — 不计算距离。",
    'att.fallbackNote': " （系统默认地点）",
    'att.from': "距",
    'att.radiusOpen': " （范围 ",
    'att.radiusClose': " 米）",
    'att.inside': "在办公区域内",
    'att.outsidePrefix': "超出区域 — ±",
    'att.outsideSuffix': " 米，距办公室",
    'att.allMode': "所有地点模式（移动版）",
    'att.accWarnA': "精度较差（±",
    'att.accWarnB': " 米）— 请移至开阔区域。",
    'att.agoNow': "位置刚刚更新",
    'att.agoSec': s => '位置 ' + s + ' 秒前更新',
    'att.indicative': " • 仅供参考 — 正式验证仍在签到/签退时由服务器完成",
    'att.shiftTitle': "我的班次",
    'att.shiftEmpty': "暂无班次安排。",
    'att.placeTitle': "我的工作地点",
    'att.placeAll': "所有办公地点（移动版）",
    'att.placeRadius': " • 考勤范围 ",
    'att.placeRadiusUnit': " 米",
    'att.placeDesc': "您的考勤将自动同步至该工作地点 — 只有在该办公室打卡时才会被验证。",
    'att.ootCard': "出差任务",
    'att.ootDesc': "申请出差任务，以免异地考勤被标记为超出范围 — 人脸检查仍然适用。",
    'att.ootLoading': "正在加载申请…",
    'att.visitTitle': "我的拜访计划",
    'att.visitNoPoints': "该组暂无拜访点。",
    'att.visitNone': "暂无有效的拜访计划安排。如应有安排请联系HR。",
    'att.visitRadius': " • 范围 ",
    'att.visitRadiusUnit': " 米",
    'att.monthDays': "本月已记录天数",
    'att.monthDone': "本月已完成（下班打卡）天数",
    'att.history': "我的考勤记录",
    'att.inLabel': "上班 ",
    'att.outLabel': " • 下班 ",
    'att.outPending': "尚未",
    'att.distFrom': " 米，距打卡点",
    'att.placementLabel': " • 工作地点：",
    'att.noHistory': "暂无考勤记录。",
    'att.footer': "考勤通过首页卡片完成。位置状态由服务器根据您的GPS与工作地点的距离确定 — 超出工作地点办公室范围将被标记供HR复核。",
    'cal.title': "团队日历",
    'cal.loadFail': "加载日历失败。",
    'cal.sub': "本月已批准的休假与请假。",
    'cal.none': "本月没有同事休假。",
    'cal.holidays': "本月节假日",
    'cal.workdays': n => ' • ' + n + '个工作日',
    'hol.title': "即将到来的节假日",
    'hol.sub': "即将到来的法定节假日与共同休假。",
    'hol.joint': "共同休假",
    'hol.national': "法定节假日",
    'hol.none': "暂无即将到来的节假日记录。",
    'photo.invalid': "请选择有效的图片文件。",
    'photo.title': "更换头像",
    'photo.preview': "预览 — 照片将保存至与网页版相同的员工资料。",
    'photo.save': "保存照片",
    'photo.saved': "头像更新成功。",
    'photo.saveFail': "保存照片失败。",
    'photo.readFail': "读取图片文件失败。",
    'photo.changeTitle': "更换头像",
    'cp.note': "新密码至少8个字符且与旧密码不同。",
    'cp.current': "当前密码",
    'cp.new': "新密码",
    'cp.confirm': "确认",
    'notif.title': "通知与公告",
    'notif.unread': n => n + ' 条未读',
    'notif.forYou': "给您",
    'notif.fallback': "通知",
    'notif.nonePersonal': "暂无个人通知。",
    'notif.company': "公司公告",
    'notif.markAll': "全部标为已读",
    'notif.markFailA': "标记已读失败（",
    'notif.markFailB': "）：",
    'notif.failPersonal': "个人通知",
    'notif.failAnn': "公告",
    'notif.markOk': "所有通知与公告已标为已读。",
    'pin.setupTitle': "创建工资单PIN",
    'pin.setupDesc': "工资单受4-6位PIN保护。创建一次PIN — 每次会话查看工资单前都须输入PIN（解锁15分钟）。创建PIN须提供当前密码。",
    'pin.new': "新PIN（4-6位数字）",
    'pin.confirm': "确认PIN",
    'pin.current': "当前密码",
    'pin.createBtn': "创建PIN并继续",
    'pin.lockTitle': "工资单已锁定 — 请输入PIN",
    'pin.lockDesc': "请输入您的工资单PIN。正确的PIN将在本次会话中解锁工资单15分钟。忘记PIN？请联系超级管理员重置。",
    'pin.verifyLabel': "工资单PIN（4-6位数字）",
    'pin.openBtn': "打开工资单",
    'pin.errTitle': "工资单",
    'kpi.sheetTitle': "我的KPI",
    'kpi.empty': "暂无您的绩效评估记录。",
    'kpi.sub': "来自上级的正式评估结果。",
    'kpi.reviewedBy': "评估人：",
    'kpi.weight': "权重 ",
    'kpi.weightUnit': "%",
    'kpi.targetA': "目标 ",
    'kpi.achievedA': " • 已达成 ",
    'kpi.scoreSuffix': " / 100 • 等级 ",
    'let.sheetTitle': "我的文件与信件",
    'let.sub': "HR为您签发的正式信件。",
    'let.noLabel': "编号 ",
    'let.purpose': " • 用途：",
    'let.issuedBy': "签发人：",
    'let.none': "暂无为您签发的信件。如需请向HR申请。",
  }
};
function curLang() { const l = localStorage.getItem('xera-lang'); return ['id', 'en', 'zh'].includes(l) ? l : 'id'; }
function t(key, arg) {
  const lang = curLang();
  let v = (LANG_DICT[lang] || {})[key];
  if (v === undefined) v = LANG_DICT.id[key];
  if (v === undefined) return key;
  return typeof v === 'function' ? v(arg) : v;
}
function applyStaticLang() {
  document.querySelectorAll('[data-lang]').forEach(el => { el.textContent = t(el.dataset.lang); });
  document.querySelectorAll('[data-lang-ph]').forEach(el => { el.placeholder = t(el.dataset.langPh); });
}
function setLang(lang) {
  if (!LANGS[lang]) return;
  localStorage.setItem('xera-lang', lang);
  applyStaticLang();
  const ab = $('#appbarTitle');
  if (ab) ab.textContent = t('nav.' + M.tab);
  ({ home: renderHome, approvals: renderApprovals, attendance: renderAttendance, profile: renderProfile })[M.tab]();
}
applyStaticLang();

/* ============================== state & api ============================== */
const M = {
  user: null,
  tab: 'home',
  cache: { attendance: [], requests: [], announcements: [], holidays: [], notifications: [], stats: null, placement: null, officeTime: null },
  clockTimer: null,
  attSettings: null,
  faceCheck: null,
  faceVerifying: false,
  selfieReview: false,
  fp: { nik: '', email: '', token: '' },
  fpCountTimer: null,
  fpResendTimer: null
};
function token() { return sessionStorage.getItem('xerahrs_token'); }
async function api(path, opt = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opt.headers || {}) };
  // Nama variabel token JANGAN 't': itu menutupi fungsi penerjemah global
  // t() yang dipakai cabang catch/401 di bawah (sebelumnya cabang-cabang
  // itu melempar "t is not a function" setelah doLogout berjalan).
  const tk = token();
  if (tk) headers.Authorization = 'Bearer ' + tk;
  let res;
  try {
    res = await fetch(path, { ...opt, headers });
  } catch (e) {
    return { success: false, networkError: true, message: t('api.noConn') };
  }
  let body = null;
  try { body = await res.json(); } catch (_) { /* non-JSON */ }
  // 401 dari endpoint kredensial (bukan sesi) tidak boleh me-logout: kode 2FA
  // salah, PIN slip salah, dan kata sandi salah pada setup/ubah PIN adalah
  // kegagalan kredensial, bukan sesi berakhir (koreksi A7 + A8).
  if (res.status === 401 && !path.includes('/api/auth/login') && !path.includes('/api/auth/2fa/') && !path.includes('/api/payroll/slip-pin/')) {
    doLogout(false);
    snack(t('api.sessionEndSnack'));
    return { success: false, message: t('api.sessionEnd') };
  }
  if (body && typeof body === 'object') return body;
  return { success: res.ok, message: res.ok ? 'OK' : t('api.reqFail', res.status) };
}

/* ================= presensi offline: antrean + sinkron (fitur #8) ================= */
const CLOCK_QUEUE_KEY = 'xerahrs_m_clock_queue';
function clockQueue() { try { return JSON.parse(localStorage.getItem(CLOCK_QUEUE_KEY) || '[]'); } catch (_) { return []; } }
function saveClockQueue(q) { try { localStorage.setItem(CLOCK_QUEUE_KEY, JSON.stringify(q)); } catch (_) { /* abaikan */ } }
function queueClock(payload) {
  const q = clockQueue();
  const entry = { clientId: 'm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9), capturedAt: new Date().toISOString(), ...payload };
  q.push(entry);
  saveClockQueue(q);
  updateQueueChip();
  return entry;
}
let syncingClock = false;
async function syncOfflineClock() {
  const q = clockQueue();
  if (!q.length || syncingClock || !token()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  syncingClock = true;
  try {
    const res = await api('/api/attendance/sync', { method: 'POST', body: JSON.stringify({ entries: q }) });
    if (res && res.success && res.data && Array.isArray(res.data.results)) {
      const settled = new Set(res.data.results.map(r => r.clientId));
      saveClockQueue(clockQueue().filter(e => !settled.has(e.clientId)));
      if (res.data.synced) snack(t('sync.done', res.data.synced));
      const rejected = res.data.results.filter(r => r.status === 'REJECTED');
      if (rejected.length) snack(t('sync.rejectedPrefix') + (rejected[0].message || t('sync.contactHR')), 6000);
      if (res.data.synced && M.tab === 'home') renderHome();
    }
  } finally {
    syncingClock = false;
    updateQueueChip();
  }
}
async function mobileToggleOnboarding(onboardingId, key, done) {
  const res = await api('/api/onboarding/' + onboardingId + '/tasks/' + key, { method: 'PATCH', body: JSON.stringify({ done }) });
  snack(res.message || (res.success ? t('onb.updated') : t('onb.updateFail')));
  if (res.success && M.tab === 'home') renderHome();
}

function updateQueueChip() {
  const el = document.getElementById('queueChip');
  if (!el) return;
  const n = clockQueue().length;
  el.style.display = n ? 'block' : 'none';
  el.textContent = n ? t('queue.chip', n) : '';
}
window.addEventListener('online', () => { syncOfflineClock(); });

/* ============================== screens ============================== */
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id));
}
function enterApp() {
  approvalSeg = 'queue';
  exitAllow = false;
  showScreen('screen-app');
  updateAppbarAvatar();
  setTab('home');
  startClock();
  refreshBadges();
  loadAttSettings();
  armExitGuard();
}
function doLogout(callApi = true) {
  if (callApi && token()) api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  sessionStorage.removeItem('xerahrs_token');
  M.user = null;
  stopClock();
  // Bahasa hanya berlaku selama sesi login (disamakan dengan web):
  // reset pilihan bahasa ke default Indonesia lalu terapkan ulang teks
  // statis, supaya layar login tampil berbahasa Indonesia. Jalur sesi
  // berakhir (401 di api()) juga lewat sini lewat doLogout(false).
  try { localStorage.removeItem('xera-lang'); } catch (_) {}
  applyStaticLang();
  showScreen('screen-login');
}

/* ============ Konfirmasi keluar (tombol Back perangkat) ============
   Sekali masuk aplikasi, satu state riwayat dijaga: tombol Back tidak langsung
   mengeluarkan user, melainkan memunculkan pop-up konfirmasi. "Tetap di
   Aplikasi" menahan user di tempat; "Ya, Keluar" baru benar-benar mundur.
   Di luar layar aplikasi (mis. layar login) tombol Back berperilaku normal. */
let exitAllow = false;
let exitArmed = false;
let exitSheetOpen = false;
function armExitGuard() {
  if (exitArmed) return;
  try { history.pushState({ xera: 'app' }, ''); exitArmed = true; } catch (_) {}
}
window.addEventListener('popstate', () => {
  exitArmed = false;
  const appEl = document.getElementById('screen-app');
  const inApp = appEl && appEl.classList.contains('active');
  if (!inApp || exitAllow) return;
  armExitGuard();
  if (exitSheetOpen) return;
  exitSheetOpen = true;
  openSheet('<div style="padding:4px 4px 12px;">'
    + '<div class="card-title" style="font-size:17px; margin-bottom:6px;">' + t('exit.title') + '</div>'
    + '<div class="small muted" style="line-height:1.6; margin-bottom:14px;">' + t('exit.desc') + '</div>'
    + '<button class="btn btn-primary btn-block" style="padding:13px; margin-bottom:8px;" onclick="stayInApp()">' + t('exit.stay') + '</button>'
    + '<button class="btn btn-outline btn-block" style="padding:13px;" onclick="exitAppConfirmed()">' + t('exit.yes') + '</button>'
    + '</div>');
});
function stayInApp() { exitSheetOpen = false; closeSheet(); }
function exitAppConfirmed() {
  exitSheetOpen = false;
  exitArmed = false;
  exitAllow = true;
  closeSheet();
  history.back();
}

/* ============================== auth ============================== */
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#loginBtn');
  btn.disabled = true; btn.textContent = t('common.processing');
  const res = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: $('#loginEmail').value.trim(), password: $('#loginPassword').value })
  });
  btn.disabled = false; btn.innerHTML = '<span class="material-symbols-outlined" style="font-size:20px;">login</span><span data-lang="login.btn">' + t('login.btn') + '</span>';
  if (!res.success) { snack(res.message || t('auth.loginFail')); return; }
  // 2FA (A7): kata sandi benar, sesi belum diterbitkan — lanjut ke langkah kode.
  if (res.data && res.data.requires2fa) { M.twoFactorChallenge = res.data.challenge; showScreen('screen-twofactor'); return; }
  sessionStorage.setItem('xerahrs_token', res.data.token);
  M.user = res.data.user;
  if (res.data.user.mustChangePassword) { showScreen('screen-changepw'); return; }
  snack(t('common.welcome', M.user.name || ''));
  enterApp();
});
$('#cpForm').addEventListener('submit', async e => {
  e.preventDefault();
  const nw = $('#cpNew').value, cf = $('#cpConfirm').value;
  if (nw !== cf) { snack(t('auth.pwConfirmMismatchNew')); return; }
  const btn = $('#cpBtn');
  btn.disabled = true; btn.textContent = t('auth.saving');
  const res = await api('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword: $('#cpCurrent').value, newPassword: nw })
  });
  btn.disabled = false; btn.textContent = t('auth.saveLogin');
  if (!res.success) { snack(res.message || t('auth.pwChangeFail')); return; }
  snack(t('auth.pwChanged'));
  enterApp();
});
// Gerbang PIN slip (A8) di Android: setup + verifikasi (ubah PIN via web).
async function submitSlipPinSetup(e) {
  e.preventDefault();
  const pin = document.getElementById('slipPinNew').value.trim();
  const confirm = document.getElementById('slipPinConfirm').value.trim();
  const password = document.getElementById('slipPinPassword').value;
  if (pin !== confirm) { snack(t('auth.pinConfirmMismatch')); return false; }
  const res = await api('/api/payroll/slip-pin/setup', { method: 'POST', body: JSON.stringify({ pin, password }) });
  snack(res.message || (res.success ? t('auth.pinCreated') : t('auth.pinCreateFail')));
  if (res.success) openPayslip();
  return false;
}
async function submitSlipPinVerify(e) {
  e.preventDefault();
  const pin = document.getElementById('slipPinVerify').value.trim();
  const res = await api('/api/payroll/slip-pin/verify', { method: 'POST', body: JSON.stringify({ pin }) });
  snack(res.message || (res.success ? t('auth.slipOpened') : t('auth.pinWrong')));
  if (res.success) openPayslip();
  return false;
}
$('#tfForm').addEventListener('submit', async e => {
  e.preventDefault();
  const code = $('#tfCode').value.trim();
  const digits = code.replace(/[\s-]/g, '');
  const isRecovery = !(digits.length === 6 && /^\d{6}$/.test(digits));
  const btn = $('#tfBtn');
  btn.disabled = true; btn.textContent = t('auth.verifying');
  const res = await api(isRecovery ? '/api/auth/2fa/recover' : '/api/auth/2fa/challenge', {
    method: 'POST',
    body: JSON.stringify({ challenge: M.twoFactorChallenge, code })
  });
  btn.disabled = false; btn.textContent = t('auth.verifyLogin');
  if (!res.success) { snack(res.message || t('auth.verifyFail')); if ((res.message || '').includes('login ulang')) showScreen('screen-login'); return; }
  sessionStorage.setItem('xerahrs_token', res.data.token);
  M.user = res.data.user;
  if (res.data.user.mustChangePassword) { showScreen('screen-changepw'); return; }
  snack(t('common.welcome', M.user.name || ''));
  enterApp();
});

/* ==================== kata sandi: mata + kekuatan + lupa sandi ==================== */
function togglePw(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  const show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';
  const ic = btn ? btn.querySelector('.material-symbols-outlined') : null;
  if (ic) ic.textContent = show ? 'visibility_off' : 'visibility';
}
function pwRuleState(pw) {
  const p = String(pw || '');
  return {
    len: p.length >= 8,
    cases: /[a-z]/.test(p) && /[A-Z]/.test(p),
    digit: /[0-9]/.test(p),
    symbol: /[^A-Za-z0-9]/.test(p)
  };
}
function pwScore(pw) {
  const r = pwRuleState(pw);
  return (r.len ? 1 : 0) + (r.cases ? 1 : 0) + (r.digit ? 1 : 0) + (r.symbol ? 1 : 0);
}
function pwMeterPaint(barId, textId, pw) {
  const bar = document.getElementById(barId);
  if (!bar) return;
  const sc = pwScore(pw);
  const colors = ['var(--outline)', '#F15B4B', '#f59e0b', '#0171BF', '#009487'];
  bar.style.width = (sc * 25) + '%';
  bar.style.background = colors[sc];
  if (textId) {
    const tx = document.getElementById(textId);
    if (tx) tx.textContent = pw ? t('pw.strength') + ': ' + t(sc <= 1 ? 'pw.weak' : sc === 2 ? 'pw.fair' : sc === 3 ? 'pw.good' : 'pw.strong') : '';
  }
}
function cpMeterUpdate() { pwMeterPaint('cpMeterBar', 'cpMeterText', $('#cpNew').value); }

/* Lupa kata sandi mandiri (tahap 2, 30 Okt 2026): 3 langkah sesuai desain.
   Backend: /api/auth/password-reset/{request,verify,confirm}; kode 6 digit
   via email outbox, berlaku 10 menit, kirim ulang berjeda 45 detik. */
function fpStopTimers() {
  if (M.fpCountTimer) { clearInterval(M.fpCountTimer); M.fpCountTimer = null; }
  if (M.fpResendTimer) { clearInterval(M.fpResendTimer); M.fpResendTimer = null; }
}
function fpBackToLogin() { fpStopTimers(); showScreen('screen-login'); }
function fpMaskEmail(email) {
  const parts = String(email || '').split('@');
  if (parts.length !== 2) return email || '';
  return (parts[0].charAt(0) || '') + '***@' + parts[1];
}
function fpStartCountdown(ttlSeconds) {
  const el = $('#fpCountdown');
  let remain = Number(ttlSeconds) || 600;
  const paint = () => {
    if (!el) return;
    if (remain <= 0) { el.textContent = t('fp.expired'); return; }
    const mm = String(Math.floor(remain / 60)).padStart(2, '0');
    const ss = String(remain % 60).padStart(2, '0');
    el.textContent = mm + ':' + ss;
  };
  paint();
  if (M.fpCountTimer) clearInterval(M.fpCountTimer);
  M.fpCountTimer = setInterval(() => { remain -= 1; paint(); if (remain <= 0) { clearInterval(M.fpCountTimer); M.fpCountTimer = null; } }, 1000);
}
function fpStartResendCooldown(seconds) {
  const btn = $('#fpResend');
  if (!btn) return;
  let remain = Number(seconds) || 45;
  btn.disabled = true;
  const paint = () => { btn.textContent = remain > 0 ? t('fp.resend') + ' (' + remain + ')' : t('fp.resend'); };
  paint();
  if (M.fpResendTimer) clearInterval(M.fpResendTimer);
  M.fpResendTimer = setInterval(() => {
    remain -= 1; paint();
    if (remain <= 0) { clearInterval(M.fpResendTimer); M.fpResendTimer = null; btn.disabled = false; btn.textContent = t('fp.resend'); }
  }, 1000);
}
async function fpSendCode() {
  const res = await api('/api/auth/password-reset/request', {
    method: 'POST',
    body: JSON.stringify({ nik: M.fp.nik, email: M.fp.email })
  });
  if (!res.success) { snack(res.message || t('common.loadFailReq')); return false; }
  const masked = $('#fpEmailMasked');
  if (masked) masked.textContent = fpMaskEmail(M.fp.email);
  fpStartCountdown(res.data && res.data.ttlSeconds);
  fpStartResendCooldown(res.data && res.data.resendAfterSeconds);
  return true;
}
$('#fpForm1').addEventListener('submit', async e => {
  e.preventDefault();
  M.fp = { nik: $('#fpNik').value.trim(), email: $('#fpEmail').value.trim(), token: '' };
  const btn = $('#fpBtn1');
  const lbl = btn.querySelector('.btn-label');
  btn.disabled = true; if (lbl) lbl.textContent = t('common.processing');
  const okSend = await fpSendCode();
  btn.disabled = false; if (lbl) lbl.textContent = t('fp.send');
  if (okSend) { $('#fpCode').value = ''; showScreen('screen-forgot-2'); }
});
async function fpResendCode() {
  const okSend = await fpSendCode();
  if (okSend) snack(t('fp.s2'));
}
$('#fpForm2').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#fpBtn2');
  const lbl = btn.querySelector('.btn-label');
  btn.disabled = true; if (lbl) lbl.textContent = t('common.processing');
  const res = await api('/api/auth/password-reset/verify', {
    method: 'POST',
    body: JSON.stringify({ nik: M.fp.nik, email: M.fp.email, code: $('#fpCode').value.trim() })
  });
  btn.disabled = false; if (lbl) lbl.textContent = t('fp.verify');
  if (!res.success) { snack(res.message || t('auth.verifyFail')); return; }
  M.fp.token = res.data.resetToken;
  $('#fpNew').value = ''; $('#fpConfirm').value = '';
  fpRulesUpdate();
  showScreen('screen-forgot-3');
});
function fpRulesUpdate() {
  const pw = $('#fpNew').value;
  const r = pwRuleState(pw);
  const map = { fpRuleLen: r.len, fpRuleCase: r.cases, fpRuleDigit: r.digit, fpRuleSymbol: r.symbol };
  Object.keys(map).forEach(id => { const li = document.getElementById(id); if (li) li.classList.toggle('ok', !!map[id]); });
  pwMeterPaint('fpMeterBar', null, pw);
  const m = document.getElementById('fpMatch');
  if (m) m.hidden = !($('#fpConfirm').value && $('#fpConfirm').value === pw);
}
$('#fpForm3').addEventListener('submit', async e => {
  e.preventDefault();
  const pw = $('#fpNew').value;
  const r = pwRuleState(pw);
  if (!(r.len && r.cases && r.digit && r.symbol)) { snack(t('fp.needRules')); return; }
  if (pw !== $('#fpConfirm').value) { snack(t('fp.mismatch')); return; }
  const btn = $('#fpBtn3');
  const lbl = btn.querySelector('.btn-label');
  btn.disabled = true; if (lbl) lbl.textContent = t('common.processing');
  const res = await api('/api/auth/password-reset/confirm', {
    method: 'POST',
    body: JSON.stringify({ resetToken: M.fp.token, newPassword: pw, kickOthers: !!$('#fpKick').checked })
  });
  btn.disabled = false; if (lbl) lbl.textContent = t('fp.save');
  if (!res.success) { snack(res.message || t('auth.pwChangeFail')); return; }
  fpStopTimers();
  if (res.data && res.data.requires2fa) { M.twoFactorChallenge = res.data.challenge; showScreen('screen-twofactor'); return; }
  sessionStorage.setItem('xerahrs_token', res.data.token);
  M.user = res.data.user;
  snack(res.message || t('common.welcome', M.user.name || ''));
  enterApp();
});

/* ============================== sheet ============================== */
function openSheet(html) {
  $('#sheetBox').innerHTML = '<div class="sheet-handle"></div>' + html;
  $('#sheetBackdrop').classList.add('open');
}
function closeSheet() { exitSheetOpen = false; stopMobileCamSafe(); stopAssetScanSafe(); $('#sheetBackdrop').classList.remove('open'); }
function stopMobileCamSafe() { try { if (typeof stopMobileCam === 'function') stopMobileCam(); } catch (_) {} }
function stopAssetScanSafe() { try { if (typeof stopAssetScan === 'function') stopAssetScan(); } catch (_) {} }

/* ============================== pindai aset (QR) ==============================
   Scan QR label aset (isi QR = kode aset) untuk membuka detail + riwayat.
   Dekode memakai BarcodeDetector bawaan browser bila ada, fallback jsQR
   (lokal). Kamera selalu dimatikan saat sheet ditutup atau hasil didapat. */
let assetScanStream = null;
let assetScanTimer = null;
let assetScanBusy = false;

async function openAssetScanSheet() {
  openSheet('<div class="sheet-title">' + t('ast.title') + '</div>'
    + '<p class="sheet-sub">' + t('ast.hint') + '</p>'
    + '<div style="border-radius:14px; overflow:hidden; background:#0f172a; aspect-ratio:4/3; display:flex; align-items:center; justify-content:center;">'
    + '<video id="astScanVideo" playsinline muted style="width:100%; height:100%; object-fit:cover; display:none;"></video>'
    + '<div id="astScanMsg" class="small" style="color:#e2e8f0; padding:16px; text-align:center;">' + t('ast.camStarting') + '</div></div>'
    + '<div style="display:flex; gap:8px; margin-top:12px;"><input id="astManualTag" class="search-input" style="flex:1; min-width:0; margin-bottom:0;" placeholder="' + t('ast.manualPh') + '"><button class="btn btn-primary" style="min-height:44px; flex:none;" onclick="lookupAssetTag(document.getElementById(\'astManualTag\').value)">' + t('ast.lookup') + '</button></div>'
    + '<div class="sheet-title" style="margin-top:16px;">' + t('ast.mine') + '</div>'
    + '<div id="astMineBox"><p class="sheet-sub">' + t('ast.loading') + '</p></div>'
    + '<button class="btn btn-outline btn-block" style="margin-top:14px; min-height:44px;" onclick="closeSheet()">' + t('common.close') + '</button>');
  startAssetScan();
  const res = await api('/api/assets/mine');
  const box = document.getElementById('astMineBox');
  if (!box) return;
  if (!res.success || !(res.data || []).length) { box.innerHTML = '<p class="sheet-sub">' + t('ast.mineEmpty') + '</p>'; return; }
  box.innerHTML = res.data.map(a => '<div class="list-row" style="cursor:pointer;" onclick="lookupAssetTag(\'' + esc(a.assetTag) + '\')"><div style="flex:1; min-width:0;"><div style="font-weight:700; font-size:13.5px;">' + esc(a.name) + '</div><div class="small muted">' + esc(a.assetTag) + (a.location ? ' • ' + esc(a.location) : '') + '</div></div>' + msi('chevron_right', 20) + '</div>').join('');
}

async function startAssetScan() {
  const video = document.getElementById('astScanVideo');
  const msg = document.getElementById('astScanMsg');
  if (!video) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { if (msg) msg.textContent = t('ast.camUnsupported'); return; }
  try {
    assetScanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch (e) { if (msg) msg.textContent = t('ast.camDenied'); return; }
  if (!document.getElementById('astScanVideo')) { stopAssetScan(); return; }
  video.srcObject = assetScanStream;
  video.style.display = 'block';
  if (msg) msg.style.display = 'none';
  try { await video.play(); } catch (e) { /* pratinjau gagal: dekode tetap dicoba */ }
  let detector = null;
  try { if ('BarcodeDetector' in window) detector = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch (e) { detector = null; }
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const tick = async () => {
    if (!assetScanStream) return;
    const v = document.getElementById('astScanVideo');
    if (!v) { stopAssetScan(); return; }
    if (!assetScanBusy && v.readyState >= 2) {
      assetScanBusy = true;
      try {
        let code = '';
        if (detector) {
          const codes = await detector.detect(v);
          if (codes && codes.length) code = codes[0].rawValue || '';
        } else if (typeof jsQR === 'function') {
          const w = v.videoWidth, h = v.videoHeight;
          if (w && h) {
            canvas.width = w; canvas.height = h;
            ctx.drawImage(v, 0, 0, w, h);
            const img = ctx.getImageData(0, 0, w, h);
            const found = jsQR(img.data, w, h);
            if (found && found.data) code = found.data;
          }
        }
        if (code) { stopAssetScan(); lookupAssetTag(code); return; }
      } catch (e) { if (detector) detector = null; /* frame gagal: coba lagi / fallback jsQR */ }
      assetScanBusy = false;
    }
    assetScanTimer = setTimeout(tick, 350);
  };
  tick();
}

function stopAssetScan() {
  if (assetScanTimer) { clearTimeout(assetScanTimer); assetScanTimer = null; }
  if (assetScanStream) { assetScanStream.getTracks().forEach(tr => { try { tr.stop(); } catch (e) {} }); assetScanStream = null; }
  assetScanBusy = false;
}

async function lookupAssetTag(rawTag) {
  const tag = String(rawTag || '').trim();
  if (!tag) return;
  stopAssetScan();
  const res = await api('/api/assets/by-tag/' + encodeURIComponent(tag));
  if (!res.success || !res.data) {
    openSheet('<div class="sheet-title">' + t('ast.notFoundTitle') + '</div><p class="sheet-sub">' + esc(res.message || '') + '</p><button class="btn btn-primary btn-block" style="min-height:44px;" onclick="openAssetScanSheet()">' + t('ast.rescan') + '</button><button class="btn btn-outline btn-block" style="margin-top:8px; min-height:44px;" onclick="closeSheet()">' + t('common.close') + '</button>');
    return;
  }
  openAssetDetailSheet(res.data);
  if (!res.data.limited) decorateOpnameSlot(res.data);
}

function openAssetDetailSheet(a) {
  const row = (label, val) => '<div class="list-row"><div style="flex:1; min-width:0;"><div class="small muted">' + label + '</div><div style="font-weight:600; font-size:13.5px;">' + val + '</div></div></div>';
  let html = '<div class="sheet-title">' + esc(a.name) + '</div>'
    + '<p class="sheet-sub"><strong>' + esc(a.assetTag) + '</strong> • ' + esc(a.category || '') + '</p>'
    + row(t('ast.status'), esc(a.status || '-'))
    + row(t('ast.condition'), esc(a.condition || '-'))
    + row(t('ast.location'), esc(a.location || '-'))
    + row(t('ast.holder'), esc(a.assignedToName || t('ast.noHolder')));
  if (a.serialNumber) html += row(t('ast.serial'), esc(a.serialNumber));
  if (a.assignedDate) html += row(t('ast.heldSince'), esc(a.assignedDate));
  const depM = assetBookValueM(a);
  if (depM) {
    html += row(t('ast.price'), fmtRp(a.purchasePrice));
    html += row(t('ast.bookValue'), fmtRp(depM.book));
  }
  const canDamage = !a.limited && !!M.user && (a.assignedToId === M.user.id || isHRUser());
  if (canDamage && a.status !== 'MAINTENANCE') {
    html += '<button class="btn btn-block" style="margin-top:12px; min-height:44px; background:#fff; color:#b91c1c; border:1.5px solid #fca5a5;" onclick="openDamageSheet(\'' + a.id + '\')">' + t('ast.damage') + '</button>';
  }
  if (a.limited) html += '<p class="sheet-sub" style="margin-top:10px;">' + t('ast.limitedNote') + '</p>';
  if (Array.isArray(a.history) && a.history.length) {
    html += '<div class="sheet-title" style="margin-top:14px;">' + t('ast.history') + '</div>'
      + a.history.slice().reverse().map(h => '<div class="list-row"><div style="flex:1; min-width:0;"><div style="font-size:13px;">' + esc(h.description || '') + '</div><div class="small muted">' + esc(h.type || '') + ' • ' + esc(String(h.createdAt || '').slice(0, 10)) + (h.byUserName ? ' • ' + esc(h.byUserName) : '') + '</div></div></div>').join('');
  }
  html += '<div id="astOpnameSlot"></div>'
    + '<button class="btn btn-outline btn-block" style="margin-top:14px; min-height:44px;" onclick="openAssetScanSheet()">' + t('ast.rescan') + '</button>'
    + '<button class="btn btn-primary btn-block" style="margin-top:8px; min-height:44px;" onclick="closeSheet()">' + t('common.close') + '</button>';
  openSheet(html);
}

// Bila ada sesi opname terbuka (peran pengelola), tawarkan tombol tandai
// ditemukan langsung dari hasil pindai. Karyawan biasa tidak melihatnya
// karena endpoint opname khusus HR/FINANCE/SUPERADMIN.
async function decorateOpnameSlot(a) {
  const slot = document.getElementById('astOpnameSlot');
  if (!slot || a.limited) return;
  const res = await api('/api/assets/opname?status=OPEN');
  if (!res.success) return;
  const sessions = res.data || [];
  for (const s of sessions) {
    const det = await api('/api/assets/opname/' + s.id);
    if (!det.success || !det.data) continue;
    const exp = (det.data.expected || []).find(e => e.assetId === a.id);
    if (!exp) continue;
    const checked = (det.data.checks || []).some(chk => chk.assetId === a.id && !chk.unregistered);
    const slotNow = document.getElementById('astOpnameSlot');
    if (!slotNow) return;
    if (checked) {
      slotNow.innerHTML = '<p class="sheet-sub" style="margin-top:10px;">' + t('ast.opnameDone') + ' (' + esc(s.title) + ')</p>';
    } else {
      slotNow.innerHTML = '<button class="btn btn-primary btn-block" style="margin-top:12px; min-height:44px;" onclick="opnameCheckIn(\'' + s.id + '\', \'' + esc(a.assetTag) + '\')">' + t('ast.opnameMark') + ' — ' + esc(s.title) + '</button>';
    }
    return;
  }
}

async function opnameCheckIn(sessionId, tag) {
  const res = await api('/api/assets/opname/' + sessionId + '/check', { method: 'POST', body: JSON.stringify({ tag }) });
  const slot = document.getElementById('astOpnameSlot');
  if (slot) slot.innerHTML = '<p class="sheet-sub" style="margin-top:10px;">' + esc(res.message || '') + '</p>';
}

// Menu yang disembunyikan/dinonaktifkan dari Kelola Menu & Tools (web HRIS)
// juga hilang dari grid pintasan Android.
function mMenuShown(webId) {
  if (!webId) return true;
  const menus = (M.menuConfig && M.menuConfig.menus) || {};
  const c = menus[webId];
  if (!c) return true;
  return c.enabled !== false && c.visible !== false;
}

// Nilai buku garis lurus (sama seperti web): null bila data beli belum lengkap.
function assetBookValueM(a) {
  const price = Number(a.purchasePrice); const years = Number(a.usefulLifeYears);
  if (!price || price <= 0 || !years || years <= 0 || !a.purchaseDate) return null;
  const start = new Date(a.purchaseDate + 'T00:00:00');
  if (isNaN(start.getTime())) return null;
  const now = new Date();
  let months = (now.getFullYear() - start.getFullYear()) * 12 + (now.getMonth() - start.getMonth());
  if (now.getDate() < start.getDate()) months -= 1;
  months = Math.max(0, months);
  const totalMonths = Math.round(years * 12);
  const accum = Math.min(price, Math.round(price * months / totalMonths));
  return { accum, book: price - accum };
}

function openDamageSheet(assetId) {
  openSheet('<div class="sheet-title">' + t('ast.damageTitle') + '</div>'
    + '<textarea id="astDamageNote" class="search-input" rows="3" style="border-radius:14px; width:100%; box-sizing:border-box;" placeholder="' + t('ast.damagePh') + '"></textarea>'
    + '<button class="btn btn-primary btn-block" style="margin-top:12px; min-height:44px;" onclick="submitDamageReport(\'' + assetId + '\')">' + t('ast.damageSend') + '</button>'
    + '<button class="btn btn-outline btn-block" style="margin-top:8px; min-height:44px;" onclick="closeSheet()">' + t('common.cancel') + '</button>');
}

async function submitDamageReport(assetId) {
  const noteEl = document.getElementById('astDamageNote');
  const note = noteEl ? noteEl.value.trim() : '';
  const res = await api('/api/assets/' + assetId + '/report-damage', { method: 'POST', body: JSON.stringify({ note }) });
  if (res.success) {
    openSheet('<div class="sheet-title">' + t('ast.damageTitle') + '</div><p class="sheet-sub">' + t('ast.damageOk') + '</p><button class="btn btn-primary btn-block" style="min-height:44px;" onclick="closeSheet()">' + t('common.close') + '</button>');
  } else {
    openSheet('<div class="sheet-title">' + t('ast.damageTitle') + '</div><p class="sheet-sub">' + esc(res.message || '') + '</p><button class="btn btn-outline btn-block" style="min-height:44px;" onclick="closeSheet()">' + t('common.close') + '</button>');
  }
}

/* ============================== tabs ============================== */
function isHRUser() { return !!M.user && (M.user.role === 'HR' || M.user.role === 'SUPERADMIN'); }
function setTab(tab) {
  if (M.tab === 'attendance' && tab !== 'attendance') stopLiveGeo(); // hemat baterai
  M.tab = tab;
  $('#appbarTitle').textContent = t('nav.' + tab) || 'XeraHR';
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $('#fabBtn').classList.toggle('show', tab === 'home' || tab === 'approvals');
  ({ home: renderHome, approvals: renderApprovals, attendance: renderAttendance, profile: renderProfile })[tab]();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopLiveGeo();
  else if (M.tab === 'attendance' && M.user) startLiveGeo();
});
function refreshCurrent() { setTab(M.tab); refreshBadges(); }
function readAnnIds() {
  try { return JSON.parse(localStorage.getItem('xerahrs_m_read_ann') || '[]'); } catch (_) { return []; }
}
// Status baca pengumuman (26 Okt 2026): server (isRead/readByMe) adalah
// sumber utama; localStorage 'xerahrs_m_read_ann' hanya fallback/cache bila
// server tidak mengirim field tersebut (server lama). Sebelum perbaikan ini
// Android HANYA memakai localStorage, sehingga status baca hilang bila
// storage terhapus / ganti browser / perangkat — dan pengumuman muncul
// lagi sebagai belum dibaca.
function isAnnRead(a, readAnn) {
  if (a.isRead !== undefined) return !!a.isRead;
  if (a.readByMe !== undefined) return !!a.readByMe;
  return (readAnn || []).includes(a.id);
}
async function refreshBadges() {
  if (!M.user) return;
  const [nRes, rRes, anRes] = await Promise.all([
    api('/api/notifications'),
    api('/api/requests?role=' + encodeURIComponent(M.user.role)),
    api('/api/announcements')
  ]);
  if (anRes.success) M.cache.announcements = anRes.data || [];
  if (nRes.success) {
    M.cache.notifications = nRes.data || [];
    const readAnn = readAnnIds();
    const unread = M.cache.notifications.filter(n => !n.isRead).length
      + M.cache.announcements.filter(a => !isAnnRead(a, readAnn)).length;
    const dot = $('#notifDot');
    dot.textContent = unread; dot.style.display = unread ? 'flex' : 'none';
  }
  if (rRes.success) {
    const mine = (rRes.data || []).filter(r => r.isMyTurnToApprove).length;
    const b = $('#approvalBadge');
    b.textContent = mine; b.style.display = mine ? 'flex' : 'none';
  }
}

/* ============================== clock ============================== */
function startClock() {
  stopClock();
  const tick = () => {
    const el = $('#liveClock');
    if (el) {
      const now = new Date();
      el.textContent = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/\./g, ':') + ' WIB';
      const dEl = $('#liveDate');
      if (dEl) dEl.textContent = now.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    }
  };
  tick();
  M.clockTimer = setInterval(tick, 1000);
}
function stopClock() { if (M.clockTimer) clearInterval(M.clockTimer); M.clockTimer = null; }
function getPosition() {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      p => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: Math.round(p.coords.accuracy || 0) }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 9000, maximumAge: 60000 }
    );
  });
}
async function doClock(type, btn) {
  // Legacy direct clock (kept for compatibility); UI now routes via openClockSheet.
  btn.disabled = true; btn.textContent = t('common.gpsFetching');
  const pos = await getPosition();
  btn.textContent = t('common.processing');
  const payload = { type, ...(pos || {}), location: 'Presensi Mobile (GPS)' };
  const res = await api('/api/attendance/clock', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  if (!res.success && res.networkError) {
    queueClock(payload);
    snack(t('sync.offline'), 5000);
    renderHome();
    return;
  }
  snack(res.message || (res.success ? t('common.success') : t('common.clockFail')));
  if (res.success) syncOfflineClock();
  renderHome();
}

/* ============ PENGATURAN ABSENSI + VERIFIKASI WAJAH ============
   Settings dibaca saat masuk aplikasi (GET /api/settings/attendance);
   bila gagal dibaca, dipakai default LENIENT (perilaku lama). FaceVerify
   dimuat malas saat sheet clock dibuka, bukan saat boot. Server tetap
   penegak terakhir: verdict hilang/gagal ditolak saat setting aktif. */
const ATT_DEFAULTS = { faceRequired: false, faceMatchRequired: false, faceMatchThreshold: 0.6, maxDistanceM: 100, outsideRadiusMode: 'flag', outOfTownEnabled: true };
function attSettings() { return { ...ATT_DEFAULTS, ...(M.attSettings || {}) }; }
async function loadAttSettings() {
  try {
    const res = await api('/api/settings/attendance');
    if (res && res.success && res.data) M.attSettings = res.data;
  } catch (_) { /* pakai default */ }
  return attSettings();
}

/* ============================== PENGATURAN ABSENSI (HR) ==============
   Layar ini HANYA untuk HR/SUPERADMIN dan dibuka dari menu Profil (bukan
   tab tersendiri): entri di renderProfile disembunyikan untuk yang lain,
   openAttSettings menolak non-HR, dan server tetap gerbang akhir lewat
   requireRoles('HR','SUPERADMIN') pada PUT /api/settings/attendance.
   Cerminan form web (Pengaturan Absensi): nilai awal dari server,
   validasi klien sama (clamp seperti web), simpan → attSettings lokal
   diperbarui sehingga penegakan absen langsung memakai nilai baru tanpa
   login ulang. Pendaftaran wajah TIDAK ditambahkan di sini (tetap web).
   Tombol kembali mengarah ke tab Profil (M.tab tetap 'profile' selama
   layar ini tampil, jadi refresh pun kembali ke Profil). */
function openAttSettings() {
  if (!isHRUser()) { snack(t('attSet.onlyHR')); return; }
  $('#appbarTitle').textContent = t('prof.attSettings');
  renderAttSettings();
}
async function renderAttSettings() {
  const box = $('#tabContent');
  box.innerHTML = '<div class="spinner"></div>';
  await loadAttSettings();
  const st = attSettings();
  box.innerHTML = `
    <button class="btn btn-outline" style="margin-bottom:12px;" onclick="setTab('profile')">${t('common.backProfile')}</button>
    <div class="card">
      <div class="card-title">${t('prof.attSettings')}</div>
      <p class="small muted" style="line-height:1.6;">${t('attSet.desc')}</p>
      <div class="field"><label for="asMaxDistance">${t('attSet.maxDist')}</label><input id="asMaxDistance" type="number" min="10" max="5000" step="10" value="${st.maxDistanceM}"></div>
      <div class="field"><label for="asOutsideMode">${t('attSet.outside')}</label><select id="asOutsideMode"><option value="flag" ${st.outsideRadiusMode === 'flag' ? 'selected' : ''}>${t('attSet.outsideFlag')}</option><option value="block" ${st.outsideRadiusMode === 'block' ? 'selected' : ''}>${t('attSet.outsideBlock')}</option></select></div>
      <div style="display:flex; gap:10px; margin:14px 0;">
        <input type="checkbox" id="asOutOfTownEnabled" ${st.outOfTownEnabled ? 'checked' : ''} style="width:20px; height:20px; flex:none; margin-top:2px;">
        <label for="asOutOfTownEnabled" style="font-size:14px; line-height:1.5;">${t('attSet.ootActive')}</label>
      </div>
      <button class="btn btn-primary btn-block" style="padding:13px; margin-top:6px;" onclick="saveAttSettings()">${t('attSet.saveBtn')}</button>
    </div>`;
}
async function saveAttSettings() {
  const num = (id, d) => { const el = document.getElementById(id); const n = el ? Number(el.value) : NaN; return Number.isFinite(n) ? n : d; };
  const body = {
    faceRequired: !!document.getElementById('asFaceRequired')?.checked,
    faceMatchRequired: !!document.getElementById('asFaceMatchRequired')?.checked,
    faceMatchThreshold: Math.min(0.9, Math.max(0.3, num('asFaceThreshold', 0.6))),
    maxDistanceM: Math.round(Math.min(5000, Math.max(10, num('asMaxDistance', 100)))),
    outsideRadiusMode: document.getElementById('asOutsideMode')?.value === 'block' ? 'block' : 'flag',
    outOfTownEnabled: !!document.getElementById('asOutOfTownEnabled')?.checked
  };
  const res = await api('/api/settings/attendance', { method: 'PUT', body: JSON.stringify(body) });
  snack(res.message || (res.success ? t('attSet.saved') : t('attSet.saveFail')));
  if (res.success && res.data) { M.attSettings = res.data; renderAttSettings(); }
}
let faceVerifyScriptPromise = null;
function loadFaceVerifyScript() {
  if (window.FaceVerify) return Promise.resolve(window.FaceVerify);
  if (!faceVerifyScriptPromise) {
    faceVerifyScriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/js/face-verify.js';
      s.onload = () => (window.FaceVerify ? resolve(window.FaceVerify) : reject(new Error(t('face.loadFail'))));
      s.onerror = () => reject(new Error(t('face.scriptFail')));
      document.head.appendChild(s);
    }).catch(e => { faceVerifyScriptPromise = null; throw e; });
  }
  return faceVerifyScriptPromise;
}
// Apakah tombol Konfirmasi saat ini terblokir oleh gating wajah?
function faceGateBlocked() {
  const st = attSettings();
  if (!st.faceRequired && !st.faceMatchRequired) return false;
  if (!M.selfie) return true; // foto wajib saat verifikasi aktif
  const fc = M.faceCheck;
  if (!fc) return true; // belum diverifikasi
  if (fc.faceDetected !== true || Number(fc.faceCount) !== 1) return true;
  if (st.faceMatchRequired && fc.faceMatched !== true) return true;
  return false;
}
function faceStatusText() {
  const st = attSettings();
  if (!st.faceRequired && !st.faceMatchRequired) return '';
  if (M.faceVerifying) return t('face.stVerifying');
  if (!M.selfie) return t('face.stSelfieRequired');
  const fc = M.faceCheck;
  if (!fc) return t('face.stWaiting');
  if (fc.error) return t('face.stFailRun', fc.error);
  if (fc.faceDetected !== true) return t('face.stNoFace');
  if (Number(fc.faceCount) !== 1) return t('face.stMulti');
  if (st.faceMatchRequired) {
    if (fc.reason === 'not-enrolled') return t('face.stNotEnrolled');
    if (fc.faceMatched !== true) return t('face.stMismatch');
    return t('face.stMatched');
  }
  return t('face.stDetected');
}
async function runFaceVerification() {
  const st = attSettings();
  if (!st.faceRequired && !st.faceMatchRequired) { M.faceCheck = null; M.faceVerifying = false; return; }
  if (!M.selfie) { M.faceCheck = null; M.faceVerifying = false; renderClockSheet(); return; }
  const selfieAtStart = M.selfie;
  M.faceVerifying = true;
  renderClockSheet();
  let fc = null;
  try {
    const FV = await loadFaceVerifyScript();
    const v = await FV.verifyFaceImage(M.selfie);
    if (!v.faceDetected) {
      fc = { faceDetected: false, faceCount: v.faceCount || 0, faceMatched: false, distance: null, reason: v.error ? 'verify-error' : 'no-face', error: v.error || undefined };
    } else if (Number(v.faceCount) !== 1) {
      fc = { faceDetected: true, faceCount: v.faceCount, faceMatched: false, distance: null, reason: 'multiple-faces' };
    } else if (st.faceMatchRequired) {
      const ref = await api('/api/attendance/face-reference');
      if (!ref || !ref.success || !ref.data || !ref.data.enrolled) {
        fc = { faceDetected: true, faceCount: 1, faceMatched: false, distance: null, reason: 'not-enrolled' };
      } else {
        const m = FV.matchDescriptor(v.descriptor, ref.data.descriptor, Number(st.faceMatchThreshold) || 0.6);
        fc = { faceDetected: true, faceCount: 1, faceMatched: m.matched, distance: m.distance, reason: m.matched ? null : 'mismatch' };
      }
    } else {
      fc = { faceDetected: true, faceCount: 1, faceMatched: null, distance: null, reason: null };
    }
  } catch (e) {
    fc = { faceDetected: false, faceCount: 0, faceMatched: false, distance: null, reason: 'verify-error', error: String((e && e.message) || e) };
  }
  if (M.selfie !== selfieAtStart) return; // foto sudah diganti — hasil basi diabaikan
  M.faceCheck = fc;
  M.faceVerifying = false;
  renderClockSheet();
}

/* ============ PRESENSI MOBILE + FOTO SELFIE ============
   Paritas dengan web "Presensi Live Kamera": selfie kamera depan + GPS.
   Foto bersifat opsional bila verifikasi wajah nonaktif; bila faceRequired
   aktif, foto menjadi wajib dan tombol Konfirmasi terkunci sampai wajah
   lolos verifikasi. */
function stopMobileCam() {
  if (M.camStream) { M.camStream.getTracks().forEach(t => t.stop()); M.camStream = null; }
}
async function openClockSheet(type) {
  M.clockType = type;
  M.selfie = null;
  M.selfieReview = false;
  M.faceCheck = null;
  M.faceVerifying = false;
  M.camError = '';
  M.clockPos = null;
  M.clockPosText = t('common.gpsFetching');
  openSheet('<div class="spinner"></div>');
  await loadAttSettings(); // segarkan setting sebelum gating tombol
  await loadMyOfficeTime(); // segarkan pola shift sendiri untuk info jam masuk pola
  loadFaceVerifyScript().catch(() => {}); // pra-muat malas; gagalnya ditangani saat verifikasi
  renderClockSheet();
  // GPS paralel
  getPosition().then(pos => {
    M.clockPos = pos;
    M.clockPosText = pos
      ? 'GPS: ' + pos.latitude.toFixed(5) + ', ' + pos.longitude.toFixed(5)
      : t('clk.gpsNone');
    const el = document.getElementById('mClockGps');
    if (el) el.textContent = M.clockPosText;
  });
  // Kamera depan
  const startCam = () => {
    const video = document.getElementById('mCamVideo');
    if (!video) return;
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } })
        .then(stream => {
          M.camStream = stream;
          const v = document.getElementById('mCamVideo');
          if (v) { v.srcObject = stream; v.play().catch(() => {}); }
        })
        .catch(() => {
          M.camError = attSettings().faceRequired ? t('cam.deniedFace') : t('cam.deniedOpt');
          renderClockSheet();
        });
    } else {
      M.camError = attSettings().faceRequired ? t('cam.unsupportedFace') : t('cam.unsupportedOpt');
      renderClockSheet();
    }
  };
  setTimeout(startCam, 150);
}
function renderClockSheet() {
  const type = M.clockType || 'IN';
  const title = type === 'OUT' ? t('clock.out') : t('clock.in');
  // TAHAP REVIEW EKSPLISIT (26 Okt 2026): setelah foto diambil, user HARUS
  // memeriksa foto dulu. Selama review: TIDAK ada tombol Konfirmasi dan
  // TIDAK ada verifikasi otomatis — tidak ada yang bisa tersimpan sebelum
  // user menekan "Gunakan Foto Ini". Verifikasi baru jalan dari sana.
  if (M.selfie && M.selfieReview) {
    openSheet(
      '<div class="card-title" style="margin-bottom:4px;">' + msi('check_circle', 20, true) + ' ' + t('clk.reviewTitle') + '</div>' +
      '<p class="small muted" style="margin:0 0 12px; line-height:1.6;">' + t('clk.reviewDesc') + '</p>' +
      '<div class="m-cam-wrap"><img class="m-cam-img-review" src="' + M.selfie + '" alt="Selfie presensi"></div>' +
      '<div class="m-cam-status" id="mClockGps">' + esc(M.clockPosText || '') + '</div>' +
      '<div style="display:flex; gap:10px;">' +
      '<button class="btn btn-outline" style="flex:1;" onclick="retakeMobileSelfie()">' + t('clk.retake') + '</button>' +
      '<button class="btn btn-primary" style="flex:2;" onclick="useMobileSelfie()">' + t('clk.usePhoto') + '</button>' +
      '</div>'
    );
    return;
  }
  const camArea = M.selfie
    ? '<img class="m-cam-img" src="' + M.selfie + '" alt="Selfie presensi">'
    : M.camError
      ? '<div class="m-cam-fallback">' + esc(M.camError) + '</div>'
      : '<video id="mCamVideo" class="m-cam-video" autoplay playsinline muted></video>';
  const faceText = faceStatusText();
  const blocked = faceGateBlocked();
  openSheet(
    '<div class="card-title" style="margin-bottom:4px;">' + msi('fingerprint', 20, true) + ' ' + esc(title) + t('clk.selfieSuffix') + '</div>' +
    '<p class="small muted" style="margin:0 0 12px; line-height:1.6;">' + t('clk.selfieDesc') + '</p>' +
    (otTodayLine() ? '<p class="small" style="margin:0 0 12px; line-height:1.6;">' + otTodayLine() + '</p>' : '') +
    '<div class="m-cam-wrap">' + camArea + '</div>' +
    '<div class="m-cam-status" id="mClockGps">' + esc(M.clockPosText || '') + '</div>' +
    (faceText ? '<div class="m-cam-status" id="mFaceStatus">' + esc(faceText) + '</div>' : '') +
    '<div style="display:flex; gap:10px;">' +
    (M.selfie
      ? '<button class="btn btn-outline" style="flex:1;" onclick="retakeMobileSelfie()">' + t('clk.retakePhoto') + '</button>'
      : '<button class="btn btn-outline" style="flex:1;" onclick="takeMobileSelfie()">' + t('clk.takePhoto') + '</button>') +
    '<button class="btn btn-primary" id="mClockConfirm" onclick="submitMobileClock(this)"' + (blocked ? ' disabled style="flex:2; opacity:.55;"' : ' style="flex:2;"') + '>' + t('clk.confirmPrefix') + esc(title) + '</button>' +
    '</div>' +
    (M.selfie ? '' : (attSettings().faceRequired
      ? '<p class="small muted" style="margin:10px 0 0; line-height:1.6;">' + t('clk.faceRequiredNote') + '</p>'
      : '<p class="small muted" style="margin:10px 0 0; line-height:1.6;">' + t('clk.faceOptionalNote') + '</p>'))
  );
  // sambungkan ulang stream bila sheet di-render ulang saat kamera sudah jalan
  if (!M.selfie && !M.camError && M.camStream) {
    const v = document.getElementById('mCamVideo');
    if (v && !v.srcObject) { v.srcObject = M.camStream; v.play().catch(() => {}); }
  }
}
function takeMobileSelfie() {
  const video = document.getElementById('mCamVideo');
  if (!video || !video.videoWidth) {
    M.camError = attSettings().faceRequired ? t('cam.notReadyFace') : t('cam.notReadyOpt');
    renderClockSheet();
    return;
  }
  // Kompres di klien: sisi terpanjang maks 720px, JPEG 0.8 (jauh di bawah batas 5 MB)
  const MAX = 720;
  const scale = Math.min(1, MAX / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  M.selfie = canvas.toDataURL('image/jpeg', 0.8);
  M.faceCheck = null;
  M.faceVerifying = false;
  M.selfieReview = true;
  stopMobileCam();
  renderClockSheet();
  // Sengaja TIDAK memanggil runFaceVerification di sini: verifikasi baru
  // jalan setelah user menekan "Gunakan Foto Ini" (useMobileSelfie).
}
function useMobileSelfie() {
  if (!M.selfie) return;
  M.selfieReview = false;
  renderClockSheet();
  runFaceVerification();
}
function retakeMobileSelfie() {
  M.selfie = null;
  M.selfieReview = false;
  M.faceCheck = null;
  M.faceVerifying = false;
  M.camError = '';
  renderClockSheet();
  const v = document.getElementById('mCamVideo');
  if (v && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } })
      .then(stream => {
        M.camStream = stream;
        const vv = document.getElementById('mCamVideo');
        if (vv) { vv.srcObject = stream; vv.play().catch(() => {}); }
      })
      .catch(() => { M.camError = t('cam.deniedSimple'); renderClockSheet(); });
  }
}
async function submitMobileClock(btn) {
  if (faceGateBlocked()) {
    snack(faceStatusText() || t('face.notPassed'), 5000);
    return;
  }
  btn.disabled = true; btn.textContent = t('common.processing');
  const type = M.clockType || 'IN';
  const pos = M.clockPos || await getPosition();
  const payload = { type, ...(pos || {}), location: 'Presensi Mobile (GPS)' };
  if (M.selfie) payload.photo = M.selfie; // field & endpoint sama dengan web
  if (M.faceCheck) payload.faceCheck = M.faceCheck; // verdict untuk validasi + audit server
  const res = await api('/api/attendance/clock', { method: 'POST', body: JSON.stringify(payload) });
  if (!res.success && res.networkError) {
    queueClock(payload);
    closeSheet();
    snack(t('sync.offline'), 5000);
    renderHome();
    return;
  }
  closeSheet();
  snack(res.message || (res.success ? t('common.success') : t('common.clockFail')));
  if (res.success) syncOfflineClock();
  renderHome();
}

/* ============ TUGAS LUAR KOTA (pengajuan karyawan) ============
   Selama penugasan yang disetujui, server menangguhkan cek jarak kantor
   (atau mengalihkannya ke titik tugas bila diisi); cek wajah tetap berlaku. */
function ootStatusLabel(st) { return st === 'PENDING' ? t('oot.stPending') : st === 'APPROVED' ? t('st.approved') : st === 'REJECTED' ? t('st.rejected') : st; }
const OOT_BADGE = { PENDING: 'badge-pending', APPROVED: 'badge-approved', REJECTED: 'badge-rejected' };
async function loadOutOfTownList() {
  const el = document.getElementById('ootList');
  if (!el) return;
  const res = await api('/api/out-of-town');
  if (!res.success) { el.innerHTML = '<div class="small muted">' + t('oot.loadFail') + '</div>'; return; }
  const list = res.data || [];
  el.innerHTML = list.length ? list.slice(0, 10).map(a => `
    <div class="list-row"><div style="flex:1;">
      <div style="font-weight:700; font-size:13.5px;">${esc(a.city)}</div>
      <div class="small muted" style="margin-top:2px;">${fmtDate(a.startDate)} – ${fmtDate(a.endDate)}${a.purpose ? ' • ' + esc(a.purpose) : ''}</div>
      <div style="margin-top:5px;"><span class="badge ${OOT_BADGE[a.status] || 'badge-info'}">${ootStatusLabel(a.status)}</span></div>
    </div></div>`).join('') : '<div class="empty">' + t('oot.empty') + '</div>';
}
function openOutOfTownSheet() {
  const today = new Date().toISOString().slice(0, 10);
  openSheet(`
    <div class="card-title" style="margin-bottom:4px;">${t('oot.title')}</div>
    <p class="small muted" style="margin:0 0 12px; line-height:1.6;">${t('oot.desc')}</p>
    <div class="field"><label for="ootCity">${t('oot.city')}</label><input id="ootCity" required placeholder="${t('oot.phCity')}"></div>
    <div class="field"><label for="ootPurpose">${t('oot.purpose')}</label><textarea id="ootPurpose" rows="2" placeholder="${t('oot.phPurpose')}"></textarea></div>
    <div class="field"><label for="ootStart">${t('oot.start')}</label><input id="ootStart" type="date" value="${today}"></div>
    <div class="field"><label for="ootEnd">${t('oot.end')}</label><input id="ootEnd" type="date" value="${today}"></div>
    <div class="field"><label for="ootLat">${t('oot.lat')}</label><input id="ootLat" type="number" step="any" placeholder="${t('oot.phLat')}"></div>
    <div class="field"><label for="ootLng">${t('oot.lng')}</label><input id="ootLng" type="number" step="any" placeholder="${t('oot.phLng')}"></div>
    <div class="field"><label for="ootRadius">${t('oot.radius')}</label><input id="ootRadius" type="number" min="10" max="5000" placeholder="${t('oot.phRadius')}"></div>
    <button class="btn btn-primary btn-block" onclick="submitOutOfTown(this)">${t('common.sendReq')}</button>
    <button class="btn btn-outline btn-block" style="margin-top:8px;" onclick="closeSheet()">${t('common.cancel')}</button>`);
}
async function submitOutOfTown(btn) {
  const city = document.getElementById('ootCity').value.trim();
  const startDate = document.getElementById('ootStart').value;
  const endDate = document.getElementById('ootEnd').value;
  if (!city || !startDate || !endDate) { snack(t('oot.required')); return; }
  if (endDate < startDate) { snack(t('oot.dateOrder')); return; }
  btn.disabled = true; btn.textContent = t('oot.sending');
  const numOrNull = id => { const v = document.getElementById(id).value; return v === '' ? null : Number(v); };
  const body = { city, purpose: document.getElementById('ootPurpose').value.trim(), startDate, endDate,
    tempLat: numOrNull('ootLat'), tempLng: numOrNull('ootLng'), tempRadiusM: numOrNull('ootRadius') };
  const res = await api('/api/out-of-town', { method: 'POST', body: JSON.stringify(body) });
  snack(res.message || (res.success ? t('oot.sent') : t('oot.sendFail')));
  if (res.success) { closeSheet(); if (M.tab === 'attendance') loadOutOfTownList(); }
  else { btn.disabled = false; btn.textContent = t('common.sendReq'); }
}

/* ============ VISIT PLAN ===========
   Terpisah dari Tugas Luar Kota: titik kunjungan HR dengan radius dan
   mode enforcement. Check-in/out kunjungan memakai GPS perangkat;
   validasi resmi dilakukan server. */
async function visitPlanCheckIn(pointId) {
  const pos = await getPosition();
  const res = await api('/api/visit-attendance/check-in', { method: 'POST', body: JSON.stringify({ pointId, latitude: pos ? pos.latitude : null, longitude: pos ? pos.longitude : null }) });
  snack(res.message || (res.success ? t('visit.inOk') : t('visit.inFail')));
  if (res.success) refreshCurrent();
}
async function visitPlanCheckOut(attendanceId) {
  const pos = await getPosition();
  const res = await api('/api/visit-attendance/check-out', { method: 'POST', body: JSON.stringify({ attendanceId, latitude: pos ? pos.latitude : null, longitude: pos ? pos.longitude : null }) });
  snack(res.message || (res.success ? t('visit.outOk') : t('visit.outFail')));
  if (res.success) refreshCurrent();
}


/* ============================== SIMPAN PINJAM / KOPERASI ============================== */
/* Karyawan memantau saldo, pinjaman, dan riwayatnya sendiri, dan bisa
   mengajukan pinjaman baru dari sini (POST /api/savings/loans untuk diri
   sendiri -> antrean approval). Setoran dan penarikan simpanan tetap
   ditangani HR/Finance lewat web /hris, dinyatakan di catatan sheet. */
function svLoanLabel(st) { return st === 'PENDING' ? t('st.submitted') : st === 'APPROVED' ? t('st.approved') : st === 'ACTIVE' ? t('sv.loanActive') : st === 'PAID' ? t('sv.loanPaid') : st === 'REJECTED' ? t('st.rejected') : st; }
function openMySavingsSheet() {
  const acc = M.cache.mySavingsAccount;
  const loans = M.cache.mySavingsLoans || [];
  const txs = M.cache.mySavingsTxs || [];
  const txRows = txs.map(tx => '<div class="fin-row">' + msi(tx.type === 'WITHDRAWAL' ? 'arrow_circle_up' : 'arrow_circle_down', 20) + '<div style="font-size:13.5px;">' + esc((tx.createdAt || '').slice(0, 10)) + ' — ' + esc(tx.type) + ' <strong>' + (tx.type === 'WITHDRAWAL' ? '-' : '') + fmtRp(tx.amount) + '</strong>' + (tx.period ? ' <span class="small muted">' + t('fin.periodOpenSheet') + esc(tx.period) + t('fin.periodClose') + '</span>' : '') + (tx.note ? ' <span class="small muted">— ' + esc(tx.note) + '</span>' : '') + '</div></div>').join('') || '<div class="empty">' + t('sv.noTx') + '</div>';
  const loanRows = loans.map(l => {
    const head = '<strong>' + esc(l.reason || '') + '</strong> — ' + esc(svLoanLabel(l.status));
    const tail = l.status === 'PENDING'
      ? t('fin.reqLine') + fmtRp(l.amountRequested) + t('sv.tenorSuffix', Number(l.tenor || 0))
      : t('fin.sheetApproved') + fmtRp(l.amountApproved) + t('fin.sheetPaid') + fmtRp(l.paidAmount) + ' • <strong>' + t('fin.remainLabel') + fmtRp(l.remaining) + '</strong>';
    return '<div style="padding:6px 0; border-bottom:1px solid var(--outline); font-size:13.5px;">' + head + tail + '</div>';
  }).join('') || '<div class="empty">' + t('sv.noLoan') + '</div>';
  openSheet('<div class="sheet-title">' + t('sv.title') + '</div>'
    + (acc ? '<div class="fin-head"><div><div class="fin-head-label">' + t('sv.balance') + '</div><div class="fin-head-value">' + fmtRp(acc.balance) + '</div><div class="fin-head-sub">' + t('sv.monthly') + fmtRp(acc.monthlyAmount) + '</div></div>' + msi('account_balance_wallet', 30) + '</div>' : '<p class="sheet-sub">' + t('sv.noAccount') + '</p>')
    + '<div style="font-weight:700; margin:12px 0 4px;">' + t('sv.loans') + '</div>' + loanRows
    + '<button class="btn btn-primary btn-block" style="margin-top:12px; min-height:44px;" onclick="openLoanFormSheet()">' + t('sv.applyBtn') + '</button>'
    + '<div style="font-weight:700; margin:12px 0 4px;">' + t('sv.txFull') + '</div>' + txRows
    + '<p class="small muted" style="margin-top:10px;">' + t('sv.note') + '</p>'
    + '<button class="btn btn-outline btn-block" style="margin-top:12px;" onclick="closeSheet()">' + t('common.close') + '</button>');
}
function openLoanFormSheet() {
  openSheet('<div class="sheet-title">' + t('sv.formTitle') + '</div>'
    + '<div class="field"><label for="svAmount">' + t('sv.amountLabel') + '</label><input id="svAmount" type="number" inputmode="numeric" min="1" step="1" placeholder="' + t('sv.amountPh') + '"></div>'
    + '<div class="field"><label for="svTenor">' + t('sv.tenorLabel') + '</label><input id="svTenor" type="number" inputmode="numeric" min="1" max="36" step="1" placeholder="' + t('sv.tenorPh') + '"></div>'
    + '<div class="field"><label for="svReason">' + t('sv.reasonLabel') + '</label><textarea id="svReason" rows="3" maxlength="500" placeholder="' + t('sv.reasonPh') + '"></textarea></div>'
    + '<button class="btn btn-primary btn-block" style="min-height:44px;" onclick="submitLoanRequest(this)">' + t('common.sendReq') + '</button>'
    + '<button class="btn btn-outline btn-block" style="margin-top:8px; min-height:44px;" onclick="openMySavingsSheet()">' + t('common.cancel') + '</button>');
}
async function submitLoanRequest(btn) {
  const amount = Number(document.getElementById('svAmount').value);
  const tenor = Number(document.getElementById('svTenor').value);
  const reason = document.getElementById('svReason').value.trim();
  if (!Number.isFinite(amount) || amount <= 0) { snack(t('sv.errAmount')); return; }
  if (!Number.isInteger(tenor) || tenor < 1 || tenor > 36) { snack(t('sv.errTenor')); return; }
  if (!reason) { snack(t('sv.errReason')); return; }
  if (reason.length > 500) { snack(t('sv.errReasonLong')); return; }
  btn.disabled = true; btn.textContent = t('common.processing');
  const res = await api('/api/savings/loans', { method: 'POST', body: JSON.stringify({ amountRequested: Math.round(amount), tenor, reason }) });
  if (res.success) {
    const fresh = await api('/api/savings/loans/my');
    if (fresh.success) M.cache.mySavingsLoans = fresh.data || [];
    snack(res.message || t('common.success'));
    openMySavingsSheet();
  } else {
    snack(res.message || t('common.sendFail'));
    btn.disabled = false; btn.textContent = t('common.sendReq');
  }
}

/* ============================== BERANDA ============================== */
async function renderHome() {
  const box = $('#tabContent');
  box.innerHTML = '<div class="spinner"></div>';
  const month = new Date().toISOString().slice(0, 7);
  const [aRes, rRes, anRes, sRes, pRes, mRes, oRes, otRes, caRes, svAccRes, svLoanRes, svTxRes, cfFormsRes, cfSubsRes, menuCfgRes] = await Promise.all([
    api('/api/attendance?employeeId=' + encodeURIComponent(M.user.id) + '&month=' + month),
    api('/api/requests?role=' + encodeURIComponent(M.user.role)),
    api('/api/announcements'),
    api('/api/dashboard/stats'),
    api('/api/attendance/my-placement'),
    api('/api/moments'),
    api('/api/onboarding/mine'),
    api('/api/office-times/my'),
    api('/api/cash-advances/my'),
    api('/api/savings/accounts/my'),
    api('/api/savings/loans/my'),
    api('/api/savings/transactions'),
    api('/api/custom-forms'),
    api('/api/custom-form-submissions/my'),
    api('/api/settings/menus')
  ]);
  if (menuCfgRes.success) M.menuConfig = menuCfgRes.data;
  if (otRes.success) M.cache.officeTime = otRes.data || null;
  else if (!M.cache.officeTime) M.cache.officeTime = { loadError: true };
  if (caRes.success) M.cache.myCashAdvances = caRes.data || [];
  if (svAccRes.success) M.cache.mySavingsAccount = svAccRes.data || null;
  if (svLoanRes.success) M.cache.mySavingsLoans = svLoanRes.data || [];
  if (svTxRes.success) M.cache.mySavingsTxs = svTxRes.data || [];
  if (cfFormsRes.success) M.cache.myCustomForms = cfFormsRes.data || [];
  if (cfSubsRes.success) M.cache.myCustomFormSubs = cfSubsRes.data || [];
  else if (!M.cache.myCashAdvances) M.cache.myCashAdvances = [];
  if (pRes.success) M.cache.placement = pRes.data;
  if (aRes.success) M.cache.attendance = aRes.data || [];
  if (rRes.success) M.cache.requests = rRes.data || [];
  if (anRes.success) M.cache.announcements = anRes.data || [];
  if (sRes.success) M.cache.stats = sRes.data;
  const moodRes = await api('/api/mood/today');
  if (moodRes.success) M.cache.myMood = moodRes.data || null;

  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
  const today = M.cache.attendance.find(a => a.date === todayStr);
  const myReqs = M.cache.requests.filter(r => r.employeeId === M.user.id);
  const myTurn = M.cache.requests.filter(r => r.isMyTurnToApprove);
  const latestAnn = M.cache.announcements.slice(0, 2);
  const firstName = String(M.user.name || '').split(' ')[0];
  const hour = Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta', hour: 'numeric', hour12: false }));
  const greetWord = hour < 11 ? t('greet.morning') : hour < 15 ? t('greet.afternoon') : hour < 19 ? t('greet.evening') : t('greet.night');

  const clockBtn = !today
    ? '<button class="btn-clock btn-clock-hero" onclick="openClockSheet(\'IN\')">' + msi('fingerprint', 20, true) + '<span>' + t('clock.in') + '</span></button>'
    : !today.clockOut
      ? '<button class="btn-clock btn-clock-hero" onclick="openClockSheet(\'OUT\')">' + msi('logout', 20) + '<span>' + t('clock.out') + '</span></button>'
      : '<div class="clock-done">' + t('clock.doneA') + esc(today.clockIn) + t('clock.doneB') + esc(today.clockOut) + '</div>';
  const todayGeo = today ? '<span class="geo-chip">' + (today.geoStatus === 'VERIFIED' ? t('geo.verified') + (today.locationName ? ' — ' + esc(today.locationName) : '') : today.geoStatus === 'OUTSIDE_RADIUS' ? t('geo.outside') + (today.locationName ? esc(today.locationName) : t('geo.office')) + t('geo.flagged') : t('geo.unverified')) + '</span>' : '';

  const myOnboarding = (oRes.success && Array.isArray(oRes.data) && oRes.data.length) ? oRes.data[0] : null;
  const ownerLabelM = { HR: t('home.picHR'), SUPERVISOR: t('home.picSup'), EMPLOYEE: t('on.myTask') };
  const onboardingCard = myOnboarding ? `
    <div class="card">
      <div class="card-title">${t('on.title')} — ${esc(myOnboarding.progress || 0)}${t('on.pct')}</div>
      <div style="height:8px; background:var(--outline); border-radius:99px; overflow:hidden; margin-bottom:10px;"><div style="height:100%; width:${esc(myOnboarding.progress || 0)}%; background:${myOnboarding.progress === 100 ? 'var(--success)' : 'var(--primary)'};"></div></div>
      ${(myOnboarding.tasks || []).map(t => t.owner === 'EMPLOYEE'
        ? `<label style="display:flex; gap:9px; align-items:flex-start; padding:7px 0; border-bottom:1px solid var(--outline); cursor:pointer;"><input type="checkbox" ${t.done ? 'checked' : ''} onchange="mobileToggleOnboarding('${myOnboarding.id}', '${t.key}', this.checked)" style="margin-top:2px; width:17px; height:17px;"><span style="flex:1; font-size:13.5px; ${t.done ? 'text-decoration:line-through; color:var(--text-muted);' : ''}">${esc(t.label)}<span class="badge badge-info" style="margin-left:6px;">${t('on.myTask')}</span></span></label>`
        : `<div style="display:flex; gap:9px; align-items:flex-start; padding:7px 0; border-bottom:1px solid var(--outline);"><span style="font-size:14px;">${t.done ? '✅' : '⏳'}</span><span style="flex:1; font-size:13.5px; ${t.done ? 'color:var(--text-muted);' : ''}">${esc(t.label)}<span class="badge" style="margin-left:6px;">${esc(ownerLabelM[t.owner] || t('home.picHR'))}</span></div>`).join('')}
      ${myOnboarding.progress === 100 ? '<div class="small" style="color:var(--success); font-weight:700; margin-top:8px;">' + t('on.done') + '</div>' : ''}
    </div>` : '';

  const statsHtml = M.cache.stats && M.user.role !== 'EMPLOYEE' ? `
    <div class="card">
      <div class="card-title">${t('stats.title')}</div>
      <div class="stat-grid" style="margin-bottom:0;">
        <div class="stat-box"><div class="num">${esc(M.cache.stats.presentToday)}/${esc(M.cache.stats.totalEmployees)}</div><div class="lbl">${t('stats.present')}${esc(M.cache.stats.attendanceRate)}%)</div></div>
        <div class="stat-box"><div class="num">${esc(M.cache.stats.pendingApprovals)}</div><div class="lbl">${t('stats.approveWait')}</div></div>
      </div>
    </div>` : '';

  /* ===== Data turunan untuk tampilan baru (30 Okt 2026, gaya desain WorkPulse) ===== */
  const pl = M.cache.placement;
  const pname = pl ? (pl.mode === 'PLACEMENT' && pl.placement ? pl.placement.name : pl.mode === 'ALL' ? t('home.placeAll') : pl.usingFallbackOffice ? pl.fallbackOfficeName : '') : '';
  const otD = M.cache.officeTime;
  const pat = otD && otD.pattern ? otD.pattern : null;
  const otd = otD && otD.today ? otD.today : null;
  const schedText = otd && otd.start ? esc(otd.start) + ' - ' + esc(otd.end || '') : (pat ? esc(pat.name) : '-');
  const radiusM = pl && pl.mode === 'PLACEMENT' && pl.placement ? pl.placement.radiusM : (pl && pl.usingFallbackOffice && pl.fallbackOffice ? pl.fallbackOffice.radiusM : null);
  const statusPill = !today
    ? '<span class="pill2 pill2-coral">' + t('v2.pillNotIn') + '</span>'
    : !today.clockOut
      ? '<span class="pill2 pill2-teal">' + t('v2.pillIn') + '</span>'
      : '<span class="pill2 pill2-blue">' + t('v2.pillDone') + '</span>';
  const presentCount = M.cache.attendance.filter(a => a.clockIn).length;
  const daysElapsed = Math.max(1, Number(todayStr.slice(8, 10)));
  const presentPct = Math.min(100, Math.round(presentCount / daysElapsed * 100));
  const caActive = (M.cache.myCashAdvances || []).filter(a => !['SETTLED', 'REJECTED'].includes(a.status));
  const caOutstanding = caActive.reduce((s, a) => s + Number(a.outstanding || 0), 0);
  const recentAtt = [...M.cache.attendance].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 2);
  const durText = (ci, co) => {
    if (!ci || !co) return '';
    const p1 = String(ci).slice(0, 5).split(':'), p2 = String(co).slice(0, 5).split(':');
    let mins = (Number(p2[0]) * 60 + Number(p2[1] || 0)) - (Number(p1[0]) * 60 + Number(p1[1] || 0));
    if (!(mins > 0)) return '';
    const h = Math.floor(mins / 60), m = mins % 60;
    return curLang() === 'en' ? h + 'h ' + m + 'm' : curLang() === 'zh' ? h + ' 小时 ' + m + ' 分' : h + ' j ' + m + ' m';
  };
  const heroTitle = !today ? t('v2.arrivedQ') : !today.clockOut ? t('v2.heroIn') : t('v2.heroDone');
  const clockLabel = pname ? t('clock.label') + ' • ' + pname.toUpperCase() : t('clock.label');

  /* Menu cepat semua ikon: data Pola Shift, Kasbon, Simpan Pinjam, dan Form
     Saya tampil di sheet saat ikon diketuk (permintaan user 30 Okt 2026,
     menggantikan 4 kartu lipat agar Beranda pendek dan konsisten).
     Ikon yang menu web-nya disembunyikan/dinonaktifkan dari Kelola Menu &
     Tools ikut hilang dari grid ini (pemetaan menu di kolom menu). */
  const quickItems = [
    { menu: 'requests', fn: "openRequestForm('CUTI_TAHUNAN')", icon: 'beach_access', label: t('act.leave') },
    { menu: 'requests', fn: "openRequestForm('SAKIT')", icon: 'medical_services', label: t('act.sick') },
    { menu: 'leaveCalendar', fn: 'openTeamCalendar()', icon: 'calendar_month', label: t('act.teamCal') },
    { menu: 'ga-reimb', fn: "openRequestForm('REIMBURSEMENT')", icon: 'receipt_long', label: t('act.reimb') },
    { menu: 'requests', fn: 'openOvertimeSheet()', icon: 'more_time', label: t('act.overtime') },
    { menu: 'mySlip', fn: 'openPayslip()', icon: 'payments', label: t('act.payslip') },
    { menu: 'kpi', fn: 'openKpi()', icon: 'fact_check', label: t('act.kpi') },
    { menu: 'letters', fn: 'openLetters()', icon: 'event_note', label: t('act.letters') },
    { menu: null, fn: 'openHolidays()', icon: 'date_range', label: t('act.holidays') },
    { menu: 'officeTimes', fn: 'openMyOfficeTimeSheet()', icon: 'schedule', label: t('act.shift') },
    { menu: 'cashAdvances', fn: 'openMyCashAdvanceListSheet()', icon: 'paid', label: t('act.cash') },
    { menu: 'savings', fn: 'openMySavingsSheet()', icon: 'account_balance_wallet', label: t('act.savings') },
    { menu: 'customForms', fn: 'openMyFormsSheet()', icon: 'post_add', label: t('act.forms') },
    { menu: 'assets', fn: 'openAssetScanSheet()', icon: 'qr_code_scanner', label: t('act.scan') }
  ].filter(it => mMenuShown(it.menu));
  /* Grid Beranda dibatasi 8 petak: 7 menu pertama + petak "Lainnya" yang
     membuka sheet Semua Menu (perilaku sama seperti aplikasi Flutter
     v2.0.5, permintaan user 31 Okt 2026). Hitungan sesudah saringan
     visibilitas di atas; bila menu terlihat <= 8, semua tampil tanpa
     petak Lainnya. Daftar lengkap disimpan untuk sheet. */
  M.homeQuickItems = quickItems;
  const quickGrid = quickItems.length > 8 ? quickItems.slice(0, 7) : quickItems;
  box.innerHTML = `
    <div class="v2-greet">
      <div class="v2-greet-date">${esc(fmtFullDate(new Date()))}${pat ? ' • <b>' + esc(pat.name) + '</b>' : ''}</div>
      <div class="v2-greet-row">
        <h2>${greetWord}, ${esc(firstName)}</h2>
        <button type="button" class="v2-mood" onclick="openMoodSheet()" aria-label="Check-in mood harian">${msi(moodIcon(M.cache.myMood), 22)}</button>
      </div>
      <span class="pill2 pill2-blue">${msi('badge', 14, true)} ${esc(M.user.roleTitle || M.user.role)}${M.user.department ? ' • ' + esc(M.user.department) : ''}</span>
    </div>

    <div class="card v2-shiftcard">
      <div class="v2-row">
        ${msi('calendar_today', 18)}
        <b style="font-size:13.5px;">${t('v2.shiftToday')}</b>
        <span style="margin-left:auto;">${statusPill}</span>
      </div>
      <div class="v2-shiftmid">
        <div><div class="v2-lbl">${t('v2.now')}</div><div class="v2-bigclock" id="liveClock">--:--:--</div><div class="v2-lbl" id="liveDate"></div></div>
        <div style="text-align:right;"><div class="v2-lbl">${t('v2.sched')}</div><b style="font-size:15px;">${schedText}</b></div>
      </div>
      <div class="v2-row" style="margin-top:10px;">
        ${msi('location_on', 15)}
        <span class="small muted">${pname ? esc(pname) : t('clock.label')}</span>
        ${pat && pat.lateToleranceMinutes != null ? '<span class="small" style="margin-left:auto;">' + t('v2.tolerance', pat.lateToleranceMinutes) + '</span>' : ''}
      </div>
    </div>

    <div class="clock-card">
      <div class="v2-row">
        <span style="font-size:11px; font-weight:800; letter-spacing:.12em; opacity:.85;">${esc(clockLabel)}</span>
        ${radiusM != null ? '<span class="pill2 pill2-teal" style="margin-left:auto; background:rgba(255,255,255,.18); color:#fff;">' + t('v2.radiusChip', radiusM) + '</span>' : ''}
      </div>
      <div style="font-size:19px; font-weight:800; margin:8px 0 10px;">${heroTitle}</div>
      <div class="v2-heroinfo">
        ${msi('location_on', 18)}
        <div style="flex:1; min-width:0;">${t('v2.detectedAt')} <strong>${pname ? esc(pname) : t('clock.label')}</strong>
          <div style="font-size:12.5px; opacity:.92; margin-top:2px;">${t('home.statusLabel')}<strong>${today ? (today.clockOut ? t('clock.outDone') + esc(today.clockOut) + ')' : t('clock.working') + esc(today.clockIn)) : t('clock.notIn')}</strong></div>
        </div>
      </div>
      ${(() => { const line = otTodayLine(); return line ? '<div style="font-size:12.5px; margin-top:9px; opacity:.95;">' + line + '</div>' : ''; })()}
      ${todayGeo}
      ${clockBtn}
      <div id="queueChip" class="geo-chip" style="display:none; margin-top:8px;"></div>
    </div>

    <div class="v2-sec">${t('v2.quotaTitle')}</div>
    <div class="v2-quota">
      <div class="v2-qcard">
        <div class="v2-qic" style="background:var(--primary-container); color:var(--primary);">${msi('beach_access', 17, true)}</div>
        <div class="v2-qlbl">${t('act.leave')}</div>
        <div class="v2-qval">${esc(M.user.leaveBalance ?? '-')} <small>${t('prof.days')}</small></div>
        <div class="small muted" style="margin-top:3px;">${(M.user.leaveDebt || 0) > 0 ? t('prof.leaveDebt') + ': ' + esc(M.user.leaveDebt) + ' ' + t('prof.days') : t('v2.leaveYear', todayStr.slice(0, 4))}</div>
      </div>
      <div class="v2-qcard">
        <div class="v2-qic" style="background:#d1fae5; color:var(--success);">${msi('calendar_month', 17, true)}</div>
        <div class="v2-qlbl">${t('v2.presentMonth')}</div>
        <div class="v2-qval">${presentCount} <small>${t('prof.days')}</small></div>
        <div class="v2-bar"><i style="width:${presentPct}%; background:var(--success);"></i></div>
      </div>
      <div class="v2-qcard">
        <div class="v2-qic" style="background:#fee2e2; color:var(--danger);">${msi('payments', 17, true)}</div>
        <div class="v2-qlbl">${t('v2.caActive')}</div>
        <div class="v2-qval" style="font-size:14.5px;">${fmtRp(caOutstanding)}</div>
        <div class="small muted" style="margin-top:3px;">${caActive.length ? t('v2.activeCount', caActive.length) : t('v2.caNone')}</div>
      </div>
    </div>

    <div class="v2-sec">${t('v2.menuTitle')}<span class="v2-sec-note">${t('v2.services', quickItems.length)}</span></div>
    <div class="action-grid">
      ${quickGrid.map(it => `<div class="action-item" onclick="${it.fn}"><div class="action-ico">${msi(it.icon, 22)}</div><span>${it.label}</span></div>`).join('')}
      ${quickItems.length > 8 ? `<div class="action-item" onclick="openAllMenusSheet()"><div class="action-ico">${msi('grid_view', 22)}</div><span>${t('act.more')}</span></div>` : ''}
    </div>

    ${recentAtt.length ? `
    <div class="v2-sec">${t('v2.recentAtt')}<a class="v2-sec-link" onclick="setTab('attendance')">${t('v2.seeAll')}</a></div>
    <div class="card" style="padding-top:6px; padding-bottom:8px;">
      ${recentAtt.map(a => `
        <div class="v2-actrow">
          <span class="v2-act-ic">${msi('check_circle', 18, true)}</span>
          <div style="flex:1; min-width:0;">
            <div style="font-weight:700; font-size:13.5px;">${fmtDate(a.date)}</div>
            <div class="small muted">${esc(String(a.clockIn || '-').slice(0, 5))} ${t('att.inLabel').trim()} • ${esc(String(a.clockOut || '-').slice(0, 5))} ${t('att.outLabel').replace('•', '').trim()}</div>
          </div>
          ${a.clockIn && a.clockOut ? '<span class="small muted">' + durText(a.clockIn, a.clockOut) + '</span>' : ''}
        </div>`).join('')}
    </div>` : ''}

    ${onboardingCard}

    ${myTurn.length ? `
    <div class="card" style="border-color:#fcd34d; background:#fffbeb;">
      <div class="card-title">${msi('assignment', 18)} ${t('home.waitTitle', myTurn.length)}</div>
      ${myTurn.slice(0, 3).map(r => `
        <div class="list-row" onclick="openRequestDetail('${esc(r.id)}')" style="cursor:pointer;">
          <div style="flex:1; min-width:0;">
            <div style="font-weight:700; font-size:13.5px;">${esc(r.title)}</div>
            <div class="small muted">${esc(r.employeeName)} • ${esc(reqTypeText(r))}</div>
          </div>
          ${statusBadge(r.overallStatus)}
        </div>`).join('')}
      <button class="btn btn-tonal btn-block" style="margin-top:10px;" onclick="setTab('approvals')">${t('home.openQueue')}</button>
    </div>` : ''}

    ${statsHtml}

    <div class="card">
      <div class="card-title">${msi('assignment', 18)} ${t('home.lastReq')}</div>
      ${myReqs.length ? myReqs.slice(0, 3).map(r => `
        <div class="list-row" onclick="openRequestDetail('${esc(r.id)}')" style="cursor:pointer;">
          <div style="flex:1; min-width:0;">
            <div style="font-weight:700; font-size:13.5px;">${esc(r.title)}</div>
            <div class="small muted">${esc(reqTypeText(r))} • ${t('appr.stage')}${esc(r.currentLevel)}/${esc(r.maxLevel)}</div>
          </div>
          ${statusBadge(r.overallStatus)}
        </div>`).join('') : '<div class="empty">' + t('home.noReq') + '</div>'}
    </div>

    ${(mRes.success && ((mRes.data.birthdays || []).length || (mRes.data.anniversaries || []).length)) ? `
    <div class="card" style="border-left:4px solid #ec4899;">
      <div class="card-title">${t('home.moments')}</div>
      ${(mRes.data.birthdays || []).map(b => `
        <div class="list-row"><div class="avatar">${b.avatar ? '<img src="' + esc(b.avatar) + '" alt="" onerror="this.remove()">' : esc(initials(b.name))}</div>
        <div style="flex:1;"><div style="font-weight:700; font-size:13.5px;">${esc(b.name)}</div><div class="small muted">${t('home.bday')}</div></div></div>`).join('')}
      ${(mRes.data.anniversaries || []).map(b => `
        <div class="list-row"><div class="avatar">${b.avatar ? '<img src="' + esc(b.avatar) + '" alt="" onerror="this.remove()">' : esc(initials(b.name))}</div>
        <div style="flex:1;"><div style="font-weight:700; font-size:13.5px;">${esc(b.name)}</div><div class="small muted">${t('home.anniv', b.years)}</div></div></div>`).join('')}
    </div>` : ''}

    <div class="v2-news" onclick="openNotifications()">
      <span class="v2-news-ic">${msi('campaign', 21, true)}</span>
      <div style="flex:1; min-width:0;">
        <div class="v2-row" style="gap:6px;"><span class="pill2 pill2-blue">${t('ann.latest')}</span></div>
        ${latestAnn.length ? `
          <div style="font-weight:700; font-size:13.5px; margin-top:5px;">${esc(latestAnn[0].title)}</div>
          <div class="small muted" style="line-height:1.5;">${esc(String(latestAnn[0].content || '').slice(0, 110))}…</div>
          ${latestAnn[1] ? '<div style="font-weight:700; font-size:13px; margin-top:9px; padding-top:9px; border-top:1px solid var(--outline);">' + esc(latestAnn[1].title) + '</div><div class="small muted" style="line-height:1.5;">' + esc(String(latestAnn[1].content || '').slice(0, 110)) + '…</div>' : ''}`
        : '<div class="small muted" style="margin-top:5px;">' + t('ann.none') + '</div>'}
      </div>
      ${msi('chevron_right', 19)}
    </div>`;
  updateQueueChip();
  syncOfflineClock();
  startClock();
}
/* ============================== POLA SHIFT SAYA (Office Time) ==============
   Tampilan baca-saja untuk karyawan di Android. Pola dibuat/diubah/ditugaskan
   HANYA dari web /hris oleh HR/SUPERADMIN; Android hanya membaca endpoint
   /api/office-times/my yang sudah ada. Karyawan tanpa pola melihat pesan
   "belum ditugaskan", bukan layar kosong atau error. */
const OT_DAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
function otDayLabel(d) { return t('ot.day.' + d); }
function otAddMinutes(hhmm, mins) {
  const parts = String(hhmm || '').split(':').map(Number);
  if (parts.length !== 2 || parts.some(isNaN)) return hhmm;
  const total = parts[0] * 60 + parts[1] + (Number(mins) || 0);
  const h = String(Math.floor(total / 60) % 24).padStart(2, '0');
  const m = String(total % 60).padStart(2, '0');
  return h + ':' + m;
}
async function loadMyOfficeTime() {
  try {
    const res = await api('/api/office-times/my');
    if (res && res.success) M.cache.officeTime = res.data || null;
    else M.cache.officeTime = { loadError: true };
  } catch (_) { M.cache.officeTime = { loadError: true }; }
  return M.cache.officeTime;
}
function otTodayLine() {
  const d = M.cache.officeTime;
  if (!d || d.loadError || !d.pattern) return '';
  const p = d.pattern;
  const td = d.today;
  if (!p.active) return t('ot.patternWord') + ' <strong>' + esc(p.name) + '</strong>' + t('ot.inactiveLine');
  if (td && td.start) return t('ot.patternWord') + ' <strong>' + esc(p.name) + '</strong>' + t('ot.inAt') + '<strong>' + esc(td.start) + '</strong>' + t('ot.tolerance') + esc(p.lateToleranceMinutes) + t('ot.toleranceMin') + esc(otAddMinutes(td.start, p.lateToleranceMinutes)) + t('ot.closeParen');
  return t('ot.patternWord') + ' <strong>' + esc(p.name) + '</strong>' + t('ot.dayOff');
}
let otWeekOffset = 0;
async function openMyOfficeTimeSheet() {
  openSheet('<div class="spinner"></div>');
  await loadMyOfficeTime();
  const d = M.cache.officeTime;
  if (d && d.loadError) {
    openSheet('<div class="sheet-title">' + t('ot.title') + '</div><p class="sheet-sub">' + t('ot.sheetFail') + '</p><button class="btn btn-outline btn-block" onclick="closeSheet()">' + t('common.close') + '</button>');
    return;
  }
  if (!d || !d.pattern) {
    openSheet('<div class="sheet-title">' + t('ot.title') + '</div><p class="sheet-sub">' + t('ot.none') + '</p><button class="btn btn-outline btn-block" onclick="closeSheet()">' + t('common.close') + '</button>');
    return;
  }
  const p = d.pattern;
  otWeekOffset = 0;
  const td = d.today;
  const heroBig = td && td.start ? esc(td.start) + ' – ' + esc(td.end || '') : t('ot.weekOff');
  openSheet('<div class="sheet-title">' + t('ot.title') + ' — ' + esc(p.name) + '</div>'
    + '<div class="fin-head" style="margin-top:10px;"><div><div class="fin-head-label">' + esc(fmtFullDate(new Date())) + '</div><div class="fin-head-value">' + heroBig + '</div><div class="fin-head-sub">' + otTodayLine() + '</div></div>' + msi('wb_sunny', 30) + '</div>'
    + '<div class="ot-week-nav"><button type="button" class="icon-btn" onclick="otWeekNav(-1)" aria-label="Minggu sebelumnya">' + msi('chevron_left', 22) + '</button><div class="ot-week-range" id="otWeekRange"></div><button type="button" class="icon-btn" onclick="otWeekNav(1)" aria-label="Minggu berikutnya">' + msi('chevron_right', 22) + '</button></div>'
    + '<div id="otWeekBox"></div>'
    + '<div style="font-weight:700; font-size:14px; margin:18px 0 4px;">' + t('swp.title') + '</div>'
    + '<div id="swapBox"><div class="spinner"></div></div>'
    + '<p class="auth-note" style="margin-top:10px;"><span class="material-symbols-outlined" style="font-size:16px;">info</span><span>' + t('swp.note') + '</span></p>'
    + '<button class="btn btn-outline btn-block" style="margin-top:12px;" onclick="closeSheet()">' + t('common.close') + '</button>');
  otRenderWeek();
  loadSwaps();
}
function otIsoOf(dt) {
  const pad = n => String(n).padStart(2, '0');
  return dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate());
}
function otWeekNav(dir) { otWeekOffset += dir; otRenderWeek(); }
function otRenderWeek() {
  const box = document.getElementById('otWeekBox');
  if (!box) return;
  const d = M.cache.officeTime;
  if (!d || !d.pattern) return;
  const sched = (d.pattern && d.pattern.schedule) || {};
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
  const base = new Date(todayStr + 'T12:00:00');
  const monday = new Date(base);
  monday.setDate(base.getDate() - ((base.getDay() + 6) % 7) + otWeekOffset * 7);
  const days = Array.from({ length: 7 }, (_, i) => { const dt = new Date(monday); dt.setDate(monday.getDate() + i); return dt; });
  const rangeEl = document.getElementById('otWeekRange');
  if (rangeEl) rangeEl.textContent = fmtDate(otIsoOf(days[0])) + ' – ' + fmtDate(otIsoOf(days[6]));
  const cells = days.map((dt, i) => {
    const e = sched[OT_DAY_ORDER[i]];
    const isToday = otIsoOf(dt) === todayStr;
    const off = !(e && e.start);
    return '<div class="week-cell' + (isToday ? ' today' : '') + (off ? ' off' : '') + '"><span class="week-dow">' + esc(t('ot.day.' + OT_DAY_ORDER[i]).slice(0, 3)) + '</span><span class="week-num">' + dt.getDate() + '</span><span class="week-shift">' + (off ? t('ot.weekOff') : esc(e.start)) + '</span></div>';
  }).join('');
  const rows = days.map((dt, i) => {
    const e = sched[OT_DAY_ORDER[i]];
    const isToday = otIsoOf(dt) === todayStr;
    return '<div class="list-row"><div style="flex:1; font-size:13.5px;">' + esc(otDayLabel(OT_DAY_ORDER[i])) + ' • ' + fmtDate(otIsoOf(dt)) + (isToday ? ' <span class="badge badge-info">' + t('ot.todayBadge') + '</span>' : '') + '</div>'
      + '<div style="font-size:13.5px; font-weight:700;">' + (e && e.start ? esc(e.start) + ' – ' + esc(e.end) : t('ot.weekOff')) + '</div></div>';
  }).join('');
  box.innerHTML = '<div class="week-strip">' + cells + '</div>' + rows;
}
async function loadSwaps() {
  const box = document.getElementById('swapBox');
  if (!box) return;
  const res = await api('/api/shift-swaps');
  const rows = res.success ? (res.data || []) : [];
  if (!rows.length) { box.innerHTML = '<div class="empty">' + t('swp.empty') + '</div>'; return; }
  const canDecide = s => s.status === 'PENDING' && (isHRUser() || ((M.user.role === 'SPV' || M.user.role === 'MANAGER') && s.department === (M.user.department || '')));
  box.innerHTML = rows.map(s => `
    <div class="fin-row">
      ${msi('swap_horiz', 20)}
      <div style="flex:1; min-width:0;">
        <div style="font-weight:700; font-size:13.5px;">${esc(s.requesterName)} ⇄ ${esc(s.partnerName)}</div>
        <div class="small muted">${fmtDate(s.date)}${s.department ? ' • ' + esc(s.department) : ''}</div>
      </div>
      ${statusPill2(s.status)}
    </div>
    ${canDecide(s) ? `<div style="display:flex; gap:8px; margin:6px 0 10px;">
      <button class="btn btn-primary" style="flex:1; padding:9px;" onclick="decideSwap('${esc(s.id)}', 'APPROVE')">${t('appr.approve')}</button>
      <button class="btn btn-danger-outline" style="flex:1; padding:9px;" onclick="decideSwap('${esc(s.id)}', 'REJECT')">${t('appr.reject')}</button>
    </div>` : ''}`).join('');
}
async function decideSwap(id, decision) {
  const res = await api('/api/shift-swaps/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ decision }) });
  snack(res.message || (res.success ? t('appr.decDone') : t('appr.decFail')));
  if (res.success) { loadSwaps(); loadMyOfficeTime(); }
}

/* ============================== CASH ADVANCE / KASBON ============================== */
/* Karyawan memantau kasbonnya sendiri dan bisa mengajukan kasbon baru
   dari sini (POST /api/cash-advances untuk diri sendiri -> antrean
   approval). Pencairan dan settlement tetap dilakukan HR/Finance lewat
   web /hris. */
function caLabel(st) { return st === 'PENDING' ? t('st.submitted') : st === 'APPROVED' ? t('st.approved') : st === 'PARTIAL' ? t('ca.partial') : st === 'SETTLED' ? t('ca.settled') : st === 'REJECTED' ? t('st.rejected') : st; }

/* Sheet "Semua Menu": daftar lengkap menu cepat Beranda (semua menu yang
   terlihat sesudah saringan Kelola Menu & Tools, disimpan renderHome ke
   M.homeQuickItems). Mengetuk item menutup sheet dulu, lalu menjalankan
   aksi yang sama persis seperti petak di grid Beranda. */
function openAllMenusSheet() {
  const items = M.homeQuickItems || [];
  const tiles = items.map(it => '<div class="action-item" onclick="closeSheet(); ' + it.fn + '"><div class="action-ico">' + msi(it.icon, 22) + '</div><span>' + it.label + '</span></div>').join('');
  openSheet('<div class="sheet-title">' + t('act.allMenu') + '</div>'
    + '<div class="action-grid" style="margin-bottom:4px;">' + tiles + '</div>'
    + '<button class="btn btn-outline btn-block" style="margin-top:12px;" onclick="closeSheet()">' + t('common.close') + '</button>');
}

function openMyFormsSheet() {
  const forms = M.cache.myCustomForms || [];
  const subs = M.cache.myCustomFormSubs || [];
  const rows = forms.map(f => {
    const sub = subs.find(x => x.formId === f.id);
    const st = sub ? (sub.status === 'PENDING' ? t('cf.pending') : sub.status === 'APPROVED' ? t('cf.approved') : t('cf.rejected')) : t('cf.unfilled');
    return '<div class="fin-row">' + msi('post_add', 20) + '<div style="flex:1; min-width:0;"><div style="font-weight:700; font-size:13.5px;">' + esc(f.title || '') + '</div></div><span class="badge">' + esc(st) + '</span></div>';
  }).join('') || '<div class="empty">' + t('cf.empty') + '</div>';
  openSheet('<div class="sheet-title">' + t('cf.title') + '</div>' + rows
    + '<p class="small muted" style="margin-top:10px;">' + t('cf.note') + '</p>'
    + '<button class="btn btn-outline btn-block" style="margin-top:12px;" onclick="closeSheet()">' + t('common.close') + '</button>');
}

function openMyCashAdvanceListSheet() {
  const list = M.cache.myCashAdvances || [];
  const active = list.filter(a => !['SETTLED', 'REJECTED'].includes(a.status));
  const outstanding = active.reduce((sum, a) => sum + Number(a.outstanding || 0), 0);
  const rows = list.map(a => '<div class="fin-row" style="cursor:pointer;" onclick="openMyCashAdvanceSheet(\'' + a.id + '\')">'
    + msi('paid', 20)
    + '<div style="flex:1; min-width:0;"><div style="font-weight:700; font-size:13.5px;">' + esc(a.reason || '') + '</div>'
    + '<div class="small muted" style="margin-top:3px;">' + t('fin.reqLine') + fmtRp(a.amountRequested) + t('fin.disbMid') + fmtRp(a.disbursed) + ' \u2022 <strong>' + t('fin.remainLabel') + fmtRp(a.outstanding) + '</strong></div></div>'
    + '<span class="badge">' + esc(caLabel(a.status)) + '</span></div>').join('') || '<div class="empty">' + t('ca.empty') + '</div>';
  openSheet('<div class="sheet-title">' + t('ca.title') + '</div>'
    + '<div class="fin-head"><div><div class="fin-head-label">' + t('fin.outstanding') + '</div><div class="fin-head-value">' + fmtRp(outstanding) + '</div><div class="fin-head-sub">' + (active.length ? t('v2.activeCount', active.length) : t('v2.caNone')) + '</div></div>' + msi('paid', 30) + '</div>'
    + rows
    + '<button class="btn btn-primary btn-block" style="margin-top:12px; min-height:44px;" onclick="openCashAdvanceFormSheet()">' + t('ca.applyBtn') + '</button>'
    + '<p class="small muted" style="margin-top:10px;">' + t('ca.note') + '</p>'
    + '<button class="btn btn-outline btn-block" style="margin-top:12px;" onclick="closeSheet()">' + t('common.close') + '</button>');
}
function openCashAdvanceFormSheet() {
  openSheet('<div class="sheet-title">' + t('ca.formTitle') + '</div>'
    + '<div class="field"><label for="caAmount">' + t('ca.amountLabel') + '</label><input id="caAmount" type="number" inputmode="numeric" min="1" step="1" placeholder="' + t('ca.amountPh') + '"></div>'
    + '<div class="field"><label for="caReason">' + t('ca.reasonLabel') + '</label><textarea id="caReason" rows="3" maxlength="500" placeholder="' + t('ca.reasonPh') + '"></textarea></div>'
    + '<button class="btn btn-primary btn-block" style="min-height:44px;" onclick="submitCashAdvanceRequest(this)">' + t('common.sendReq') + '</button>'
    + '<button class="btn btn-outline btn-block" style="margin-top:8px; min-height:44px;" onclick="openMyCashAdvanceListSheet()">' + t('common.cancel') + '</button>');
}
async function submitCashAdvanceRequest(btn) {
  const amount = Number(document.getElementById('caAmount').value);
  const reason = document.getElementById('caReason').value.trim();
  if (!Number.isFinite(amount) || amount <= 0) { snack(t('ca.errAmount')); return; }
  if (!reason) { snack(t('ca.errReason')); return; }
  if (reason.length > 500) { snack(t('ca.errReasonLong')); return; }
  btn.disabled = true; btn.textContent = t('common.processing');
  const res = await api('/api/cash-advances', { method: 'POST', body: JSON.stringify({ amountRequested: Math.round(amount), reason }) });
  if (res.success) {
    const fresh = await api('/api/cash-advances/my');
    if (fresh.success) M.cache.myCashAdvances = fresh.data || [];
    snack(res.message || t('common.success'));
    openMyCashAdvanceListSheet();
  } else {
    snack(res.message || t('common.sendFail'));
    btn.disabled = false; btn.textContent = t('common.sendReq');
  }
}
async function openMyCashAdvanceSheet(id) {
  openSheet('<div class="spinner"></div>');
  const res = await api('/api/cash-advances/' + encodeURIComponent(id));
  if (!res.success) { openSheet('<div class="sheet-title">' + t('ca.title') + '</div><p class="sheet-sub">' + t('ca.detailFail') + '</p><button class="btn btn-outline btn-block" onclick="closeSheet()">' + t('common.close') + '</button>'); return; }
  const d = res.data;
  const payRows = (d.payments || []).map(p => '<div class="fin-row">' + msi(p.type === 'DISBURSEMENT' ? 'arrow_circle_down' : 'arrow_circle_up', 20) + '<div style="font-size:13.5px;"><strong>' + (p.type === 'DISBURSEMENT' ? t('ca.payDisb') : t('ca.payReturn')) + '</strong> — ' + fmtRp(p.amount) + ' <span class="small muted">(' + esc(p.paymentDate || (p.createdAt || '').slice(0, 10)) + (p.note ? ' • ' + esc(p.note) : '') + ')</span></div></div>').join('') || '<div class="empty">' + t('ca.noPay') + '</div>';
  const dedRows = (d.deductions || []).map(x => '<div style="padding:6px 0; border-bottom:1px solid var(--outline); font-size:13.5px;">' + t('ca.dedPeriod') + esc(x.period) + ' — ' + fmtRp(x.amount) + ' <span class="small muted">(' + (x.status === 'APPLIED' ? t('ca.dedApplied') : t('ca.dedPending')) + ')</span></div>').join('') || '<div class="empty">' + t('ca.noDed') + '</div>';
  const setRows = (d.settlements || []).map(s => '<div style="padding:6px 0; border-bottom:1px solid var(--outline); font-size:13.5px;">' + t('ca.setProof') + fmtRp(s.expenseAmount) + t('ca.setReturn') + fmtRp(s.returnedAmount) + t('ca.setDed') + fmtRp(s.payrollDeductionAmount) + (s.payrollPeriod ? t('fin.periodOpen') + esc(s.payrollPeriod) + t('fin.periodClose') : '') + (s.expenseNote ? ' <span class="small muted">— ' + esc(s.expenseNote) + '</span>' : '') + '</div>').join('') || '<div class="empty">' + t('ca.noSet') + '</div>';
  openSheet('<div class="sheet-title">' + t('ca.sheetTitlePrefix') + esc(d.reason || '') + '</div>'
    + '<p class="sheet-sub">' + t('ca.statusLabel') + '<strong>' + esc(caLabel(d.status)) + '</strong>' + t('ca.approvalLabel') + esc(d.approvalStatus || '') + '</p>'
    + '<div class="fin-head"><div><div class="fin-head-label">' + t('fin.outstanding') + '</div><div class="fin-head-value">' + fmtRp(d.outstanding) + '</div></div><span class="badge badge-info">' + esc(caLabel(d.status)) + '</span></div>'
    + '<div style="font-size:14px; line-height:1.7;">' + t('fin.reqLine') + fmtRp(d.amountRequested) + '<br>' + t('fin.approvedPrefix') + fmtRp(d.amountApproved) + '<br>' + t('fin.disbLine') + fmtRp(d.disbursed) + '<br>' + t('ca.proofLine') + fmtRp(d.settled) + '<br>' + t('ca.returnedLine') + fmtRp(d.returned) + '<br><strong>' + t('fin.remainLabel') + fmtRp(d.outstanding) + '</strong></div>'
    + '<div class="sheet-title" style="margin-top:14px;">' + t('ca.payTitle') + '</div>' + payRows
    + '<div class="sheet-title" style="margin-top:14px;">' + t('ca.setTitle') + '</div>' + setRows
    + '<div class="sheet-title" style="margin-top:14px;">' + t('ca.dedTitle') + '</div>' + dedRows
    + '<button class="btn btn-outline btn-block" style="margin-top:12px;" onclick="closeSheet()">' + t('common.close') + '</button>');
}

/* ============================== APPROVAL ============================== */
let approvalSeg = 'queue';
let approvalFilter = 'all';
function statusPill2(st) {
  const map = { APPROVED: ['check_circle', 'badge-approved'], REJECTED: ['cancel', 'badge-rejected'], PENDING: ['timelapse', 'badge-pending'] };
  const m = map[st] || ['info', 'badge-neutral'];
  const lbl = st === 'APPROVED' ? t('st.approved') : st === 'REJECTED' ? t('st.rejected') : st === 'PENDING' ? t('st.pending') : st;
  return '<span class="badge ' + m[1] + ' pill-ico">' + msi(m[0], 13) + '<span>' + esc(lbl) + '</span></span>';
}
function reqTypeIcon(r) {
  if (r.type === 'LEAVE') return 'beach_access';
  if (r.type === 'PERMISSION') return r.subType === 'SAKIT' ? 'medical_services' : 'event_note';
  if (r.type === 'OVERTIME') return 'more_time';
  if (r.type === 'REIMBURSEMENT') return 'receipt_long';
  return 'assignment';
}
function reqFilterGroup(r) {
  if (r.type === 'LEAVE' || r.type === 'PERMISSION') return 'leave';
  if (r.type === 'REIMBURSEMENT') return 'reimb';
  if (r.type === 'OVERTIME') return 'ot';
  return 'other';
}
function renderApprovals() {
  const box = $('#tabContent');
  box.innerHTML = `
    <div class="seg">
      <button id="segQueue" class="${approvalSeg === 'queue' ? 'on' : ''}" onclick="approvalSeg='queue'; renderApprovals();">${t('appr.queue')}</button>
      <button id="segMine" class="${approvalSeg === 'mine' ? 'on' : ''}" onclick="approvalSeg='mine'; renderApprovals();">${t('appr.mine')}</button>
    </div>
    <div id="approvalSummary"></div>
    <div id="approvalFilters"></div>
    <div id="approvalList"><div class="spinner"></div></div>`;
  loadApprovals();
}
async function loadApprovals() {
  const res = await api('/api/requests?role=' + encodeURIComponent(M.user.role));
  const listEl = $('#approvalList');
  if (!listEl) return;
  if (!res.success) { listEl.innerHTML = '<div class="empty">' + t('common.loadFailReq') + '</div>'; return; }
  M.cache.requests = res.data || [];
  const queueRows = M.cache.requests.filter(r => r.isMyTurnToApprove);
  const mineRows = M.cache.requests.filter(r => r.employeeId === M.user.id);
  const minePending = mineRows.filter(r => r.overallStatus === 'PENDING').length;
  const sumEl = $('#approvalSummary');
  if (sumEl) {
    sumEl.innerHTML = '<div class="sum-strip">'
      + '<div class="sum-chip">' + msi('timelapse', 18) + '<div><strong>' + queueRows.length + '</strong><span>' + t('appr.sumQueue') + '</span></div></div>'
      + '<div class="sum-chip">' + msi('assignment', 18) + '<div><strong>' + mineRows.length + '</strong><span>' + t('appr.sumMine') + '</span></div></div>'
      + '<div class="sum-chip">' + msi('hourglass_top', 18) + '<div><strong>' + minePending + '</strong><span>' + t('appr.sumPending') + '</span></div></div>'
      + '</div>';
  }
  const baseRows = approvalSeg === 'queue' ? queueRows : mineRows;
  const counts = { all: baseRows.length, leave: 0, reimb: 0, ot: 0 };
  baseRows.forEach(r => { const g = reqFilterGroup(r); if (counts[g] !== undefined) counts[g] += 1; });
  const fEl = $('#approvalFilters');
  if (fEl) {
    const chip = (v, lbl) => '<button type="button" class="fchip' + (approvalFilter === v ? ' on' : '') + '" onclick="approvalFilter=\'' + v + '\'; loadApprovals();">' + lbl + ' (' + counts[v] + ')</button>';
    fEl.innerHTML = '<div class="fchip-row">' + chip('all', t('appr.fAll')) + chip('leave', t('appr.fLeave')) + chip('reimb', t('appr.fReimb')) + chip('ot', t('appr.fOt')) + '</div>';
  }
  const rows = approvalFilter === 'all' ? baseRows : baseRows.filter(r => reqFilterGroup(r) === approvalFilter);
  if (!rows.length) {
    listEl.innerHTML = '<div class="empty">' + (approvalSeg === 'queue' ? t('appr.emptyQueue') : t('appr.emptyMine')) + '</div>';
    refreshBadges();
    return;
  }
  listEl.innerHTML = rows.map(r => `
    <div class="card appr-card" style="cursor:pointer;" onclick="openRequestDetail('${esc(r.id)}')">
      <div class="appr-row">
        <div class="type-tile tile-${reqFilterGroup(r)}">${msi(reqTypeIcon(r), 21)}</div>
        <div class="appr-main">
          <div style="font-weight:700; font-size:14.5px; line-height:1.35;">${esc(r.title)}</div>
          <div class="small muted" style="margin-top:3px;">${esc(reqTypeText(r))}</div>
          <div class="small muted" style="margin-top:2px;">${esc(r.employeeName)} • ${esc(r.department || '')} • ${fmtDateTime(r.createdAt)}</div>
          ${Number(r.amount) > 0 ? '<div style="font-weight:800; color:var(--primary); margin-top:5px;">' + rp(r.amount) + '</div>' : ''}
          <div class="small muted" style="margin-top:4px;">${t('appr.stage')}${esc(r.currentLevel)}${t('appr.stageOf')}${esc(r.maxLevel)}</div>
        </div>
        <div class="appr-side">${statusPill2(r.overallStatus)}<span class="material-symbols-outlined appr-chev">chevron_right</span></div>
      </div>
      ${r.isMyTurnToApprove ? `
        <div style="display:flex; gap:8px; margin-top:12px;">
          <button class="btn btn-primary" style="flex:1; padding:10px;" onclick="event.stopPropagation(); openDecision('${esc(r.id)}', 'APPROVE')">${t('appr.approve')}</button>
          <button class="btn btn-danger-outline" style="flex:1; padding:10px;" onclick="event.stopPropagation(); openDecision('${esc(r.id)}', 'REJECT')">${t('appr.reject')}</button>
        </div>` : ''}
    </div>`).join('');
  refreshBadges();
}
function openDecision(id, decision) {
  const r = M.cache.requests.find(x => x.id === id);
  openSheet(`
    <div class="sheet-title">${decision === 'APPROVE' ? t('appr.decApproveTitle') : t('appr.decRejectTitle')}</div>
    <p class="sheet-sub">${esc(r ? r.title : '')}</p>
    <div class="field">
      <label for="decisionNote">${t('appr.decNote')}</label>
      <textarea id="decisionNote" rows="3" placeholder="${t('appr.decNotePh')}"></textarea>
    </div>
    <div style="display:flex; gap:8px;">
      <button class="btn btn-outline" style="flex:1;" onclick="closeSheet()">${t('common.cancel')}</button>
      <button class="btn ${decision === 'APPROVE' ? 'btn-primary' : ''}" style="flex:1; ${decision === 'REJECT' ? 'background:var(--danger); color:#fff;' : ''}" onclick="submitDecision('${esc(id)}', '${decision}', this)">${t('common.confirm')}</button>
    </div>`);
}
async function submitDecision(id, decision, btn) {
  btn.disabled = true; btn.textContent = t('common.processing');
  const note = $('#decisionNote').value;
  const res = await api('/api/requests/' + encodeURIComponent(id) + '/action', {
    method: 'POST', body: JSON.stringify({ decision, note })
  });
  closeSheet();
  snack(res.message || (res.success ? t('appr.decDone') : t('appr.decFail')));
  if (M.tab === 'approvals') loadApprovals(); else renderHome();
  refreshBadges();
}
async function openRequestDetail(id) {
  openSheet('<div class="spinner"></div>');
  const res = await api('/api/requests/' + encodeURIComponent(id));
  if (!res.success) { openSheet('<div class="sheet-title">' + t('common.notFound') + '</div><p class="sheet-sub">' + esc(res.message || '') + '</p><button class="btn btn-outline btn-block" onclick="closeSheet()">' + t('common.close') + '</button>'); return; }
  const r = res.data;
  const tl = (r.stages || []).map((s, i) => {
    const done = s.status === 'APPROVED';
    const rej = s.status === 'REJECTED';
    const nowStage = r.overallStatus === 'PENDING' && (i + 1) === r.currentLevel;
    return `
      <div class="tl-row">
        <div class="tl-dot"><div class="tl-ball ${done ? 'done' : rej ? 'rej' : nowStage ? 'now' : ''}"></div>${i < r.stages.length - 1 ? '<div class="tl-line"></div>' : ''}</div>
        <div class="tl-body">
          <div style="font-weight:700; font-size:13.5px;">${t('det.stageA')}${i + 1}: ${esc(s.roleTitle || s.roleRequired)}</div>
          <div class="small muted">${done ? t('det.approvedBy') + esc(s.actedByName || '') + (s.actedAt ? ' • ' + fmtDateTime(s.actedAt) : '') : rej ? t('det.rejectedBy') + esc(s.actedByName || '') : nowStage ? t('det.waitingStage') : t('det.waitingPrev')}</div>
          ${s.note ? '<div class="small" style="margin-top:3px;">“' + esc(s.note) + '”</div>' : ''}
        </div>
      </div>`;
  }).join('');
  openSheet(`
    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
      <span class="badge badge-info">${esc(reqTypeText(r))}</span>${statusPill2(r.overallStatus)}
    </div>
    <div class="sheet-title" style="margin-top:10px;">${esc(r.title)}</div>
    <p class="sheet-sub">${esc(r.employeeName)} • ${esc(r.department || '')}${t('det.submittedA')}${fmtDateTime(r.createdAt)}</p>
    ${r.details ? '<div class="small" style="line-height:1.6; margin-bottom:10px;">' + esc(r.details) + '</div>' : ''}
    ${Number(r.amount) > 0 ? '<div class="kv"><span>' + t('det.amount') + '</span><span>' + rp(r.amount) + '</span></div>' : ''}
    ${r.startDate ? '<div class="kv"><span>' + t('det.period') + '</span><span>' + fmtDateID(r.startDate) + t('common.to') + fmtDateID(r.endDate) + (r.leaveDays ? t('det.workdays', r.leaveDays) : '') + '</span></div>' : ''}
    ${r.hasAttachment ? '<button class="btn btn-outline btn-block" style="margin-top:8px;" onclick="downloadAttachmentMobile(\'' + esc(r.id) + '\', \'' + esc(r.attachmentName || 'lampiran') + '\')">' + t('det.download') + esc(r.attachmentName || 'berkas') + ')</button>' : ''}
    <div style="font-weight:700; font-size:14px; margin:14px 0 6px;">${t('det.flow')}</div>
    <div class="timeline">${tl}</div>
    ${r.isMyTurnToApprove || (r.overallStatus === 'PENDING' && M.cache.requests.find(x => x.id === r.id && x.isMyTurnToApprove)) ? `
      <div style="display:flex; gap:8px; margin-top:6px;">
        <button class="btn btn-primary" style="flex:1;" onclick="openDecision('${esc(r.id)}', 'APPROVE')">${t('appr.approve')}</button>
        <button class="btn btn-danger-outline" style="flex:1;" onclick="openDecision('${esc(r.id)}', 'REJECT')">${t('appr.reject')}</button>
      </div>` : ''}
    <button class="btn btn-outline btn-block" style="margin-top:10px;" onclick="closeSheet()">${t('common.close')}</button>`);
}

async function downloadAttachmentMobile(id, name) {
  try {
    const token = sessionStorage.getItem('xerahrs_token');
    const resp = await fetch('/api/requests/' + encodeURIComponent(id) + '/attachment', { headers: { Authorization: 'Bearer ' + token } });
    if (!resp.ok) throw new Error(t('attach.downloadFail'));
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name || 'lampiran';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (e) { snack(e.message, true); }
}

/* ============================== PENGAJUAN BARU ============================== */
function reqTypeChip(v) {
  const sel = $('#reqType');
  if (!sel) return;
  sel.value = v;
  document.querySelectorAll('.req-chip').forEach(c => c.classList.toggle('on', c.dataset.reqchip === v));
  onReqTypeChange();
}
function onReqTypeChange() {
  const v = $('#reqType').value;
  $('#reqKindField').style.display = v === 'ABSENCE' ? 'block' : 'none';
  $('#reqAmountField').style.display = v === 'ABSENCE' ? 'none' : 'block';
  $('#reqDatesField').style.display = v === 'ABSENCE' ? 'block' : 'none';
  const lc = $('#leaveCard');
  if (lc) lc.style.display = v === 'ABSENCE' ? 'block' : 'none';
  const rh = $('#reqHistory');
  if (rh) rh.style.display = v === 'ABSENCE' ? 'block' : 'none';
  const ot = $('#reqOvertimeField');
  if (ot) ot.style.display = v === 'OVERTIME' ? 'block' : 'none';
  const att = $('#reqAttachment');
  if (att) { if (v === 'OVERTIME') att.setAttribute('accept', 'image/*'); else att.removeAttribute('accept'); }
  if (v === 'OVERTIME') updateOvertimeEstimate();
  if (v === 'ABSENCE') onReqKindChange();
}
function onReqKindChange() {
  const k = LEAVE_KINDS[$('#reqKind').value];
  const h = $('#kindHint');
  if (h) h.textContent = k ? leaveKindInfo($('#reqKind').value) : '';
  const bw = $('#reqBorrowWrap');
  if (bw) bw.style.display = $('#reqKind').value === 'CUTI_TAHUNAN' ? 'block' : 'none';
}
async function fillLeaveSummary() {
  // Kartu kredit cuti (gaya desain): Hak = sisa + terpakai tahun berjalan.
  // Turunan ini sah karena persetujuan akhir cuti memotong leaveBalance
  // tepat satu kali di server, jadi sisa + terpakai = hak tahun berjalan.
  if (!M.user || !$('#lvSisa')) return;
  const year = String(new Date().getFullYear());
  const yEl = $('#lvYear');
  if (yEl) yEl.textContent = year;
  let cuti = 0;
  try {
    const res = await api('/api/requests?role=' + encodeURIComponent(M.user.role));
    const list = (res && res.data) || [];
    const mine = list.filter(r => r.employeeId === M.user.id && r.overallStatus === 'APPROVED' && r.type === 'LEAVE' && r.startDate && String(r.startDate).startsWith(year));
    cuti = mine.reduce((x, r) => x + (Number(r.leaveDays) || 0), 0);
  } catch (_) { /* kartu tetap tampil dengan sisa dari profil */ }
  const sisa = Number(M.user.leaveBalance || 0);
  const hak = sisa + cuti;
  const pct = hak > 0 ? Math.round((cuti / hak) * 1000) / 10 : 0;
  const set = (id, v) => { const n = $(id); if (n) n.textContent = v; };
  set('#lvHak', hak);
  set('#lvPakai', cuti);
  set('#lvSisa', sisa);
  set('#lvUsagePct', String(pct).replace('.', ',') + '%');
  const bar = $('#lvUsageBar');
  if (bar) bar.style.width = Math.min(100, pct) + '%';
  const debt = Number(M.user.leaveDebt || 0);
  const dEl = $('#lvDebt');
  if (dEl && debt > 0) {
    dEl.style.display = 'block';
    dEl.textContent = t('prof.leaveDebt') + ': ' + debt + ' ' + t('prof.days');
  }
}
function renderReqCalStrip() {
  const box = $('#reqCalStrip');
  if (!box) return;
  const sEl = $('#reqStartDate');
  const eEl = $('#reqEndDate');
  const start = sEl ? sEl.value : '';
  if (!start) { box.innerHTML = ''; return; }
  const end = (eEl && eEl.value) || start;
  const lo = start <= end ? start : end;
  const hi = start <= end ? end : start;
  const base = new Date(lo + 'T12:00:00');
  const monday = new Date(base);
  monday.setDate(base.getDate() - ((base.getDay() + 6) % 7));
  const days = Array.from({ length: 7 }, (_, i) => { const dt = new Date(monday); dt.setDate(monday.getDate() + i); return dt; });
  const iso = dt => otIsoOf(dt);
  const calDays = Math.round((new Date(hi + 'T12:00:00') - new Date(lo + 'T12:00:00')) / 86400000) + 1;
  const cells = days.map((dt, i) => {
    const dIso = iso(dt);
    const inRange = dIso >= lo && dIso <= hi;
    const we = i >= 5;
    return '<div class="cal-cell' + (inRange ? ' in' : '') + (we ? ' we' : '') + '"><div class="cal-dow">' + esc(t('ot.day.' + OT_DAY_ORDER[i]).slice(0, 3)) + '</div><div class="cal-num">' + dt.getDate() + '</div></div>';
  }).join('');
  box.innerHTML = '<div class="cal-head"><span>' + fmtDate(lo) + ' – ' + fmtDate(hi) + '</span><strong>' + calDays + ' ' + t('form.calDays') + '</strong></div><div class="cal-strip">' + cells + '</div>';
}
async function fillReqHistory() {
  const box = $('#reqHistory');
  if (!box || !M.user) return;
  try {
    const res = await api('/api/requests?role=' + encodeURIComponent(M.user.role));
    const list = (res && res.data) || [];
    const mine = list.filter(r => r.employeeId === M.user.id && (r.type === 'LEAVE' || r.type === 'PERMISSION'))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 5);
    if (!mine.length) { box.innerHTML = ''; return; }
    box.innerHTML = '<div style="font-weight:700; font-size:14px; margin:18px 0 4px;">' + t('form.histTitle') + '</div>' + mine.map(r => {
      const stages = r.stages || [];
      let actor = '';
      if (r.overallStatus === 'PENDING') {
        const cur = stages.find(s => s.status === 'PENDING');
        if (cur) actor = t('form.waiting') + ': ' + (cur.approverName || cur.roleTitle || cur.roleRequired || '');
      } else if (r.overallStatus === 'APPROVED' || r.overallStatus === 'REJECTED') {
        const acted = stages.filter(s => s.approverName && s.status !== 'PENDING').pop();
        if (acted) actor = t('st.' + (r.overallStatus === 'APPROVED' ? 'approved' : 'rejected')) + ' ' + t('form.by') + ' ' + acted.approverName;
      }
      const range = r.startDate ? fmtDate(r.startDate) + (r.endDate && r.endDate !== r.startDate ? ' – ' + fmtDate(r.endDate) : '') + (Number(r.leaveDays) > 0 ? ' • ' + r.leaveDays + ' ' + t('prof.days') : '') : fmtDate((r.createdAt || '').slice(0, 10));
      return '<div class="fin-row" style="cursor:pointer;" onclick="openRequestDetail(\'' + esc(r.id) + '\')">'
        + msi(reqTypeIcon(r), 20)
        + '<div style="flex:1; min-width:0;"><div style="font-weight:700; font-size:13.5px;">' + esc(r.title) + '</div>'
        + '<div class="small muted">' + range + '</div>'
        + (actor ? '<div class="small muted">' + esc(actor) + '</div>' : '')
        + '</div>' + statusPill2(r.overallStatus) + '</div>';
    }).join('');
  } catch (_) { box.innerHTML = ''; }
}
function openRequestForm(preset) {
  const isKind = !!LEAVE_KINDS[preset];
  const presetType = isKind ? 'ABSENCE' : (preset || 'ABSENCE');
  const presetKind = isKind ? preset : 'CUTI_TAHUNAN';
  const kindOption = (v, l) => '<option value="' + v + '"' + (presetKind === v ? ' selected' : '') + '>' + l + '</option>';
  const kindGroups =
    '<optgroup label="' + t('form.groupLeave') + '">' + kindOption('CUTI_TAHUNAN', t('lk.CUTI_TAHUNAN')) + '</optgroup>'
    + '<optgroup label="' + t('form.groupSick') + '">' + kindOption('SAKIT', t('lk.SAKIT')) + kindOption('IZIN_PRIBADI', t('lk.IZIN_PRIBADI')) + '</optgroup>'
    + '<optgroup label="' + t('form.groupSpecial') + '">'
    + kindOption('MELAHIRKAN', t('lk.MELAHIRKAN')) + kindOption('KEGUGURAN', t('lk.KEGUGURAN')) + kindOption('HAID', t('lk.HAID')) + kindOption('MENIKAH', t('lk.MENIKAH'))
    + kindOption('ISTRI_MELAHIRKAN', t('lk.ISTRI_MELAHIRKAN')) + kindOption('ANAK_MENIKAH', t('lk.ANAK_MENIKAH')) + kindOption('KHITAN_BAPTIS', t('lk.KHITAN_BAPTIS'))
    + kindOption('KELUARGA_INTI_MENINGGAL', t('lk.KELUARGA_INTI_MENINGGAL')) + kindOption('KELUARGA_SERUMAH_MENINGGAL', t('lk.KELUARGA_SERUMAH_MENINGGAL')) + kindOption('IBADAH', t('lk.IBADAH'))
    + '</optgroup>';
  openSheet(`
    <div class="sheet-title" style="display:flex; align-items:center; gap:8px;">${msi('edit_calendar', 22)}<span>${t('form.title')}</span></div>
    <div class="leave-card" id="leaveCard">
      <div class="leave-card-top">
        <span class="leave-card-title">${msi('calendar_month', 19)}<span>${t('lv.title')}</span></span>
        <span class="leave-card-period">${t('lv.period')} <span id="lvYear"></span></span>
      </div>
      <div class="leave-stats">
        <div><div class="leave-stat-label">${t('lv.hak')}</div><div class="leave-stat-val"><span id="lvHak">-</span> <small>${t('prof.days')}</small></div></div>
        <div><div class="leave-stat-label">${t('lv.pakai')}</div><div class="leave-stat-val"><span id="lvPakai">-</span> <small>${t('prof.days')}</small></div></div>
        <div><div class="leave-stat-label">${t('lv.sisa')}</div><div class="leave-stat-val accent"><span id="lvSisa">-</span> <small>${t('prof.days')}</small></div></div>
      </div>
      <div class="leave-usage-row"><span>${t('lv.usage')}</span><span id="lvUsagePct">-</span></div>
      <div class="usage-track"><div class="usage-fill" id="lvUsageBar" style="width:0%"></div></div>
      <div class="leave-debt" id="lvDebt" style="display:none;"></div>
    </div>
    <div class="fchip-row" style="margin-bottom:14px;">
      <button type="button" class="fchip req-chip${presetType === 'ABSENCE' ? ' on' : ''}" data-reqchip="ABSENCE" onclick="reqTypeChip('ABSENCE')">${t('type.leave')}</button>
      <button type="button" class="fchip req-chip${presetType === 'REIMBURSEMENT' ? ' on' : ''}" data-reqchip="REIMBURSEMENT" onclick="reqTypeChip('REIMBURSEMENT')">${t('type.reimb')}</button>
      <button type="button" class="fchip req-chip${presetType === 'OVERTIME' ? ' on' : ''}" data-reqchip="OVERTIME" onclick="reqTypeChip('OVERTIME')">${t('type.overtime')}</button>
    </div>
    <form onsubmit="submitRequest(event)">
      <div class="field">
        <label for="reqType">${t('form.type')}</label>
        <select id="reqType" onchange="onReqTypeChange()">
          <option value="ABSENCE" ${presetType === 'ABSENCE' ? 'selected' : ''}>${t('type.leave')}</option>
          <option value="REIMBURSEMENT" ${presetType === 'REIMBURSEMENT' ? 'selected' : ''}>${t('type.reimb')}</option>
          <option value="OVERTIME" ${presetType === 'OVERTIME' ? 'selected' : ''}>${t('type.overtime')}</option>
        </select>
      </div>
      <div class="field" id="reqKindField" style="display:${presetType === 'ABSENCE' ? 'block' : 'none'};">
        <label for="reqKind">${t('form.kind')}</label>
        <select id="reqKind" onchange="onReqKindChange()">${kindGroups}</select>
        <p id="kindHint" class="sheet-sub" style="font-size:12px; margin:8px 2px 0;"></p>
        <div id="reqBorrowWrap" style="display:none; margin-top:10px;">
          <label style="display:flex; gap:8px; align-items:flex-start; font-size:13px; font-weight:400;">
            <input id="reqBorrow" type="checkbox" style="margin-top:2px;">
            <span><strong>${t('form.borrowBold')}</strong>${t('form.borrowDesc')}</span>
          </label>
        </div>
      </div>
      <div class="field">
        <label for="reqTitle">${t('form.titleLabel')}</label>
        <input id="reqTitle" required placeholder="${t('form.titlePh')}">
      </div>
      <div class="field" id="reqAmountField" style="display:${presetType === 'ABSENCE' ? 'none' : 'block'};">
        <label for="reqAmount">${t('form.amount')}</label>
        <input id="reqAmount" type="number" min="0" step="1000" value="0">
      </div>
      <div id="reqDatesField" style="display:${presetType === 'ABSENCE' ? 'block' : 'none'};">
        <div class="field">
          <label for="reqStartDate">${t('form.start')}</label>
          <input id="reqStartDate" type="date" onchange="renderReqCalStrip()">
        </div>
        <div class="field">
          <label for="reqEndDate">${t('form.end')}</label>
          <input id="reqEndDate" type="date" onchange="renderReqCalStrip()">
        </div>
        <div id="reqCalStrip"></div>
        <p style="font-size:12px; color:var(--outline); margin:0 2px 12px;">${t('form.workdayNote')}</p>
      </div>
      <div id="reqOvertimeField" style="display:${presetType === 'OVERTIME' ? 'block' : 'none'};">
        <div class="field">
          <label for="reqOtDate">${t('form.otDate')}</label>
          <input id="reqOtDate" type="date">
        </div>
        <div style="display:flex; gap:10px;">
          <div class="field" style="flex:1;">
            <label for="reqOtStart">${t('form.otStart')}</label>
            <input id="reqOtStart" type="time" onchange="updateOvertimeEstimate()">
          </div>
          <div class="field" style="flex:1;">
            <label for="reqOtEnd">${t('form.otEnd')}</label>
            <input id="reqOtEnd" type="time" onchange="updateOvertimeEstimate()">
          </div>
        </div>
        <div id="reqOtEstimate" class="small" style="margin:0 2px 12px; line-height:1.7;"></div>
      </div>
      <div class="field">
        <label for="reqAttachment">${t('form.attach')}</label>
        <div class="upload-dash">
          <span class="material-symbols-outlined upload-ico">cloud_upload</span>
          <input id="reqAttachment" type="file" onchange="onReqAttachmentChange()">
          <div id="reqAttachmentPreview" style="margin-top:8px;"></div>
        </div>
      </div>
      <div class="field">
        <label for="reqDetails">${t('form.details')}</label>
        <textarea id="reqDetails" rows="3" placeholder="${t('form.detailsPh')}" required></textarea>
      </div>
      <div style="display:flex; gap:8px;">
        <button type="button" class="btn btn-outline" style="flex:1;" onclick="closeSheet()">${t('common.cancel')}</button>
        <button type="submit" class="btn btn-primary" style="flex:1;"><span class="material-symbols-outlined" style="font-size:18px;">send</span>${t('common.sendReq')}</button>
      </div>
    </form>
    <div id="reqHistory"></div>`);
  otRatesCache = null;
  onReqTypeChange();
  onReqKindChange();
  fillLeaveSummary();
  fillReqHistory();
  renderReqCalStrip();
}
/* ============ ESTIMASI LEMBUR LIVE (tarif per jabatan, diatur HR) ============ */
let otRatesCache = null;
async function loadOvertimeRates() {
  if (otRatesCache) return otRatesCache;
  try {
    const res = await api('/api/overtime-rates');
    otRatesCache = (res && res.data) || [];
  } catch (_) { otRatesCache = []; }
  return otRatesCache;
}
function calcOvertimeHours(start, end) {
  // "HH:MM"; selesai <= mulai berarti lewat tengah malam (+24 jam).
  const toMin = s => { const p = String(s).split(':'); return Number(p[0]) * 60 + Number(p[1]); };
  let diff = toMin(end) - toMin(start);
  if (diff <= 0) diff += 24 * 60;
  return Math.round((diff / 60) * 100) / 100;
}
function fmtRp(n) { return 'Rp ' + Number(n || 0).toLocaleString('id-ID'); }
async function updateOvertimeEstimate() {
  const box = $('#reqOtEstimate');
  if (!box) return;
  const startEl = $('#reqOtStart'), endEl = $('#reqOtEnd');
  const start = startEl ? startEl.value : '', end = endEl ? endEl.value : '';
  if (!start || !end) { box.innerHTML = ''; return; }
  const hours = calcOvertimeHours(start, end);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24) { box.innerHTML = ''; return; }
  const rates = await loadOvertimeRates();
  // Abaikan hasil basi bila input berubah selagi fetch berjalan.
  if ((startEl && startEl.value !== start) || (endEl && endEl.value !== end)) return;
  const role = (M.user && (M.user.roleTitle || M.user.role)) || '';
  const hit = rates.find(r => r.position === role);
  if (!hit) {
    box.innerHTML = t('form.otDuration') + hours + t('form.otHours') + '<br><span style="color:var(--danger);">' + t('form.otNoRate') + '</span>';
    return;
  }
  const est = Math.round(hours * Number(hit.ratePerHour));
  box.innerHTML = t('form.otDuration') + hours + t('form.otHours') + ' &bull; ' + t('form.otRate') + fmtRp(hit.ratePerHour) + t('form.otPerHour') + '<strong>' + t('form.otEst') + fmtRp(est) + '</strong>';
  const amt = $('#reqAmount');
  if (amt) amt.value = est;
}
/* ============================== LEMBUR SAYA ============================== */
/* Rekap + riwayat lembur (tahap 3): angka dihitung dari pengajuan lembur
   milik sendiri bulan berjalan; estimasi memakai amount pengajuan atau
   snapshot tarif per jam yang tercatat saat pengajuan dibuat. */
function fmtHours(n) { return (Math.round(Number(n || 0) * 10) / 10).toLocaleString('id-ID'); }
async function openOvertimeSheet() {
  openSheet('<div class="spinner"></div>');
  const res = await api('/api/requests?role=' + encodeURIComponent(M.user.role));
  if (res.success) M.cache.requests = res.data || [];
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
  const month = todayStr.slice(0, 7);
  const mine = (M.cache.requests || []).filter(r => r.employeeId === M.user.id && r.type === 'OVERTIME');
  const reqHours = r => Number(r.overtimeHours) > 0 ? Number(r.overtimeHours) : (r.overtimeStart && r.overtimeEnd ? calcOvertimeHours(r.overtimeStart, r.overtimeEnd) : 0);
  // Bulan pengajuan: tanggal lembur, lalu startDate, lalu createdAt untuk
  // catatan lama tanpa tanggal lembur (fallback yang sama seperti payroll).
  const reqMonth = r => String(r.overtimeDate || r.startDate || String(r.createdAt || '').slice(0, 10));
  const inMonth = mine.filter(r => reqMonth(r).startsWith(month));
  const sumH = rows => rows.reduce((a, r) => a + reqHours(r), 0);
  const approved = inMonth.filter(r => r.overallStatus === 'APPROVED');
  const pending = inMonth.filter(r => r.overallStatus === 'PENDING');
  const est = approved.reduce((a, r) => a + (Number(r.amount) > 0 ? Number(r.amount) : (Number(r.overtimeRatePerHour) > 0 ? Math.round(reqHours(r) * Number(r.overtimeRatePerHour)) : 0)), 0);
  const sorted = mine.slice().sort((a, b) => String(b.overtimeDate || b.startDate || b.createdAt || '').localeCompare(String(a.overtimeDate || a.startDate || a.createdAt || '')));
  const histRows = sorted.length ? sorted.map(r => {
    const h = reqHours(r);
    const when = r.overtimeDate || r.startDate || (r.createdAt || '').slice(0, 10);
    return `
      <div class="fin-row" style="cursor:pointer;" onclick="openRequestDetail('${esc(r.id)}')">
        ${msi(r.overallStatus === 'APPROVED' ? 'event_available' : r.overallStatus === 'REJECTED' ? 'cancel' : 'pending_actions', 21)}
        <div style="flex:1; min-width:0;">
          <div style="font-weight:700; font-size:13.5px;">${esc(r.title)}</div>
          <div class="small muted">${fmtDate(when)}${r.overtimeStart ? ' • ' + esc(r.overtimeStart) + ' – ' + esc(r.overtimeEnd || '') : ''}${h ? ' • ' + fmtHours(h) + ' ' + t('ovt.hours') : ''}</div>
          ${Number(r.amount) > 0 ? '<div style="font-weight:700; color:var(--primary); font-size:13px; margin-top:2px;">' + rp(r.amount) + '</div>' : ''}
        </div>
        ${statusPill2(r.overallStatus)}
      </div>`;
  }).join('') : '<div class="empty">' + t('ovt.empty') + '</div>';
  openSheet(`
    <div class="sheet-title" style="display:flex; align-items:center; gap:8px;">${msi('work_history', 22)}<span>${t('ovt.title')}</span></div>
    <div class="fin-head" style="margin-top:10px;">
      <div>
        <div class="fin-head-label">${t('ovt.recap')}</div>
        <div class="fin-head-value">${fmtHours(sumH(approved))} ${t('ovt.hours')}</div>
        <div class="fin-head-sub">${t('ovt.approvedHours')} • ${t('ovt.pendingHours')}: ${fmtHours(sumH(pending))} ${t('ovt.hours')}</div>
      </div>
      ${msi('timelapse', 30)}
    </div>
    <div class="kv"><span>${t('ovt.est')}</span><span style="font-weight:800;">${rp(est)}</span></div>
    <p class="small muted" style="line-height:1.55;">${t('ovt.estNote')}</p>
    <button class="btn btn-primary btn-block" style="padding:13px; margin-top:12px;" onclick="openRequestForm('OVERTIME')">${msi('post_add', 19)}<span>${t('ovt.new')}</span></button>
    <div style="font-weight:700; font-size:14px; margin:18px 0 4px;">${t('ovt.history')}</div>
    ${histRows}
    <button class="btn btn-outline btn-block" style="margin-top:14px;" onclick="closeSheet()">${t('common.close')}</button>`);
}

function onReqAttachmentChange() {
  const prev = $('#reqAttachmentPreview');
  const input = $('#reqAttachment');
  if (!prev || !input) return;
  const file = input.files && input.files[0];
  if (!file) { prev.innerHTML = ''; return; }
  const sizeKb = Math.round(file.size / 1024);
  if (file.type && file.type.indexOf('image/') === 0) {
    const reader = new FileReader();
    reader.onload = () => {
      prev.innerHTML = '<img src="' + reader.result + '" style="max-width:100%; max-height:180px; border-radius:10px; display:block; margin-bottom:6px;" alt="Preview foto">'
        + '<div class="small muted">' + esc(file.name) + ' (' + sizeKb + ' KB)</div>';
    };
    reader.readAsDataURL(file);
  } else {
    prev.innerHTML = '<div class="small muted">' + esc(file.name) + ' (' + sizeKb + ' KB)</div>';
  }
}
async function submitRequest(e) {
  e.preventDefault();
  const rawType = $('#reqType').value;
  let type = rawType;
  let subType = null;
  let borrowLeave = false;
  if (rawType === 'ABSENCE') {
    subType = $('#reqKind').value;
    const kind = LEAVE_KINDS[subType];
    type = kind ? kind.type : 'PERMISSION';
    borrowLeave = subType === 'CUTI_TAHUNAN' && !!($('#reqBorrow') || {}).checked;
  }
  const payload = {
    type,
    subType,
    borrowLeave,
    title: $('#reqTitle').value.trim(),
    details: $('#reqDetails').value.trim(),
    amount: (type === 'LEAVE' || type === 'PERMISSION') ? 0 : Number($('#reqAmount').value || 0)
  };
  if (type === 'LEAVE' || type === 'PERMISSION') {
    const startDate = $('#reqStartDate').value;
    const endDate = $('#reqEndDate').value;
    if (!startDate || !endDate) { snack(t('form.dateRequired'), true); return; }
    if (endDate < startDate) { snack(t('form.dateOrder'), true); return; }
    payload.startDate = startDate;
    payload.endDate = endDate;
  }
  if (type === 'OVERTIME') {
    const otDate = $('#reqOtDate') ? $('#reqOtDate').value : '';
    const otStart = $('#reqOtStart') ? $('#reqOtStart').value : '';
    const otEnd = $('#reqOtEnd') ? $('#reqOtEnd').value : '';
    if (otDate || otStart || otEnd) {
      if (!otDate || !otStart || !otEnd) { snack(t('form.otRequired'), true); return; }
      payload.overtimeDate = otDate;
      payload.overtimeStart = otStart;
      payload.overtimeEnd = otEnd;
      payload.overtimeHours = calcOvertimeHours(otStart, otEnd);
    }
  }
  const fileInput = $('#reqAttachment');
  if (fileInput && fileInput.files && fileInput.files[0]) {
    const file = fileInput.files[0];
    if (file.size > 2 * 1024 * 1024) { snack(t('form.attachTooBig'), true); return; }
    try {
      payload.attachment = { name: file.name, dataUrl: await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error(t('form.attachReadFail')));
        reader.readAsDataURL(file);
      }) };
    } catch (err) { snack(err.message, true); return; }
  }
  const res = await api('/api/requests', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  closeSheet();
  snack(res.message || (res.success ? t('form.sent') : t('form.sendFail')));
  if (res.success) { refreshBadges(); if (M.tab === 'approvals') { approvalSeg = 'mine'; renderApprovals(); } else if (M.tab === 'home') renderHome(); }
}

/* ============================== PRESENSI ============================== */
/* ============ GEOFENCE MOBILE REALTIME (LIVE LOCATION) ============
   INDIKATIF di klien — validasi otoritatif tetap di server saat check-in/out.
   watchPosition (highAccuracy) hanya hidup saat tab Presensi terbuka & aplikasi
   di foreground; berhenti saat pindah tab / background (hemat baterai). */
function haversineM(lat1, lng1, lat2, lng2) {
  const R = 6371000, t = Math.PI / 180;
  const dLat = (lat2 - lat1) * t, dLng = (lng2 - lng1) * t;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * t) * Math.cos(lat2 * t) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}
function stopLiveGeo() {
  if (M.geoWatchId != null && navigator.geolocation) {
    try { navigator.geolocation.clearWatch(M.geoWatchId); } catch (_) {}
  }
  M.geoWatchId = null;
}
function startLiveGeo() {
  if (M.geoWatchId != null || !navigator.geolocation) return;
  updateLiveGeoCard({ state: 'waiting' });
  try {
    M.geoWatchId = navigator.geolocation.watchPosition(
      pos => updateLiveGeoCard({ state: 'ok', pos }),
      err => updateLiveGeoCard({ state: 'error', err }),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 }
    );
  } catch (_) { updateLiveGeoCard({ state: 'error' }); }
}
function liveGeoAgo() {
  if (!M.liveGeoAt) return '';
  const s = Math.round((Date.now() - M.liveGeoAt) / 1000);
  return s < 5 ? t('att.agoNow') : t('att.agoSec', s);
}
function updateLiveGeoCard(st) {
  const el = document.getElementById('liveGeoCard');
  if (!el) return;
  const pl = M.cache.placement;
  // Target jarak: penempatan > fallback default (tampilkan nama fallback apa adanya)
  const target = pl && pl.mode === 'PLACEMENT' && pl.placement ? pl.placement
    : pl && pl.usingFallbackOffice && pl.fallbackOffice ? { ...pl.fallbackOffice, isFallback: true } : null;
  if (st.state === 'waiting') {
    el.innerHTML = '<div class="card-title">' + msi('location_on', 18) + ' ' + t('att.live') + '</div><div class="small muted">' + t('att.liveWaiting') + '</div>';
    return;
  }
  if (st.state === 'error') {
    const denied = st.err && st.err.code === 1;
    const msg = denied
      ? t('att.geoDenied')
      : t('att.geoFail');
    el.innerHTML = '<div class="card-title">' + msi('location_on', 18) + ' ' + t('att.live') + '</div>' +
      '<div class="small" style="color:var(--danger); line-height:1.6; margin-bottom:10px;">' + esc(msg) + '</div>' +
      '<button class="btn btn-outline btn-block" onclick="startLiveGeo()">' + t('att.retry') + '</button>';
    return;
  }
  const pos = st.pos, lat = pos.coords.latitude, lng = pos.coords.longitude;
  const acc = Math.round(pos.coords.accuracy || 0);
  M.liveGeoAt = Date.now();
  M.liveGeoPos = { latitude: lat, longitude: lng };
  let distHtml = '<div class="small muted">' + t('att.noTarget') + '</div>';
  let chip = '';
  if (target && Number.isFinite(target.lat) && Number.isFinite(target.lng)) {
    const d = haversineM(lat, lng, target.lat, target.lng);
    const inside = d <= (target.radiusM || 0);
    const fbNote = target.isFallback ? ' <span class="small muted">' + t('att.fallbackNote') + '</span>' : '';
    distHtml = '<div style="font-size:22px; font-weight:800; margin:4px 0;">±' + d.toLocaleString('id-ID') + ' m</div>' +
      '<div class="small muted">' + t('att.from') + esc(target.name) + fbNote + t('att.radiusOpen') + esc(target.radiusM) + t('att.radiusClose') + '</div>';
    chip = inside
      ? '<span class="badge" style="background:#dcfce7; color:#166534;">' + t('att.inside') + '</span>'
      : '<span class="badge" style="background:#fee2e2; color:#991b1b;">' + t('att.outsidePrefix') + d.toLocaleString('id-ID') + t('att.outsideSuffix') + '</span>';
  } else if (pl && pl.mode === 'ALL') {
    chip = '<span class="badge badge-neutral">' + t('att.allMode') + '</span>';
  }
  const accWarn = acc > 100 ? '<div class="small" style="color:#92400e; margin-top:6px;">' + t('att.accWarnA') + acc + t('att.accWarnB') + '</div>' : '';
  el.innerHTML = '<div class="card-title">' + msi('location_on', 18) + ' ' + t('att.live') + ' ' + chip + '</div>' +
    '<div class="small muted">' + lat.toFixed(5) + ', ' + lng.toFixed(5) + ' • akurasi ±' + acc + ' m</div>' +
    '<div style="margin-top:8px;">' + distHtml + '</div>' + accWarn +
    '<div class="small muted" style="margin-top:8px;" id="liveGeoAgo">' + esc(liveGeoAgo()) + t('att.indicative') + '</div>';
}
setInterval(() => {
  const el = document.getElementById('liveGeoAgo');
  if (el && M.tab === 'attendance') el.textContent = liveGeoAgo() + t('att.indicative');
}, 5000);

let attSegType = 'IN';
function attSegPick(type) {
  attSegType = type;
  const i = document.getElementById('attSegIn'), o = document.getElementById('attSegOut');
  if (i) i.classList.toggle('on', type === 'IN');
  if (o) o.classList.toggle('on', type === 'OUT');
}
function attConfirm() { openClockSheet(attSegType); }

async function renderAttendance() {
  const box = $('#tabContent');
  box.innerHTML = '<div class="spinner"></div>';
  const month = new Date().toISOString().slice(0, 7);
  const today = new Date().toISOString().slice(0, 10);
  const [res, pRes, sRes, saRes, vpRes, vattRes] = await Promise.all([
    api('/api/attendance?employeeId=' + encodeURIComponent(M.user.id)),
    api('/api/attendance/my-placement'),
    api('/api/shifts'),
    api('/api/shift-assignments?month=' + month),
    api('/api/visit-plans/my'),
    api('/api/visit-attendance')
  ]);
  if (pRes.success) M.cache.placement = pRes.data;
  const shiftById = {};
  if (sRes.success) for (const s of (sRes.data || [])) shiftById[s.id] = s;
  const myShifts = saRes.success ? (saRes.data || []).filter(a => a.date >= today).slice(0, 7) : [];
  const shiftCard = `
    <div class="card" style="border-left:4px solid #7c3aed;">
      <div class="card-title">${msi('schedule', 18)} ${t('att.shiftTitle')}</div>
      ${myShifts.length ? myShifts.map(a => {
        const s = shiftById[a.shiftId];
        return `<div class="list-row"><div style="flex:1;"><div style="font-weight:700; font-size:13.5px;">${fmtDate(a.date)}</div><div class="small muted" style="margin-top:2px;">${esc(s ? s.name + ' (' + s.startTime + '–' + s.endTime + ')' : '-')}</div></div></div>`;
      }).join('') : '<div class="empty">' + t('att.shiftEmpty') + '</div>'}
    </div>`;
  const all = res.success ? (res.data || []) : [];
  const thisMonth = all.filter(a => String(a.date).startsWith(month));
  const present = thisMonth.filter(a => a.clockOut || a.status === 'PRESENT').length;
  const sorted = [...all].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const pl = M.cache.placement;
  const todayRec = all.find(a => a.date === today) || null;
  const todayShiftAsg = myShifts.find(a => a.date === today);
  const todayShift = todayShiftAsg ? shiftById[todayShiftAsg.shiftId] : null;
  const otD2 = M.cache.officeTime;
  const patToday = otD2 && otD2.today ? otD2.today : null;
  const outSchedTime = todayShift ? todayShift.endTime : (patToday ? patToday.end : null);
  const placeName = pl ? (pl.mode === 'PLACEMENT' && pl.placement ? pl.placement.name : pl.mode === 'ALL' ? t('att.placeAll') : pl.usingFallbackOffice ? pl.fallbackOfficeName : t('prof.placementNone')) : t('prof.placementNone');
  const placeAddr = pl && pl.mode === 'PLACEMENT' && pl.placement ? (pl.placement.address || '') : '';
  const placeRadius = pl && pl.mode === 'PLACEMENT' && pl.placement ? pl.placement.radiusM : (pl && pl.usingFallbackOffice && pl.fallbackOffice ? pl.fallbackOffice.radiusM : null);
  const locHero = `
    <div class="v2-loc-hero">
      <div class="v2-pin-ring"><span class="v2-pin-core">${msi('location_on', 25, true)}</span></div>
      ${placeRadius != null ? '<span class="pill2 pill2-teal">' + t('v2.radiusChip', placeRadius) + '</span>' : '<span class="pill2 pill2-blue">' + esc(placeName) + '</span>'}
      <div style="font-size:11px; font-weight:800; letter-spacing:.1em; color:var(--text-muted); margin-top:12px;">${t('att.placeTitle')}</div>
      <div class="v2-row" style="justify-content:center; margin-top:5px;">
        ${msi('apartment', 17)}
        <b style="font-size:14.5px;">${esc(placeName)}</b>
      </div>
      ${placeAddr ? '<div class="small muted" style="margin-top:2px;">' + esc(placeAddr) + '</div>' : ''}
      <div class="small muted" style="margin-top:7px; line-height:1.55;">${t('att.placeDesc')}</div>
    </div>`;
  const clockCard = `
    <div class="card" style="text-align:center;">
      <span class="pill2 pill2-blue">${todayShift ? esc(todayShift.name + ' (' + todayShift.startTime + ' - ' + todayShift.endTime + ')') : (otD2 && otD2.pattern ? esc(otD2.pattern.name) : t('att.shiftTitle'))}</span>
      <div class="v2-bigclock" style="font-size:37px; margin-top:9px;" id="liveClock">--:--:--</div>
      <div class="small muted" id="liveDate"></div>
    </div>`;
  const liveGeoCard = `
    <div class="card" id="liveGeoCard" style="border-left:4px solid #059669;">
      <div class="card-title">${msi('location_on', 18)} ${t('att.live')}</div>
      <div class="small muted">${t('att.liveActivating')}</div>
    </div>`;
  attSegType = todayRec && todayRec.clockIn && !todayRec.clockOut ? 'OUT' : 'IN';
  const attDone = !!(todayRec && todayRec.clockIn && todayRec.clockOut);
  const clockAction = `
    <div class="card">
      <div class="card-title">${msi('fingerprint', 19, true)} ${t('v2.typeTitle')}</div>
      <div class="v2-seg2">
        <button id="attSegIn" class="${attSegType === 'IN' ? 'on' : ''}" onclick="attSegPick('IN')">${msi('login', 18)} ${t('clock.in')}</button>
        <button id="attSegOut" class="${attSegType === 'OUT' ? 'on' : ''}" onclick="attSegPick('OUT')">${msi('logout', 18)} ${t('clock.out')}</button>
      </div>
      <button class="v2-confirm" onclick="attConfirm()" ${attDone ? 'disabled' : ''}>${msi('fingerprint', 19, true)} ${attDone ? t('v2.pillDone') : t('v2.confirmNow')}</button>
      <div class="small muted" style="margin-top:9px; line-height:1.55;">${t('v2.openSheetNote')}</div>
    </div>`;
  const todayAct = `
    <div class="v2-sec">${t('v2.todayAct')}<span class="v2-sec-note">${esc(fmtDate(today))}</span></div>
    <div class="card" style="padding-top:6px; padding-bottom:8px;">
      <div class="v2-actrow">
        <span class="v2-act-ic" style="background:var(--primary-container); color:var(--primary);">${msi('login', 18)}</span>
        <div style="flex:1; min-width:0;">
          <div style="font-weight:700; font-size:13.5px;">${t('v2.inTime')}</div>
          <div class="small muted">${todayRec && todayRec.clockIn ? esc(todayRec.locationName || '') : t('clock.notIn')}</div>
        </div>
        <div style="text-align:right;">
          <div style="font-weight:800; font-size:14px;">${todayRec && todayRec.clockIn ? esc(String(todayRec.clockIn).slice(0, 5)) : '--:--'}</div>
          ${todayRec && todayRec.clockIn ? '<div class="small" style="color:var(--success); font-weight:700;">' + t('v2.success') + '</div>' : ''}
        </div>
      </div>
      <div class="v2-actrow">
        <span class="v2-act-ic" style="background:var(--surface-variant); color:var(--text-muted);">${msi('logout', 18)}</span>
        <div style="flex:1; min-width:0;">
          <div style="font-weight:700; font-size:13.5px;">${t('v2.outTime')}</div>
          <div class="small muted">${todayRec && todayRec.clockOut ? esc(todayRec.locationName || '') : (outSchedTime ? t('v2.outSched', outSchedTime) : t('v2.waitOut'))}</div>
        </div>
        <div style="text-align:right;">
          <div style="font-weight:800; font-size:14px;">${todayRec && todayRec.clockOut ? esc(String(todayRec.clockOut).slice(0, 5)) : '--:--'}</div>
          ${todayRec && todayRec.clockOut ? '<div class="small" style="color:var(--success); font-weight:700;">' + t('v2.success') + '</div>' : '<div class="small muted">' + t('v2.waitOut') + '</div>'}
        </div>
      </div>
    </div>`;
  const ootCard = attSettings().outOfTownEnabled !== false ? `
    <div class="card" style="border-left:4px solid #d97706;">
      <div class="card-title">${msi('local_taxi', 18)} ${t('att.ootCard')}</div>
      <p class="small muted" style="line-height:1.6;">${t('att.ootDesc')}</p>
      <button class="btn btn-outline btn-block" onclick="openOutOfTownSheet()">${t('oot.title')}</button>
      <div id="ootList" style="margin-top:10px;"><div class="small muted">${t('att.ootLoading')}</div></div>
    </div>` : '';
  const myPlans = vpRes.success && Array.isArray(vpRes.data) ? vpRes.data : [];
  const myVisitAtt = vattRes.success && Array.isArray(vattRes.data) ? vattRes.data : [];
  const visitCard = `
    <div class="card" style="border-left:4px solid #0ea5e9;">
      <div class="card-title">${msi('my_location', 18)} ${t('att.visitTitle')}</div>
      ${myPlans.length ? myPlans.map(({ assignment: a, group: g, points }) => {
        const open = myVisitAtt.find(v => v.groupId === g.id && (v.status === 'IN_RADIUS' || v.status === 'UNVALIDATED') && !v.checkOutTime);
        return `<div style="margin-top:8px;"><div style="font-weight:700; font-size:13.5px;">${esc(g.name)}</div><div class="small muted" style="margin-top:2px;">${esc(a.startDate || '-')} s/d ${esc(a.endDate || '-')}</div>
        ${(points || []).map(p => `<div class="list-row"><div style="flex:1;"><div style="font-weight:700; font-size:13.5px;">${esc(p.title)}</div><div class="small muted" style="margin-top:2px;">${esc(p.address || '-')}${t('att.visitRadius')}${p.radiusM}${t('att.visitRadiusUnit')}</div></div>
        ${open && open.pointId === p.id ? `<button class="btn btn-outline" onclick="visitPlanCheckOut('${open.id}')">${t('visit.checkOut')}</button>` : `<button class="btn btn-outline" onclick="visitPlanCheckIn('${p.id}')">${t('visit.checkIn')}</button>`}</div>`).join('') || '<div class="empty">' + t('att.visitNoPoints') + '</div>'}</div>`;
      }).join('') : '<div class="empty">' + t('att.visitNone') + '</div>'}
    </div>`;
  box.innerHTML = `
    ${locHero}
    ${clockCard}
    ${liveGeoCard}
    ${clockAction}
    ${todayAct}
    ${ootCard}
    ${visitCard}
    ${shiftCard}
    <div class="stat-grid">
      <div class="stat-box" style="background:#fff; border:1px solid var(--outline);"><div class="num">${thisMonth.length}</div><div class="lbl">${t('att.monthDays')}</div></div>
      <div class="stat-box" style="background:#fff; border:1px solid var(--outline);"><div class="num">${present}</div><div class="lbl">${t('att.monthDone')}</div></div>
    </div>
    <div class="card">
      <div class="card-title">${msi('history', 18)} ${t('att.history')}</div>
      ${sorted.length ? sorted.slice(0, 31).map(a => `
        <div class="list-row">
          <span class="v2-act-ic">${msi('check_circle', 18, true)}</span>
          <div style="flex:1; min-width:0;">
            <div style="font-weight:700; font-size:13.5px;">${fmtDate(a.date)}</div>
            <div class="small muted" style="margin-top:2px;">${t('att.inLabel')}${esc(a.clockIn || '-')}${t('att.outLabel')}${esc(a.clockOut || t('att.outPending'))}</div>
            <div style="margin-top:5px;">${geoBadge(a.geoStatus)}${gpsFlagsBadge(a)}${a.locationName ? '<div class="small muted" style="margin-top:3px;">' + esc(a.locationName) + (a.distanceM != null ? ' • ' + a.distanceM + t('att.distFrom') : '') + (a.placementName ? t('att.placementLabel') + esc(a.placementName) : '') + '</div>' : ''}</div>
          </div>
        </div>`).join('') : '<div class="empty">' + t('att.noHistory') + '</div>'}
    </div>
    <p class="small muted" style="line-height:1.6;">${t('att.footer')}</p>`;
  loadOutOfTownList();
  startClock();
  startLiveGeo();
}
/* ============================== HARI LIBUR ============================== */
async function openTeamCalendar() {
  openSheet('<div class="spinner"></div>');
  const month = new Date().toISOString().slice(0, 7);
  const res = await api('/api/requests/calendar?month=' + month);
  if (!res.success) { openSheet('<div class="sheet-title">' + t('cal.title') + '</div><p class="sheet-sub">' + t('cal.loadFail') + '</p><button class="btn btn-outline btn-block" onclick="closeSheet()">' + t('common.close') + '</button>'); return; }
  const entries = res.data.entries || [];
  const holidays = res.data.holidays || [];
  const monthLabel = new Date(month + '-02T00:00:00').toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
  openSheet(`
    <div class="sheet-title">${t('cal.title')} — ${esc(monthLabel)}</div>
    <p class="sheet-sub">${t('cal.sub')}</p>
    ${entries.length ? entries.map(e => `
      <div class="list-row">
        <div class="row-ico" style="background:${e.type === 'PERMISSION' ? '#fee2e2' : '#dbeafe'}; color:${e.type === 'PERMISSION' ? '#b91c1c' : '#1d4ed8'};"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg></div>
        <div class="row-main"><div class="row-title">${esc(e.employeeName)}</div><div class="row-sub">${esc(reqTypeText(e))} • ${fmtDateID(e.startDate)}${t('common.to')}${fmtDateID(e.endDate)}${e.leaveDays ? t('cal.workdays', e.leaveDays) : ''}</div></div>
      </div>`).join('') : '<p class="sheet-sub">' + t('cal.none') + '</p>'}
    ${holidays.length ? '<div style="font-weight:700; font-size:14px; margin:14px 0 6px;">' + t('cal.holidays') + '</div>' + holidays.map(h => '<div class="kv"><span>' + esc(h.name) + '</span><span>' + fmtDateID(h.date) + '</span></div>').join('') : ''}
    <button class="btn btn-outline btn-block" style="margin-top:12px;" onclick="closeSheet()">${t('common.close')}</button>`);
}

/* ============================== WARTA -> LONCENG & LIBUR ============================== */
async function openHolidays() {
  openSheet('<div class="spinner"></div>');
  const hRes = await api('/api/holidays');
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
  const holidays = (hRes.success ? (hRes.data || []) : [])
    .filter(h => h.date >= todayStr)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  M.cache.holidays = holidays;
  openSheet(`
    <div class="sheet-title">${t('hol.title')}</div>
    <p class="sheet-sub">${t('hol.sub')}</p>
    ${holidays.length ? holidays.slice(0, 15).map(h => `
      <div class="list-row">
        <div class="avatar" style="border-radius:14px; font-size:12px;">${esc(String(h.date).slice(8, 10))}</div>
        <div style="flex:1; min-width:0;">
          <div style="font-weight:700; font-size:13.5px;">${esc(h.name)}</div>
          <div class="small muted">${fmtDate(h.date)}</div>
        </div>
        <span class="badge ${h.type === 'JOINT_LEAVE' ? 'badge-pending' : 'badge-info'}">${h.type === 'JOINT_LEAVE' ? t('hol.joint') : t('hol.national')}</span>
      </div>`).join('') : '<div class="empty">' + t('hol.none') + '</div>'}
    <button class="btn btn-outline btn-block" style="margin-top:12px;" onclick="closeSheet()">${t('common.close')}</button>`);
}

/* ============================== PROFIL ============================== */
/* ============ FOTO PROFIL MOBILE ============
   Paritas dengan web changeProfilePhoto: PUT /api/employees/:id {avatar}.
   Kompres klien (sisi terpanjang 512px, JPEG 0.85) + pratinjau sebelum simpan. */
function previewMobilePhoto(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) return snack(t('photo.invalid'));
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const MAX = 512;
      const scale = Math.min(1, MAX / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      M.pendingAvatar = canvas.toDataURL('image/jpeg', 0.85);
      openSheet(`
        <div class="sheet-title">${t('photo.title')}</div>
        <p class="sheet-sub">${t('photo.preview')}</p>
        <div style="text-align:center; margin-bottom:14px;"><img src="${M.pendingAvatar}" style="width:150px; height:150px; border-radius:50%; object-fit:cover;" alt="Pratinjau"></div>
        <div style="display:flex; gap:10px;">
          <button class="btn btn-outline" style="flex:1;" onclick="closeSheet()">${t('common.cancel')}</button>
          <button class="btn btn-primary" style="flex:1;" id="savePhotoBtn" onclick="saveMobilePhoto(this)">${t('photo.save')}</button>
        </div>`);
    };
    img.onerror = () => snack(t('photo.readFail'));
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}
async function saveMobilePhoto(btn) {
  btn.disabled = true; btn.textContent = t('auth.saving');
  const res = await api('/api/employees/me/avatar', {
    method: 'PUT', body: JSON.stringify({ avatar: M.pendingAvatar })
  });
  if (res.success) {
    M.user = { ...M.user, avatar: M.pendingAvatar };
    M.pendingAvatar = null;
    closeSheet();
    updateAppbarAvatar();
    snack(t('photo.saved'));
    renderProfile();
  } else {
    btn.disabled = false; btn.textContent = t('photo.save');
    snack(res.message || t('photo.saveFail'));
  }
}

async function renderProfile() {
  const u = M.user;
  if (!M.cache.placement) {
    const pRes = await api('/api/attendance/my-placement');
    if (pRes.success) M.cache.placement = pRes.data;
  }
  const pl = M.cache.placement;
  const placementLabel = pl ? (pl.mode === 'PLACEMENT' && pl.placement ? pl.placement.name : pl.mode === 'ALL' ? t('prof.placementAll') : pl.usingFallbackOffice ? pl.fallbackOfficeName : t('prof.placementNone')) : '-';
  const fam = Array.isArray(u.familyMembers) ? u.familyMembers : [];
  $('#tabContent').innerHTML = `
    <div class="card" style="text-align:center; padding-top:26px;">
      <div class="profile-pic-wrap">
        <div class="avatar" style="width:78px; height:78px; font-size:26px; margin:0 auto 12px; position:relative;">${esc(initials(u.name))}${u.avatar ? '<img src="' + esc(u.avatar) + '" alt="Foto profil" style="position:absolute; inset:0;" onerror="this.remove()">' : ''}</div>
        <label class="profile-pic-cam" title="${t('photo.changeTitle')}">
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z"/><path d="M9 2 7.17 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3.17L15 2H9zm3 15a5 5 0 1 1 0-10 5 5 0 0 1 0 10z"/></svg>
          <input type="file" accept="image/*" style="display:none;" onchange="previewMobilePhoto(event)">
        </label>
      </div>
      <div style="font-size:18px; font-weight:800;">${esc(u.name)}</div>
      <div class="small muted" style="margin-top:3px;">${esc(u.roleTitle || '')}</div>
      <div style="margin-top:10px;"><span class="badge badge-info">${esc(u.role)}</span> <span class="badge badge-neutral">${esc(u.department || '')}</span></div>
    </div>
    <div class="card">
      <div class="card-title">${t('prof.data')}</div>
      <div class="kv"><span>${t('prof.nik')}</span><span>${esc(u.nik || '-')}</span></div>
      <div class="kv"><span>${t('prof.email')}</span><span>${esc(u.email || '-')}</span></div>
      <div class="kv"><span>${t('prof.dept')}</span><span>${esc(u.department || '-')}</span></div>
      <div class="kv"><span>${t('prof.placement')}</span><span>${esc(placementLabel)}</span></div>
      <div class="kv"><span>${t('prof.leaveLeft')}</span><span>${esc(u.leaveBalance ?? '-')} ${t('prof.days')}</span></div>${(u.leaveDebt || 0) > 0 ? '<div class="kv"><span>' + t('prof.leaveDebt') + '</span><span>' + esc(u.leaveDebt) + ' ' + t('prof.days') + '</span></div>' : ''}
      <div class="kv"><span>${t('prof.marital')}</span><span>${esc(u.maritalStatus || '-')}</span></div>
      <div class="kv"><span>${t('prof.family')}</span><span>${fam.length} ${t('prof.people')}</span></div>
    </div>
    ${fam.length ? `
    <div class="card">
      <div class="card-title">${t('prof.familyTitle')}</div>
      ${fam.map(f => `
        <div class="list-row">
          <div class="avatar">${esc(initials(f.name))}</div>
          <div style="flex:1; min-width:0;">
            <div style="font-weight:700; font-size:13.5px;">${esc(f.name)}</div>
            <div class="small muted">${esc(f.relation || '')}</div>
          </div>
        </div>`).join('')}
    </div>` : ''}
    <div class="card" style="padding:8px 18px;">
      <div class="list-row" style="cursor:pointer;" onclick="openPayslip()"><div style="flex:1; font-weight:600; font-size:14px;">${t('prof.payslip')}</div><span class="muted">›</span></div>
      <div class="list-row" style="cursor:pointer;" onclick="openKpi()"><div style="flex:1; font-weight:600; font-size:14px;">${t('prof.kpi')}</div><span class="muted">›</span></div>
      <div class="list-row" style="cursor:pointer;" onclick="openLetters()"><div style="flex:1; font-weight:600; font-size:14px;">${t('prof.letters')}</div><span class="muted">›</span></div>
      <div class="list-row" style="cursor:pointer;" onclick="openChangePassword()"><div style="flex:1; font-weight:600; font-size:14px;">${t('prof.changePw')}</div><span class="muted">›</span></div>
      ${isHRUser() ? '<div class="list-row" style="cursor:pointer;" onclick="openAttSettings()"><div style="flex:1; font-weight:600; font-size:14px;">' + t('prof.attSettings') + '</div><span class="muted">›</span></div>' : ''}
    </div>
    <div class="card">
      <div class="card-title">${t('prof.language')}</div>
      <div class="small muted" style="margin-bottom:10px;">${t('prof.languageNote')}</div>
      <div style="display:flex; gap:8px;">
        ${['id', 'en', 'zh'].map(l => '<button class="btn ' + (curLang() === l ? 'btn-primary' : 'btn-outline') + '" style="flex:1;" onclick="setLang(\'' + l + '\')">' + LANGS[l] + '</button>').join('')}
      </div>
    </div>
    <button class="btn btn-block" style="background:var(--danger-bg); color:var(--danger); padding:14px;" onclick="doLogout(true)">${t('prof.logout')}</button>
    <p class="small muted" style="text-align:center; margin-top:14px;">${t('prof.footer')}</p>`;
}
function openChangePassword() {
  openSheet(`
    <div class="sheet-title">${t('prof.changePw')}</div>
    <p class="sheet-sub">${t('cp.note')}</p>
    <form onsubmit="submitChangePassword(event)">
      <div class="field"><label for="mCpCurrent">${t('cp.current')}</label><input id="mCpCurrent" type="password" required></div>
      <div class="field"><label for="mCpNew">${t('cp.new')}</label><input id="mCpNew" type="password" minlength="8" required></div>
      <div class="field"><label for="mCpConfirm">${t('cp.confirm')}</label><input id="mCpConfirm" type="password" minlength="8" required></div>
      <div style="display:flex; gap:8px;">
        <button type="button" class="btn btn-outline" style="flex:1;" onclick="closeSheet()">${t('common.cancel')}</button>
        <button type="submit" class="btn btn-primary" style="flex:1;">${t('common.save')}</button>
      </div>
    </form>`);
}
async function submitChangePassword(e) {
  e.preventDefault();
  if ($('#mCpNew').value !== $('#mCpConfirm').value) { snack(t('auth.pwConfirmMismatch')); return; }
  const res = await api('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword: $('#mCpCurrent').value, newPassword: $('#mCpNew').value })
  });
  closeSheet();
  snack(res.message || (res.success ? t('auth.pwChangedShort') : t('auth.pwChangeFailShort')));
}

/* ============================== NOTIFIKASI & PENGUMUMAN ============================== */
async function openNotifications() {
  openSheet('<div class="spinner"></div>');
  const [nRes, anRes] = await Promise.all([api('/api/notifications'), api('/api/announcements')]);
  const list = nRes.success ? (nRes.data || []) : [];
  const anns = anRes.success ? (anRes.data || []) : [];
  M.cache.notifications = list;
  M.cache.announcements = anns;
  const readAnn = readAnnIds();
  const unreadCount = list.filter(n => !n.isRead).length + anns.filter(a => !isAnnRead(a, readAnn)).length;
  openSheet(`
    <div class="sheet-title">${t('notif.title')}</div>
    <p class="sheet-sub">${t('notif.unread', unreadCount)}</p>
    <div style="font-weight:700; font-size:14px; margin:6px 0 2px;">${t('notif.forYou')}</div>
    ${list.length ? list.map(n => `
      <div class="list-row" style="align-items:flex-start;">
        <div class="avatar" style="width:38px; height:38px; font-size:13px; ${n.isRead ? 'background:var(--surface-variant); color:var(--text-muted);' : ''}">🔔</div>
        <div style="flex:1; min-width:0;">
          <div style="font-weight:${n.isRead ? '600' : '800'}; font-size:13.5px;">${esc(n.title || t('notif.fallback'))}</div>
          <div class="small muted" style="line-height:1.5; margin-top:2px;">${esc(n.message || '')}</div>
          <div class="small muted" style="margin-top:3px;">${fmtDateTime(n.createdAt)}</div>
        </div>
        ${n.isRead ? '' : '<span style="width:9px; height:9px; border-radius:50%; background:var(--primary); flex:none; margin-top:6px;"></span>'}
      </div>`).join('') : '<div class="empty">' + t('notif.nonePersonal') + '</div>'}
    <div style="font-weight:700; font-size:14px; margin:18px 0 2px;">${t('notif.company')}</div>
    ${anns.length ? anns.map(a => `
      <div style="padding:10px 0; border-bottom:1px solid var(--outline);">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <span class="badge badge-info">${esc(a.category || t('ann.general'))}</span>
          <span style="display:flex; align-items:center; gap:6px;"><span class="small muted">${esc(a.publishedAt || '')}</span>${isAnnRead(a, readAnn) ? '' : '<span style="width:9px; height:9px; border-radius:50%; background:var(--primary);"></span>'}</span>
        </div>
        <div style="font-weight:700; font-size:14px; margin:6px 0 4px; line-height:1.4;">${esc(a.title)}</div>
        <div class="small" style="line-height:1.6; color:#334155;">${esc(a.content || '')}</div>
        ${a.author ? '<div class="small muted" style="margin-top:5px;">— ' + esc(a.author) + '</div>' : ''}
      </div>`).join('') : '<div class="empty">' + t('ann.none') + '</div>'}
    ${unreadCount ? '<button class="btn btn-tonal btn-block" style="margin-top:14px;" onclick="markAllRead()">' + t('notif.markAll') + '</button>' : ''}
    <button class="btn btn-outline btn-block" style="margin-top:10px;" onclick="closeSheet()">${t('common.close')}</button>`);
}
async function markAllRead() {
  // 26 Okt 2026: tandai di SERVER dulu (pengumuman kini terekam di server
  // via read-all, bukan hanya localStorage). Hanya bila SEMUA sukses →
  // simpan localStorage, tutup sheet, refresh badge, snack sukses. Bila
  // ada yang gagal → snack error yang jelas dan JANGAN mengklaim sudah
  // dibaca (perilaku lama selalu menampilkan snack sukses walau gagal —
  // itu bug kedua yang ikut diperbaiki di sini).
  const [nRes, aRes] = await Promise.all([
    api('/api/notifications/read-all', { method: 'POST' }),
    api('/api/announcements/read-all', { method: 'POST' })
  ]);
  const failed = [];
  if (!nRes.success) failed.push(t('notif.failPersonal'));
  if (!aRes.success) failed.push(t('notif.failAnn'));
  if (failed.length) {
    const detail = (!nRes.success && nRes.message) || (!aRes.success && aRes.message) || 'coba lagi.';
    snack(t('notif.markFailA') + failed.join(' & ') + t('notif.markFailB') + detail);
    refreshBadges();
    return;
  }
  const ids = (M.cache.announcements || []).map(a => a.id);
  localStorage.setItem('xerahrs_m_read_ann', JSON.stringify(ids));
  closeSheet();
  refreshBadges();
  snack(t('notif.markOk'));
}

/* ============================== SLIP GAJI ============================== */
function toggleSlipThp(btn) {
  const v = document.getElementById('slipThpValue');
  if (!v || !btn) return;
  const hidden = v.dataset.hidden === '1';
  const ic = btn.querySelector('.material-symbols-outlined');
  if (hidden) {
    v.textContent = btn.dataset.thp || v.textContent;
    v.dataset.hidden = '';
    if (ic) ic.textContent = 'visibility';
  } else {
    v.textContent = 'Rp ••••••••';
    v.dataset.hidden = '1';
    if (ic) ic.textContent = 'visibility_off';
  }
}
async function openPayslip(period) {
  openSheet('<div class="spinner"></div>');
  const res = await api('/api/payroll/my-slip' + (period ? '?period=' + encodeURIComponent(period) : ''));
  if (!res.success) {
    // Gerbang PIN slip (A8): setup bila belum ada PIN, verifikasi bila sesi belum terbuka.
    if (res.details && res.details.pinSetupRequired) {
      openSheet(`
      <div class="sheet-title">${t('pin.setupTitle')}</div>
      <p class="sheet-sub">${t('pin.setupDesc')}</p>
      <form onsubmit="return submitSlipPinSetup(event)">
        <div class="field"><label for="slipPinNew">${t('pin.new')}</label><input id="slipPinNew" type="password" inputmode="numeric" required></div>
        <div class="field"><label for="slipPinConfirm">${t('pin.confirm')}</label><input id="slipPinConfirm" type="password" inputmode="numeric" required></div>
        <div class="field"><label for="slipPinPassword">${t('pin.current')}</label><input id="slipPinPassword" type="password" autocomplete="current-password" required></div>
        <button class="btn btn-primary btn-block" style="padding:14px;">${t('pin.createBtn')}</button>
      </form>`);
      return;
    }
    if (res.details && res.details.pinRequired) {
      openSheet(`
      <div class="sheet-title">${t('pin.lockTitle')}</div>
      <p class="sheet-sub">${t('pin.lockDesc')}</p>
      <form onsubmit="return submitSlipPinVerify(event)">
        <div class="field"><label for="slipPinVerify">${t('pin.verifyLabel')}</label><input id="slipPinVerify" type="password" inputmode="numeric" required></div>
        <button class="btn btn-primary btn-block" style="padding:14px;">${t('pin.openBtn')}</button>
      </form>`);
      return;
    }
    openSheet(`
      <div class="sheet-title">${t('pin.errTitle')}</div>
      <p class="sheet-sub">${esc(res.message || 'Slip gaji belum tersedia.')}</p>
      <button class="btn btn-outline btn-block" onclick="closeSheet()">${t('common.close')}</button>`);
    return;
  }
  const s = res.data.slip;
  const periods = res.data.availablePeriods || [res.data.period];
  const earn = [
    ['Gaji Pokok', s.baseSalary], ['Tunjangan Jabatan', s.posAllowance], ['Tunjangan Makan', s.mealAllowance],
    ['Tunjangan Transport', s.transportAllowance], ['Uang Lembur', s.overtimePay], ['THR', s.thr], ['Bonus', s.bonus]
  ].filter(([, v]) => Number(v) > 0);
  const ded = [
    ['Potongan Ketidakhadiran (Alfa)', s.alfaDeduction], ['BPJS Ketenagakerjaan (JHT+JP)', s.bpjsTK],
    ['BPJS Kesehatan', s.bpjsKes], ['PPh 21' + (s.pph21Rate ? ' (' + s.pph21Rate + ')' : ''), s.pph21], ['Potongan Lainnya', s.deductionsOther]
  ].filter(([, v]) => Number(v) > 0);
  const acctDigits = String(s.bankAccountNumber || '').replace(/\D/g, '');
  const transferLine = s.bankName && acctDigits ? '<div class="thp-sub">Ditransfer ke ' + esc(s.bankName) + ' •••• ' + esc(acctDigits.slice(-4)) + '</div>' : '';
  openSheet(`
    <div class="sheet-title">Slip Gaji Resmi</div>
    <p class="sheet-sub">Periode ${esc(res.data.period)} • Diterbitkan ${fmtDate(res.data.publishedAt)} oleh ${esc(res.data.publishedBy || 'Finance')}</p>
    <div class="thp-card">
      <div class="thp-main">
        <div class="thp-label"><span class="material-symbols-outlined" style="font-size:15px;">payments</span>Take Home Pay • ${esc(res.data.period)}</div>
        <div class="thp-value" id="slipThpValue">${rp(s.takeHomePay)}</div>
        <div class="thp-sub">${esc(s.name)}</div>
        ${transferLine}
      </div>
      <button type="button" class="thp-eye" data-thp="${esc(rp(s.takeHomePay))}" onclick="toggleSlipThp(this)" aria-label="Tampilkan / sembunyikan nominal"><span class="material-symbols-outlined">visibility</span></button>
    </div>
    <div class="kv"><span>Nama</span><span>${esc(s.name)}</span></div>
    <div class="kv"><span>NIK</span><span>${esc(s.nik || '-')}</span></div>
    <div class="kv"><span>Rekening</span><span>${esc(s.bankName || '-')} ${esc(s.bankAccountNumber || '')}</span></div>
    <div class="kv"><span>Hari Kerja / Hadir</span><span>${esc(s.workingDays)} / ${esc(s.presentCount)}</span></div>
    <div class="slip-sec-head"><span>Pendapatan</span><span class="slip-total-pos">${rp(s.grossSalary)}</span></div>
    ${earn.map(([k, v]) => '<div class="kv"><span>' + esc(k) + '</span><span>' + rp(v) + '</span></div>').join('')}
    <div class="slip-sec-head"><span>Potongan</span><span class="slip-total-neg">- ${rp(s.totalDeductions)}</span></div>
    ${ded.length ? ded.map(([k, v]) => '<div class="kv"><span>' + esc(k) + '</span><span>- ' + rp(v) + '</span></div>').join('') : '<div class="small muted">Tidak ada potongan.</div>'}
    <div style="background:var(--primary-container); border-radius:16px; padding:16px; margin-top:16px; display:flex; justify-content:space-between; align-items:center;">
      <span style="font-weight:700; color:var(--on-primary-container);">Take Home Pay</span>
      <span style="font-weight:800; font-size:18px; color:var(--on-primary-container);">${rp(s.takeHomePay)}</span>
    </div>
    ${s.notes ? '<p class="small muted" style="margin-top:12px; line-height:1.6;">Catatan: ' + esc(s.notes) + '</p>' : ''}
    ${periods.length > 1 ? '<div style="font-weight:700; font-size:14px; margin:18px 0 4px;">Riwayat Slip Sebelumnya</div><div id="slipHistory"><div class="spinner"></div></div>' : ''}
    <button class="btn btn-outline btn-block" style="margin-top:14px;" onclick="closeSheet()">${t('common.close')}</button>`);
  if (periods.length > 1) loadSlipHistory(res.data.period, periods);
}
const SLIP_MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
function slipPeriodLabel(period) {
  const m = String(period || '').match(/^(\d{4})-(\d{2})/);
  if (!m) return String(period || '');
  return (SLIP_MONTHS[Number(m[2]) - 1] || m[2]) + ' ' + m[1];
}
async function loadSlipHistory(currentPeriod, periods) {
  const box = document.getElementById('slipHistory');
  if (!box) return;
  const others = periods.filter(p => p !== currentPeriod).slice(0, 6);
  const rows = [];
  for (const p of others) {
    try {
      const r = await api('/api/payroll/my-slip?period=' + encodeURIComponent(p));
      if (r.success && r.data && r.data.slip) {
        rows.push({ period: p, thp: r.data.slip.takeHomePay, publishedAt: r.data.publishedAt });
      }
    } catch (_) { /* periode yang gagal dimuat dilewati */ }
  }
  if (!document.getElementById('slipHistory')) return;
  box.innerHTML = rows.length ? rows.map(x => `
    <div class="fin-row" style="cursor:pointer;" onclick="openPayslip('${esc(x.period)}')">
      ${msi('calendar_month', 20)}
      <div style="flex:1; min-width:0;">
        <div style="font-weight:700; font-size:13.5px;">${esc(slipPeriodLabel(x.period))}</div>
        <div class="small muted">${rp(x.thp)} • Diterbitkan ${fmtDate(x.publishedAt)}</div>
      </div>
      ${msi('chevron_right', 20)}
    </div>`).join('') : '<div class="empty">Belum ada slip periode sebelumnya.</div>';
}

/* ============================== MOOD HARIAN ============================== */
const MOOD_LEVELS = ['GREAT', 'GOOD', 'NEUTRAL', 'BAD', 'TERRIBLE'];
const MOOD_ICONS = { GREAT: 'sentiment_very_satisfied', GOOD: 'sentiment_satisfied', NEUTRAL: 'sentiment_neutral', BAD: 'sentiment_dissatisfied', TERRIBLE: 'sentiment_very_dissatisfied' };
function moodIcon(entry) { return entry && MOOD_ICONS[entry.mood] ? MOOD_ICONS[entry.mood] : 'sentiment_satisfied'; }
let moodPick = null;
function moodPickSet(v) {
  moodPick = v;
  document.querySelectorAll('.mood-opt').forEach(b => b.classList.toggle('on', b.dataset.mood === v));
}
async function openMoodSheet() {
  const cur = M.cache.myMood;
  moodPick = cur ? cur.mood : null;
  openSheet(`
    <div class="sheet-title" style="display:flex; align-items:center; gap:8px;">${msi('sentiment_satisfied', 22)}<span>${t('mood.title')}</span></div>
    <p class="sheet-sub">${t('mood.q')}</p>
    <div class="mood-row">
      ${MOOD_LEVELS.map(v => '<button type="button" class="mood-opt' + (moodPick === v ? ' on' : '') + '" data-mood="' + v + '" onclick="moodPickSet(\'' + v + '\')">' + msi(MOOD_ICONS[v], 28) + '<span>' + t('mood.' + v) + '</span></button>').join('')}
    </div>
    <div class="field">
      <label for="moodNote">${t('mood.note')}</label>
      <input id="moodNote" maxlength="250" placeholder="${t('mood.notePh')}" value="${cur ? esc(cur.note || '') : ''}">
    </div>
    <button class="btn btn-primary btn-block" style="padding:13px;" onclick="submitMood(this)">${t('mood.save')}</button>
    <div style="font-weight:700; font-size:14px; margin:18px 0 4px;">${t('mood.history')}</div>
    <div id="moodHistory"><div class="spinner"></div></div>
    ${isHRUser() ? '<div style="font-weight:700; font-size:14px; margin:18px 0 4px;">' + t('mood.team') + '</div><div id="moodTeam"><div class="spinner"></div></div>' : ''}
    <button class="btn btn-outline btn-block" style="margin-top:14px;" onclick="closeSheet()">${t('common.close')}</button>`);
  const hRes = await api('/api/mood/mine');
  const hEl = document.getElementById('moodHistory');
  if (hEl) {
    const rows = hRes.success ? (hRes.data || []) : [];
    hEl.innerHTML = rows.length
      ? rows.slice(0, 14).map(r => '<div class="mood-hist-row">' + msi(MOOD_ICONS[r.mood] || 'sentiment_neutral', 20) + '<span style="flex:1;">' + fmtDate(r.date) + '</span><span class="muted">' + t('mood.' + r.mood) + '</span></div>').join('')
      : '<div class="empty">' + t('mood.empty') + '</div>';
  }
  if (isHRUser()) {
    const tRes = await api('/api/mood/overview');
    const tEl = document.getElementById('moodTeam');
    if (tEl && tRes.success && tRes.data) {
      const d = tRes.data;
      const chips = MOOD_LEVELS.map(v => '<span class="badge badge-info mood-chip">' + msi(MOOD_ICONS[v], 14) + '<span>' + (d.counts[v] || 0) + '</span></span>').join('');
      const entries = (d.entries || []).map(en => '<div class="mood-hist-row">' + msi(MOOD_ICONS[en.mood] || 'sentiment_neutral', 20) + '<span style="flex:1;">' + esc(en.employeeName) + (en.department ? ' <span class="muted">• ' + esc(en.department) + '</span>' : '') + (en.note ? '<br><span class="small muted">“' + esc(en.note) + '”</span>' : '') + '</span><span class="muted">' + t('mood.' + en.mood) + '</span></div>').join('');
      tEl.innerHTML = '<p class="sheet-sub">' + t('mood.teamCount', { n: d.total, total: d.activeEmployees }) + '</p><div class="mood-counts">' + chips + '</div>' + entries;
    } else if (tEl) {
      tEl.innerHTML = '<div class="empty">' + t('mood.empty') + '</div>';
    }
  }
}
async function submitMood(btn) {
  if (!moodPick) { snack(t('mood.pickFirst')); return; }
  btn.disabled = true; btn.textContent = t('common.processing');
  const res = await api('/api/mood', {
    method: 'POST',
    body: JSON.stringify({ mood: moodPick, note: document.getElementById('moodNote').value.trim() })
  });
  btn.disabled = false; btn.textContent = t('mood.save');
  if (!res.success) { snack(res.message || t('appr.decFail')); return; }
  M.cache.myMood = res.data;
  closeSheet();
  snack(res.message);
  if (M.tab === 'home') renderHome();
}

/* ============================== KPI ============================== */
async function openKpi() {
  openSheet('<div class="spinner"></div>');
  const res = await api('/api/kpi');
  const list = res.success ? (res.data || []) : [];
  if (!list.length) {
    openSheet('<div class="sheet-title">' + t('kpi.sheetTitle') + '</div><p class="sheet-sub">' + t('kpi.empty') + '</p><button class="btn btn-outline btn-block" onclick="closeSheet()">' + t('common.close') + '</button>');
    return;
  }
  openSheet(`
    <div class="sheet-title">${t('prof.kpi')}</div>
    <p class="sheet-sub">${t('kpi.sub')}</p>
    ${list.map(k => `
      <div class="kpi-card">
        <div class="kpi-head">
          <div style="flex:none;">
            <div class="kpi-score">${esc(k.score)}<span class="kpi-score-max"> / 100</span></div>
            <div class="kpi-grade">Grade ${esc(k.grade || '-')}</div>
          </div>
          <div class="kpi-meta">
            <span class="badge" style="background:rgba(255,255,255,.18); color:#fff;">${esc(k.period || '')}</span>
            <div class="small" style="opacity:.88; margin-top:6px;">${t('kpi.reviewedBy')}${esc(k.reviewerName || '-')} • ${fmtDate(k.reviewDate)}</div>
          </div>
        </div>
        ${(k.goals || []).map(g => `
          <div class="kpi-goal">
            <span class="material-symbols-outlined kpi-goal-ico">flag</span>
            <div style="flex:1; min-width:0;">
              <div style="display:flex; justify-content:space-between; gap:8px; font-size:13px;"><span style="font-weight:600;">${esc(g.name)}</span><span class="badge badge-info">${t('kpi.weight')}${esc(g.weight)}${t('kpi.weightUnit')}</span></div>
              <div class="small muted" style="margin-top:2px;">${t('kpi.targetA')}${esc(g.target)}${t('kpi.achievedA')}${esc(g.achieved)}</div>
            </div>
          </div>`).join('')}
        ${k.feedback ? '<div class="kpi-feedback"><div class="kpi-feedback-label">' + msi('rate_review', 15) + '<span>' + t('kpi.feedback') + '</span></div><div class="small" style="line-height:1.6;">' + esc(k.feedback) + '</div></div>' : ''}
      </div>`).join('')}
    <button class="btn btn-outline btn-block" onclick="closeSheet()">${t('common.close')}</button>`);
}

/* ============================== DIREKTORI ============================== */
/* ============================== SURAT ============================== */
let letAll = [];
let letFilter = 'all';
let letQuery = '';
function letGroup(l) {
  const s = String(l.type || '');
  if (/tugas|perjalanan|sppd/i.test(s)) return 'tugas';
  if (/kontrak|perjanjian|pkwt/i.test(s)) return 'kontrak';
  if (/keterangan|rekomendasi|penghasilan/i.test(s)) return 'resmi';
  return 'other';
}
const LET_ICONS = { resmi: 'badge', tugas: 'flight_takeoff', kontrak: 'gavel', other: 'description' };
async function openLetters() {
  openSheet('<div class="spinner"></div>');
  const res = await api('/api/letters?employeeId=' + encodeURIComponent(M.user.id));
  letAll = res.success ? (res.data || []) : [];
  letFilter = 'all';
  letQuery = '';
  openSheet(`
    <div class="sheet-title" style="display:flex; align-items:center; gap:8px;">${msi('mail', 22)}<span>${t('let.sheetTitle')}</span></div>
    <p class="sheet-sub">${t('let.sub')}</p>
    <div class="field" style="margin-bottom:10px;">
      <div class="input-ico">
        <span class="material-symbols-outlined input-ico-lead">search</span>
        <input id="letSearch" type="text" placeholder="${t('let.searchPh')}" oninput="letQuery=this.value; renderLettersList();">
      </div>
    </div>
    <div class="fchip-row" id="letChips"></div>
    <div id="letList"></div>
    <p class="auth-note" style="margin-top:12px;"><span class="material-symbols-outlined" style="font-size:16px;">info</span><span>${t('let.reqNote')}</span></p>
    <button class="btn btn-outline btn-block" onclick="closeSheet()">${t('common.close')}</button>`);
  renderLettersList();
}
function renderLettersList() {
  const chipsEl = document.getElementById('letChips');
  const listEl = document.getElementById('letList');
  if (!chipsEl || !listEl) return;
  const counts = { all: letAll.length, resmi: 0, tugas: 0, kontrak: 0, other: 0 };
  letAll.forEach(l => { counts[letGroup(l)] += 1; });
  const chip = (v, lbl) => '<button type="button" class="fchip' + (letFilter === v ? ' on' : '') + '" onclick="letFilter=\'' + v + '\'; renderLettersList();">' + lbl + ' (' + counts[v] + ')</button>';
  chipsEl.innerHTML = chip('all', t('let.fAll')) + chip('resmi', t('let.fResmi')) + chip('tugas', t('let.fTugas')) + chip('kontrak', t('let.fKontrak')) + chip('other', t('let.fOther'));
  const q = letQuery.trim().toLowerCase();
  const rows = letAll.filter(l => {
    if (letFilter !== 'all' && letGroup(l) !== letFilter) return false;
    if (!q) return true;
    return [l.type, l.purpose, l.refNumber, l.issuedBy].some(v => String(v || '').toLowerCase().includes(q));
  });
  if (!rows.length) { listEl.innerHTML = '<div class="empty">' + t('let.noResult') + '</div>'; return; }
  listEl.innerHTML = rows.map(l => {
    const g = letGroup(l);
    const st = String(l.status || 'TERBIT');
    const pill = st === 'TERBIT'
      ? '<span class="badge badge-approved pill-ico">' + msi('verified', 13) + '<span>' + esc(st) + '</span></span>'
      : '<span class="badge badge-neutral">' + esc(st) + '</span>';
    return `
      <div style="border:1px solid var(--outline); border-radius:16px; padding:14px 16px; margin-bottom:10px;">
        <div class="appr-row">
          <div class="type-tile tile-${g}">${msi(LET_ICONS[g], 21)}</div>
          <div class="appr-main">
            <div style="font-weight:700; font-size:14px; line-height:1.4;">${esc(l.type)}</div>
            <div class="small muted" style="margin-top:3px;">${t('let.noLabel')}${esc(l.refNumber || '-')}${t('let.purpose')}${esc(l.purpose || '-')}</div>
            <div class="small muted">${t('let.issuedBy')}${esc(l.issuedBy || '-')}</div>
          </div>
          <div class="appr-side">${pill}<span class="small muted">${fmtDate(l.issueDate)}</span></div>
        </div>
      </div>`;
  }).join('');
}

/* ============================== boot ============================== */
(async function boot() {
  if (!token()) {
    // Tanpa sesi login: layar login wajib tampil dengan bahasa default
    // Indonesia — buang sisa pilihan bahasa dari sesi sebelumnya, lalu
    // terapkan ulang teks statis (applyStaticLang saat parse sempat
    // memakai kunci lama itu).
    try { localStorage.removeItem('xera-lang'); } catch (_) {}
    applyStaticLang();
    return;
  }
  const res = await api('/api/auth/me');
  if (res.success) {
    M.user = res.data;
    if (res.data.mustChangePassword) { showScreen('screen-changepw'); return; }
    enterApp();
  }
})();
// Jaring pengaman foto: avatar yang gagal dimuat diganti inisial berwarna.
document.addEventListener('error', function (e) {
  var img = e.target;
  if (!img || img.tagName !== 'IMG' || img.dataset.avatarFallback) return;
  img.dataset.avatarFallback = '1';
  var name = img.getAttribute('alt') || 'Karyawan';
  var words = name.replace(/[^A-Za-z ]/g, ' ').trim().split(/\s+/).filter(Boolean);
  var initials = ((words[0] || '?')[0] + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
  var PALETTE = ['#0171bf', '#009487', '#29246c', '#f15b4b', '#d97706', '#0ea5e9'];
  var h = 0; for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="150" height="150"><rect width="150" height="150" fill="' + PALETTE[h % PALETTE.length] + '"/><text x="75" y="94" font-family="Arial" font-size="58" font-weight="700" fill="#ffffff" text-anchor="middle">' + initials + '</text></svg>';
  img.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}, true);
