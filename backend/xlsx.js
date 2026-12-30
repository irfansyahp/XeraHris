// Pembaca XLSX MINIMAL untuk impor (27 Okt 2026) — bukan library Excel full.
// XLSX = ZIP berisi XML. Parser ini hanya memakai zlib bawaan Node, tanpa
// dependensi luar, dan hanya membaca yang dibutuhkan impor:
// - sheet pertama (nama + relasi dari workbook.xml),
// - teks bersama (sharedStrings.xml),
// - sel: teks bersama, string inline, angka, boolean, string hasil formula.
// Tanggal dikenali dari format angka sel (built-in + custom) lalu diubah
// menjadi YYYY-MM-DD. Yang TIDAK didukung (sengaja): .xls lama (biner BIFF),
// file berpassword/terenkripsi, evaluasi formula (hanya nilai tersimpan),
// gambar, sheet kedua dan seterusnya, style selain format tanggal.
// Keamanan: tolak entri terenkripsi, batasi jumlah entri dan total ukuran
// hasil dekompresi (anti zip-bomb), abaikan DTD/entitas eksternal — parser
// XML di sini hanya regex atas tag yang dikenal, bukan parser XML umum.
const zlib = require('zlib');

function decodeEntities(s) {
  return String(s || '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    if (e.startsWith('#x')) { const c = parseInt(e.slice(2), 16); return Number.isNaN(c) ? '' : String.fromCodePoint(c); }
    const c = parseInt(e.slice(1), 10); return Number.isNaN(c) ? '' : String.fromCodePoint(c);
  });
}

function unzip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('File bukan XLSX yang valid.');
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('File bukan XLSX yang valid (bukan ZIP).');
  // Cari End of Central Directory dari akhir (komentar ZIP maks 64KB).
  let eocd = -1;
  const start = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= start; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Struktur ZIP tidak ditemukan (mungkin file ZIP64 — tidak didukung).');
  const total = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total > 200) throw new Error('Terlalu banyak entri di dalam file XLSX.');
  const files = new Map();
  let totalUncompressed = 0;
  let p = cdOffset;
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Direktori ZIP rusak.');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (flags & 0x01) throw new Error('File XLSX terenkripsi/berpassword tidak didukung.');
    if (name.endsWith('/')) continue;
    totalUncompressed += uncompSize;
    if (totalUncompressed > 10 * 1024 * 1024) throw new Error('Ukuran hasil dekompresi melebihi batas 10 MB (kemungkinan zip-bomb).');
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('Header file ZIP rusak.');
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    let raw;
    if (method === 0) raw = Buffer.from(comp);
    else if (method === 8) raw = zlib.inflateRawSync(comp);
    else throw new Error(`Metode kompresi ZIP ${method} tidak didukung.`);
    if (raw.length > 10 * 1024 * 1024) throw new Error('Satu entri XLSX melebihi batas 10 MB.');
    files.set(name, raw.toString('utf8'));
  }
  return files;
}

function colIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// Format angka built-in Excel yang berarti tanggal/jam.
const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47]);
function isDateFormat(fmt) {
  if (!fmt) return false;
  const f = String(fmt).replace(/"[^"]*"/g, '').toLowerCase();
  // Format tanggal mengandung y/m/d; format jam saja (h:mm) bukan tanggal.
  return /y/.test(f) || /m[^a-z]*d|d[^a-z]*m/.test(f) || /\bmm\/dd\b|\bdd\/mm\b/.test(f);
}
function excelSerialToDate(serial) {
  // 25569 = hari dari 1899-12-30 ke 1970-01-01 (menangani bug kabisat 1900).
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function parseXlsx(buf) {
  const files = unzip(buf);
  // Shared strings.
  const shared = [];
  const ssXml = files.get('xl/sharedStrings.xml');
  if (ssXml) {
    const siRe = /<si>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = siRe.exec(ssXml)) !== null) {
      const parts = [];
      const tRe = /<t[^>]*>([\s\S]*?)<\/t>/g;
      let t;
      while ((t = tRe.exec(m[1])) !== null) parts.push(decodeEntities(t[1]));
      shared.push(parts.join(''));
    }
  }
  // Format angka: custom numFmts + cellXfs.
  const stylesXml = files.get('xl/styles.xml') || '';
  const customFmts = new Map();
  const fmtRe = /<numFmt[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g;
  let fm;
  while ((fm = fmtRe.exec(stylesXml)) !== null) customFmts.set(Number(fm[1]), decodeEntities(fm[2]));
  const xfFormats = [];
  const xfsMatch = stylesXml.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/);
  if (xfsMatch) {
    const xfRe = /<xf[^>]*numFmtId="(\d+)"[^>]*>/g;
    let xf;
    while ((xf = xfRe.exec(xfsMatch[1])) !== null) xfFormats.push(Number(xf[1]));
  }
  const styleIsDate = (idx) => {
    if (idx === null || idx === undefined || !xfFormats.length) return false;
    const id = xfFormats[idx];
    if (id === undefined) return false;
    if (BUILTIN_DATE.has(id)) return true;
    if (id === 49) return false; // @ = teks
    return isDateFormat(customFmts.get(id));
  };
  // Sheet pertama dari workbook + relasi.
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const wbXml = files.get('xl/workbook.xml');
  const relsXml = files.get('xl/_rels/workbook.xml.rels');
  if (wbXml && relsXml) {
    const sheetMatch = wbXml.match(/<sheet[^>]*r:id="([^"]+)"[^>]*>/);
    if (sheetMatch) {
      const relRe = new RegExp(`<Relationship[^>]*Id="${sheetMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*Target="([^"]+)"`);
      const relMatch = relsXml.match(relRe);
      if (relMatch) {
        let target = relMatch[1].replace(/^\//, '');
        if (!target.startsWith('xl/')) target = 'xl/' + target.replace(/^\.\//, '');
        if (files.has(target)) sheetPath = target;
      }
    }
  }
  const sheetXml = files.get(sheetPath);
  if (!sheetXml) throw new Error('Sheet pertama tidak ditemukan di dalam file XLSX.');
  const rows = [];
  const rowRe = /<row[^>]*>([\s\S]*?)<\/row>/g;
  let rowM;
  while ((rowM = rowRe.exec(sheetXml)) !== null) {
    const cells = [];
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
    let cellM;
    while ((cellM = cellRe.exec(rowM[1])) !== null) {
      const attrs = cellM[1] || cellM[3] || '';
      const refM = attrs.match(/\br="([A-Z]+)\d+"/);
      if (!refM) continue;
      const letters = refM[1];
      const styleM = attrs.match(/\bs="(\d+)"/);
      const typeM = attrs.match(/\bt="([^"]+)"/);
      const styleIdx = styleM ? Number(styleM[1]) : null;
      const type = typeM ? typeM[1] : null;
      const inner = cellM[2] || '';
      const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
      const isMatch = inner.match(/<is>([\s\S]*?)<\/is>/);
      let value = '';
      if (type === 's' && vMatch) {
        const idx = parseInt(vMatch[1], 10);
        value = Number.isNaN(idx) ? '' : (shared[idx] !== undefined ? shared[idx] : '');
      } else if (type === 'inlineStr' && isMatch) {
        const parts = [];
        const tRe = /<t[^>]*>([\s\S]*?)<\/t>/g;
        let t;
        while ((t = tRe.exec(isMatch[1])) !== null) parts.push(decodeEntities(t[1]));
        value = parts.join('');
      } else if (type === 'b' && vMatch) {
        value = vMatch[1] === '1' ? 'TRUE' : 'FALSE';
      } else if (type === 'e') {
        value = '';
      } else if (vMatch) {
        const num = Number(vMatch[1]);
        if (!Number.isNaN(num) && styleIsDate(styleIdx) && num > 0 && num < 2958466) {
          value = excelSerialToDate(num) || String(vMatch[1]);
        } else {
          value = vMatch[1];
        }
      } else if (type === 'str' && vMatch) {
        value = decodeEntities(vMatch[1]);
      }
      cells[colIndex(letters)] = String(value);
    }
    // Rapatkan sel kosong di tengah agar posisi kolom sesuai header.
    const maxIdx = cells.length - 1;
    const row = [];
    for (let i = 0; i <= maxIdx; i++) row.push(cells[i] !== undefined ? cells[i] : '');
    if (row.some(c => String(c).trim() !== '')) rows.push(row);
  }
  if (!rows.length) throw new Error('Sheet pertama kosong.');
  if (rows.length > 5000) throw new Error('Sheet melebihi batas 5000 baris per impor.');
  const maxCols = Math.max(...rows.map(r => r.length));
  if (maxCols > 50) throw new Error('Sheet melebihi batas 50 kolom.');
  return rows;
}

module.exports = { parseXlsx };
