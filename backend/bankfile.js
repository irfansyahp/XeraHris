// File transfer gaji massal CSV bank (Fase B5).
// Disiplin yang sama seperti jurnal: file HANYA dibuat dari payroll
// terpublikasi (status PUBLISHED) — tidak pernah dari simulasi/draf.
// - Satu baris per karyawan dengan Take Home Pay > 0.
// - Nomor rekening dibersihkan dari spasi/tanda hubung (bank umumnya
//   meminta digit saja); nilai asli tetap ditampilkan di pratinjau.
// - Baris tanpa rekening/pemegang rekening, atau THP <= 0, TIDAK masuk
//   file — dilaporkan sebagai peringatan di pratinjau agar HR
//   memperbaiki data, bukan diam-diam ditransfer Rp 0.
// - Total hanya ada di pratinjau/audit, bukan di dalam CSV (baris
//   total akan merusak parser upload bank).
function buildBankFile(db, period) {
  const record = (db.find('payrolls') || []).find(p => p.period === period && p.status === 'PUBLISHED');
  if (!record) {
    return { error: `Belum ada payroll terpublikasi untuk periode ${period}. File transfer hanya dibuat dari payroll final yang sudah diterbitkan.` };
  }
  const rows = [];
  const missingBank = [];
  const zeroThp = [];
  for (const item of (record.items || [])) {
    const thp = Math.round(Number(item.takeHomePay) || 0);
    const acctRaw = String(item.bankAccountNumber || '').trim();
    const acct = acctRaw.replace(/[^0-9]/g, '');
    const holder = String(item.bankAccountHolder || item.name || '').trim();
    if (!acct || !holder) {
      missingBank.push({ employeeId: item.employeeId, name: item.name || '-', reason: !acct ? 'Nomor rekening kosong' : 'Nama pemegang rekening kosong' });
      continue;
    }
    if (thp <= 0) {
      zeroThp.push({ employeeId: item.employeeId, name: item.name || '-', takeHomePay: thp });
      continue;
    }
    rows.push({ no: rows.length + 1, name: holder, bank: item.bankName || '', account: acct, accountRaw: acctRaw, amount: thp, note: `Gaji ${period}` });
  }
  const total = rows.reduce((a, r) => a + r.amount, 0);
  const escCsv = v => /[",\n\r]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
  const lines = ['No,Nama Penerima,Bank,Nomor Rekening,Nominal (IDR),Keterangan'];
  for (const r of rows) lines.push([r.no, escCsv(r.name), escCsv(r.bank), r.account, r.amount, escCsv(r.note)].join(','));
  return {
    period, filename: `transfer-gaji-${period}.csv`, csv: lines.join('\n'),
    rows, total, totalItems: (record.items || []).length, missingBank, zeroThp
  };
}

module.exports = { buildBankFile };
