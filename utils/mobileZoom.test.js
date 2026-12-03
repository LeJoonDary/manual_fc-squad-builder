// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createPitchZoom, resetMobileZoom } from './mobileZoom.js';
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });
function setup(width = 390) {
  vi.stubGlobal('innerWidth', width);
  document.body.innerHTML = '<div class="pitch-scroll" style="width: 300px; height: 400px"><div class="pitch-zoom-layer"><div class="pitch-grass"></div><button class="slot">card</button></div></div>';
  const root = document.querySelector('.pitch-scroll');
  root.getBoundingClientRect = () => ({ width: 300, height: 400 });
  return document.querySelector('.pitch-scroll');
}
function touches(points) { return points.map(([clientX, clientY], identifier) => ({ clientX, clientY, identifier })); }
it('resets pitch transform only through the overlay reset event', () => {
  const root = setup(); const zoom = createPitchZoom(root);
  window.addEventListener('pitch-zoom-reset', () => zoom.reset());
  root.querySelector('.pitch-zoom-layer').style.transform = 'translate(20px, 30px) scale(2)';
  resetMobileZoom();
  expect(root.querySelector('.pitch-zoom-layer').style.transform).toBe('translate3d(0px, 0px, 0) scale(1)');
  expect(root.style.touchAction).toBe('pan-y'); zoom.destroy();
});
it('never prevents a one-finger start or move at the base scale', () => {
  const root = setup(); const zoom = createPitchZoom(root); const grass = root.querySelector('.pitch-grass');
  const start = new Event('touchstart', { bubbles: true, cancelable: true });
  Object.defineProperty(start, 'touches', { value: touches([[50, 50]]) }); grass.dispatchEvent(start);
  const move = new Event('touchmove', { bubbles: true, cancelable: true });
  Object.defineProperty(move, 'touches', { value: touches([[50, 100]]) }); grass.dispatchEvent(move);
  expect(start.defaultPrevented).toBe(false); expect(move.defaultPrevented).toBe(false);
  expect(root.style.touchAction).toBe('pan-y'); zoom.destroy();
});
it('prevents only active pinch/pan gestures and restores vertical scroll at 1x', () => {
  const root = setup(); const zoom = createPitchZoom(root); const grass = root.querySelector('.pitch-grass');
  const pinchStart = new Event('touchstart', { bubbles: true, cancelable: true });
  Object.defineProperty(pinchStart, 'touches', { value: touches([[10, 10], [30, 10]]) }); grass.dispatchEvent(pinchStart);
  const pinchMove = new Event('touchmove', { bubbles: true, cancelable: true });
  Object.defineProperty(pinchMove, 'touches', { value: touches([[0, 10], [50, 10]]) }); grass.dispatchEvent(pinchMove);
  expect(pinchMove.defaultPrevented).toBe(true); expect(root.style.touchAction).toBe('none');
  const pinchEnd = new Event('touchend', { bubbles: true }); Object.defineProperty(pinchEnd, 'touches', { value: [] }); grass.dispatchEvent(pinchEnd);
  const zoomOutStart = new Event('touchstart', { bubbles: true }); Object.defineProperty(zoomOutStart, 'touches', { value: touches([[0, 10], [50, 10]]) }); grass.dispatchEvent(zoomOutStart);
  const zoomOut = new Event('touchmove', { bubbles: true, cancelable: true }); Object.defineProperty(zoomOut, 'touches', { value: touches([[10, 10], [30, 10]]) }); grass.dispatchEvent(zoomOut);
  expect(zoomOut.defaultPrevented).toBe(true); expect(root.style.touchAction).toBe('pan-y');
  const oneEnd = new Event('touchend', { bubbles: true }); Object.defineProperty(oneEnd, 'touches', { value: [] }); grass.dispatchEvent(oneEnd);
  const startPan = new Event('touchstart', { bubbles: true }); Object.defineProperty(startPan, 'touches', { value: touches([[5, 5]]) }); grass.dispatchEvent(startPan);
  const movePan = new Event('touchmove', { bubbles: true, cancelable: true }); Object.defineProperty(movePan, 'touches', { value: touches([[10, 5]]) }); grass.dispatchEvent(movePan);
  expect(movePan.defaultPrevented).toBe(false); zoom.destroy();
});
it('does not alter desktop pitch behavior', () => {
  const root = setup(1024); const zoom = createPitchZoom(root);
  expect(root.querySelector('.pitch-zoom-layer').style.transform).toBe('translate3d(0px, 0px, 0) scale(1)'); zoom.destroy();
});

it('clamps pan to the symmetric measured edges with expanded lower and side reach', () => {
  const root = setup(); const zoom = createPitchZoom(root); const grass = root.querySelector('.pitch-grass');
  const start = new Event('touchstart', { bubbles: true }); Object.defineProperty(start, 'touches', { value: touches([[10, 10]]) }); grass.dispatchEvent(start);
  // Move to the pan bounds at the initial scale > 1 from a simulated zoomed transform.
  const layer = root.querySelector('.pitch-zoom-layer');
  // Use the exposed zoom gesture to set scale, then extreme pan motion remains bounded.
  const pinchStart = new Event('touchstart', { bubbles: true }); Object.defineProperty(pinchStart, 'touches', { value: touches([[0, 0], [20, 0]]) }); grass.dispatchEvent(pinchStart);
  const pinchMove = new Event('touchmove', { bubbles: true, cancelable: true }); Object.defineProperty(pinchMove, 'touches', { value: touches([[-30, 0], [70, 0]]) }); grass.dispatchEvent(pinchMove);
  const pinchEnd = new Event('touchend', { bubbles: true }); Object.defineProperty(pinchEnd, 'touches', { value: [] }); grass.dispatchEvent(pinchEnd);
  const panStart = new Event('touchstart', { bubbles: true }); Object.defineProperty(panStart, 'touches', { value: touches([[10, 10]]) }); grass.dispatchEvent(panStart);
  const panMove = new Event('touchmove', { bubbles: true, cancelable: true }); Object.defineProperty(panMove, 'touches', { value: touches([[1000, 1000]]) }); grass.dispatchEvent(panMove);
  expect(layer.style.transform).toBe('translate3d(240px, 200px, 0) scale(2)');
  expect(root.style.touchAction).toBe('none'); zoom.destroy();
});
it('releases to page scroll only after 75px overscroll past the lower boundary', () => {
  vi.useFakeTimers();
  const root = setup(); root.getBoundingClientRect = () => ({ width: 300, height: 400 });
  const zoom = createPitchZoom(root); const grass = root.querySelector('.pitch-grass');
  const scrollBy = vi.fn(); vi.stubGlobal('scrollBy', scrollBy);
  const start = points => { const e = new Event('touchstart', { bubbles: true }); Object.defineProperty(e, 'touches', { value: touches(points) }); grass.dispatchEvent(e); };
  const move = points => { const e = new Event('touchmove', { bubbles: true, cancelable: true }); Object.defineProperty(e, 'touches', { value: touches(points) }); grass.dispatchEvent(e); return e; };
  const end = points => { const e = new Event('touchend', { bubbles: true }); Object.defineProperty(e, 'touches', { value: touches(points) }); grass.dispatchEvent(e); };
  start([[0, 0], [20, 0]]); move([[-30, 0], [70, 0]]); end([]); // Zoom to 2.2x.
  // At 2x, the expanded lower edge is -296px. Reach it first, then measure overscroll.
  start([[100, 100]]); move([[100, -196]]);
  const small = move([[100, -246]]);
  expect(small.defaultPrevented).toBe(true); expect(scrollBy).not.toHaveBeenCalled();
  move([[100, -276]]);
  expect(root.querySelector('.pitch-zoom-layer').style.transform).toBe('translate3d(0px, 0px, 0) scale(1)');
  expect(root.style.touchAction).toBe('pan-y');
  expect(scrollBy).toHaveBeenCalledWith({ top: 140, behavior: 'smooth' });
  move([[100, -1000]]); expect(root.querySelector('.pitch-zoom-layer').style.transform).toContain('scale(1)');
  end([]); zoom.destroy(); vi.useRealTimers();
});

it('releases at horizontal edges after 75px horizontal dominant overscroll without page scrolling', () => {
  const root = setup(); const zoom = createPitchZoom(root); const grass = root.querySelector('.pitch-grass');
  const scrollBy = vi.fn(); vi.stubGlobal('scrollBy', scrollBy);
  const start = points => { const e = new Event('touchstart', { bubbles: true }); Object.defineProperty(e, 'touches', { value: touches(points) }); grass.dispatchEvent(e); };
  const move = points => { const e = new Event('touchmove', { bubbles: true, cancelable: true }); Object.defineProperty(e, 'touches', { value: touches(points) }); grass.dispatchEvent(e); return e; };
  const end = points => { const e = new Event('touchend', { bubbles: true }); Object.defineProperty(e, 'touches', { value: touches(points) }); grass.dispatchEvent(e); };
  start([[0, 0], [20, 0]]); move([[-10, 0], [30, 0]]); end([]); // 2x zoom.
  start([[0, 0]]); move([[240, 0]]); // Reach the expanded positive X boundary.
  move([[290, 0]]); // The first 50px beyond the edge do not release.
  expect(root.querySelector('.pitch-zoom-layer').style.transform).toContain('scale(2)');
  move([[320, 0]]); // 80px beyond the edge releases.
  expect(root.querySelector('.pitch-zoom-layer').style.transform).toBe('translate3d(0px, 0px, 0) scale(1)');
  expect(root.style.touchAction).toBe('pan-y'); expect(scrollBy).not.toHaveBeenCalled();
  move([[400, 0]]); expect(root.querySelector('.pitch-zoom-layer').style.transform).toContain('scale(1)');
  end([]); zoom.destroy();
});
it('prevents native two-finger handling but skips custom zoom when the browser viewport is already zoomed', () => {
  const root = setup(); const zoom = createPitchZoom(root); const grass = root.querySelector('.pitch-grass');
  vi.stubGlobal('visualViewport', { scale: 1.2 });
  const start = new Event('touchstart', { bubbles: true, cancelable: true }); Object.defineProperty(start, 'touches', { value: touches([[0, 0], [20, 0]]) }); grass.dispatchEvent(start);
  const move = new Event('touchmove', { bubbles: true, cancelable: true }); Object.defineProperty(move, 'touches', { value: touches([[-10, 0], [30, 0]]) }); grass.dispatchEvent(move);
  expect(start.defaultPrevented).toBe(true); expect(move.defaultPrevented).toBe(true);
  expect(root.querySelector('.pitch-zoom-layer').style.transform).toBe('translate3d(0px, 0px, 0) scale(1)'); zoom.destroy();
});
