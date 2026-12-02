# Plan: sección «Bosques e incendios»

Objetivo: añadir a España en Red una sección nueva (junto a Infraestructuras, Energía, Economía y Mar Menor) que muestre:

1. **Qué hay**: dónde están los bosques y qué vegetación tienen (el combustible).
2. **Cuánto riesgo hay**: el peligro meteorológico de incendio de hoy y de los próximos días.
3. **Qué está ardiendo**: los focos activos detectados por satélite, casi en tiempo real.
4. **Qué ha ardido**: las áreas quemadas, su severidad y cómo se regeneran (Sentinel-2).
5. **Las cifras**: estadísticas por provincia y CCAA para el mapa coroplético.

Todas las fuentes son públicas y gratuitas. Algunas piden una clave gratuita que se obtiene registrándose con un correo (se indica en cada caso).

La arquitectura es la que ya existe, sin piezas nuevas:

- `pipeline/build_*.py`, que se ejecuta con GitHub Actions (`ingest.yml`), escribe en `app/public/data` y hace commit con `commit-data.sh`. Cloudflare Pages redespliega con cada commit.
- Pages Functions con `makeProxy` para los feeds en tiempo real, igual que Renfe y DGT.
- Capas WMS que el navegador pide directamente, sin ingesta.

---

## 1. Inventario de fuentes

### A. Vegetación y bosques (base, cambia poco)

| Fuente | Qué da | Formato / acceso | Coste | Cómo se integra |
|---|---|---|---|---|
| **Mapa Forestal de España (MFE25/MFE50)**, MITECO | Teselas forestales con especie dominante, fracción de cabida cubierta y tipo estructural. Es la referencia oficial. | WMS `https://wms.mapama.gob.es/sig/Biodiversidad/MFE/wms.aspx`, capa `MFE25_50`. Descargas por provincia en el Banco de Datos de la Naturaleza. MFE200 y MFE1000 tienen descarga directa. | Gratis, sin clave | Capa ráster WMS en MapLibre (cero ingesta). Para las estadísticas, MFE200 vectorial una vez al año. |
| **ESA WorldCover 10 m** (2020/2021) | Cobertura del suelo: árboles, matorral, pasto, cultivos, urbano | COG en AWS (`s3://esa-worldcover`), sin registro | Gratis | Se calcula una vez: % de árbol y de matorral por provincia, y una máscara de combustible para la interfaz urbano-forestal. |
| **Copernicus HRL Tree Cover Density / Forest Type** (10 m) | Densidad de copa (%) y frondosa frente a conífera | Copernicus Land Monitoring Service (cuenta EU Login gratuita) | Gratis | Opcional: refina el modelo de combustible (las coníferas arden peor). |
| **Global Forest Change (Hansen / GFW)** | Pérdida de cubierta arbórea por año desde 2001 | Teselas GeoTIFF públicas en Google Cloud Storage | Gratis | Cada año: hectáreas de arbolado perdidas por provincia. Se cruza con las áreas quemadas. |
| **CORINE Land Cover 2018** (EEA) / **SIOSE** (IGN) | Usos del suelo armonizados | WMS y descarga | Gratis | Respaldo y contexto. |
| **Inventario Forestal Nacional (IFN3/IFN4)**, MITECO | Existencias, biomasa y especies por provincia | Excel y bases de datos por provincia | Gratis | Tabla para el panel de cada provincia (biomasa = carga de combustible). |

### B. Riesgo de incendio (diario)

| Fuente | Qué da | Formato / acceso | Coste | Cómo se integra |
|---|---|---|---|---|
| **AEMET: predicción de riesgo meteorológico de incendios** | Nivel de riesgo en 6 clases (muy bajo a extremo), basado en el FWI canadiense, a 1 km, para hoy y los 6 días siguientes | GeoTIFF diario descargable desde el visor. AEMET OpenData necesita una API key gratuita. | Gratis | **Pipeline diario** (§3): GeoTIFF → PNG paletizado con transparencia + % de superficie en riesgo alto o mayor por provincia. |
| **EFFIS / CEMS: Fire Weather Index** (ECMWF 8 km, hasta 9 días) | FWI y subíndices (FFMC, DMC, DC, ISI, BUI). Contexto europeo. | WMS de EFFIS (capa `ecmwf007.fwi` con `TIME`) | Gratis | Capa WMS directa. Si no tiene CORS, pasa por un proxy de Pages Function. |
| **ERA5 Fire danger reanalysis** (Copernicus CDS) | FWI diario histórico desde 1940 | API del CDS (cuenta gratuita) | Gratis | Una vez al año: climatología por provincia, para mostrar el **riesgo de hoy frente al normal** (anomalía). Fase 4. |
| **Zonas de Alto Riesgo (ZAR)** de cada CCAA | Zonas declaradas oficialmente | Muy heterogéneo (WMS y shapefiles autonómicos) | Gratis | Fase 4. Se empieza por las CCAA que lo publican en WMS. |

### C. Fuego activo por satélite (casi tiempo real)

| Fuente | Qué da | Acceso | Coste | Cómo se integra |
|---|---|---|---|---|
| **NASA FIRMS: VIIRS 375 m** (S-NPP, NOAA-20, NOAA-21) **y MODIS 1 km** | Puntos de anomalía térmica con hora, FRP (potencia radiativa, MW) y confianza. Varios pasos al día, con 3 h de latencia o menos. | API `https://firms.modaps.eosdis.nasa.gov/api/area/csv/{MAP_KEY}/{SOURCE}/{bbox}/{días}` con un **MAP_KEY gratuito** | Gratis (límite holgado, unas 5000 transacciones cada 10 min según fuentes secundarias) | **Directo**: Pages Function `functions/firms/[[path]].ts` con `makeProxy` (TTL 15 min, clave guardada en un secreto de Cloudflare). **Archivo**: job diario que guarda el histórico. |
| **Meteosat / MTG: LSA SAF FRP-PIXEL** | Fuego cada 10-15 min desde órbita geoestacionaria. Menos resolución, pero ve la evolución hora a hora. | LSA SAF (registro gratuito) | Gratis | Fase 4, opcional: «pulso» del incendio grande activo. |
| **Sentinel-3 SLSTR FRP** | Focos nocturnos y diurnos a 1 km | Copernicus Data Space (cuenta gratuita) | Gratis | Opcional, complemento de FIRMS. |

### D. Áreas quemadas y severidad (la parte de satélite «chula»)

| Fuente | Qué da | Acceso | Coste | Cómo se integra |
|---|---|---|---|---|
| **EFFIS Burnt Areas** (MODIS y VIIRS, mapeo rápido) | Polígonos de incendios de 30 ha o más desde 2000: fecha, superficie y % por tipo de vegetación (bosque, matorral, agrícola) | Servicio de descarga de EFFIS (base de datos «en tiempo real») y WMS | Gratis | Job diario en campaña y semanal fuera de ella. Genera `burnt_<año>.geojson` y alimenta el listado de grandes incendios. |
| **Sentinel-2 L2A** (Element 84 STAC, el mismo catálogo que ya usa el Mar Menor) | Imágenes de 10-20 m. Con ellas se calcula **dNBR** = NBR(pre) − NBR(post), con NBR = (B8A − B12)/(B8A + B12), y se clasifica la severidad (escala USGS). | `earth-search.aws.element84.com/v1`, colección `sentinel-2-c1-l2a`, sin registro | Gratis | **Nuevo `build_fire_severity.py`** que reutiliza la lógica de `build_marmenor_sat.py` (búsqueda STAC, lectura por ventana de COG, máscara SCL, caché `.npz`). Para cada incendio EFFIS de 500 ha o más: PNG de severidad, PNG de color real antes y después, y hectáreas por clase. |
| **Sentinel-2: regeneración** | Curva de NDVI mensual dentro del perímetro quemado frente a un anillo sin quemar alrededor | Igual | Gratis | Job mensual: serie de recuperación por incendio, mostrada en un gráfico del panel. |
| **Landsat 8/9 C2 L2** (Element 84, `landsat-c2-l2`) | Igual que Sentinel-2, pero con histórico anterior a 2017 | Igual | Gratis | Fase 4: severidad de incendios históricos (por ejemplo, Doñana 2017 o Sierra de la Culebra 2022, que ya cae en S2). |
| **MODIS MCD64A1** (500 m, mensual) | Área quemada global homogénea desde 2000 | Microsoft Planetary Computer STAC (sin clave) | Gratis | Serie larga homogénea por provincia, para contrastarla con EGIF. |

### E. Estadística oficial

| Fuente | Qué da | Acceso | Coste | Cómo se integra |
|---|---|---|---|---|
| **EGIF, MITECO** (desde 1968) | Cada incendio con municipio, causa, superficie arbolada y no arbolada, tiempos de detección y extinción, medios. Más de 150 campos por parte. | Buscador web con exportación a Excel y XML, más la base histórica completa descargable | Gratis | Una vez al año (la EGIF definitiva sale con retraso): agregados por provincia y año, causas, % de intencionalidad. |
| **Avances informativos de incendios, MITECO** (año en curso, provisional) | Cifras provisionales por CCAA | PDF periódicos | Gratis | **Se reutiliza `watch_pdfs.py`**: nueva fuente `miteco_iiff`. |
| **EFFIS: estadísticas por país y NUTS3** | Hectáreas quemadas en la campaña actual frente a la media 2006-hoy, por provincia | Portal de estadísticas de EFFIS | Gratis | Job semanal: coroplético «campaña actual frente a la media». |

---

## 2. Qué se ve en la app

Nueva pestaña **«Bosques e incendios»** (`Section = 'bosques'`, hash `#bosques`), con la misma estructura de menú lateral, mapa y panel que el resto.

**Menú lateral (`MenuSection` + `Toggle`, como `InfraMenu`):**

- 🌲 **Vegetación**: Mapa Forestal (WMS) · Arbolado/matorral (WorldCover) · Pérdida de arbolado por año (Hansen)
- 🔥 **Riesgo**: Riesgo AEMET con selector de día (hoy … +6) · FWI europeo (EFFIS) · Anomalía frente a lo normal (fase 4)
- 🛰️ **Fuego activo**: Focos de las últimas 24 h y de 7 días (FIRMS VIIRS/MODIS, círculos con tamaño según FRP y color según antigüedad) · Mapa de calor del año
- ⬛ **Áreas quemadas**: Perímetros por año · Severidad dNBR (incendios grandes)
- 📊 **Coroplético por provincia/CCAA**: % superficie forestal · ha quemadas este año · ha quemadas frente a la media de 10 años · nº de incendios · % de territorio en riesgo alto hoy · focos en 7 días · % de incendios intencionados

**Panel derecho:**

- Sin selección: ranking de provincias y lista de **grandes incendios del año** (EFFIS, 500 ha o más).
- Al pulsar un incendio: ficha con fechas, ha, tipo de vegetación, **comparador antes/después** (Sentinel-2 en color real con deslizador), mapa de severidad, hectáreas por clase y **curva de regeneración NDVI**. Es un «especial» parecido a `MarMenor.tsx`, reutilizando `charts.tsx`.
- Al pulsar una provincia: superficie forestal, especies dominantes (IFN), serie histórica de ha quemadas (EGIF 1968-hoy) y causas.

**Técnica de mapa:** los WMS van como fuentes `raster` de MapLibre con plantilla `{bbox-epsg-3857}`. Los PNG del pipeline van como `image` source con las cuatro esquinas, igual que las capas del Mar Menor. Los focos FIRMS van con `ScatterplotLayer` de deck.gl, que ya se usa para los trenes. Los perímetros van como GeoJSON.

---

## 3. Ingesta periódica

Se añaden jobs a `.github/workflows/ingest.yml` y opciones nuevas a `workflow_dispatch` (`riesgo`, `fuegos`, `quemadas`, `severidad`, `bosques`). Horas en UTC, minutos «raros» para no coincidir con los picos de GitHub:

| Job | Script | Cron | Qué hace | Commit |
|---|---|---|---|---|
| `riesgo` | `build_fire_risk.py` | `13 7 * * *` (a diario; ajustar a la hora real de publicación de AEMET) | Descarga los GeoTIFF de hoy … +6, los reproyecta a 3857 y los paletiza en `fire/risk_d0..d6.png` (**nombres fijos**, que se sobrescriben). Calcula el % de superficie por clase y provincia en `fire_risk.json`. | A diario en campaña |
| `fuegos` | `build_firms_archive.py` | `27 3 * * *` | Pide 2 días de VIIRS (×3 satélites) y MODIS para la bbox de España + Canarias, elimina duplicados y añade al año en curso: `fire/firms_<año>.json` (puntos compactos) y agregados por provincia y día. | A diario si hay focos |
| *(directo)* | `functions/firms/[[path]].ts` | — | Proxy con caché de 15 min para la vista de 24 h / 7 días. La clave va en un secreto de Cloudflare y nunca llega al navegador. | — |
| `quemadas` | `build_burnt_areas.py` | `47 4 * * *` | Del 1 de junio al 31 de octubre, a diario; el resto del año solo los lunes (la comprobación va dentro del script). Descarga los polígonos EFFIS de España y genera `burnt_<año>.geojson` + `fires_index.json`. | Solo si hay cambios |
| `severidad` | `build_fire_severity.py` | `5 5 * * 2,5` | Para cada incendio de 500 ha o más sin mapa, o con escena posterior todavía nublada: busca la escena pre (mediana de las despejadas, 30 días antes) y la post (primera despejada tras el fin), calcula dNBR y genera los PNG. Caché en `actions/cache` (`data/raw/s2fire`), como el job `sat`. | Solo si hay nuevos |
| `regeneracion` | dentro de `build_fire_severity.py --regen` | `33 6 2 * *` (mensual) | Añade el punto de NDVI del mes a cada incendio de los últimos 5 años. | Mensual |
| `bosques` | `build_forest_base.py` | `19 4 15 2 *` (anual) + manual | MFE200, WorldCover, Hansen (año nuevo), IFN, EGIF y climatología ERA5: indicadores fijos por provincia en `forest.json`. | Anual |
| `pdfs` (ya existe) | `watch_pdfs.py` | ya existe | Se añade la fuente `miteco_iiff` (avances informativos). | Ya existe |

**Tamaño del repositorio:** la carpeta `sat/` del Mar Menor ya ocupa unos 23 MB. Para no inflar el historial de git:

- Riesgo: 7 PNG con nombres fijos, paletizados a 1 km (unos 40-80 KB cada uno). Son pocos MB al mes de historial.
- FIRMS: un JSON por año con columnas compactas (lat/lon redondeados a 3 decimales, fecha como entero, FRP).
- Severidad: solo incendios de 500 ha o más (decenas al año), con PNG recortados a la bbox del incendio.
- Si aun así crece demasiado, la salida es mover los PNG diarios a una rama `data` o a una GitHub Release. No hace falta pagar almacenamiento.

**Secretos que tienes que crear tú** (registro gratuito con correo; yo no puedo crear las cuentas):

- `FIRMS_MAP_KEY`: en firms.modaps.eosdis.nasa.gov/api/map_key. Va en GitHub Secrets y en las variables de entorno de Cloudflare Pages.
- `AEMET_API_KEY`: en opendata.aemet.es. Solo hace falta si el GeoTIFF de riesgo no se puede bajar del visor sin clave.
- (Fase 4) Cuenta de Copernicus CDS para ERA5 y de EU Login para el HRL.

---

## 4. Fases

| Fase | Contenido | Ingesta nueva |
|---|---|---|
| **1. MVP** | Pestaña nueva, Mapa Forestal (WMS), FWI de EFFIS (WMS) y focos FIRMS en directo (Pages Function) | Ninguna (todo en directo) |
| **2. Riesgo y cifras** | Riesgo AEMET diario con selector de día, archivo FIRMS, áreas quemadas EFFIS, coroplético por CCAA (y por provincia con `prov.geojson`), lista de grandes incendios | Jobs `riesgo`, `fuegos`, `quemadas` |
| **3. Satélite** | Severidad dNBR, antes/después en color real, curva de regeneración, EGIF histórico, pérdida de arbolado Hansen | Jobs `severidad`, `regeneracion`, `bosques` |
| **4. Extras** | Anomalía de FWI frente a la climatología ERA5, interfaz urbano-forestal (combustible de WorldCover junto a edificios de OSM), ZAR autonómicas, Meteosat FRP cada 15 min, severidad histórica con Landsat | Ampliar los jobs existentes |

---

### Estado de la fase 1 (2 dic 2026)

Hecha: pestaña `#bosques` (`src/Forest.tsx`, `src/fires.ts`), Pages Function `functions/firms/[[path]].ts` y proxy `/firms` en `vite.config.ts`. Comprobado contra los servicios reales:

- **WMS de EFFIS** (`https://maps.effis.emergency.copernicus.eu/effis`): CORS abierto y EPSG:3857.
  - `mf010.fwi`: hoy y 3 días de previsión, archivo desde 2018 con `TIME`.
  - `modis.ba.season` y `modis.ba.2016` a `modis.ba.2025`: puntos a escala pequeña y perímetros al acercar. Ojo: las variantes `.poly`/`.point` solo sirven EPSG:4326/3035.
  - `fuel_map`: modelos de Rothermel, 2017.
  - También están `mf010.ffmc/dmc/dc/isi/bui/anomaly/ranking`, útiles para la fase 4.
- **WMS del Mapa Forestal (MITECO)**: devuelve `NullReferenceException` en el servidor para cualquier petición, así que queda fuera hasta que lo arreglen. La alternativa es descargar el MFE y generar teselas propias (fase 3).
- **FIRMS**: sin clave responde `Invalid MAP_KEY.` y la app muestra cómo configurarla. El parseo y la visualización se probaron con datos simulados.

## 5. Por comprobar antes de construir

- **AEMET**: URL exacta y hora de publicación del GeoTIFF de riesgo, y si hace falta la API key.
- **EFFIS**: endpoint y formato exactos de la descarga de áreas quemadas (WFS, shapefile o CSV) y si sus WMS envían cabeceras CORS. Si no, se usa un proxy con `makeProxy`.
- **WMS del MITECO**: comprobar CORS y si sirve EPSG:3857 (los metadatos solo citan 4258/4230). Si no lo sirve, hay que reproyectar en una Pages Function o pasar a teselas propias.
- **FIRMS**: confirmar el límite oficial de transacciones de la clave (con la caché de 15 min el consumo es mínimo).
- **Licencias y atribución**: Copernicus/EFFIS (atribución obligatoria), NASA FIRMS (libre, citar), AEMET (reutilización con atribución), MITECO (licencia abierta). Hay que añadir las atribuciones al pie del mapa, como ya se hace con OpenFreeMap y OpenInfraMap.
