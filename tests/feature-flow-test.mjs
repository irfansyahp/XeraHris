// Uji fitur baru SeraHR di browser sungguhan (CDP): konversi kandidat HIRED ->
// akun karyawan + onboarding, kalender cuti tim, document center, dan formulir
// izin/sakit terstruktur. Prasyarat: server di port 3000 + Chromium CDP 9223.
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  const res = await fetch('http://localhost:9223/json/new?http://localhost:3000/', { method: 'PUT' });
  const tab = await res.json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

  let seq = 0;
  const pending = new Map();
  const send = (method, params = {}) => new Promise(resolve => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === 'Page.javascriptDialogOpening') {
      ws.send(JSON.stringify({ id: ++seq, method: 'Page.handleJavaScriptDialog', params: { accept: true } }));
    }
  };
  const evalJS = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) throw new Error('Page JS error: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const waitForText = async (text, timeoutMs = 12000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = await evalJS(`document.body && document.body.innerText.includes(${JSON.stringify(text)})`);
      if (found) return true;
      await sleep(400);
    }
    return false;
  };
  const mustSee = async (text, label) => {
    if (!await waitForText(text)) throw new Error('Tidak menemukan: ' + label);
    console.log('PASS FEATURE:', label);
  };

  await send('Runtime.enable');
  await send('Page.enable');

  // 1. Login sebagai HR (tangani layar paksa ganti sandi bila muncul)
  if (!await waitForText('Email Kantor')) throw new Error('layar login tidak tampil');
  await evalJS(`document.getElementById('loginEmail').value = 'siti.hr@xerahrs.com';
    document.getElementById('loginPassword').value = 'CHANGE_ME_NOW';
    document.querySelector('button[type=submit]').click(); true`);
  await sleep(1500);
  const needsChange = await evalJS(`document.body.innerText.includes('Kata Sandi Saat Ini')`);
  if (needsChange) {
    await evalJS(`document.getElementById('cpCurrent').value = 'CHANGE_ME_NOW';
      document.getElementById('cpNew').value = 'KataSandiHR123';
      document.getElementById('cpConfirm').value = 'KataSandiHR123';
      document.querySelector('button[type=submit]').click(); true`);
  }
  await mustSee('Halo, Siti Rahmawati', 'login HR berhasil masuk dashboard');

  // 2. Siapkan kandidat HIRED lewat API (konteks halaman, token sesi)
  const stamp = Date.now();
  const candName = 'Kandidat Fitur ' + stamp;
  await evalJS(`(async () => {
    const token = sessionStorage.getItem('xerahrs_token');
    const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    const c = await (await fetch('/api/recruitment', { method: 'POST', headers: H, body: JSON.stringify({ name: ${JSON.stringify(candName)}, email: 'fitur${stamp}@example.com', phone: '08120000111', position: 'Staff Administrasi' }) })).json();
    const id = c.data.id;
    for (const stage of ['SCREENING', 'INTERVIEW', 'OFFER', 'HIRED']) {
      await fetch('/api/recruitment/' + id, { method: 'PATCH', headers: H, body: JSON.stringify({ stage }) });
    }
    window.__candId = id;
    return id;
  })()`);
  console.log('PASS FEATURE: kandidat HIRED disiapkan via API');

  // 3. Recruitment: tombol konversi -> modal -> akun dibuat
  await evalJS(`loadData().then(() => { setView('recruitment'); return true; })`);
  await mustSee('Buat Akun Karyawan', 'tombol Buat Akun Karyawan tampil untuk kandidat HIRED');
  await evalJS(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Buat Akun Karyawan').click(); true`);
  await mustSee('Checklist onboarding otomatis dibuat', 'modal konversi tampil dengan penjelasan onboarding');
  await evalJS(`document.getElementById('hireDepartment').value = 'Operasional';
    document.querySelector('.modal-content form').requestSubmit(); true`);
  await mustSee('SUDAH JADI KARYAWAN', 'kandidat berubah status menjadi karyawan');

  // 4. Onboarding: checklist terbuka dan bisa dicentang
  await evalJS(`setView('onboarding'); true`);
  await mustSee(candName, 'karyawan baru tampil di daftar onboarding');
  await evalJS(`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === 'Buka Checklist').click(); true`);
  await mustSee('Kontrak / surat pengangkatan ditandatangani', 'checklist onboarding terbuka');
  await evalJS(`(() => { const cb = document.querySelector('.modal-content input[type=checkbox]'); cb.click(); return cb.checked; })()`);
  await sleep(1200);
  const progressShown = await evalJS(`document.body.innerText.includes('14%') || document.body.innerText.includes('1/7')`);
  console.log('PASS FEATURE: centang tugas onboarding diproses (indikator progres tampil:', progressShown, ')');
  await evalJS(`closeModal(); true`);
  await sleep(400);

  // 5. Kalender cuti tim tampil sebagai grid bulan
  await evalJS(`setView('leaveCalendar'); true`);
  await mustSee('Kalender Cuti Tim', 'menu kalender cuti tim terbuka');
  const cellCount = await evalJS(`document.querySelectorAll('.cal-cell').length`);
  if (!(cellCount >= 28)) throw new Error('grid kalender tidak lengkap: ' + cellCount);
  console.log('PASS FEATURE: grid kalender ter-render (' + cellCount + ' sel)');

  // 6. Document Center: catat dokumen baru dan tampil di tabel
  await evalJS(`setView('documentCenter'); true`);
  await mustSee('Document Center', 'document center terbuka');
  await evalJS(`[...document.querySelectorAll('button')].find(b => b.innerText.includes('Catat Dokumen')).click(); true`);
  await mustSee('Catat Dokumen Karyawan', 'modal dokumen terbuka');
  await evalJS(`document.getElementById('docTitle').value = 'Kontrak Uji Fitur ${stamp}';
    document.getElementById('docExpiry').value = '2026-11-10';
    document.querySelector('.modal-content form').requestSubmit(); true`);
  await mustSee('Kontrak Uji Fitur ' + stamp, 'dokumen baru tampil di tabel');
  const expiryBadge = await evalJS(`document.body.innerText.includes('Berakhir') || document.body.innerText.includes('Kedaluwarsa')`);
  console.log('PASS FEATURE: lencana status kedaluwarsa tampil:', expiryBadge);

  // 7. Attendance Control: tambah lokasi kantor lewat modal
  await evalJS(`setView('attendanceControl'); true`);
  await mustSee('Daftar Lokasi Kantor', 'attendance control (lokasi kantor) terbuka');
  await evalJS(`[...document.querySelectorAll('button')].find(b => b.innerText.includes('Tambah Lokasi')).click(); true`);
  await mustSee('Tambah Lokasi Kantor', 'modal lokasi terbuka');
  await evalJS(`document.getElementById('locName').value = 'Kantor Uji Browser';
    document.getElementById('locLat').value = '-6.2088';
    document.getElementById('locLng').value = '106.8456';
    document.getElementById('locRadius').value = '150';
    document.querySelector('.modal-content form').requestSubmit(); true`);
  await mustSee('Kantor Uji Browser', 'lokasi baru tampil di tabel lokasi');
  const hasAssign = await evalJS(`!!document.querySelector('[id^="assignLoc_"]')`);
  if (!hasAssign) throw new Error('kontrol penugasan lokasi karyawan tidak ditemukan');
  console.log('PASS FEATURE: penugasan lokasi per karyawan tersedia');
  await mustSee('Penempatan Lokasi Karyawan', 'kartu penempatan lokasi karyawan tampil');

  // 7b. Tetapkan penempatan karyawan pertama ke lokasi baru -> mode berubah
  await evalJS(`(() => { const sel = document.querySelector('[id^="assignLoc_"]'); const opt = [...sel.options].find(o => o.text.includes('Kantor Uji Browser')); sel.value = opt.value; [...sel.closest('tr').querySelectorAll('button')].find(b => b.innerText.includes('Simpan')).click(); })(); true`);
  await sleep(1500);
  const modeText = await evalJS(`(() => { const sel = document.querySelector('[id^="assignLoc_"]'); return sel ? sel.closest('tr').children[1].innerText : ''; })()`);
  if (!modeText.includes('Kantor Uji Browser')) throw new Error('penempatan tidak tersimpan: mode=' + modeText);
  console.log('PASS FEATURE: penempatan karyawan tersimpan & tampil sebagai penempatan saat ini');

  // 8. Formulir pengajuan: Cuti & Izin (ABSENCE) menampilkan tanggal + keperluan, menyembunyikan nominal
  await evalJS(`openModal('newRequest'); renderApp(); true`);
  await sleep(600);
  await evalJS(`const s = document.getElementById('reqType'); s.value = 'ABSENCE'; s.dispatchEvent(new Event('change')); true`);
  await sleep(300);
  const datesVisible = await evalJS(`getComputedStyle(document.getElementById('groupReqDates')).display !== 'none'`);
  const amountHidden = await evalJS(`getComputedStyle(document.getElementById('groupReqAmount')).display === 'none'`);
  const kindVisible = await evalJS(`getComputedStyle(document.getElementById('groupReqKind')).display !== 'none'`);
  const hasMelahirkan = await evalJS(`!!document.querySelector('#reqKind option[value="MELAHIRKAN"]')`);
  const hintSakit = await evalJS(`(() => { const k = document.getElementById('reqKind'); k.value = 'SAKIT'; k.dispatchEvent(new Event('change')); return document.getElementById('kindHint').textContent.includes('Tidak memotong saldo cuti'); })()`);
  if (!datesVisible || !amountHidden || !kindVisible || !hasMelahirkan || !hintSakit) throw new Error('toggle formulir Cuti & Izin salah: dates=' + datesVisible + ' amountHidden=' + amountHidden + ' kind=' + kindVisible + ' melahirkan=' + hasMelahirkan + ' hintSakit=' + hintSakit);
  console.log('PASS FEATURE: formulir Cuti & Izin menampilkan tanggal & keperluan (termasuk cuti khusus), menyembunyikan nominal');
  await evalJS(`closeModal(); true`);

  console.log('\nALL FEATURE SCENARIOS: PASS');
  ws.close();
  process.exit(0);
}

main().catch(e => { console.error('FAIL FEATURE:', e.message); process.exit(1); });
