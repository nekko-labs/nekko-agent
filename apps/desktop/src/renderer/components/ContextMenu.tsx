import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

export function ContextMenu({ x, y, onClose, children, wide = false }: { x: number; y: number; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Callers pass a fresh onClose each render; read the latest through a ref so the
  // effect runs once. Re-running it re-focused the menu on every parent render, which
  // pulled the caret out of a field inside it (a group name) whenever a chat updated.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    ref.current?.focus();
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) close.current(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close.current(); };
    const resize = () => close.current();
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', resize);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key); window.removeEventListener('resize', resize); };
  }, []);
  // A wide one is a popover panel (Share), the design system's 400 wide.
  const width = wide ? 400 : 256;
  const top = Math.max(8, Math.min(y, window.innerHeight - (wide ? 480 : 360)));
  return createPortal(<div ref={ref} role={wide ? 'dialog' : 'menu'} tabIndex={-1} className="context-menu card fixed z-[100] overflow-auto p-2 shadow-(--shadow-float) outline-hidden" style={{ width: Math.min(width, window.innerWidth - 16), left: Math.max(8, Math.min(x, window.innerWidth - width - 16)), top, maxHeight: `min(80vh, calc(100vh - ${top + 8}px))` }} onContextMenu={(e) => e.preventDefault()}>{children}</div>, document.body);
}

export function ContextAction({ children, onClick, disabled = false }: { children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return <button role="menuitem" disabled={disabled} className="block w-full rounded-lg px-3 py-2 text-left text-xs context-action disabled:cursor-not-allowed disabled:opacity-40" onClick={onClick}>{children}</button>;
}
