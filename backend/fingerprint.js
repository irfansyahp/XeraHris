// Impor absensi mesin fingerprint (Fase B3).
// Mesin fingerprint mengekspor CSV dengan kolom yang bervariasi antar
// merek (Solution, Fingerspot, dsb.), jadi importer ini:
// - mendeteksi header dari alias nama kolom (ID/PIN/NIK, nama, waktu,
//   status), atau memakai posisi [ID, Waktu, Status?] bila tanpa header;
// - menerima tanggal DD/MM/YYYY (kebiasaan ekspor Indonesia) maupun
//   YYYY-MM-DD, dan kolom waktu terpisah maupun gabungan;
// - memasangkan tap per karyawan per hari: IN pertama = clockIn,
//   OUT terakhir = clockOut (tanpa status: paling awal/paling akhir);
// - TIDAK PERNAH menimpa data yang sudah ada: baris yang sudah diimpor
//   dilewati sebagai duplikat, baris presensi manual/online dilewati
//   sebagai konflik (data manual menang) — impor ulang file yang sama
//   aman (idempotent).
// Pencocokan karyawan: NIK persis dulu, lalu nama persis (harus unik).
// Bila NIK karyawan diisi sama dengan PIN fingerprint, pencocokan
// menjadi deterministik — itu cara yang disarankan di UI.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}
const NORM = (s) => String(s || '').trim().toLowerCase().replace(/[\s._-]+/g, ' ');
const ID_ALIASES = ['id', 'pin', 'nik', 'no', 'userid', 'user id', 'enroll', 'enroll id', 'emp id', 'employee id', 'kode', 'finger id'];
const NAME_ALIASES = ['nama', 'name', 'nama karyawan', 'employee', 'employee name', 'nama pegawai'];
const DATETIME_ALIASES = ['waktu', 'datetime', 'date time', 'tanggal waktu', 'timestamp', 'tgl waktu', 'check time'];
const DATE_ALIASES = ['tanggal', 'date', 'tgl'];
const TIME_ALIASES = ['jam', 'waktu', 'time', 'clock'];
const STATUS_ALIASES = ['status', 'keterangan', 'check', 'tipe', 'in out', 'mode', 'jenis', 'inout'];
function detectColumns(header) {
  const cols = { id: -1, name: -1, datetime: -1, date: -1, time: -1, status: -1 };
  header.forEach((h, i) => {
    const n = NORM(h);
    if (cols.id < 0 && ID_ALIASES.includes(n)) cols.id = i;
    else if (cols.name < 0 && NAME_ALIASES.includes(n)) cols.name = i;
    else if (cols.datetime < 0 && DATETIME_ALIASES.includes(n)) cols.datetime = i;
    else if (cols.date < 0 && DATE_ALIASES.includes(n)) cols.date = i;
    else if (cols.time < 0 && TIME_ALIASES.includes(n)) cols.time = i;
    else if (cols.status < 0 && STATUS_ALIASES.includes(n)) cols.status = i;
  });
  return cols;
}
function isDateStr(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(String(s) + 'T00:00:00Z'));
}
function parseDatePart(s) {
  const v = String(s || '').trim();
  let m = v.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    return isDateStr(iso) ? iso : null;
  }
  // Format ekspor Indonesia: DD/MM/YYYY (atau DD-MM-YYYY).
  m = v.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (m) {
    const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return isDateStr(iso) ? iso : null;
  }
  return null;
}
function parseTimePart(s) {
  const m = String(s || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
function parseKind(s) {
  const n = NORM(s);
  if (['in', 'masuk', 'masuk kerja', 'check in', 'checkin', 'c in', 'i'].includes(n)) return 'IN';
  if (['out', 'keluar', 'pulang', 'check out', 'checkout', 'c out', 'o'].includes(n)) return 'OUT';
  return null;
}

function registerFingerprint(app, ctx) {
  const { db, jakartaParts, recordAuditEvent, requireRoles } = ctx;
  const hr = requireRoles('HR', 'SUPERADMIN');

  app.post('/api/attendance/import-fingerprint', hr, (req, res) => {
    const csv = req.body.csv;
    if (typeof csv !== 'string' || !csv.trim()) return res.error('Isi CSV wajib diisi.', 400);
    if (csv.length > 2_000_000) return res.error('CSV melebihi batas 2 MB.', 400);
    const rows = parseCsv(csv);
    if (!rows.length) return res.error('CSV kosong.', 400);
    if (rows.length > 5000) return res.error('CSV melebihi batas 5000 baris per impor.', 400);
    const fileName = String(req.body.fileName || '').slice(0, 120);

    // Deteksi header: baris pertama mengandung alias kolom yang dikenal.
    let cols = null;
    let dataRows = rows;
    let headerRow = null;
    const first = rows[0].map(NORM);
    if (first.some(h => [...ID_ALIASES, ...NAME_ALIASES, ...DATETIME_ALIASES, ...DATE_ALIASES, ...TIME_ALIASES, ...STATUS_ALIASES].includes(h))) {
      headerRow = rows[0];
      cols = detectColumns(headerRow);
      dataRows = rows.slice(1);
    }
    if (!cols) {
      // Tanpa header: posisi [ID/NIK, Waktu, Status?].
      cols = { id: 0, name: -1, datetime: 1, date: -1, time: -1, status: 2 };
    }
    if (cols.id < 0 && cols.name < 0) {
      return res.error('Kolom identitas tidak ditemukan. Sertakan kolom ID/PIN/NIK atau Nama.', 400);
    }
    if (cols.datetime < 0 && cols.date < 0) {
      return res.error('Kolom waktu tidak ditemukan. Sertakan kolom Waktu atau Tanggal + Jam.', 400);
    }

    const employees = db.find('employees');
    const byNik = new Map();
    const byName = new Map();
    for (const e of employees) {
      if (e.nik) byNik.set(String(e.nik).toLowerCase(), e);
      const n = String(e.name || '').toLowerCase();
      if (n) {
        if (!byName.has(n)) byName.set(n, []);
        byName.get(n).push(e);
      }
    }
    const errors = [];
    const entries = []; // {employee, date, time, kind, rowNo}
    dataRows.forEach((r, idx) => {
      const rowNo = (headerRow ? 2 : 1) + idx;
      const idVal = cols.id >= 0 ? String(r[cols.id] || '').trim() : '';
      const nameVal = cols.name >= 0 ? String(r[cols.name] || '').trim() : '';
      let date = null;
      let time = null;
      if (cols.datetime >= 0) {
        const raw = String(r[cols.datetime] || '').trim();
        const parts = raw.split(/[T ]+/).filter(Boolean);
        if (parts.length >= 2) { date = parseDatePart(parts[0]); time = parseTimePart(parts[1]); }
        else if (parts.length === 1) { date = parseDatePart(parts[0]); }
      } else {
        date = parseDatePart(r[cols.date]);
        time = parseTimePart(r[cols.time]);
      }
      if (!date || !time) {
        errors.push({ row: rowNo, reason: 'Tanggal/waktu tidak bisa dibaca.' });
        return;
      }
      let emp = null;
      if (idVal && byNik.has(idVal.toLowerCase())) emp = byNik.get(idVal.toLowerCase());
      else if (nameVal && byName.has(nameVal.toLowerCase())) {
        const cands = byName.get(nameVal.toLowerCase());
        if (cands.length === 1) emp = cands[0];
        else { errors.push({ row: rowNo, reason: `Nama "${nameVal}" cocok dengan ${cands.length} karyawan — pakai NIK/PIN untuk membedakan.` }); return; }
      }
      if (!emp) {
        errors.push({ row: rowNo, reason: `Karyawan tidak ditemukan (ID: ${idVal || '—'}, Nama: ${nameVal || '—'}). Samakan NIK karyawan dengan PIN fingerprint.` });
        return;
      }
      const kind = cols.status >= 0 ? parseKind(r[cols.status]) : null;
      entries.push({ employee: emp, date, time, kind, rowNo });
    });

    // Pasangkan per karyawan per hari.
    const groups = new Map();
    for (const e of entries) {
      const k = e.employee.id + '|' + e.date;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    const p = jakartaParts();
    const batchId = 'FP-' + Date.now();
    let imported = 0;
    let skippedDuplicate = 0;
    let skippedConflict = 0;
    const skipped = [];
    for (const [key, list] of groups) {
      const [employeeId, date] = key.split('|');
      const sorted = [...list].sort((a, b) => a.time.localeCompare(b.time));
      const ins = sorted.filter(x => x.kind === 'IN');
      const outs = sorted.filter(x => x.kind === 'OUT');
      const clockIn = (ins.length ? ins[0] : sorted[0]).time;
      const clockOut = outs.length
        ? outs[outs.length - 1].time
        : (sorted.length > 1 ? sorted[sorted.length - 1].time : null);
      const finalOut = clockOut && clockOut !== clockIn ? clockOut : null;
      const existing = db.findOne('attendance', a => a.employeeId === employeeId && a.date === date);
      if (existing) {
        if (existing.source === 'FINGERPRINT_IMPORT') { skippedDuplicate++; skipped.push({ employeeId, date, reason: 'Sudah pernah diimpor (duplikat dilewati).' }); }
        else { skippedConflict++; skipped.push({ employeeId, date, reason: 'Sudah ada presensi manual/online — data lama dipertahankan.' }); }
        continue;
      }
      const emp = sorted[0].employee;
      db.insert('attendance', {
        employeeId, employeeName: emp.name, date, clockIn, clockOut: finalOut,
        status: finalOut ? 'PRESENT' : 'WORKING',
        location: 'Mesin fingerprint', geoStatus: 'UNVERIFIED',
        attendanceMode: 'FINGERPRINT', source: 'FINGERPRINT_IMPORT', importBatchId: batchId
      });
      imported++;
    }
    const batch = db.insert('fingerprint_imports', {
      batchId, fileName, rowCount: dataRows.length, parsed: entries.length,
      imported, skippedDuplicate, skippedConflict, errors, skipped,
      byId: req.user.id, byName: req.user.name || '', at: `${p.date} ${p.time}`
    });
    recordAuditEvent(req, 'FINGERPRINT_IMPORT', 'fingerprint_import', batchId, { imported, skippedDuplicate, skippedConflict, errors: errors.length });
    res.success({
      batchId, totalRows: dataRows.length, parsed: entries.length, imported,
      skippedDuplicate, skippedConflict, errors, skipped
    }, `Impor selesai: ${imported} presensi baru, ${skippedDuplicate} duplikat dilewati, ${skippedConflict} konflik dipertahankan, ${errors.length} baris gagal.`);
  });

  app.get('/api/attendance/import-batches', hr, (req, res) => {
    const list = db.find('fingerprint_imports')
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
      .slice(0, 20);
    res.success(list);
  });
}

module.exports = { registerFingerprint };
