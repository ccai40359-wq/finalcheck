import test from 'node:test';
import assert from 'node:assert/strict';
import { pickMobileFiles } from '../desktop/src/mobile/file-picker.mjs';
import { readAgentRunState } from '../desktop/src/main/ipc/ipc-agent.mjs';
import { acceptRunPacket, createReattachPoller, reattachedRun } from '../desktop/src/renderer/lib/agent-resume.mjs';

test('Returning focus while a mobile upload is pending preserves the selected file', async (t) => {
  const input = Object.assign(new EventTarget(), { files: [], click() {}, remove() { this.removed = true; } });
  const win = new EventTarget();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const oldDocument = globalThis.document, oldWindow = globalThis.window;
  globalThis.document = { createElement: () => input, body: { appendChild() {} } };
  globalThis.window = win;
  t.after(() => { globalThis.document = oldDocument; globalThis.window = oldWindow; });
  const upload = Promise.withResolvers();
  const picked = pickMobileFiles(() => upload.promise);
  win.dispatchEvent(new Event('focus'));
  input.files = [{ name: 'photo.png', size: 16 }];
  input.dispatchEvent(new Event('change'));
  t.mock.timers.tick(1700);
  assert.notEqual(input.removed, true);
  upload.resolve({ path: 'photo.png' });
  assert.deepEqual(await picked, ['photo.png']);
  assert.equal(input.removed, true);
  input.files = [];
  const cancelled = pickMobileFiles(() => assert.fail('unexpected upload'));
  input.dispatchEvent(new Event('cancel'));
  assert.deepEqual(await cancelled, []);
});

test('Reattach fetches one full snapshot, coalesces slow reads and repairs gaps', async () => {
  const source = { snapshot: { runId: 'run', seq: 4, content: 'restored' }, signal: { aborted: false } };
  const run = reattachedRun({ ...source.snapshot, content: 'partial' });
  const runs = new Map([['s', run]]);
  let reads = 0, changes = 0, settled = 0;
  let gate = Promise.withResolvers();
  const cursors = [];
  const poller = createReattachPoller({ runs,
    async read(sid, cursor) { reads++; cursors.push(cursor); await gate.promise; return readAgentRunState(source, cursor); },
    onChange() { changes++; }, onSettle() { settled++; }
  });
  const first = poller.poll('s', run);
  await poller.poll('s', run);
  assert.equal(reads, 1);
  gate.resolve();
  await first;
  assert.equal(cursors[0], null);
  assert.equal(run.content, 'restored');
  await poller.poll('s', run);
  assert.deepEqual(cursors[1], { runId: 'run', seq: 4 });
  assert.deepEqual(readAgentRunState(source, cursors[1]), { unchanged: true, runId: 'run', seq: 4, stopping: false });
  assert.equal(changes, 1);
  source.signal.aborted = true;
  await poller.poll('s', run);
  assert.equal(run.stopping, true);
  assert.equal(changes, 2);
  Object.assign(source.snapshot, { seq: 6, content: 'after gap' });
  acceptRunPacket(run, { runId: 'run', seq: 6 });
  await poller.poll('s', run);
  assert.equal(cursors.at(-1), null);
  assert.equal(run.content, 'after gap');
  gate = Promise.withResolvers();
  const stale = poller.poll('s', run);
  runs.delete('s');
  gate.resolve();
  await stale;
  assert.equal(changes, 3);
  assert.equal(settled, 0);
  poller.dispose();
});
