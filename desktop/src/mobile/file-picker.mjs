// Keep ownership of the picker until every selected file has finished uploading.
export function pickMobileFiles(saveFile) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.hidden = true;
    document.body.appendChild(input);
    let uploading = false;
    let cancelTimer;

    function removeCancelFallback() {
      window.removeEventListener('focus', onFocus);
      clearTimeout(cancelTimer);
    }
    function finish(paths) {
      removeCancelFallback();
      input.remove();
      resolve(paths);
    }
    function onFocus() {
      cancelTimer = setTimeout(() => {
        if (!uploading && !input.files.length) finish([]);
      }, 1500);
    }
    input.addEventListener('cancel', () => {
      if (!uploading) finish([]);
    }, { once: true });
    if (!('oncancel' in input)) window.addEventListener('focus', onFocus, { once: true });
    input.addEventListener('change', async () => {
      uploading = true;
      removeCancelFallback();
      const paths = [];
      for (const file of Array.from(input.files)) {
        if (file.size > 20 * 1024 * 1024) continue;
        try {
          const saved = await saveFile(file);
          if (saved?.path) paths.push(saved.path);
        } catch { /* Keep successfully uploaded siblings. */ }
      }
      finish(paths);
    }, { once: true });
    input.click();
  });
}
