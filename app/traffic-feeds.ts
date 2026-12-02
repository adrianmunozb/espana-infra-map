export const REGIONAL_TRAFFIC = {
  catalunya: {
    label: 'Servei Català de Trànsit',
    catalog: 'https://datos.gob.es/es/catalogo/a09002970-incidencias-viarias-en-tiempo-real-en-cataluna',
    upstream: 'https://www.gencat.cat/transit/opendata/incidenciesGML.xml',
    root: 'FeatureCollection',
  },
  euskadi: {
    label: 'Trafikoa',
    catalog: 'https://nap.dgt.es/es/dataset/incidencias-dt-gv',
    upstream: 'https://nap.dgt.es/datex2/dt-gv/SituationPublication/all/content.xml',
    root: 'd2LogicalModel',
  },
} as const;
