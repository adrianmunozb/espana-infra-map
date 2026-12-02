import { useEffect, useState } from 'react';
import type { ImageSourceSpecification } from 'maplibre-gl';

export interface FwiForecast {
  issued: string;
  coordinates: ImageSourceSpecification['coordinates'];
  images: Record<string, string>;
}

let forecastRequest: Promise<FwiForecast | null> | undefined;

export function useFwiForecast(enabled: boolean) {
  const [forecast, setForecast] = useState<FwiForecast | null>();
  useEffect(() => {
    let active = true;
    forecastRequest ??= fetch(import.meta.env.BASE_URL + 'data/fwi.json', {
      priority: enabled ? 'high' : 'low',
      signal: AbortSignal.timeout(5000),
    })
      .then(async (response) => {
        if (!response.ok) return null;
        const bundle: FwiForecast = await response.json();
        return bundle?.images && bundle.coordinates?.length === 4 ? bundle : null;
      })
      .catch(() => null);
    forecastRequest.then((result) => { if (active) setForecast(result); });
    return () => { active = false; };
  }, [enabled]);
  // El día de emisión se conserva hasta que el despliegue diario lo sustituye.
  if (forecast && Date.now() >= Date.parse(forecast.issued) + 2 * 864e5) return null;
  return forecast;
}
