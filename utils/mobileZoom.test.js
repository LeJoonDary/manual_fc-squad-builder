// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createPitchZoom, resetMobileZoom } from './mobileZoom.js';
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });
function setup(width = 390) {
  vi.stubGlobal('innerWidth', width);
  document.body.innerHTML = '<div class="pitch-scroll"><div class="pitch-zoom-layer"><div class="pitch-grass"></div><button class="slot">card</button></div></div>';
  return document.querySelector('.pitch-scroll');
}
function touches(points) { return points.map(([clientX, clientY], identifier) => ({ clientX, clientY, identifier })); }
it('resets pitch transform only through the overlay reset event', () => {
  const root = setup(); const zoom = createPitchZoom(root);
  window.addEventListener('pitch-zoom-reset', () => zoom.reset());
  root.querySelector('.pitch-zoom-layer').style.transform = 'translate(20px, 30px) scale(2)';
  resetMobileZoom();
  expect(root.querySelector('.pitch-zoom-layer').style.transform).toBe('translate(0px, 0px) scale(1)');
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
  expect(root.querySelector('.pitch-zoom-layer').style.transform).toBe('translate(0px, 0px) scale(1)'); zoom.destroy();
});
