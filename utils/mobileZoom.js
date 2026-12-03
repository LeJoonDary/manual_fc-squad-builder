// Reset the pitch-only zoom before opening overlays. Browser-level zoom is disabled in the viewport metadata.
const MIN_SCALE = 1;
const MAX_SCALE = 2.0;

export function createPitchZoom(root) {
  if (!root) return { reset() {}, destroy() {} };
  const layer = root.querySelector('.pitch-zoom-layer');
  if (!layer) return { reset() {}, destroy() {} };
  let scale = 1, x = 0, y = 0, gesture = null, releasedUntilTouchEnd = false;
  let overscrollStartX = null, overscrollStartY = null, resetTimer;
  const bottomExtra = 56, releaseThreshold = 75;
  const bounds = currentScale => {
    const rect = root.getBoundingClientRect();
    const width = rect.width || root.clientWidth || 0;
    const height = rect.height || root.clientHeight || 0;
    const maxX = (width * (currentScale - 1)) / 2;
    const maxY = (height * (currentScale - 1)) / 2;
    return { minX: -maxX, maxX, minY: -maxY - bottomExtra, maxY };
  };
  const finiteState = () => {
    if (!Number.isFinite(scale)) scale = 1;
    if (!Number.isFinite(x)) x = 0;
    if (!Number.isFinite(y)) y = 0;
    scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
  };
  const clampPan = () => {
    finiteState();
    if (scale <= 1.01) { scale = 1; x = 0; y = 0; return; }
    const limit = bounds(scale);
    x = Math.min(limit.maxX, Math.max(limit.minX, x));
    y = Math.min(limit.maxY, Math.max(limit.minY, y));
  };
  const render = () => {
    finiteState();
    layer.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
    root.style.touchAction = scale > 1.01 ? 'none' : 'pan-y';
  };
  const reset = (smooth = false) => {
    clearTimeout(resetTimer); gesture = null; overscrollStartX = overscrollStartY = null;
    if (smooth) {
      layer.style.transition = 'transform 200ms ease-out';
      scale = 1; x = 0; y = 0; render();
      root.style.touchAction = 'pan-y';
      resetTimer = setTimeout(() => { layer.style.transition = ''; }, 210);
    } else { scale = 1; x = 0; y = 0; render(); }
  };
  const releaseToPage = () => {
    releasedUntilTouchEnd = true; reset(true);
    window.scrollBy({ top: 140, behavior: 'smooth' });
  };
  const releaseAtSide = () => { releasedUntilTouchEnd = true; reset(true); };
  const distance = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  const center = touches => ({ x: (touches[0].clientX + touches[1].clientX) / 2, y: (touches[0].clientY + touches[1].clientY) / 2 });
  const browserZoomed = () => window.visualViewport && window.visualViewport.scale > 1.05;
  const start = event => {
    if (window.innerWidth >= 768 || !root.contains(event.target) || releasedUntilTouchEnd) return;
    if (event.touches.length >= 2) {
      if (event.cancelable) event.preventDefault();
      if (browserZoomed()) { gesture = null; return; }
      const mid = center(event.touches);
      gesture = { mode: 'pinch', distance: distance(event.touches), scale, x, y, mid };
      overscrollStartY = null; return;
    }
    if (event.touches.length === 1 && scale > 1.01
      && !event.target.closest('button, a, input, select, summary, [role="button"]')) {
      const t = event.touches[0]; gesture = { mode: 'pan', startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY, x, y };
    } else gesture = null;
  };
  const move = event => {
    if (!root.contains(event.target) || releasedUntilTouchEnd) return;
    if (event.touches.length >= 2) {
      if (event.cancelable) event.preventDefault();
      if (browserZoomed()) { gesture = null; return; }
      if (gesture?.mode !== 'pinch') {
        const mid = center(event.touches);
        gesture = { mode: 'pinch', distance: distance(event.touches), scale, x, y, mid };
      }
      if (gesture.mode !== 'pinch') return;
      const mid = center(event.touches);
      scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, gesture.scale * distance(event.touches) / Math.max(1, gesture.distance)));
      x = gesture.x + (mid.x - gesture.mid.x); y = gesture.y + (mid.y - gesture.mid.y);
      clampPan(); render(); return;
    }
    if (event.touches.length !== 1 || scale <= 1.01) return;
    if (gesture?.mode !== 'pan') {
      const t = event.touches[0]; gesture = { mode: 'pan', startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY, x, y };
      return;
    }
    if (event.cancelable) event.preventDefault();
    const touch = event.touches[0], limit = bounds(scale);
    const dx = touch.clientX - gesture.lastX, dy = touch.clientY - gesture.lastY;
    const proposedX = gesture.x + touch.clientX - gesture.startX;
    const proposedY = gesture.y + touch.clientY - gesture.startY;
    const clampedX = Math.min(limit.maxX, Math.max(limit.minX, proposedX));
    const clampedY = Math.min(limit.maxY, Math.max(limit.minY, proposedY));
    const atBottom = y <= limit.minY + 0.5 && proposedY < limit.minY && clampedY <= limit.minY + 0.5;
    if (atBottom && dy < 0) {
      if (overscrollStartY === null) overscrollStartY = gesture.lastY;
      if (overscrollStartY - touch.clientY >= releaseThreshold) { releaseToPage(); return; }
    } else if (proposedY >= limit.minY) overscrollStartY = null;
    const horizontalDominant = Math.abs(dx) > Math.abs(dy) * 1.2;
    const atLeft = x >= limit.maxX - 0.5 && proposedX > limit.maxX && clampedX >= limit.maxX - 0.5;
    const atRight = x <= limit.minX + 0.5 && proposedX < limit.minX && clampedX <= limit.minX + 0.5;
    if (horizontalDominant && ((atLeft && dx > 0) || (atRight && dx < 0))) {
      if (overscrollStartX === null) overscrollStartX = gesture.lastX;
      if (Math.abs(touch.clientX - overscrollStartX) >= releaseThreshold) { releaseAtSide(); return; }
    } else if (!horizontalDominant || (!atLeft && !atRight)) overscrollStartX = null;
    x = clampedX; y = clampedY;
    gesture.lastX = touch.clientX; gesture.lastY = touch.clientY; render();
  };
  const end = event => {
    if (!event.touches?.length) { releasedUntilTouchEnd = false; overscrollStartX = overscrollStartY = null; gesture = null; return; }
    if (releasedUntilTouchEnd) return;
    if (event.touches.length === 1 && scale > 1.01) {
      const t = event.touches[0]; gesture = { mode: 'pan', startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY, x, y };
    } else gesture = null;
  };
  const wheel = event => {
    if (window.innerWidth >= 768 || !root.contains(event.target) || !event.ctrlKey || browserZoomed()) return;
    event.preventDefault(); scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * (event.deltaY < 0 ? 1.08 : 1 / 1.08)));
    clampPan(); render();
  };
  const pointerMove = event => {
    if (window.innerWidth >= 768 || scale <= 1.01 || event.pointerType !== 'touch' || !gesture || gesture.mode !== 'pan' || browserZoomed()) return;
    if (event.cancelable) event.preventDefault();
    const limit = bounds(scale);
    x = Math.min(limit.maxX, Math.max(limit.minX, gesture.x + event.clientX - gesture.startX));
    y = Math.min(limit.maxY, Math.max(limit.minY, gesture.y + event.clientY - gesture.startY)); render();
  };
  root.addEventListener('touchstart', start, { passive: false });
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
