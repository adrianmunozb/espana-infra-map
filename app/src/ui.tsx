import type { Marker as MapMarker } from 'maplibre-gl';
import { useId, useState } from 'react';

// Piezas comunes de los menús laterales.

export function Toggle({ on, onClick, color, label, hint, dashed }: { on: boolean; onClick: () => void; color: string; label: string; hint?: string; dashed?: boolean }) {
  const id = useId();
  return (
    <button type="button" role="switch" aria-checked={on} aria-labelledby={id} aria-describedby={hint ? `${id}-hint` : undefined} className={`tgl ${on ? 'on' : ''}`} onClick={onClick}>
      <i aria-hidden className={dashed ? 'dashed' : ''} style={{ ['--c' as string]: color }} />
      <span><span id={id}>{label}</span>{hint && <small id={`${id}-hint`}>{hint}</small>}</span>
      <em className="sw" aria-hidden />
    </button>
  );
}

export function MenuSection({ title, children, defaultOpen = true }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <section className="msec">
      <h3><button type="button" className="msec-h" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>{title}<Chevron /></button></h3>
      <div id={id} className="msec-b" hidden={!open}>{children}</div>
    </section>
  );
}

export function Chevron() {
  return <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><path d="m4 6 4 4 4-4" /></svg>;
}

export const MAP_LOCALE = {
  'Map.Title': 'Mapa',
  'NavigationControl.ZoomIn': 'Acercar',
  'NavigationControl.ZoomOut': 'Alejar',
  'NavigationControl.ResetBearing': 'Orientar al norte',
  'AttributionControl.ToggleAttribution': 'Fuentes del mapa',
};

// MapLibre assigns its marker a button role. The child is already a native button.
export function markButtonContainer(marker: MapMarker | null) {
  const container = marker?.getElement();
  if (!container) return;
  container.setAttribute('role', 'presentation');
  container.setAttribute('aria-label', '');
}
