// Seed perusahaan tambang batu bara: menambah 43 karyawan sehingga total
// pengguna menjadi 50, dengan struktur departemen & jenjang peran tambang.
// Jalankan dari folder aplikasi:  node scripts/seed-coal-company.mjs
// Idempoten: karyawan dengan email yang sudah ada dilewati. Kata sandi awal
// semua akun baru sama dengan akun contoh (CHANGE_ME_NOW) + wajib ganti sandi.
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'fs';
import { initialsAvatar } from './fix-avatars.mjs';

const EMP = 'data/employees.json';
const SET = 'data/settings.json';
const POS = 'data/positions.json';
if (!existsSync(EMP)) { console.error('Jalankan dari folder aplikasi (data/employees.json tidak ditemukan).'); process.exit(1); }

const employees = JSON.parse(readFileSync(EMP, 'utf8'));
const template = employees.find(e => e.id === 'emp_01') || employees[0];
const hash = template.passwordHash;
const byEmail = new Set(employees.map(e => e.email));
const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
copyFileSync(EMP, `data/employees.json.bak-${stamp}`);

// [nama, gender, role, departemen, jabatan, atasanId, gaji, status, joinDate, ptkp]
const ROSTER = [
  ['Andi Wijaya Kusuma', 'Laki-laki', 'MANAGER', 'Executive', 'Direktur Operasional', 'emp_admin', 45000000, 'PKWTT (Karyawan Tetap)', '2019-03-04', 'K/2'],
  ['Bambang Sutrisno', 'Laki-laki', 'MANAGER', 'Produksi Tambang', 'Manajer Produksi', 'coal_01', 32000000, 'PKWTT (Karyawan Tetap)', '2019-07-15', 'K/3'],
  ['Joko Prasetyo', 'Laki-laki', 'SPV', 'Produksi Tambang', 'Supervisor Tambang Shift A', 'coal_02', 15500000, 'PKWTT (Karyawan Tetap)', '2020-02-10', 'K/2'],
  ['Slamet Riyadi', 'Laki-laki', 'SPV', 'Produksi Tambang', 'Supervisor Tambang Shift B', 'coal_02', 15200000, 'PKWTT (Karyawan Tetap)', '2020-05-18', 'K/1'],
  ['Dedi Kurniawan', 'Laki-laki', 'EMPLOYEE', 'Produksi Tambang', 'Operator Excavator', 'coal_03', 9800000, 'PKWT', '2022-04-11', 'K/1'],
  ['Agus Salim', 'Laki-laki', 'EMPLOYEE', 'Produksi Tambang', 'Operator Excavator', 'coal_03', 9600000, 'PKWT', '2022-08-01', 'K/2'],
  ['Rudi Hartono', 'Laki-laki', 'EMPLOYEE', 'Produksi Tambang', 'Operator Dump Truck', 'coal_03', 8900000, 'PKWT', '2023-01-16', 'K/0'],
  ['Fajar Ramadhan', 'Laki-laki', 'EMPLOYEE', 'Produksi Tambang', 'Operator Dump Truck', 'coal_04', 8900000, 'PKWT', '2023-03-20', 'TK/0'],
  ['Wahyu Nugroho', 'Laki-laki', 'EMPLOYEE', 'Produksi Tambang', 'Operator Dozer', 'coal_04', 9400000, 'PKWT', '2021-10-04', 'K/1'],
  ['Ivan Setiawan', 'Laki-laki', 'EMPLOYEE', 'Produksi Tambang', 'Operator Excavator', 'coal_04', 9700000, 'PKWT', '2022-06-13', 'K/0'],
  ['Rizky Pratama', 'Laki-laki', 'EMPLOYEE', 'Produksi Tambang', 'Helper Produksi', 'coal_03', 5800000, 'PKWT', '2025-02-03', 'TK/0'],
  ['Maya Kartika Sari', 'Perempuan', 'MANAGER', 'Geologi & Perencanaan', 'Kepala Geologi', 'coal_01', 30000000, 'PKWTT (Karyawan Tetap)', '2020-01-06', 'K/1'],
  ['Hendra Wijaya', 'Laki-laki', 'SPV', 'Geologi & Perencanaan', 'Supervisor Survey & Pemetaan', 'coal_13', 14500000, 'PKWTT (Karyawan Tetap)', '2020-09-14', 'K/2'],
  ['Putri Ayu Lestari', 'Perempuan', 'EMPLOYEE', 'Geologi & Perencanaan', 'Geologist', 'coal_13', 11500000, 'PKWTT (Karyawan Tetap)', '2021-05-17', 'TK/0'],
  ['Galih Permana', 'Laki-laki', 'EMPLOYEE', 'Geologi & Perencanaan', 'Geologist', 'coal_13', 11200000, 'PKWT', '2022-11-07', 'K/0'],
  ['Sari Wulandari', 'Perempuan', 'EMPLOYEE', 'Geologi & Perencanaan', 'Surveyor', 'coal_14', 8600000, 'PKWT', '2023-05-08', 'TK/0'],
  ['Bagus Saputra', 'Laki-laki', 'EMPLOYEE', 'Geologi & Perencanaan', 'Surveyor', 'coal_14', 8500000, 'PKWT', '2023-09-11', 'K/0'],
  ['Reza Firmansyah', 'Laki-laki', 'EMPLOYEE', 'Geologi & Perencanaan', 'Mine Plan Engineer', 'coal_13', 12400000, 'PKWTT (Karyawan Tetap)', '2021-08-23', 'K/1'],
  ['Eko Purnomo', 'Laki-laki', 'MANAGER', 'Engineering & Maintenance', 'Manajer Maintenance', 'coal_01', 28500000, 'PKWTT (Karyawan Tetap)', '2019-11-11', 'K/3'],
  ['Anton Sugiarto', 'Laki-laki', 'SPV', 'Engineering & Maintenance', 'Supervisor Bengkel', 'coal_20', 14800000, 'PKWTT (Karyawan Tetap)', '2020-04-06', 'K/2'],
  ['Dani Saputra', 'Laki-laki', 'EMPLOYEE', 'Engineering & Maintenance', 'Mekanik Alat Berat', 'coal_21', 9200000, 'PKWT', '2022-02-14', 'K/1'],
  ['Roni Pasla', 'Laki-laki', 'EMPLOYEE', 'Engineering & Maintenance', 'Mekanik Alat Berat', 'coal_21', 9100000, 'PKWT', '2023-04-03', 'K/2'],
  ['Yudi Santoso', 'Laki-laki', 'EMPLOYEE', 'Engineering & Maintenance', 'Teknisi Elektrik', 'coal_21', 9000000, 'PKWT', '2021-12-06', 'K/1'],
  ['Feri Andika', 'Laki-laki', 'EMPLOYEE', 'Engineering & Maintenance', 'Welder', 'coal_21', 8600000, 'PKWT', '2023-08-14', 'TK/0'],
  ['Ratna Dewi Anggraini', 'Perempuan', 'MANAGER', 'HSE', 'Manajer HSE', 'coal_01', 27000000, 'PKWTT (Karyawan Tetap)', '2020-06-01', 'K/0'],
  ['Dedi Supriadi', 'Laki-laki', 'SPV', 'HSE', 'Supervisor HSE', 'coal_27', 13800000, 'PKWTT (Karyawan Tetap)', '2020-10-12', 'K/2'],
  ['Nina Marlina', 'Perempuan', 'EMPLOYEE', 'HSE', 'HSE Officer', 'coal_28', 9600000, 'PKWT', '2022-09-05', 'TK/0'],
  ['Rina Amelia', 'Perempuan', 'EMPLOYEE', 'HSE', 'HSE Officer', 'coal_28', 9500000, 'PKWT', '2023-06-19', 'K/0'],
  ['Yosef Manurung', 'Laki-laki', 'EMPLOYEE', 'HSE', 'Paramedic Lapangan', 'coal_28', 8200000, 'PKWT', '2021-04-12', 'K/1'],
  ['Herman Nababan', 'Laki-laki', 'SPV', 'Coal Processing Plant', 'Supervisor CPP', 'coal_02', 14200000, 'PKWTT (Karyawan Tetap)', '2020-08-17', 'K/2'],
  ['Tono Wibowo', 'Laki-laki', 'EMPLOYEE', 'Coal Processing Plant', 'Operator CPP', 'coal_32', 8100000, 'PKWT', '2022-05-09', 'K/1'],
  ['Dedi Firmansyah', 'Laki-laki', 'EMPLOYEE', 'Coal Processing Plant', 'Operator CPP', 'coal_32', 8000000, 'PKWT', '2023-02-06', 'K/0'],
  ['Ani Susanti', 'Perempuan', 'EMPLOYEE', 'Coal Processing Plant', 'Analis QC Batubara', 'coal_32', 8700000, 'PKWT', '2022-10-17', 'TK/0'],
  ['Budi Hartawan', 'Laki-laki', 'SPV', 'Logistik & Hauling', 'Supervisor Hauling', 'coal_02', 14000000, 'PKWTT (Karyawan Tetap)', '2020-03-16', 'K/3'],
  ['Jefri Lumban Gaol', 'Laki-laki', 'EMPLOYEE', 'Logistik & Hauling', 'Driver Hauling', 'coal_37', 8300000, 'PKWT', '2022-03-07', 'K/2'],
  ['Marlon Situmorang', 'Laki-laki', 'EMPLOYEE', 'Logistik & Hauling', 'Driver Hauling', 'coal_37', 8200000, 'PKWT', '2023-07-03', 'K/1'],
  ['Doni Kurnia', 'Laki-laki', 'EMPLOYEE', 'Logistik & Hauling', 'Driver Hauling', 'coal_37', 8200000, 'PKWT', '2024-05-13', 'K/0'],
  ['Siska Maharani', 'Perempuan', 'EMPLOYEE', 'Logistik & Hauling', 'Dispatcher Hauling', 'coal_37', 7200000, 'PKWT', '2023-11-06', 'TK/0'],
  ['Dewi Sartika', 'Perempuan', 'HR', 'Human Resources', 'HR Staff', 'emp_04', 7600000, 'PKWTT (Karyawan Tetap)', '2021-09-06', 'K/0'],
  ['Wulan Puspita', 'Perempuan', 'FINANCE', 'Finance & Accounting', 'Finance Staff', 'emp_05', 8400000, 'PKWTT (Karyawan Tetap)', '2021-06-14', 'TK/0'],
  ['Kevin Chandra', 'Laki-laki', 'FINANCE', 'Finance & Accounting', 'Accounting Staff', 'emp_05', 7800000, 'PKWT', '2023-10-02', 'TK/0'],
  ['Bambang Riwanto', 'Laki-laki', 'EMPLOYEE', 'General Affairs', 'Petugas Security Site', 'emp_04', 5600000, 'PKWT', '2022-12-05', 'K/1'],
  ['Andre Wijaya', 'Laki-laki', 'EMPLOYEE', 'IT & Sistem', 'IT Support', 'coal_01', 9000000, 'PKWT', '2023-05-15', 'TK/0']
];

const slug = n => n.toLowerCase().replace(/[^a-z ]/g, '').trim().replace(/\s+/g, '.');
const officeDepts = ['Executive', 'Finance & Accounting', 'Human Resources', 'IT & Sistem'];
const banks = ['Bank Mandiri', 'Bank Rakyat Indonesia (BRI)', 'Bank Central Asia (BCA)'];
let added = 0;
ROSTER.forEach((r, i) => {
  const [name, gender, role, dept, title, sup, salary, status, joinDate, ptkp] = r;
  const email = slug(name) + '@baraenergi.co.id';
  if (byEmail.has(email)) return;
  const n = i + 1;
  const id = 'coal_' + String(n).padStart(2, '0');
  const birthYear = 1985 + ((n * 7) % 18);
  employees.push({
    ...template,
    id, name, email,
    nik: 'XHR-2026-' + String(7 + n).padStart(3, '0'),
    role, department: dept, roleTitle: title,
    supervisorId: sup,
    salary, employmentStatus: status, joinDate, ptkpStatus: ptkp,
    gender,
    maritalStatus: ptkp.startsWith('K') ? 'Menikah' : 'Belum Menikah',
    birthDate: `${birthYear}-${String((n % 12) + 1).padStart(2, '0')}-${String((n % 27) + 1).padStart(2, '0')}`,
    birthPlace: ['Balikpapan', 'Samarinda', 'Banjarmasin', 'Palangkaraya', 'Pontianak', 'Jakarta', 'Medan', 'Makassar'][n % 8],
    city: officeDepts.includes(dept) ? 'Balikpapan' : 'Kutai Kartanegara',
    workLocation: officeDepts.includes(dept) ? 'Kantor Pusat Balikpapan' : 'Site Tambang — Kalimantan Timur',
    phone: '08' + String(1200000000 + n * 137913).slice(0, 10),
    bankName: banks[n % 3],
    bankAccountHolder: name,
    bankAccountNumber: String(8700000000 + n * 76543).slice(0, 10),
    nikKtp: '64' + String(71000000000000 + n * 1234567).slice(0, 14),
    npwp: `0${n % 9 + 1}.${String(100 + n)}.${String(200 + n)}.5-${400 + n}.000`,
    bpjsTkNumber: '000' + String(2847192841 + n * 37),
    bpjsKesNumber: '000' + String(1928374821 + n * 53),
    avatar: initialsAvatar(name),
    passwordHash: hash,
    mustChangePassword: true,
    leaveBalance: 12,
    active: true,
    familyMembers: [],
    emergencyContactName: 'Keluarga ' + name.split(' ').slice(-1)[0],
    emergencyContactPhone: '08' + String(1300000000 + n * 98777).slice(0, 10),
    emergencyContactRel: 'Keluarga',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
  added++;
});
writeFileSync(EMP, JSON.stringify(employees, null, 1));

// Profil perusahaan → perusahaan batu bara (nama hanya bila belum diganti user)
if (existsSync(SET)) {
  const settings = JSON.parse(readFileSync(SET, 'utf8'));
  let row = settings.find(s => s.id === 'company-profile');
  if (!row) { row = { id: 'company-profile' }; settings.push(row); }
  row.companyName = 'PT Bara Energi Nusantara';
  row.companyNpwp = row.companyNpwp || '';
  writeFileSync(SET, JSON.stringify(settings, null, 1));
}

// Master jabatan tambang
if (existsSync(POS)) {
  const positions = JSON.parse(readFileSync(POS, 'utf8'));
  const titles = [...new Set(ROSTER.map(r => [r[4], r[3]]).map(JSON.stringify))].map(JSON.parse);
  for (const [name, dept] of titles) {
    if (!positions.some(p => p.name === name)) {
      positions.push({ id: 'pos_' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40), name, department: dept, createdAt: new Date().toISOString() });
    }
  }
  writeFileSync(POS, JSON.stringify(positions, null, 1));
}

const roles = {};
for (const e of employees) roles[e.role] = (roles[e.role] || 0) + 1;
console.log(`Seed selesai: +${added} karyawan baru. Total pengguna sekarang: ${employees.length}`);
console.log('Peran:', JSON.stringify(roles));
console.log('Cadangan data lama: data/employees.json.bak-' + stamp);
