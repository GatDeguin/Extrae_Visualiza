# Extrae_Visualiza

Extractor de puntos y visualizador de Lengua de Señas Argentina (LSA). Procesa la webcam, un video o un lote con MediaPipe Holistic. Permite revisar 553 puntos de rostro, cuerpo y manos, reproducir la seña en un avatar Three.js y sincronizar subtítulos SRT o VTT. Exporta los puntos, sus máscaras y tiempos, y los tensores por región y entre regiones para preparar datos de entrenamiento.

En Windows, `estudio.ps1` reúne captura, conversión, integración con repos_train, entrenamiento e inferencia. La biblioteca local permite descargar una secuencia para abrirla en Pages con **Abrir secuencia H553**. Si ejecutás `predict`, cargá su JSON en **Resultado del modelo** para leer la salida junto al avatar. [Recorrido completo y comandos](docs/flujo-lsa-espanol.md)

## Probar en GitHub Pages

Abrí **Voz a señas** y dictá en español, elegí un audio o escribí, por ejemplo, «Gracias». Vas a ver el texto reconocido, la referencia del repertorio y la seña en **Avatar 3D**. Si elegiste **Personaje MANUS** o **Comparar**, la seña se reproduce en esa vista. Las palabras sin cobertura quedan visibles. [Abrir Voz a señas](https://gatdeguin.github.io/Extrae_Visualiza/?entrada=voz)

Abrí el [explorador de señas](https://gatdeguin.github.io/Extrae_Visualiza/) desde la computadora o el celular. Tocá **Reproducir** para ver una apertura y giro de manos sintéticos. Podés rotar el avatar, acercarte a una mano y activar las capas de puntos, malla y relaciones.

Con **Abrir video** o **Usar cámara**, MediaPipe procesa la imagen en el navegador. La primera captura descarga unos 29 MB de modelo y runtime. El cuadro muestra los puntos, las conexiones y la covarianza espacial 2D de la región elegida. **Descargar cuadro JSON** guarda los puntos, la máscara, los tensores 2D y las distancias entre pares observados de ese instante. Podés cargar subtítulos SRT o VTT en la sección bajo el visor. El ejemplo ilustra el movimiento y carece de glosa lingüística.

La aplicación de escritorio permite procesar lotes, guardar secuencias y exportar los paquetes completos de entrenamiento.

### Avatar 3D y MANUS

[Abrir la comparación en GitHub Pages](https://gatdeguin.github.io/Extrae_Visualiza/?view=avatar&modo=comparar)

El escritorio y Pages abren **Avatar 3D**, que reconstruye el movimiento desde los puntos extraídos. Podés explorar la superficie facial, las manos y las relaciones. **Personaje MANUS** adapta la misma muestra a un cuerpo articulado y permite reproducirla por CPU en navegadores que carecen de WebGL 2. **Comparar** presenta las dos vistas con un solo control de reproducción, búsqueda y subtítulos. Podés encuadrar una mano o el rostro desde cualquiera de las dos vistas. En el celular los paneles aparecen uno debajo del otro. La biblioteca local y su visor por Wi-Fi también abren los paquetes de un lote.

Para revisar la adaptación, activá **Inspeccionar puntos H553** en MANUS y seleccioná una articulación. El inspector identifica el punto original y, cuando hay una articulación correspondiente, la separación proyectada en píxeles del cuadro de origen. La escala de comparación usa referencias del cuerpo o de la palma según el encuadre. Los puntos de la superficie facial se pueden inspeccionar individualmente. **Grabar avatar** descarga la vista elegida con el subtítulo activo. En **Comparar** reúne las dos imágenes del mismo cuadro y distingue las copias editadas y las poses retenidas. [Guía de revisión y resultados con LSA-T y LSA64](docs/ajuste-avatar-h553.md)

El selector de personaje reúne los dos cuerpos MANUS, cuatro personajes Rocketbox y la importación de GLB. En el estudio podés inspeccionar el rig, explorar músculos, huesos y tendones, acercar una mano en detalle HD, cambiar vestuario e iluminación o editar una pose. La anatomía de los cuerpos MANUS usa un atlas, los personajes Rocketbox usan una representación esquemática y el detalle HD de mano tiene sus propias capas. La reconstrucción monocular estima la orientación y el movimiento visibles. Los tejidos interiores y su apariencia proceden del modelo.

**Exportar** guarda poses, personajes, imágenes, capas anatómicas o el proyecto del estudio. Para descargar las observaciones originales del cuadro en Pages, usá **Descargar cuadro JSON**. Para entrenamiento, usá los paquetes del extractor de escritorio con el índice de tensores y el texto de referencia. Las ediciones de apariencia y pose se guardan por separado. [Funciones y créditos del estudio](visualization_tools/lsa_tensor_studio/web/manus-estudio/LEEME.md)

Podés abrir directamente el [primer plano de oposición y pinza](https://gatdeguin.github.io/Extrae_Visualiza/?vista=left&ejercicio=pinch&t=2.3&angulo=perfil). La opción **Manos** alterna el modelo texturizado de `manus-three.zip` y la escultura paramétrica. En **Capas** podés cambiar la iluminación y el tono de piel. **Comparar mano** muestra las cuatro referencias sintéticas. Bajo el visor podés calibrar distancias con una longitud conocida, guardar el perfil de la persona o grabar sólo la animación. [Cambios y pruebas de las 50 propuestas anatómicas](docs/anatomia-manus.md)

## Usar material de repos_train

Abrí el catálogo de [LSA-T en Pages](https://gatdeguin.github.io/Extrae_Visualiza/?dataset=lsat) o el de [LSA64 en Pages](https://gatdeguin.github.io/Extrae_Visualiza/?dataset=lsa64). Podés buscar en las 8.459 referencias de noticias por ID o grabación y en las 3.200 señas aisladas por clase, participante y repetición. Para buscar por el texto de una noticia, abrí el archivo oficial `meta.csv` con el selector de anotaciones de la página. Los archivos elegidos se leen en el navegador.

Desde una ficha podés reproducir la pose de la fuente o abrir la secuencia H553 guardada en el escritorio, probar Estudio MANUS y examinar las regiones y sus relaciones. Las poses originales tienen 543 puntos en GloSL LSA-T y 75 en LSA64. El extractor H553 guarda hasta 553 puntos, máscaras y reloj propio. En LSA-T la referencia en español supervisa la secuencia tensorial entera. En LSA64 la etiqueta identifica una clase de seña aislada. [Guía de integración de los dos corpus](docs/corpus-lsa.md)

Desde el extractor, este ejemplo usa la caché local y el catálogo de la revisión `0f28c0ed9c9950a843aba86506b3fa9c7ea7a520`. Reemplazá las rutas por las tuyas. El comando procesa los videos de la partición seleccionada y escribe un índice de pares de texto y tensores H553.

```powershell
python -m visualization_tools.lsa_tensor_studio --output ./paquetes repos-train --catalog ../repos_train/docs/catalog --cache-manifest ./cache/manifest.jsonl --dataset lsa64 --split train --index ./indices/lsa64-train.jsonl
```

Para vincular paquetes LSA-T ya extraídos, elegí `--dataset lsat` e indicá `--packages RUTA_DEL_PAQUETE --annotations RUTA_META_CSV`. Para desarrollo local dentro de Train, agregá `--split dev --local-partition RUTA_DEL_MANIFIESTO_DEV`. El índice guarda tanto la partición de repos_train como el uso local.

## Ejecutar en Windows

Desde la raíz de este repositorio, con Python 3.10 de 64 bits, ejecutá en PowerShell lo siguiente.

```powershell
py -3.10 -m venv .venv-mp-local
& .\.venv-mp-local\Scripts\python.exe -m pip install -r requirements.txt
& .\.venv-mp-local\Scripts\python.exe -m visualization_tools.lsa_tensor_studio serve
```

Abrí el [visor local](http://127.0.0.1:8767/), elegí **Video**, **Webcam** o **Lote** y procesá la fuente. El visor guarda los resultados en `data/lsa_tensor_studio/`. Para conservar los tiempos de presentación originales de los videos, instalá FFmpeg y agregá su ejecutable al PATH o indicá su ruta en `LSA_STUDIO_FFMPEG`. Con OpenCV como lector alternativo se registran tiempos estimados.

## Ver desde el celular

En la misma red Wi-Fi, iniciá el visor de lectura en otra terminal. Reemplazá la dirección y el prefijo de ejemplo por los de la PC.

```powershell
& .\.venv-mp-local\Scripts\python.exe -m visualization_tools.lsa_tensor_studio serve --wifi 192.168.1.100/24 --port 8768
```

Abrí en el celular el enlace con clave que imprime el comando. Desde allí podés reproducir paquetes guardados, rotar el avatar y consultar los subtítulos y tensores.

## Recursos

- [Guía de captura, formatos y comandos](visualization_tools/lsa_tensor_studio/README.md)
- [Modelo editable en Blender](visualization_tools/lsa_tensor_studio/blender/avatar-lsa.blend) y [modelo GLB del visor](visualization_tools/lsa_tensor_studio/web/assets/avatar-blender.glb)
- [Anatomía, referencias y verificación de las manos](visualization_tools/lsa_tensor_studio/manos-implementacion.md)
- [Diseño de los espacios tensoriales y alcance lingüístico](docs/superpowers/specs/2026-12-03-extractor-visualizador-tensores-lsa-design.md)

El modelo Holistic Landmarker de MediaPipe está incluido en la ruta que usa el extractor. La versión float16/1 tiene SHA-256 `e2dab61191e2dcd0a15f943d8e3ed1dce13c82dfa597b9dd39f562975a50c3f8`. [Distribución original de Google](https://storage.googleapis.com/mediapipe-models/holistic_landmarker/holistic_landmarker/float16/1/holistic_landmarker.task) · [Licencia de Three.js](visualization_tools/lsa_tensor_studio/web/vendor/three/LICENSE)

La edición web usa el [runtime MediaPipe Tasks Vision 1.2.3](https://www.npmjs.com/package/@mediapipe/tasks-vision/v/1.2.3) con el envío de métricas desactivado. El ejemplo usa los vértices del [rostro canónico de MediaPipe v0.10.14](https://github.com/google-ai-edge/mediapipe/blob/v0.10.14/mediapipe/modules/face_geometry/data/canonical_face_model.obj), convertidos a JSON. [Licencia Apache 2.0](safari_prototype/site/vendor/mediapipe/LICENSE)

## Pruebas

Con Node.js 24 y el entorno Python instalado, ejecutá desde la raíz del repositorio.

```powershell
& .\.venv-mp-local\Scripts\python.exe -m pip install pytest
& .\.venv-mp-local\Scripts\python.exe -m pytest tests -q
$pruebas = Get-ChildItem tests -Filter '*.mjs' | ForEach-Object { $_.FullName }
node --test $pruebas
```
