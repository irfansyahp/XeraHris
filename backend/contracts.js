// Template Kontrak & Dokumen HR (Fase B2).
// Mesin template + mail-merge dari data karyawan & profil perusahaan,
// alur DRAF -> TERBIT (review HR), blok tanda tangan, dan tautan ke
// Document Center untuk pengingat kedaluwarsa saat terbit.
// BATAS JUJUR: template di sini adalah template STANDAR — setiap
// dokumen wajib ditinjau HR/legal sebelum diterbitkan (dicantumkan
// di UI dan di footer cetak). Tanda tangan elektronik penuh (sertifikat,
// segel kriptografis) adalah B9, bukan bagian ini: di sini tanda tangan
// berupa blok nama + tanggal dan stempel "Disahkan" HR saat terbit.
function escHtml(v) {
  return String(v === undefined || v === null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function clean(v, max) {
  return String(v === undefined || v === null ? '' : v).trim().slice(0, max);
}
function isDateStr(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(String(s) + 'T00:00:00Z'));
}
function fmtRp(n) {
  const v = Number(n || 0);
  return 'Rp ' + v.toLocaleString('id-ID');
}
function fmtDateID(iso) {
  if (!isDateStr(iso)) return String(iso || '—');
  try {
    return new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso + 'T00:00:00Z'));
  } catch (_) { return iso; }
}
function todayLong(jakartaDate) {
  try {
    return new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(jakartaDate + 'T00:00:00Z'));
  } catch (_) { return jakartaDate; }
}
function renderBody(template, values) {
  return template.body.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (k === 'salaryFmt') return escHtml(fmtRp(values.salary));
    if (k === 'valueFmt') return escHtml(fmtRp(values.value));
    if (k === 'rentFmt') return escHtml(fmtRp(values.monthlyRent));
    if (k === 'startDateFmt') return escHtml(fmtDateID(values.startDate));
    if (k === 'endDateFmt') return escHtml(fmtDateID(values.endDate));
    if (k === 'joinDateFmt') return escHtml(fmtDateID(values.joinDate));
    if (k === 'effectiveDateFmt') return escHtml(fmtDateID(values.effectiveDate));
    if (k === 'validUntilFmt') return escHtml(fmtDateID(values.validUntil));
    return escHtml(values[k] !== undefined && values[k] !== '' ? values[k] : '—');
  });
}

// Definisi template: fields dengan source 'employee' (otomatis dari data
// karyawan), 'company' (dari Profil Perusahaan), 'input' (diisi HR).
// expiryField: field tanggal yang menjadi expiryDate dokumen (null = tanpa
// kedaluwarsa).
const TEMPLATES = [
  {
    key: 'PKWT', name: 'Perjanjian Kerja Waktu Tertentu (PKWT)', prefix: 'PKWT',
    docTitle: 'PERJANJIAN KERJA WAKTU TERTENTU', expiryField: 'endDate',
    description: 'Kontrak kerja jangka waktu tertentu untuk karyawan kontrak.',
    fields: [
      { key: 'companyRepName', label: 'Nama penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'companyRepTitle', label: 'Jabatan penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'startDate', label: 'Tanggal mulai', type: 'date', source: 'input', required: true },
      { key: 'endDate', label: 'Tanggal berakhir', type: 'date', source: 'input', required: true },
      { key: 'salary', label: 'Gaji pokok (Rp/bulan)', type: 'number', source: 'input', required: true },
      { key: 'workLocation', label: 'Lokasi kerja', type: 'text', source: 'input', required: true }
    ],
    body: `<div style="text-align:center;"><b>{{companyName}}</b><br>{{companyAddress}}</div>
<h3 style="text-align:center;">{{docTitle}}</h3><p style="text-align:center;">Nomor: {{refNumber}}</p>
<p>Pada hari ini, {{todayLong}}, yang bertanda tangan di bawah ini:</p>
<p>1. <b>{{companyRepName}}</b>, {{companyRepTitle}}, bertindak untuk dan atas nama <b>{{companyName}}</b>, selanjutnya disebut <b>PIHAK PERTAMA</b>.</p>
<p>2. <b>{{employeeName}}</b> (NIK: {{employeeNik}}), selanjutnya disebut <b>PIHAK KEDUA</b>.</p>
<p>Para pihak sepakat mengikatkan diri dalam Perjanjian Kerja Waktu Tertentu dengan ketentuan:</p>
<p><b>Pasal 1 — Jabatan dan Penempatan.</b> PIHAK KEDUA dipekerjakan sebagai {{employeePosition}} pada departemen {{employeeDepartment}}, berlokasi di {{workLocation}}.</p>
<p><b>Pasal 2 — Jangka Waktu.</b> Perjanjian ini berlaku sejak {{startDateFmt}} sampai dengan {{endDateFmt}} dan berakhir demi hukum pada tanggal tersebut tanpa memerlukan pemberitahuan.</p>
<p><b>Pasal 3 — Upah.</b> PIHAK KEDUA berhak atas gaji pokok sebesar {{salaryFmt}} per bulan, dibayarkan sesuai ketentuan perusahaan dan peraturan perundang-undangan yang berlaku.</p>
<p><b>Pasal 4 — Kewajiban.</b> PIHAK KEDUA wajib melaksanakan tugas dengan penuh tanggung jawab, mematuhi peraturan perusahaan, dan menjaga kerahasiaan perusahaan.</p>
<p><b>Pasal 5 — Pengakhiran.</b> Perjanjian dapat berakhir karena jangka waktu habis, kesepakatan bersama, atau alasan lain sesuai peraturan perundang-undangan yang berlaku.</p>
<p>Demikian perjanjian ini dibuat dan ditandatangani oleh para pihak.</p>`
  },
  {
    key: 'PKWTT', name: 'Perjanjian Kerja Waktu Tidak Tertentu (PKWTT)', prefix: 'PKWTT',
    docTitle: 'PERJANJIAN KERJA WAKTU TIDAK TERTENTU', expiryField: null,
    description: 'Kontrak kerja tetap (karyawan tetap).',
    fields: [
      { key: 'companyRepName', label: 'Nama penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'companyRepTitle', label: 'Jabatan penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'startDate', label: 'Tanggal mulai', type: 'date', source: 'input', required: true },
      { key: 'salary', label: 'Gaji pokok (Rp/bulan)', type: 'number', source: 'input', required: true },
      { key: 'workLocation', label: 'Lokasi kerja', type: 'text', source: 'input', required: true }
    ],
    body: `<div style="text-align:center;"><b>{{companyName}}</b><br>{{companyAddress}}</div>
<h3 style="text-align:center;">{{docTitle}}</h3><p style="text-align:center;">Nomor: {{refNumber}}</p>
<p>Pada hari ini, {{todayLong}}, yang bertanda tangan di bawah ini:</p>
<p>1. <b>{{companyRepName}}</b>, {{companyRepTitle}}, bertindak untuk dan atas nama <b>{{companyName}}</b>, selanjutnya disebut <b>PIHAK PERTAMA</b>.</p>
<p>2. <b>{{employeeName}}</b> (NIK: {{employeeNik}}), selanjutnya disebut <b>PIHAK KEDUA</b>.</p>
<p><b>Pasal 1 — Jabatan dan Penempatan.</b> PIHAK KEDUA dipekerjakan sebagai {{employeePosition}} pada departemen {{employeeDepartment}}, berlokasi di {{workLocation}}, terhitung sejak {{startDateFmt}}.</p>
<p><b>Pasal 2 — Sifat Perjanjian.</b> Perjanjian ini dibuat untuk waktu tidak tertentu dan hanya dapat berakhir sesuai peraturan perundang-undangan yang berlaku.</p>
<p><b>Pasal 3 — Upah.</b> PIHAK KEDUA berhak atas gaji pokok sebesar {{salaryFmt}} per bulan.</p>
<p><b>Pasal 4 — Kewajiban.</b> PIHAK KEDUA wajib melaksanakan tugas dengan penuh tanggung jawab, mematuhi peraturan perusahaan, dan menjaga kerahasiaan perusahaan.</p>
<p>Demikian perjanjian ini dibuat dan ditandatangani oleh para pihak.</p>`
  },
  {
    key: 'NDA', name: 'Perjanjian Kerahasiaan (NDA)', prefix: 'NDA',
    docTitle: 'PERJANJIAN KERAHASIAAN (NON-DISCLOSURE AGREEMENT)', expiryField: null,
    description: 'Kewajiban menjaga informasi rahasia perusahaan.',
    fields: [
      { key: 'companyRepName', label: 'Nama penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'companyRepTitle', label: 'Jabatan penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'effectiveDate', label: 'Tanggal berlaku', type: 'date', source: 'input', required: true },
      { key: 'confidentialPeriod', label: 'Masa kerahasiaan (cth: 2 (dua) tahun)', type: 'text', source: 'input', required: true }
    ],
    body: `<div style="text-align:center;"><b>{{companyName}}</b><br>{{companyAddress}}</div>
<h3 style="text-align:center;">{{docTitle}}</h3><p style="text-align:center;">Nomor: {{refNumber}}</p>
<p>Pada hari ini, {{todayLong}}, yang bertanda tangan di bawah ini:</p>
<p>1. <b>{{companyName}}</b>, diwakili oleh <b>{{companyRepName}}</b> ({{companyRepTitle}}), selanjutnya disebut <b>PERUSAHAAN</b>.</p>
<p>2. <b>{{employeeName}}</b> (NIK: {{employeeNik}}), selanjutnya disebut <b>PIHAK PENERIMA</b>.</p>
<p><b>Pasal 1 — Informasi Rahasia.</b> Informasi Rahasia meliputi data usaha, data karyawan, data pelanggan, dan segala informasi non-publik yang diakses PIHAK PENERIMA dalam pekerjaannya.</p>
<p><b>Pasal 2 — Kewajiban.</b> PIHAK PENERIMA wajib menjaga kerahasiaan Informasi Rahasia, tidak mengungkapkan kepada pihak mana pun, dan tidak menggunakannya di luar kepentingan PERUSAHAAN.</p>
<p><b>Pasal 3 — Jangka Waktu.</b> Kewajiban ini berlaku sejak {{effectiveDateFmt}} selama {{confidentialPeriod}} dan tetap mengikat setelah hubungan kerja berakhir.</p>
<p><b>Pasal 4 — Sanksi.</b> Pelanggaran atas perjanjian ini dapat dikenakan sanksi disiplin dan tuntutan sesuai peraturan perundang-undangan yang berlaku.</p>
<p>Demikian perjanjian ini dibuat dan ditandatangani oleh para pihak.</p>`
  },
  {
    key: 'SP', name: 'Surat Peringatan (SP1/SP2/SP3)', prefix: 'SP',
    docTitle: 'SURAT PERINGATAN', expiryField: 'validUntil',
    description: 'SP1, SP2, atau SP3 atas pelanggaran disiplin.',
    fields: [
      { key: 'spLevel', label: 'Tingkat SP', type: 'select', options: ['SP1', 'SP2', 'SP3'], source: 'input', required: true },
      { key: 'violationDate', label: 'Tanggal pelanggaran', type: 'date', source: 'input', required: true },
      { key: 'violationDesc', label: 'Uraian pelanggaran', type: 'textarea', source: 'input', required: true },
      { key: 'validUntil', label: 'Berlaku sampai', type: 'date', source: 'input', required: true },
      { key: 'companyRepName', label: 'Nama penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'companyRepTitle', label: 'Jabatan penandatangan perusahaan', type: 'text', source: 'input', required: true }
    ],
    body: `<div style="text-align:center;"><b>{{companyName}}</b><br>{{companyAddress}}</div>
<h3 style="text-align:center;">{{docTitle}} {{spLevel}}</h3><p style="text-align:center;">Nomor: {{refNumber}}</p>
<p>Kepada Yth. <b>{{employeeName}}</b> (NIK: {{employeeNik}}), {{employeePosition}}, departemen {{employeeDepartment}}.</p>
<p>Sehubungan dengan pelanggaran yang terjadi pada {{violationDate}}, yaitu: {{violationDesc}}, perusahaan memberikan Surat Peringatan {{spLevel}} kepada Saudara.</p>
<p>Surat peringatan ini berlaku sampai dengan {{validUntilFmt}}. Apabila dalam masa berlakunya terjadi pelanggaran kembali, perusahaan dapat memberikan sanksi yang lebih berat sesuai peraturan perusahaan dan peraturan perundang-undangan yang berlaku.</p>
<p>Demikian surat ini disampaikan untuk menjadi perhatian.</p>
<p style="margin-top:24px;">Ditetapkan di {{companyAddress}} pada {{todayLong}}.<br><br><b>{{companyRepName}}</b><br>{{companyRepTitle}}</p>`
  },
  {
    key: 'MUTASI', name: 'Surat Mutasi / Rotasi', prefix: 'MUT',
    docTitle: 'SURAT KEPUTUSAN MUTASI', expiryField: null,
    description: 'Pemindahan jabatan/departemen/lokasi karyawan.',
    fields: [
      { key: 'oldPosition', label: 'Jabatan lama', type: 'text', source: 'input', required: true },
      { key: 'oldDepartment', label: 'Departemen lama', type: 'text', source: 'input', required: true },
      { key: 'newPosition', label: 'Jabatan baru', type: 'text', source: 'input', required: true },
      { key: 'newDepartment', label: 'Departemen baru', type: 'text', source: 'input', required: true },
      { key: 'newLocation', label: 'Lokasi baru', type: 'text', source: 'input', required: true },
      { key: 'effectiveDate', label: 'Tanggal berlaku', type: 'date', source: 'input', required: true },
      { key: 'companyRepName', label: 'Nama penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'companyRepTitle', label: 'Jabatan penandatangan perusahaan', type: 'text', source: 'input', required: true }
    ],
    body: `<div style="text-align:center;"><b>{{companyName}}</b><br>{{companyAddress}}</div>
<h3 style="text-align:center;">{{docTitle}}</h3><p style="text-align:center;">Nomor: {{refNumber}}</p>
<p>Menimbang kebutuhan organisasi, perusahaan memutuskan:</p>
<p>Nama: <b>{{employeeName}}</b> (NIK: {{employeeNik}})<br>
Dari: {{oldPosition}}, {{oldDepartment}}<br>
Menjadi: {{newPosition}}, {{newDepartment}}, berlokasi di {{newLocation}}</p>
<p>Keputusan ini berlaku terhitung sejak {{effectiveDateFmt}}. Segala hak dan kewajiban mengikuti ketentuan jabatan dan lokasi yang baru.</p>
<p style="margin-top:24px;">Ditetapkan pada {{todayLong}}.<br><br><b>{{companyRepName}}</b><br>{{companyRepTitle}}</p>`
  },
  {
    key: 'SURAT_TUGAS', name: 'Surat Tugas', prefix: 'ST',
    docTitle: 'SURAT TUGAS', expiryField: 'endDate',
    description: 'Penugasan dinas / tugas khusus karyawan.',
    fields: [
      { key: 'taskDesc', label: 'Uraian tugas', type: 'textarea', source: 'input', required: true },
      { key: 'taskLocation', label: 'Lokasi tugas', type: 'text', source: 'input', required: true },
      { key: 'startDate', label: 'Tanggal mulai', type: 'date', source: 'input', required: true },
      { key: 'endDate', label: 'Tanggal selesai', type: 'date', source: 'input', required: true },
      { key: 'companyRepName', label: 'Nama penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'companyRepTitle', label: 'Jabatan penandatangan perusahaan', type: 'text', source: 'input', required: true }
    ],
    body: `<div style="text-align:center;"><b>{{companyName}}</b><br>{{companyAddress}}</div>
<h3 style="text-align:center;">{{docTitle}}</h3><p style="text-align:center;">Nomor: {{refNumber}}</p>
<p>Yang bertanda tangan di bawah ini, <b>{{companyRepName}}</b> ({{companyRepTitle}}), menugaskan:</p>
<p>Nama: <b>{{employeeName}}</b> (NIK: {{employeeNik}}), {{employeePosition}}, {{employeeDepartment}}.</p>
<p>Untuk melaksanakan tugas: {{taskDesc}}, berlokasi di {{taskLocation}}, pada {{startDateFmt}} sampai dengan {{endDateFmt}}.</p>
<p>Segala biaya yang timbul dilaksanakan sesuai ketentuan perusahaan. Surat tugas ini berlaku selama periode tersebut.</p>
<p style="margin-top:24px;">Ditetapkan pada {{todayLong}}.<br><br><b>{{companyRepName}}</b><br>{{companyRepTitle}}</p>`
  },
  {
    key: 'PAKLARING', name: 'Paklaring (Surat Keterangan Kerja)', prefix: 'PAK',
    docTitle: 'SURAT KETERANGAN KERJA (PAKLARING)', expiryField: null,
    description: 'Keterangan masa kerja karyawan yang berakhir.',
    fields: [
      { key: 'startDate', label: 'Tanggal mulai bekerja', type: 'date', source: 'input', required: true },
      { key: 'endDate', label: 'Tanggal berakhir bekerja', type: 'date', source: 'input', required: true },
      { key: 'reason', label: 'Alasan berakhir', type: 'text', source: 'input', required: true },
      { key: 'companyRepName', label: 'Nama penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'companyRepTitle', label: 'Jabatan penandatangan perusahaan', type: 'text', source: 'input', required: true }
    ],
    body: `<div style="text-align:center;"><b>{{companyName}}</b><br>{{companyAddress}}</div>
<h3 style="text-align:center;">{{docTitle}}</h3><p style="text-align:center;">Nomor: {{refNumber}}</p>
<p>Yang bertanda tangan di bawah ini menerangkan bahwa:</p>
<p>Nama: <b>{{employeeName}}</b> (NIK: {{employeeNik}})<br>
Jabatan terakhir: {{employeePosition}}, {{employeeDepartment}}<br>
Masa kerja: {{startDateFmt}} sampai dengan {{endDateFmt}}<br>
Alasan berakhir: {{reason}}</p>
<p>Selama bekerja, yang bersangkutan telah melaksanakan tugasnya dengan baik. Surat keterangan ini dibuat untuk dipergunakan sebagaimana mestinya.</p>
<p style="margin-top:24px;">Ditetapkan pada {{todayLong}}.<br><br><b>{{companyRepName}}</b><br>{{companyRepTitle}}</p>`
  },
  {
    key: 'OFFERING', name: 'Offering Letter', prefix: 'OFF',
    docTitle: 'SURAT PENAWARAN KERJA (OFFERING LETTER)', expiryField: null,
    description: 'Penawaran kerja untuk kandidat (bukan karyawan aktif), sudah memuat jenis perjanjian PKWT/PKWTT secara lengkap.',
    needsEmployee: false,
    fields: [
      { key: 'contractType', label: 'Jenis perjanjian yang akan ditandatangani', type: 'select', options: ['', 'PKWT', 'PKWTT'], source: 'input', required: true },
      { key: 'candidateName', label: 'Nama kandidat', type: 'text', source: 'input', required: true },
      { key: 'candidateGender', label: 'Jenis kelamin kandidat', type: 'text', source: 'input', required: false },
      { key: 'candidateAge', label: 'Usia kandidat (tahun)', type: 'number', source: 'input', required: false },
      { key: 'candidateNik', label: 'NIK kandidat', type: 'text', source: 'input', required: false },
      { key: 'candidateAddress', label: 'Alamat kandidat', type: 'textarea', source: 'input', required: false },
      { key: 'companyBusinessType', label: 'Jenis usaha perusahaan', type: 'text', source: 'input', required: false },
      { key: 'position', label: 'Jabatan yang ditawarkan', type: 'text', source: 'input', required: true },
      { key: 'department', label: 'Departemen', type: 'text', source: 'input', required: true },
      { key: 'joinDate', label: 'Tanggal bergabung', type: 'date', source: 'input', required: true },
      { key: 'endDate', label: 'Tanggal berakhir (wajib untuk PKWT)', type: 'date', source: 'input', required: false },
      { key: 'probationMonths', label: 'Masa percobaan, bulan (PKWTT, default 3)', type: 'number', source: 'input', required: false },
      { key: 'salary', label: 'Gaji pokok ditawarkan (Rp/bulan)', type: 'number', source: 'input', required: true },
      { key: 'workLocation', label: 'Lokasi kerja', type: 'text', source: 'input', required: true },
      { key: 'offerValidUntil', label: 'Batas konfirmasi penerimaan', type: 'date', source: 'input', required: false },
      { key: 'companyRepName', label: 'Nama penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'companyRepTitle', label: 'Jabatan penandatangan perusahaan', type: 'text', source: 'input', required: true }
    ],
    body: `<div style="text-align:center;"><b>{{companyName}}</b><br>{{companyAddress}}</div>
<h3 style="text-align:center;">{{docTitle}}</h3><p style="text-align:center;">Nomor: {{refNumber}}</p>
<p>Kepada Yth. <b>{{candidateIdentity}}</b>.</p>
<p>Dengan hormat, <b>{{companyName}}</b>{{companyBusinessType}} bermaksud menawarkan posisi <b>{{position}}</b> pada departemen {{department}}, berlokasi di {{workLocation}}, dengan ketentuan sebagai berikut:</p>
<p>1. <b>Jabatan dan penempatan.</b> {{position}}, departemen {{department}}, berlokasi di {{workLocation}}.</p>
<p>2. <b>Jenis perjanjian.</b> {{contractTypeLabel}}. {{durationClause}}</p>
<p>3. <b>Masa percobaan.</b> {{probationClause}}</p>
<p>4. <b>Tanggal bergabung.</b> {{joinDateFmt}}.</p>
<p>5. <b>Upah.</b> Gaji pokok sebesar {{salaryFmt}} per bulan, dibayarkan sesuai ketentuan perusahaan dan peraturan perundang-undangan yang berlaku.</p>
<p>6. <b>Hak dan kewajiban.</b> Hak dan kewajiban perusahaan dan pekerja mengikuti ketentuan peraturan perundang-undangan dan/atau syarat kerja yang diatur dalam Peraturan Perusahaan atau Perjanjian Kerja Bersama.</p>
<p>7. <b>Batas konfirmasi penerimaan.</b> {{offerValidUntilText}}.</p>
<p>Penawaran ini berlaku dengan syarat kandidat memenuhi ketentuan administrasi perusahaan. Perjanjian kerja {{contractType}} akan ditandatangani pada saat bergabung, dengan isi sekurang-kurangnya memuat identitas perusahaan (nama, alamat, jenis usaha), identitas pekerja (nama, jenis kelamin, umur, alamat), jabatan atau jenis pekerjaan, tempat pekerjaan, besaran dan cara pembayaran upah, hak dan kewajiban, jangka waktu dan/atau masa percobaan, tempat dan tanggal dibuat, serta tanda tangan para pihak.</p>
<p style="margin-top:24px;">Ditetapkan pada {{todayLong}}.<br><br>Hormat kami,<br><br><b>{{companyRepName}}</b><br>{{companyRepTitle}}</p>
<p style="margin-top:24px;">Disetujui oleh kandidat:<br><br><br><b>{{candidateName}}</b><br>Tanggal: ______________________</p>`
  },
  {
    key: 'VENDOR', name: 'Kontrak Vendor', prefix: 'VND',
    docTitle: 'PERJANJIAN KERJA SAMA VENDOR', expiryField: 'endDate',
    description: 'Perjanjian dengan vendor / penyedia barang-jasa.',
    needsEmployee: false,
    fields: [
      { key: 'vendorName', label: 'Nama vendor', type: 'text', source: 'input', required: true },
      { key: 'scope', label: 'Ruang lingkup pekerjaan', type: 'textarea', source: 'input', required: true },
      { key: 'startDate', label: 'Tanggal mulai', type: 'date', source: 'input', required: true },
      { key: 'endDate', label: 'Tanggal berakhir', type: 'date', source: 'input', required: true },
      { key: 'value', label: 'Nilai kontrak (Rp)', type: 'number', source: 'input', required: true },
      { key: 'companyRepName', label: 'Nama penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'companyRepTitle', label: 'Jabatan penandatangan perusahaan', type: 'text', source: 'input', required: true }
    ],
    body: `<div style="text-align:center;"><b>{{companyName}}</b><br>{{companyAddress}}</div>
<h3 style="text-align:center;">{{docTitle}}</h3><p style="text-align:center;">Nomor: {{refNumber}}</p>
<p>Pada hari ini, {{todayLong}}, yang bertanda tangan di bawah ini:</p>
<p>1. <b>{{companyRepName}}</b> ({{companyRepTitle}}), bertindak untuk dan atas nama <b>{{companyName}}</b>, selanjutnya disebut <b>PIHAK PERTAMA</b>.</p>
<p>2. <b>{{vendorName}}</b>, selanjutnya disebut <b>PIHAK KEDUA</b>.</p>
<p><b>Pasal 1 — Ruang Lingkup.</b> PIHAK KEDUA melaksanakan pekerjaan: {{scope}}.</p>
<p><b>Pasal 2 — Jangka Waktu.</b> Perjanjian berlaku sejak {{startDateFmt}} sampai dengan {{endDateFmt}}.</p>
<p><b>Pasal 3 — Nilai Kontrak.</b> Nilai perjanjian sebesar {{valueFmt}}, dibayarkan sesuai ketentuan dan progres pekerjaan yang disepakati.</p>
<p><b>Pasal 4 — Kewajiban.</b> PIHAK KEDUA wajib melaksanakan pekerjaan dengan standar yang disepakati dan mematuhi ketentuan perusahaan.</p>
<p>Demikian perjanjian ini dibuat dan ditandatangani oleh para pihak.</p>`
  },
  {
    key: 'SEWA', name: 'Perjanjian Sewa', prefix: 'SEWA',
    docTitle: 'PERJANJIAN SEWA', expiryField: 'endDate',
    description: 'Sewa aset/ruang dari pihak lain.',
    needsEmployee: false,
    fields: [
      { key: 'lessorName', label: 'Nama pihak yang menyewakan', type: 'text', source: 'input', required: true },
      { key: 'objectDesc', label: 'Objek sewa', type: 'textarea', source: 'input', required: true },
      { key: 'startDate', label: 'Tanggal mulai', type: 'date', source: 'input', required: true },
      { key: 'endDate', label: 'Tanggal berakhir', type: 'date', source: 'input', required: true },
      { key: 'monthlyRent', label: 'Sewa per bulan (Rp)', type: 'number', source: 'input', required: true },
      { key: 'companyRepName', label: 'Nama penandatangan perusahaan', type: 'text', source: 'input', required: true },
      { key: 'companyRepTitle', label: 'Jabatan penandatangan perusahaan', type: 'text', source: 'input', required: true }
    ],
    body: `<div style="text-align:center;"><b>{{companyName}}</b><br>{{companyAddress}}</div>
<h3 style="text-align:center;">{{docTitle}}</h3><p style="text-align:center;">Nomor: {{refNumber}}</p>
<p>Pada hari ini, {{todayLong}}, yang bertanda tangan di bawah ini:</p>
<p>1. <b>{{lessorName}}</b>, selanjutnya disebut <b>PIHAK PERTAMA (Pemberi Sewa)</b>.</p>
<p>2. <b>{{companyRepName}}</b> ({{companyRepTitle}}), bertindak untuk dan atas nama <b>{{companyName}}</b>, selanjutnya disebut <b>PIHAK KEDUA (Penyewa)</b>.</p>
<p><b>Pasal 1 — Objek Sewa.</b> PIHAK PERTAMA menyewakan kepada PIHAK KEDUA: {{objectDesc}}.</p>
<p><b>Pasal 2 — Jangka Waktu.</b> Sewa berlaku sejak {{startDateFmt}} sampai dengan {{endDateFmt}}.</p>
<p><b>Pasal 3 — Harga Sewa.</b> Harga sewa sebesar {{rentFmt}} per bulan, dibayarkan sesuai kesepakatan para pihak.</p>
<p><b>Pasal 4 — Kewajiban.</b> PIHAK KEDUA wajib memelihara objek sewa dan menggunakannya sesuai peruntukan.</p>
<p>Demikian perjanjian ini dibuat dan ditandatangani oleh para pihak.</p>`
  }
];

function templateByKey(key) {
  return TEMPLATES.find(t => t.key === String(key || '').toUpperCase());
}
function companyValues(db) {
  const s = db.findOne('settings', x => x.id === 'company-profile') || {};
  return {
    companyName: s.companyName || 'XeraHR',
    companyAddress: s.companyAddress || ''
  };
}
function employeeValues(emp) {
  if (!emp) return {};
  return {
    employeeName: emp.name || '',
    employeeNik: emp.nik || '—',
    employeePosition: emp.roleTitle || emp.role || '',
    employeeDepartment: emp.department || '',
    employeeJoinDate: emp.joinDate || '',
    employeePhone: emp.phone || '',
    employeeEmail: emp.email || ''
  };
}
// Validasi + penggabungan nilai. Mengembalikan {values} atau {error}.
function buildValues(db, template, employeeId, fields, jakartaDate) {
  const values = { ...companyValues(db), today: jakartaDate, todayLong: todayLong(jakartaDate), docTitle: template.docTitle };
  let emp = null;
  if (template.needsEmployee !== false) {
    if (!employeeId) return { error: 'Template ini membutuhkan karyawan.' };
    emp = db.findById('employees', employeeId);
    if (!emp) return { error: 'Karyawan tidak ditemukan.' };
    Object.assign(values, employeeValues(emp));
  }
  const input = fields || {};
  const missing = [];
  for (const f of template.fields) {
    const raw = input[f.key];
    const v = raw === undefined || raw === null ? '' : String(raw).trim();
    if (f.required && !v) { missing.push(f.label); continue; }
    if (v && f.type === 'date' && !isDateStr(v)) return { error: `Field "${f.label}" harus tanggal YYYY-MM-DD.` };
    if (v && f.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return { error: `Field "${f.label}" harus angka lebih dari 0.` };
      values[f.key] = n;
      continue;
    }
    if (v && f.type === 'select' && f.options && !f.options.includes(v)) return { error: `Field "${f.label}" tidak dikenal.` };
    values[f.key] = clean(v, 5000);
  }
  if (missing.length) return { error: 'Field wajib belum diisi: ' + missing.join(', ') + '.' };
  // Offering PKWT/PKWTT (27 Okt 2026, dari materi deck): klausul kondisional
  // dihitung server, bukan dipercaya dari klien — PKWT wajib ada tanggal
  // berakhir dan tanpa masa percobaan; PKWTT tanpa tanggal berakhir dan
  // dengan masa percobaan (default 3 bulan sesuai deck).
  if (template.key === 'OFFERING') {
    if (!['PKWT', 'PKWTT'].includes(values.contractType)) return { error: 'Jenis perjanjian harus PKWT atau PKWTT.' };
    if (values.contractType === 'PKWT') {
      if (!values.endDate) return { error: 'Untuk PKWT, tanggal berakhir wajib diisi.' };
      if (values.endDate < values.joinDate) return { error: 'Tanggal berakhir PKWT tidak boleh sebelum tanggal bergabung.' };
      values.durationClause = `Perjanjian berlaku sejak ${fmtDateID(values.joinDate)} sampai dengan ${fmtDateID(values.endDate)} dan berakhir demi hukum pada tanggal tersebut tanpa memerlukan pemberitahuan.`;
      values.probationClause = 'Tidak ada masa percobaan kerja, sesuai ketentuan PKWT.';
    } else {
      const pm = values.probationMonths ? Number(values.probationMonths) : 3;
      values.probationMonths = pm;
      values.durationClause = `Perjanjian dibuat untuk waktu tidak tertentu, terhitung sejak ${fmtDateID(values.joinDate)}, dan hanya dapat berakhir sesuai peraturan perundang-undangan yang berlaku.`;
      values.probationClause = `Masa percobaan selama ${pm} bulan, terhitung sejak tanggal bergabung.`;
    }
    values.contractTypeLabel = values.contractType === 'PKWT' ? 'Perjanjian Kerja Waktu Tertentu (PKWT)' : 'Perjanjian Kerja Waktu Tidak Tertentu (PKWTT)';
    const idParts = [values.candidateName];
    if (values.candidateGender) idParts.push(values.candidateGender);
    if (values.candidateAge) idParts.push(`${values.candidateAge} tahun`);
    if (values.candidateNik) idParts.push(`NIK: ${values.candidateNik}`);
    if (values.candidateAddress) idParts.push(`beralamat di ${values.candidateAddress}`);
    values.candidateIdentity = idParts.join(', ');
    values.offerValidUntilText = values.offerValidUntil ? fmtDateID(values.offerValidUntil) : 'sesuai kesepakatan dengan HR';
    if (values.companyBusinessType) values.companyBusinessType = `, yang bergerak di bidang ${values.companyBusinessType},`;
  }
  // Validasi rentang tanggal bila keduanya ada.
  if (values.startDate && values.endDate && values.endDate < values.startDate) return { error: 'Tanggal berakhir tidak boleh sebelum tanggal mulai.' };
  return { values, emp };
}
// Inti pembuatan dokumen (B6: dipakai rute /api/contracts DAN endpoint
// offering rekrutmen — satu mesin merge, tanpa duplikasi).
function createContractDoc(db, ctx, templateKey, employeeId, fields, createdBy) {
  const template = templateByKey(templateKey);
  if (!template) return { error: 'Template tidak dikenal.' };
  const built = buildValues(db, template, employeeId, fields, ctx.jakartaParts().date);
  if (built.error) return { error: built.error };
  const count = db.find('contract_docs').length + 1;
  const year = new Date().getFullYear();
  const romanMonths = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  const refNumber = `${template.prefix}/XHR/${romanMonths[new Date().getMonth()]}/${year}-${String(count).padStart(3, '0')}`;
  const values = { ...built.values, refNumber };
  const body = renderBody(template, values);
  const displayName = built.emp ? built.emp.name : (values.candidateName || values.vendorName || values.lessorName || '');
  const doc = db.insert('contract_docs', {
    refNumber, templateKey: template.key, title: `${template.name} — ${displayName}`,
    employeeId: built.emp ? built.emp.id : null, employeeName: displayName,
    fields: values, body, status: 'DRAF',
    expiryDate: template.expiryField && values[template.expiryField] ? values[template.expiryField] : null,
    createdBy: createdBy.id, createdByName: createdBy.name || ''
  });
  return { doc };
}
function stripBody(doc) {
  if (!doc) return doc;
  const { body, ...rest } = doc;
  return rest;
}

function registerContracts(app, ctx) {
  const { db, jakartaParts, recordAuditEvent, requireRoles } = ctx;
  const hr = requireRoles('HR', 'SUPERADMIN');
  const canSee = (req, doc) => {
    if (['HR', 'SUPERADMIN'].includes(req.user.role)) return true;
    return !!doc.employeeId && String(doc.employeeId) === String(req.user.id);
  };

  app.get('/api/contracts/templates', hr, (req, res) => {
    res.success(TEMPLATES.map(t => ({
      key: t.key, name: t.name, docTitle: t.docTitle, description: t.description,
      expiryField: t.expiryField, needsEmployee: t.needsEmployee !== false, fields: t.fields
    })));
  });
  app.post('/api/contracts/preview', hr, (req, res) => {
    const template = templateByKey(req.body.templateKey);
    if (!template) return res.error('Template tidak dikenal.', 400);
    const built = buildValues(db, template, req.body.employeeId, req.body.fields, jakartaParts().date);
    if (built.error) return res.error(built.error, 400);
    const body = renderBody(template, { ...built.values, refNumber: '—' });
    res.success({ body });
  });
  app.post('/api/contracts', hr, (req, res) => {
    const created = createContractDoc(db, ctx, req.body.templateKey, req.body.employeeId, req.body.fields, req.user);
    if (created.error) return res.error(created.error, 400);
    recordAuditEvent(req, 'CONTRACT_CREATED', 'contract_doc', created.doc.id, { template: created.doc.templateKey, refNumber: created.doc.refNumber });
    res.success(stripBody(created.doc), 'Dokumen kontrak disimpan sebagai DRAF.');
  });
  app.get('/api/contracts', (req, res) => {
    let list = db.find('contract_docs');
    if (!['HR', 'SUPERADMIN'].includes(req.user.role)) {
      list = list.filter(d => !!d.employeeId && String(d.employeeId) === String(req.user.id));
    }
    if (req.query.status) list = list.filter(d => d.status === String(req.query.status).toUpperCase());
    if (req.query.templateKey) list = list.filter(d => d.templateKey === String(req.query.templateKey).toUpperCase());
    list = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(list.map(stripBody));
  });
  app.get('/api/contracts/:id', (req, res) => {
    const doc = db.findById('contract_docs', req.params.id);
    if (!doc) return res.error('Dokumen tidak ditemukan.', 404);
    if (!canSee(req, doc)) return res.error('Akses ditolak.', 403);
    res.success(doc);
  });
  app.post('/api/contracts/:id/publish', hr, (req, res) => {
    const doc = db.findById('contract_docs', req.params.id);
    if (!doc) return res.error('Dokumen tidak ditemukan.', 404);
    if (doc.status !== 'DRAF') return res.error('Hanya dokumen DRAF yang bisa diterbitkan.', 400);
    const updated = db.update('contract_docs', doc.id, {
      status: 'TERBIT', publishedBy: req.user.id, publishedByName: req.user.name || '',
      publishedAt: jakartaParts().date
    });
    // Tautan ke Document Center: pengingat kedaluwarsa memakai pelacak
    // yang sudah ada (badge kedaluwarsa/≤30 hari). Dibuat hanya bila ada
    // yang bisa dilacak: tanggal kedaluwarsa atau karyawan pemilik.
    if (updated.expiryDate || updated.employeeId) {
      db.insert('documents', {
        employeeId: updated.employeeId, employeeName: updated.employeeName || '',
        title: updated.title, category: 'Kontrak', expiryDate: updated.expiryDate || null,
        note: `Dari Template Kontrak ${updated.refNumber} (diterbitkan ${updated.publishedAt}).`
      });
    }
    recordAuditEvent(req, 'CONTRACT_PUBLISHED', 'contract_doc', doc.id, { refNumber: doc.refNumber });
    res.success(stripBody(updated), 'Dokumen diterbitkan.');
  });
  app.delete('/api/contracts/:id', hr, (req, res) => {
    const doc = db.findById('contract_docs', req.params.id);
    if (!doc) return res.error('Dokumen tidak ditemukan.', 404);
    if (doc.status !== 'DRAF') return res.error('Dokumen TERBIT tidak bisa dihapus (arsip permanen).', 400);
    db.delete('contract_docs', doc.id);
    recordAuditEvent(req, 'CONTRACT_DELETED', 'contract_doc', doc.id, { refNumber: doc.refNumber });
    res.success(null, 'DRAF dokumen dihapus.');
  });
}

module.exports = { registerContracts, createContractDoc };
