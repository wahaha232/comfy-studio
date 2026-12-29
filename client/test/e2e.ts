// 對真實 ComfyUI 驗證 App 直連模組與後端：COMFY_URL=http://127.0.0.1:8188 node test/e2e.ts
import './shim.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { directApi, fetchDirectMedia, reconcileJobs, subscribeDirectRealtime } from '../src/native/directComfy.ts';
import { getLocalHistory } from '../src/native/localStore.ts';

const url = process.env.COMFY_URL!;
let color = Math.floor(Math.random() * 1e6);
// 不需要模型的工作流；每次換顏色避免被 ComfyUI 快取
const graph = (saves = 1, size = 64) => ({
  1: { class_type: 'EmptyImage', inputs: { width: size, height: size, batch_size: 1, color: color++ } },
  ...Object.fromEntries(Array.from({ length: saves }, (_, i) => [
    i + 2, { class_type: 'SaveImage', inputs: { filename_prefix: `e2e_${i}`, images: ['1', 0] } },
  ])),
});
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 60000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
  }
  throw new Error(`逾時：${what}`);
}
const step = (name: string) => console.log(`✔ ${name}`);

const { server } = await directApi.createServer({ name: 'real', url, isDefault: true });
const id = server.id;
assert.equal((await directApi.testServer({ serverId: id })).ok, true);
assert.ok((await directApi.getModels(id)).samplers.includes('euler'));
step('連線與模型清單');

const submit = async (g: any) => {
  const { workflow } = await directApi.createWorkflow({ name: 'wf', mediaType: 'image', apiJson: g, fields: [] });
  return (await directApi.submitPrompt({ serverId: id, mode: 'custom', workflowId: workflow.id })).promptId;
};
const statusOf = (pid: string) => getLocalHistory().find((h) => h.promptId === pid)!.status;
const finished = (pid: string) => until(pid, () => !['queued', 'running'].includes(statusOf(pid)));

const missed = await submit(graph());
await until('主機執行完成', async () => (await (await fetch(`${url}/history/${missed}`)).json())[missed]);
assert.equal(statusOf(missed), 'queued');
await reconcileJobs(id);
assert.equal(statusOf(missed), 'completed');
step('沒有 WebSocket 時補回結果');

const events: any[] = [];
const stop = subscribeDirectRealtime(id, (e) => events.push(e));
await until('WebSocket 連線', () => events.some((e) => e.type === 'bridge_status' && e.connected));
const multi = await submit(graph(2));
await finished(multi);
await new Promise((r) => setTimeout(r, 1000));
const done = events.filter((e) => e.type === 'job_completed' && e.promptId === multi);
assert.equal(done.length, 1);
assert.equal(done[0].outputs.length, 2);
assert.ok(events.some((e) => e.type === 'execution_start' && e.promptId === multi));
step('多輸出任務只通知一次且輸出完整');

const media = await fetchDirectMedia(id, done[0].outputs[0]);
const png = await media.blob();
assert.equal(media.headers.get('content-type'), 'image/png');
const up = await directApi.uploadMedia(id, new File([png], 'a.png', { type: 'image/png' }));
const reused = await submit({
  1: { class_type: 'LoadImage', inputs: { image: up.name } },
  2: { class_type: 'SaveImage', inputs: { filename_prefix: 'e2e_up', images: ['1', 0] } },
});
await finished(reused);
assert.equal(statusOf(reused), 'completed');
step('下載作品並上傳回去使用');

await assert.rejects(submit({ 1: { class_type: 'NoSuchNode', inputs: {} } }), /拒絕了工作流/);
step('不合法的工作流會回報錯誤');

const running = await submit(graph(6, 4096));
const pending = await submit(graph());
await until('第一個任務開始', () => statusOf(running) === 'running');
await directApi.interrupt(id, pending);
assert.equal(statusOf(pending), 'cancelled');
assert.equal(statusOf(running), 'running');
step('取消排隊中的任務不會影響執行中的任務');
await directApi.interrupt(id, running);
await finished(running);
assert.equal(statusOf(running), 'cancelled');
step('中斷執行中的任務');
stop();

const port = 3999;
const base = `http://127.0.0.1:${port}`;
const web = spawn(process.execPath, ['src/index.js'], {
  cwd: join(import.meta.dirname, '../../server'),
  env: { ...process.env, PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), 'cs-')), COMFYUI_DEFAULT_URL: url },
  stdio: 'inherit',
});
try {
  await until('後端啟動', () => fetch(`${base}/api/health`).then((r) => r.ok, () => false));
  const post = async (path: string, body: any) => {
    const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(res.ok, `${path} ${res.status}`);
    return res.json();
  };
  const { workflow } = await post('/api/workflows', { name: 'wf', apiJson: graph(2) });
  const { promptId } = await post('/api/comfy/prompt', { serverId: 'home-pc', mode: 'custom', workflowId: workflow.id });
  const item = await until('後端任務完成', async () => {
    const { items } = await (await fetch(`${base}/api/history`)).json();
    return items.find((h: any) => h.promptId === promptId && h.status === 'completed');
  });
  assert.equal(item.outputs.length, 2);
  const view = await fetch(`${base}/api/comfy/view?${new URLSearchParams({ serverId: 'home-pc', ...item.outputs[0] })}`);
  assert.equal(view.status, 200);
  assert.ok((await view.arrayBuffer()).byteLength > 0);
  step('後端代理模式');
} finally {
  web.kill();
}
process.exit(0);
