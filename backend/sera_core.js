// SeraCore - Mini Web & API Framework built from scratch using Node.js builtins (http, url, path, fs, crypto)
const http = require('http');
const url = require('url');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const requestContext = require('./request_context');

const TRUSTED_ORIGINS = new Set((process.env.TRUSTED_ORIGINS || 'http://localhost:3000,http://localhost:8080').split(',').map(s => s.trim()).filter(Boolean));

class SeraApp {
  constructor() {
    this.routes = [];
    this.middlewares = [];
    this.staticDirs = [];
    this.contextResolver = null;
  }

  // Dipanggil server.js: fn(req) -> 'demo' | 'real'. Satu request penuh
  // (middleware + handler) dibungkus requestContext.run() agar routing database
  // per-request berlaku untuk semua db.* di dalamnya.
  setContextResolver(fn) {
    this.contextResolver = fn;
  }

  use(fn) {
    if (typeof fn === 'function') {
      this.middlewares.push(fn);
    }
  }

  static(routePrefix, dirPath) {
    this.staticDirs.push({ prefix: routePrefix, dir: path.resolve(dirPath) });
  }

  addRoute(method, pathPattern, ...handlers) {
    // Convert path pattern like /api/requests/:id to regex
    const paramNames = [];
    const regexPattern = pathPattern.replace(/:([a-zA-Z0-9_]+)/g, (_, paramName) => {
      paramNames.push(paramName);
      return '([^\\/]+)';
    });
    const regex = new RegExp(`^${regexPattern}$`);
    this.routes.push({
      method: method.toUpperCase(),
      pattern: pathPattern,
      regex,
      paramNames,
      handlers
    });
  }

  get(path, ...handlers) { this.addRoute('GET', path, ...handlers); }
  post(path, ...handlers) { this.addRoute('POST', path, ...handlers); }
  put(path, ...handlers) { this.addRoute('PUT', path, ...handlers); }
  patch(path, ...handlers) { this.addRoute('PATCH', path, ...handlers); }
  delete(path, ...handlers) { this.addRoute('DELETE', path, ...handlers); }

  async _parseBody(req) {
    return new Promise((resolve, reject) => {
      const contentType = req.headers['content-type'] || '';
      let bodyData = '';
      req.on('data', chunk => {
        bodyData += chunk.toString();
        if (bodyData.length > 5 * 1024 * 1024) {
          req.destroy();
          reject(new Error('Payload Too Large'));
        }
      });
      req.on('end', () => {
        if (!bodyData) {
          resolve({});
          return;
        }
        if (contentType.includes('application/json')) {
          try {
            resolve(JSON.parse(bodyData));
          } catch (e) {
            reject(new Error('Invalid JSON body'));
          }
        } else if (contentType.includes('application/x-www-form-urlencoded')) {
          const parsed = new URLSearchParams(bodyData);
          const obj = {};
          for (const [key, value] of parsed.entries()) {
            obj[key] = value;
          }
          resolve(obj);
        } else {
          resolve({ raw: bodyData });
        }
      });
      req.on('error', reject);
    });
  }

  _serveStatic(req, res, pathname) {
    for (const s of this.staticDirs) {
      if (pathname === s.prefix || pathname.startsWith(s.prefix + '/') || s.prefix === '/') {
        let relative = pathname === s.prefix ? '' : pathname.slice(s.prefix.length);
        if (relative.startsWith('/')) relative = relative.slice(1);
        if (!relative) relative = 'index.html';
        
        const filePath = path.join(s.dir, relative);
        // Security check against directory traversal
        if (!filePath.startsWith(s.dir)) continue;

        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          const mimeTypes = {
            '.html': 'text/html; charset=UTF-8',
            '.css': 'text/css; charset=UTF-8',
            '.js': 'application/javascript; charset=UTF-8',
            '.json': 'application/json; charset=UTF-8',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.svg': 'image/svg+xml',
            '.ico': 'image/x-icon',
            '.webmanifest': 'application/manifest+json'
          };
          const contentType = mimeTypes[ext] || 'application/octet-stream';
          res.writeHead(200, {
            'Content-Type': contentType,
            'Cache-Control': 'no-cache'
          });
          fs.createReadStream(filePath).pipe(res);
          return true;
        }
      }
    }
    return false;
  }

  listen(port, callback) {
    const server = http.createServer((req, res) => {
      // Satu request penuh dibungkus konteks database (demo/real) bila resolver diset.
      const handle = async () => {
      // Security headers and restricted CORS
      const origin = req.headers.origin;
      if (origin && TRUSTED_ORIGINS.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      // Deep scan 1 Nov 2026: HSTS (browser wajib HTTPS untuk domain ini
      // selama 1 tahun) + Permissions-Policy (kamera & lokasi hanya origin
      // sendiri karena presensi membutuhkannya; mikrofon dimatikan).
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
      // The application architecture renders views with inline event handlers
      // (onclick/onsubmit) and inline styles from its own templates, so the CSP
      // must allow same-origin inline script/style — a bare default-src 'self'
      // silently disables every button and form in the UI. External images are
      // limited to https (avatars) and data: URIs (selfie/proof uploads).
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'self'");
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      // Enhanced Response object
      res.json = (data, statusCode = 200) => {
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };

      res.error = (message, statusCode = 400, details = null) => {
        // Error tracking (A10): hanya 5xx yang dicatat — 4xx adalah kesalahan
        // klien, bukan kerusakan server. Hook disetel server.js; tanpa hook,
        // perilaku persis seperti sebelumnya. Pesan dipotong, tanpa body/token.
        if (statusCode >= 500 && errorHook) {
          try { errorHook({ time: new Date().toISOString(), kind: 'api', path: req.pathname || '', status: statusCode, message: String(message).slice(0, 300) }); } catch (_) {}
        }
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message, details }));
      };

      res.success = (data, message = 'Success', statusCode = 200) => {
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message, data }));
      };

      try {
        const parsedUrl = url.parse(req.url, true);
        req.pathname = parsedUrl.pathname;
        req.query = parsedUrl.query;
        req.body = await this._parseBody(req);

        // Run middlewares
        let middlewareIdx = 0;
        const next = async () => {
          if (middlewareIdx < this.middlewares.length) {
            const mw = this.middlewares[middlewareIdx++];
            await mw(req, res, next);
          }
        };
        await next();

        // Check static files if not ended
        if (res.writableEnded) return;

        // Route matching
        let matched = false;
        for (const r of this.routes) {
          if (r.method === req.method) {
            const match = req.pathname.match(r.regex);
            if (match) {
              matched = true;
              req.params = {};
              r.paramNames.forEach((name, i) => {
                req.params[name] = decodeURIComponent(match[i + 1]);
              });

              // Execute handlers sequentially
              for (const h of r.handlers) {
                let calledNext = false;
                await h(req, res, () => { calledNext = true; });
                if (!calledNext || res.writableEnded) break;
              }
              break;
            }
          }
        }

        if (!matched && !res.writableEnded) {
          // Fallback to static check
          if (!this._serveStatic(req, res, req.pathname)) {
            // If request accepts HTML and looks like SPA route, fallback to index.html
            if (req.headers.accept && req.headers.accept.includes('text/html')) {
              for (const s of this.staticDirs) {
                const spaIndex = path.join(s.dir, 'index.html');
                if (fs.existsSync(spaIndex)) {
                  res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' });
                  fs.createReadStream(spaIndex).pipe(res);
                  return;
                }
              }
            }
            res.error('Route Not Found', 404);
          }
        }
      } catch (err) {
        console.error('Server Error:', err);
        // Handler yang melempar tanpa res.error sendiri juga tercatat (A10) —
        // hanya bila hasilnya 500 (400/413 adalah kesalahan klien).
        const is500 = !(err.message === 'Payload Too Large' || err.message === 'Invalid JSON body');
        if (is500 && errorHook) {
          try { errorHook({ time: new Date().toISOString(), kind: 'exception', path: req.pathname || '', status: 500, message: String(err.message || err).slice(0, 300) }); } catch (_) {}
        }
        if (!res.writableEnded) {
          res.error(err.message === 'Payload Too Large' || err.message === 'Invalid JSON body' ? err.message : 'Internal Server Error', err.message === 'Payload Too Large' ? 413 : err.message === 'Invalid JSON body' ? 400 : 500);
        }
      }
      };
      if (this.contextResolver) {
        const store = this.contextResolver(req) || 'real';
        return requestContext.run(store, handle);
      }
      return handle();
    });

    // Keamanan (deep scan 1 Nov 2026): aplikasi hanya boleh dijangkau lewat
    // reverse proxy lokal (Nginx) yang memberi TLS. Bind bawaan 127.0.0.1
    // menutup akses langsung publik ke port aplikasi (3000/3100) yang
    // melewati HTTPS dan memungkinkan pemalsuan X-Forwarded-For.
    // Override sadar risiko tersedia via env HOST bila benar-benar perlu.
    server.listen(port, process.env.HOST || '127.0.0.1', callback);
    return server;
  }
}

// Hook error tracking (A10): satu fungsi, dipanggil untuk 5xx + exception.
// Disetel server.js via SeraApp.setErrorHook; default null = tanpa efek.
let errorHook = null;
SeraApp.setErrorHook = fn => { errorHook = typeof fn === 'function' ? fn : null; };

module.exports = SeraApp;
