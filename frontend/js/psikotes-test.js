// Halaman tes psikotes kandidat (tanpa login; otorisasi = token undangan).
// Alur SEKUENSIAL (keputusan user 29 Okt 2026): tautan undangan langsung masuk
// ke modul pertama yang belum selesai; setiap modul diawali layar petunjuk +
// contoh soal; selesai satu modul lanjut otomatis ke modul berikutnya; tidak
// ada daftar/pilihan modul. Hasil/nilai TIDAK ditampilkan ke kandidat —
// hanya HR yang dapat melihatnya.
(function () {
  var parts = location.pathname.split('/').filter(Boolean);
  var token = parts.length ? parts[parts.length - 1] : '';
  var app = document.getElementById('app');
  var inv = null;
  var mod = null;
  var answers = {};
  var timerId = null;
  var deadlineMs = 0;
  var saveTimer = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(msg, err) {
    var old = document.querySelector('.toast');
    if (old) old.remove();
    var el = document.createElement('div');
    el.className = 'toast' + (err ? ' err' : '');
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 4000);
  }
  async function apiP(path, opts) {
    try {
      var res = await fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}));
      return await res.json();
    } catch (e) {
      return { success: false, message: e.message };
    }
  }
  function fmtSec(sec) {
    sec = Math.max(0, Math.round(sec));
    return String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(sec % 60).padStart(2, '0');
  }
  function stopTimer() {
    if (timerId) { clearInterval(timerId); timerId = null; }
  }
  function progressText(moduleKey) {
    if (!inv || !inv.modules) return '';
    var idx = inv.modules.findIndex(function (m) { return m.module === moduleKey; });
    return idx >= 0 ? ('Modul ' + (idx + 1) + ' dari ' + inv.modules.length) : '';
  }
  function nextIncomplete() {
    if (!inv || !inv.modules) return null;
    for (var i = 0; i < inv.modules.length; i++) {
      if (inv.modules[i].status !== 'COMPLETED') return inv.modules[i];
    }
    return null;
  }

  async function fetchOverview() {
    var res = await apiP('/api/portal/psikotes/t/' + encodeURIComponent(token));
    if (!res.success) return null;
    inv = res.data;
    return inv;
  }

  // Titik masuk alur: langsung ke modul pertama yang belum selesai.
  async function routeFlow() {
    stopTimer();
    var data = await fetchOverview();
    if (!data) {
      app.innerHTML = '<div class="banner banner-err">Undangan tidak ditemukan, sudah dicabut, atau sudah kedaluwarsa.</div>';
      return;
    }
    var current = nextIncomplete();
    if (!current) { renderAllDone(); return; }
    await openModuleFlow(current.module);
  }

  async function openModuleFlow(moduleKey) {
    stopTimer();
    var res = await apiP('/api/portal/psikotes/t/' + encodeURIComponent(token) + '/modules/' + encodeURIComponent(moduleKey));
    if (!res.success) { toast(res.message || 'Gagal memuat modul.', true); return; }
    mod = res.data;
    answers = {};
    (mod.attempt && mod.attempt.answers || []).forEach(function (a) { answers[a.questionId] = a.answer; });
    if (mod.attempt && mod.attempt.status === 'COMPLETED') { await routeFlow(); return; }
    if (mod.attempt && mod.attempt.status === 'IN_PROGRESS') { renderQuestions(); return; }
    renderIntro();
  }

  function renderIntro() {
    var intro = mod.intro || { instructions: [], example: null };
    var bullets = (intro.instructions || []).map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('');
    bullets += '<li>Waktu pengerjaan modul ini <b>' + Math.round((mod.timeLimitSec || 0) / 60) + ' menit</b>. Timer berjalan sejak Anda menekan tombol Mulai dan tidak bisa dijeda.</li>';
    bullets += '<li>Jawaban tersimpan otomatis setiap kali Anda memilih.</li>';
    bullets += '<li>Setelah modul dikirim, Anda langsung lanjut ke modul berikutnya dan tidak bisa kembali mengubah jawaban modul ini.</li>';
    var ex = intro.example;
    var exHtml = '';
    if (ex) {
      var choices = ex.choices.map(function (c, ci) {
        var isAns = ex.answerIndex != null && ci === ex.answerIndex;
        return '<div class="choice' + (isAns ? ' picked' : '') + '" style="cursor:default;"><span>' + esc(c) + '</span>' +
          (isAns ? '<span class="badge badge-done">Jawaban yang benar</span>' : '') + '</div>';
      }).join('');
      exHtml = '<div class="card"><h3 style="margin-top:0;">Contoh Soal</h3>' +
        '<div class="question" style="border:none; padding:0; margin:0;"><p>' + esc(ex.question) + '</p>' + choices + '</div>' +
        '<p class="muted" style="margin-top:10px;">' + esc(ex.explanation || '') + '</p></div>';
    }
    app.innerHTML = '<p class="muted" style="margin-top:24px;">' + esc(progressText(mod.module)) + '</p>' +
      '<h1 style="margin-top:4px;">' + esc(mod.label) + '</h1>' +
      '<p class="sub">Halo, <b>' + esc(inv.candidateName) + '</b>. ' + esc(mod.questions.length) + ' soal &bull; ' + Math.round((mod.timeLimitSec || 0) / 60) + ' menit</p>' +
      '<div class="banner banner-info">Tes ini adalah <b>alat screening</b>, bukan asesmen psikologis tersertifikasi. Untuk modul kepribadian, tidak ada jawaban benar/salah, jawablah sejujur-jujurnya.</div>' +
      '<div class="card"><h3 style="margin-top:0;">Petunjuk Pengerjaan</h3><ul style="padding-left:20px;">' + bullets + '</ul></div>' +
      exHtml +
      '<div class="row-actions"><button class="btn btn-navy" onclick="psiStart()">Mulai Modul</button></div>';
  }

  function tickTimer() {
    var remain = Math.max(0, Math.round((deadlineMs - Date.now()) / 1000));
    var el = document.getElementById('psiTimer');
    var bar = document.getElementById('psiTimerBar');
    if (el) {
      el.textContent = fmtSec(remain);
      el.classList.toggle('low', remain <= 60);
      var warn = document.getElementById('psiTimerWarn');
      if (warn) warn.style.display = remain <= 60 ? 'block' : 'none';
    }
    if (bar) {
      var total = mod.timeLimitSec || 1;
      bar.style.width = Math.max(0, Math.min(100, Math.round(remain / total * 100))) + '%';
      bar.parentElement.classList.toggle('low', remain <= 60);
    }
    if (remain <= 0) {
      stopTimer();
      submitModule(true);
    }
  }

  function renderQuestions() {
    var started = !!(mod.attempt && mod.attempt.status === 'IN_PROGRESS');
    var timerHtml = '';
    if (started) {
      timerHtml = '<div class="card"><div style="display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">' +
        '<div><div class="muted">Sisa waktu</div><div class="timer" id="psiTimer">--:--</div></div>' +
        '<div class="muted">Durasi modul: ' + Math.round((mod.timeLimitSec || 0) / 60) + ' menit</div></div>' +
        '<div class="timer-bar"><div id="psiTimerBar" style="width:100%;"></div></div>' +
        '<div id="psiTimerWarn" class="banner banner-warn" style="display:none; margin:8px 0 0;"><b>Waktu hampir habis!</b> Selesaikan dan kirim jawaban Anda.</div></div>';
    }
    var qs = mod.questions.map(function (q, i) {
      var picked = answers[q.id];
      var choices = q.choices.map(function (c, ci) {
        return '<label class="choice' + (picked === ci ? ' picked' : '') + '"><input type="radio" name="q_' + q.id + '" value="' + ci + '"' +
          (picked === ci ? ' checked' : '') + ' onchange="psiChoice(\'' + q.id + '\', ' + ci + ')"><span>' + esc(c) + '</span></label>';
      }).join('');
      return '<div class="question"><p>' + (i + 1) + '. ' + esc(q.question) + '</p>' + choices + '</div>';
    }).join('');
    app.innerHTML = '<p class="muted" style="margin-top:24px;">' + esc(progressText(mod.module)) + '</p>' +
      '<h2 style="margin-top:4px;">' + esc(mod.label) + '</h2>' +
      timerHtml +
      (started ? qs +
        '<div class="row-actions"><button class="btn btn-navy" onclick="psiSubmit()">Kirim Jawaban &amp; Lanjut</button>' +
        '<span id="psiSaveState" class="muted"></span></div>'
        : '<div class="row-actions"><button class="btn btn-navy" onclick="psiStart()">Mulai Modul</button></div>');
    if (started && mod.attempt.remainingSec != null) {
      deadlineMs = Date.now() + mod.attempt.remainingSec * 1000;
      tickTimer();
      timerId = setInterval(tickTimer, 1000);
    }
  }

  async function startModule() {
    var res = await apiP('/api/portal/psikotes/t/' + encodeURIComponent(token) + '/modules/' + encodeURIComponent(mod.module) + '/start', { method: 'POST', body: '{}' });
    if (!res.success) { toast(res.message || 'Gagal memulai modul.', true); return; }
    await openModuleFlow(mod.module);
  }

  function scheduleSave() {
    var st = document.getElementById('psiSaveState');
    if (st) st.textContent = 'Menyimpan…';
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveAnswers, 800);
  }
  async function saveAnswers() {
    saveTimer = null;
    var list = Object.entries(answers).map(function (kv) { return { questionId: kv[0], answer: kv[1] }; });
    var res = await apiP('/api/portal/psikotes/t/' + encodeURIComponent(token) + '/modules/' + encodeURIComponent(mod.module) + '/answers',
      { method: 'POST', body: JSON.stringify({ answers: list }) });
    var st = document.getElementById('psiSaveState');
    if (!res.success) {
      if (st) st.textContent = 'Gagal menyimpan, coba lagi.';
      return;
    }
    // Server bisa memfinalisasi otomatis bila waktu habis saat menyimpan.
    if (res.data && res.data.timedOut) {
      stopTimer();
      toast('Waktu habis, jawaban tersimpan dan modul ditutup otomatis.', true);
      await routeFlow();
      return;
    }
    if (st) st.textContent = 'Tersimpan (' + list.length + ' dari ' + mod.questions.length + ' terjawab)';
  }
  async function flushSave() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; await saveAnswers(); }
  }

  async function submitModule(auto) {
    stopTimer();
    // Jalur timer-habis: langsung submit agar server menutup modul dari
    // jawaban yang tersimpan (flushSave bisa memfinalisasi duluan).
    if (!auto) await flushSave();
    var res = await apiP('/api/portal/psikotes/t/' + encodeURIComponent(token) + '/modules/' + encodeURIComponent(mod.module) + '/submit',
      { method: 'POST', body: '{}' });
    if (!res.success) { toast(res.message || 'Gagal mengirim modul.', true); await openModuleFlow(mod.module); return; }
    var doneLabel = mod.label;
    var wasTimedOut = !!res.data.timedOut;
    await fetchOverview();
    var next = nextIncomplete();
    var html = '<h2 style="margin-top:28px;">' + esc(doneLabel) + '</h2>' +
      (wasTimedOut
        ? '<div class="banner banner-warn"><b>Waktu pengerjaan habis</b> — jawaban yang sudah tersimpan ditutup otomatis.</div>'
        : '<div class="banner banner-ok"><b>Modul selesai.</b> Jawaban Anda sudah tersimpan.</div>') +
      '<div class="banner banner-info">Hasil tes tidak ditampilkan di halaman ini. Hasil hanya dapat dilihat oleh HR.</div>';
    if (next) {
      html += '<div class="row-actions"><button class="btn btn-navy" onclick="psiNext(\'' + next.module + '\')">Lanjut ke Modul Berikutnya: ' + esc(next.label) + '</button></div>';
    } else {
      html += '<div class="row-actions"><button class="btn btn-navy" onclick="psiFinish()">Selesai</button></div>';
    }
    app.innerHTML = html;
  }

  function renderAllDone() {
    stopTimer();
    var rows = (inv.modules || []).map(function (m) {
      return '<div class="card" style="display:flex; justify-content:space-between; gap:12px; align-items:center;"><div><b>' + esc(m.label) + '</b><div class="meta">' + esc(m.group) + '</div></div><span class="badge badge-done">Selesai</span></div>';
    }).join('');
    app.innerHTML = '<h1 style="margin-top:28px;">Semua Modul Selesai</h1>' +
      '<p class="sub">Terima kasih, <b>' + esc(inv.candidateName) + '</b>. Seluruh modul sudah Anda selesaikan.</p>' +
      '<div class="banner banner-ok"><b>Tes selesai.</b> Hasil Anda hanya dapat dilihat oleh HR. HR akan menghubungi Anda mengenai tahap selanjutnya.</div>' +
      rows;
  }

  window.psiStart = startModule;
  window.psiNext = function (moduleKey) { openModuleFlow(moduleKey); };
  window.psiFinish = function () { renderAllDone(); };
  window.psiSubmit = function () { submitModule(false); };
  window.psiChoice = function (qid, idx) {
    answers[qid] = idx;
    document.querySelectorAll('input[name="q_' + qid + '"]').forEach(function (r) {
      r.closest('.choice').classList.toggle('picked', Number(r.value) === idx);
    });
    scheduleSave();
  };

  if (!token || token === 'psikotes.html') {
    app.innerHTML = '<div class="banner banner-warn">Buka halaman ini lewat <b>link undangan psikotes</b> yang dikirim HR (tautan berisi token undangan Anda).</div>';
  } else {
    routeFlow();
  }
})();
