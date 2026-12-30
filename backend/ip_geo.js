// ============================================================================
// IP LOOKUP / GEOLOKASI untuk audit log & event keamanan (perintah user
// 29 Okt 2026: "tambahkan ip look up dan catat akses dari mana ... lokasinya
// ya di catat, biar kita tau siapa yang coba bobol").
//
// Cara kerja:
// - Setiap IP yang tercatat di audit log / event keamanan diperkaya dengan
//   lokasi (kota, provinsi, negara) + ISP/organisasi dari layanan ip-api.com
//   (tanpa kunci API; batas 45 req/menit per IP sumber — aman karena hasil
//   disimpan di cache persisten, satu IP hanya pernah di-lookup sekali).
// - Cache: memori + file ../data/ip_geo_cache.json (bertahan antar restart;
//   data/ tidak pernah ditimpa deploy). TTL 30 hari.
// - IP privat/reserved (LAN, localhost, VPN lokal) tidak dikirim ke layanan
//   luar — langsung ditandai "Jaringan lokal / privat".
// - Pengayaan terjadi SAAT DATA DIBACA (endpoint audit-log & security) plus
//   pemanasan cache saat event dicatat, supaya event lama (sebelum fitur ini
//   ada) ikut tampil lokasinya tanpa perlu migrasi file audit.
// - Kegagalan lookup (layanan luar mati/timeout) TIDAK PERNAH menggagalkan
//   request utama: baris tampil tanpa lokasi dan lookup dicoba lagi nanti
//   (kegagalan tidak di-cache).
// ============================================================================
const http = require('http');
const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(__dirname, '../data/ip_geo_cache.json');
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 3000;

const cache = new Map(); // ip -> { geo, at }
try {
  const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  for (const [ip, entry] of Object.entries(raw || {})) {
    if (entry && entry.geo) cache.set(ip, entry);
  }
} catch (_) { /* cache belum ada = mulai kosong */ }

let saveTimer = null;
function persistCache() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const obj = {};
      for (const [ip, entry] of cache) obj[ip] = entry;
      fs.writeFileSync(CACHE_FILE, JSON.stringify(obj), 'utf8');
    } catch (_) { /* cache gagal tulis tidak boleh menjatuhkan server */ }
  }, 500);
}

// Entri audit lama menyimpan IP socket mentah berbentuk "::ffff:127.0.0.1"
// (dari masa sebelum clientIp menelanjangi prefiks itu) — normalkan dulu.
function normalizeIp(ip) {
  let s = String(ip || '').trim();
  if (s.startsWith('::ffff:')) s = s.slice(7);
  return s;
}

function isPrivateIp(ip) {
  const s = normalizeIp(ip);
  if (!s || s === 'unknown') return true;
  if (s === '::1' || s.startsWith('fe80:') || s.startsWith('fc') || s.startsWith('fd')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return false; // bukan IPv4 valid -> perlakukan sebagai publik, API yang menilai
  const a = Number(m[1]); const b = Number(m[2]);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true; // link-local
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT (termasuk Tailscale 100.64/10)
  return false;
}

function privateGeo(ip) {
  return {
    ip, private: true, country: '', countryCode: '', regionName: '', city: '',
    isp: '', org: '', as: '', timezone: '', lat: null, lon: null,
    label: 'Jaringan lokal / privat'
  };
}

function geoLabel(geo) {
  if (!geo) return '';
  if (geo.label) return geo.label;
  const parts = [geo.city, geo.regionName, geo.country].filter(Boolean)
    .filter((v, i, arr) => arr.indexOf(v) === i);
  return parts.join(', ');
}

function cachedGeo(ip) {
  const entry = cache.get(normalizeIp(ip));
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) return null;
  return entry.geo;
}

function fetchGeo(ip) {
  return new Promise((resolve) => {
    const fields = 'status,message,country,countryCode,regionName,city,timezone,isp,org,as,lat,lon,query';
    const url = `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=${fields}`;
    let req;
    try {
      req = http.get(url, { timeout: LOOKUP_TIMEOUT_MS }, (resp) => {
        let body = '';
        resp.on('data', (chunk) => { body += chunk; });
        resp.on('end', () => {
          try {
            const j = JSON.parse(body);
            if (j.status !== 'success') return resolve(null);
            const geo = {
              ip, private: false,
              country: j.country || '', countryCode: j.countryCode || '',
              regionName: j.regionName || '', city: j.city || '',
              isp: j.isp || '', org: j.org || '', as: j.as || '',
              timezone: j.timezone || '',
              lat: typeof j.lat === 'number' ? j.lat : null,
              lon: typeof j.lon === 'number' ? j.lon : null
            };
            geo.label = geoLabel(geo);
            resolve(geo);
          } catch (_) { resolve(null); }
        });
      });
    } catch (_) { return resolve(null); }
    req.on('timeout', () => { try { req.destroy(); } catch (_) {} resolve(null); });
    req.on('error', () => resolve(null));
  });
}

const inflight = new Map(); // ip -> Promise<geo|null> (dedupe lookup bersamaan)
async function lookupGeo(ip) {
  const key = normalizeIp(ip);
  if (!key || key === 'unknown') return null;
  const hit = cachedGeo(key);
  if (hit) return hit;
  if (isPrivateIp(key)) {
    const geo = privateGeo(key);
    cache.set(key, { geo, at: Date.now() });
    persistCache();
    return geo;
  }
  if (inflight.has(key)) return inflight.get(key);
  const p = fetchGeo(key).then((geo) => {
    inflight.delete(key);
    if (geo) { cache.set(key, { geo, at: Date.now() }); persistCache(); }
    return geo;
  });
  inflight.set(key, p);
  return p;
}

// Pemanasan cache tanpa memblokir pencatatan event.
function warm(ip) {
  lookupGeo(ip).catch(() => {});
}

// Tambahkan field geo + location ke setiap baris yang punya .ip.
// Baris yang gagal di-lookup dibiarkan tanpa lokasi (dicoba lagi lain kali).
async function enrichRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  const ips = [...new Set(rows.map(r => String((r && r.ip) || '').trim()).filter(Boolean))];
  await Promise.all(ips.map(ip => lookupGeo(ip).catch(() => null)));
  for (const r of rows) {
    if (!r || !r.ip) continue;
    const geo = cachedGeo(r.ip);
    if (geo) { r.geo = geo; r.location = geoLabel(geo); }
  }
  return rows;
}

module.exports = { lookupGeo, cachedGeo, enrichRows, warm, geoLabel, isPrivateIp };
