// Native Windows taskbar badges and audio. Load Electron and WinMM lazily so the
// same backend can run in the headless CLI without accessing desktop devices.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const requireNative = createRequire(import.meta.url);
const popFile = fileURLToPath(new URL('./sounds/bubble-pop.wav', import.meta.url));
const SND_NODEFAULT = 0x0002;
const SND_FILENAME = 0x20000;
const SND_ALIAS = 0x10000;
const OVERLAY_SIZE = 16;
const NONCLIENT_MOUSE_DOWN = [0x00a1, 0x00a4, 0x00a7, 0x00ab];
let playSoundW;
let soundQueue = Promise.resolve();
let lastQuestionAt = -Infinity;
const icons = new Map();
// markAttention is loaded from the engine tree and clearAttention from the desktop bundle.
const activeOverlay = Symbol.for('FinalCheck.attention.activeOverlay');

function supportsOverlay(win) {
  return process.platform === 'win32' && Boolean(process.versions.electron) &&
    Boolean(win) && !win.isDestroyed?.() && typeof win.setOverlayIcon === 'function';
}

export function attachAttentionInput(win, contents, isShowing = () => true) {
  if (!supportsOverlay(win)) return;
  contents.on('input-event', (_event, input) => {
    if (input.type === 'mouseDown' && isShowing()) clearAttention(win);
  });
}

export function attachWindowAttention(win) {
  if (!supportsOverlay(win)) return;
  attachAttentionInput(win, win.webContents);
  win.on('focus', () => {
    if (win[activeOverlay] === 'question') clearAttention(win);
  });
  // Chromium hands native drag regions and resize borders to the window manager.
  for (const message of NONCLIENT_MOUSE_DOWN) {
    win.hookWindowMessage(message, () => {
      if (win.isFocused()) clearAttention(win);
    });
  }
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

function dotBitmap(question) {
  const size = OVERLAY_SIZE;
  const buf = Buffer.alloc(size * size * 4);
  const [r, g, b] = question ? [229, 72, 77] : [246, 193, 81];
  const center = (size - 1) / 2;
  const radius = question ? size / 2 : 3.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const opacity = Math.min(1, Math.max(0, radius - Math.hypot(x - center, y - center)));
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

function cachedIcon(question) {
  if (!icons.has(question)) {
    const { nativeImage } = requireNative('electron');
    const image = nativeImage.createFromBitmap(dotBitmap(question), {
      width: OVERLAY_SIZE,
      height: OVERLAY_SIZE
    });
    if (image.isEmpty()) throw new Error('Empty taskbar overlay');
    icons.set(question, image);
  }
  return icons.get(question);
}

export function markAttention(win, kind = 'question', description = '', opts = {}) {
  if (!supportsOverlay(win)) return false;
  const question = kind === 'question';
  const label = description || (question ? 'FinalCheck：需要你回答' : 'FinalCheck：任务已结束');
  let marked = !question && opts.preserveQuestion && win[activeOverlay] === 'question';
  if (!marked) {
    try {
      win.setOverlayIcon(cachedIcon(question), label);
      win[activeOverlay] = question ? 'question' : 'done';
      marked = true;
    } catch { /* The sound can still play if Explorer is restarting. */ }
  }
  if (opts.sound === false) return marked;
  if (question) {
    if (win.isVisible?.() && !win.isMinimized?.() && win.isFocused?.()) return marked;
    const now = Date.now();
    if (now - lastQuestionAt < 900) return marked;
    lastQuestionAt = now;
  }
  soundQueue = soundQueue.then(async () => {
    const played = await playNativeSound(question);
    if (question && !played) await playNativeSound(false);
  }).catch(() => {});
  return marked;
}

export function clearAttention(win) {
  if (!supportsOverlay(win) || !win[activeOverlay]) return;
  try {
    win.setOverlayIcon(null, '');
    delete win[activeOverlay];
  } catch { /* Retry when the next input arrives. */ }
}
