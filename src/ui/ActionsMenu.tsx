import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function ActionsMenu({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const position = () => {
      const t = trigger.current!.getBoundingClientRect();
      const m = menu.current!.getBoundingClientRect();
      menu.current!.style.left = `${Math.max(8, Math.min(t.right - m.width, innerWidth - m.width - 8))}px`;
      menu.current!.style.top = `${Math.max(8, t.bottom + m.height + 8 < innerHeight ? t.bottom + 5 : t.top - m.height - 5)}px`;
    };
    position();
    menu.current.querySelector<HTMLElement>('button, select')?.focus();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => { window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !menu.current?.contains(e.target) && !trigger.current?.contains(e.target)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); trigger.current?.focus(); }
      if (e.key === 'Tab') setOpen(false);
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && document.activeElement?.tagName !== 'SELECT') {
        const items = Array.from(menu.current?.querySelectorAll<HTMLElement>('button, select') ?? []);
        const i = items.indexOf(document.activeElement as HTMLElement);
        e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    window.addEventListener('pointerdown', outside, true); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', key); };
  }, [open]);
  return <><button ref={trigger} className="iconBtn" aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open} onClick={e => { e.stopPropagation(); setOpen(!open); }}>⋯</button>
    {open && createPortal(<div className="contextMenu" ref={menu} role="dialog" aria-label={label} onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); if ((e.target as HTMLElement).closest('button')) { setOpen(false); trigger.current?.focus(); } }}>{children}</div>, document.body)}</>;
}

export function InlineRename({ value, label, onSave, onCancel }: { value: string; label: string; onSave: (value: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(value);
  const finished = useRef(false);
  const commit = () => { if (finished.current) return; finished.current = true; if (draft.trim()) onSave(draft.trim()); else onCancel(); };
  return <input className="inlineRename field" aria-label={label} autoFocus value={draft} onFocus={e => e.currentTarget.select()} onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()} onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={e => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    if (e.key === 'Escape') { e.preventDefault(); finished.current = true; onCancel(); }
  }} />;
}
