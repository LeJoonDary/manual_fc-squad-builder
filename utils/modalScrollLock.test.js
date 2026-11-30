// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { observeModalScrollLock, syncModalScrollLock } from './modalScrollLock.js';

test('tracks overlapping dialogs and clears stale inline locks after the final close', async () => {
  document.body.innerHTML = '<div class="modal" hidden></div><dialog></dialog>';
  const stop = observeModalScrollLock();
  const modal = document.querySelector('.modal'), dialog = document.querySelector('dialog');
  try {
    modal.hidden = false; dialog.open = true;
    await Promise.resolve();
    expect(document.documentElement.classList.contains('is-modal-open')).toBe(true);
    dialog.open = false; syncModalScrollLock();
    expect(document.body.classList.contains('is-modal-open')).toBe(true);
    document.body.style.overflow = 'hidden'; document.documentElement.style.touchAction = 'none';
    modal.hidden = true; await Promise.resolve();
    expect(document.body.classList.contains('is-modal-open')).toBe(false);
    expect(document.body.style.overflow).toBe('');
    expect(document.documentElement.style.touchAction).not.toBe('none');
  } finally { stop(); document.body.replaceChildren(); }
});
