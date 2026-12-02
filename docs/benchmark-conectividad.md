# Benchmark de Conectividad digital

Ejecutar desde `app` con las dependencias de npm y Google Chrome instalados.

```powershell
npm ci
npm run build
npm run bench:connectivity -- dist desktop 5
npm run bench:connectivity -- dist mobile 5
```

Para comparar versiones con el mismo benchmark, compilar cada una en un directorio distinto y pasar su ruta en lugar de `dist`. El comando devuelve JSON con todas las muestras y sus percentiles. La primera iteración sirve de calentamiento y se descarta.

Cada muestra abre Economía en un contexto nuevo de Chrome y espera a que se monten los dos mapas. El cronómetro empieza al activar Conectividad digital. El benchmark registra el primer municipio dibujado, la cobertura visible en ambos mapas con sus teselas cargadas, y la disponibilidad de los datos y del buscador. Después vuelve a Economía y mide otra apertura con la misma cámara. Las cifras de red incluyen únicamente el cuerpo comprimido de las respuestas de cobertura.

- **Escritorio** usa 1440 × 900 y red local sin limitación.
- **Móvil** usa 390 × 844, 1,6 Mbit/s de descarga y 80 ms de latencia simulada. La CPU es la del equipo de prueba.
- Los dos perfiles sirven archivos locales con gzip y simulan las teselas del mapa base y las peticiones externas. Así se mide la sección sin depender de servicios externos, ni de la carga inicial de la aplicación.
- Con `COVERAGE_VERIFY=1` el último caso también comprueba 5G, búsqueda por código INE, encuadre, selección en el mapa de Canarias y cierre del detalle.

La compilación prepara las teselas de cobertura y un índice de municipios a partir del mismo GeoJSON que utiliza la ingesta. Los contornos se simplifican según el zoom. En el acercamiento máximo de las teselas (z10) se comprobó que aparecen los 8.132 municipios y que sus categorías coinciden con los cuatro indicadores del GeoJSON. Los porcentajes del buscador y del detalle conservan la precisión de origen.

## Resultados del 2 de diciembre de 2026

| Perfil y apertura | Mediana anterior | Mediana optimizada | Mejora |
|---|---:|---:|---:|
| Escritorio, primera apertura | 5.472 ms | 1.576 ms | 3,5× |
| Escritorio, reapertura | 4.527 ms | 33 ms | 137× |
| Móvil, primera apertura | 17.605 ms | 3.613 ms | 4,9× |
| Móvil, reapertura | 3.654 ms | 31 ms | 118× |

La primera apertura transfirió 657 kB en escritorio y 587 kB en móvil, frente a 2.653 kB antes de la mejora. Las reaperturas del benchmark reutilizaron los mapas con la misma cámara y registraron cero peticiones de cobertura. El objetivo de 25× se alcanzó en reapertura. La primera apertura quedó por debajo del objetivo en ambos perfiles.

Los tiempos detallados y las muestras individuales están en [conectividad.json](../bench/results/conectividad.json). Se realizaron cinco muestras por versión en escritorio y tres en móvil.
