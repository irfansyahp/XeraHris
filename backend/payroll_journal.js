// Jurnal akuntansi payroll (fitur #7, 20 Okt 2026).
// Membentuk jurnal umum dua kolom (debit = kredit) dari payroll TERPUBLIKASI:
//
//   Dr Beban Gaji & Tunjangan        bruto − potongan alfa/lainnya (dinetokan)
//   Dr Beban Iuran BPJS Perusahaan   iuran perusahaan (JKK/JKM/JHT/JP/Kes)
//   Cr Utang Gaji                    total THP
//   Cr Utang PPh 21                  total PPh 21 dipotong
//   Cr Utang BPJS Ketenagakerjaan   iuran karyawan (bpjsTK) + iuran perusahaan TK
//   Cr Utang BPJS Kesehatan         iuran karyawan (bpjsKes) + iuran perusahaan Kes
//
// Keseimbangan dijamin oleh identitas item payroll:
//   bruto − totalPotongan = THP, dengan totalPotongan =
//   alfa + bpjsTK + bpjsKes + pph21 + potonganLainnya.
// Iuran perusahaan memakai employerShares() yang sama dengan ekspor resmi
// (basis = gaji pokok item; JKK dari settings payroll-config.jkkRate).
// Kode/nama akun bawaan dapat diganti lewat settings 'payroll-config'
// field journalAccounts: { expenseSalary: {code, name}, ... }.
'use strict';

const officialExports = require('./exports_official');

const DEFAULT_ACCOUNTS = {
  expenseSalary: { code: '5101', name: 'Beban Gaji & Tunjangan' },
  expenseBpjs: { code: '5102', name: 'Beban Iuran BPJS Perusahaan' },
  payableSalary: { code: '2101', name: 'Utang Gaji' },
  payablePph21: { code: '2102', name: 'Utang PPh 21' },
  payableBpjsTk: { code: '2103', name: 'Utang BPJS Ketenagakerjaan' },
  payableBpjsKes: { code: '2104', name: 'Utang BPJS Kesehatan' }
};

function accountsFrom(db) {
  const out = JSON.parse(JSON.stringify(DEFAULT_ACCOUNTS));
  try {
    const cfg = db.findOne('settings', s => s.id === 'payroll-config') || {};
    const over = cfg.journalAccounts || {};
    for (const k of Object.keys(out)) {
      if (over[k] && (over[k].code || over[k].name)) {
        out[k] = { code: String(over[k].code || out[k].code), name: String(over[k].name || out[k].name) };
      }
    }
  } catch (e) { /* abaikan, pakai bawaan */ }
  return out;
}

function lastDayDate(period) {
  const m = String(period || '').match(/^(\d{4})-(\d{2})/);
  if (!m) return '';
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return `${m[1]}-${m[2]}-${String(last).padStart(2, '0')}`;
}

function buildJournal(db, period) {
  const rows = officialExports.periodRows(db, period);
  if (!rows) return null;
  const rate = (officialExports.validate(db, period).jkkRatePercent || 0.54) / 100;
  const acc = accountsFrom(db);

  let gross = 0, other = 0, empTK = 0, empKes = 0, pph = 0, thp = 0, erTK = 0, erKes = 0;
  for (const { item } of rows) {
    gross += Number(item.grossSalary) || 0;
    other += (Number(item.alfaDeduction) || 0) + (Number(item.deductionsOther) || 0);
    empTK += Number(item.bpjsTK) || 0;
    empKes += Number(item.bpjsKes) || 0;
    pph += Number(item.pph21) || 0;
    thp += Number(item.takeHomePay) || 0;
    const er = officialExports.employerShares(item.baseSalary, rate);
    erTK += er.jkk + er.jkm + er.jht + er.jp;
    erKes += er.kes;
  }

  const memo = `Jurnal gaji periode ${period} (${rows.length} karyawan)`;
  const lines = [];
  const push = (account, debit, credit) => {
    if (!debit && !credit) return;
    lines.push({ accountCode: account.code, accountName: account.name, debit, credit, memo });
  };
  push(acc.expenseSalary, gross - other, 0);
  push(acc.expenseBpjs, erTK + erKes, 0);
  push(acc.payableSalary, 0, thp);
  push(acc.payablePph21, 0, pph);
  push(acc.payableBpjsTk, 0, empTK + erTK);
  push(acc.payableBpjsKes, 0, empKes + erKes);

  const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
  const totalCredit = lines.reduce((s, l) => s + l.credit, 0);
  return {
    period,
    ref: `JRN-${period}`,
    date: lastDayDate(period),
    employees: rows.length,
    lines,
    totalDebit,
    totalCredit,
    balanced: totalDebit === totalCredit,
    components: { gross, otherDeductions: other, employeeBpjsTk: empTK, employeeBpjsKes: empKes, pph21: pph, takeHomePay: thp, employerBpjsTk: erTK, employerBpjsKes: erKes }
  };
}

function journalCsv(journal) {
  const esc = v => {
    const s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const [y, m, d] = String(journal.date || '').split('-');
  const tgl = d && m && y ? `${d}/${m}/${y}` : '';
  const head = ['Tanggal', 'Nomor Bukti', 'Kode Akun', 'Nama Akun', 'Debit', 'Kredit', 'Keterangan'];
  const rows = journal.lines.map(l => [tgl, journal.ref, l.accountCode, l.accountName, l.debit, l.credit, l.memo]);
  rows.push([tgl, journal.ref, '', 'TOTAL', journal.totalDebit, journal.totalCredit, journal.balanced ? 'Balance' : 'TIDAK BALANCE']);
  return [head, ...rows].map(r => r.map(esc).join(',')).join('\n') + '\n';
}

module.exports = { buildJournal, journalCsv, DEFAULT_ACCOUNTS };
