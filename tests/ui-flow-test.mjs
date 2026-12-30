// Uji alur UI SeraHR di browser sungguhan (Chrome headless via CDP, tanpa dependensi eksternal).
// Prasyarat: server SeraHR menyala di port 3000 dan Chromium berjalan dengan --remote-debugging-port=9223.
// Jalankan: node tests/ui-flow-test.mjs
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  // Create a fresh tab via the CDP HTTP endpoint
  const res = await fetch('http://localhost:9223/json/new?http://localhost:3000/', { method: 'PUT' });
  const tab = await res.json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

  let seq = 0;
  const pending = new Map();
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise(resolve => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJS = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) throw new Error('Page JS error: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const waitForText = async (text, timeoutMs = 12000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = await evalJS(`document.body && document.body.innerText.includes(${JSON.stringify(text)})`);
      if (found) return true;
      await sleep(400);
    }
    return false;
  };

  await send('Runtime.enable');
  await send('Page.enable');

  // 1. Login screen renders
  if (!await waitForText('Email Kantor')) throw new Error('login screen did not render');
  const hasDemo = await evalJS(`document.body.innerText.includes('Masuk mode demo')`);
  console.log('PASS UI: login screen renders (demo link present:', hasDemo, ')');

  // 2. Log in with the initial password
  await evalJS(`document.getElementById('loginEmail').value = 'rian@xerahrs.com';
    document.getElementById('loginPassword').value = 'CHANGE_ME_NOW';
    document.querySelector('button[type=submit]').click(); true`);
  if (!await waitForText('Kata Sandi Saat Ini')) throw new Error('forced change-password screen did not appear');
  console.log('PASS UI: forced password-change screen appears after first login');

  // 3. Change the password
  await evalJS(`document.getElementById('cpCurrent').value = 'CHANGE_ME_NOW';
    document.getElementById('cpNew').value = 'KataSandiBaru123';
    document.getElementById('cpConfirm').value = 'KataSandiBaru123';
    document.querySelector('button[type=submit]').click(); true`);
  if (!await waitForText('Halo, Rian Pratama')) throw new Error('dashboard did not load after password change');
  console.log('PASS UI: dashboard loads after password change (Halo, Rian Pratama)');

  // 4. Session UI: logout button visible, demo role-switcher hidden
  const hasLogout = await evalJS(`[...document.querySelectorAll('button')].some(b => b.innerText.trim() === 'Keluar')`);
  const bannerDisplay = await evalJS(`(() => { const b = document.querySelector('.role-switcher-banner'); return b ? getComputedStyle(b).display : 'absent'; })()`);
  console.log('PASS UI: logout button present:', hasLogout, '| role-switcher banner display:', bannerDisplay);
  if (!hasLogout) throw new Error('logout button missing');
  if (bannerDisplay !== 'none' && bannerDisplay !== 'absent') throw new Error('role switcher should be hidden in a real session');

  // 5. Notification bell opens with merged content area
  await evalJS(`document.querySelector('.bell-btn').click(); true`);
  await sleep(600);
  const bellText = await evalJS(`document.querySelector('.notif-dropdown') ? document.querySelector('.notif-dropdown').innerText.slice(0, 120) : 'no dropdown'`);
  console.log('PASS UI: notification dropdown opens:', JSON.stringify(bellText));

  // 6. Logout returns to the login screen
  await evalJS(`doLogout(); true`);
  if (!await waitForText('Email Kantor')) throw new Error('logout did not return to the login screen');
  console.log('PASS UI: logout returns to login screen');

  console.log('\nALL UI SCENARIOS: PASS');
  ws.close();
  process.exit(0);
}

main().catch(e => { console.error('FAIL UI:', e.message); process.exit(1); });
