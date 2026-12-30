# SeraHR — Catatan Perbaikan & Pengembangan
### Paket perbaikan oleh Xerathion, 18 Oktober 2026 (berdasarkan backup 18 Okt 21:51 WIB)

Dokumen ini mencatat semua perubahan dari salinan proyek yang diterima, supaya mudah ditelusuri (termasuk oleh Hermes di sesi berikutnya).

---

## A. Bug fatal yang diperbaiki

1. **Login mati total (HTTP 500 untuk semua percobaan login).**
   `backend/server.js` memakai variabel `loginFailures` di 6 tempat tanpa pernah mendeklarasikannya (`ReferenceError`). Perbaikan: satu baris deklarasi `const loginFailures = new Map();`. Tes `tests/security-smoke.js` kini **LULUS** (sebelumnya gagal di titik ini).

2. **Seluruh akun di file data masih memakai kata sandi demo `password123`.**
   Kode seed dan tes mengasumsikan sandi awal `CHANGE_ME_NOW`, tetapi `data/employees.json` tidak pernah dimigrasikan — sandi lama yang tertulis di file tes berlaku untuk semua akun termasuk SUPERADMIN. Perbaikan: seluruh hash di data dimigrasikan ke `CHANGE_ME_NOW` + setiap akun ditandai wajib ganti sandi (lihat B.2).

3. **Approval selalu gagal di langkah pemrosesan (`db.update` mengembalikan null).**
   `SeraDB.update()` menghapus `id` dari objek yang diteruskan — padahal objek itu sering merupakan referensi record yang sama di cache, sehingga pencarian record-nya sendiri gagal. Perbaikan di `backend/sera_db.js`: update tidak lagi memutasi objek pemanggil (id/createdAt/updatedAt disisihkan via destrukturisasi).

4. **Seluruh antarmuka mati di browser akibat CSP yang terlalu ketat (ditemukan saat uji browser sungguhan).**
   `backend/sera_core.js` mengirim header `Content-Security-Policy: default-src 'self'` — kebijakan itu melarang *inline event handler* (`onclick`/`onsubmit`) dan *inline style*, padahal seluruh UI aplikasi dibangun dengan keduanya. Akibatnya: tidak ada tombol yang berfungsi, dan form login terkirim sebagai navigasi biasa. Tes API tidak pernah menangkap ini karena API-nya sendiri sehat; hanya uji browser ujung-ke-ujung yang membuktikannya. Perbaikan: CSP ditulis eksplisit sesuai arsitektur aplikasi — `script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:` — sambil mempertahankan `frame-ancestors 'none'`, `base-uri 'self'`, `X-Frame-Options: DENY`, dan `nosniff`. (Konsekuensi yang disadari: perlindungan XSS kini bertumpu pada escaping output — lihat B.9.)

## B. Keamanan & integritas

4. **Paksa ganti kata sandi awal.** Login kini mengembalikan penanda `mustChangePassword` (true bila akun belum pernah mengganti sandi). Endpoint baru `POST /api/auth/change-password` (verifikasi sandi lama, min. 8 karakter, harus berbeda). Frontend menampilkan layar paksa-ganti-sandi sebelum aplikasi bisa dipakai. Server juga mencetak peringatan saat start bila masih ada akun bersandi awal.

5. **Larang persetujuan pengajuan sendiri (segregation of duties).** `approval_engine.js`: approver yang sama dengan pemohon ditolak, walau role-nya cocok dengan tahap berjalan.

6. **Cek kepemilikan `GET /api/requests/:id`.** Hanya pemohon, role HR/FINANCE/SUPERADMIN, atau approver dalam rantai pengajuan itu yang boleh membaca detailnya (sebelumnya semua pengguna login bisa membaca pengajuan siapa pun).

7. **File data korup tidak lagi hilang diam-diam.** `SeraDB.load()`: file JSON yang gagal di-parse kini **dikarantina** (di-rename menjadi `*.corrupt-<timestamp>`) sebelum koleksi dimulai dari kosong, dan dicatat di log server.

8. **Backup otomatis.** Snapshot folder `data/` dibuat saat server start dan tiap 6 jam ke folder `backups/` (10 snapshot terakhir dipertahankan). Endpoint manual: `POST /api/admin/backup` dan `GET /api/admin/backups` (khusus SUPERADMIN).

9. **Anti-XSS di frontend.** Helper `esc()` ditambahkan; 76 interpolasi teks dari data pengguna (nama, judul, catatan, dsb.) kini di-escape sebelum masuk HTML.

## C. Absensi

10. **Tanggal memakai Asia/Jakarta, bukan UTC** (helper `jakartaParts()`), termasuk jam clock-in/out, tanggal dashboard, dan periode payroll. Clock-in sebelum 07:00 WIB tidak lagi tercatat di tanggal kemarin. (Total 16 titik tanggal diganti.)

11. **Geofence jujur & divalidasi server.** Koordinat dari klien kini dihitung jaraknya (haversine) ke titik kantor (env `OFFICE_LAT`, `OFFICE_LNG`, `OFFICE_RADIUS_M`, `OFFICE_LABEL`; bawaan: titik Jakarta yang selama ini dipakai frontend, radius 100 m). Record menyimpan `geoStatus`: `VERIFIED` / `OUTSIDE_RADIUS` (dengan jarak asli) / `UNVERIFIED` bila tanpa koordinat. Label lama "Radius Terverifikasi 25m" yang tercetak tanpa pemeriksaan telah dihapus; pesan ke pengguna mengikuti hasil validasi sebenarnya.

## D. Payroll

12. **Mesin hitung baru `backend/payroll_calc.js` + `backend/ter_tables.json`.**
    - **Lembur resmi** (Kepmenakertrans 102/2004): upah sejam = upah sebulan / 173; hari kerja 1,5× jam pertama & 2× jam berikutnya; hari libur pola 6 hari (2× untuk 7 jam pertama, 3× jam ke-8, 4× jam ke-9–10) dan pola 5 hari (2× untuk 8 jam pertama, 3× jam ke-9, 4× jam ke-10–11). Endpoint `POST /api/payroll/calculate` memakai rumus ini bila input `overtimeWeekdayHours`/`overtimeRestDayHours` diberikan (mode lama tarif rata tetap didukung untuk simulasi).
    - **PPh 21 TER per kategori PTKP** (A/B/C) diturunkan dari status perkawinan + jumlah tanggungan karyawan (dari `maritalStatus` dan `familyMembers`), menggantikan tangga tarif tunggal yang kasar. Berlaku di `/api/payroll/calculate` dan di pembuatan payroll massal (`computeEmployeePayrollRecord`) — hasil kini menyertakan `pph21Category` dan `ptkpStatus`.
    - **Koreksi Desember yang eksak** tersedia sebagai fungsi `decemberTrueUp()` (tarif progresif Pasal 17 setelah PTKP dan biaya jabatan 5% maks Rp6 jt/tahun, dikurangi potongan Jan–Nov).
    - BPJS tidak berubah (JHT 2%, JP 1% plafon Rp10.042.300, Kesehatan 1% plafon Rp12.000.000) — dipindah ke modul yang sama.
    - ⚠️ **WAJIB DIPERIKSA MANUSIA:** isi `ter_tables.json` (tangga tarif TER) adalah *data* — verifikasi silang terhadap Lampiran PMK 168/PMK.010/2023 sebelum memproses gaji riil. Mesin hitung, pemetaan kategori, dan koreksi Desember-nya sudah pasti; tabelnya memang sengaja diisolasi dalam satu file JSON agar mudah diaudit Finance.

## E. Fitur baru

13. **Login sungguhan di frontend** (`frontend/js/app.js`). Sebelumnya frontend tidak punya login sama sekali (memakai preset akun demo). Sekarang: layar login → sesi token (sessionStorage) → pemulihan sesi via `GET /api/auth/me` → tombol **Keluar** (logout server-side). Pengalih peran demo hanya tampil dalam **Mode Demo** (tautan di layar login) dan banner-nya disembunyikan pada sesi login asli. Bug `ReferenceError` variabel `v` di `switchRole()` juga diperbaiki.

14. **Notifikasi persetujuan.** Koleksi `notifications` baru: approver tahap berjalan menerima notifikasi saat ada pengajuan menunggu (saat dibuat & saat naik tahap), pemohon menerima kabar maju/ditolak/disutujui. Endpoint: `GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`. Lonceng di topbar kini menggabungkan notifikasi tugas ini dengan warta/pengumuman (lencana = total belum dibaca).

15. **Pencarian & pagination.** `GET /api/employees` mendukung `?q=` (nama/email/departemen/NIK/jabatan) dan semua daftar utama (`employees`, `attendance`, `requests`) mendukung `?limit=&offset=` dengan header `X-Total-Count`. Bentuk respon tetap array (kompatibel dengan frontend).

16. **Ekspor audit log.** `GET /api/export/audit` (CSV; HR/FINANCE/SUPERADMIN) melengkapi ekspor yang sudah ada.

## F. Tes

- `tests/security-smoke.js` — **LULUS** (sebelum perbaikan: gagal).
- `tests/verify-fixes.js` — **baru**: 14 skenario ujung-ke-ujung untuk semua perbaikan di atas (login, ganti sandi, rantai approval, anti self-approval, kepemilikan request, notifikasi, geofence Jakarta vs Batam, payroll TER K/2, pencarian/pagination, backup, ekspor audit). Semua **LULUS**. Jalankan dengan `node tests/verify-fixes.js` (server uji menyala sendiri di port 3107).
- `tests/ui-flow-test.mjs` — **baru**: uji browser sungguhan (Chrome headless via CDP) untuk alur login → paksa ganti sandi → dashboard → lonceng notifikasi → logout. Semua **LULUS**. Prasyarat: Chromium berjalan dengan `--remote-debugging-port=9223` dan server SeraHR menyala di port 3000; jalankan `node tests/ui-flow-test.mjs`.

## G. Cara memasang paket ini di laptop

1. Hentikan server SeraHR yang sedang berjalan.
2. Cadangkan folder proyek lama (terutama `data/` bila ada isian manual malam ini setelah pukul 21:51).
3. Salin isi paket ini menimpa proyek lama. Isi `data/` di paket ini sama dengan data laptop per 21:51, dengan satu-satunya perbedaan: hash kata sandi dimigrasikan (lihat A.2) — jadi menimpa `data/` aman; bila ragu, pertahankan `data/` laptop kecuali `employees.json`.
4. Jalankan server seperti biasa (`node backend/server.js`). Saat start akan dibuat snapshot `backups/<timestamp>-startup`.
5. Login pertama setiap akun: sandi awal `CHANGE_ME_NOW`, lalu aplikasi mewajibkan membuat sandi baru.

## H. Belum dikerjakan (catatan jujur)

- ~~`android-web/` (shell mobile) belum disambungkan ke sistem login — masih pratinjau mandiri.~~ **SELESAI di Bagian I** — tampilan mobile kini aplikasi penuh yang tersambung ke login & API yang sama.
- Angka plafon BPJS dan tabel TER perlu peninjauan berkala mengikuti peraturan terbaru.
- Akses produksi: sajikan di balik HTTPS (mis. via Tailscale) dan atur `OFFICE_LAT/OFFICE_LNG/OFFICE_RADIUS_M` sesuai lokasi kantor sebenarnya.

## I. Tampilan mobile ala Android + fitur penunjang HRIS (lanjutan, 18 Okt 2026 malam)

17. **Aplikasi mobile penuh di `android-web/`** (ditulis ulang total, disajikan di `/android`). Tampilan mengikuti pola aplikasi Android pada umumnya (Material 3): top app bar, navigasi bawah 4 tab dengan indikator aktif (Beranda, Approval, Presensi, Profil), tombol aksi mengambang (+) untuk pengajuan baru, bottom sheet untuk formulir & detail, snackbar untuk umpan balik, dan dukungan PWA (manifest + `theme-color` + safe-area). Di layar lebar tampil sebagai kolom seukuran ponsel; di ponsel sungguhan tampil layar penuh. (Awalnya 5 tab termasuk "Warta"; atas keputusan user 18 Okt 22:31 WIB tab itu dihapus — pengumuman digabung ke lonceng notifikasi, sama seperti portal web.)

18. **Mobile tersambung ke sistem yang sama** — bukan lagi pratinjau: login asli (email+kata sandi), layar paksa ganti sandi di login pertama, pemulihan sesi, dan logout server-side, memakai token & endpoint yang sama dengan portal web. Pengalih peran demo yang lama **dihapus**.

19. **Presensi mobile dengan GPS sungguhan.** Tombol Clock-In/Clock-Out mengambil koordinat dari GPS perangkat (`navigator.geolocation`) dan server memvalidasi geofence seperti biasa — status yang tampil (Terverifikasi / Di Luar Radius / Tak Terverifikasi) adalah hasil validasi server, bukan klaim dari klien. Jam pada kartu presensi berjalan real-time (WIB).

20. **Fitur penunjang HRIS baru di mobile:**
    - **Slip gaji ASLI** — endpoint baru `GET /api/payroll/my-slip`: karyawan membaca slip miliknya sendiri dari payroll yang sudah **PUBLISHED** (rincian pendapatan, potongan BPJS/PPh 21, THP, pilihan periode). Sebelumnya slip hanya bisa dilihat HR/Finance; angka contoh yang dikarang di shell mobile lama sudah dibuang.
    - **KPI saya** — skor, grade, rincian goal (target vs capaian, bobot), dan umpan balik reviewer.
    - **Direktori karyawan** — daftar seluruh karyawan dengan pencarian (nama/jabatan/departemen); field sensitif tetap disaring server (`publicEmployee`).
    - **Surat saya** — surat resmi yang diterbitkan HR untuk karyawan yang login (nomor referensi, keperluan, penerbit).
    - **Notifikasi & pengumuman gabungan** — lonceng berisi notifikasi tugas personal ("Untuk Anda") **dan** pengumuman perusahaan dalam satu panel; lencana = total belum dibaca dari keduanya (status baca pengumuman disimpan lokal per perangkat); tombol "tandai semua sudah dibaca" mencakup keduanya.
    - **Hari libur mendatang** — lembar tersendiri dari tombol "Hari Libur" di Beranda.
    - **Ringkasan perusahaan** untuk peran SPV ke atas (hadir hari ini, tingkat kehadiran, pengajuan menunggu) dari `GET /api/dashboard/stats`.
    - **Profil lengkap** — data kepegawaian, sisa cuti, keluarga terdaftar, ganti kata sandi, logout.

21. **Perbaikan antrean approval SPV (bug laten kelima, berdampak juga ke portal web).** `GET /api/requests` sebelumnya memaksa filter `employeeId = diri sendiri` untuk peran SPV, sehingga pengajuan bawahan **tidak pernah muncul** di antrean supervisor — padahal tahap pertama cuti & lembur adalah SPV. Sekarang SPV menerima pengajuannya sendiri **ditambah** pengajuan yang sedang menunggu di tahap SPV. Terverifikasi end-to-end: cuti yang diajukan Rian dari mobile muncul di antrean Budi (SPV) dan berhasil diproses dari mobile.

22. **Tes baru** `tests/mobile-flow-test.mjs` — 23 skenario browser sungguhan dengan viewport ponsel (390×844): login dua peran, paksa ganti sandi, clock-in GPS di titik kantor (status VERIFIED dari server), logout, navigasi 4 tab, panel lonceng gabungan (notifikasi + pengumuman), slip gaji asli (THP Rian Rp21.589.577 sesuai payroll terpublikasi), KPI, ajukan cuti dari mobile, antrean SPV, dan proses approval dari mobile. Semua **LULUS**; regresi `security-smoke`, `verify-fixes` (14 skenario), dan `ui-flow-test` (desktop) juga tetap **LULUS**.

## J. Desain ulang Recruitment + audit tombol menyeluruh (18 Okt 2026, lanjutan)

23. **Penyebab tampilan Recruitment "jelek" ditemukan.** Kelas CSS `.page-section` dan `.section-header` yang dipakai halaman Recruitment (juga Offboarding, Security, Audit Log, dan halaman placeholder) **tidak pernah terdefinisi** di `style.css` — header tampil tanpa flex/spasi sehingga tombol jatuh di bawah judul. Kelas-kelas itu kini didefinisikan; semua halaman tersebut ikut rapi.

24. **Recruitment ditulis ulang mengikuti bahasa desain dashboard.** Kartu 5 tahap (Lamaran Masuk, Screening, Interview, Penawaran, Diterima) dengan ikon berwarna dan persentase dari total; tabel kandidat dengan avatar inisial, nama + email + telepon, **jalur pipeline mini di setiap baris**, tanggal interview terformat Indonesia, dan aksi kontekstual: "Lanjut: <tahap>", **Tolak** (baru — sebelumnya tidak ada jalan menolak kandidat dari UI), serta "Buka Kembali" untuk kandidat yang ditolak. Keadaan kosong kini punya ikon, penjelasan, dan tombol tambah kandidat.

25. **Audit tombol menyeluruh** (`tests/button-audit.mjs`): login SUPERADMIN, kunjungi **23 tampilan**, periksa **671 tombol** — fungsi handler yang dirujuk `onclick` diverifikasi benar-benar ada, dan **608 klik aman dijalankan** di browser sungguhan sambil menangkap exception halaman. Hasil: **0 exception**. Uji fungsional lulus: tambah kandidat, majukan tahap, tolak kandidat, buat pengajuan baru. Satu-satunya catatan: tombol "Export Bank / Finance" di Kalkulator Payroll memang menavigasi keluar aplikasi karena memicu unduhan berkas (perilaku yang benar).

26. **Satu tombol mati ditemukan lewat pemeriksaan statis dan diperbaiki: Hapus KPI.** `deleteKpi(id)` dirujuk tombol hapus di halaman KPI tetapi fungsinya tidak pernah dibuat (endpoint `DELETE /api/kpi/:id` sudah ada). Fungsi kini dibuat lengkap: konfirmasi, panggil endpoint, toast, muat ulang.

## K. Izin/Sakit + empat paket fitur (18 Okt 2026, lanjutan)

27. **Tipe pengajuan baru: Izin / Sakit (`PERMISSION`).** Alur approval lebih pendek — **SPV → HR** (2 tahap, tanpa Manager) — dan **tidak memotong sisa cuti**. Tersedia di formulir web dan mobile (termasuk tombol cepat "Izin / Sakit" di Beranda mobile). Diverifikasi end-to-end: pengajuan Rian disetujui Budi (SPV) lalu Siti (HR), sisa cuti tetap 12.

28. **Paket A — Cuti terstruktur + lampiran.** Pengajuan Cuti/Izin kini memakai **tanggal mulai & selesai**; server menghitung **hari kerja** (Senin–Jumat, di luar hari libur perusahaan) dan menolak pengajuan yang melebihi sisa cuti. Saat approval final **Disetujui**, saldo cuti terpotong otomatis **tepat satu kali**. Semua jenis pengajuan dapat melampirkan berkas (surat dokter, nota; maks 2 MB) — lampiran tidak ikut terkirim dalam respons API biasa dan diunduh lewat endpoint khusus `GET /api/requests/:id/attachment` dengan pemeriksaan akses yang sama seperti detail pengajuan.

29. **Paket B — Kandidat HIRED menjadi karyawan + onboarding.** Tombol **"Buat Akun Karyawan"** pada kandidat berstatus Diterima membuka formulir (departemen, peran, tanggal bergabung, gaji) lalu membuat akun karyawan sungguhan (kata sandi awal `CHANGE_ME_NOW` + wajib ganti) dan **checklist onboarding 7 tugas** (dokumen, kontrak, akun & akses, aset, rekening & BPJS, buddy, orientasi). Menu baru **Talent → Onboarding** menampilkan progres per karyawan baru dan checklist yang bisa dicentang. Konversi ganda ditolak (HTTP 409).

30. **Paket C — Kalender Cuti Tim.** Menu baru **Workflow → Kalender Cuti Tim**: grid bulan berisi siapa yang cuti (chip biru) atau izin/sakit (chip merah) dari pengajuan yang **sudah disetujui penuh**, lengkap dengan penanda hari libur dan navigasi antar bulan. Di mobile tersedia lewat tombol cepat "Kalender Tim" (daftar bulan berjalan + hari libur). Sumber data: `GET /api/requests/calendar?month=YYYY-MM`.

31. **Paket D — Document Center menjadi modul nyata** (sebelumnya hanya placeholder). HR dapat mencatat dokumen per karyawan (judul, kategori: Kontrak/KTP/Ijazah/Sertifikat/SK/Lainnya, tanggal kedaluwarsa opsional, catatan) dan sistem menandai statusnya: **Kedaluwarsa**, **Berakhir ≤ 30 hari**, atau **Masih Berlaku** — daftar terurut dari yang paling mendesak. Karyawan biasa hanya melihat dokumennya sendiri.

32. **Tes diperluas.** `tests/verify-fixes.js` kini mencakup: rantai Izin/Sakit, cuti terstruktur (hari kerja Jumat→Senin = 2, lampiran bolak-balik utuh, potongan saldo 12→10 tepat sekali, penolakan cuti melebihi saldo), konversi kandidat→karyawan→checklist, kalender tim, dan document center — semua **LULUS**. Tes browser baru `tests/feature-flow-test.mjs` memverifikasi seluruh UI fitur K dari klik nyata — **LULUS**, bersama regresi `security-smoke`, `ui-flow-test`, dan `mobile-flow-test.mjs` (formulir cuti mobile kini mengisi tanggal terstruktur).

## L. Pengaturan geofence multi-lokasi (19 Okt 2026)

33. **Lokasi kantor kini data master, bukan konfigurasi server.** Koleksi baru `locations` (nama, alamat, latitude, longitude, radius meter, status aktif) dengan endpoint CRUD `GET/POST/PATCH/DELETE /api/locations` (tulis: HR & SUPERADMIN; baca: + MANAGER & SPV). Menu **Attendance Control** yang sebelumnya placeholder kini menjadi halaman pengaturannya: tabel lokasi + formulir tambah/edit (termasuk tombol "Pakai Lokasi Saya Saat Ini" untuk mengisi koordinat dari GPS perangkat) dan tabel **penugasan lokasi per karyawan**.

34. **Semantik validasi presensi.** Setiap karyawan dapat ditugaskan ke satu lokasi utama (`homeLocationId`) — ia hanya terverifikasi di lokasi itu — atau ditandai `allowAllLocations` untuk karyawan mobile. Karyawan yang belum diatur boleh absen di lokasi aktif mana pun (paling dekat yang menentukan). Catatan presensi kini menyimpan **nama lokasi** yang cocok beserta jaraknya, dan nama itu tampil di riwayat web & mobile ("Terverifikasi — Kantor Batam"). Bila daftar lokasi kosong, sistem otomatis kembali ke titik kantor tunggal dari environment (mode kompatibilitas) sehingga pemasangan lama tidak berubah perilaku. Menghapus lokasi yang sedang dipakai karyawan tidak merusak apa pun: karyawan terkait kembali ke mode semua lokasi aktif.

35. **Tes.** Skenario API baru di `tests/verify-fixes.js` membuktikan: CRUD lokasi + penolakan koordinat tidak valid, karyawan belum diatur terverifikasi di lokasi terdekat, karyawan yang dipin ke lokasi jauh berstatus OUTSIDE_RADIUS atas nama lokasi itu, karyawan mobile terverifikasi di mana pun, dan fallback setelah lokasi dihapus. `tests/feature-flow-test.mjs` memverifikasi UI-nya (tambah lokasi lewat modal, kontrol penugasan tampil). Regresi `security-smoke`, `ui-flow-test`, `mobile-flow-test` LULUS — satu perbaikan ikut dibawanya: langkah uji mobile yang bergantung pada data contoh bertanggal 2026-10-18 kini menyemai presensi selesai untuk tanggal berjalan lewat API, jadi suite tidak lagi kedaluwarsa oleh kalender.

## M. Lokasi Penempatan Kantor — presensi otomatis sinkron (19 Okt 2026)

36. **Setiap karyawan kini punya Lokasi Penempatan Kantor** (`placementLocationId`): kantor tempat ia ditempatkan bekerja. Ini jawaban atas kebutuhan "Irfan penempatan Jakarta → absensi di Jakarta langsung otomatis sinkron": presensi karyawan **hanya divalidasi ke kantor penempatannya** — absen dari kota lain berstatus OUTSIDE_RADIUS atas nama kantor penempatan itu dan ditandai untuk peninjauan HR. Field lama `homeLocationId` diperlakukan sebagai alias dan selalu ditulis bersamaan, jadi data & klien lama tetap konsisten.

37. **Diatur dari banyak tempat, berlaku di mana-mana.** Penempatan dapat diisi saat: (a) membuat karyawan baru (`POST /api/employees`), (b) mengedit profil karyawan — dropdown baru "Lokasi Penempatan Kantor (Absensi)" + centang "Boleh absen di semua lokasi (karyawan mobile)", (c) tabel **Penempatan Lokasi Karyawan** di Attendance Control (nama tabel diganti dari "Penugasan"), dan (d) formulir **Buat Akun Karyawan** saat konversi kandidat HIRED — penempatan langsung tercatat juga di record checklist onboarding dan tampil di kartu Onboarding ("Penempatan: …"). Penempatan tampil sebagai kolom **Penempatan** di Direktori Karyawan dan badge di profil karyawan. ID lokasi yang tidak dikenal ditolak server (400).

38. **Karyawan melihat penempatannya sendiri.** Endpoint baru `GET /api/attendance/my-placement` (semua peran yang login; master lokasi tetap HR/SPV+) mengembalikan mode (`PLACEMENT` / `ALL` / `UNSET`) + nama & radius kantor penempatan. Web menampilkannya di banner halaman Presensi ("Penempatan saya: …"), mobile di kartu presensi Beranda, kartu khusus **Lokasi Penempatan Saya** di tab Presensi, dan baris "Lokasi Penempatan" di tab Profil. Setiap catatan presensi kini juga menyimpan snapshot `placementLocationId`/`placementName` (dan versi `out*` untuk clock-out), dan pesan sukses menyebut penempatannya: "Lokasi terverifikasi — sesuai penempatan Anda di Kantor Jakarta."

39. **Perubahan penempatan memberi tahu karyawan.** Saat HR mengubah penempatan seseorang, karyawan menerima notifikasi dalam aplikasi ("Lokasi penempatan Anda diperbarui — presensi Anda otomatis divalidasi ke lokasi kantor tersebut") agar tidak ada yang kaget saat absen berikutnya ditolak di kota lain.

40. **Tes.** Skenario 11 baru di `tests/verify-fixes.js`: buat karyawan langsung dengan penempatan (alias ikut tersimpan), `my-placement` melaporkan kantor yang benar, clock-in dari Batam untuk karyawan penempatan Jakarta = OUTSIDE_RADIUS + pesan menyebut penempatan, clock-out di kantor penempatan = VERIFIED + "sesuai penempatan Anda", pindah penempatan ke kantor Batam (alias mengikuti + notifikasi terkirim + ID hantu ditolak), dan konversi kandidat HIRED dengan penempatan (akun + checklist membawa penempatan) — **LULUS**. `feature-flow-test` kini juga menyimpan penempatan lewat UI Attendance Control dan memverifikasi mode baris berubah; `mobile-flow-test` memverifikasi kartu Lokasi Penempatan Saya di tab Presensi. Regresi penuh: security-smoke, verify-fixes, ui-flow, mobile-flow, feature-flow, button-audit — **SEMUA LULUS**.

## N. Struktur Organisasi & Garis Atasan (19 Okt 2026)

41. **Setiap karyawan kini punya atasan langsung** (`employees.supervisorId`). Formulir edit karyawan mendapat dropdown "Atasan Langsung" berisi karyawan aktif lain; server menolak (400) bila atasan tidak ada, bila seseorang memilih dirinya sendiri, atau bila pilihan itu menciptakan siklus (seseorang tidak boleh menjadi atasan bagi atasannya sendiri/descendant-nya). Helper `supervisorOf`/`supervisorChain`/`validateSupervisor` di server.

42. **Halaman Struktur Organisasi** (menu baru di grup People & Attendance, baca: HR/SUPERADMIN/MANAGER/SPV): bagan per departemen (atasan → bawahan, indentasi teks rapi, gaya visual sama dengan halaman lain) via endpoint `GET /api/org/chart`. Karyawan biasa melihat garis atasannya sendiri lewat `GET /api/org/my-chain` (semua peran yang login), juga ditampilkan di halaman Presensi web. Masking data privacy tetap berlaku pada nama yang ditampilkan.

43. **Tes.** Suite baru `tests/slice-tests.mjs` (12 assertion): tetapkan atasan, tolak diri sendiri & siklus (400), tolak ID hantu (400), karyawan hanya melihat rantai miliknya, SPV melihat bagan. Regresi penuh LULUS.

## O. Modul "Approval" — konfigurasi alur persetujuan (19 Okt 2026)

44. **Alur approval kini dapat dikonfigurasi**, bukan hardcoded. Koleksi baru `approval_flows` (`requestType`, `steps: [{kind: "SUPERVISOR"} | {kind: "ROLE", role}]`, `active`, `updatedAt`); endpoint `GET/PUT/DELETE /api/approval-flows` (tulis HR/SUPERADMIN). Menu baru **"Approval"** (grup Workflow, HR/SUPERADMIN; id view `approvalFlows`) berisi editor langkah (tambah/hapus/susun ulang, aktif/nonaktif) + ringkasan antrean saat ini. Menu antrean lama diganti labelnya menjadi **"Antrean Approval"** agar tidak ada dua menu bernama sama.

45. **Mesin approval memakai flow aktif; bila belum diatur, perilaku lama persis** (fallback satu-ke-satu). Langkah `SUPERVISOR` di-resolve ke **atasan langsung pemohon** (dari irisan N): tahap dikunci ke orang itu (`personLocked` + `approverId`) — bukan sembarang SPV. Bila pemohon belum punya atasan, jatuh ke peran SPV seperti dulu. `processStep` menolak pemroses yang bukan atasan terkunci; notifikasi hanya dikirim ke atasan yang terkunci itu.

46. **Tes.** 12 assertion baru di `tests/slice-tests.mjs`: flow SUPERVISOR me-resolve ke atasan langsung pemohon, non-atasan ditolak memproses tahap terkunci, CRUD flow + validasi (maks 6 langkah, role valid), nonaktif flow mengembalikan perilaku lama. Tes antrean SPV lama tetap LULUS (tidak ada regresi).

## P. User & Role Management (19 Okt 2026)

47. **Placeholder diganti halaman nyata** "User & Role Management" (grup System; menu terlihat oleh HR & SUPERADMIN, **baca untuk HR, tulis hanya SUPERADMIN**). Tabel akun dari employees: nama, email, role, status aktif, mustChangePassword, penempatan. Aksi (SUPERADMIN): ubah role (validasi role dikenal; tidak boleh mengubah akun sendiri), aktif/nonaktifkan akun (login menolak akun nonaktif dengan 401 "Akun Anda dinonaktifkan"), reset password (set `CHANGE_ME_NOW` + `mustChangePassword=true`). Akun baru via POST employees otomatis `active: true`. Semua aksi tercatat di audit log.

48. **Tes.** 12 assertion: HR ditolak menulis (403), SUPERADMIN ubah role/aktif/nonaktif, akun nonaktif tidak bisa login, reset password mengatur flag, proteksi ubah akun sendiri. Regresi LULUS.

## Q. Data Privacy — masking server-side + riwayat ekspor (19 Okt 2026)

49. **Field sensitif kini disamarkan di server** untuk semua peran di bawah HR: `nikKtp`, nomor rekening, `npwp`, `bpjs` tampil sebagai `••••` + 4 digit terakhir; alamat dan kontak darurat disembunyikan. HR/FINANCE/SUPERADMIN melihat penuh (FINANCE membutuhkannya untuk payroll). Berlaku di `GET /api/employees` dan `GET /api/employees/:id` — termasuk saat karyawan melihat datanya sendiri. Endpoint khusus yang sudah ada (`/api/payroll/bank-disbursement` dkk.) tidak berubah.

50. **Setiap ekspor CSV mencatat entri** di koleksi baru `data_exports` (`actorId`, `actorName`, `kind`, `detail`, `createdAt`): hook dipasang di semua endpoint ekspor yang ada (`/api/export/:type` untuk audit/direktori/dll. dan `/api/export/payroll-bank`). Halaman **Data Privacy** (HR/SUPERADMIN): penjelasan masking yang aktif + tabel riwayat ekspor + tombol unduh riwayat sebagai CSV (pola fetch-blob seperti unduhan lampiran).

51. **Tes.** 7 assertion: EMPLOYEE menerima data tersamar (4 digit terakhir), HR penuh, FINANCE penuh, ekspor mencatat entri `data_exports`, endpoint riwayat + CSV-nya. Regresi LULUS.

## R. Payroll Control — siklus status periode (19 Okt 2026)

52. **Periode payroll kini punya siklus status**: `DRAFT → IN_REVIEW → APPROVED → PUBLISHED → LOCKED`, hanya berurutan, via koleksi `payroll_periods` + endpoint `GET/POST /api/payroll/periods` dan `POST /api/payroll/periods/:period/transition`. Gate peran per transisi: submit → FINANCE/HR/SUPERADMIN; approve → HR/SUPERADMIN; publish & lock → FINANCE/SUPERADMIN. **Periode LOCKED menolak semua perubahan data payroll** (guard di generate/publish/adjust/apply-thr/reset). Publish hanya bisa dari APPROVED bila record periode sudah ada (tanpa record tetap bisa, demi kompatibilitas).

53. **Halaman Payroll Control** (menu terlihat FINANCE/HR/SUPERADMIN; tombol transisi hanya muncul sesuai peran): daftar periode + badge status + aksi submit/approve/publish/lock. Rumus hitung tidak diubah.

54. **Tes.** 13 assertion: siklus berurutan (lompat ditolak 400), gate peran (403), LOCKED menolak tulis, alur penuh DRAFT→LOCKED. Regresi LULUS.

## S. Backup & Restore UI (19 Okt 2026)

55. **Placeholder diganti halaman nyata** "Backup & Restore" (SUPERADMIN). `GET /api/admin/backups` diperkaya (nama, waktu, ukuran byte), `POST /api/admin/backups/run` memakai mesin backup otomatis yang sudah ada, `POST /api/admin/backups/restore {name}`: validasi nama ketat anti path-traversal (hanya basename aman + ekstensi .json/.ndjson), **backup keselamatan `pre-restore-*` otomatis sebelum restore**, audit log. `SeraDB.invalidateAll()` memastikan cache memori dibuang setelah restore. Halaman: daftar backup + tombol Backup Sekarang + Restore dengan konfirmasi ganda (dialog + ketik "RESTORE").

56. **Tes.** 9 assertion: daftar memuat ukuran, backup manual tercipta, restore tanpa nama aman ditolak, nama traversal `../../x` ditolak, restore sukses + backup pre-restore tercipta, EMPLOYEE ditolak (403). Regresi LULUS.

## T. Manajemen Shift (19 Okt 2026)

57. **Koleksi baru** `shifts` (nama, jam mulai/selesai HH:MM) + `shift_assignments` (employeeId, tanggal, shiftId; unik 1 karyawan/1 tanggal dengan upsert). Endpoint `GET/POST/PATCH/DELETE /api/shifts` (tulis HR/SUPERADMIN; hapus diblokir bila shift dipakai penugasan) dan `GET/POST/DELETE /api/shift-assignments` (filter peran: karyawan → miliknya sendiri; SPV/MANAGER → departemennya; HR/SUPERADMIN/FINANCE → semua; validasi tanggal & karyawan aktif). **Clock-in presensi mencatat snapshot `shiftId`/`shiftName`** hari itu bila ada penugasan (pola snapshot placement).

58. **UI:** menu "Manajemen Shift" (grup People & Attendance; tulis HR/SUPERADMIN, baca +SPV/MANAGER) — tabel shift + modal CRUD + formulir penugasan. Karyawan melihat jadwalnya di seksi **"Shift Saya"** di halaman Presensi web dan kartu **"Shift Saya"** di tab Presensi mobile.

59. **Tes.** 12 assertion di `tests/slice-tests.mjs`: CRUD + validasi jam/tanggal, 403 karyawan untuk tulis, upsert mempertahankan id, karyawan hanya melihat miliknya, hapus shift yang dipakai ditolak, snapshot shift tercatat saat clock-in. Regresi LULUS.

## U. Notifikasi Keluar — email & WhatsApp (19 Okt 2026)

60. **Arsitektur outbox, bukan kirim langsung.** Koleksi `notification_outbox` (channel EMAIL/WHATSAPP, tujuan, subjek, isi, status `PENDING`/`SENT`/`FAILED`/`NOT_CONFIGURED`, error, refType/refId). Pemicu hanya **menaruh di antrean**; dispatcher fire-and-forget (`setImmediate`, maks 25 per batch) mencoba mengirim — **operasi utama tidak pernah diblokir atau digagalkan oleh notifikasi**. Status jujur: kanal belum dikonfigurasi → `NOT_CONFIGURED` (tidak pura-pura terkirim); gagal kirim → `FAILED` + pesan error tercatat.

61. **Pengiriman email memakai SMTP yang diimplementasikan sendiri** dengan modul bawaan Node (`net`/`tls`): EHLO, STARTTLS, AUTH LOGIN, MAIL/RCPT/DATA, timeout 20 detik — tanpa library eksternal (dicek: tidak ada mailer di `backend/node_modules`). **WhatsApp** via POST JSON `{to, message, sender}` ke baseUrl gateway dengan header `Authorization: Bearer <token>`, timeout 15 detik.

62. **Pemicu:** pengajuan dibuat → approver tahap yang sedang berjalan; pengajuan disetujui/ditolak → pemohon; pengumuman baru → semua karyawan aktif (email bila punya alamat email, WA bila nomornya valid). Halaman **"Notifikasi"** (grup System, HR/SUPERADMIN): formulir SMTP (host, port, user, password, from, mode keamanan) + gateway WhatsApp (baseUrl, token, sender) + tabel outbox + tombol Kirim Ulang. **Password/token tidak pernah dikembalikan utuh oleh API** — hanya flag `passSet`/`tokenSet`; saat menyimpan, nilai masker `••••••` berarti "pertahankan yang lama". Semua di koleksi `settings`.

63. **Tes.** 12 assertion: secrets tidak bocor di GET, 403 untuk karyawan, PUT menyimpan + masker mempertahankan secret, pengajuan → item outbox ke approver (SMTP mati → `FAILED` + error tercatat; WA tak terkonfigurasi → `NOT_CONFIGURED`), pengumuman → broadcast, retry memproses ulang. Regresi LULUS.

## V. Redesign Offboarding (19 Okt 2026)

64. **Bahasa desain disamakan dengan Recruitment hasil redesign** (data & endpoint tidak berubah): kartu tahap kini memakai ikon + warna per tahap (stat-icon), baris karyawan memakai **avatar inisial** + sub-label departemen, kolom tahap diganti **pipeline-track mini** (5 tahap dengan penanda selesai/aktif), tombol aksi berlabel jelas **"Lanjut: <nama tahap>"** (atau badge "Selesai"), badge aset konsisten (`badge-approved`/`badge-warning`), section-header/page-section yang benar, dan empty-state bergaya sama saat belum ada proses.

65. **Tes.** `button-audit` dijalankan untuk halaman Offboarding — semua tombol terklik aman, tidak ada exception. Regresi penuh LULUS.

## W. Verifikasi tabel TER vs PMK 168/PMK.010/2023 (19 Okt 2026)

66. **Hasil riset: tabel tarif numerik tidak ada di PMK 168** — PMK 168 (dicek naskah aslinya via jdih.kemenkeu.go.id) hanya berisi petunjuk pelaksanaan dan merujuk tabel ke **PP 58/2023**. Verifikasi dilakukan terhadap PP 58/2023 melalui 4 sumber yang saling menguatkan (dicek 19 Okt 2026): materi DJP berlogo www.pajak.go.id, dokumen "Tabel Perubahan Tarif PPh Pasal 21 (PP 58 Tahun 2023)", tugas akhir D4 Poltek YKPN yang mengutip pajak.go.id, dan naskah PMK 168 itu sendiri untuk kategorisasi PTKP.

67. **Data lama ternyata salah dan sudah diperbaiki.** Temuan: TER A baris 27–44 batas atasnya terlalu besar (mis. 17% seharusnya s.d. Rp47.800.000, bukan Rp51.950.000); TER B jumlah baris salah (44 vs resmi 40) dan menyimpang mulai baris 5; TER C jumlah baris salah (44 vs resmi 41) dan menyimpang mulai baris 5. Seluruh tabel diganti nilai resmi (A: 44 lapis, B: 40 lapis, C: 41 lapis; kategori PTKP A = TK/0,TK/1,K/0; B = TK/2,TK/3,K/1,K/2; C = K/3 — cocok). Ketiga kategori kini `"verified": true` dengan sumber + tanggal cek tercatat di `_meta`. Semantik konsumen (`payroll_calc.js`: batas "sampai dengan", entri terakhir null) sudah cocok dengan tabel resmi. **Peringatan jujur:** koreksi Desember tetap memakai tarif Pasal 17 progresif yang pasti; tabel TER hanya untuk masa selain masa pajak terakhir.

## X. Presensi Mobile — Foto Selfie (19 Okt 2026)

68. **Celah paritas ditutup.** Web sudah punya "Presensi Live Kamera (Selfie & GPS)"; mobile tidak punya sama sekali. Kini alur check-in DAN check-out mobile membuka bottom sheet berisi **preview kamera depan** (`getUserMedia` `facingMode: "user"`), tombol ambil foto, lalu konfirmasi — memakai **endpoint & field `photo` yang sama persis dengan web** (server tidak diubah).

69. **Keputusan desain.** (a) Foto **opsional** mengikuti web — web punya fallback avatar/placeholder dan tidak mewajibkan foto, maka mobile pun tidak mengunci tombol bila kamera gagal; (b) kompresi klien via canvas: sisi terpanjang maks 720px, JPEG kualitas 0.8 — total body jauh di bawah batas 5 MB server; (c) kamera gagal (izin ditolak/tidak ada kamera) → pesan jelas + pengguna tetap bisa konfirmasi presensi (fallback mengikuti web). Bahasa desain mengikuti pola bottom sheet mobile yang ada.

70. **Tes.** `mobile-flow` step 4 ditulis ulang: kamera dimock via `canvas.captureStream()` di CDP → sheet menampilkan "Foto Selfie" → "Foto siap" setelah ambil → submit → record `attendance` hari itu memiliki field `photo` (data:image/...) yang terbaca. Regresi penuh LULUS.

## Y. Geofence Mobile Realtime — Lokasi Live (19 Okt 2026)

71. **Keluhan yang dijawab:** posisi mobile hanya dibaca one-shot saat check-in/out. Kini saat tab Presensi dibuka, aplikasi memantau posisi berkelanjutan via `navigator.geolocation.watchPosition` (`enableHighAccuracy: true`) dan menampilkan kartu **"Lokasi Live"**: koordinat + akurasi saat ini, **jarak ke kantor penempatan (meter)** yang ter-update saat bergerak, chip status **"Di dalam area kantor" / "Di luar area — ±xxx m dari kantor"** mengikuti radius lokasi penempatan, dan **"posisi diperbarui X detik lalu"** (refresh tiap 5 detik).

72. **Keputusan teknis.** (a) Pembacaan live **indikatif di klien** — validasi otoritatif tetap di server saat check-in/out (logika server tidak diubah); (b) watch **berhenti** saat pengguna pindah tab / aplikasi ke background (`visibilitychange`) demi baterai, dan mulai lagi saat kembali; (c) izin lokasi ditolak → pesan jelas + tombol "Coba Lagi"; akurasi >100 m → peringatan akurasi buruk; (d) bila watch belum mengunci posisi, submit memakai fallback one-shot seperti sebelumnya; (e) server: `GET /api/attendance/my-placement` kini menyertakan `lat`/`lng` + objek `fallbackOffice` (nama + koordinat default) — murni display-only; bila penempatan masih fallback default, label namanya ditampilkan apa adanya agar tidak membingungkan.

73. **Tes.** `mobile-flow` step 6d/6e: geolocation dimock via CDP ke titik kantor → panel live muncul + chip "Di dalam area kantor"; koordinat mock dipindah keluar radius → chip berubah "Di luar area". Regresi penuh LULUS.

## Z. Label Presensi = Nama Lokasi Penempatan (19 Okt 2026)

74. Kicker generik **"PRESENSI • GEOFENCE KANTOR"** di tab Presensi mobile diganti menjadi **"PRESENSI • {placementName}"** (uppercase via CSS) dari `GET /api/attendance/my-placement` — mis. "PRESENSI • HEAD OFFICE JAKARTA". Bila endpoint gagal, tampil cukup "PRESENSI". Istilah teknis "geofence" tidak lagi tampil ke pengguna akhir. Panel presensi web tidak punya label generik serupa (hanya "Penempatan saya") — tidak diubah.

## AA. Direktori Dihapus dari Mobile (19 Okt 2026)

75. **Keputusan produk user:** Direktori karyawan tidak perlu ada di mobile. Titik masuk (action-item), `openDirectory`/`renderDirectory`/`directoryCache` dihapus dari `android-web/index.html` — 0 referensi tersisa, 0 pemanggilan `/api/employees` tersisa di mobile (tidak ada fitur lain yang bergantung padanya). **Direktori di web tetap ada** untuk HR. Tes `mobile-flow` step 6f menegaskan tidak ada lagi menu Direktori. Regresi penuh LULUS.

## AB. Foto Profil di Mobile (19 Okt 2026)

76. **Paritas penuh, satu data.** Tab Profil mobile kini menampilkan **foto asli** pengguna dari field `avatar` record employees yang sama (img di atas avatar inisial sebagai fallback; `onerror` menghapus img bila gagal muat) — juga di header kartu profil. Tombol kamera di avatar → input file (`accept="image/*"`) → kompresi klien 512px JPEG 0.85 (mengikuti `changeProfilePhoto` web) → bottom sheet **pratinjau** → simpan via `PUT /api/employees/:id {avatar}` (endpoint & penyimpanan sama dengan web); `M.user` diperbarui. Foto yang diganti dari mobile tampil di web dan sebaliknya.

77. **Tes.** `mobile-flow` step 6g: sheet "Ganti Foto Profil" terbuka → file uji diisi via CDP `DOM.setFileInputFiles` → "Pratinjau Foto" tampil → simpan → `M.user.avatar` berubah (data:image/...). Regresi penuh LULUS.

## AC. Perbaikan Pusat Ekspor Data — Fetch-Based (19 Okt 2026)

78. **Diagnosis keluhan "hasil ekspor berbentuk JSON":** endpoint `/api/export/:type` memang mengembalikan CSV (`text/csv`); JSON muncul saat permintaan **gagal** (sesi kedaluwarsa / peran tak berhak / error server) karena respons error server berbentuk JSON dan tombol ekspor berupa tautan `<a download>` sehingga browser menyimpan JSON error itu sebagai berkas. **Perbaikan:** fungsi global `downloadExport(url, filename)` — fetch, periksa status & content-type; sukses → unduh blob sebagai `.csv`; gagal → **pesan error di layar** (toast berisi pesan server), bukan berkas JSON. Diterapkan di halaman Pusat Ekspor Data dan 10 tautan ekspor sejenis lainnya.

79. **Tes.** Ekspor dengan sesi tak berhak → toast berisi pesan server (bukan file JSON); ekspor valid → tetap CSV. Regresi penuh LULUS.

## AD. Logo Final "Kincir X" (19 Okt 2026)

80. **Logo tiga-figur yang sempat dititipkan DITOLAK user ("jelek") dan tidak pernah dipasang** — seluruh referensinya di-revert sebelum paket final. Logo final yang ditetapkan: **"Kincir X"** — empat kelopak daun identik hasil rotasi presisi (navy #29246C, biru #0171BF, teal #009487, koral #F15B4B) berputar membentuk huruf X putih yang dipertegas di tengah, di atas latar putih. Aset resmi: `~/workspace/serahr/logo/final/` (`xerah-mark.png` master 1600px + `xerah-logo-1024/512/192/64.png`).

81. **Permukaan yang diganti** (sweep penuh; 0 referensi logo lama tersisa di kode): (1) sidebar web — PNG 64 di atas tile putih rounded (permukaan gelap); (2) halaman login web — PNG 512 di atas tile putih rounded + shadow; (3) favicon web → `xerah-logo-64.png` (termasuk menghapus favicon SVG data-URI duplikat yang menimpa favicon baru); (4) template cetak slip gaji — lockup mark 64 + teks "Xera HR"; (5) login & layar ganti sandi mobile — PNG 192 di atas tile putih rounded (menggantikan kotak gradien amber generik); (6) favicon mobile → `icons/xerah-logo-192.png`; (7) `theme-color` web-mobile & PWA `#29246C` (navy brand); (8) `manifest.json` icons → 192 & 512 PNG dengan `purpose: "any maskable"`. **Tidak diganti:** file SVG lama dibiarkan tak-terreferensi (tidak dihapus dari paket); string "xerahrs.com" di data contoh adalah DATA PRISTINE (tidak disentuh); teks "XeraHR" adalah nama produk resmi dan tetap dipakai.

## AE. Ide Tambahan D1/D2/D3 (19 Okt 2026)

82. **D1 — Notifikasi dokumen akan kedaluwarsa.** `checkDocumentExpiries()` memindai `documents` yang `expiryDate`-nya ≤30 hari ke depan; mengirim notifikasi in-app ke HR/SUPERADMIN + pemilik dokumen; penanda `expiryNotifiedFor` di dokumen mencegah spam harian (sekali per dokumen per periode kedaluwarsa). Berjalan 15 detik setelah server start + sekali sehari; pemicu manual `POST /api/documents/check-expiry` (HR/SUPERADMIN).

83. **D2 — Kartu momen personal.** Endpoint `GET /api/moments` (semua peran login; hanya nama + avatar, tanpa data sensitif) mengembalikan ulang tahun & anniversary masa kerja **hari ini** dari `birthDate`/`joinDate`. Dashboard web: kartu "Momen Personal Hari Ini"; Beranda mobile: kartu yang sama. Teks hangat singkat, tanpa aksi wajib.

84. **D3 — Slip gaji karyawan.** Endpoint `GET /api/payroll/slip/:employeeId` (HR/FINANCE/SUPERADMIN; periode `PUBLISHED` saja; tercatat di `data_exports`) + endpoint lama `GET /api/payroll/my-slip` (milik sendiri). Web: menu baru **"Slip Gaji Saya"** (semua peran) — halaman cetak rapi siap print dengan lockup brand + pilihan periode. Mobile: sheet slip gaji sudah ada (`openPayslip`). Rumus tidak diubah. **Tes:** karyawan mendapat 403 saat membuka slip orang lain; HR bisa; tidak ada duplikasi notifikasi dokumen.


## AF. Ekspor Resmi BPJS & PPh 21 (20 Okt 2026) — Fitur #1 dari daftar persetujuan user

85. **Modul baru `backend/exports_official.js`** menghasilkan empat berkas CSV dari record payroll yang SUDAH DIPUBLIKASIKAN (periode tanpa publikasi → 400; ekspor dari draft dilarang agar angka laporan negara selalu sama dengan slip karyawan): (1) **SIPP Upload Upah BPJS TK** (KPJ, NIK KTP, nama, tanggal lahir, upah pokok, tunjangan tetap, total upah dilaporkan); (2) **Rekap Iuran BPJS TK** per program (JKK/JKM/JHT/JP bagian perusahaan + karyawan, baris TOTAL); (3) **E-Dabu BPJS Kesehatan** (Nomor KA, NIK, gaji dilaporkan, iuran perusahaan 4% + karyawan 1%); (4) **BPMP PPh 21 Coretax** (layout converter bulanan pegawai tetap: NPWP/NIK, kode objek 21-100-01, penghasilan bruto, tarif TER, PPh dipotong, status PTKP, kategori TER, tanggal pemotongan akhir bulan). Iuran perusahaan dihitung di modul ekspor: JKK mengikuti kelas risiko (bawaan 0,54%; dapat diatur via dokumen settings `payroll-config` field `jkkRate`), JKM 0,30%, JHT 3,7%, JP 2% terplafon Rp10.042.300, Kesehatan 4% terplafon Rp12.000.000 — plafon selaras `payroll_calc.js`.

86. **Endpoint & UI.** `GET /api/payroll/exports/validate?period=` (kelengkapan data: NIK KTP 16 digit, NPWP, nomor BPJS TK/Kesehatan bukan nol, tanggal lahir) + `GET /api/payroll/exports/:kind?period=` (unduhan CSV, tercatat audit `EXPORT_OFFICIAL`); peran HR/FINANCE/SUPERADMIN, EMPLOYEE 403, jenis tak dikenal 404. Web: kartu **"Ekspor Resmi — BPJS & PPh 21"** di halaman Payroll (tombol 4 berkas + "Cek Kelengkapan Data" yang menampilkan daftar kekurangan per karyawan).

87. **Tes.** Suite baru `tests/exports-official-test.mjs` (44 assertion, masuk ritual v3): siklus resmi DRAFT→IN_REVIEW→APPROVED→publish lalu ekspor; rekonsiliasi total upah SIPP == jumlah payroll (Rp154.500.000 pada data uji), bruto & PPh BPMP == item payroll, iuran E-Dabu == payroll; validasi menangkap data contoh tak lengkap (akun superadmin tanpa nomor BPJS). Suite API lain (security-smoke, verify-fixes, slice-tests) tetap hijau. Suite berbasis browser (ui-flow, mobile-flow, feature-flow, button-audit) gagal "fetch failed" pada sesi VM ini — TERBUKTI pra-ada: kode pristine pra-perubahan gagal identik; bukan regresi fitur ini.

88. **Catatan kejujuran format.** Susunan kolom mengikuti struktur field template SIPP/E-Dabu dan converter BPMP yang berlaku; validasi final terhadap template resmi terbaru yang diunduh dari SIPP/Coretax tetap disarankan pada pemakaian pertama. Seluruh pemetaan kolom terpusat di satu file (`exports_official.js`) sehingga penyesuaian cukup di satu tempat.


## AG. Slip Gaji PDF Massal + Kirim Notifikasi Slip (20 Okt 2026) — Fitur #2

89. **Slip massal satu berkas.** `GET /api/payroll/payslips/print?period=` (HR/FINANCE/SUPERADMIN) menghasilkan satu dokumen HTML berisi slip semua karyawan pada periode TERPUBLIKASI — satu slip per halaman A4 (`page-break-after`), lengkap dengan identitas, rincian pendapatan (hanya komponen > 0 yang ditampilkan), potongan, dan THP; tombol di dalam dokumen memicu cetak/simpan PDF peramban. Periode belum terbit → 400. Setiap pembuatan tercatat audit `PRINT_PAYSLIPS_BULK`.

90. **Kirim notifikasi slip.** `POST /api/payroll/payslips/notify {period}` memasukkan ke outbox (pola sama dengan pengumuman) satu email + satu WhatsApp per karyawan berisi pemberitahuan terbitnya slip + THP milik karyawan itu sendiri (slip lengkap tetap di aplikasi, menu Slip Gaji Saya). **Idempoten**: karyawan yang sudah punya entri slip berstatus PENDING/SENT/NOT_CONFIGURED untuk periode itu dilewati dan dihitung `alreadyQueued` (kirim ulang kanal yang gagal memakai tombol Kirim Ulang di outbox); status kirim selalu jujur dari dispatcher (SENT/FAILED/NOT_CONFIGURED — tidak pernah pura-pura terkirim; bila SMTP/gateway WA belum diatur di menu Notifikasi, statusnya NOT_CONFIGURED). UI: dua tombol baru di kartu Ekspor Resmi halaman Payroll ("Unduh Semua Slip Gaji (PDF)" dan "Kirim Notifikasi Slip ke Karyawan") + ringkasan hasil di panel yang sama.

91. **Tes.** Suite `tests/payslips-bulk-test.mjs` (34 assertion, masuk ritual v3): dokumen berisi tepat 7 slip untuk 7 karyawan data uji, nama & THP terformat cocok dengan payroll, 400/403 pada kasus negatif; notifikasi pertama membentuk 7 email + 6 WA (1 karyawan tanpa nomor WA valid), entri outbox cocok jumlahnya, klik kedua tidak menggandakan. Batasan yang disadari: pengirim SMTP bawaan belum mendukung lampiran, jadi PDF tidak dilampirkan ke email — karyawan mengunduh slipnya sendiri dari aplikasi; ini dinyatakan apa adanya di UI dan laporan rilis.

## AH. Lembur Otomatis ke Payroll (20 Okt 2026) — Fitur #3
92. Pengajuan lembur kini terstruktur: formulir web menampilkan field Tanggal & Durasi Lembur khusus tipe OVERTIME (nominal manual disembunyikan untuk lembur); POST /api/requests menerima overtimeDate+overtimeHours — bila salah satu dikirim, keduanya wajib lengkap & valid (tanggal YYYY-MM-DD, durasi >0 s.d. 24 jam), bila keduanya kosong diterima sebagai format lama (kompatibilitas klien lama). approval_engine.createRequest meneruskan kedua field (sebelumnya terbuang karena daftar parameter tetap — akar kegagalan uji pertama). Tanggal lembur juga disimpan sebagai startDate/endDate pengajuan.
93. computeEmployeePayrollRecord: pengajuan OVERTIME berstatus APPROVED + terstruktur pada periode dijumlahkan; klasifikasi hari libur = Minggu, Sabtu (pola 5 hari), atau tanggal di koleksi holidays; pola hari kerja dibaca dari settings 'payroll-config' field workDaysPerWeek (bawaan 6). Upah dihitung payrollCalc.overtimePay() (Kepmenakertrans 102/2004) dengan wageBase = gaji pokok + tunjangan jabatan. Item payroll membawa overtimeDetail (jam hari kerja/libur, rincian Rp, requestCount, legacySkipped = pengajuan lama disetujui tanpa rincian jam pada periode itu), overtimeManual, overtimeSource (AUTO/MANUAL/NONE). Penyesuaian manual HR > 0 menimpa; 0/kosong = otomatis.
94. Modal koreksi payroll: kolom lembur kini "Upah Lembur Manual (0 = pakai hitungan otomatis)", terisi awal dari overtimeManual saja (mencegah hasil otomatis membeku jadi manual saat HR menyimpan koreksi lain) + baris info rincian otomatis di bawahnya.
95. Suite tests/overtime-auto-test.mjs LULUS penuh (validasi 4 kasus tolak; alur Atasan→HR; Senin 3 jam + Minggu 8 jam cocok persis dengan rumus payroll_calc; 17 Agu terklasifikasi hari libur; override manual 123456 lalu dinolkan kembali ke AUTO). Ritual: 6 suite API hijau; 4 suite browser gagal "fetch failed" pra-ada (terbukti di kode pristine). Perbaikan ritual: blok payslips-bulk di run-ritual-v3.sh kehilangan kill_server sejak fitur #2 — server yatim mencemari lari berikutnya; sudah ditambah + blok overtime-auto.

## AI. Pengingat Kontrak & Masa Probation (20 Okt 2026) — Fitur #4
96. Field baru karyawan: contractEndDate & probationEndDate (tanggal YYYY-MM-DD, boleh kosong) — masuk daftar field PUT /api/employees/:id dan formulir edit karyawan web (dengan keterangan ambang pengingatnya).
97. computeContractAlerts(): daftar siaran untuk dashboard — kontrak <= 60 hari, probation <= 30 hari, termasuk yang sudah lewat; terurut daysLeft menaik. Endpoint GET /api/hr/contract-alerts (HR/SUPERADMIN; peran lain 403).
98. checkContractReminders(): notifikasi kontrak <= 30 hari ke HR/SUPERADMIN + karyawan bersangkutan; probation <= 14 hari ke HR/SUPERADMIN + atasan langsung (supervisorId). Anti-spam memakai penanda contractNotifiedFor/probationNotifiedFor di record karyawan (sekali per tanggal; mengganti tanggal mengaktifkan pengingat baru) — pola yang sama dengan expiryNotifiedFor dokumen. Dijalankan saat start server (+15 dtk), harian, dan manual via POST /api/hr/contract-alerts/check.
99. Dashboard web: kartu "Pengingat Kontrak & Probation" (khusus HR/SUPERADMIN, maks 8 baris + hitungan sisanya) di atas widget presensi; data dimuat di loadData (caRes).
100. Suite tests/contract-alerts-test.mjs LULUS penuh (tanggal dihitung dari kalender Asia/Jakarta agar deterministik; cakupan: simpan field, isi & urutan daftar, 403 peran lain, distribusi notifikasi per jenis, anti-duplikasi, reaktivasi saat tanggal diganti). Ritual: 7 suite API hijau; 4 suite browser tetap gagal pra-ada.

## AJ. Arsip Dokumen Digital Karyawan (20 Okt 2026) — Fitur #5
101. POST /api/documents kini menerima berkas sungguhan (file {name, dataUrl}, divalidasi seperti lampiran pengajuan, maks ~2 MB) disimpan sebagai fileName/fileData/fileSize. GET /api/documents mengembalikan versi publik (fileData dibuang, hasFile ditambahkan) — pola publicDocument meniru publicRequest.
102. Unduh berkas: GET /api/documents/:id/file — hanya pemilik dokumen atau HR/SUPERADMIN (atasan & FINANCE ditolak 403, teruji); header unduhan aman sama seperti lampiran pengajuan (CSP sandbox, nosniff).
103. Kelengkapan arsip: 8 kategori wajib (KTP, KK, Ijazah, Transkrip, NPWP, BPJS TK, BPJS Kesehatan, Kontrak Kerja) dengan pemetaan toleran terhadap nama kategori lama (mis. "KTP / Identitas", "BPJS Ketenagakerjaan", "Kartu Keluarga"). GET /api/hr/document-completeness (HR/SUPERADMIN) per karyawan aktif: present/missing/percent, terurut paling tidak lengkap dulu.
104. Web: pilihan kategori formulir dokumen diselaraskan ke daftar standar + input berkas; tombol "Unduh Berkas" pada baris dokumen berberkas; kartu "Kelengkapan Arsip Karyawan" di Document Center (bilah progres + daftar kekurangan, 10 terendah) untuk HR/SUPERADMIN; state.docCompleteness dimuat di loadData (dcRes).
105. Suite tests/document-archive-test.mjs LULUS penuh (unggah + metadata tanpa kebocoran isi, tolak >2 MB, 403 peran, unduh pemilik/HR vs tolak SPV/FINANCE, 404 tanpa berkas, kelengkapan 25% -> 100%, alias kategori). Ritual: 8 suite API hijau; 4 suite browser tetap gagal pra-ada.

## AK. Dashboard Analitik HR (20 Okt 2026) — Fitur #6
106. Endpoint GET /api/hr/analytics (MANAGER/HR/FINANCE/SUPERADMIN; EMPLOYEE & SPV 403): headcount aktif + rincian per departemen/status/gender; masa kerja (rata-rata + keranjang <1/1–3/3–5/>5 thn); kehadiran bulan berjalan (check-in, hari kerja berjalan, persen terhadap kapasitas); tren 6 bulan (check-in, hari cuti/izin disetujui, headcount akhir bulan berbasis joinDate disesuaikan offboarding); cuti bulan berjalan per keperluan; tren payroll terpublikasi (maks 6 periode: bruto/potongan/THP); corong rekrutmen per tahap; tindak lanjut (kontrak <=30 hari, probation <=14 hari, arsip belum lengkap — memakai ulang computeContractAlerts & computeDocumentCompleteness).
107. Web: menu baru "Analitik HR" + renderAnalyticsView (kartu KPI, bilah departemen & corong rekrutmen, tabel tren 6 bulan, tren THP, kartu tindak lanjut). Data dimuat di loadData (anlRes) untuk peran yang berhak.
108. Headcount historis bersifat rekonstruksi dari joinDate (dinyatakan apa adanya di kode & uji) — bukan log peristiwa; cukup untuk tren pertumbuhan.
109. Suite tests/analytics-test.mjs LULUS penuh dengan assertion dinamis terhadap endpoint pembanding (headcount = /api/employees aktif; check-in = /api/attendance bulan berjalan; konsistensi penjumlahan semua rincian; hak akses 4 peran). Ritual: 9 suite API hijau; 4 suite browser tetap gagal pra-ada.

## AL. Jurnal Gaji Otomatis + Ekspor Akuntansi (20 Okt 2026) — Fitur #7
110. Modul baru backend/payroll_journal.js: jurnal umum dua kolom dari payroll TERPUBLIKASI — Dr Beban Gaji & Tunjangan (bruto − potongan alfa/lainnya, dinetokan), Dr Beban Iuran BPJS Perusahaan, Cr Utang Gaji (THP), Cr Utang PPh 21, Cr Utang BPJS TK (karyawan + perusahaan), Cr Utang BPJS Kesehatan (karyawan + perusahaan). Balance dijamin identitas item payroll (bruto − totalPotongan = THP) dan diverifikasi uji terhadap recomputasi independen.
111. Iuran perusahaan memakai employerShares() ekspor resmi yang sama (basis gaji pokok, JKK dari settings) — angka jurnal selalu konsisten dengan Rekap Iuran BPJS. Kode/nama akun bawaan (5101/5102/2101–2104) dapat diganti via settings 'payroll-config' field journalAccounts.
112. Endpoint: GET /api/payroll/journal?period= (JSON + komponen rincian) & GET /api/payroll/journal/export?period= (CSV Tanggal;Nomor Bukti;Kode Akun;Nama Akun;Debit;Kredit;Keterangan + baris TOTAL berstatus Balance; tercatat audit EXPORT_JOURNAL). Peran HR/FINANCE/SUPERADMIN; periode belum terbit -> 400.
113. Web: tombol "Lihat Jurnal Gaji" (modal tabel debit/kredit + status BALANCE) & "Unduh Jurnal (CSV Akuntansi)" di kartu Ekspor Resmi payroll.
114. Suite tests/payroll-journal-test.mjs LULUS penuh. Ritual: 10 suite API hijau; 4 suite browser tetap gagal pra-ada.

## AM. Mode Offline Absensi Mobile + Sinkronisasi (20 Okt 2026) — Fitur #8
115. Server: POST /api/attendance/sync menerima batch maks 50 entri {clientId, type, capturedAt, koordinat, lokasi, foto}. Waktu yang dicatat adalah waktu tangkap perangkat (dikonversi ke Asia/Jakarta via jakartaParts), BUKAN waktu server. Penolakan per entri: tanpa clientId, jenis tak dikenal, capturedAt tidak valid/di masa depan (>10 mnt)/lebih dari 31 hari, IN ganda pada tanggal sama, OUT tanpa IN atau setelah OUT. Penolakan satu entri tidak menggagalkan batch.
116. Idempotensi: clientId disimpan per peristiwa (inSyncClientId/outSyncClientId — terpisah agar sinkron OUT tidak menimpa jejak IN; bug ini tertangkap uji pertama). Sinkron ulang batch yang sama -> semua DUPLICATE, tanpa record ganda.
117. Kejujuran data: record hasil sinkron ditandai source/outSource='OFFLINE_SYNC' + capturedAt/syncedAt (dan outCapturedAt/outSyncedAt); geofence dinilai dengan evaluateGeofence yang sama; tanpa koordinat = UNVERIFIED. Kepemilikan selalu dari token (karyawan tidak bisa menyinkronkan milik orang lain).
118. Mobile (android-web): api() kini menandai networkError; submitMobileClock & doClock mengantrekan presensi ke localStorage (xerahrs_m_clock_queue) saat jaringan gagal, dengan pesan jujur ke pengguna. syncOfflineClock() berjalan saat app dibuka (renderHome), saat event 'online', dan setelah clock online berhasil; entri SYNCED/DUPLICATE/REJECTED dibersihkan dari antrean (REJECTED dilaporkan alasannya). Chip "N presensi offline menunggu sinkron" tampil di beranda selama antrean ada.
119. Suite tests/offline-sync-test.mjs LULUS penuh (waktu WIB asli, idempotensi, 6 kasus penolakan, batas batch, kepemilikan token). Ritual: 11 suite API hijau; 4 suite browser tetap gagal pra-ada.

## AN. Ekspor XML Coretax BPMP Langsung (20 Okt 2026) — Fitur #9
120. buildBpmpXml() di exports_official.js: XML BuktiPotongBulananPegawaiTetap dari baris payroll terpublikasi yang sama persis dengan CSV BPMP (NPWP/NIK penerima, kode objek 21-100-01, bruto, tarif TER, PPh dipotong, status PTKP, kategori TER, tanggal pemotongan akhir periode) + header NPWP pemotong, masa & tahun pajak. Elemen mengikuti konvensi template XML unggah massal Coretax DJP; pemetaan terpusat di satu fungsi. KEJUJURAN: validasi satu kali terhadap skema Coretax terbaru tetap disarankan pada pemakaian pertama (sama seperti catatan format fitur #1).
121. NPWP pemotong dari settings 'company-profile' field companyNpwp — belum diatur/ tidak valid -> XML ditolak dibuat dengan pesan jelas (tidak ada header setengah hati). Endpoint baru GET/PUT /api/settings/company-profile (HR/SUPERADMIN; NPWP divalidasi 15/16 digit, disimpan digit murni) — sekaligus memberi rumah resmi bagi companyName yang selama ini hanya dibaca slip gaji.
122. Endpoint GET /api/payroll/exports/bpmp-xml?period= (HR/FINANCE/SUPERADMIN; application/xml; audit EXPORT_OFFICIAL kind pph21-bpmp-xml) didaftarkan SEBELUM rute :kind agar tidak tertangkap sebagai jenis ekspor tak dikenal. CSV BPMP lama tetap jalan (uji regresi).
123. Web: tombol "Coretax — XML BPMP (unggah langsung)" + formulir mini Profil Perusahaan (nama + NPWP) di kartu Ekspor Resmi; state.companyProfile dimuat di loadData (cpRes).
124. Suite tests/coretax-xml-test.mjs LULUS penuh (gerbang NPWP, validasi profil, total bruto/PPh XML == payroll, tanggal pemotongan, 403/400, regresi CSV). Ritual: 12 suite API hijau; 4 suite browser tetap gagal pra-ada.

## AO. Polesan UI/UX Web + Android — Identitas Merek Kincir X (20 Okt 2026) — Item #10
125. Temuan utama: web & mobile selama ini memakai palet indigo generik (#4f46e5) yang tidak ada hubungannya dengan logo. Token :root kedua permukaan diselaraskan ke merek: --primary #0171BF, hover #015A96, light #E8F3FB, --secondary #009487 (web); mobile: --primary #0171BF, --primary-dark #29246C, --primary-container #E3F0FA.
126. Web (blok aditif "XERA BRAND POLISH" di akhir style.css — menimpa lewat urutan, nol penghapusan aturan lama): tombol utama gradasi biru->navy; item menu aktif memakai warna merek + garis tepi kiri; kartu & kartu statistik terangkat halus saat hover; baris tabel menyorot biru muda; ring fokus :focus-visible; animasi fade overlay modal; scrollbar tipis bernada merek; dukungan prefers-reduced-motion. Aturan .nav-item.active lama yang mengeras indigo ditimpa blok ini.
127. Mobile: tombol Clock-In gradasi biru->teal & Clock-Out navy->biru (sebelumnya putih & merah muda generik) + bayangan merek; rasa tekan scale .97 pada tombol & navigasi; kartu berbayangan lembut.
128. Verifikasi: kurung CSS seimbang kedua file; JS mobile lolos parse; server uji menyajikan web 200 (blok polesan terbaca dari /css/style.css) & mobile 200 di /android/ (gradasi merek terbaca). Ritual penuh: 12 suite API + verify-fixes + security-smoke hijau; 4 suite browser tetap gagal pra-ada (lingkungan VM, terbukti identik di kode pristine) — pemeriksaan visual final tetap di laptop pengguna saat patch dipasang.

## AP. Checklist Onboarding Digital — PIC, Otorisasi, Aset (20 Okt 2026) — Fitur #11 (TERAKHIR)
129. ONBOARDING_TASK_DEFS kini membawa owner per tugas TANPA mengubah jumlah/label 7 tugas lama (suite verify-fixes mengunci 7 tugas — tugas ke-8 yang sempat ditambahkan DITARIK kembali demi kompatibilitas): dokumen=EMPLOYEE (karyawan baru), kontrak/akun/aset/bpjs=HR, buddy/orientasi=SUPERVISOR (atasan). Record lama tanpa owner dilengkapi saat dibaca (withOnboardingOwners dari defs).
130. PATCH /api/onboarding/:id/tasks/:key dibuka dari HR-only menjadi otorisasi per PIC: HR/SUPERADMIN semua tugas; karyawan hanya tugas EMPLOYEE miliknya; SPV/MANAGER hanya tugas SUPERVISOR untuk karyawan satu departemen atau bawahannya langsung (supervisorId). Penolakan menyebut PIC yang benar. Uji matriks 403 lengkap.
131. Penugasan aset terhubung: menandai tugas 'aset' selesai sambil memilih aset AVAILABLE (assetIds) -> aset menjadi IN_USE atas nama karyawan baru (assignedToId/Name/Date) dalam satu aksi; web menampilkan pemilih aset di modal checklist. Melepas centang TIDAK melepas aset otomatis (pengembalian diatur modul Aset/offboarding) — disengaja agar tidak ada pelepasan tak sengaja.
132. Pembuatan manual: POST /api/onboarding (HR/SUPERADMIN) untuk karyawan di luar alur konversi HIRED (409 bila sudah punya) + kartu "Buat Checklist Manual" di halaman Onboarding web. GET /api/onboarding/mine untuk karyawan; kartu "Onboarding Saya" di beranda mobile: progress bar + tugas — tugas milik karyawan bisa dicentang langsung dari HP, tugas PIC lain tampil berlabel. Tuntas 100% -> completedAt tercatat + notifikasi selamat ke karyawan.
133. Suite tests/onboarding-checklist-test.mjs LULUS penuh (pembuatan, matriks otorisasi, aset, progress). Ritual akhir antrean: 13 suite API hijau (security-smoke, verify-fixes, slice-tests + 10 suite fitur); 4 suite browser tetap gagal pra-ada (lingkungan VM).
134. ADDENDUM pasca-QC visual (21 Okt 2026 dini hari, dari sesi foto aplikasi atas permintaan user): menu "Analitik HR" ternyata TIDAK terdaftar di grup sidebar "Reports & Export" (items hanya ['reports','export']) sehingga halaman analitik tidak terjangkau dari menu — diperbaiki menjadi ['reports','analytics','export'] di frontend/js/app.js.
135. Gradasi kartu jam mobile (.clock-card) masih indigo warisan (#4f46e5) — diganti navy->biru merek; sisa aksen indigo lain di app.js & style.css (ubin ikon statistik, skor KPI, label seksi, lencana tahap, gradasi ikon 38px) disapu bersih ke palet merek — kini 0 kemunculan #4f46e5 di ketiga permukaan.
136. Dua tombol "Ekspor CSV" (Payroll & Rekap Absensi) labelnya rusak menjadi teks literal 'class="btn btn-secondary btn-sm"' (bug lama pra-fitur, terlihat di foto QC) — label dipulihkan dengan ikon unduh + teks "Ekspor CSV". Kedua ZIP terakhir (Polesan UI & Onboarding Checklist) dibangun ulang berisi file final; ritual tetap 13 suite API hijau.

## AQ. GELOMBANG 20 IDE (21 Okt 2026 dini hari; perintah user via WhatsApp 01:12–01:13 WIB)
Permintaan: perbaiki profil web yang "tidak bisa dipencet", Analitik HR dimantapkan, sistem shift & rolling shift, + ide baru sampai 20, laporan besok pagi.
137. IDE 1 Profil anti-gagal: akar masalah TIDAK tereproduksi di kode kini (probe Chromium: kartu sidebar, 6 profil, 3 tab modal — semua terbuka tanpa error di 3 resolusi). Dugaan kuat: build lama yang terpasang di laptop user. Perkuatan permanen: findEmployeeForProfile() (fallback ke data /api/auth/me + normalisasi familyMembers) dipakai openEmployeeProfile & openEditEmployeeModal; kegagalan kini menampilkan toast, tidak diam.
138. IDE 2–3 Analitik Pro: renderAnalyticsView dibangun ulang — donat SVG (status, gender) + legenda %, grafik garis SVG (tren check-in, headcount, THP), corong rekrutmen bertingkat berwarna, chip delta KPI, tombol Laporan Eksekutif. Endpoint menambah blok turnover (keluar/masuk 12 bln + % + basis tertulis). Suite analytics-test diperluas (turnover) & hijau.
139. IDE 4–10 Rolling shift: koleksi shift_patterns (CRUD + validasi), POST /api/shift-patterns/:id/apply (maks 92 hari × 100 karyawan, idempoten/timpa), koleksi shift_swaps (ajukan karyawan → setujui atasan/HR, anti-ganda 409, jadwal tertukar + notifikasi), checkShiftReminders (H-1, anti-spam remindedFor, jalan saat start + harian + tombol manual), GET /api/shift-assignments/export (CSV), GET /api/attendance/summary-by-shift, tunjangan malam di computeEmployeePayrollRecord (hari = penugasan shift isNightShift + presensi masuk; tarif settings payroll-config.nightShiftRate, bawaan 0; baris "Tunjangan Shift Malam" di slip massal). UI Manajemen Shift: seksi Pola + Terapkan + Kalender bulan + Tukar. Suite shift-rolling-test 21 assertion hijau; tunjangan terverifikasi manual 2 hari × 25rb = Rp50.000 ke bruto.
140. IDE 11–13 Presensi: produk sebelumnya TIDAK pernah menghitung keterlambatan — aturan ditetapkan: terlambat = clock-in > mulai shift penugasan + 5 menit (lateMinutesFor dipakai konsisten di ringkasan shift, skor, koreksi). GET /api/hr/attendance-scores (skor = rasio hadir+izin − 2/terlambat, rumus tertulis di respons & UI), PATCH /api/attendance/:id/correction (HR, alasan wajib, riwayat before/after + audit; isLate dihitung ulang). UI: tombol Koreksi + lencana jumlah koreksi di Rekap, tabel Skor, kartu peringatan dashboard (≥3x). Suite attendance-score-test 15 assertion hijau.
141. IDE 14 Pengingat dokumen kedaluwarsa: SUDAH ADA dari gelombang sebelumnya (checkDocumentExpiries harian + anti-spam) — slot diganti Laporan Eksekutif Bulanan: GET /api/hr/executive-report (HTML cetak: SDM, kehadiran, payroll, tindak lanjut) + tombol di Analitik.
142. IDE 15 Digest HR: GET /api/hr/digest + POST /api/hr/digest/notify + checkWeeklyDigest (Senin, anti-spam per minggu via settings 'hr-digest'; jalan pada tick start/harian — bila server hidup Senin pagi, digest terkirim) + kartu Digest di dashboard HR.
143. IDE 16 Kartu ID: GET /api/employees/:id/id-card (HTML cetak 85,6×54 mm; diri sendiri/HR/MANAGER/SPV; pola garis = representasi kode, dinyatakan bukan barcode tersertifikasi) + tombol di modal profil.
144. IDE 17–20: GET /api/search + modal Ctrl+K (cakupan sadar-peran); tanda baca pengumuman (POST /api/announcements/:id/read, readCount/readByMe; HR melihat jangkauan); time-to-hire rata-rata di analitik (basis tertulis, dari kandidat HIRED); mode gelap web (blok [data-theme="dark"] aditif di style.css + tombol topbar + persistensi localStorage + inisialisasi di index.html; tingkat kerangka — panel berwarna tertanam tetap). Suite hr-extras-test 12 + search-extras-test 12 assertion hijau.
145. Ritual final gelombang: 17 suite API HIJAU (13 lama + shift-rolling, attendance-score, hr-extras, search-extras — keempatnya didaftarkan di run-ritual-v3.sh); 4 suite browser tetap gagal pra-ada (CDP 9223 mati di VM; 68x "fetch failed"). Audit statis: 125 handler onclick/onchange/oninput di app.js — 0 fungsi hilang. QC visual: foto 12–15 di ~/workspace/your_files/foto-xerah/ (Analitik Pro, Rekap+Koreksi, Kalender Shift pola 2-2-3, Mode Gelap). Catatan sesi foto: server foto memakai data salinan; login HR berhenti di layar wajib ganti sandi (mustChangePassword) — perilaku benar produk, bukan bug.
146. ADDENDUM pagi 21 Okt (dari foto direktori 50 karyawan): satu lagi label tombol rusak pola butir 136 ditemukan di header Direktori Karyawan (tombol ekspor CSV karyawan) — dipulihkan dengan ikon unduh + teks "Ekspor CSV". Sapuan grep '"> class=' di app.js kini 0.
147. SEED PERUSAHAAN BATU BARA (permintaan user 21 Okt 06:24): scripts/seed-coal-company.mjs menambah 43 karyawan (total 50) berstruktur tambang "PT Bara Energi Nusantara" — Executive, Produksi Tambang (10), Geologi & Perencanaan (7), Engineering & Maintenance (6), HSE (5), CPP (4), Logistik & Hauling (5), HR, Finance & Accounting, GA, IT; peran: MANAGER 6, SPV 8, FINANCE 3, HR 2, EMPLOYEE 30, SUPERADMIN 1 (termasuk 7 akun lama). supervisorId terpetakan penuh (rantai operator terverifikasi s/d Superadmin), gaji & status (PKWT/PKWTT/Probation) realistis tambang, email @baraenergi.co.id, sandi awal sama dengan akun contoh + mustChangePassword. Script idempoten (berbasis email) + membuat cadangan employees.json otomatis; mengisi profil perusahaan & 45 master jabatan. Terverifikasi di salinan uji: total 50 via API, login 5 peran baru, org chart 50 simpul, analitik per departemen. Paket: SeraHR-Seed-Batubara-50User-21Okt2026.zip + brief. Data kerja utama (SRC) TIDAK diubah agar ritual tetap memakai data benih kanonis.
148. KOREKSI butir 146: sapuan menyeluruh menemukan total 7 label tombol rusak sekeluarga (ekspor CSV di Direktori, Aset, Laporan, dan panel ekspor lain) — semuanya dipulihkan hari ini (1 direktori + 6 lain) di luar 2 yang diperbaiki di butir 136. Pola grep '> class="btn' kini 0 di app.js. ZIP Gelombang 20 Ide dibangun ulang memuat perbaikan ini.
149. PERBAIKAIAN FOTO PROFIL (permintaan user 21 Okt 06:55 "foto nya pada rusak semua"): akar masalah = semua avatar menunjuk URL eksternal (Unsplash/Pravatar) yang gagal dimuat. Solusi permanen 3 lapis: (a) scripts/fix-avatars.mjs mengganti avatar http(s) menjadi avatar inisial lokal data-URI SVG (huruf awal nama + warna palet merek deterministik) — terverifikasi 50/50 di salinan uji tambang; (b) seed batu bara kini langsung memakai avatar inisial; (c) jaring pengaman runtime di app.js web + android-web/index.html: listener error gambar (capture) menukar <img> avatar/foto yang gagal dimuat menjadi inisial berwarna, sehingga foto rusak tidak akan tampil lagi dari sumber mana pun. ZIP Gelombang 20 Ide dibangun ulang memuat app.js + android-web/index.html terbaru.

## 11 Nov 2026 - Motion dashboard (port beUI/Arc/Bencho)
- js/app.js: angka 4 kartu KPI dashboard count-up (pola beUI animated-number, port vanilla, 700ms easeOut, hormat prefers-reduced-motion); showToast spring + tumpukan maks 3 + klik untuk tutup; hook initDashboardMotion di renderApp (try/catch).
- css/style.css: blok "Motion ports" di akhir file: entrance xeraRise staggered kartu statistik, press scale 0.98 (Bencho), garis aksen teal item sidebar aktif (Arc), semua mati di reduced-motion.
- Backup asli: backups/manual-2026-11-11-motion/. Verifikasi: md5 cocok, node --check lolos, /api/health 200, file live memuat kode baru, logika count-up lolos uji harness Node (nilai akhir persis termasuk desimal). Cek visual dashboard di browser belum tuntas: pintu demo hanya via konsol enterDemoMode(), tidak ada tombol UI di build ini.

## 11 Nov 2026 - Motion ports diperluas ke semua menu (web HRIS + Android)
- Konteks: port motion beUI/Bencho/Arc yang semula hanya di dashboard kini berlaku di semua menu pada dua permukaan. Service worker diperiksa dulu: sw.js jaringan-dulu untuk semua file kode (JS/CSS/HTML), cache xerahrs-v5 hanya cadangan luring, jadi nama cache TIDAK perlu dinaikkan; android-web tidak punya service worker sendiri.
- Web HRIS (frontend/js/app.js): initDashboardMotion digeneralisasi. Fungsi baru xeraParseCountText (hanya menerima angka murni dengan akhiran % opsional; teks gabungan, mata uang, dan rasio seperti 5/15m ditolak agar teks aslinya tidak pernah ditulis ulang), xeraFormatCount, xeraCountUp (frame terakhir memulihkan teks asli persis, termasuk desimal), xeraScanCountUps (elemen .count-up[data-count-to] di mana pun, plus auto-deteksi .stats-grid .stat-value dan .stats-grid .stat-card strong yang berisi teks murni tanpa elemen anak), dan xeraEnsureMotionObserver (MutationObserver di #root agar menu yang kontennya dimuat asinkron sesudah placeholder ikut terhitung). prefers-reduced-motion menghentikan hitung naik sepenuhnya.
- Web HRIS (frontend/css/style.css): blok Motion ports diperluas. Entrance xeraRise kini untuk .main-content .card (stagger per posisi anak, batas 0.20 dtk) dan stats-grid sampai anak ke-6; fill mode diganti backwards supaya tidak ada transform yang tertinggal pada container sesudah animasi selesai. Tekan Bencho: .btn:active scale 0.97 dan .nav-item:active scale 0.98. Blok reduced-motion mematikan semuanya.
- Android (android-web/app.js): snack() kini melepas dan memasang lagi kelas .show sesudah reflow supaya animasi masuk snackbar terpicu ulang pada setiap pesan baru. Blok motion baru: xeraParseCountText/xeraFormatCount/xeraCountUp yang sama, initAndroidMotion (memindai .stat-box .num dan nilai .leave-stat-val, termasuk span angka di dalamnya yang diisi sesudah render), dan MutationObserver di document.body (childList + characterData) untuk render tab asinkron.
- Android (android-web/app.css): blok Motion ports baru. Keyframes xeraRiseM untuk anak langsung #tabContent (stagger sampai 0.25 dtk, spinner dikecualikan agar rotasinya tidak tertimpa), fadeIn untuk .screen.active, keyframes xeraSnackIn (spring) untuk .snackbar.show, dan blok prefers-reduced-motion yang mematikan ketiganya.
- Backup pra-ubah: backups/manual-2026-11-11-motion-all/ (app.js f8b6057d76724b02ea95250afeedac54, style.css 524f0b79a9eb6fee42e19d6fba61c9bc, android-app.js b15c41c279b2988fa133a6d939360ed3, android-app.css a22cb1a8c6804951d9a70683df24d5b1).
- MD5 sesudah deploy (lokal = VPS = live via curl, ketiganya sama): frontend/js/app.js ffaf6b239a26d9c908a979c1bca9e1ab; frontend/css/style.css 3631ed69d6494f09a355164a6783052a; android-web/app.js 89aa8459c1d284ea40639a172982cf39; android-web/app.css 566976b4ac54427ddbb4aa47cecc734e.
- Verifikasi: node --check lulus untuk kedua file JS di lokal dan di VPS; kurung CSS seimbang (style.css 446/446, android app.css 325/325); harness Node atas fungsi asli dari file hasil edit membuktikan nilai akhir hitung naik persis sama dengan teks asli untuk kasus integer (25, 0, 7), desimal (11.5, 11.25, 3.0), dan persen (75%, 12,5%, 100%), serta penolakan untuk 5/15m, Rp 1.000, 8 jam, 5/30 pada kedua permukaan; /api/health 200 ok:true; halaman /hris dan /android 200; file live memuat penanda baru (xeraScanCountUps, xeraEnsureMotionObserver, xeraRiseM, initAndroidMotion, aturan .main-content .card). Cek visual di browser TIDAK dilakukan: pintu demo dashboard hanya lewat konsol enterDemoMode(), sama seperti putaran sebelumnya.
