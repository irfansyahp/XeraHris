// Uji fitur Gelombang 21 Okt: pencarian global, tanda baca pengumuman,
// time-to-hire di analitik.
const BASE = process.env.BASE || 'http://localhost:3100';
let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('GAGAL: ' + m); passed++; console.log('  ok -', m); };
async function api(path, opts = {}, token) {
  const r = await fetch(BASE + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, json: j };
}
const login = async (email) => (await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password: 'CHANGE_ME_NOW' }) })).json.data.token;
const hr = await login('siti.hr@xerahrs.com');
const emp = await login('rian@xerahrs.com');
const J = (method, body) => ({ method, body: body ? JSON.stringify(body) : undefined });

// Pencarian global
let r = await api('/api/search?q=Rian', {}, hr);
ok(r.status === 200 && r.json.data.employees.some(e => e.id === 'emp_01'), 'pencarian HR menemukan karyawan');
r = await api('/api/search?q=Rian', {}, emp);
ok(r.json.data.employees.length === 1 && r.json.data.employees[0].id === 'emp_01', 'karyawan hanya menemukan dirinya pada pencarian karyawan');
ok(Array.isArray(r.json.data.candidates) && r.json.data.candidates.length === 0, 'karyawan tidak mendapat hasil kandidat');
r = await api('/api/search?q=x', {}, hr);
ok(r.json.data.employees.length === 0, 'kata kunci 1 huruf menghasilkan kosong');

// Tanda baca pengumuman
r = await api('/api/announcements', J('POST', { title: 'Pengumuman Uji Baca', content: 'Isi uji.', category: 'Umum', isPinned: false }), hr);
ok(r.status === 200, 'HR menerbitkan pengumuman uji');
const annId = r.json.data.id;
r = await api('/api/announcements', {}, emp);
const before = r.json.data.find(a => a.id === annId);
ok(before && before.readByMe === false && before.readCount === 0, 'pengumuman baru: belum dibaca, hitungan 0');
r = await api(`/api/announcements/${annId}/read`, J('POST', {}), emp);
ok(r.status === 200 && r.json.data.readCount === 1 && r.json.data.readByMe === true, 'karyawan menandai sudah dibaca');
r = await api(`/api/announcements/${annId}/read`, J('POST', {}), emp);
ok(r.json.data.readCount === 1, 'menandai dua kali tetap dihitung satu orang');
r = await api('/api/announcements', {}, hr);
const after = r.json.data.find(a => a.id === annId);
ok(after.readCount === 1, 'HR melihat jangkauan baca = 1');

// Time-to-hire
r = await api('/api/recruitment', J('POST', { name: 'Kandidat Uji Hire', email: 'uji.hire@example.com', position: 'Staff Uji', stage: 'APPLIED' }), hr);
ok(r.status === 200, 'kandidat uji dibuat');
const candId = r.json.data.id;
r = await api(`/api/recruitment/${candId}`, J('PATCH', { stage: 'HIRED' }), hr);
ok(r.status === 200, 'kandidat diubah ke HIRED');
r = await api('/api/hr/analytics', {}, hr);
ok(r.json.data.recruitment.avgDaysToHire && typeof r.json.data.recruitment.avgDaysToHire.days === 'number' && r.json.data.recruitment.avgDaysToHire.sample >= 1, 'analitik memuat rata-rata waktu sampai HIRED + ukuran sampel');

console.log(`\nSEMUA LULUS: search-extras-test (${passed} assertion)`);
