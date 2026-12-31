import type { KeyboardEvent } from 'react';

/** Arrow keys, Home and End move through a radio group and pick, as native radios do. */
export function radioKeys(event: KeyboardEvent<HTMLElement>): void {
  const direction = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
  if (!direction && event.key !== 'Home' && event.key !== 'End') return;
  event.preventDefault();
  const buttons = Array.from(event.currentTarget.closest('[role="radiogroup"]')!.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
  const at = buttons.indexOf(event.currentTarget as HTMLButtonElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (at + direction + buttons.length) % buttons.length;
  buttons[next].focus();
  buttons[next].click();
}
