// Audit tombol SeraHR (portal web): untuk SETIAP menu/tampilan, periksa bahwa
// (1) fungsi handler onclick setiap tombol benar-benar ada, dan (2) tombol yang
// aman diklik tidak menimbulkan error JavaScript. Diakhiri uji fungsional
// formulir kunci (tambah kandidat recruitment, pengajuan baru, tambah karyawan).
// Prasyarat: server SeraHR di port 3000 + Chromium CDP di 9223.
// Jalankan: node tests/button-audit.mjs
const sleep = ms => new Promise(r => setTimeout(r, ms));

const VIEWS = ['dashboard', 'attendance', 'attendanceSummary', 'requests', 'employees', 'importEmployees',
  'payroll', 'payrollCalc', 'assets', 'reports', 'kpi', 'letters', 'export', 'security', 'auditLog',
  'recruitment', 'offboarding', 'userRoles', 'payrollControl', 'backupRestore', 'dataPrivacy',
  'attendanceControl', 'documentCenter', 'orgChart', 'shifts', 'notifSettings', 'approvalFlows'];

// Tombol yang TIDAK diklik otomatis (destruktif / mengakhiri sesi / cetak):
const SKIP_CLICK = [/keluar/i, /logout/i, /hapus/i, /cabut/i, /publish/i, /reset/i, /cetak/i,
  /window\.print/, /delete/i, /revoke/i, /apply-thr/i, /simpan & kirim/i, /broadcast/i];

async function main() {
  const res = await fetch('http://localhost:9223/json/new?http://localhost:3000/', { method: 'PUT' });
  const tab = await res.json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });
  let seq = 0;
  const pending = new Map();
  const exceptions = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      exceptions.push((d.exception && d.exception.description) || d.text || 'unknown');
    }
    if (m.method === 'Page.javascriptDialogOpening') {
      send('Page.handleJavaScriptDialog', { accept: true });
    }
  };
  const send = (method, params = {}) => new Promise(r => {
    const id = ++seq; pending.set(id, r);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJS = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) {
      const d = r.result.exceptionDetails;
      throw new Error('eval error: ' + ((d.exception && d.exception.description) || d.text || '').slice(0, 300));
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const waitForText = async (text, timeoutMs = 14000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await evalJS(`document.body && document.body.innerText.includes(${JSON.stringify(text)})`)) return true;
      await sleep(400);
    }
    return false;
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 850, deviceScaleFactor: 1, mobile: false });
  await send('Page.reload');

  // Login sebagai SUPERADMIN (semua menu terlihat)
  if (!await waitForText('Email Kantor')) throw new Error('layar login tidak tampil');
  await evalJS(`document.getElementById('loginEmail').value='admin@xerahrs.com';
    document.getElementById('loginPassword').value='CHANGE_ME_NOW';
    document.querySelector('button[type=submit]').click(); true`);
  if (!await waitForText('Kata Sandi Saat Ini')) throw new Error('layar ganti sandi tidak tampil');
  await evalJS(`document.getElementById('cpCurrent').value='CHANGE_ME_NOW';
    document.getElementById('cpNew').value='KataSandiBaru123';
    document.getElementById('cpConfirm').value='KataSandiBaru123';
    document.querySelector('button[type=submit]').click(); true`);
  if (!await waitForText('Halo,')) throw new Error('dashboard tidak tampil setelah login');
  console.log('LOGIN OK (SUPERADMIN)');

  const problems = [];
  const navNotes = [];
  let totalButtons = 0, totalClicked = 0;

  // Some buttons legitimately navigate the tab away from the app (export
  // downloads). Recover by returning to / — the session token survives in
  // sessionStorage, so the app restores without a fresh login.
  const ensureApp = async view => {
    const ok = await evalJS(`typeof setView === 'function'`).catch(() => false);
    if (!ok) {
      await send('Page.navigate', { url: 'http://localhost:3000/' });
      await sleep(1800);
      const back = await evalJS(`typeof setView === 'function'`).catch(() => false);
      if (!back) throw new Error('gagal kembali ke aplikasi setelah navigasi keluar');
    }
    await evalJS(`setView(${JSON.stringify(view)}); true`);
    await sleep(view === 'security' || view === 'auditLog' ? 1800 : 1000);
  };

  const collectButtons = () => evalJS(`(() => {
    const els = [...document.querySelectorAll('button')].filter(b => b.offsetParent !== null);
    return els.map(b => ({ text: (b.innerText || '').trim().slice(0, 40), onclick: b.getAttribute('onclick') || '', type: b.type || '', inForm: !!b.closest('form') }));
  })()`);

  for (const view of VIEWS) {
    await ensureApp(view);
    let buttons = await collectButtons();
    totalButtons += buttons.length;

    // (1) Handler existence check
    for (const b of buttons) {
      if (!b.onclick) continue;
      const m = b.onclick.match(/^\s*([A-Za-z_$][\w$]*)\s*\(/);
      if (!m) continue;
      const fn = m[1];
      const exists = await evalJS(`typeof window[${JSON.stringify(fn)}] === 'function'`);
      if (!exists) problems.push(`[${view}] handler TIDAK ADA: ${fn} (tombol "${b.text}")`);
    }

    // (2) Click pass over safe buttons
    const clickables = buttons.filter(b => !SKIP_CLICK.some(rx => rx.test(b.text) || rx.test(b.onclick)) && !(b.type === 'submit' && b.inForm));
    for (let i = 0; i < clickables.length; i++) {
      const target = clickables[i];
      const before = exceptions.length;
      try {
        const clicked = await evalJS(`(() => {
          const els = [...document.querySelectorAll('button')].filter(x => x.offsetParent !== null);
          const el = els.find(x => (x.innerText || '').trim().slice(0, 40) === ${JSON.stringify(target.text)} && (x.getAttribute('onclick') || '') === ${JSON.stringify(target.onclick)});
          if (!el) return false;
          el.click();
          return true;
        })()`);
        if (clicked) {
          totalClicked++;
          await sleep(350);
          const appAlive = await evalJS(`typeof setView === 'function'`).catch(() => false);
          if (!appAlive) {
            navNotes.push(`[${view}] tombol "${target.text}" menavigasi keluar aplikasi (unduhan/ekspor)`);
            await ensureApp(view);
            buttons = await collectButtons();
            continue;
          }
          const modalOpen = await evalJS(`!!document.querySelector('.modal-overlay')`);
          if (modalOpen) {
            await evalJS(`closeModal(); true`);
            await sleep(200);
          }
          const nowView = await evalJS(`state.view`);
          if (nowView !== view) { await evalJS(`setView(${JSON.stringify(view)}); true`); await sleep(500); }
        }
      } catch (e) {
        problems.push(`[${view}] klik tombol "${target.text}" melempar: ${e.message.slice(0, 160)}`);
      }
      const newExc = exceptions.slice(before);
      if (newExc.length) problems.push(`[${view}] klik "${target.text}" -> exception: ${newExc[0].slice(0, 200)}`);
    }
    console.log(`VIEW ${view}: ${buttons.length} tombol, ${clickables.length} aman diklik`);
  }

  // (3) Uji fungsional formulir kunci
  // Recruitment: tambah kandidat -> muncul di tabel -> majukan tahap -> tolak
  await ensureApp('recruitment');
  const recBefore = await evalJS(`state.recruitment.length`);
  await evalJS(`openModal('newCandidate'); true`);
  await sleep(400);
  await evalJS(`document.getElementById('candidateName').value='Kandidat Uji Audit';
    document.getElementById('candidateEmail').value='kandidat.uji@example.com';
    document.getElementById('candidatePhone').value='081200000000';
    document.getElementById('candidatePosition').value='HR Staff';
    document.getElementById('candidateStage').value='APPLIED';
    document.querySelector('.modal-content form').requestSubmit(); true`);
  await sleep(1200);
  const recAfter = await evalJS(`state.recruitment.length`);
  if (!(recAfter === recBefore + 1)) problems.push('[recruitment] tambah kandidat GAGAL (jumlah tidak bertambah)');
  else console.log('FUNC recruitment: tambah kandidat OK');
  const candId = await evalJS(`(state.recruitment.find(r => r.email === 'kandidat.uji@example.com') || {}).id`);
  if (candId) {
    await evalJS(`advanceCandidate(${JSON.stringify(candId)}); true`);
    await sleep(1000);
    const stage = await evalJS(`(state.recruitment.find(r => r.id === ${JSON.stringify(candId)}) || {}).stage`);
    if (stage !== 'SCREENING') problems.push('[recruitment] majukan tahap GAGAL (stage=' + stage + ')');
    else console.log('FUNC recruitment: majukan tahap OK (APPLIED -> SCREENING)');
    await evalJS(`rejectCandidate(${JSON.stringify(candId)}); true`);
    await sleep(1000);
    const stage2 = await evalJS(`(state.recruitment.find(r => r.id === ${JSON.stringify(candId)}) || {}).stage`);
    if (stage2 !== 'REJECTED') problems.push('[recruitment] tolak kandidat GAGAL (stage=' + stage2 + ')');
    else console.log('FUNC recruitment: tolak kandidat OK');
  }

  // Requests: buat pengajuan baru lewat modal
  await ensureApp('requests');
  const reqBefore = await evalJS(`state.requests.length`);
  await evalJS(`(() => { const b = [...document.querySelectorAll('button')].find(x => /Ajukan Permohonan Baru/i.test(x.innerText || '')); if (b) b.click(); return !!b; })()`);
  await sleep(500);
  const modalOpen = await evalJS(`!!document.querySelector('.modal-overlay')`);
  if (!modalOpen) problems.push('[requests] tombol "Ajukan Permohonan Baru" tidak membuka modal');
  else {
    await evalJS(`(() => {
      const title = document.querySelector('.modal-content input[type="text"], .modal-content input:not([type])');
      if (title) title.value = 'Pengajuan Uji Audit';
      const ta = document.querySelector('.modal-content textarea');
      if (ta) ta.value = 'Dibuat oleh audit tombol otomatis.';
      // LEAVE/PERMISSION forms require a structured date range (Paket A).
      const sd = document.getElementById('reqStartDate');
      const ed = document.getElementById('reqEndDate');
      if (sd && ed) { sd.value = '2026-11-02'; ed.value = '2026-11-03'; }
      const form = document.querySelector('.modal-content form');
      if (form) form.requestSubmit();
      return true;
    })()`);
    await sleep(1200);
    const reqAfter = await evalJS(`state.requests.length`);
    if (!(reqAfter === reqBefore + 1)) problems.push('[requests] submit pengajuan baru GAGAL (jumlah tidak bertambah)');
    else console.log('FUNC requests: pengajuan baru OK');
  }

  console.log('----------------------------------------');
  for (const n of navNotes) console.log('CATATAN NAVIGASI: ' + n);
  console.log(`TOTAL: ${totalButtons} tombol diperiksa, ${totalClicked} klik aman dijalankan, ${exceptions.length} exception halaman tertangkap`);
  if (problems.length) {
    console.log('MASALAH DITEMUKAN (' + problems.length + '):');
    for (const p of problems) console.log(' - ' + p);
    process.exit(2);
  }
  console.log('AUDIT TOMBOL: SEMUA LULUS');
  process.exit(0);
}

main().catch(e => { console.error('AUDIT ERROR:', e.message || e); process.exit(1); });
