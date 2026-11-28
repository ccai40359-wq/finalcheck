import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';
import { runCommandWithSignal, tailLogFile } from '../desktop/src/main/agent-tools.mjs';

test('stop drains a burst before the first poll and preserves characters across chunks', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fc-tail-burst-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'burst.log');
  const maxChunk = 256 * 1024;
  const log = 'a'.repeat(maxChunk - 1) + '🚧' + '中'.repeat(maxChunk) + '\nFINAL ERROR\n';
  writeFileSync(file, log);
  const chunks = [];
  const tail = tailLogFile(file, (chunk) => chunks.push(chunk), { intervalMs: 60_000, maxChunk });

  const nextEvent = nextTurn().then(() => {
    assert.ok(!chunks.join('').includes('FINAL ERROR'), 'the event loop runs while the backlog drains');
  });
  await Promise.all([tail.stop(), nextEvent]);
  assert.ok(chunks.join('') === log, 'all bytes decode exactly once through the final error');
  const delivered = chunks.length;
  await tail.stop();
  assert.equal(chunks.length, delivered);
});

test('a huge backlog keeps bounded head and tail output with clean UTF-8 at the gap', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fc-tail-gap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'burst.log');
  const head = 'a'.repeat(31);
  const end = 'b'.repeat(24) + 'ERROR\n';
  writeFileSync(file, head + '🚧' + '中'.repeat(1000) + '🚧' + end);
  const chunks = [];
  const tail = tailLogFile(file, (chunk) => chunks.push(chunk), { intervalMs: 60_000, maxChunk: 32 });

  await tail.stop();
  assert.equal(chunks[0], head);
  assert.match(chunks[1], /省略/);
  assert.equal(chunks.slice(2).join(''), end);
});

test('background exit hook observes the final stderr line after a large burst', { timeout: 15_000 }, async (t) => {
  const marker = 'FINAL ERROR FROM CHILD';
  let lastOutput = '';
  const exit = Promise.withResolvers();
  const result = await runCommandWithSignal(
    `node -e "const fs=require('fs');fs.writeFileSync(1,'a'.repeat(1024*1024));fs.writeFileSync(2,'${marker}');process.exitCode=3"`,
    {
      background: true,
      onDetach: ({ logFile }) => {
        t.after(() => rmSync(logFile, { force: true }));
        return {
          taskId: 'burst',
          onData: (chunk) => { lastOutput = (lastOutput + chunk).slice(-marker.length); },
          onExit: (code) => exit.resolve({ code, lastOutput })
        };
      }
    }
  );
  assert.equal(result.background, true);
  assert.deepEqual(await exit.promise, { code: 3, lastOutput: marker });
});
