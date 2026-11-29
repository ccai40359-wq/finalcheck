// Native Windows taskbar badges and audio. Load Electron and WinMM lazily so the
// same backend can run in the headless CLI without accessing desktop devices.
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const requireNative = createRequire(import.meta.url);
const popFile = fileURLToPath(new URL('./sounds/bubble-pop.wav', import.meta.url));
const SND_NODEFAULT = 0x0002;
const SND_FILENAME = 0x20000;
const SND_ALIAS = 0x10000;
const TASKBAR_WINDOW_APP_ID = 'com.finalcheck.terminal.MainWindow.';
let playSoundW;
let soundQueue = Promise.resolve();
let lastQuestionAt = -Infinity;
const icons = new Map();
const taskbarIdentity = Symbol.for('FinalCheck.attention.taskbarIdentity');
// markAttention is loaded from the engine tree and clearAttention from the desktop bundle.
const hasTaskIcon = Symbol.for('FinalCheck.attention.hasTaskIcon');

export function configureTaskbarWindow(win) {
  if (process.platform !== 'win32' || !process.versions.electron || !win || win.isDestroyed?.()) return;
  // Explorer may keep the original icon cached across launches under a shared ID.
  // Keep the running window independent so its dynamic icon is displayed.
  if (win[taskbarIdentity]) return;
  try {
    const appId = TASKBAR_WINDOW_APP_ID + randomUUID();
    win.setAppDetails({ appId });
    win[taskbarIdentity] = { appId, badged: false };
  } catch { /* Taskbar unavailable. */ }
}

function refreshTaskbarIdentity(win, badged) {
  const identity = win[taskbarIdentity];
  if (!identity || identity.badged === badged) return;
  // The shell may cache a group's first icon. Register the notification
  // identity only after the window already has its notification artwork.
  win.setAppDetails({ appId: identity.appId + (badged ? '.Notice' : '') });
  identity.badged = badged;
}

function playNativeSound(question) {
  if (!playSoundW) {
    const winmm = requireNative('koffi').load('winmm.dll');
    playSoundW = winmm.func('int __stdcall PlaySoundW(str16 sound, void *module, uint32_t flags)');
  }
  // Synchronous playback on a native pool thread: the callback marks the actual
  // end of the sound, so two adjacent task completions each get a complete pop.
  return new Promise((resolve, reject) => {
    playSoundW.async(question ? 'SystemAsterisk' : popFile, null,
      SND_NODEFAULT | (question ? SND_ALIAS : SND_FILENAME),
      (error, played) => error ? reject(error) : resolve(Boolean(played)));
  });
}

function questionBitmap(size = 16) {
  const buf = Buffer.alloc(size * size * 4);
  const [r, g, b] = [229, 72, 77];
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const opacity = Math.min(1, Math.max(0, size / 2 - Math.hypot(x - center, y - center)));
      const i = (y * size + x) * 4;
      // Electron uses premultiplied BGRA pixels on Windows.
      buf[i] = Math.round(b * opacity);
      buf[i + 1] = Math.round(g * opacity);
      buf[i + 2] = Math.round(r * opacity);
      buf[i + 3] = Math.round(255 * opacity);
    }
  }
  return buf;
}

function cachedIcon(name) {
  if (!icons.has(name)) {
    const { app, nativeImage } = requireNative('electron');
    const image = name === 'question'
      ? nativeImage.createFromBitmap(questionBitmap(), { width: 16, height: 16 })
      : nativeImage.createFromPath(join(app.getAppPath(), 'build', name));
    if (image.isEmpty()) throw new Error('Empty taskbar icon: ' + name);
    icons.set(name, image);
  }
  return icons.get(name);
}

function restoreTaskIcon(win) {
  if (!win[hasTaskIcon]) return;
  try {
    win.setIcon(cachedIcon('icon.png'));
    refreshTaskbarIdentity(win, false);
    delete win[hasTaskIcon];
  } catch { /* Retry on the next focus if the window still exists. */ }
}

function clearOverlay(win) {
  try { win.setOverlayIcon(null, ''); } catch { /* Window or taskbar closed. */ }
}

export function markAttention(win, kind = 'question', description = '', opts = {}) {
  if (process.platform !== 'win32' || !process.versions.electron || !win ||
      win.isDestroyed?.() || (typeof win.setIcon !== 'function' && typeof win.setOverlayIcon !== 'function')) return false;
  const question = kind === 'question';
  let marked = false;
  if (question) restoreTaskIcon(win);
  else if (!opts.preserveQuestion) clearOverlay(win);
  try {
    if (question) {
      win.setOverlayIcon(cachedIcon('question'), description || 'FinalCheck：需要你回答');
    } else {
      // On Windows 11 Explorer can place an overlay at the top right. Keep the
      // completion dot at the bottom right by using the already-badged FC icon.
      win.setIcon(cachedIcon('icon-task-ended.png'));
      win[hasTaskIcon] = true;
      refreshTaskbarIdentity(win, true);
    }
    marked = true;
  } catch { /* The sound can still play if Explorer is restarting. */ }
  if (opts.sound === false) return marked;
  if (question) {
    if (win.isVisible?.() && !win.isMinimized?.() && win.isFocused?.()) return marked;
    const now = Date.now();
    if (now - lastQuestionAt < 900) return marked;
    lastQuestionAt = now;
  }
  soundQueue = soundQueue.then(() => playNativeSound(question)).catch(() => {});
  return marked;
}

export function clearAttention(win) {
  if (process.platform !== 'win32' || !process.versions.electron || !win || win.isDestroyed?.()) return;
  clearOverlay(win);
  restoreTaskIcon(win);
}
