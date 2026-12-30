// Kartu skor interview + offering letter (Fase B6).
// Scorecard: kriteria TETAP (5) agar nilai antar-pewawancara bisa
// dibandingkan — bukan kriteria bebas per pewawancara. Satu kartu per
// (kandidat, pewawancara); kirim ulang MEMPERBARUI kartu yang sama
// (pewawancara boleh merevisi setelah diskusi). Rata-rata dihitung
// server, tidak pernah dipercaya dari klien.
// Offering: memakai mesin merge Template Kontrak B2 (createContractDoc)
// dengan template OFFERING — nama & jabatan DIPAKSA dari data kandidat
// (dokumen selalu tentang kandidat itu). Hanya dari tahap INTERVIEW
// atau OFFER; kandidat HIRED/REJECTED ditolak. Dokumen dibuat DRAF
// (tetap ditinjau HR sebelum diterbitkan, seperti kontrak lain) dan
// tahap kandidat berpindah ke OFFER.
const CRITERIA = [
  { key: 'technical', label: 'Kompetensi Teknis' },
  { key: 'experience', label: 'Pengalaman Relevan' },
  { key: 'communication', label: 'Komunikasi' },
  { key: 'culture', label: 'Kesesuaian Budaya' },
  { key: 'potential', label: 'Potensi Berkembang' }
];
const RECOMMENDATIONS = ['LANJUT', 'DIPERTIMBANGKAN', 'TIDAK'];
function aggregate(scores) {
  const perCriterion = {};
  for (const c of CRITERIA) {
    const vals = scores.flatMap(s => (s.criteria || []).filter(x => x.key === c.key).map(x => x.score));
    perCriterion[c.key] = vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length * 10) / 10 : null;
  }
  const all = scores.flatMap(s => (s.criteria || []).map(x => x.score));
  const recommendations = {};
  for (const r of RECOMMENDATIONS) recommendations[r] = scores.filter(s => s.recommendation === r).length;
  return {
    count: scores.length,
    average: all.length ? Math.round(all.reduce((a, b) => a + b, 0) / all.length * 10) / 10 : null,
    perCriterion, recommendations
  };
}
function registerInterview(app, ctx) {
  const { db, recordAuditEvent, requireRoles, createContractDoc } = ctx;
  const hr = requireRoles('HR', 'SUPERADMIN');
  const criteriaByKey = Object.fromEntries(CRITERIA.map(c => [c.key, c]));

  app.post('/api/recruitment/:id/scores', hr, (req, res) => {
    const cand = db.findById('recruitment', req.params.id);
    if (!cand) return res.error('Kandidat tidak ditemukan', 404);
    if (cand.stage === 'HIRED' || cand.stage === 'REJECTED') return res.error('Kandidat sudah final (HIRED/REJECTED) — tidak bisa dinilai lagi.', 400);
    const input = Array.isArray(req.body && req.body.criteria) ? req.body.criteria : [];
    if (!input.length) return res.error('Minimal satu kriteria harus dinilai.', 400);
    const criteria = [];
    for (const row of input) {
      const def = criteriaByKey[row.key];
      if (!def) return res.error(`Kriteria tidak dikenal: ${row.key}.`, 400);
      const score = Number(row.score);
      if (!Number.isInteger(score) || score < 1 || score > 5) return res.error(`Nilai ${def.label} harus bilangan bulat 1–5.`, 400);
      if (criteria.some(c => c.key === row.key)) return res.error(`Kriteria ${def.label} dinilai dua kali.`, 400);
      criteria.push({ key: row.key, label: def.label, score, note: String(row.note || '').trim().slice(0, 500) });
    }
    const recommendation = req.body.recommendation;
    if (!RECOMMENDATIONS.includes(recommendation)) return res.error('Rekomendasi harus LANJUT, DIPERTIMBANGKAN, atau TIDAK.', 400);
    const notes = String(req.body.notes || '').trim().slice(0, 2000);
    const total = criteria.reduce((a, c) => a + c.score, 0);
    const average = Math.round(total / criteria.length * 10) / 10;
    const existing = db.find('interview_scores', s => s.candidateId === cand.id && s.interviewerId === req.user.id)[0];
    const payload = { candidateId: cand.id, interviewerId: req.user.id, interviewerName: req.user.name || '', criteria, total, average, recommendation, notes };
    let card;
    if (existing) {
      card = db.update('interview_scores', existing.id, payload);
      recordAuditEvent(req, 'INTERVIEW_SCORED', 'interview_score', card.id, { candidateId: cand.id, average, recommendation, updated: true });
    } else {
      card = db.insert('interview_scores', payload);
      recordAuditEvent(req, 'INTERVIEW_SCORED', 'interview_score', card.id, { candidateId: cand.id, average, recommendation });
    }
    const scores = db.find('interview_scores', s => s.candidateId === cand.id);
    res.success({ card, aggregate: aggregate(scores) }, existing ? 'Kartu skor diperbarui.' : 'Kartu skor disimpan.');
  });

  app.get('/api/recruitment/:id/scores', hr, (req, res) => {
    const cand = db.findById('recruitment', req.params.id);
    if (!cand) return res.error('Kandidat tidak ditemukan', 404);
    const scores = db.find('interview_scores', s => s.candidateId === cand.id)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success({ candidate: cand, scores, aggregate: aggregate(scores) });
  });

  app.delete('/api/recruitment/:id/scores/:scoreId', hr, (req, res) => {
    const card = db.findById('interview_scores', req.params.scoreId);
    if (!card || card.candidateId !== req.params.id) return res.error('Kartu skor tidak ditemukan untuk kandidat ini.', 404);
    db.delete('interview_scores', card.id);
    recordAuditEvent(req, 'INTERVIEW_SCORE_DELETED', 'interview_score', card.id, { candidateId: req.params.id });
    res.success(null, 'Kartu skor dihapus.');
  });

  app.post('/api/recruitment/:id/offering', hr, (req, res) => {
    const cand = db.findById('recruitment', req.params.id);
    if (!cand) return res.error('Kandidat tidak ditemukan', 404);
    if (cand.stage === 'HIRED' || cand.stage === 'REJECTED') return res.error('Kandidat sudah final (HIRED/REJECTED) — tidak bisa dibuatkan offering.', 400);
    if (!['INTERVIEW', 'OFFER'].includes(cand.stage)) return res.error(`Offering hanya dibuat dari tahap INTERVIEW atau OFFER (kandidat ini di ${cand.stage}).`, 400);
    const fields = {
      candidateName: cand.name, position: cand.position,
      contractType: req.body.contractType, candidateGender: req.body.candidateGender,
      candidateAge: req.body.candidateAge, candidateNik: req.body.candidateNik,
      candidateAddress: req.body.candidateAddress, companyBusinessType: req.body.companyBusinessType,
      department: req.body.department, joinDate: req.body.joinDate, endDate: req.body.endDate,
      probationMonths: req.body.probationMonths, salary: req.body.salary,
      workLocation: req.body.workLocation, offerValidUntil: req.body.offerValidUntil,
      companyRepName: req.body.companyRepName, companyRepTitle: req.body.companyRepTitle
    };
    const created = createContractDoc(db, ctx, 'OFFERING', null, fields, req.user);
    if (created.error) return res.error(created.error, 400);
    db.update('contract_docs', created.doc.id, { candidateId: cand.id });
    const updated = db.update('recruitment', cand.id, { stage: 'OFFER', offeringDocId: created.doc.id, offeringSummary: { contractType: fields.contractType || '', salary: fields.salary || null, joinDate: fields.joinDate || '', endDate: fields.endDate || '', department: fields.department || '', workLocation: fields.workLocation || '', offerValidUntil: fields.offerValidUntil || '' } });
    recordAuditEvent(req, 'OFFERING_CREATED', 'contract_doc', created.doc.id, { candidateId: cand.id, refNumber: created.doc.refNumber });
    recordAuditEvent(req, 'UPDATE', 'recruitment', cand.id, { stage: 'OFFER', offeringDocId: created.doc.id });
    const { body, ...docMeta } = created.doc;
    res.success({ candidate: updated, doc: { ...docMeta, candidateId: cand.id } }, `Offering DRAF ${created.doc.refNumber} dibuat untuk ${cand.name}; tahap kandidat menjadi OFFER.`);
  });
}

module.exports = { registerInterview, CRITERIA, RECOMMENDATIONS, aggregate };
