// exports_official.js — Ekspor berkas resmi dari payroll TERPUBLIKASI (Xera HR)
// Tiga jalur pelaporan bulanan Indonesia:
//   1) BPJS Ketenagakerjaan — file "Upload Upah" untuk New SIPP + rekap rincian iuran per program.
//   2) BPJS Kesehatan — file data upah/iuran untuk E-Dabu.
//   3) PPh 21 — layout Converter Excel BPMP Coretax (bukti potong bulanan pegawai tetap).
// Prinsip: ekspor HANYA dari record payroll yang sudah dipublikasikan (final), tidak pernah
// dari hitungan draft — angka yang dilaporkan ke negara harus sama dengan slip karyawan.
// Tarif iuran perusahaan: JKK sesuai kelas risiko (default 0,54%, dapat diatur lewat dokumen
// settings id 'payroll-config' field jkkRate), JKM 0,30%, JHT perusahaan 3,7%,
// JP perusahaan 2% (plafon sama dengan payroll_calc), Kesehatan perusahaan 4%.

const BPJS_JP_CAP = 10042300; // selaras payroll_calc.js
const BPJS_KES_CAP = 12000000; // selaras payroll_calc.js

// Netralisasi formula CSV (Fase 2-3, M10): pola yang sama dengan csvSafeText
// di server.js — teks yang diawali =, +, -, @, tab, atau CR bisa dieksekusi
// sebagai formula saat berkas dibuka di Excel. Hanya diterapkan pada STRING:
// angka (termasuk nilai negatif yang sah) tidak boleh diubah bentuknya di
// berkas resmi BPJS/PPh21.
function csvSafeText(s) {
  let text = String(s === undefined || s === null ? '' : s);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return text;
}
function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'string' ? csvSafeText(v) : String(v);
  return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const r of rows) lines.push(r.map(csvCell).join(','));
  return lines.join('\r\n') + '\r\n';
}
function ddmmyyyy(iso) {
  if (!iso) return '';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[3] + '/' + m[2] + '/' + m[1] : String(iso);
}
function lastDayOfPeriod(period) {
  const m = String(period || '').match(/^(\d{4})-(\d{2})/);
  if (!m) return '';
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return String(last).padStart(2, '0') + '/' + m[2] + '/' + m[1];
}
function employerShares(baseSalary, jkkRate) {
  const base = Number(baseSalary) || 0;
  return {
    jkk: Math.round(base * jkkRate),
    jkm: Math.round(base * 0.003),
    jht: Math.round(base * 0.037),
    jp: Math.round(Math.min(base, BPJS_JP_CAP) * 0.02),
    kes: Math.round(Math.min(base, BPJS_KES_CAP) * 0.04)
  };
}
function jkkRateFrom(db) {
  try {
    const cfg = db.findOne('settings', s => s.id === 'payroll-config');
    const r = cfg && Number(cfg.jkkRate);
    if (r > 0 && r < 0.05) return r;
  } catch (e) { /* abaikan, pakai bawaan */ }
  return 0.0054; // kelas risiko II (sedang)
}

// Gabungkan item payroll terpublikasi dengan data master karyawan.
// Mengembalikan null bila periode belum dipublikasikan.
function periodRows(db, period) {
  const record = db.findOne('payrolls', p => p.period === period);
  if (!record || !Array.isArray(record.items)) return null;
  const employees = db.find('employees') || [];
  const byId = new Map(employees.map(e => [e.id, e]));
  return record.items.map(item => ({ item, emp: byId.get(item.employeeId) || {} }));
}

function validate(db, period) {
  const rows = periodRows(db, period);
  if (!rows) return { published: false, period, warnings: [], employees: 0 };
  const warnings = [];
  for (const pair of rows) {
    const item = pair.item, emp = pair.emp;
    const missing = [];
    if (!emp.nikKtp || String(emp.nikKtp).length !== 16) missing.push('NIK KTP (16 digit)');
    if (!emp.npwp) missing.push('NPWP');
    if (!emp.bpjsTkNumber || emp.bpjsTkNumber === '0000000000000') missing.push('Nomor BPJS TK (KPJ)');
    if (!emp.bpjsKesNumber || emp.bpjsKesNumber === '0000000000000') missing.push('Nomor BPJS Kesehatan');
    if (!emp.birthDate) missing.push('Tanggal lahir');
    if (missing.length) warnings.push({ employeeId: item.employeeId, name: item.name, missing });
  }
  return { published: true, period, employees: rows.length, warnings, jkkRatePercent: jkkRateFrom(db) * 100 };
}

function fixedAllowances(item) {
  return (Number(item.posAllowance) || 0) + (Number(item.mealAllowance) || 0) + (Number(item.transportAllowance) || 0);
}

const BUILDERS = {
  // 1) New SIPP — Upload Upah (field mengikuti template Excel SIPP)
  'bpjs-tk-sipp': {
    filename: p => 'SIPP-Upload-Upah-' + p + '.csv',
    build(db, period, rows) {
      const headers = ['KPJ', 'NIK', 'Nama Tenaga Kerja', 'Tanggal Lahir', 'Upah Pokok', 'Tunjangan Tetap', 'Total Upah Dilaporkan'];
      const data = rows.map(pair => {
        const item = pair.item, emp = pair.emp;
        const fixed = fixedAllowances(item);
        const total = (Number(item.baseSalary) || 0) + fixed;
        return [emp.bpjsTkNumber || '', emp.nikKtp || '', item.name, ddmmyyyy(emp.birthDate), item.baseSalary, fixed, total];
      });
      return toCsv(headers, data);
    }
  },
  // 1b) Rekap rincian iuran BPJS TK per program (perusahaan + karyawan) untuk rekonsiliasi HR/Finance
  'bpjs-tk-rekap': {
    filename: p => 'Rekap-Iuran-BPJS-TK-' + p + '.csv',
    build(db, period, rows) {
      const rate = jkkRateFrom(db);
      const headers = ['Nama', 'KPJ', 'NIK KTP', 'Upah Dilaporkan', 'JKK Perusahaan', 'JKM Perusahaan', 'JHT Perusahaan', 'JHT Karyawan', 'JP Perusahaan', 'JP Karyawan', 'Total Iuran'];
      const totals = [0, 0, 0, 0, 0, 0, 0];
      const data = rows.map(pair => {
        const item = pair.item, emp = pair.emp;
        const upah = (Number(item.baseSalary) || 0) + fixedAllowances(item);
        const er = employerShares(item.baseSalary, rate);
        const total = er.jkk + er.jkm + er.jht + (Number(item.bpjsJHT) || 0) + er.jp + (Number(item.bpjsJP) || 0);
        const vals = [er.jkk, er.jkm, er.jht, Number(item.bpjsJHT) || 0, er.jp, Number(item.bpjsJP) || 0, total];
        vals.forEach((v, i) => { totals[i] += v; });
        return [item.name, emp.bpjsTkNumber || '', emp.nikKtp || '', upah].concat(vals);
      });
      data.push(['TOTAL', '', '', ''].concat(totals));
      return toCsv(headers, data);
    }
  },
  // 2) BPJS Kesehatan — E-Dabu (data upah & iuran per peserta)
  'bpjs-kes-edabu': {
    filename: p => 'EDabu-BPJS-Kesehatan-' + p + '.csv',
    build(db, period, rows) {
      const headers = ['Nomor KA', 'NIK', 'Nama Peserta', 'Tanggal Lahir', 'Gaji Pokok', 'Tunjangan Tetap', 'Total Gaji Dilaporkan', 'Iuran Perusahaan 4%', 'Iuran Karyawan 1%', 'Total Iuran'];
      const data = rows.map(pair => {
        const item = pair.item, emp = pair.emp;
        const fixed = fixedAllowances(item);
        const totalGaji = (Number(item.baseSalary) || 0) + fixed;
        const erKes = employerShares(item.baseSalary, 0).kes;
        const eeKes = Number(item.bpjsKes) || 0;
        return [emp.bpjsKesNumber || '', emp.nikKtp || '', item.name, ddmmyyyy(emp.birthDate), item.baseSalary, fixed, totalGaji, erKes, eeKes, erKes + eeKes];
      });
      return toCsv(headers, data);
    }
  },
  // 3) PPh 21 — Converter BPMP Coretax (bukti potong bulanan pegawai tetap, kode objek 21-100-01)
  'pph21-bpmp': {
    filename: p => 'BPMP-PPh21-' + p + '.csv',
    build(db, period, rows) {
      const parts = String(period).split('-');
      const headers = ['Masa Pajak', 'Tahun Pajak', 'NPWP Penerima', 'NIK Penerima', 'Nama Penerima', 'Kode Objek Pajak', 'Penghasilan Bruto', 'Tarif TER (%)', 'PPh 21 Dipotong', 'Status PTKP', 'Kategori TER', 'Tanggal Pemotongan'];
      const data = rows.map(pair => {
        const item = pair.item, emp = pair.emp;
        const npwp = emp.npwp || emp.nikKtp || '';
        const tarif = String(item.pph21Rate || '').replace('%', '');
        return [parts[1] || '', parts[0] || '', npwp, emp.nikKtp || '', item.name, '21-100-01', item.grossSalary, tarif, item.pph21, item.ptkpStatus || '', item.pph21Category || '', lastDayOfPeriod(period)];
      });
      return toCsv(headers, data);
    }
  }
};

// --- XML Coretax BPMP PPh 21 (fitur #9) ---
// Struktur mengikuti template XML unggah massal Bukti Potong Bulanan Pegawai
// Tetap (BPMP) Coretax DJP; nilai-nilainya PERSIS dari baris yang sama dengan
// ekspor CSV pph21-bpmp. NPWP pemotong wajib ada di settings 'company-profile'
// field companyNpwp — tanpa itu berkas ditolak dibuat (header tidak lengkap).
// CATATAN: validasi satu kali terhadap skema Coretax terbaru disarankan pada
// pemakaian pertama; pemetaan elemen terpusat di fungsi ini.
function xmlEscape(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function buildBpmpXml(db, period) {
  const rows = periodRows(db, period);
  if (!rows) {
    return { error: 'Belum ada payroll terpublikasi untuk periode ' + period + '. XML Coretax hanya dibuat dari payroll final yang sudah diterbitkan.' };
  }
  const cfg = db.findOne('settings', s => s.id === 'company-profile') || {};
  const npwpPemotong = String(cfg.companyNpwp || '').replace(/[^0-9]/g, '');
  if (npwpPemotong.length < 15) {
    return { error: 'NPWP perusahaan (pemotong) belum diatur — isi dulu di kartu Ekspor Resmi (Profil Perusahaan) sebelum mengunduh XML Coretax.' };
  }
  const parts = String(period).split('-');
  const tanggalPotong = lastDayOfPeriod(period);
  const items = rows.map(pair => {
    const item = pair.item, emp = pair.emp;
    const npwp = String(emp.npwp || emp.nikKtp || '').replace(/[^0-9]/g, '');
    const tarif = String(item.pph21Rate || '').replace('%', '');
    return [
      '    <BuktiPotong>',
      `      <NPWP>${xmlEscape(npwp)}</NPWP>`,
      `      <NIK>${xmlEscape(emp.nikKtp || '')}</NIK>`,
      `      <Nama>${xmlEscape(item.name)}</Nama>`,
      '      <KodeObjekPajak>21-100-01</KodeObjekPajak>',
      `      <PenghasilanBruto>${Number(item.grossSalary) || 0}</PenghasilanBruto>`,
      `      <Tarif>${xmlEscape(tarif)}</Tarif>`,
      `      <PPhDipotong>${Number(item.pph21) || 0}</PPhDipotong>`,
      `      <StatusPTKP>${xmlEscape(item.ptkpStatus || '')}</StatusPTKP>`,
      `      <KategoriTER>${xmlEscape(item.pph21Category || '')}</KategoriTER>`,
      `      <TanggalPemotongan>${xmlEscape(tanggalPotong)}</TanggalPemotongan>`,
      '    </BuktiPotong>'
    ].join('\n');
  });
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<BuktiPotongBulananPegawaiTetap>',
    '  <Header>',
    `    <NPWPPemotong>${xmlEscape(npwpPemotong)}</NPWPPemotong>`,
    `    <MasaPajak>${xmlEscape(parts[1] || '')}</MasaPajak>`,
    `    <TahunPajak>${xmlEscape(parts[0] || '')}</TahunPajak>`,
    '  </Header>',
    '  <DaftarBuktiPotong>',
    items.join('\n'),
    '  </DaftarBuktiPotong>',
    '</BuktiPotongBulananPegawaiTetap>',
    ''
  ].join('\n');
  return { filename: 'BPMP-PPh21-' + period + '.xml', body };
}

function buildExport(db, kind, period) {
  const builder = BUILDERS[kind];
  if (!builder) return null;
  const rows = periodRows(db, period);
  if (!rows) {
    return { error: 'Belum ada payroll terpublikasi untuk periode ' + period + '. Ekspor resmi hanya dibuat dari payroll final yang sudah diterbitkan.' };
  }
  return { filename: builder.filename(period), body: builder.build(db, period, rows) };
}

module.exports = { buildExport, buildBpmpXml, validate, employerShares, periodRows, KINDS: Object.keys(BUILDERS) };
