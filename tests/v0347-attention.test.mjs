import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAttention, clearAttention, configureTaskbarWindow } from '../desktop/src/main/attention.mjs';

test('headless processes leave the window and audio alone', () => {
  let calls = 0;
  const win = { setIcon() { calls++; }, setOverlayIcon() { calls++; }, setAppDetails() { calls++; } };
  assert.equal(markAttention(win, 'done'), false);
  clearAttention(win);
  configureTaskbarWindow(win);
  assert.equal(calls, 0);
});

test('Windows gives each main window a fresh taskbar identity and keeps it for that window', {
  skip: process.platform !== 'win32'
}, (t) => {
  Object.defineProperty(process.versions, 'electron', { value: 'test', configurable: true });
  t.after(() => { delete process.versions.electron; });

  const details = [];
  const first = { setAppDetails: options => details.push(options) };
  configureTaskbarWindow(first);
  configureTaskbarWindow(first);
  configureTaskbarWindow({ setAppDetails: options => details.push(options) });
  configureTaskbarWindow({ isDestroyed: () => true, setAppDetails: options => details.push(options) });
  assert.equal(details.length, 2);
  for (const { appId } of details) assert.match(appId, /^com\.finalcheck\.terminal\.MainWindow\.[a-f0-9-]{36}$/);
  assert.notEqual(details[0].appId, details[1].appId);
});

test('a question uses a red overlay, terminal events set the stamped icon and queue distinct complete pops', {
  skip: process.platform !== 'win32'
}, async (t) => {
  const require = createRequire(new URL('../desktop/src/main/attention.mjs', import.meta.url));
  const electron = require.resolve('electron');
  const koffi = require.resolve('koffi');
  const cache = [electron, koffi].map(key => require.cache[key]);
  const appDir = fileURLToPath(new URL('../desktop/', import.meta.url));
  const loaded = [];
  const played = [];
  const nativeImage = {
    createFromBitmap: pixels => ({ pixels, isEmpty: () => false }),
    createFromPath(filename) {
      const png = readFileSync(filename);
      assert.equal(png.toString('ascii', 1, 4), 'PNG');
      loaded.push(filename);
      return { filename, isEmpty: () => false };
    }
  };
  const sound = { async(name, module, flags, finish) { played.push({ name, flags, finish }); } };
  Object.defineProperty(process.versions, 'electron', { value: 'test', configurable: true });
  require.cache[electron] = { exports: { app: { getAppPath: () => appDir }, nativeImage } };
  require.cache[koffi] = { exports: { load: () => ({ func: () => sound }) } };
  t.after(() => {
    delete process.versions.electron;
    [electron, koffi].forEach((key, i) => { if (cache[i]) require.cache[key] = cache[i]; else delete require.cache[key]; });
  });

  let focused = true;
  const icons = [], overlays = [], identities = [];
  const win = {
    setIcon: image => icons.push(image.filename),
    setAppDetails: ({ appId }) => identities.push({ appId, icon: icons.at(-1) }),
    setOverlayIcon: (image, label) => overlays.push({ image, label }),
    isVisible: () => true,
    isFocused: () => focused,
    isMinimized: () => !focused
  };
  const tick = () => new Promise(setImmediate);
  const ended = path.join(appDir, 'build', 'icon-task-ended.png');
  const normal = path.join(appDir, 'build', 'icon.png');
  configureTaskbarWindow(win);
  const baseId = identities[0].appId;
  // The actual focus handler uses a separately bundled copy of the module.
  const focusHandler = await import('../desktop/src/main/attention.mjs?focus-handler');
  assert.equal(markAttention(win, 'question'), true);
  const centre = (8 * 16 + 8) * 4;
  assert.deepEqual([...overlays[0].image.pixels.subarray(centre, centre + 4)], [77, 72, 229, 255]);
  assert.deepEqual([...overlays[0].image.pixels.subarray(0, 4)], [0, 0, 0, 0]);
  assert.equal(overlays[0].label, 'FinalCheck：需要你回答');

  assert.equal(markAttention(win, 'done'), true);
  focused = false;
  assert.equal(markAttention(win, 'done'), true);
  focusHandler.clearAttention(win);
  assert.deepEqual(icons, [ended, ended, normal]);
  assert.deepEqual(identities.slice(1), [
    { appId: baseId + '.Notice', icon: ended },
    { appId: baseId, icon: normal }
  ]);
  assert.deepEqual(loaded, [ended, normal]);
  assert.deepEqual(overlays.slice(1), Array(3).fill({ image: null, label: '' }));

  // Hold the native completion callback. The second sound must wait until the
  // first has finished, even after another turn of the JS event loop.
  await tick();
  assert.equal(played.length, 1);
  await tick();
  assert.equal(played.length, 1);
  played[0].finish(null, 1);
  await tick();
  assert.equal(played.length, 2);
  for (const {name, flags} of played) {
    assert.match(name, /bubble-pop\.wav$/);
    assert.equal(flags, 0x20002);
    const wav = readFileSync(name);
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.ok(wav.readUInt32LE(40) > 4096);
  }
  played[1].finish(null, 1);

  // A subsequent question restores the normal logo before adding the red
  // overlay. A pair of background questions retains the old sound throttle.
  markAttention(win, 'done', '', { sound: false });
  markAttention(win, 'question');
  markAttention(win, 'question');
  assert.deepEqual(icons.slice(-2), [ended, normal]);
  assert.ok(overlays.at(-1).image.pixels);
  await tick();
  assert.equal(played.length, 3);
  assert.equal(played[2].name, 'SystemAsterisk');
  played[2].finish(null, 1);
  await tick();
  assert.equal(played.length, 3);

  const unresolvedQuestion = overlays.at(-1);
  const overlayChanges = overlays.length;
  assert.equal(markAttention(win, 'done', '', { preserveQuestion: true, sound: false }), true);
  assert.equal(icons.at(-1), ended);
  assert.equal(overlays.length, overlayChanges);
  assert.equal(overlays.at(-1), unresolvedQuestion);
  focusHandler.clearAttention(win);
  assert.equal(icons.at(-1), normal);
  assert.deepEqual(overlays.at(-1), { image: null, label: '' });

  // Explorer overlay failures must not prevent changing/restoring the base icon.
  win.setOverlayIcon = () => { throw new Error('overlay unavailable'); };
  assert.equal(markAttention(win, 'done', '', { sound: false }), true);
  focusHandler.clearAttention(win);
  assert.deepEqual(icons.slice(-2), [ended, normal]);
});
