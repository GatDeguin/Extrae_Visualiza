# Extrae_Visualiza

Extractor de puntos y visualizador de Lengua de Señas Argentina (LSA). Procesa la webcam, un video o un lote con MediaPipe Holistic. Permite revisar 553 puntos de rostro, cuerpo y manos, reproducir la seña en un avatar Three.js y sincronizar subtítulos SRT o VTT. Exporta los puntos, sus máscaras y tiempos, y los tensores por región y entre regiones para preparar datos de entrenamiento.

## Probar en GitHub Pages

Abrí el [explorador de señas](https://gatdeguin.github.io/Extrae_Visualiza/) desde la computadora o el celular. Tocá **Reproducir** para ver una apertura y giro de manos sintéticos. Podés rotar el avatar, acercarte a una mano y activar las capas de puntos, malla y relaciones.

Con **Abrir video** o **Usar cámara**, MediaPipe procesa la imagen en el navegador. La primera captura descarga unos 29 MB de modelo y runtime. El cuadro muestra los puntos, las conexiones y la covarianza espacial 2D de la región elegida. **Descargar cuadro JSON** guarda los puntos, la máscara, los tensores 2D y las distancias entre pares observados de ese instante. Podés cargar subtítulos SRT o VTT en la sección bajo el visor. El ejemplo ilustra el movimiento y carece de glosa lingüística.

La aplicación de escritorio permite procesar lotes, guardar secuencias y exportar los paquetes completos de entrenamiento.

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
