import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const PORT = 3998;
const base = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
let proc;
let cookie = '';

const call = (route, { method = 'GET', body, headers = {} } = {}) =>
  fetch(base + route, {
    method,
    headers: { 'Content-Type': 'application/json', cookie, ...headers },
    body: body && JSON.stringify(body),
  });
const login = (password) => call('/api/auth/login', { method: 'POST', body: { password } });
const rawRequest = (text) =>
  new Promise((resolve) => {
    const s = net.connect(PORT, '127.0.0.1', () => s.write(text));
    s.on('data', () => {});
    s.on('close', resolve);
    s.on('error', resolve);
    setTimeout(() => s.destroy(), 1000);
  });

before(async () => {
  proc = spawn(process.execPath, ['src/index.js'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...process.env, PORT, DATA_DIR: dataDir, APP_PASSWORD: '' },
  });
  for (let i = 0; i < 100; i++) {
    if (await call('/api/health').then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('後端沒有啟動');
});
after(() => {
  proc.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('主機的密鑰不會傳到瀏覽器，存回遮罩值也不會弄丟', async () => {
  const headers = { 'CF-Access-Client-Secret': 'real-secret' };
  const { server } = await (await call('/api/servers', { method: 'POST', body: { name: 'a', url: 'http://127.0.0.1:1', extraHeaders: headers } })).json();
  assert.doesNotMatch(await (await call('/api/servers')).text(), /real-secret/);
  await call(`/api/servers/${server.id}`, { method: 'PUT', body: { name: 'b', extraHeaders: server.extraHeaders } });
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'servers.json'), 'utf8')).find((s) => s.id === server.id);
  assert.deepEqual([saved.name, saved.extraHeaders], ['b', headers]);
});

test('示範素材支援 Range，超出範圍不會讓後端當掉', async () => {
  const view = '/api/comfy/view?serverId=demo-simulator&filename=demo_taipei.jpg';
  assert.equal((await call(view, { headers: { Range: 'bytes=0-9' } })).status, 206);
  assert.equal((await call(view, { headers: { Range: 'bytes=999999999-' } })).status, 416);
});

test('格式錯誤的請求回 JSON 錯誤', async () => {
  const res = await fetch(`${base}/api/servers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error);
});

test('登入鎖：換密碼會登出舊裝置、壞 cookie 不會當掉、連錯會鎖定', async () => {
  const setPassword = (password) => call('/api/auth/password', { method: 'POST', body: { password } });
  const cookieOf = (res) => res.headers.get('set-cookie').split(';')[0];
  const first = cookieOf(await setPassword('one'));
  cookie = first;
  const second = cookieOf(await setPassword('two'));
  assert.equal((await call('/api/servers')).status, 401);
  cookie = second;
  assert.equal((await call('/api/servers')).status, 200);

  const upgrade = (host, extra) => `GET /ws/comfy HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${extra}\r\n\r\n`;
  await rawRequest(upgrade('x', 'Cookie: a=%'));
  await rawRequest(upgrade('[bad', 'X: 1'));
  assert.equal((await call('/api/health')).status, 200);

  for (let i = 0; i < 5; i++) assert.equal((await login('bad')).status, 401);
  assert.equal((await login('two')).status, 429);
});
