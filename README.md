# Xera HRIS

Aplikasi HRIS/HRGA berbasis web untuk karyawan, absensi, payroll, rekrutmen, general affairs, dan laporan.

## Screenshot Tampilan Menu dan Fungsi

Data pada gambar adalah data contoh pratinjau.

![Beranda dan Menu Utama](docs/screenshots/beranda-menu-utama.svg)
![Karyawan dan Absensi](docs/screenshots/menu-karyawan-absensi.svg)
![Payroll dan Keuangan](docs/screenshots/menu-payroll.svg)
![GA dan Laporan](docs/screenshots/menu-ga-laporan.svg)

## Fungsi Utama

- Data karyawan, jabatan, kontrak, dan dokumen
- Absensi, shift/roster, cuti, izin, lembur, dan kunjungan
- Payroll, slip gaji, PPh 21 TER, BPJS, pinjaman, dan jurnal
- Rekrutmen, interview, psikotes, onboarding, dan offboarding
- GA: aset, kendaraan, vendor, surat, dan persetujuan
- KPI, laporan, ekspor, dan audit log
- Portal karyawan dan tampilan mobile web

## Menjalankan

Butuh Node.js. Salin `.env.example` menjadi `.env` di server sendiri, isi nilainya, lalu jalankan server backend. File biner di repo ini dikemas sebagai `.b64`; pulihkan dulu dengan `bash scripts/restore-b64.sh`.

Catatan jujur: repo ini snapshot kode untuk portofolio. Data karyawan asli, `.env`, backup, dan unggahan tidak disertakan. Server produksi lama saat ini tidak aktif.
