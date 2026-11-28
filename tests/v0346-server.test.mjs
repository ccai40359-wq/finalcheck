import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { createMobileAccess } from '../desktop/src/main/mobile/mobile-access.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fc-mobile-server-'));
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  const server = createMobileAccess({
    dataRoot: root, staticDir: root, configFile: () => path.join(root, 'config.json'),
    env: { FINALCHECK_MOBILE_PORT: String(port) }
  });
  t.after(async () => {
    await server.stop();
    await fs.rm(root, { recursive: true, force: true });
  });
  const ipc = { handle() {}, removeHandler() {} };
  server.captureIpc(ipc);
  assert.equal((await server.apply()).running, true);
  let bearer;
  function request(route, payload, encoding = 'identity') {
    return new Promise((resolve, reject) => {
      const headers = { 'accept-encoding': encoding, 'content-type': 'application/json' };
      if (bearer) headers.authorization = `Bearer ${bearer}`;
      const req = http.request({
        host: '127.0.0.1', port, path: route, method: payload ? 'POST' : 'GET', headers, agent: false
      }, async (res) => {
        try {
          const chunks = [];
          for await (const chunk of res) chunks.push(chunk);
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
        } catch (error) { reject(error); }
      });
      req.on('error', reject);
      req.end(payload && JSON.stringify(payload));
    });
  }
  async function json(route, payload) {
    const res = await request(route, payload);
    assert.equal(res.status, 200);
    return JSON.parse(res.body);
  }
  ({ bearer } = await json('/api/pair', { token: server.issuePairCode().code, deviceId: 'test' }));
  assert.ok(bearer);
  return { root, ipc, server, request, json };
}

test('延迟 RPC 从完成开始保留十分钟，未领取的结果会自动释放', async (t) => {
  const { ipc, json, server } = await fixture(t);
  // 单独控制墙上时间和定时器，验证没有新请求也会真正释放结果。
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  async function start(name) {
    const work = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const channel = `finalcheck:${name}`;
    ipc.handle(channel, () => { entered.resolve(); return work.promise; });
    const response = json('/api/rpc', { channel, args: [] });
    await entered.promise;
    t.mock.timers.tick(20_000);
    const { deferred } = await response;
    assert.ok(deferred);
    return { ...work, lookup: () => json('/api/rpc-result', { id: deferred }) };
  }
  const first = await start('long-success');
  now += 601_000;
  t.mock.timers.tick(601_000);
  assert.deepEqual(await first.lookup(), { pending: true });
  first.resolve('finished');
  await new Promise(setImmediate);
  now += 599_999;
  t.mock.timers.tick(599_999);
  for (const result of await Promise.all([first.lookup(), first.lookup()])) {
    assert.deepEqual(result, { ok: true, result: 'finished' });
  }

  const second = await start('long-error');
  now += 601_000;
  second.reject(new Error('deferred failure'));
  await new Promise(setImmediate);
  assert.deepEqual(await second.lookup(), { ok: false, error: 'deferred failure' });

  const abandoned = await start('abandoned');
  const large = 'x'.repeat(150_000);
  abandoned.resolve(large);
  await new Promise(setImmediate);
  let replaySeq;
  for (let seq = 1; seq <= 16; seq++) {
    const event = await json('/api/event', { seq });
    if (event.result === large) { replaySeq = seq; break; }
  }
  assert.ok(replaySeq, 'large completed result must be recoverable from the event stream');
  // 保持 Date.now() 不变，排除「直到下一次查询才按时间清理」。
  t.mock.timers.tick(600_000);
  assert.match((await abandoned.lookup()).error, /过期/);
  assert.equal((await json('/api/event', { seq: replaySeq })).gone, true);

  const stopped = await start('stopped');
  await server.stop();
  await server.apply();
  stopped.resolve('old server');
  await new Promise(setImmediate);
  assert.match((await stopped.lookup()).error, /过期/);
});

test('4 MiB 动态和静态 gzip 可与 ping 并行，静态压缩缓存共享且同长度替换后更新', { timeout: 15_000 }, async (t) => {
  const { root, ipc, request, json } = await fixture(t);
  const body = crypto.randomBytes(3 * 1024 * 1024).toString('base64');
  ipc.handle('finalcheck:large-output', () => body);
  const args = { channel: 'finalcheck:large-output', args: [] };
  await fs.mkdir(path.join(root, 'assets'));
  const file = path.join(root, 'assets', 'bundle.js');
  await fs.writeFile(file, body);
  const asset = () => request('/assets/bundle.js', undefined, 'gzip');
  const originalGzip = zlib.gzip;
  let entered = Promise.withResolvers();
  let release = Promise.withResolvers();
  let calls = 0;
  t.mock.method(zlib, 'gzip', (buf, options, callback) => {
    calls++;
    entered.resolve();
    const gate = release.promise;
    originalGzip(buf, options, (error, data) => { gate.then(() => callback(error, data)); });
  });
  t.after(() => release.resolve());
  function checkGzip(res) {
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.equal(res.headers.vary, 'accept-encoding');
    assert.equal(Number(res.headers['content-length']), res.body.length);
    return zlib.gunzipSync(res.body).toString();
  }

  const rpc = request('/api/rpc', args, 'gzip');
  await entered.promise;
  assert.equal((await json('/api/ping')).ok, true);
  release.resolve();
  const dynamic = await rpc;
  assert.equal(JSON.parse(checkGzip(dynamic)).result, body);
  assert.equal(dynamic.headers['cache-control'], 'no-store');

  entered = Promise.withResolvers();
  release = Promise.withResolvers();
  const first = asset();
  const concurrent = asset();
  await entered.promise;
  assert.equal((await json('/api/ping')).ok, true);
  release.resolve();
  for (const response of await Promise.all([first, concurrent, asset()])) {
    assert.equal(checkGzip(response), body);
    assert.match(response.headers['cache-control'], /immutable/);
  }
  assert.equal(calls, 2, '一次动态压缩 + 一次静态压缩');

  const replacement = 'Z'.repeat(body.length);
  await fs.writeFile(file, replacement);
  assert.equal(checkGzip(await asset()), replacement);
  assert.equal(calls, 3);
  const plain = await request('/assets/bundle.js', undefined, '*;q=1, gzip;q=0');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.headers.vary, 'accept-encoding');
  assert.equal(plain.body.toString(), replacement);
});

test('gzip 失败时返回完整原文，静态缓存允许重试', async (t) => {
  const { root, request, ipc } = await fixture(t);
  const page = '<html>' + 'text'.repeat(1000);
  ipc.handle('finalcheck:output', () => page);
  await fs.writeFile(path.join(root, 'index.html'), page);
  const failed = t.mock.method(zlib, 'gzip', (_body, _options, callback) => setImmediate(callback, new Error('compression failed')));
  const rpc = await request('/api/rpc', { channel: 'finalcheck:output', args: [] }, 'gzip');
  assert.equal(rpc.headers['content-encoding'], undefined);
  assert.deepEqual(JSON.parse(rpc.body), { ok: true, result: page });
  const plain = await request('/', undefined, 'gzip');
  assert.equal(plain.status, 200);
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.body.toString(), page);
  failed.mock.restore();
  const recovered = await request('/', undefined, 'gzip');
  assert.equal(recovered.headers['content-encoding'], 'gzip');
  assert.equal(zlib.gunzipSync(recovered.body).toString(), page);
});
