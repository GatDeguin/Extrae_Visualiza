# Estudio de puntos y tensores para LSA

Herramienta de escritorio para extraer, revisar y convertir los puntos de una persona que seña. El motor y el visor trabajan en el equipo local.

El lanzador de Windows reúne captura, corpus, entrenamiento y predicción. También permite exportar cualquier paquete H553 para reproducirlo con el avatar en Pages. [Recorrido y comandos](../../docs/flujo-lsa-espanol.md)

## Abrir el visor

Ejecutá este comando desde PowerShell en la raíz del proyecto.

```powershell
& .\.venv-mp-local\Scripts\python.exe -B -m visualization_tools.lsa_tensor_studio serve
```

Abrí [Visor local](http://127.0.0.1:8767/). El visor carga en el panel **Paquetes** las extracciones bajo `data/lsa_tensor_studio`. La opción global `--output` permite abrir o crear otro directorio de paquetes.

### Ver desde el celular por Wi-Fi

Conectá la PC y el celular a la misma red. En otra terminal, reemplazá la dirección de ejemplo por la IPv4 y el prefijo de tu PC. En Windows podés consultarlos con `ipconfig`.

```powershell
& .\.venv-mp-local\Scripts\python.exe -B -m visualization_tools.lsa_tensor_studio serve --wifi 192.168.1.100/24 --port 8768
```

Abrí en el celular el enlace con clave que imprime el comando. El visor de Wi-Fi permite reproducir los paquetes guardados y consultar el avatar, los subtítulos y los tensores. Las operaciones de captura y edición siguen disponibles en el visor de la PC. La clave cambia al reiniciar el modo Wi-Fi. Si Windows bloquea la conexión, habilitá una regla TCP entrante para ese puerto y la subred local.

### Operar en el visor

- **Video.** Elegí un archivo o pegá su ruta absoluta. El selector del navegador guarda una copia en `.inputs` dentro del directorio local de salida. La ruta usa el original en su ubicación. Podés elegir un ROI en píxeles.
- **Webcam.** Elegí el índice de cámara. La vista muestra el video con las regiones seleccionadas. **Detener** cierra la cámara, sella los puntos capturados y genera sus tensores. Los cuadros de cámara utilizados por el visor se conservan en memoria durante la sesión.
- **Lote.** Pegá rutas, una por línea, indicá una carpeta o elegí un manifiesto JSON/JSONL. Cada archivo se sella por separado. Al reanudar con la misma entrada, se verifican y reutilizan los paquetes completos y se vuelven a intentar los demás.
- **Inspección.** Elegí un paquete, avanzá con las flechas y activá las capas anatómicas o las relaciones. El inspector muestra coordenadas, disponibilidad de cada componente y reloj. El zoom por región se combina con el espejo de pantalla. La gráfica muestra energía en 120, 300 y 800 ms. Elegí inicio y final exclusivo para exportar un tramo con su procedencia y los tensores calculados sobre el historial original.
- **Avatar 3D.** El visor abre en Avatar 3D. Elegí un paquete y reproducí el clip para ver postura, cabeza, rostro, manos y dedos desde los puntos de cada cuadro. **Personaje MANUS** muestra el mismo cuadro sobre su cuerpo articulado y **Comparar** reúne ambas vistas. Podés cambiar el ángulo, hacer zoom y activar las capas de evidencia. La profundidad procede de estimaciones monoculares con escalas locales por articulador. La vista frontal preserva la proyección observada.
- **Tensores.** Elegí un array del catálogo, el cuadro y la sección para ver el mapa de valores y su máscara. La matriz dirigida entre dos regiones muestra distancia, componentes con signo del desplazamiento o módulo de velocidad relativa. El ZIP de tensores incluye la definición de los espacios y los arrays completos.
- **Subtítulos.** En Video y puntos y en Avatar 3D, la banda de subtítulos sigue el reloj fuente. Un paquete de LSA-T usa la referencia publicada dentro de sus intervalos editoriales. Si el original tiene un SRT o VTT del mismo nombre, el visor lo puede usar. También podés adjuntar una pista al paquete con el selector y ajustar su desfase en milisegundos. La pista adjunta queda separada de la referencia de entrenamiento.

Cada fuente corresponde a una persona. Para archivos con varias personas, fijá el recorte de quien seña o proporcioná el recibo de pista del proyecto. Un ROI creado por el usuario y un recorte acreditado por un recibo conservan su procedencia. La selección automática corresponde al seguimiento de una persona de MediaPipe dentro del encuadre. La identidad transversal y el alcance lingüístico se comprueban en el corpus.

### Avatar modelado en Blender

El visor carga quince piezas exportadas con Blender 5.3. La nuca se une a la base del cráneo y la parte inferior del cuello entra entre las clavículas. La profundidad de los brazos procede de la pose 3D de MediaPipe cuando está disponible. Los codos se flexionan alrededor del punto observado y las mangas acompañan el volumen de los hombros. Los paquetes que sólo contienen profundidad normalizada también se pueden reproducir.

Cada mano tiene una palma con volumen en la base del pulgar, pliegues entre los dedos y cinco dedos articulados. Las falanges mantienen su eje entre nudillos y la palma comparte el contorno del antebrazo en la muñeca. Si un nudillo sale de cuadro, la piel del dedo llega hasta el último tramo conectado. Los puntos observados más allá de ese corte siguen disponibles en el inspector y en los tensores. Elegí **Mano izquierda** o **Mano derecha** en **Vista** para inspeccionar cada articulación en el espacio local.

La oposición del pulgar se estima con la orientación de la palma y los planos de flexión de sus falanges. La uña y la yema acompañan ese giro en ambas manos. En un primer plano podés distinguir el relieve palmar del dorso y seguir la orientación de la uña al abrir y cerrar la mano.

Las longitudes y los ángulos de las falanges durante una seña vienen de los puntos observados. Para completar el volumen, el modelo usa proporciones de referencia de 530 adultos japoneses. Se calibraron por separado el ancho y el espesor de las articulaciones, el ancho de cada yema y uña, y la sección de la muñeca. La referencia se midió en manos derechas y se aplica por simetría a la izquierda. La distancia de referencia entre centros de nudillos se estima en 64,05 mm a partir del ancho externo de la mano. La escala del visor procede de los puntos de cada mano. El estudio neutral de Blender también usa el largo dorsal de los dedos y el largo desde el pliegue de la muñeca hasta la punta del dedo medio. [Makiko Kouchi, AIST, 2012](https://www.airc.aist.go.jp/dhrt/hand/index.html) · [Definiciones de las medidas](https://www.airc.aist.go.jp/dhrt/hand/data/list.html)

En el primer plano de cada mano podés girar el modelo y pulsar **Comparar mano** para ver, junto a la animación, una referencia fotorealista de palma, dorso, canto o pinza. Ambas vistas del avatar comparten la pose. La piel y los pliegues cambian con la flexión. La proximidad de dedos, cara y mano opuesta modula la sombra. En **Capas → Medir reproducción** podés comprobar los tiempos del dispositivo. [Cambios de las manos, pruebas y referencias](manos-implementacion.md)

Durante la reproducción del avatar, el visor pide los puntos por bloques y usa los tiempos originales del paquete para mover las manos y sincronizar los subtítulos. Al pausar, carga el cuadro completo para inspeccionar sus tensores. En pantallas pequeñas adapta la resolución de dibujo y simplifica los materiales.

La vista **Rostro · primer plano** sigue el desplazamiento de la cabeza durante la reproducción. Cada iris usa el pigmento de Blender y queda recortado por los párpados observados, con un tamaño independiente de la apertura del ojo. Las cejas se deforman con sus puntos y el contorno interior de los labios define la cavidad oral. La dentadura superior es una aproximación visual que se muestra según la apertura y la anchura de la boca.

En **Perfil** se ven el hélix, el antihélix, el trago y la cavidad de la oreja. El cráneo se ajusta al contorno facial y a las sienes en cada cuadro. El peinado y las orejas son formas modeladas en Blender que siguen ese ajuste. Los mechones comparten una malla y las fibras se filtran según el tamaño que ocupan en pantalla.

El archivo editable incluye las mallas canónicas, un estudio de pose con armadura de tórax, cervical, clavículas, brazos y antebrazos, y la escena **Estudio LSA · manos** con vistas palmar y dorsal. [Archivo de Blender](blender/avatar-lsa.blend) · [Script de exportación](blender/build_avatar.py)

Para regenerar el GLB, la trama y el archivo editable, ejecutá estos comandos en la raíz del proyecto.

```powershell
$blender = 'C:/Program Files/Blender Foundation/Blender 5.3/blender.exe'
& $blender --background --factory-startup --python-exit-code 1 --python visualization_tools/lsa_tensor_studio/blender/build_avatar.py -- --asset-dir visualization_tools/lsa_tensor_studio/web/assets --blend visualization_tools/lsa_tensor_studio/blender/avatar-lsa.blend
```

## CLI

```powershell
$python = '.\.venv-mp-local\Scripts\python.exe'
$studio = 'visualization_tools.lsa_tensor_studio'
& $python -B -m $studio video 'D:\ruta\clip.mp4'
& $python -B -m $studio video 'D:\ruta\clip.mp4' --roi 180 0 1920 1080 --points-only
& $python -B -m $studio batch --manifest 'D:\ruta\lista.json'
& $python -B -m $studio convert 'ID-DEL-PAQUETE'
& $python -B -m $studio camera --camera 0
& $python -B -m $studio verify 'ID-DEL-PAQUETE'
```

La cámara por CLI guarda la captura al presionar Ctrl+C. `--seconds` define un límite opcional. `--profile legacy` usa Holistic refinado para comparar con KP79 histórico. `import-h553` recibe KP79, H553, su recibo y el video original para cotejar el reloj, cuando esté disponible.

Un manifiesto de lote puede incluir `path`, `sha256`, `roi`, `track_receipt`, `subtitle`, `clip_id`, `recording`, `split`, `published_spans` y `stride`. Las rutas relativas del manifiesto se resuelven junto a éste. Los subtítulos acreditados se copian literalmente y se vinculan al turno entero.

```json
{
  "videos": [
    {
      "path": "clip-01.mp4",
      "roi": [180, 0, 1920, 1080],
      "recording": "grabacion-01",
      "subtitle": "El agua tiene un valor muy grande."
    }
  ]
}
```

## Leer un paquete

| Archivo | Contenido |
| --- | --- |
| `manifest.json` | Perfil, modelo, versión de captura, procedencia, reloj, dimensiones, capacidad, cobertura, rendimiento e índice de bloques con SHA-256. |
| `keypoints.npz` y bloques numerados | 553 slots, coordenadas, visibilidad cuando existe, máscaras por componente, índices y relojes, ROI, salidas world locales y blendshapes disponibles. |
| `derived.json` y subdirectorio tensorial | Huella de los puntos, receta de conversión, `spaces.json` y `tensors.npz` en bloques. Incluye tensores por articulador, transformaciones, relaciones, velocidad, aceleración, covarianza y energía, y una proyección a KP79. |
| `dataset.jsonl` | Par visual y subtítulo literal, con grabación y pista cuando están documentadas. El alineamiento seña–palabra permanece indeterminado. |

Para relacionar regiones, el conversor comparte un plano corporal XY y conserva los XYZ world por separado según su origen. Los valores sin soporte se acompañan de máscaras. La energía es cuadrática y se exporta junto con dirección y orden de los movimientos. Las salidas de proximidad y mirada son indicadores geométricos. Su interpretación en LSA se valida aparte.

## Dependencias y verificación

El entorno del proyecto `.venv-mp-local` usa Python 3.10, MediaPipe 0.10.14, OpenCV y NumPy. El perfil Tasks usa el archivo local `safari_prototype/site/vendor/mediapipe/holistic_landmarker.task`. FFmpeg obtiene el PTS entero y su base de tiempo. Se descubre en `LSA_STUDIO_FFMPEG`, el PATH o el binario empaquetado de este proyecto. Cuando se usa el lector alternativo de OpenCV, su reloj se identifica como estimado y se invalida para derivadas temporales certificadas. Los fallos nativos del detector se aíslan por captura. Los fallos de apertura o de procedencia se informan en la cola.

Three.js r180 y su [licencia MIT](web/vendor/three/LICENSE) están incluidos entre los recursos del visor. La vista del avatar usa WebGL 2. Las vistas de video y tensores siguen ejecutándose en el navegador cuando su contexto 3D no está disponible.

```powershell
& .\.venv-mp-local\Scripts\python.exe -B -m pytest tests/test_lsa_tensor_studio_capture.py tests/test_lsa_tensor_studio_tensors.py tests/test_lsa_tensor_studio_pipeline.py tests/test_lsa_tensor_studio_subtitles.py tests/test_lsa_tensor_studio_blender_asset.py -p no:cacheprovider -q
node --test tests/test_lsa_tensor_studio_avatar_motion.mjs
```

[Diseño, alcance lingüístico y plan de evaluación](../../docs/superpowers/specs/2026-12-03-extractor-visualizador-tensores-lsa-design.md)
