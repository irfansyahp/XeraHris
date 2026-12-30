# Xera HRIS

[English](README.en.md) | Bahasa Indonesia

Aplikasi HRIS/HRGA berbasis web untuk karyawan, absensi, payroll, rekrutmen, general affairs, dan laporan.

## Screenshot Tampilan Menu dan Fungsi

Screenshot asli dari aplikasi dengan data contoh (demo).

### Dashboard Web

![Dashboard Xera HRIS: presensi digital, kehadiran, antrean approval, sisa cuti, total tenaga kerja](docs/screenshots/beranda-menu-utama.svg)

### Dokumen dan Surat Kepegawaian

![Arsip dokumen resmi terbit: surat keterangan kerja dan surat tugas](docs/screenshots/menu-karyawan-absensi.svg)

### Analitik HR

![Analitik HR: headcount per departemen, komposisi karyawan, tren kehadiran dan cuti](docs/screenshots/menu-payroll.svg)

### Beranda Mobile Karyawan

<img src="docs/screenshots/menu-ga-laporan.svg" alt="Beranda mobile karyawan: presensi clock-in GPS dan onboarding" width="300">

### Aplikasi Android (APK Flutter)

Render UI asli aplikasi karyawan Flutter dengan data contoh.

<img src="docs/screenshots/apk-login.svg" alt="Login aplikasi Xera HR Android" width="300">
<img src="docs/screenshots/apk-beranda.svg" alt="Beranda aplikasi Xera HR Android: presensi GPS, menu cepat cuti, sakit, kalender tim, reimburse, lembur, slip gaji, KPI" width="300">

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

## Lisensi

Lisensi bisnis/komersial dengan kewajiban lapor dan atribusi hak cipta. Lihat [LICENSE](LICENSE). Setiap penggunaan, penyalinan, modifikasi, distribusi, atau penerapan komersial wajib dilaporkan dan disetujui tertulis oleh pemegang hak cipta, dengan atribusi hak cipta tetap dicantumkan.
