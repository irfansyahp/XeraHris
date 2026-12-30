// ============================================================================
// PSIKOTES ONLINE KANDIDAT — Xera HR v1
// ----------------------------------------------------------------------------
// BATAS KEJUJURAN (baca dulu): ini ALAT SCREENING dengan bank soal buatan
// sendiri yang mengikuti FORMAT tiap jenis tes (deret angka, pola bentuk,
// skala Likert, skenario kerja). BUKAN asesmen psikologis tersertifikasi
// dan TIDAK PERNAH mengklaim validitas lisensi instrumen resmi (MBTI/DISC
// resmi adalah produk berlisensi). Keputusan akhir selalu di tangan HR
// (tombol LANJUT / TIDAK LANJUT). Label "screening" ini wajib dipertahankan
// di teks mana pun yang menampilkan hasil ke pengguna.
//
// Arsitektur (mengikuti pola backend/portal.js):
// - Rute di bawah /api/portal/psikotes/* lolos dari requireAuth global
//   karena prefiks /api/portal/ (PUBLIC_PREFIXES di server.js). Karena itu
//   SETIAP rute di sini memasang auth-nya sendiri: HR (requireAuth +
//   requireRoles), token undangan (kandidat), atau sesi portal perusahaan.
// - Akun kandidat TIDAK ADA: otorisasi kandidat = token undangan acak.
// - Database ganda real/demo: rute HR memakai db routed (konteks sesi HR).
//   Rute kandidat TIDAK punya sesi sehingga resolver konteks mengembalikan
//   'real' — karena itu undangan dicari di KEDUA store (real + demo) dan
//   semua operasi lanjutan (soal, attempt, hasil) memakai store tempat
//   undangan itu ditemukan. Invarian yang dijaga: undangan dibuat HR dari
//   konteksnya sendiri, sehingga store undangan == store record kandidat.
// - Kunci jawaban + pemetaan dimensi TIDAK PERNAH dikirim ke klien kandidat.
//
// Koleksi baru (dibuat otomatis SeraDB saat pertama dipakai):
//   psikotes_questions   — bank soal (HR kelola; seed contoh bila kosong)
//   psikotes_invitations — undangan bertoken per kandidat
//   psikotes_attempts    — progres + jawaban + skor per modul per undangan
//
// Timer modul berwaktu: waktu mulai dicatat server saat start; batas
// ditegakkan server saat simpan/submit dengan toleransi 60 detik. Timer
// klien bukan anti-curang sempurna — limitasi yang dinyatakan, bukan
// disembunyikan.
// ============================================================================
const crypto = require('crypto');

const TIME_GRACE_SEC = 60; // toleransi keterlambatan submit modul berwaktu
const DEFAULT_EXPIRE_DAYS = 7;
const MAX_EXPIRE_DAYS = 30;
const LIKERT = ['Sangat tidak setuju', 'Tidak setuju', 'Netral', 'Setuju', 'Sangat setuju'];

// ---------------- konfigurasi modul ----------------
const MODULES = {
  KOGNITIF_VERBAL: { label: 'Verbal', group: 'Kognitif & Kecerdasan (IQ)', scoring: 'objective', timed: true, timeLimitSec: 300,
    intro: { instructions: ['Setiap soal menanyakan arti kata, lawan kata, atau hubungan antarkata.', 'Pilih satu jawaban yang paling tepat untuk setiap soal.', 'Kerjakan dengan tenang; tidak semua soal harus selesai, tetapi usahakan menjawab sebanyak mungkin dengan benar.'],
      example: { question: 'Sinonim (persamaan arti) kata MAJU adalah ...', choices: ['Mundur', 'Berkembang', 'Diam', 'Ragu'], answerIndex: 1, explanation: 'MAJU berarti bergerak ke depan atau berkembang, jadi jawaban contohnya adalah "Berkembang".' } } },
  KOGNITIF_NUMERIK: { label: 'Numerik & Logika Aritmatika', group: 'Kognitif & Kecerdasan (IQ)', scoring: 'objective', timed: true, timeLimitSec: 480,
    intro: { instructions: ['Soal berisi hitungan dasar dan pola deret angka.', 'Temukan pola atau hasil hitung yang benar, lalu pilih satu jawaban.', 'Anda boleh memakai coretan di kertas sendiri; kalkulator tidak diperlukan.'],
      example: { question: 'Deret angka: 2, 4, 8, 16, ... Angka berikutnya adalah ...', choices: ['20', '24', '32', '64'], answerIndex: 2, explanation: 'Setiap angka dikalikan 2 dari angka sebelumnya, jadi setelah 16 adalah 32.' } } },
  KOGNITIF_SPASIAL: { label: 'Penalaran Abstrak / Spasial', group: 'Kognitif & Kecerdasan (IQ)', scoring: 'objective', timed: true, timeLimitSec: 300,
    intro: { instructions: ['Soal berisi pola bentuk dan urutan gambar yang digambarkan dengan kata-kata.', 'Perhatikan pola perubahannya (bergantian, bertambah, berputar), lalu pilih kelanjutan yang tepat.'],
      example: { question: 'Pola bentuk: Segitiga, Kotak, Segitiga, Kotak, ... Bentuk berikutnya adalah ...', choices: ['Kotak', 'Lingkaran', 'Segitiga', 'Bintang'], answerIndex: 2, explanation: 'Polanya bergantian Segitiga lalu Kotak, jadi setelah Kotak kembali ke Segitiga.' } } },
  ARMY_ALPHA: { label: 'Army Alpha', group: 'Kognitif & Kecerdasan (IQ)', scoring: 'objective', timed: true, timeLimitSec: 300,
    intro: { instructions: ['Setiap soal adalah sebuah perintah singkat; lakukan persis seperti yang diperintahkan.', 'Baca perintah baik-baik sebelum menjawab, karena jebakannya ada pada ketelitian mengikuti perintah.'],
      example: { question: 'Pilih angka yang paling besar dari deretan ini: 4, 9, 6, 1', choices: ['4', '9', '6', '1'], answerIndex: 1, explanation: 'Perintahnya meminta angka paling besar, yaitu 9.' } } },
  KEPRIBADIAN_MBTI: { label: 'MBTI (profil)', group: 'Kepribadian & Gaya Kerja', scoring: 'dimension', timed: true, timeLimitSec: 300, dimensions: ['E', 'I', 'S', 'N', 'T', 'F', 'J', 'P'], pairs: [['E', 'I'], ['S', 'N'], ['T', 'F'], ['J', 'P']],
    intro: { instructions: ['Modul ini memetakan kecenderungan kepribadian dan gaya kerja Anda.', 'Tidak ada jawaban benar atau salah; pilih yang paling menggambarkan diri Anda sehari-hari, bukan yang menurut Anda ideal.', 'Jawablah spontan dan jujur.'],
      example: { question: 'Saat bekerja dalam tim, saya lebih suka ...', choices: ['Mengambil peran memimpin', 'Mendukung dari belakang', 'Bergantung situasi', 'Bekerja sendiri'], answerIndex: null, explanation: 'Untuk modul kepribadian tidak ada jawaban yang benar; semua pilihan sah selama sesuai dengan diri Anda.' } } },
  KEPRIBADIAN_DISC: { label: 'DISC (profil)', group: 'Kepribadian & Gaya Kerja', scoring: 'dimension', timed: true, timeLimitSec: 300, dimensions: ['D', 'I', 'S', 'C'],
    intro: { instructions: ['Modul ini memetakan gaya perilaku Anda di tempat kerja.', 'Tidak ada jawaban benar atau salah; pilih pernyataan yang paling menggambarkan diri Anda.', 'Jawablah spontan dan jujur.'],
      example: { question: 'Pilih pernyataan yang paling menggambarkan diri Anda:', choices: ['Saya suka tantangan', 'Saya suka bersosialisasi', 'Saya suka kestabilan', 'Saya suka ketelitian'], answerIndex: null, explanation: 'Tidak ada pilihan yang benar atau salah; pilih yang paling dekat dengan kebiasaan Anda.' } } },
  KEPRIBADIAN_EPPS: { label: 'EPPS (profil)', group: 'Kepribadian & Gaya Kerja', scoring: 'dimension', timed: true, timeLimitSec: 240, dimensions: ['ACH', 'AFF', 'AUT', 'DOM', 'ORD', 'EXH'],
    intro: { instructions: ['Setiap soal berisi dua pernyataan; pilih satu yang paling sesuai dengan diri Anda.', 'Walau keduanya terasa cocok atau tidak cocok, tetap pilih salah satu yang paling dekat.', 'Tidak ada jawaban benar atau salah.'],
      example: { question: 'Pilih satu pernyataan yang paling sesuai dengan diri Anda:', choices: ['Saya suka menyelesaikan tugas sampai tuntas', 'Saya suka bertemu orang baru'], answerIndex: null, explanation: 'Pilih salah satu saja, yang paling menggambarkan kecenderungan Anda.' } } },
  KEPRIBADIAN_BIGFIVE: { label: 'Big Five (profil)', group: 'Kepribadian & Gaya Kerja', scoring: 'dimension', timed: true, timeLimitSec: 240, dimensions: ['O', 'C', 'E', 'A', 'N'],
    intro: { instructions: ['Setiap soal adalah sebuah pernyataan tentang diri Anda.', 'Pilih tingkat persetujuan yang paling sesuai, dari sangat tidak setuju sampai sangat setuju.', 'Tidak ada jawaban benar atau salah; jawablah sejujur-jujurnya.'],
      example: { question: 'Pernyataan: "Saya mudah bergaul dengan orang baru." Jawaban Anda:', choices: ['Sangat tidak setuju', 'Tidak setuju', 'Netral', 'Setuju', 'Sangat setuju'], answerIndex: null, explanation: 'Pilih tingkat persetujuan yang paling menggambarkan diri Anda.' } } },
  KRAEPELIN: { label: 'Koran / Pauli / Kraepelin', group: 'Ketahanan & Sikap Kerja', scoring: 'kraepelin', timed: true, timeLimitSec: 600,
    intro: { instructions: ['Setiap soal meminta Anda menjumlahkan dua angka yang bersebelahan, secepat dan seteliti mungkin.', 'Kecepatan dan ketetapan ritme kerja Anda yang dinilai pada modul ini.', 'Bila waktu habis, jawaban yang sudah tersimpan dinilai otomatis.'],
      example: { question: 'Jumlahkan dua angka bersebelahan ini: 7 + 8 = ...', choices: ['13', '15', '5', '78'], answerIndex: 1, explanation: '7 + 8 = 15. Pada tes sebenarnya Anda mengerjakan deretan penjumlahan seperti ini terus-menerus sampai waktu habis.' } } },
  SJT: { label: 'Situational Judgment Test (SJT)', group: 'Ketahanan & Sikap Kerja', scoring: 'objective', timed: true, timeLimitSec: 300,
    intro: { instructions: ['Setiap soal adalah situasi yang mungkin terjadi di tempat kerja.', 'Pilih tindakan yang menurut Anda paling tepat dan profesional untuk situasi tersebut.'],
      example: { question: 'Anda melihat rekan kerja melakukan kesalahan yang bisa merugikan tim. Tindakan paling tepat adalah ...', choices: ['Diam saja', 'Menegurnya di depan umum', 'Mengingatkannya secara pribadi dan sopan', 'Langsung melaporkannya tanpa bicara dulu dengannya'], answerIndex: 2, explanation: 'Mengingatkan secara pribadi dan sopan menyelesaikan masalah tanpa mempermalukan rekan kerja.' } } },
  INTEGRITAS: { label: 'Integritas & Etika Kerja', group: 'Ketahanan & Sikap Kerja', scoring: 'objective', timed: true, timeLimitSec: 240,
    intro: { instructions: ['Soal berisi situasi sehari-hari yang berkaitan dengan kejujuran dan etika kerja.', 'Pilih tindakan yang paling benar menurut aturan dan etika, bukan yang paling mudah.'],
      example: { question: 'Anda menemukan dompet milik tamu di area kantor. Tindakan Anda adalah ...', choices: ['Menyimpannya untuk diri sendiri', 'Menyerahkannya ke keamanan atau HR', 'Membukanya dan mengambil isinya', 'Membiarkannya saja'], answerIndex: 1, explanation: 'Barang temuan wajib diserahkan ke pihak yang berwenang di kantor, yaitu keamanan atau HR.' } } }
};
const MODULE_KEYS = Object.keys(MODULES);

// ---------------- bank soal contoh (buatan sendiri, screening saja) ----------------
// Soal Likert memakai pemetaan: dimensions: [{dimension, weights}] dengan
// weights sejajar choices (setuju menambah skor dimensi bila bobot positif).
function likertItem(module, question, dimension, reverse = false) {
  const w = reverse ? [2, 1, 0, -1, -2] : [-2, -1, 0, 1, 2];
  return { module, question, choices: LIKERT, answerKey: null, dimensions: [{ dimension, weights: w }] };
}
function objItem(module, question, choices, answerKey) {
  return { module, question, choices, answerKey, dimensions: [] };
}
const SEED_QUESTIONS = [
  // --- KOGNITIF_VERBAL ---
  objItem('KOGNITIF_VERBAL', 'Sinonim kata "AKURAT" adalah...', ['Tepat', 'Cepat', 'Kuat', 'Luas'], 0),
  objItem('KOGNITIF_VERBAL', 'Antonim kata "SEMENTARA" adalah...', ['Tetap', 'Sebentar', 'Singkat', 'Lekas'], 0),
  objItem('KOGNITIF_VERBAL', 'BUKU : MEMBACA = PENSIL : ...', ['Menulis', 'Menggambar', 'Menghapus', 'Mengukur'], 0),
  objItem('KOGNITIF_VERBAL', 'Jika semua manajer adalah pemimpin dan Andi adalah manajer, maka...', ['Andi adalah pemimpin', 'Andi belum tentu pemimpin', 'Semua pemimpin adalah manajer', 'Andi bukan manajer'], 0),
  objItem('KOGNITIF_VERBAL', 'Sinonim kata "EFISIEN" adalah...', ['Hemat', 'Mahal', 'Lambat', 'Rumit'], 0),
  // --- KOGNITIF_NUMERIK ---
  objItem('KOGNITIF_NUMERIK', 'Deret: 2, 6, 12, 20, ... Angka berikutnya adalah...', ['30', '28', '26', '24'], 0),
  objItem('KOGNITIF_NUMERIK', 'Deret: 3, 9, 27, 81, ... Angka berikutnya adalah...', ['243', '162', '135', '108'], 0),
  objItem('KOGNITIF_NUMERIK', '15% dari 240 adalah...', ['36', '32', '40', '30'], 0),
  objItem('KOGNITIF_NUMERIK', 'Deret: 5, 10, 8, 16, 14, ... Angka berikutnya adalah...', ['28', '24', '20', '18'], 0),
  objItem('KOGNITIF_NUMERIK', 'Jika 4 pekerja menyelesaikan pekerjaan dalam 12 hari, berapa hari yang dibutuhkan 6 pekerja (kecepatan sama)?', ['8', '9', '10', '6'], 0),
  // --- KOGNITIF_SPASIAL ---
  objItem('KOGNITIF_SPASIAL', 'Pola: lingkaran, segitiga, lingkaran, segitiga, lingkaran, ... Bentuk berikutnya adalah...', ['Lingkaran', 'Segitiga', 'Kotak', 'Bintang'], 1),
  objItem('KOGNITIF_SPASIAL', 'Pola: segitiga, segitiga, bulat, segitiga, segitiga, bulat, segitiga, ... Bentuk berikutnya adalah...', ['Segitiga', 'Bulat', 'Kotak', 'Bintang'], 0),
  objItem('KOGNITIF_SPASIAL', 'Urutan bentuk: kotak, lingkaran, segitiga, kotak, lingkaran, ... Bentuk berikutnya adalah...', ['Segitiga', 'Kotak', 'Lingkaran', 'Bintang'], 0),
  objItem('KOGNITIF_SPASIAL', 'Bentuk yang paling berbeda dari yang lain adalah...', ['Persegi', 'Persegi panjang', 'Lingkaran', 'Segitiga'], 2),
  objItem('KOGNITIF_SPASIAL', 'Huruf E diputar 90 derajat searah jarum jam. Kaki-kaki huruf akan menghadap ke...', ['Bawah', 'Atas', 'Kiri', 'Tidak berubah'], 0),
  // --- ARMY_ALPHA (berwaktu) ---
  objItem('ARMY_ALPHA', 'Perintah: coret huruf kedua dari kata MEJA. Huruf yang dicoret adalah...', ['M', 'E', 'J', 'A'], 1),
  objItem('ARMY_ALPHA', 'Dari angka 3, 7, 2, 9, pilih angka terbesar kedua.', ['7', '9', '3', '2'], 0),
  objItem('ARMY_ALPHA', 'Jika hari ini Rabu, maka lusa adalah...', ['Jumat', 'Kamis', 'Sabtu', 'Senin'], 0),
  objItem('ARMY_ALPHA', 'Ambil huruf pertama dari kata KERJA dan huruf terakhir dari kata PINTU. Pasangannya adalah...', ['K-U', 'K-A', 'P-U', 'P-A'], 0),
  objItem('ARMY_ALPHA', 'Lingkari semua angka genap dari: 4, 7, 10, 13. Berapa angka yang dilingkari?', ['2', '3', '1', '4'], 0),
  // --- KEPRIBADIAN_MBTI (skala Likert, profil bukan lulus/gagal) ---
  likertItem('KEPRIBADIAN_MBTI', 'Saya bersemangat setelah menghabiskan waktu bersama banyak orang.', 'E'),
  likertItem('KEPRIBADIAN_MBTI', 'Saya lebih suka bekerja sendiri dalam waktu lama.', 'I'),
  likertItem('KEPRIBADIAN_MBTI', 'Saya percaya pada data dan fakta konkret daripada firasat.', 'S'),
  likertItem('KEPRIBADIAN_MBTI', 'Saya senang membayangkan kemungkinan dan ide baru.', 'N'),
  likertItem('KEPRIBADIAN_MBTI', 'Keputusan saya lebih sering didasarkan pada logika daripada perasaan.', 'T'),
  likertItem('KEPRIBADIAN_MBTI', 'Saya mempertimbangkan perasaan orang lain sebelum memutuskan.', 'F'),
  likertItem('KEPRIBADIAN_MBTI', 'Saya suka jadwal yang teratur dan rencana yang jelas.', 'J'),
  likertItem('KEPRIBADIAN_MBTI', 'Saya lebih nyaman dengan jadwal fleksibel dan spontan.', 'P'),
  // --- KEPRIBADIAN_DISC ---
  likertItem('KEPRIBADIAN_DISC', 'Saya senang mengambil keputusan cepat dan memimpin.', 'D'),
  likertItem('KEPRIBADIAN_DISC', 'Saya mudah bergaul dan senang berbicara dengan orang baru.', 'I'),
  likertItem('KEPRIBADIAN_DISC', 'Saya sabar dan konsisten menyelesaikan tugas sampai tuntas.', 'S'),
  likertItem('KEPRIBADIAN_DISC', 'Saya teliti terhadap detail dan aturan yang berlaku.', 'C'),
  likertItem('KEPRIBADIAN_DISC', 'Saya tidak ragu menyampaikan pendapat meski berbeda.', 'D'),
  likertItem('KEPRIBADIAN_DISC', 'Saya mudah mencairkan suasana dengan humor.', 'I'),
  likertItem('KEPRIBADIAN_DISC', 'Saya menjaga suasana tim tetap hangat dan harmonis.', 'S'),
  likertItem('KEPRIBADIAN_DISC', 'Saya memeriksa ulang pekerjaan sebelum diserahkan.', 'C'),
  // --- KEPRIBADIAN_EPPS ---
  likertItem('KEPRIBADIAN_EPPS', 'Saya puas ketika berhasil mencapai target yang sulit.', 'ACH'),
  likertItem('KEPRIBADIAN_EPPS', 'Saya senang bekerja bersama dan merasa diterima tim.', 'AFF'),
  likertItem('KEPRIBADIAN_EPPS', 'Saya ingin bebas menentukan cara saya bekerja.', 'AUT'),
  likertItem('KEPRIBADIAN_EPPS', 'Saya senang mengarahkan dan memengaruhi orang lain.', 'DOM'),
  likertItem('KEPRIBADIAN_EPPS', 'Saya suka keteraturan dan kerapian dalam bekerja.', 'ORD'),
  likertItem('KEPRIBADIAN_EPPS', 'Saya senang diperhatikan dan dihargai atas hasil kerja saya.', 'EXH'),
  // --- KEPRIBADIAN_BIGFIVE ---
  likertItem('KEPRIBADIAN_BIGFIVE', 'Saya senang mencoba hal dan ide baru.', 'O'),
  likertItem('KEPRIBADIAN_BIGFIVE', 'Saya selalu menyelesaikan tugas tepat waktu dan terorganisir.', 'C'),
  likertItem('KEPRIBADIAN_BIGFIVE', 'Saya mudah akrab dengan orang baru.', 'E'),
  likertItem('KEPRIBADIAN_BIGFIVE', 'Saya mudah percaya dan bersimpati pada orang lain.', 'A'),
  likertItem('KEPRIBADIAN_BIGFIVE', 'Saya mudah cemas ketika menghadapi tekanan.', 'N'),
  likertItem('KEPRIBADIAN_BIGFIVE', 'Saya sering menunda pekerjaan sampai mendekati tenggat.', 'C', true),
  // --- KRAEPELIN (berwaktu; pilih satuan hasil penjumlahan) ---
  objItem('KRAEPELIN', '7 + 8 = ... (pilih satuan hasil)', ['4', '5', '6', '3'], 1),
  objItem('KRAEPELIN', '9 + 9 = ... (pilih satuan hasil)', ['7', '6', '8', '9'], 2),
  objItem('KRAEPELIN', '6 + 5 = ... (pilih satuan hasil)', ['1', '2', '0', '3'], 0),
  objItem('KRAEPELIN', '8 + 4 = ... (pilih satuan hasil)', ['3', '1', '2', '4'], 2),
  objItem('KRAEPELIN', '3 + 9 = ... (pilih satuan hasil)', ['4', '3', '2', '1'], 2),
  // --- SJT ---
  objItem('SJT', 'Rekan tim melewatkan tenggat sehingga pekerjaan Anda tertunda. Tindakan terbaik adalah...', ['Menegurnya di depan tim', 'Menanyakan kendalanya dan menawarkan bantuan', 'Melaporkan langsung ke atasan tanpa bicara dulu', 'Mengerjakannya sendiri diam-diam'], 1),
  objItem('SJT', 'Pelanggan marah karena pesanannya terlambat. Anda sebaiknya...', ['Meminta maaf, menjelaskan, dan menawarkan solusi', 'Menyalahkan bagian gudang', 'Meminta pelanggan menunggu tanpa kepastian', 'Mengakhiri percakapan'], 0),
  objItem('SJT', 'Anda menemukan kesalahan kecil di laporan yang sudah dikirim. Anda sebaiknya...', ['Membiarkannya karena kecil', 'Menginformasikan atasan dan mengusulkan perbaikan', 'Menyalahkan pembuat laporan', 'Memperbaikinya diam-diam tanpa catatan'], 1),
  objItem('SJT', 'Dua tugas penting datang bersamaan dengan tenggat yang sama. Anda sebaiknya...', ['Mengerjakan yang mudah dulu', 'Mengonfirmasi prioritas ke atasan lalu mengerjakan berurutan', 'Menolak salah satunya', 'Mengerjakan keduanya sekaligus tanpa rencana'], 1),
  // --- INTEGRITAS ---
  objItem('INTEGRITAS', 'Anda melihat rekan mengambil perlengkapan kantor untuk keperluan pribadi. Anda sebaiknya...', ['Ikut mengambil', 'Mengabaikannya', 'Mengingatkannya dan melapor bila berlanjut', 'Menceritakannya ke semua rekan'], 2),
  objItem('INTEGRITAS', 'Kasir salah memberi kembalian lebih. Anda sebaiknya...', ['Menyimpan selisihnya', 'Mengembalikan kelebihannya', 'Mengembalikan hanya bila ditanya', 'Menggunakannya untuk mentraktir teman'], 1),
  objItem('INTEGRITAS', 'Atasan meminta Anda mengubah angka laporan agar terlihat baik. Anda sebaiknya...', ['Mengikuti perintah', 'Menolak dan menjelaskan risikonya', 'Mengubah sebagian saja', 'Meminta rekan lain melakukannya'], 1),
  objItem('INTEGRITAS', 'Anda ditawari hadiah oleh vendor agar memilihnya. Anda sebaiknya...', ['Menerima karena wajar', 'Menolak dan melaporkan sesuai aturan', 'Menerima tetapi tetap objektif', 'Meminta hadiah lebih besar'], 1)
];

// ---------------- helpers ----------------
function cleanStr(v, max = 2000) {
  if (v === undefined || v === null) return '';
  return String(v).trim().slice(0, max);
}
function isInt(v) {
  return Number.isInteger(v);
}
function ensureSeeded(store) {
  if (store.find('psikotes_questions').length === 0) {
    for (const q of SEED_QUESTIONS) store.insert('psikotes_questions', { ...q });
  }
}
function candidateQuestionView(q) {
  // KUNCI + PEMETAAN DIMENSI TIDAK PERNAH KE KLIEN KANDIDAT.
  return { id: q.id, module: q.module, question: q.question, choices: q.choices };
}
function hrQuestionView(q) {
  return { ...q };
}
function validateQuestionInput(body, existing) {
  const merged = { ...(existing || {}), ...body };
  const moduleKey = String(merged.module || '');
  const cfg = MODULES[moduleKey];
  if (!cfg) return { error: 'Modul tes tidak dikenal.' };
  const question = cleanStr(merged.question, 2000);
  if (!question) return { error: 'Pertanyaan wajib diisi.' };
  let choices = merged.choices;
  if (!Array.isArray(choices) || choices.length < 2 || choices.length > 6) {
    return { error: 'Pilihan jawaban harus 2–6 butir.' };
  }
  choices = choices.map(c => cleanStr(c, 500));
  if (choices.some(c => !c)) return { error: 'Pilihan jawaban tidak boleh kosong.' };
  if (cfg.scoring === 'dimension') {
    if (merged.answerKey !== undefined && merged.answerKey !== null) {
      return { error: 'Modul kepribadian tidak memakai kunci jawaban.' };
    }
    const dims = merged.dimensions;
    if (!Array.isArray(dims) || dims.length === 0) {
      return { error: 'Modul kepribadian wajib punya pemetaan dimensi.' };
    }
    for (const d of dims) {
      if (!cfg.dimensions.includes(d.dimension)) return { error: `Dimensi ${d.dimension} tidak dikenal untuk modul ${moduleKey}.` };
      if (!Array.isArray(d.weights) || d.weights.length !== choices.length) {
        return { error: 'Bobot pemetaan dimensi harus sejajar dengan pilihan jawaban.' };
      }
      if (d.weights.some(w => typeof w !== 'number' || !Number.isFinite(w))) {
        return { error: 'Bobot pemetaan dimensi harus angka.' };
      }
    }
    return { value: { module: moduleKey, question, choices, answerKey: null, dimensions: dims.map(d => ({ dimension: d.dimension, weights: [...d.weights] })) } };
  }
  // Modul objektif / Kraepelin: kunci jawaban wajib, tanpa pemetaan dimensi.
  if (merged.dimensions !== undefined && merged.dimensions !== null && Array.isArray(merged.dimensions) && merged.dimensions.length > 0) {
    return { error: 'Modul objektif tidak memakai pemetaan dimensi.' };
  }
  const answerKey = merged.answerKey;
  if (!isInt(answerKey) || answerKey < 0 || answerKey >= choices.length) {
    return { error: 'Kunci jawaban harus indeks pilihan yang valid.' };
  }
  return { value: { module: moduleKey, question, choices, answerKey, dimensions: [] } };
}

// Penilaian otomatis. Skor attempt TERSIMPAN tidak berubah bila HR mengedit
// soal setelah submit (yang berubah hanya penilaian attempt yang masih
// IN_PROGRESS saat submit berikutnya).
function scoreAttempt(moduleKey, questions, answers) {
  const cfg = MODULES[moduleKey];
  const byQid = {};
  for (const a of (answers || [])) byQid[a.questionId] = a.answer;
  let correct = 0, answered = 0;
  const dimensionScores = {};
  for (const q of questions) {
    const a = byQid[q.id];
    if (a === undefined || a === null) continue;
    answered++;
    if (cfg.scoring === 'dimension') {
      for (const m of (q.dimensions || [])) {
        const w = m.weights[a];
        if (typeof w === 'number') dimensionScores[m.dimension] = (dimensionScores[m.dimension] || 0) + w;
      }
    } else if (a === q.answerKey) {
      correct++;
    }
  }
  const total = questions.length;
  const result = {
    correct: cfg.scoring === 'dimension' ? null : correct,
    total, answered,
    percent: cfg.scoring === 'dimension' ? null : (total ? Math.round(correct / total * 100) : 0)
  };
  if (cfg.scoring === 'dimension') {
    result.dimensionScores = dimensionScores;
    if (moduleKey === 'KEPRIBADIAN_MBTI') {
      result.derivedType = cfg.pairs.map(([x, y]) => (dimensionScores[x] || 0) >= (dimensionScores[y] || 0) ? x : y).join('');
    }
    if (moduleKey === 'KEPRIBADIAN_DISC') {
      let best = null, bestVal = -Infinity;
      for (const d of cfg.dimensions) {
        const v = dimensionScores[d] || 0;
        if (v > bestVal) { best = d; bestVal = v; }
      }
      result.dominant = best;
    }
  }
  if (moduleKey === 'KRAEPELIN') result.speed = answered; // jumlah soal terjawab = kecepatan kerja
  return result;
}

// Urutan tahap Recruitment yang sudah ada (lihat import recruitment di
// server.js): APPLIED, SCREENING, INTERVIEW, OFFER, HIRED, REJECTED.
// LANJUT = maju SATU tahap, berhenti di OFFER (tidak pernah auto-HIRED;
// pengangkatan tetap lewat alur hire-to-employee). REJECTED yang diputuskan
// LANJUT masuk kembali ke SCREENING.
const STAGE_ORDER = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER'];
function nextStage(stage) {
  if (stage === 'HIRED') return 'HIRED';
  if (stage === 'REJECTED') return 'SCREENING';
  const i = STAGE_ORDER.indexOf(stage);
  if (i === -1) return 'SCREENING';
  return STAGE_ORDER[Math.min(i + 1, STAGE_ORDER.length - 1)];
}
function attemptSummary(attempt, questions) {
  if (!attempt) return null;
  const base = {
    id: attempt.id, module: attempt.module, status: attempt.status,
    startedAt: attempt.startedAt || null, submittedAt: attempt.submittedAt || null,
    timedOut: !!attempt.timedOut, answered: (attempt.answers || []).length,
    total: questions.length
  };
  if (attempt.status === 'COMPLETED' && attempt.score) return { ...base, score: attempt.score };
  return base;
}

// Hasil/nilai TIDAK pernah ditampilkan ke kandidat (keputusan user 29 Okt 2026):
// rute kandidat memakai ringkasan tanpa skor; skor hanya untuk HR.
function candidateAttemptSummary(attempt, questions) {
  const s = attemptSummary(attempt, questions);
  if (s) delete s.score;
  return s;
}
function hrAttemptView(attempt, questions) {
  // Tampilan HR: jawaban + benar/salah per soal (HR tepercaya).
  const byQid = {};
  for (const q of questions) byQid[q.id] = q;
  const answers = (attempt.answers || []).map(a => {
    const q = byQid[a.questionId];
    if (!q) return { ...a, correct: null };
    const cfg = MODULES[attempt.module];
    return { ...a, correct: cfg.scoring === 'dimension' ? null : (a.answer === q.answerKey) };
  });
  return { ...attemptSummary(attempt, questions), answers, score: attempt.score || null };
}

// ---------------- modul utama ----------------
function registerPsikotes(app, ctx) {
  const { db, sessions, recordAuditEvent, requireAuth, requireRoles, enqueueOutbox, dispatchOutbox } = ctx;
  const hrOnly = [requireAuth, requireRoles('HR', 'SUPERADMIN')];

  // --- auth kandidat: token undangan (tanpa login apa pun) ---
  // Cari di kedua store karena request tanpa sesi selalu berkonteks 'real',
  // sementara undangan bisa dibuat HR dari sesi demo.
  // Fase 2-3 (M7): token undangan BARU disimpan sebagai hash SHA-256.
  // Pencarian menerima dua bentuk (kompatibilitas mundur): undangan lama
  // yang tokennya tersimpan plaintext, dan hash dari token yang dikirim.
  const sha256Hex = t => crypto.createHash('sha256').update(String(t)).digest('hex');
  function resolveInvitation(token) {
    const t = String(token || '').trim();
    if (!t) return null;
    const hashed = sha256Hex(t);
    for (const store of [db.real, db.demo]) {
      const inv = store.findOne('psikotes_invitations', i => i.token === t || i.token === hashed);
      if (inv) return { inv, store };
    }
    return null;
  }
  function requireInvitation(req, res, next) {
    const found = resolveInvitation(req.params.token);
    if (!found) return res.error('Undangan tidak ditemukan atau sudah kedaluwarsa.', 404);
    if (found.inv.status === 'REVOKED') return res.error('Undangan tidak ditemukan atau sudah kedaluwarsa.', 404);
    if (found.inv.expiresAt && Date.now() > Date.parse(found.inv.expiresAt)) {
      return res.error('Undangan tidak ditemukan atau sudah kedaluwarsa.', 404);
    }
    req.psiInv = found.inv;
    req.psiStore = found.store;
    return next();
  }
  function requireInvitedModule(req, res, next) {
    const moduleKey = String(req.params.module || '');
    if (!MODULES[moduleKey]) return res.error('Modul tes tidak dikenal.', 400);
    if (!(req.psiInv.modules || []).includes(moduleKey)) {
      return res.error('Modul ini tidak termasuk dalam undangan Anda.', 404);
    }
    req.psiModule = moduleKey;
    return next();
  }
  function getAttempt(store, invitationId, moduleKey) {
    return store.findOne('psikotes_attempts', a => a.invitationId === invitationId && a.module === moduleKey);
  }
  // Penegakan timer: kembalikan {expired:true} bila melewati batas + toleransi.
  function timerExpired(attempt, moduleKey) {
    const cfg = MODULES[moduleKey];
    if (!cfg.timed || !attempt.startedAt) return false;
    const elapsedSec = (Date.now() - Date.parse(attempt.startedAt)) / 1000;
    return elapsedSec > cfg.timeLimitSec + TIME_GRACE_SEC;
  }
  function remainingSec(attempt, moduleKey) {
    const cfg = MODULES[moduleKey];
    if (!cfg.timed || !attempt.startedAt) return null;
    const elapsedSec = (Date.now() - Date.parse(attempt.startedAt)) / 1000;
    return Math.max(0, Math.round(cfg.timeLimitSec - elapsedSec));
  }
  function finalizeAttempt(store, attempt, timedOut) {
    const questions = store.find('psikotes_questions', q => q.module === attempt.module);
    const score = scoreAttempt(attempt.module, questions, attempt.answers || []);
    return store.update('psikotes_attempts', attempt.id, {
      status: 'COMPLETED', submittedAt: new Date().toISOString(), timedOut: !!timedOut, score
    });
  }

  // --- auth perusahaan portal (baca hasil kandidatnya sendiri) ---
  function requirePortalCompany(req, res, next) {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const session = sessions.get(token);
    if (!session || session.kind !== 'portal' || session.expiresAt <= Date.now()) {
      return res.error('Unauthorized', 401);
    }
    // Akun portal tinggal di store real (registrasi tanpa sesi -> real).
    const acc = db.real.findOne('portal_accounts', a => a.id === session.portalAccountId);
    if (!acc || acc.active === false || acc.type !== 'COMPANY' || !acc.companyId) {
      return res.error('Forbidden', 403);
    }
    req.portalCompanyId = acc.companyId;
    return next();
  }

  // ============ METADATA MODUL & BANK SOAL (HR) ============
  app.get('/api/portal/psikotes/modules', ...hrOnly, (req, res) => {
    ensureSeeded(db);
    const counts = {};
    for (const q of db.find('psikotes_questions')) counts[q.module] = (counts[q.module] || 0) + 1;
    res.success(MODULE_KEYS.map(k => ({
      key: k, label: MODULES[k].label, group: MODULES[k].group,
      scoring: MODULES[k].scoring, timed: MODULES[k].timed,
      timeLimitSec: MODULES[k].timeLimitSec,
      dimensions: MODULES[k].dimensions || null, questionCount: counts[k] || 0
    })));
  });

  app.get('/api/portal/psikotes/questions', ...hrOnly, (req, res) => {
    ensureSeeded(db);
    let list = db.find('psikotes_questions');
    if (req.query.module) list = list.filter(q => q.module === String(req.query.module));
    list = list.sort((a, b) => String(a.module).localeCompare(String(b.module)) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    res.success(list.map(hrQuestionView));
  });

  app.post('/api/portal/psikotes/questions', ...hrOnly, (req, res) => {
    const { value, error } = validateQuestionInput(req.body, null);
    if (error) return res.error(error, 400);
    const created = db.insert('psikotes_questions', value);
    recordAuditEvent(req, 'PSIKOTES_QUESTION_CREATE', 'psikotes_question', created.id, { module: created.module });
    res.success(hrQuestionView(created), 'Soal ditambahkan.');
  });

  app.put('/api/portal/psikotes/questions/:id', ...hrOnly, (req, res) => {
    const existing = db.findById('psikotes_questions', req.params.id);
    if (!existing) return res.error('Soal tidak ditemukan.', 404);
    const { value, error } = validateQuestionInput(req.body, existing);
    if (error) return res.error(error, 400);
    const updated = db.update('psikotes_questions', existing.id, value);
    recordAuditEvent(req, 'PSIKOTES_QUESTION_UPDATE', 'psikotes_question', existing.id, { module: updated.module });
    res.success(hrQuestionView(updated), 'Soal diperbarui.');
  });

  app.delete('/api/portal/psikotes/questions/:id', ...hrOnly, (req, res) => {
    const existing = db.findById('psikotes_questions', req.params.id);
    if (!existing) return res.error('Soal tidak ditemukan.', 404);
    if (!db.delete('psikotes_questions', existing.id)) return res.error('Gagal menghapus soal.', 500);
    recordAuditEvent(req, 'PSIKOTES_QUESTION_DELETE', 'psikotes_question', existing.id, { module: existing.module });
    res.success(null, 'Soal dihapus.');
  });

  // ============ UNDANGAN (HR) ============
  app.post('/api/portal/psikotes/invitations', ...hrOnly, (req, res) => {
    const candidate = db.findById('recruitment', req.body.candidateId);
    if (!candidate) return res.error('Kandidat tidak ditemukan.', 404);
    let modules = req.body.modules;
    if (!Array.isArray(modules) || modules.length === 0) return res.error('Pilih minimal satu modul tes.', 400);
    modules = [...new Set(modules.map(m => String(m)))];
    for (const m of modules) if (!MODULES[m]) return res.error(`Modul tes tidak dikenal: ${m}.`, 400);
    let expiresDays = Number(req.body.expiresDays);
    if (!Number.isFinite(expiresDays) || expiresDays < 1) expiresDays = DEFAULT_EXPIRE_DAYS;
    expiresDays = Math.min(expiresDays, MAX_EXPIRE_DAYS);
    const token = crypto.randomBytes(24).toString('hex');
    const inv = db.insert('psikotes_invitations', {
      candidateId: candidate.id, candidateName: candidate.name,
      candidateEmail: candidate.email, modules,
      token: sha256Hex(token), status: 'ACTIVE',
      expiresAt: new Date(Date.now() + expiresDays * 864e5).toISOString(),
      createdBy: req.user.id, finalDecision: null, decisionReason: '',
      decidedBy: null, decidedAt: null
    });
    if (typeof enqueueOutbox === 'function' && candidate.email) {
      try {
        const link = `https://recruitment.xerahris.cloud/portal/psikotes/t/${token}`;
        const position = String(candidate.position || '').trim();
        const expiryDate = new Date(inv.expiresAt).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' });
        const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        const subject = position ? `Undangan Psikotes Online untuk Posisi ${position} | Xera HR` : 'Undangan Psikotes Online | Xera HR';
        const textBody = [
          `Yth. Bapak/Ibu ${candidate.name},`,
          '',
          position
            ? `Terima kasih atas lamaran Anda untuk posisi ${position}. Sebagai tahap lanjutan dalam proses seleksi, kami mengundang Anda untuk mengikuti psikotes online melalui tautan berikut:`
            : 'Terima kasih atas lamaran Anda. Sebagai tahap lanjutan dalam proses seleksi, kami mengundang Anda untuk mengikuti psikotes online melalui tautan berikut:',
          '',
          link,
          '',
          `Tautan berlaku sampai ${expiryDate} (${expiresDays} hari sejak undangan dibuat). Tes terdiri dari ${modules.length} modul yang dikerjakan secara berurutan, dan setiap modul memiliki batas waktu. Hasil tes bersifat rahasia dan hanya dapat dilihat oleh tim HR.`,
          '',
          'Persiapan sebelum memulai:',
          '- Gunakan koneksi internet yang stabil.',
          '- Siapkan waktu yang cukup; setiap modul berwaktu dan tidak dapat dijeda.',
          '- Kerjakan secara mandiri dan sejujur-jujurnya.',
          '',
          'Apabila tombol atau tautan di atas tidak dapat dibuka, salin alamat tautan tersebut ke browser Anda.',
          '',
          'Email ini dikirim otomatis oleh sistem Xera HR. Apabila Anda merasa tidak pernah melamar posisi ini, abaikan email ini.',
          '',
          'Hormat kami,',
          'Tim Rekrutmen',
          'Xera HR',
          'https://recruitment.xerahris.cloud'
        ].join('\n');
        const htmlBody = [
          '<div style="margin:0; padding:24px 12px; background:#f1f5f9; font-family:Arial, Helvetica, sans-serif; color:#0f172a;">',
          '<div style="max-width:600px; margin:0 auto; background:#ffffff; border-radius:12px; overflow:hidden; border:1px solid #e2e8f0;">',
          '<div style="background:#29246C; padding:20px 28px;"><span style="color:#ffffff; font-size:20px; font-weight:bold;">Xera HR</span><span style="color:#c7d2fe; font-size:13px; display:block; margin-top:2px;">Psikotes Online Kandidat</span></div>',
          '<div style="padding:28px;">',
          `<p style="margin:0 0 14px; font-size:15px;">Yth. Bapak/Ibu <b>${escHtml(candidate.name)}</b>,</p>`,
          `<p style="margin:0 0 14px; font-size:15px; line-height:1.6;">Terima kasih atas lamaran Anda${position ? ` untuk posisi <b>${escHtml(position)}</b>` : ''}. Sebagai tahap lanjutan dalam proses seleksi, kami mengundang Anda untuk mengikuti psikotes online.</p>`,
          `<div style="text-align:center; margin:24px 0;"><a href="${link}" style="display:inline-block; background:#29246C; color:#ffffff; text-decoration:none; font-weight:bold; font-size:15px; padding:13px 30px; border-radius:9px;">Mulai Psikotes</a></div>`,
          `<p style="margin:0 0 14px; font-size:14px; line-height:1.6;">Tautan berlaku sampai <b>${escHtml(expiryDate)}</b>. Tes terdiri dari ${modules.length} modul yang dikerjakan secara berurutan, dan setiap modul memiliki batas waktu. Hasil tes bersifat rahasia dan hanya dapat dilihat oleh tim HR.</p>`,
          '<p style="margin:0 0 6px; font-size:14px; font-weight:bold;">Persiapan sebelum memulai:</p>',
          '<ul style="margin:0 0 14px; padding-left:20px; font-size:14px; line-height:1.6;"><li>Gunakan koneksi internet yang stabil.</li><li>Siapkan waktu yang cukup; setiap modul berwaktu dan tidak dapat dijeda.</li><li>Kerjakan secara mandiri dan sejujur-jujurnya.</li></ul>',
          `<p style="margin:0; font-size:13px; color:#475569; line-height:1.6;">Apabila tombol di atas tidak berfungsi, salin tautan berikut ke browser Anda:<br><a href="${link}" style="color:#0171BF; word-break:break-all;">${link}</a></p>`,
          '</div>',
          '<div style="padding:18px 28px; background:#f8fafc; border-top:1px solid #e2e8f0; font-size:12.5px; color:#64748b; line-height:1.6;">Email ini dikirim otomatis oleh sistem Xera HR. Apabila Anda merasa tidak pernah melamar posisi ini, abaikan email ini.<br><br>Hormat kami,<br><b style="color:#0f172a;">Tim Rekrutmen Xera HR</b></div>',
          '</div></div>'
        ].join('');
        enqueueOutbox('EMAIL', candidate.email, subject, textBody, 'psikotes_invite', inv.id, htmlBody);
      } catch (_) { /* email sekadar antrean; kegagalan tidak menggagalkan undangan */ }
      if (typeof dispatchOutbox === 'function') dispatchOutbox();
    }
    res.success({ ...inv, link: `/portal/psikotes/t/${token}` }, 'Undangan psikotes dibuat.');
  });

  app.get('/api/portal/psikotes/invitations', ...hrOnly, (req, res) => {
    let list = db.find('psikotes_invitations');
    if (req.query.candidateId) list = list.filter(i => i.candidateId === String(req.query.candidateId));
    if (req.query.status) list = list.filter(i => i.status === String(req.query.status).toUpperCase());
    list = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(list);
  });

  app.get('/api/portal/psikotes/invitations/:id', ...hrOnly, (req, res) => {
    const inv = db.findById('psikotes_invitations', req.params.id);
    if (!inv) return res.error('Undangan tidak ditemukan.', 404);
    ensureSeeded(db);
    const modules = inv.modules.map(m => {
      const questions = db.find('psikotes_questions', q => q.module === m);
      const attempt = getAttempt(db, inv.id, m);
      return { module: m, label: MODULES[m].label, timed: MODULES[m].timed, timeLimitSec: MODULES[m].timeLimitSec, attempt: attemptSummary(attempt, questions) };
    });
    res.success({ ...inv, modules });
  });

  app.post('/api/portal/psikotes/invitations/:id/reset', ...hrOnly, (req, res) => {
    const inv = db.findById('psikotes_invitations', req.params.id);
    if (!inv) return res.error('Undangan tidak ditemukan.', 404);
    const moduleKey = req.body.module ? String(req.body.module) : null;
    if (moduleKey && !MODULES[moduleKey]) return res.error('Modul tes tidak dikenal.', 400);
    const attempts = db.find('psikotes_attempts', a => a.invitationId === inv.id && (!moduleKey || a.module === moduleKey));
    for (const a of attempts) db.delete('psikotes_attempts', a.id);
    recordAuditEvent(req, 'PSIKOTES_RESET', 'psikotes_invitation', inv.id, { module: moduleKey || 'ALL', cleared: attempts.length });
    res.success({ cleared: attempts.length }, moduleKey ? `Modul ${moduleKey} direset; kandidat bisa mengerjakan ulang.` : 'Seluruh modul undangan direset.');
  });

  app.post('/api/portal/psikotes/invitations/:id/revoke', ...hrOnly, (req, res) => {
    const inv = db.findById('psikotes_invitations', req.params.id);
    if (!inv) return res.error('Undangan tidak ditemukan.', 404);
    if (inv.status === 'REVOKED') return res.error('Undangan sudah dicabut.', 400);
    const updated = db.update('psikotes_invitations', inv.id, { status: 'REVOKED' });
    recordAuditEvent(req, 'PSIKOTES_REVOKE', 'psikotes_invitation', inv.id, {});
    res.success(updated, 'Undangan dicabut; token tidak bisa dipakai lagi.');
  });

  // ============ KANDIDAT (token undangan, tanpa login) ============
  app.get('/api/portal/psikotes/t/:token', requireInvitation, (req, res) => {
    const store = req.psiStore, inv = req.psiInv;
    ensureSeeded(store);
    const modules = inv.modules.map(m => {
      const questions = store.find('psikotes_questions', q => q.module === m);
      const attempt = getAttempt(store, inv.id, m);
      return {
        module: m, label: MODULES[m].label, group: MODULES[m].group,
        timed: MODULES[m].timed, timeLimitSec: MODULES[m].timeLimitSec,
        total: questions.length,
        status: attempt ? attempt.status : 'NOT_STARTED',
        answered: attempt ? (attempt.answers || []).length : 0,
        remainingSec: attempt ? remainingSec(attempt, m) : null
      };
    });
    res.success({
      candidateName: inv.candidateName, modules,
      expiresAt: inv.expiresAt, serverNow: new Date().toISOString(),
      screeningNote: 'Tes ini adalah alat screening, bukan asesmen psikologis tersertifikasi.'
    });
  });

  app.get('/api/portal/psikotes/t/:token/modules/:module', requireInvitation, requireInvitedModule, (req, res) => {
    const store = req.psiStore, inv = req.psiInv, m = req.psiModule;
    ensureSeeded(store);
    const questions = store.find('psikotes_questions', q => q.module === m);
    const attempt = getAttempt(store, inv.id, m);
    res.success({
      module: m, label: MODULES[m].label, timed: MODULES[m].timed,
      timeLimitSec: MODULES[m].timeLimitSec, serverNow: new Date().toISOString(),
      intro: MODULES[m].intro || null,
      questions: questions.map(candidateQuestionView),
      attempt: attempt ? {
        status: attempt.status, startedAt: attempt.startedAt || null,
        submittedAt: attempt.submittedAt || null, timedOut: !!attempt.timedOut,
        answers: attempt.answers || [], remainingSec: remainingSec(attempt, m)
      } : null
    });
  });

  app.post('/api/portal/psikotes/t/:token/modules/:module/start', requireInvitation, requireInvitedModule, (req, res) => {
    const store = req.psiStore, inv = req.psiInv, m = req.psiModule;
    const existing = getAttempt(store, inv.id, m);
    if (existing && existing.status === 'COMPLETED') {
      return res.error('Modul sudah selesai dan tidak bisa dikerjakan ulang (minta HR mereset bila perlu).', 400);
    }
    if (existing) return res.success(candidateAttemptSummary(existing, store.find('psikotes_questions', q => q.module === m)), 'Modul sudah dimulai; lanjutkan pengerjaan.');
    const attempt = store.insert('psikotes_attempts', {
      invitationId: inv.id, candidateId: inv.candidateId, module: m,
      status: 'IN_PROGRESS', startedAt: new Date().toISOString(),
      submittedAt: null, timedOut: false, answers: [], score: null
    });
    res.success(candidateAttemptSummary(attempt, store.find('psikotes_questions', q => q.module === m)), 'Modul dimulai.');
  });

  app.post('/api/portal/psikotes/t/:token/modules/:module/answers', requireInvitation, requireInvitedModule, (req, res) => {
    const store = req.psiStore, inv = req.psiInv, m = req.psiModule;
    const attempt = getAttempt(store, inv.id, m);
    if (!attempt) return res.error('Mulai modul dulu sebelum menyimpan jawaban.', 400);
    if (attempt.status === 'COMPLETED') return res.error('Modul sudah selesai; jawaban tidak bisa diubah lagi.', 400);
    // Timer habis: finalisasi otomatis dengan jawaban yang SUDAH tersimpan
    // (jawaban telat tidak ikut), bukan menghapus pekerjaan kandidat.
    if (timerExpired(attempt, m)) {
      const done = finalizeAttempt(store, attempt, true);
      return res.success({ ...candidateAttemptSummary(done, store.find('psikotes_questions', q => q.module === m)), timedOut: true },
        'Waktu pengerjaan sudah habis — jawaban yang tersimpan dinilai otomatis.');
    }
    const incoming = req.body.answers;
    if (!Array.isArray(incoming)) return res.error('Jawaban harus berupa daftar.', 400);
    const questions = store.find('psikotes_questions', q => q.module === m);
    const byId = {};
    for (const q of questions) byId[q.id] = q;
    const merged = {};
    for (const a of (attempt.answers || [])) merged[a.questionId] = a.answer;
    for (const a of incoming) {
      const q = byId[a.questionId];
      if (!q) return res.error(`Soal tidak dikenal: ${a.questionId}.`, 400);
      if (!isInt(a.answer) || a.answer < 0 || a.answer >= q.choices.length) {
        return res.error('Jawaban harus indeks pilihan yang valid.', 400);
      }
      merged[a.questionId] = a.answer;
    }
    const answers = Object.entries(merged).map(([questionId, answer]) => ({ questionId, answer }));
    const updated = store.update('psikotes_attempts', attempt.id, { answers });
    res.success({ ...candidateAttemptSummary(updated, questions), remainingSec: remainingSec(updated, m) }, 'Jawaban tersimpan.');
  });

  app.post('/api/portal/psikotes/t/:token/modules/:module/submit', requireInvitation, requireInvitedModule, (req, res) => {
    const store = req.psiStore, inv = req.psiInv, m = req.psiModule;
    const attempt = getAttempt(store, inv.id, m);
    if (!attempt) return res.error('Mulai modul dulu sebelum submit.', 400);
    if (attempt.status === 'COMPLETED') return res.error('Modul sudah selesai.', 400);
    const timedOut = timerExpired(attempt, m);
    const done = finalizeAttempt(store, attempt, timedOut);
    const questions = store.find('psikotes_questions', q => q.module === m);
    res.success({ ...candidateAttemptSummary(done, questions), timedOut },
      timedOut
        ? 'Waktu pengerjaan sudah habis — jawaban yang tersimpan dinilai otomatis.'
        : 'Modul selesai dan dinilai otomatis.');
  });

  // ============ HASIL & KEPUTUSAN FINAL (HR) ============
  function resultsForCandidate(store, candidateId) {
    const candidate = store.findById('recruitment', candidateId);
    if (!candidate) return null;
    ensureSeeded(store);
    const invitations = store.find('psikotes_invitations', i => i.candidateId === candidateId)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const summary = {};
    const invViews = invitations.map(inv => {
      const modules = inv.modules.map(m => {
        const questions = store.find('psikotes_questions', q => q.module === m);
        const attempt = getAttempt(store, inv.id, m);
        const view = { module: m, label: MODULES[m].label, attempt: attempt ? hrAttemptView(attempt, questions) : null };
        if (attempt && attempt.status === 'COMPLETED' && attempt.score) summary[m] = attempt.score;
        return view;
      });
      return { ...inv, modules };
    });
    return {
      candidate: { id: candidate.id, name: candidate.name, email: candidate.email, position: candidate.position, stage: candidate.stage },
      invitations: invViews, summary,
      screeningNote: 'Hasil ini adalah alat screening, bukan asesmen psikologis tersertifikasi. Keputusan akhir tetap di tangan HR.'
    };
  }

  app.get('/api/portal/psikotes/results/:candidateId', ...hrOnly, (req, res) => {
    const out = resultsForCandidate(db, req.params.candidateId);
    if (!out) return res.error('Kandidat tidak ditemukan.', 404);
    res.success(out);
  });

  app.post('/api/portal/psikotes/decisions', ...hrOnly, (req, res) => {
    const decision = String(req.body.decision || '').toUpperCase();
    if (!['LANJUT', 'TIDAK_LANJUT'].includes(decision)) {
      return res.error('Keputusan harus LANJUT atau TIDAK_LANJUT.', 400);
    }
    const reason = cleanStr(req.body.reason, 1000);
    if (decision === 'TIDAK_LANJUT' && !reason) {
      return res.error('Alasan wajib diisi untuk keputusan TIDAK LANJUT.', 400);
    }
    const candidate = db.findById('recruitment', req.body.candidateId);
    if (!candidate) return res.error('Kandidat tidak ditemukan.', 404);
    let invitation = null;
    if (req.body.invitationId) {
      invitation = db.findById('psikotes_invitations', req.body.invitationId);
      if (!invitation || invitation.candidateId !== candidate.id) {
        return res.error('Undangan tidak cocok dengan kandidat ini.', 400);
      }
    }
    let newStage;
    let notes = candidate.notes || '';
    if (decision === 'LANJUT') {
      newStage = nextStage(candidate.stage);
    } else {
      newStage = 'REJECTED';
      notes = (notes ? notes + '\n' : '') + `[Psikotes TIDAK LANJUT] ${reason}`;
    }
    const updated = db.update('recruitment', candidate.id, { stage: newStage, notes });
    if (invitation) {
      db.update('psikotes_invitations', invitation.id, {
        finalDecision: decision, decisionReason: reason,
        decidedBy: req.user.id, decidedAt: new Date().toISOString()
      });
    }
    recordAuditEvent(req, 'PSIKOTES_DECISION', 'recruitment', candidate.id, {
      decision, fromStage: candidate.stage, toStage: newStage, reason
    });
    res.success({ candidate: updated, decision, newStage },
      decision === 'LANJUT' ? `Kandidat lanjut ke tahap ${newStage}.` : 'Kandidat ditandai TIDAK LANJUT.');
  });

  // ============ HASIL UNTUK PERUSAHAAN PEMILIK LOWONGAN (portal) ============
  app.get('/api/portal/psikotes/company/results/:candidateId', requirePortalCompany, (req, res) => {
    // Kandidat portal tinggal di store real; perusahaan hanya boleh membaca
    // kandidat dari lowongannya sendiri. Skor saja, tanpa jawaban mentah.
    const candidate = db.real.findById('recruitment', req.params.candidateId);
    if (!candidate || candidate.portalCompanyId !== req.portalCompanyId) {
      return res.error('Kandidat tidak ditemukan.', 404);
    }
    ensureSeeded(db.real);
    const invitations = db.real.find('psikotes_invitations', i => i.candidateId === candidate.id);
    const summary = {};
    const modules = [];
    for (const inv of invitations) {
      for (const m of inv.modules) {
        const attempt = getAttempt(db.real, inv.id, m);
        if (attempt && attempt.status === 'COMPLETED' && attempt.score) {
          summary[m] = attempt.score;
          modules.push({ module: m, label: MODULES[m].label, score: attempt.score, submittedAt: attempt.submittedAt });
        }
      }
    }
    res.success({
      candidate: { id: candidate.id, name: candidate.name, position: candidate.position, stage: candidate.stage },
      modules, summary,
      screeningNote: 'Hasil ini adalah alat screening, bukan asesmen psikologis tersertifikasi.'
    });
  });
}

module.exports = { registerPsikotes, MODULES };
