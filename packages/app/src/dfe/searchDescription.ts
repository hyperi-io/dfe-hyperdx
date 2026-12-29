// The search box's "Searching for" text is capped and scrolls, but upstream
// closes the panel as soon as the textarea loses focus.
const DESCRIPTION = '[data-testid="search-query-description"]';

function keepPanelOpen(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest(DESCRIPTION)) {
    event.preventDefault();
  }
}

// Focus cannot leave the textarea, so Page Up and Page Down scroll from there.
function scrollByKeyboard(event: KeyboardEvent) {
  const direction = { PageUp: -1, PageDown: 1 }[event.key];
  if (!direction || !(event.target instanceof HTMLTextAreaElement)) return;
  const text = document.querySelector(DESCRIPTION);
  if (!text || text.scrollHeight <= text.clientHeight) return;
  event.preventDefault();
  text.scrollTop += direction * text.clientHeight;
}

if (typeof document !== 'undefined') {
  document.addEventListener('mousedown', keepPanelOpen);
  document.addEventListener('keydown', scrollByKeyboard);
}
