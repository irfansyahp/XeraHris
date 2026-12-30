// OKR & PIP (Fase B7). KPI dasar (skor tunggal per periode) sudah ada;
// modul ini menambah perencanaan target (OKR) dan pembinaan kinerja (PIP).
// - OKR: objective per karyawan per periode + key results. Progress
//   dihitung server dari current/target (arah naik saja di v1 — target
//   yang "makin kecil makin baik" belum didukung, didokumentasikan di UI).
//   Objective SELESAI/DIBATALKAN terkunci dari perubahan progress.
// - PIP: rencana perbaikan untuk karyawan dengan tujuan terukur,
//   check-in berkala, dan penutupan yang WAJIB disertai outcome
//   (alasan penutupan) — PIP terminal terkunci dari perubahan.
// - Karyawan hanya melihat OKR/PIP miliknya sendiri.
function isDateStr(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(String(s) + 'T00:00:00Z'));
}
function krProgress(kr) {
  const t = Number(kr.target) || 0;
  if (t <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round(Number(kr.current || 0) / t * 1000) / 10));
}
function okrProgress(obj) {
  const krs = obj.keyResults || [];
  if (!krs.length) return 0;
  return Math.round(krs.reduce((a, kr) => a + krProgress(kr), 0) / krs.length * 10) / 10;
}
function withProgress(obj) {
  return { ...obj, keyResults: (obj.keyResults || []).map(kr => ({ ...kr, progress: krProgress(kr) })), progress: okrProgress(obj) };
}
function registerPerformance(app, ctx) {
  const { db, jakartaParts, recordAuditEvent, requireRoles } = ctx;
  const mgr = requireRoles('MANAGER', 'HR', 'SUPERADMIN');
  const hr = requireRoles('HR', 'SUPERADMIN');
  // SPV/MANAGER hanya timnya (satu departemen atau bawahan langsung);
  // HR/SUPERADMIN/FINANCE tanpa batas. Sebelumnya SPV/MANAGER melihat
  // semua OKR/PIP semua karyawan (termasuk alasan PIP yang sensitif).
  const teamIds = (user) => {
    if (!['SPV', 'MANAGER'].includes(user.role)) return null;
    const ids = new Set([user.id]);
    for (const e of db.find('employees')) {
      if (user.department && e.department && e.department === user.department) ids.add(e.id);
      if (e.supervisorId === user.id) ids.add(e.id);
    }
    return ids;
  };
  const teamAllows = (user, employeeId) => {
    const team = teamIds(user);
    return team === null || team.has(employeeId);
  };
  const visible = (req, list) => {
    if (req.user.role === 'EMPLOYEE') return list.filter(x => x.employeeId === req.user.id);
    const team = teamIds(req.user);
    if (team !== null) return list.filter(x => team.has(x.employeeId));
    return list;
  };

  // ---------- OKR ----------
  app.post('/api/okr', mgr, (req, res) => {
    const { employeeId, title, period, keyResults } = req.body;
    const emp = employeeId ? db.findById('employees', employeeId) : null;
    if (!emp) return res.error('Karyawan tidak ditemukan.', 400);
    if (!teamAllows(req.user, emp.id)) return res.error('Anda hanya dapat membuat OKR untuk tim Anda.', 403);
    if (!String(title || '').trim()) return res.error('Judul objective wajib diisi.', 400);
    if (!String(period || '').trim()) return res.error('Periode wajib diisi (mis. 2026-Q4).', 400);
    const krs = Array.isArray(keyResults) ? keyResults : [];
    if (!krs.length || krs.length > 10) return res.error('Key results: 1–10 item.', 400);
    const clean = [];
    for (const kr of krs) {
      if (!String(kr.description || '').trim()) return res.error('Deskripsi key result wajib diisi.', 400);
      const target = Number(kr.target);
      if (!Number.isFinite(target) || target <= 0) return res.error('Target key result harus angka lebih dari 0.', 400);
      clean.push({ description: String(kr.description).trim().slice(0, 500), target, current: 0, unit: String(kr.unit || '').trim().slice(0, 20) });
    }
    const created = db.insert('okr_objectives', { employeeId: emp.id, employeeName: emp.name, title: String(title).trim().slice(0, 500), period: String(period).trim().slice(0, 20), keyResults: clean, status: 'AKTIF', createdBy: req.user.id });
    recordAuditEvent(req, 'CREATE', 'okr_objective', created.id, { employeeId: emp.id, period: created.period });
    res.success(withProgress(created), 'Objective OKR dibuat.');
  });
  app.get('/api/okr', (req, res) => {
    let list = db.find('okr_objectives');
    if (req.query.employeeId) list = list.filter(o => o.employeeId === req.query.employeeId);
    if (req.query.period) list = list.filter(o => o.period === req.query.period);
    if (req.query.status) list = list.filter(o => o.status === String(req.query.status).toUpperCase());
    list = visible(req, list).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(list.map(withProgress));
  });
  app.patch('/api/okr/:id', mgr, (req, res) => {
    const obj = db.findById('okr_objectives', req.params.id);
    if (!obj) return res.error('Objective tidak ditemukan.', 404);
    if (!teamAllows(req.user, obj.employeeId)) return res.error('Anda hanya dapat mengubah OKR tim Anda.', 403);
    if (obj.status !== 'AKTIF') return res.error(`Objective berstatus ${obj.status} — sudah terkunci.`, 400);
    const updates = Array.isArray(req.body.updates) ? req.body.updates : [];
    const krs = (obj.keyResults || []).map(kr => ({ ...kr }));
    for (const u of updates) {
      const i = Number(u.index);
      if (!Number.isInteger(i) || i < 0 || i >= krs.length) return res.error(`Index key result tidak valid: ${u.index}.`, 400);
      const current = Number(u.current);
      if (!Number.isFinite(current) || current < 0) return res.error('Progress key result harus angka >= 0.', 400);
      krs[i].current = current;
    }
    const patch = { keyResults: krs };
    if (req.body.status) {
      if (!['SELESAI', 'DIBATALKAN'].includes(req.body.status)) return res.error('Status objective hanya SELESAI atau DIBATALKAN.', 400);
      patch.status = req.body.status;
    }
    const updated = db.update('okr_objectives', obj.id, patch);
    recordAuditEvent(req, 'UPDATE', 'okr_objective', obj.id, { progress: okrProgress(updated), status: updated.status });
    res.success(withProgress(updated), 'Objective diperbarui.');
  });
  app.delete('/api/okr/:id', hr, (req, res) => {
    const ok = db.delete('okr_objectives', req.params.id);
    if (!ok) return res.error('Objective tidak ditemukan.', 404);
    recordAuditEvent(req, 'DELETE', 'okr_objective', req.params.id);
    res.success(null, 'Objective dihapus.');
  });

  // ---------- PIP ----------
  const GOAL_STATUSES = ['BELUM', 'DALAM_PROSES', 'SELESAI'];
  app.post('/api/pip', mgr, (req, res) => {
    const { employeeId, title, reason, startDate, endDate, goals } = req.body;
    const emp = employeeId ? db.findById('employees', employeeId) : null;
    if (!emp) return res.error('Karyawan tidak ditemukan.', 400);
    if (!teamAllows(req.user, emp.id)) return res.error('Anda hanya dapat membuat PIP untuk tim Anda.', 403);
    if (!String(title || '').trim()) return res.error('Judul PIP wajib diisi.', 400);
    if (!isDateStr(startDate) || !isDateStr(endDate)) return res.error('Tanggal mulai & selesai PIP harus YYYY-MM-DD.', 400);
    if (endDate < startDate) return res.error('Tanggal selesai tidak boleh sebelum tanggal mulai.', 400);
    const raw = Array.isArray(goals) ? goals : [];
    if (!raw.length || raw.length > 20) return res.error('Tujuan PIP: 1–20 item.', 400);
    const clean = [];
    for (const g of raw) {
      const description = String((typeof g === 'string' ? g : g.description) || '').trim();
      if (!description) return res.error('Deskripsi tujuan PIP wajib diisi.', 400);
      clean.push({ description: description.slice(0, 500), target: String((typeof g === 'object' && g.target) || '').trim().slice(0, 200), status: 'BELUM' });
    }
    const created = db.insert('pips', { employeeId: emp.id, employeeName: emp.name, title: String(title).trim().slice(0, 500), reason: String(reason || '').trim().slice(0, 2000), startDate, endDate, goals: clean, checkIns: [], status: 'AKTIF', outcome: '', createdBy: req.user.id });
    recordAuditEvent(req, 'CREATE', 'pip', created.id, { employeeId: emp.id });
    res.success(created, 'PIP dibuat.');
  });
  app.get('/api/pip', (req, res) => {
    let list = db.find('pips');
    if (req.query.employeeId) list = list.filter(p => p.employeeId === req.query.employeeId);
    if (req.query.status) list = list.filter(p => p.status === String(req.query.status).toUpperCase());
    list = visible(req, list).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(list);
  });
  app.patch('/api/pip/:id', mgr, (req, res) => {
    const pip = db.findById('pips', req.params.id);
    if (!pip) return res.error('PIP tidak ditemukan.', 404);
    if (!teamAllows(req.user, pip.employeeId)) return res.error('Anda hanya dapat mengubah PIP tim Anda.', 403);
    if (pip.status !== 'AKTIF') return res.error(`PIP berstatus ${pip.status} — sudah terkunci.`, 400);
    const patch = {};
    if (req.body.checkIn) {
      const note = String(req.body.checkIn.note || '').trim();
      if (!note) return res.error('Catatan check-in wajib diisi.', 400);
      patch.checkIns = [...(pip.checkIns || []), { date: jakartaParts().date, note: note.slice(0, 2000), by: req.user.name || '' }];
    }
    if (req.body.goalIndex !== undefined) {
      const i = Number(req.body.goalIndex);
      const goals = (pip.goals || []).map(g => ({ ...g }));
      if (!Number.isInteger(i) || i < 0 || i >= goals.length) return res.error('Index tujuan tidak valid.', 400);
      if (!GOAL_STATUSES.includes(req.body.goalStatus)) return res.error('Status tujuan harus BELUM, DALAM_PROSES, atau SELESAI.', 400);
      goals[i].status = req.body.goalStatus;
      patch.goals = goals;
    }
    if (req.body.close) {
      const to = req.body.close.status;
      if (!['SELESAI', 'GAGAL', 'DIBATALKAN'].includes(to)) return res.error('Penutupan PIP hanya SELESAI, GAGAL, atau DIBATALKAN.', 400);
      const outcome = String(req.body.close.outcome || '').trim();
      if (!outcome) return res.error('Penutupan PIP wajib disertai outcome (alasan/hasil).', 400);
      patch.status = to;
      patch.outcome = outcome.slice(0, 2000);
      patch.closedAt = jakartaParts().date;
    }
    if (!Object.keys(patch).length) return res.error('Tidak ada perubahan yang dikirim.', 400);
    const updated = db.update('pips', pip.id, patch);
    recordAuditEvent(req, 'UPDATE', 'pip', pip.id, { status: updated.status });
    res.success(updated, 'PIP diperbarui.');
  });
  app.delete('/api/pip/:id', hr, (req, res) => {
    const ok = db.delete('pips', req.params.id);
    if (!ok) return res.error('PIP tidak ditemukan.', 404);
    recordAuditEvent(req, 'DELETE', 'pip', req.params.id);
    res.success(null, 'PIP dihapus.');
  });
}

module.exports = { registerPerformance, krProgress, okrProgress };
