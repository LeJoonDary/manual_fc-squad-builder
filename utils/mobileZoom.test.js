// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createPitchZoom, resetMobileZoom } from './mobileZoom.js';
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });
function setup(width = 390) {
  vi.stubGlobal('innerWidth', width);
  document.body.innerHTML = '<div class="pitch-scroll"><div class="pitch-zoom-layer"><button class="slot">card</button></div></div>';
  return document.querySelector('.pitch-scroll');
}
it('resets pitch transform to the normal scale before overlay actions', () => {
  const root = setup(); const zoom = createPitchZoom(root);
  root.querySelector('.pitch-zoom-layer').style.transform = 'translate(20px, 30px) scale(2)';
  resetMobileZoom();
  expect(root.querySelector('.pitch-zoom-layer').style.transform).toBe('translate(0px, 0px) scale(1)');
  zoom.destroy();
});
it('keeps the desktop pitch transform untouched', () => {
  const root = setup(1024); const zoom = createPitchZoom(root);
  expect(root.querySelector('.pitch-zoom-layer').style.transform).toBe('translate(0px, 0px) scale(1)');
  zoom.destroy();
});
