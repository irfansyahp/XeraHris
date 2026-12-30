const assert = require('assert');
const http = require('http');
const base = 'http://localhost:3000';
function request(path, options = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + path);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: options.method || 'GET', headers: { ...(options.body ? {'Content-Type':'application/json'} : {}), ...(options.headers || {}) } }, res => {
      let body=''; res.on('data', c => body += c); res.on('end', () => resolve({status:res.statusCode, body: body ? JSON.parse(body) : null, headers:res.headers}));
    });
    req.on('error', reject); if (options.body) req.write(JSON.stringify(options.body)); req.end();
  });
}
(async () => {
  let r = await request('/api/employees'); assert.equal(r.status, 401, 'employees must require auth');
  r = await request('/api/auth/login', {method:'POST', body:{email:'emp_01@invalid.local', password:'bad'}}); assert.equal(r.status, 401);
  r = await request('/api/auth/login', {method:'POST', body:{email:'rian@xerahrs.com', password:'password123'}}); assert.equal(r.status, 401, 'old plaintext password must not work');
  r = await request('/api/auth/login', {method:'POST', body:{email:'rian@xerahrs.com', password:'CHANGE_ME_NOW'}}); assert.equal(r.status, 200); assert.ok(r.body.data.token);
  const token=r.body.data.token;
  r = await request('/api/auth/me', {headers:{Authorization:`Bearer ${token}`}}); assert.equal(r.status, 200); assert.equal(r.body.data.id, 'emp_01');
  r = await request('/api/attendance/clock', {method:'POST', headers:{Authorization:`Bearer ${token}`}, body:{employeeId:'emp_admin', type:'IN'}}); assert.notEqual(r.status, 500);
  console.log('security smoke: PASS');
})().catch(e => { console.error(e.stack); process.exit(1); });
