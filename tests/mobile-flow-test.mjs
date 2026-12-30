// Uji alur aplikasi MOBILE SeraHR (/android) di browser sungguhan via CDP.
// Prasyarat: server SeraHR menyala di port 3000 dan Chromium berjalan dengan
// --remote-debugging-port=9223 (viewport ditiru sebagai ponsel Android).
// Jalankan: node tests/mobile-flow-test.mjs
const sleep = ms => new Promise(r => setTimeout(r, ms));
const OFFICE = { latitude: -6.2088, longitude: 106.8456, accuracy: 12 };

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise(resolve => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  return { ws, send };
}

async function main() {
  // Browser-level connection for permission grants
  const ver = await (await fetch('http://localhost:9223/json/version')).json();
  const browser = await connect(ver.webSocketDebuggerUrl);
  await browser.send('Browser.grantPermissions', { origin: 'http://localhost:3000', permissions: ['geolocation'] });

  const res = await fetch('http://localhost:9223/json/new?http://localhost:3000/android/', { method: 'PUT' });
  const tab = await res.json();
  const page = await connect(tab.webSocketDebuggerUrl);
  const send = page.send;
  const evalJS = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) throw new Error('Page JS error: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const waitForText = async (text, timeoutMs = 14000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = await evalJS(`document.body && document.body.innerText.includes(${JSON.stringify(text)})`);
      if (found) return true;
      await sleep(400);
    }
    return false;
  };
  const mustSee = async (text, label) => {
    if (!await waitForText(text)) throw new Error('FAIL: ' + label + ' — teks tidak muncul: "' + text + '"');
    console.log('PASS MOBILE: ' + label);
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setGeolocationOverride', OFFICE);
  await send('Page.reload');

  // 1. Login screen (mobile)
  await mustSee('Email Kantor', 'layar login mobile tampil');

  // 2. Login sebagai Budi (SPV) -> wajib ganti sandi
  await evalJS(`document.getElementById('loginEmail').value='budi@xerahrs.com';
    document.getElementById('loginPassword').value='CHANGE_ME_NOW';
    document.querySelector('#loginForm button[type=submit]').click(); true`);
  await mustSee('Kata Sandi Saat Ini', 'layar paksa ganti sandi muncul untuk akun awal');

  // 3. Ganti sandi -> Beranda dengan tombol Clock-In (Budi belum presensi hari ini)
  await evalJS(`document.getElementById('cpCurrent').value='CHANGE_ME_NOW';
    document.getElementById('cpNew').value='KataSandiBaru123';
    document.getElementById('cpConfirm').value='KataSandiBaru123';
    document.querySelector('#cpForm button[type=submit]').click(); true`);
  await mustSee('Clock-In Masuk', 'beranda Budi menampilkan tombol Clock-In');

  // 4. Clock-In via sheet: mock kamera -> ambil selfie -> submit
  // Mock langsung mengisi M.selfie (simulasi hasil takeMobileSelfie yang sukses)
  // karena captureStream() headless tidak menginisialisasi video.videoWidth.
  await evalJS(`(function mockCam() {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia: async () => ({ getVideoTracks: () => [{ stop: () => {} }] }) },
      configurable: true
    });
    // Patch takeMobileSelfie untuk memakai data-URL sintetis
    window.__origTakeSelfie = window.takeMobileSelfie;
    window.takeMobileSelfie = function() {
      const c = document.createElement('canvas'); c.width = 320; c.height = 240;
      const g = c.getContext('2d'); g.fillStyle = '#4f46e5'; g.fillRect(0, 0, 320, 240);
      g.fillStyle = '#fff'; g.font = '28px sans-serif'; g.fillText('SELFIE-TEST', 60, 130);
      M.selfie = c.toDataURL('image/jpeg', 0.8);
      if (typeof renderClockSheet === 'function') renderClockSheet();
    };
    return true;
  })(); true`);
  await evalJS(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Clock-In Masuk')).click(); true`);
  await mustSee('Foto Selfie', 'sheet clock-in menampilkan langkah foto selfie');
  await evalJS(`takeMobileSelfie(); true`);
  await sleep(1500);
  await mustSee('Ulangi Foto', 'foto selfie termock berhasil diambil dan terkompres');
  await evalJS(`submitMobileClock(document.getElementById('mClockConfirm')); true`);
  await sleep(2500);
  await mustSee('Sedang bekerja', 'clock-in GPS+selfie berhasil, status berubah menjadi Sedang bekerja');
  await mustSee('Lokasi terverifikasi dalam radius kantor', 'status geofence VERIFIED tampil dari validasi server');
  const photoSaved = await evalJS(`(async () => {
    const token = sessionStorage.getItem('xerahrs_token');
    const res = await fetch('/api/attendance?employeeId=' + encodeURIComponent(M.user.id), { headers: { Authorization: 'Bearer ' + token } });
    const j = await res.json();
    // Tanggal Jakarta (server memakai Asia/Jakarta, bukan UTC)
    const jkt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
    const today = (j.data || []).find(a => a.date === jkt);
    return !!(today && today.photo && today.photo.startsWith('data:image/'));
  })()`);
  if (!photoSaved) throw new Error('FAIL: foto selfie tidak tersimpan di record attendance');
  console.log('PASS MOBILE: selfie clock-in tersimpan (record attendance punya photo)');

  // 5. Logout lewat tab Profil
  await evalJS(`document.querySelector('.nav-btn[data-tab="profile"]').click(); true`);
  await mustSee('Data Kepegawaian', 'tab profil menampilkan data kepegawaian');
  await evalJS(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Keluar dari Akun')).click(); true`);
  await mustSee('Email Kantor', 'logout mengembalikan ke layar login');

  // 6. Login sebagai Rian -> presensi hari ini sudah selesai di data contoh
  await evalJS(`document.getElementById('loginEmail').value='rian@xerahrs.com';
    document.getElementById('loginPassword').value='CHANGE_ME_NOW';
    document.querySelector('#loginForm button[type=submit]').click(); true`);
  await mustSee('Kata Sandi Saat Ini', 'layar paksa ganti sandi muncul untuk Rian');
  await evalJS(`document.getElementById('cpCurrent').value='CHANGE_ME_NOW';
    document.getElementById('cpNew').value='KataSandiBaru123';
    document.getElementById('cpConfirm').value='KataSandiBaru123';
    document.querySelector('#cpForm button[type=submit]').click(); true`);
  // Seed a completed attendance for TODAY via the API (the packaged sample
  // data is pinned to 2026-10-18, so this step must not depend on its date).
  await evalJS(`(async () => {
    const token = sessionStorage.getItem('xerahrs_token');
    const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    await fetch('/api/attendance/clock', { method: 'POST', headers: H, body: JSON.stringify({ type: 'IN', latitude: -6.2088, longitude: 106.8456 }) });
    await fetch('/api/attendance/clock', { method: 'POST', headers: H, body: JSON.stringify({ type: 'OUT', latitude: -6.2088, longitude: 106.8456 }) });
    if (typeof renderHome === 'function') renderHome();
    return true;
  })()`);
  await mustSee('Presensi hari ini selesai', 'beranda Rian menampilkan presensi selesai (clock-in/out hari ini)');

  // 6b. Navigasi bawah kini 4 tab (tab Warta digabung ke lonceng)
  const navCount = await evalJS(`document.querySelectorAll('.nav-btn').length`);
  if (navCount !== 4) throw new Error('FAIL: jumlah tab navigasi bawah harus 4, ditemukan ' + navCount);
  console.log('PASS MOBILE: navigasi bawah 4 tab (Warta sudah digabung ke lonceng)');

  // 6bb. Tab Presensi menampilkan kartu lokasi penempatan karyawan
  await evalJS(`document.querySelector('.nav-btn[data-tab="attendance"]').click(); true`);
  await mustSee('Lokasi Penempatan Saya', 'tab presensi menampilkan kartu lokasi penempatan');
  await mustSee('otomatis sinkron ke lokasi penempatan', 'kartu penempatan menjelaskan sinkronisasi absensi');
  await evalJS(`document.querySelector('.nav-btn[data-tab="home"]').click(); true`);
  await mustSee('Presensi hari ini selesai', 'kembali ke beranda setelah cek penempatan');

  // 6d. Panel live geofence muncul di tab Presensi; watchPosition aktif
  await evalJS(`document.querySelector('.nav-btn[data-tab="attendance"]').click(); true`);
  await mustSee('Lokasi Live', 'panel lokasi live muncul di tab Presensi');
  const watchActive = await evalJS(`M.geoWatchId != null || document.body.innerText.includes('Mengunci posisi') || document.body.innerText.includes('m dari kantor') || document.body.innerText.includes('Di dalam area') || document.body.innerText.includes('Di luar area')`);
  if (!watchActive) throw new Error('FAIL: watchPosition tidak aktif di tab Presensi');
  console.log('PASS MOBILE: live geofence aktif (watchPosition berjalan, panel tampil)');
  // Kicker "PRESENSI • {placement}" ada di tab Beranda (clock-card)
  await evalJS(`document.querySelector('.nav-btn[data-tab="home"]').click(); true`);
  await mustSee('PRESENSI •', 'label kicker presensi menampilkan nama lokasi penempatan');
  await evalJS(`document.querySelector('.nav-btn[data-tab="attendance"]').click(); true`);

  // 6e. Verifikasi fungsi haversineM menghitung jarak dengan benar (unit test logika)
  const havOk = await evalJS(`(function() {
    if (typeof haversineM !== 'function') return 'no-fn';
    const d0 = haversineM(-6.2088, 106.8456, -6.2088, 106.8456);
    const dFar = haversineM(-6.2088, 106.8456, -6.5, 107.0);
    return (Math.abs(d0) < 1 && dFar > 30000) ? 'ok' : 'wrong:' + d0 + '/' + dFar;
  })()`);
  if (havOk !== 'ok') throw new Error('FAIL: haversineM tidak akurat (' + havOk + ')');
  console.log('PASS MOBILE: perhitungan jarak haversine terverifikasi');
  await evalJS(`document.querySelector('.nav-btn[data-tab="home"]').click(); true`);
  await sleep(400);

  // 6f. Direktori dihapus dari mobile (keputusan produk)
  await evalJS(`document.querySelector('.nav-btn[data-tab="profile"]').click(); true`);
  const hasDir = await evalJS(`!![...document.querySelectorAll('.action-item')].find(b => b.textContent.includes('Direktori'))`);
  if (hasDir) throw new Error('FAIL: halaman Direktori masih ada di mobile');
  console.log('PASS MOBILE: Direktori dihapus dari mobile (produk)');

  // 6g. Foto profil: tombol kamera ada di tab Profil; API ganti avatar berfungsi & tampil di UI
  await evalJS(`document.querySelector('.nav-btn[data-tab="profile"]').click(); true`);
  await sleep(800);
  const hasCam = await evalJS(`!!document.querySelector('.profile-pic-cam')`);
  if (!hasCam) throw new Error('FAIL: tombol kamera foto profil tidak ada di tab Profil mobile');
  console.log('PASS MOBILE: tombol kamera foto profil ada di tab Profil');
  // Ganti avatar via endpoint khusus (PUT /api/employees/me/avatar) — sama dengan web
  const avatarOk = await evalJS(`(async () => {
    const token = sessionStorage.getItem('xerahrs_token');
    const fakeAvatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const res = await fetch('/api/employees/me/avatar', {
      method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ avatar: fakeAvatar })
    });
    const j = await res.json();
    if (j.success) { M.user.avatar = fakeAvatar; renderProfile(); }
    await new Promise(r => setTimeout(r, 500));
    const img = document.querySelector('.profile-pic-wrap .avatar img');
    return j.success && !!img && img.src.startsWith('data:image/');
  })()`);
  if (!avatarOk) throw new Error('FAIL: avatar tidak tampil di tab Profil setelah diganti');
  console.log('PASS MOBILE: foto profil tampil di mobile setelah diganti (satu data dengan web)');
  await evalJS(`document.querySelector('.nav-btn[data-tab="home"]').click(); true`);
  await sleep(400);

  // 6c. Lonceng berisi notifikasi personal + pengumuman perusahaan
  await evalJS(`openNotifications(); true`);
  await mustSee('Pengumuman Perusahaan', 'panel lonceng menampilkan seksi pengumuman perusahaan');
  await mustSee('Penerbitan Slip Gaji', 'pengumuman perusahaan tampil di dalam panel lonceng');
  await evalJS(`closeSheet(); true`);
  await sleep(300);

  // 7. Slip gaji ASLI dari payroll terpublikasi
  await evalJS(`[...document.querySelectorAll('.action-item')].find(b => b.textContent.includes('Slip Gaji')).click(); true`);
  await mustSee('Slip Gaji Resmi', 'slip gaji resmi terbuka');
  await mustSee('21.589.577', 'take home pay Rian sesuai payroll terpublikasi (Rp21.589.577)');
  await evalJS(`closeSheet(); true`);
  await sleep(300);

  // 8. KPI saya
  await evalJS(`[...document.querySelectorAll('.action-item')].find(b => b.textContent.includes('KPI Saya')).click(); true`);
  await mustSee('Implementasi Modul Inti UI', 'KPI Rian tampil dengan rincian goal');
  await evalJS(`closeSheet(); true`);
  await sleep(300);

  // 9. Ajukan cuti lewat FAB
  await evalJS(`document.getElementById('fabBtn').click(); true`);
  await mustSee('Pengajuan Baru', 'formulir pengajuan terbuka dari FAB');
  await evalJS(`document.getElementById('reqType').value='ABSENCE';
    onReqTypeChange();
    document.getElementById('reqKind').value='CUTI_TAHUNAN';
    onReqKindChange();
    document.getElementById('reqTitle').value='Cuti Uji Mobile';
    document.getElementById('reqDetails').value='Pengajuan cuti dari uji aplikasi mobile.';
    document.getElementById('reqStartDate').value='2026-11-16';
    document.getElementById('reqEndDate').value='2026-11-17';
    document.querySelector('#sheetBox form').requestSubmit(); true`);
  await mustSee('masuk antrean approval', 'pengajuan cuti terkirim dan masuk antrean approval');

  // 10. Pengajuan muncul di tab Approval > Pengajuan Saya
  await evalJS(`document.querySelector('.nav-btn[data-tab="approvals"]').click(); true`);
  await sleep(600);
  await evalJS(`document.getElementById('segMine').click(); true`);
  await mustSee('Cuti Uji Mobile', 'pengajuan baru tampil di daftar Pengajuan Saya');

  // 11. Logout, login lagi sebagai Budi (sandi baru, tanpa layar paksa)
  await evalJS(`document.querySelector('.nav-btn[data-tab="profile"]').click(); true`);
  await sleep(400);
  await evalJS(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Keluar dari Akun')).click(); true`);
  await mustSee('Email Kantor', 'logout kedua kembali ke login');
  await evalJS(`document.getElementById('loginEmail').value='budi@xerahrs.com';
    document.getElementById('loginPassword').value='KataSandiBaru123';
    document.querySelector('#loginForm button[type=submit]').click(); true`);
  await mustSee('Beranda', 'login ulang Budi langsung masuk aplikasi');

  // 12. Antrean SPV: cuti Rian menunggu persetujuan Budi (memvalidasi perbaikan antrean SPV)
  await evalJS(`document.querySelector('.nav-btn[data-tab="approvals"]').click(); true`);
  await mustSee('Cuti Uji Mobile', 'antrean approval SPV menampilkan pengajuan bawahan');
  await evalJS(`[...document.querySelectorAll('#approvalList button')].find(b => b.textContent.trim() === 'Setujui').click(); true`);
  await mustSee('Setujui Pengajuan', 'lembar keputusan approval terbuka');
  await evalJS(`[...document.querySelectorAll('#sheetBox button')].find(b => b.textContent.includes('Konfirmasi')).click(); true`);
  await mustSee('berhasil diproses', 'keputusan approval tahap SPV berhasil diproses');

  console.log('ALL MOBILE TESTS PASS');
  process.exit(0);
}

main().catch(e => { console.error(e.message || e); process.exit(1); });
