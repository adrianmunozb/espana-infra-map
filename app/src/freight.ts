import type { FeatureCollection, LineString, Point } from 'geojson';
import { PORTS } from './data';

export const FREIGHT_COLORS = { terminal: '#d8ef81', port: '#76caff', corridor: '#d8ef81' };
export const FREIGHT_LABELS = {
  terminal: 'Terminal intermodal',
  port: 'Puerto con acceso ferroviario',
  corridor: 'Conexión ferroviaria esquemática',
};
export const FREIGHT_SOURCES = {
  adif: 'https://www.adif.es/sobre-adif/declaracion-red',
  ofe: 'https://cdn.transportes.gob.es/portal-web-transportes/ferroviario/observatorio/ofe_2024.pdf#page=131',
};

type FreightNode = {
  name: string;
  kind: 'port' | 'terminal';
  coordinates: [number, number];
  detail: string;
  source: string;
};

function port(name: string, detail: string, source: string): FreightNode {
  const { lon, lat } = PORTS.find((entry) => entry.name === name)!;
  return { name: `Puerto de ${name === 'Bahía de Algeciras' ? 'Algeciras' : name}`, kind: 'port', coordinates: [lon, lat], detail, source };
}

export const FREIGHT_NODES: Record<string, FreightNode> = {
  abronigal: {
    name: 'Madrid-Abroñigal',
    kind: 'terminal',
    coordinates: [-3.676467, 40.390368],
    detail: 'Terminal de mercancías con acceso para camiones desde la M-30 y operativa ferroviaria intermodal.',
    source: 'https://www.adif.es/documents/20124/31343075/ANEXO%2B5.A%2B%2BESPACIOS%2C%2BINSTALACIONES%2BY%2BMEDIOS%2BDE%2BLA%2BFASE%2BA.pdf/99c493bb-c96c-d515-0f78-6779774c5d61#page=4',
  },
  plaza: {
    name: 'Zaragoza-Plaza',
    kind: 'terminal',
    coordinates: [-1.034111, 41.638081],
    detail: 'Terminal de carga y descarga de contenedores entre tren y camión, con acceso por la A-2.',
    source: 'https://www.adif.es/documents/20124/6509622/20220701_instalaciones%2Bde%2Bservicio%2B-%2Bjulio%2B22_completa.pdf/1536af61-fd41-f31f-84ab-04c6f2f0b950?download=true&version=1.0#page=150',
  },
  tmz: {
    name: 'Terminal Marítima de Zaragoza (tmZ)',
    kind: 'terminal',
    coordinates: [-0.8565, 41.6912],
    detail: 'Puerto seco en Mercazaragoza con manipulación de contenedores y conexión ferroviaria con Barcelona.',
    source: 'https://www.portdebarcelona.cat/es/negocio-y-servicios/servicios/servicios-intermodales/terminales-maritimas-interiores/terminal-maritima-zaragoza-tmz',
  },
  pancorbo: {
    name: 'TELOF Pancorbo',
    kind: 'terminal',
    coordinates: [-3.121574, 42.624976],
    detail: 'Terminal logística ferroportuaria de contenedores en el polígono El Prado (Burgos).',
    source: 'https://sibport.es/gestion-y-explotacion-de-terminales-ferroviarias/',
  },
  algeciras: port('Bahía de Algeciras', 'Acceso ferroviario de mercancías por la terminal de Isla Verde Exterior.', 'https://www.apba.es/uploads/files/focomar/Carta_Servicios_APBA.pdf#page=5'),
  barcelona: port('Barcelona', 'Conexión ferroviaria de contenedores con terminales interiores como tmZ.', 'https://www.portdebarcelona.cat/es/negocio-y-servicios/servicios/servicios-intermodales/terminales-maritimas-interiores/terminal-maritima-zaragoza-tmz'),
  bilbao: port('Bilbao', 'Conexión ferroviaria con la terminal logística de Pancorbo.', 'https://www.bilbaoport.eus/noticias/inicio-del-servicio-ferroviario-pancorbo-puerto-bilbao/'),
  valencia: port('Valencia', 'Acceso directo a las redes de carretera y ferrocarril.', 'https://www.valenciaport.com/puertos/valencia/accesos/'),
};

export const FREIGHT_CORRIDORS = [
  { id: 'algeciras-madrid', port: 'algeciras', terminal: 'abronigal', name: 'Algeciras – Madrid-Abroñigal', detail: 'Enlace de mercancías entre Isla Verde Exterior y la terminal madrileña.', source: FREIGHT_NODES.algeciras.source },
  { id: 'barcelona-zaragoza', port: 'barcelona', terminal: 'tmz', name: 'Barcelona – Zaragoza tmZ', detail: 'Tráfico de contenedores entre el puerto y Mercazaragoza, incluida carga refrigerada.', source: FREIGHT_NODES.barcelona.source },
  { id: 'bilbao-pancorbo', port: 'bilbao', terminal: 'pancorbo', name: 'Bilbao – Pancorbo', detail: 'Enlace de contenedores entre el puerto y su terminal interior en Burgos.', source: FREIGHT_NODES.bilbao.source },
  { id: 'valencia-madrid', port: 'valencia', terminal: 'abronigal', name: 'Valencia – Madrid-Abroñigal', detail: 'Eje de mercancías con una autopista ferroviaria para semirremolques de camión.', source: 'https://www.valenciaport.com/el-ferrocarril-ya-saca-de-la-carretera-a-mas-de-160-000-camiones-del-corredor-valencia-madrid/' },
  { id: 'valencia-zaragoza', port: 'valencia', terminal: 'plaza', name: 'Valencia – Zaragoza-Plaza', detail: 'Enlace de contenedores entre el puerto de Valencia y la plataforma logística Plaza.', source: 'https://www.valenciaport.com/la-terminal-de-csp-spain-ya-opera-trenes-del-servicio-que-une-el-puerto-de-valencia-con-zaragoza/' },
];

export const FREIGHT_GEO: FeatureCollection<Point | LineString> = {
  type: 'FeatureCollection',
  features: [
    ...Object.entries(FREIGHT_NODES).map(([id, node]) => ({
      type: 'Feature' as const,
      properties: { id, name: node.name, kind: node.kind, detail: node.detail },
      geometry: { type: 'Point' as const, coordinates: node.coordinates },
    })),
    ...FREIGHT_CORRIDORS.map(({ id, name, port, terminal, detail }) => ({
      type: 'Feature' as const,
      properties: { id, name, kind: 'corridor', port, terminal, detail },
      geometry: { type: 'LineString' as const, coordinates: [FREIGHT_NODES[port].coordinates, FREIGHT_NODES[terminal].coordinates] },
    })),
  ],
};
