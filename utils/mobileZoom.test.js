// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { resetMobileZoom, restoreMobileZoom } from './mobileZoom.js';
const original = 'width=device-width, initial-scale=1.0, viewport-fit=cover';
function setup(width = 390, scale = 1.5) {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('navigator', { maxTouchPoints: 0 });
  vi.stubGlobal('visualViewport', { scale });
  document.head.innerHTML = `<meta name="viewport" content="${original}">`;
  document.body.innerHTML = '<div hidden></div><dialog></dialog>';
  return [document.querySelector('meta'), ...document.body.children];
}
afterEach(() => { restoreMobileZoom(); vi.unstubAllGlobals(); document.head.replaceChildren(); document.body.replaceChildren(); });
it('only clamps an already zoomed viewport and restores the exact content after 150ms', async () => {
  vi.useFakeTimers();
  const [meta, picker] = setup();
  resetMobileZoom(picker);
  expect(meta.content).toBe(`${original}, maximum-scale=1.0`);
  await vi.advanceTimersByTimeAsync(150);
  expect(meta.content).toBe(original);
  vi.useRealTimers();
});
it('does not change the viewport when scale is at or below 1.01', () => {
  const [meta, picker] = setup(390, 1.01);
  resetMobileZoom(picker);
  expect(meta.content).toBe(original);
});
it.each([768, 1440])('leaves desktop viewport unchanged at %ipx', width => {
  const [meta, picker] = setup(width);
  resetMobileZoom(picker);
  expect(meta.content).toBe(original);
});
it('does nothing without a viewport meta element', () => {
  const [, picker] = setup(); document.querySelector('meta[name="viewport"]').remove();
  expect(() => resetMobileZoom(picker)).not.toThrow();
});
