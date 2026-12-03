// DOM-modal lifecycle equivalent of an effect: retain the original viewport
// across overlapping modals, and restore it after the last one closes/removes.
import { syncModalScrollLock } from './modalScrollLock.js';
let originalContent = null, restoreTimer, restoreMeta;
export function restoreMobileZoom() {
  clearTimeout(restoreTimer);
  if (restoreMeta?.isConnected && originalContent !== null) restoreMeta.setAttribute('content', originalContent);
  originalContent = null;
  restoreMeta = null;
}
export function releaseMobileZoom(modal) {
  void modal;
}
export function finishMobileModalClose(modal) {
  releaseMobileZoom(modal);
  syncModalScrollLock();
  if (window.innerWidth < 768 || navigator.maxTouchPoints > 0) {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    requestAnimationFrame(() => {
      if (syncModalScrollLock()) return;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      void document.documentElement.offsetHeight;
    });
  }
}
export function resetMobileZoom(modal = document.body) {
  if (window.innerWidth >= 768) return;
  if (!window.visualViewport || window.visualViewport.scale <= 1.01) return;
  const meta = document.querySelector('meta[name="viewport"]');
  if (!meta) return;
  clearTimeout(restoreTimer);
  if (originalContent === null) { originalContent = meta.getAttribute('content'); restoreMeta = meta; }
  const original = originalContent;
  meta.setAttribute('content', `${original}, maximum-scale=1.0`);
  restoreTimer = setTimeout(() => {
    if (meta.isConnected && meta.getAttribute('content') === `${original}, maximum-scale=1.0`) meta.setAttribute('content', original);
    originalContent = null; restoreMeta = null;
  }, 150);
}
