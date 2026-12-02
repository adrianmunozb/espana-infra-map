import { useState } from 'react';

// Piezas comunes de los menús laterales.

export function Toggle({ on, onClick, color, label, hint, dashed }: { on: boolean; onClick: () => void; color: string; label: string; hint?: string; dashed?: boolean }) {
  return (
    <button className={`tgl ${on ? 'on' : ''}`} onClick={onClick}>
      <i className={dashed ? 'dashed' : ''} style={{ ['--c' as string]: color }} />
      <span>{label}{hint && <small>{hint}</small>}</span>
      <em className="sw" />
    </button>
  );
}

export function MenuSection({ title, icon, children, defaultOpen = true }: { title: string; icon: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`msec ${open ? 'open' : ''}`}>
      <button className="msec-h" onClick={() => setOpen(!open)}><span>{icon}</span>{title}<em>{open ? '−' : '+'}</em></button>
      {open && <div className="msec-b">{children}</div>}
    </section>
  );
}
