export function syncModalScrollLock() {
  const open = Boolean(document.querySelector('.modal:not([hidden]), dialog[open]'));
  for (const node of [document.documentElement, document.body]) {
    node.classList.toggle('is-modal-open', open);
    if (!open) {
      for (const property of ['overflow', 'overflow-x', 'overflow-y']) {
        if (node.style.getPropertyValue(property) === 'hidden') node.style.removeProperty(property);
      }
      if (node.style.touchAction === 'none') node.style.removeProperty('touch-action');
    }
  }
  return open;
}

export function observeModalScrollLock() {
  const observer = new MutationObserver(syncModalScrollLock);
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'open'] });
  document.addEventListener('close', syncModalScrollLock, true);
  syncModalScrollLock();
  return () => { observer.disconnect(); document.removeEventListener('close', syncModalScrollLock, true); };
}
