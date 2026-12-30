// Perbaikan foto profil: ganti semua avatar URL eksternal (Unsplash/Pravatar —
// sering gagal dimuat) menjadi avatar inisial lokal berbentuk data-URI SVG.
// Tidak butuh internet, tampil konsisten di web, mobile, slip & kartu ID.
// Jalankan dari folder aplikasi:  node scripts/fix-avatars.mjs
// Idempoten: avatar yang sudah data-URI dilewati. Cadangan otomatis dibuat.
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'fs';

const EMP = 'data/employees.json';
if (!existsSync(EMP)) { console.error('Jalankan dari folder aplikasi (data/employees.json tidak ditemukan).'); process.exit(1); }

export function initialsAvatar(name) {
  const PALETTE = ['#0171bf', '#009487', '#29246c', '#f15b4b', '#d97706', '#0ea5e9'];
  const words = String(name || '?').replace(/[^A-Za-z ]/g, ' ').trim().split(/\s+/).filter(Boolean);
  const initials = ((words[0] || '?')[0] + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
  let h = 0;
  for (const c of String(name || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const bg = PALETTE[h % PALETTE.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="150"><rect width="150" height="150" fill="${bg}"/><text x="75" y="94" font-family="Arial, Helvetica, sans-serif" font-size="58" font-weight="700" fill="#ffffff" text-anchor="middle">${initials}</text></svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

const isMain = process.argv[1] && process.argv[1].endsWith('fix-avatars.mjs');
if (isMain) {
  const employees = JSON.parse(readFileSync(EMP, 'utf8'));
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  copyFileSync(EMP, `data/employees.json.bak-avatar-${stamp}`);
  let fixed = 0;
  for (const e of employees) {
    if (!e.avatar || /^https?:\/\//i.test(e.avatar)) { e.avatar = initialsAvatar(e.name); fixed++; }
  }
  writeFileSync(EMP, JSON.stringify(employees, null, 1));
  console.log(`Avatar diperbaiki: ${fixed} dari ${employees.length} karyawan kini memakai inisial lokal.`);
  console.log('Cadangan: data/employees.json.bak-avatar-' + stamp);
}
