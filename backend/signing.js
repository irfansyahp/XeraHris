// Tanda tangan elektronik internal (Fase B9).
// BATAS JUJUR — baca dulu: ini BUKAN tanda tangan elektronik
// tersertifikasi PSrE (UU ITE). Yang dibangun di sini adalah tanda
// tangan elektronik internal: penandatangan terikat akun + konfirmasi
// kata sandi, dicatat siapa/kapan, dan isi dokumen disegel hash
// SHA-256 pada saat penandatanganan. Verifikasi menghitung ulang hash
// isi dokumen saat ini dan membandingkannya dengan segel — bila isi
// berubah setelah ditandatangani, verifikasi melaporkan TIDAK COCOK.
// Untuk dokumen yang membutuhkan kekuatan pembuktian sertifikat
// (PSrE), gunakan penyedia tersertifikasi — di luar skop modul ini.
// Aturan: hanya dokumen TERBIT yang bisa ditandatangani (DRAF masih
// bisa berubah); penandatangan = karyawan pemilik dokumen ATAU
// HR/SUPERADMIN (pihak perusahaan); satu tanda tangan per orang per
// dokumen; kata sandi wajib dikonfirmasi ulang.
const crypto = require('crypto');
function hashDoc(body) {
  return crypto.createHash('sha256').update(String(body || ''), 'utf8').digest('hex');
}
function jakartaNow() {
  try {
    return new Date().toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', hour12: false }).replace(',', '');
  } catch (_) { return new Date().toISOString(); }
}
function registerSigning(app, ctx) {
  const { db, recordAuditEvent, verifyPassword } = ctx;
  const canSeeDoc = (req, doc) => {
    if (['HR', 'SUPERADMIN'].includes(req.user.role)) return true;
    return !!doc.employeeId && String(doc.employeeId) === String(req.user.id);
  };
  app.post('/api/contracts/:id/sign', (req, res) => {
    const doc = db.findById('contract_docs', req.params.id);
    if (!doc) return res.error('Dokumen tidak ditemukan.', 404);
    if (doc.status !== 'TERBIT') return res.error('Hanya dokumen TERBIT yang bisa ditandatangani (DRAF masih bisa berubah).', 400);
    if (!canSeeDoc(req, doc)) return res.error('Anda bukan pihak dokumen ini.', 403);
    if (!verifyPassword(String(req.body.password || ''), req.user.passwordHash)) return res.error('Kata sandi tidak sesuai.', 401);
    const existing = db.find('signatures', s => s.docId === doc.id && s.signerId === req.user.id)[0];
    if (existing) return res.error('Anda sudah menandatangani dokumen ini.', 409);
    const sig = db.insert('signatures', {
      docId: doc.id, docRefNumber: doc.refNumber,
      signerId: req.user.id, signerName: req.user.name || '', signerRole: req.user.role,
      signedAtJakarta: jakartaNow(), docHash: hashDoc(doc.body)
    });
    recordAuditEvent(req, 'SIGNATURE_CREATED', 'signature', sig.id, { docId: doc.id, refNumber: doc.refNumber });
    res.success({ ...sig, hashMatch: true }, 'Dokumen ditandatangani. Segel hash SHA-256 tercatat.');
  });
  app.get('/api/contracts/:id/signatures', (req, res) => {
    const doc = db.findById('contract_docs', req.params.id);
    if (!doc) return res.error('Dokumen tidak ditemukan.', 404);
    if (!canSeeDoc(req, doc)) return res.error('Anda bukan pihak dokumen ini.', 403);
    const currentHash = hashDoc(doc.body);
    const signatures = db.find('signatures', s => s.docId === doc.id)
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
      .map(s => ({ ...s, hashMatch: s.docHash === currentHash }));
    res.success({
      doc: { id: doc.id, refNumber: doc.refNumber, title: doc.title, status: doc.status },
      signatures, docTampered: signatures.some(s => !s.hashMatch), currentHash
    });
  });
}

module.exports = { registerSigning, hashDoc };
