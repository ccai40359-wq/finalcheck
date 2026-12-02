import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDurableRuns, durableOutcome } from '../desktop/src/main/durable-runs.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fc-durable-runs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let time = 1_000;
  return {
    root,
    snapshot: path.join(root, 'durable-runs.json'),
    clock: (value) => { time = value; },
    open: () => createDurableRuns({ getDataRoot: () => root, now: () => time }),
  };
}

function input(id, sessionId, fields = {}) {
  return { id, sessionId, prompt: `prompt ${id}`, ...fields };
}

test('concurrent duplicate enqueue produces one stable record across restart and completion', async (t) => {
  const env = await fixture(t);
  const store = await env.open();
  const created = await Promise.all(Array.from({ length: 12 }, () => store.enqueue(input('timer:123', 'a'))));
  assert.equal(created.filter((run) => !run.duplicate).length, 1);
  const first = await store.claim();
  assert.equal(first.attempts, 1);
  const persisted = JSON.parse(await readFile(env.snapshot, 'utf8'));
  assert.equal(persisted.runs[0].status, 'running');
  await store.finish(first.id, { status: 'completed', result: { ok: true } });

  const reopened = await env.open();
  const duplicate = await reopened.enqueue(input('timer:123', 'b'));
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.sessionId, 'a');
  assert.equal(duplicate.status, 'completed');
  assert.deepEqual(duplicate.result, { ok: true });
  const listed = await reopened.list();
  listed[0].result.ok = false;
  assert.equal((await reopened.list())[0].result.ok, true);
  assert.equal(await reopened.claim(), null);
});

test('claim skips future work and busy sessions and serializes same-session claims', async (t) => {
  const env = await fixture(t);
  const store = await env.open();
  await Promise.all([
    store.enqueue(input('future', 'a', { notBefore: 2_000 })),
    store.enqueue(input('first', 'b')),
    store.enqueue(input('second', 'b')),
    store.enqueue(input('third', 'c')),
  ]);
  const claims = await Promise.all([store.claim({ busySessionIds: new Set(['c']) }), store.claim(), store.claim()]);
  assert.deepEqual(claims.map((run) => run?.id ?? null), ['first', 'third', null]);
  await store.finish('first', { status: 'completed' });
  assert.equal((await store.claim()).id, 'second');
  env.clock(2_000);
  assert.equal((await store.claim()).id, 'future');
});

test('a cancelled timer cannot enqueue a new occurrence after a restart', async (t) => {
  const env = await fixture(t);
  const store = await env.open();
  await store.enqueue(input('tick-1', 'a', { kind: 'wakeup', timerId: 'timer-a' }));
  await store.enqueue(input('tick-b1', 'b', { kind: 'wakeup', timerId: 'timer-b' }));
  const active = await store.claim();
  await store.cancelTimers(['timer-a', 'timer-b']);
  assert.equal(await store.finish(active.id, { status: 'completed', attempt: active.attempts }), null);

  const reopened = await env.open();
  assert.equal((await reopened.enqueue(input('tick-2', 'a', { kind: 'wakeup', timerId: 'timer-a' }))).status, 'cancelled');
  assert.equal((await reopened.enqueue(input('tick-b2', 'b', { kind: 'wakeup', timerId: 'timer-b' }))).status, 'cancelled');
  assert.equal(await reopened.claim(), null);
  await reopened.enableTimer('timer-a');
  assert.equal((await reopened.enqueue(input('tick-2', 'a', { kind: 'wakeup', timerId: 'timer-a' }))).status, 'cancelled');
  assert.equal((await reopened.enqueue(input('tick-3', 'a', { kind: 'wakeup', timerId: 'timer-a' }))).status, 'pending');
  const afterEnable = await env.open();
  assert.equal((await afterEnable.claim()).id, 'tick-3');
});

test('recovery preserves pending work and durably quarantines already-claimed work', async (t) => {
  const env = await fixture(t);
  const first = await env.open();
  await first.enqueue(input('interrupted', 'a'));
  await first.enqueue(input('queued', 'b'));
  const claimed = await first.claim();
  const checkpoint = { phase: 'verify', evidence: 'artifact summary' };
  await first.checkpoint(claimed.id, { attempt: claimed.attempts, checkpoint });
  assert.deepEqual(JSON.parse(await readFile(env.snapshot, 'utf8')).runs[0].checkpoint, checkpoint);

  env.clock(1_100);
  const reopened = await env.open();
  const [interrupted, queued] = await reopened.list();
  assert.equal(interrupted.status, 'needs-review');
  assert.equal(interrupted.updatedAt, 1_100);
  assert.match(interrupted.lastError, /side effects/);
  assert.deepEqual(interrupted.checkpoint, checkpoint);
  assert.equal(queued.status, 'pending');
  assert.equal((await reopened.claim()).id, 'queued');
  assert.equal(await reopened.claim(), null);
  const persisted = JSON.parse(await readFile(env.snapshot, 'utf8'));
  assert.equal(persisted.runs[0].status, 'needs-review');
});

test('retry respects timing and guards against completion from an older attempt', async (t) => {
  const env = await fixture(t);
  const store = await env.open();
  await store.enqueue(input('retry', 'a'));
  const first = await store.claim();
  await store.retry(first.id, { notBefore: 2_000, error: new Error('temporary'), attempt: first.attempts });
  const reopened = await env.open();
  assert.equal(await reopened.claim(), null);
  env.clock(2_000);
  const second = await reopened.claim();
  assert.equal(second.attempts, 2);
  assert.match(second.lastError, /temporary/);
  assert.equal(await reopened.checkpoint(second.id, { attempt: first.attempts, checkpoint: { phase: 'stale' } }), null);
  assert.equal(await reopened.finish(second.id, { status: 'completed', attempt: first.attempts }), null);
  assert.equal((await reopened.finish(second.id, { status: 'completed', attempt: second.attempts })).status, 'completed');
});

test('session, timer, and explicit run cancellation survive restart and reject late updates', async (t) => {
  const env = await fixture(t);
  const store = await env.open();
  await store.enqueue(input('a-active', 'a'));
  await store.enqueue(input('a-pending', 'a'));
  await store.enqueue(input('b-timer', 'b', { timerId: 'timer-1', label: 'Timer label' }));
  await store.enqueue(input('b-other', 'b', { parentRunId: 'a-active' }));
  const active = await store.claim();
  await store.checkpoint(active.id, { attempt: active.attempts, checkpoint: { phase: 'executing' } });
  assert.deepEqual((await store.cancelSession('a')).map((run) => run.id), ['a-active', 'a-pending']);
  assert.equal(await store.finish('a-active', { status: 'completed' }), null);
  assert.equal(await store.retry('a-active', { notBefore: 1_000 }), null);
  assert.equal(await store.checkpoint('a-active', { attempt: active.attempts, checkpoint: { phase: 'late' } }), null);
  assert.deepEqual((await store.cancelTimer('timer-1')).map((run) => run.id), ['b-timer']);
  assert.equal((await store.cancel('b-other')).status, 'cancelled');

  const reopened = await env.open();
  assert.equal(await reopened.claim(), null);
  assert.deepEqual((await reopened.list()).map((run) => run.status), Array(4).fill('cancelled'));
  assert.deepEqual((await reopened.list())[0].checkpoint, { phase: 'executing' });
  assert.equal((await reopened.enqueue(input('a-active', 'a'))).status, 'cancelled');
});

test('checkpoints reject oversize evidence and terminal records omit oversize results', async (t) => {
  const env = await fixture(t);
  const store = await env.open();
  await store.enqueue(input('bounded', 'a'));
  const run = await store.claim();
  await assert.rejects(store.checkpoint(run.id, {
    attempt: run.attempts, checkpoint: { evidence: '证'.repeat(2_000) },
  }), /size limit/);
  assert.equal((await store.list())[0].checkpoint, undefined);
  const completed = await store.finish(run.id, { status: 'completed', result: { text: '文'.repeat(6_000) } });
  assert.equal(completed.status, 'completed');
  assert.match(completed.result.omitted, /size limit/);
  assert.doesNotMatch(await readFile(env.snapshot, 'utf8'), /文文文/);
});

test('corrupt snapshot blocks startup without changing the source bytes', async (t) => {
  const env = await fixture(t);
  for (const malformed of ['{"version":', '{"version":1,"runs":[{"id":"broken"}]}']) {
    await writeFile(env.snapshot, malformed, 'utf8');
    await assert.rejects(env.open(), /Invalid durable run snapshot/);
    assert.equal(await readFile(env.snapshot, 'utf8'), malformed);
  }
});

test('an atomic replacement failure leaves no speculative state and allows retry', async (t) => {
  const env = await fixture(t);
  const store = await env.open();
  await mkdir(env.snapshot);
  await assert.rejects(store.enqueue(input('unsaved', 'a')));
  assert.deepEqual(await store.list(), []);
  assert.deepEqual(await readdir(env.root), ['durable-runs.json']);
  await rmdir(env.snapshot);
  assert.equal((await store.enqueue(input('unsaved', 'a'))).status, 'pending');
});

test('unverified operations survive journal display limits and a successful matching retry clears them', async (t) => {
  const env = await fixture(t);
  const runs = await env.open();
  await runs.enqueue(input('journal', 'session'));
  const claimed = await runs.claim();
  const checkpoint = (entry) => runs.checkpoint(claimed.id, { attempt: claimed.attempts, checkpoint: entry });
  const result = { persisted: true, answer: 'Output was verified.' };
  const failed = { callId: 'original', tool: 'edit_file', operation: 'edit-a', phase: 'rules-required' };
  await checkpoint(failed);
  for (let i = 0; i < 65; i++) {
    await checkpoint({ callId: 'run-' + i, tool: 'run_command', operation: 'verify-' + i, phase: 'finished' });
  }
  const [unverified] = await runs.list();
  assert.ok(unverified.omittedSteps > 0);
  assert.equal(durableOutcome(result, false, unverified).status, 'needs-review');
  await checkpoint({ ...failed, callId: 'other-edit', operation: 'edit-b', phase: 'finished' });
  const [unrelated] = await runs.list();
  assert.equal(durableOutcome(result, false, unrelated).status, 'needs-review');
  await checkpoint({ ...failed, callId: 'retry', phase: 'finished' });
  const [verified] = await runs.list();
  assert.equal(durableOutcome(result, false, verified).status, 'completed');
  assert.equal(durableOutcome({ ...result, finishReason: 'length' }).status, 'needs-review');
});
