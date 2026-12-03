// Reset the pitch-only zoom before opening overlays. Browser-level zoom is disabled in the viewport metadata.
const MIN_SCALE = 1;
const MAX_SCALE = 2.0;
const EXTRA_BOTTOM_PAN = 96;
const EXTRA_HORIZONTAL_PAN = 90;
const INERTIA_FRICTION = 0.9;
const INERTIA_STOP_SPEED = 0.3;

export function createPitchZoom(root) {
  if (!root) return { reset() {}, destroy() {} };
  const layer = root.querySelector('.pitch-zoom-layer');
  if (!layer) return { reset() {}, destroy() {} };

  // Gesture state stays outside the app render tree; only a frame-coalesced style write paints it.
  const transformRef = { current: { scale: 1, x: 0, y: 0 } };
  const boundsRef = { current: { width: 0, height: 0, left: 0, top: 0 } };
  let gesture = null;
  let releasedUntilTouchEnd = false;
  let paintFrame = 0;
  let inertiaFrame = 0;
  let resetTimer;
  let lastPaintedTransform = null;
  const releaseThreshold = 75;

  const measureBounds = () => {
    const rect = root.getBoundingClientRect();
    boundsRef.current = {
      width: rect.width || root.clientWidth || 0,
      height: rect.height || root.clientHeight || 0,
      left: rect.left || 0,
      top: rect.top || 0,
    };
  };
  const bounds = currentScale => {
    const { width, height } = boundsRef.current;
    const extraRatio = Math.min(1, Math.max(0, (currentScale - 1) / 0.3));
    const extraBottom = EXTRA_BOTTOM_PAN * extraRatio;
    const extraHorizontal = EXTRA_HORIZONTAL_PAN * extraRatio;
    const maxX = (width * (currentScale - 1)) / 2 + extraHorizontal;
    const maxY = (height * (currentScale - 1)) / 2;
    return { minX: -maxX, maxX, minY: -maxY - extraBottom, maxY };
  };
  const finiteState = () => {
    const state = transformRef.current;
    if (!Number.isFinite(state.scale)) state.scale = 1;
    if (!Number.isFinite(state.x)) state.x = 0;
    if (!Number.isFinite(state.y)) state.y = 0;
    state.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, state.scale));
  };
  const clampPan = () => {
    finiteState();
    const state = transformRef.current;
    if (state.scale <= 1.01) { state.scale = 1; state.x = 0; state.y = 0; return; }
    const limit = bounds(state.scale);
    state.x = Math.min(limit.maxX, Math.max(limit.minX, state.x));
    state.y = Math.min(limit.maxY, Math.max(limit.minY, state.y));
  };
  const paint = () => {
    paintFrame = 0;
    finiteState();
    const state = transformRef.current;
    const scale = Math.round(state.scale * 1000) / 1000;
    const x = Math.round(state.x * 2) / 2;
    const y = Math.round(state.y * 2) / 2;
    if (!lastPaintedTransform || lastPaintedTransform.scale !== scale
      || lastPaintedTransform.x !== x || lastPaintedTransform.y !== y) {
      layer.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
      lastPaintedTransform = { scale, x, y };
    }
    const nextTouchAction = state.scale > 1.01 ? 'none' : 'pan-y';
    if (root.style.touchAction !== nextTouchAction) root.style.touchAction = nextTouchAction;
  };
  const render = () => {
    if (!paintFrame) paintFrame = requestAnimationFrame(paint);
  };
  const flushPaint = () => {
    if (paintFrame) cancelAnimationFrame(paintFrame);
    paintFrame = 0;
    paint();
  };
  const stopInertia = () => {
    if (inertiaFrame) cancelAnimationFrame(inertiaFrame);
    inertiaFrame = 0;
  };
  const reset = (smooth = false) => {
    stopInertia();
    clearTimeout(resetTimer);
    gesture = null;
    const state = transformRef.current;
    if (smooth) {
      layer.style.transition = 'transform 200ms ease-out';
      state.scale = 1; state.x = 0; state.y = 0;
      flushPaint();
      root.style.touchAction = 'pan-y';
      resetTimer = setTimeout(() => { layer.style.transition = ''; }, 210);
    } else {
      state.scale = 1; state.x = 0; state.y = 0;
      flushPaint();
      layer.style.transition = '';
    }
  };
  const releaseToPage = () => {
    releasedUntilTouchEnd = true;
    reset(true);
    window.scrollBy({ top: 140, behavior: 'smooth' });
  };
  const releaseAtSide = () => { releasedUntilTouchEnd = true; reset(true); };
  const distance = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  const center = touches => ({ x: (touches[0].clientX + touches[1].clientX) / 2, y: (touches[0].clientY + touches[1].clientY) / 2 });
  const browserZoomed = () => window.visualViewport && window.visualViewport.scale > 1.05;

  const start = event => {
    stopInertia();
    clearTimeout(resetTimer);
    layer.style.transition = '';
    if (window.innerWidth >= 768 || !root.contains(event.target) || releasedUntilTouchEnd) return;
    measureBounds();
    const state = transformRef.current;
    if (event.touches.length >= 2) {
      if (event.cancelable) event.preventDefault();
      if (browserZoomed()) { gesture = null; return; }
      const mid = center(event.touches);
      const initialDist = distance(event.touches);
      gesture = { mode: 'pinch', distance: Math.max(initialDist, 48), scale: state.scale, x: state.x, y: state.y, mid };
      return;
    }
    if (event.touches.length === 1 && state.scale > 1.01
      && !event.target.closest('button, a, input, select, summary, [role="button"]')) {
      const t = event.touches[0];
      gesture = { mode: 'pan', startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY,
        x: state.x, y: state.y, lastTime: performance.now(), vx: 0, vy: 0 };
    } else gesture = null;
  };

  const move = event => {
    if (!root.contains(event.target) || releasedUntilTouchEnd) return;
    const state = transformRef.current;
    if (event.touches.length >= 2) {
      if (event.cancelable) event.preventDefault();
      if (browserZoomed()) { gesture = null; return; }
      if (gesture?.mode !== 'pinch') {
        const mid = center(event.touches);
        const initialDist = distance(event.touches);
        gesture = { mode: 'pinch', distance: Math.max(initialDist, 48), scale: state.scale, x: state.x, y: state.y, mid };
      }
      const mid = center(event.touches);
      state.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, gesture.scale * distance(event.touches) / gesture.distance));
      state.x = gesture.x + (mid.x - gesture.mid.x);
      state.y = gesture.y + (mid.y - gesture.mid.y);
      clampPan(); render(); return;
    }
    if (event.touches.length !== 1 || state.scale <= 1.01) return;
    if (gesture?.mode !== 'pan') {
      const t = event.touches[0];
      gesture = { mode: 'pan', startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY,
        x: state.x, y: state.y, lastTime: performance.now(), vx: 0, vy: 0 };
      return;
    }
    if (event.cancelable) event.preventDefault();
    const touch = event.touches[0], limit = bounds(state.scale);
    const dx = touch.clientX - gesture.lastX, dy = touch.clientY - gesture.lastY;
    const proposedX = gesture.x + touch.clientX - gesture.startX;
    const proposedY = gesture.y + touch.clientY - gesture.startY;
    const clampedX = Math.min(limit.maxX, Math.max(limit.minX, proposedX));
    const clampedY = Math.min(limit.maxY, Math.max(limit.minY, proposedY));
    const atBottom = state.y <= limit.minY + 0.5 && proposedY < limit.minY && clampedY <= limit.minY + 0.5;
    const bottomOverscroll = limit.minY - proposedY;
    if (atBottom && dy < 0 && bottomOverscroll >= releaseThreshold) { releaseToPage(); return; }
    const horizontalDominant = Math.abs(dx) > Math.abs(dy) * 1.2;
    const atLeft = state.x <= limit.maxX + 0.5 && proposedX > limit.maxX && clampedX >= limit.maxX - 0.5;
    const atRight = state.x >= limit.minX - 0.5 && proposedX < limit.minX && clampedX <= limit.minX + 0.5;
    const sideOverscroll = atLeft ? proposedX - limit.maxX : atRight ? limit.minX - proposedX : 0;
    if (horizontalDominant && sideOverscroll >= releaseThreshold) { releaseAtSide(); return; }
    const now = performance.now(), elapsedFrames = Math.max(0.5, (now - gesture.lastTime) / 16.67);
    const instantVx = (clampedX - state.x) / elapsedFrames, instantVy = (clampedY - state.y) / elapsedFrames;
    gesture.vx = gesture.vx * 0.35 + instantVx * 0.65;
    gesture.vy = gesture.vy * 0.35 + instantVy * 0.65;
    state.x = clampedX; state.y = clampedY;
    gesture.lastX = touch.clientX; gesture.lastY = touch.clientY; gesture.lastTime = now;
    render();
  };

  const runInertia = (vx, vy) => {
    let lastFrame = 0;
    const tick = time => {
      const state = transformRef.current;
      if (!lastFrame) lastFrame = time;
      const frames = Math.min(3, Math.max(0.5, (time - lastFrame) / 16.67));
      lastFrame = time;
      const beforeX = state.x, beforeY = state.y;
      state.x += vx * frames; state.y += vy * frames;
      const unclampedX = state.x, unclampedY = state.y;
      clampPan();
      if (state.x !== unclampedX) vx = 0;
      if (state.y !== unclampedY) vy = 0;
      render();
      vx *= Math.pow(INERTIA_FRICTION, frames); vy *= Math.pow(INERTIA_FRICTION, frames);
      if (Math.hypot(vx, vy) < INERTIA_STOP_SPEED || (state.x === beforeX && state.y === beforeY)) {
        inertiaFrame = 0; return;
      }
      inertiaFrame = requestAnimationFrame(tick);
    };
    inertiaFrame = requestAnimationFrame(tick);
  };

  const end = event => {
    if (!event.touches?.length) {
      releasedUntilTouchEnd = false;
      const endedGesture = gesture;
      gesture = null;
      if (!releasedUntilTouchEnd && endedGesture?.mode === 'pan' && transformRef.current.scale > 1.01
        && Math.hypot(endedGesture.vx || 0, endedGesture.vy || 0) >= INERTIA_STOP_SPEED) {
        runInertia(endedGesture.vx, endedGesture.vy);
      }
      return;
    }
    if (releasedUntilTouchEnd) return;
    if (event.touches.length === 1 && transformRef.current.scale > 1.01) {
      const t = event.touches[0];
      gesture = { mode: 'pan', startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY,
        x: transformRef.current.x, y: transformRef.current.y, lastTime: performance.now(), vx: 0, vy: 0 };
    } else gesture = null;
  };
  const wheel = event => {
    if (window.innerWidth >= 768 || !root.contains(event.target) || !event.ctrlKey || browserZoomed()) return;
    event.preventDefault(); stopInertia();
    const state = transformRef.current;
    state.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, state.scale * (event.deltaY < 0 ? 1.08 : 1 / 1.08)));
    clampPan(); render();
  };
  const pointerMove = event => {
    const state = transformRef.current;
    if (window.innerWidth >= 768 || state.scale <= 1.01 || event.pointerType !== 'touch' || !gesture || gesture.mode !== 'pan' || browserZoomed()) return;
    if (event.cancelable) event.preventDefault();
    const limit = bounds(state.scale);
    state.x = Math.min(limit.maxX, Math.max(limit.minX, gesture.x + event.clientX - gesture.startX));
    state.y = Math.min(limit.maxY, Math.max(limit.minY, gesture.y + event.clientY - gesture.startY));
    render();
  };

  root.addEventListener('touchstart', start, { passive: false });
  root.addEventListener('touchmove', move, { passive: false });
  root.addEventListener('touchend', end, { passive: true });
  root.addEventListener('touchcancel', end, { passive: true });
  root.addEventListener('pointermove', pointerMove, { passive: false });
  root.addEventListener('wheel', wheel, { passive: false });
  const media = window.matchMedia?.('(min-width: 768px)');
  const onMediaChange = event => { if (event.matches) reset(); };
  media?.addEventListener?.('change', onMediaChange);
  const onResize = () => measureBounds();
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(measureBounds) : null;
  if (resizeObserver) resizeObserver.observe(root);
  else window.addEventListener('resize', onResize, { passive: true });
  const onReset = () => reset();
  window.addEventListener('pitch-zoom-reset', onReset);
  measureBounds();
  flushPaint();
  return { reset, destroy() {
    root.removeEventListener('touchstart', start); root.removeEventListener('touchmove', move);
    root.removeEventListener('touchend', end); root.removeEventListener('touchcancel', end);
    root.removeEventListener('pointermove', pointerMove); root.removeEventListener('wheel', wheel);
    media?.removeEventListener?.('change', onMediaChange);
    if (!resizeObserver) window.removeEventListener('resize', onResize);
    resizeObserver?.disconnect();
    window.removeEventListener('pitch-zoom-reset', onReset);
    stopInertia(); if (paintFrame) cancelAnimationFrame(paintFrame);
    clearTimeout(resetTimer); reset();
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
