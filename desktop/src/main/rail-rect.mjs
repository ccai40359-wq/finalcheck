/**
 * 0.35.3：渲染层 getBoundingClientRect() 给的是 CSS 像素；界面缩放（Ctrl + / -）后
 * CSS 像素 × 主窗口 zoomFactor 才是 setBounds 要的 DIP。不换算的话放大到 125% 时
 * 浏览器画面只有右栏的 0.8 倍、往左上偏，盖住聊天区（用户截图）。
 */
export function cssRectToDip(rect, zoom = 1) {
  if (!rect || typeof rect !== 'object') return rect;
  const z = Number(zoom);
  if (!Number.isFinite(z) || z <= 0 || Math.abs(z - 1) < 1e-6) return rect;
  const x = Math.round(Number(rect.x) * z);
  const y = Math.round(Number(rect.y) * z);
  return {
    ...rect,
    x,
    y,
    width: Math.round((Number(rect.x) + Number(rect.width)) * z) - x,
    height: Math.round((Number(rect.y) + Number(rect.height)) * z) - y
  };
}
