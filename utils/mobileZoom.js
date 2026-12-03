// Reset the pitch-only zoom before opening overlays. Browser-level zoom is disabled in the viewport metadata.
const MIN_SCALE = 1;
const MAX_SCALE = 2.2;

export function createPitchZoom(root) {
  if (!root) return { reset() {}, destroy() {} };
  const layer = root.querySelector('.pitch-zoom-layer');
  if (!layer) return { reset() {}, destroy() {} };
  let scale = 1, x = 0, y = 0, gesture = null;
  const render = () => {
    layer.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    root.style.touchAction = scale > 1.01 ? 'none' : 'pan-y';
  };
  const reset = () => { scale = 1; x = 0; y = 0; gesture = null; render(); };
  const distance = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  const center = touches => ({ x: (touches[0].clientX + touches[1].clientX) / 2, y: (touches[0].clientY + touches[1].clientY) / 2 });
  const start = event => {
    if (window.innerWidth >= 768 || !root.contains(event.target)) return;
    if (event.touches.length === 2) {
      const mid = center(event.touches);
      gesture = { mode: 'pinch', distance: distance(event.touches), scale, x, y, mid };
    } else if (event.touches.length === 1 && scale > 1.01
      && !event.target.closest('button, a, input, select, summary, [role="button"]')) {
      const t = event.touches[0]; gesture = { mode: 'pan', startX: t.clientX, startY: t.clientY, x, y };
    } else {
      gesture = null;
    }
  };
  const move = event => {
    if (!gesture || !root.contains(event.target)) return;
    if (gesture.mode === 'pinch' && event.touches.length === 2) {
      if (event.cancelable) event.preventDefault();
      const mid = center(event.touches);
      scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, gesture.scale * distance(event.touches) / Math.max(1, gesture.distance)));
      x = gesture.x + (mid.x - gesture.mid.x); y = gesture.y + (mid.y - gesture.mid.y);
      if (scale <= 1.01) { scale = 1; x = 0; y = 0; }
      render();
    } else if (gesture.mode === 'pan' && event.touches.length === 1 && scale > 1.01) {
      if (event.cancelable) event.preventDefault();
      x = gesture.x + event.touches[0].clientX - gesture.startX;
      y = gesture.y + event.touches[0].clientY - gesture.startY;
      render();
    }
  };
  const end = event => {
    if (event.touches?.length === 1 && scale > 1.01) {
      const t = event.touches[0]; gesture = { mode: 'pan', startX: t.clientX, startY: t.clientY, x, y };
    } else gesture = null;
  };
  const wheel = event => {
    if (window.innerWidth >= 768 || !root.contains(event.target) || !event.ctrlKey) return;
    event.preventDefault(); scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * (event.deltaY < 0 ? 1.08 : 1 / 1.08)));
    if (scale <= 1.01) { scale = 1; x = 0; y = 0; } render();
  };
  const pointerMove = event => {
    if (window.innerWidth >= 768 || scale <= 1.01 || event.pointerType !== 'touch' || !gesture || gesture.mode !== 'pan') return;
    if (event.cancelable) event.preventDefault();
    x = gesture.x + event.clientX - gesture.startX; y = gesture.y + event.clientY - gesture.startY; render();
  };
  root.addEventListener('touchstart', start, { passive: true });
  root.addEventListener('touchmove', move, { passive: false });
  root.addEventListener('touchend', end, { passive: true });
  root.addEventListener('touchcancel', end, { passive: true });
  root.addEventListener('pointermove', pointerMove, { passive: false });
  root.addEventListener('wheel', wheel, { passive: false });
  const media = window.matchMedia?.('(min-width: 768px)');
  media?.addEventListener?.('change', event => { if (event.matches) reset(); });
  render();
  return { reset, destroy() {
    root.removeEventListener('touchstart', start); root.removeEventListener('touchmove', move);
    root.removeEventListener('touchend', end); root.removeEventListener('touchcancel', end);
    root.removeEventListener('pointermove', pointerMove); root.removeEventListener('wheel', wheel); reset();
  } };
}

export function finishMobileModalClose(modal) {
  void modal;
}
export function releaseMobileZoom(modal) {
  void modal;
}
export function resetMobileZoom() {
  window.dispatchEvent(new CustomEvent('pitch-zoom-reset'));
}
