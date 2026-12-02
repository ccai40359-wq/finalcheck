import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { markAttention, clearAttention, attachWindowAttention } from '../desktop/src/main/attention.mjs';

test('headless processes leave the window and audio alone', () => {
  let calls = 0;
  const win = { setOverlayIcon() { calls++; }, on() { calls++; } };
  assert.equal(markAttention(win, 'done'), false);
  clearAttention(win);
  attachWindowAttention(win);
  assert.equal(calls, 0);
});

test('native attention keeps the logo stable, clears on inside press and preserves sound and question priority', {
  skip: process.platform !== 'win32'
}, async (t) => {
  const require = createRequire(new URL('../desktop/src/main/attention.mjs', import.meta.url));
  const electron = require.resolve('electron');
  const koffi = require.resolve('koffi');
  const cache = [electron, koffi].map(key => require.cache[key]);
  const played = [];
  const nativeImage = {
    createFromBitmap: (pixels, size) => ({ pixels, size, isEmpty: () => false })
  };
  const sound = { async(name, module, flags, finish) { played.push({ name, flags, finish }); } };
  Object.defineProperty(process.versions, 'electron', { value: 'test', configurable: true });
  require.cache[electron] = { exports: { nativeImage } };
  require.cache[koffi] = { exports: { load: () => ({ func: () => sound }) } };
  t.after(() => {
    delete process.versions.electron;
    [electron, koffi].forEach((key, i) => { if (cache[i]) require.cache[key] = cache[i]; else delete require.cache[key]; });
  });

  let focused = true;
  let childShowing = true;
  let overlayFails = false;
  const baseChanges = [], overlays = [], hooks = new Map();
  const win = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    setIcon: () => baseChanges.push('icon'),
    setAppDetails: () => baseChanges.push('identity'),
    setOverlayIcon(image, label) {
      if (overlayFails) throw new Error('overlay unavailable');
      overlays.push({ image, label });
    },
    hookWindowMessage: (message, callback) => hooks.set(message, callback),
    isVisible: () => true,
    isFocused: () => focused,
    isMinimized: () => !focused
  });
  const child = new EventEmitter();
  // The actual input handler can use a separately bundled copy of the module.
  const inputHandlers = await import('../desktop/src/main/attention.mjs?input-handlers');
  inputHandlers.attachWindowAttention(win);
  inputHandlers.attachAttentionInput(win, child, () => childShowing);
  const input = (contents, type) => contents.emit('input-event', {
    preventDefault: () => assert.fail('User input must remain available to the clicked control')
  }, { type });
  const tick = () => new Promise(setImmediate);
  const cleared = { image: null, label: '' };
  const center = (8 * 16 + 8) * 4;

  assert.equal(markAttention(win, 'question'), true);
  assert.deepEqual([...overlays.at(-1).image.pixels.subarray(center, center + 4)], [77, 72, 229, 255]);
  assert.equal(overlays.at(-1).label, 'FinalCheck：需要你回答');
  win.emit('focus');
  assert.deepEqual(overlays.at(-1), cleared);

  assert.equal(markAttention(win, 'done', 'FinalCheck：已完成'), true);
  const done = overlays.at(-1);
  assert.equal(done.label, 'FinalCheck：已完成');
  assert.deepEqual(done.image.size, { width: 16, height: 16 });
  assert.deepEqual([...done.image.pixels.subarray(center, center + 4)], [81, 193, 246, 255]);
  const visible = [];
  for (let index = 0; index < 256; index++) {
    const alpha = done.image.pixels[index * 4 + 3];
    if (alpha) visible.push({ x: index % 16, y: Math.floor(index / 16), alpha });
  }
  assert.ok(visible.every(({ x, y }) => x >= 5 && x <= 10 && y >= 5 && y <= 10));
  assert.ok(visible.some(({ alpha }) => alpha < 255));

  win.emit('focus');
  input(win.webContents, 'keyDown');
  input(win.webContents, 'mouseUp');
  childShowing = false;
  input(child, 'mouseDown');
  focused = false;
  hooks.get(0x00a1)();
  assert.equal(overlays.at(-1), done);
  focused = true;
  input(win.webContents, 'mouseDown');
  assert.deepEqual(overlays.at(-1), cleared);
  const overlayCount = overlays.length;
  input(win.webContents, 'mouseDown');
  assert.equal(overlays.length, overlayCount);

  assert.equal(markAttention(win, 'done', '', { preserveQuestion: true }), true);
  assert.equal(overlays.at(-1).image, done.image);
  childShowing = true;
  input(child, 'mouseDown');
  assert.deepEqual(overlays.at(-1), cleared);
  markAttention(win, 'done', '', { sound: false });
  hooks.get(0x00a4)();
  assert.deepEqual(overlays.at(-1), cleared);

  // The next pop waits for the native callback from the previous one.
  await tick();
  assert.equal(played.length, 1);
  await tick();
  assert.equal(played.length, 1);
  played[0].finish(null, 1);
  await tick();
  assert.equal(played.length, 2);
  for (const { name, flags } of played) {
    assert.match(name, /bubble-pop\.wav$/);
    assert.equal(flags, 0x20002);
    const wav = readFileSync(name);
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.ok(wav.readUInt32LE(40) > 4096);
  }
  played[1].finish(null, 1);

  focused = false;
  markAttention(win, 'question');
  markAttention(win, 'question');
  const red = overlays.at(-1);
  const redOverlayCount = overlays.length;
  assert.equal(markAttention(win, 'done', '', { preserveQuestion: true, sound: false }), true);
  assert.equal(overlays.length, redOverlayCount);
  assert.equal(overlays.at(-1), red);
  await tick();
  assert.equal(played.length, 3);
  assert.equal(played[2].name, 'SystemAsterisk');
  played[2].finish(null, 1);
  await tick();
  assert.equal(played.length, 3);

  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 1000);
  markAttention(win, 'question');
  clock.mock.restore();
  await tick();
  assert.equal(played.length, 4);
  assert.equal(played[3].name, 'SystemAsterisk');
  played[3].finish(null, 0);
  await tick();
  assert.equal(played.length, 5);
  assert.match(played[4].name, /bubble-pop\.wav$/);
  assert.equal(played[4].flags, 0x20002);
  played[4].finish(null, 1);
  await tick();
  assert.equal(played.length, 5);

  const activeQuestion = overlays.at(-1);
  overlayFails = true;
  inputHandlers.clearAttention(win);
  assert.equal(overlays.at(-1), activeQuestion);
  overlayFails = false;
  inputHandlers.clearAttention(win);
  assert.deepEqual(overlays.at(-1), cleared);
  overlayFails = true;
  assert.equal(markAttention(win, 'question', '', { sound: false }), false);
  overlayFails = false;
  assert.equal(markAttention(win, 'done', '', { preserveQuestion: true, sound: false }), true);
  assert.equal(overlays.at(-1).image, done.image);
  assert.deepEqual(baseChanges, []);
});
