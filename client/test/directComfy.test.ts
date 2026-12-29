import './shim.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { directApi, directMediaNeedsFetch, jobOutcome, reconcileJobs, subscribeDirectRealtime } from '../src/native/directComfy.ts';
import { getLocalHistory, saveLocalHistory, saveLocalServers } from '../src/native/localStore.ts';
import { compileBuiltinTemplate } from '../src/native/workflowEngine.ts';

const server = (over = {}) => ({
  id: 's1', name: 'pc', url: 'http://pc:8188', authType: 'none', authHeaderName: '', authToken: '',
  extraHeaders: {}, isDemo: false, isDefault: true, ...over,
}) as any;
const job = (promptId: string, status = 'queued') => ({ id: promptId, promptId, serverId: 's1', status, outputs: [] }) as any;
const img = (filename: string, type = 'output') => ({ images: [{ filename, subfolder: '', type }] });

let queue: any;
let history: Record<string, any>;
let posts: [string, any][];
globalThis.WebSocket = class { close() {} } as any;
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const path = new URL(url).pathname;
  if (init?.method === 'POST') {
    posts.push([path, JSON.parse(String(init.body))]);
    return new Response('');
  }
  if (path === '/queue') return Response.json(queue);
  const id = path.split('/').pop()!;
  return Response.json(history[id] ? { [id]: history[id] } : {});
}) as any;

beforeEach(() => {
  queue = { queue_running: [], queue_pending: [] };
  history = {};
  posts = [];
  saveLocalServers([server()]);
  saveLocalHistory([]);
});

test('文生圖 denoise 固定為 1，圖生圖才採用設定值', () => {
  const p = { prompt: 'x', denoise: 0.65, inputImage: 'a.png' };
  assert.equal(compileBuiltinTemplate('txt2img', p).promptGraph['3'].inputs.denoise, 1);
  assert.equal(compileBuiltinTemplate('img2img', p).promptGraph['3'].inputs.denoise, 0.65);
});

test('任務結果：合併多個輸出節點、略過 temp、分辨失敗與中斷', () => {
  const done = jobOutcome({ outputs: { 1: img('t.png', 'temp'), 2: img('a.png'), 3: img('b.png') } });
  assert.deepEqual([done.status, done.outputs.map((o) => o.filename)], ['completed', ['a.png', 'b.png']]);
  const failed = { outputs: { 2: img('a.png') }, status: { status_str: 'error', messages: [['execution_error', { exception_message: 'OOM' }]] } };
  assert.deepEqual([jobOutcome(failed).status, jobOutcome(failed).error], ['error', 'OOM']);
  assert.equal(jobOutcome({ status: { status_str: 'error', messages: [['execution_interrupted', {}]] } }).status, 'cancelled');
});

test('補回斷線期間的結果，而且每個任務只通知一次', async () => {
  saveLocalHistory([job('run'), job('wait'), job('done', 'running'), job('gone')]);
  queue = { queue_running: [[0, 'run']], queue_pending: [[1, 'wait']] };
  history.done = { outputs: { 2: img('a.png') }, status: { status_str: 'success' } };
  const events: any[] = [];
  const stop = subscribeDirectRealtime('s1', (e) => events.push([e.type, e.promptId]));
  await Promise.all([reconcileJobs('s1'), reconcileJobs('s1')]);
  stop();
  assert.deepEqual(getLocalHistory().map((h) => h.status), ['running', 'queued', 'completed', 'cancelled']);
  assert.deepEqual(events, [['job_completed', 'done'], ['job_cancelled', 'gone']]);
});

test('中斷只影響自己的任務', async () => {
  queue = { queue_running: [[0, 'other']], queue_pending: [[1, 'mine']] };
  await directApi.interrupt('s1', 'mine');
  assert.deepEqual(posts, [['/queue', { delete: ['mine'] }]]);
  posts = [];
  await directApi.interrupt('s1', 'finished');
  assert.deepEqual(posts, []);
  await directApi.interrupt('s1', 'other');
  assert.deepEqual(posts, [['/interrupt', { prompt_id: 'other' }]]);
});

test('https 或需要驗證的主機改用下載顯示媒體', () => {
  assert.equal(directMediaNeedsFetch('s1'), false);
  for (const over of [{ url: 'https://x.example' }, { authType: 'bearer', authToken: 't' }, { extraHeaders: { 'CF-Access-Client-Id': 'a' } }]) {
    saveLocalServers([server(over)]);
    assert.equal(directMediaNeedsFetch('s1'), true);
  }
});

test('空間不足時：設定報錯，歷史紀錄縮減後保留最新', () => {
  const real = localStorage.setItem;
  localStorage.setItem = (k, v) => {
    if (v.length > 400) throw new Error('quota');
    real(k, v);
  };
  try {
    assert.throws(() => saveLocalServers(Array(9).fill(server())), /空間不足/);
    saveLocalHistory(Array.from({ length: 40 }, (_, i) => job(`j${i}`)));
    assert.equal(getLocalHistory()[0].promptId, 'j0');
  } finally {
    localStorage.setItem = real;
  }
});
