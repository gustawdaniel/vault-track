export function shortcutKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target && event.target instanceof HTMLElement &&
      (event.target.isContentEditable || event.target.closest('input, textarea, select, [role="textbox"], [role="dialog"], dialog'))) return;
  if (event.key === '?') return event.repeat ? undefined : '?';
  if (event.shiftKey || (event.repeat && !['j','k'].includes(event.key))) return;
  return event.key.toLowerCase();
}
