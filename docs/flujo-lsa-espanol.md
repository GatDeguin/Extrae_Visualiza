# Flujo de LSA a español escrito

El entrenamiento recibe **los tensores que representan la expresión en LSA** como entrada y **los tokens del texto en español** como objetivo. El video y los subtítulos son las fuentes de las que se obtienen esas dos representaciones.

```mermaid
flowchart LR
    V["Video en LSA"] --> K["Keypoints"]
    K --> X["Espacio tensorial"]
    X --> A["Tensores de regiones y relaciones"]
    S["Subtítulos en español"] --> Y["Tokens"]
    A --> E["Entrenamiento"]
    Y --> E
    E --> M["Modelo de LSA a español escrito"]
    N["Nuevos tensores H553"] --> P["Predicción"]
    M --> P
    P --> H["Hipótesis en español"]
    K --> V3["Avatar 3D y MANUS"]
    HZ["Voz en español"] --> W["Whisper en el navegador"]
    W --> TX["Texto editable"]
    TX --> R["Recuperación de referencias LSA disponibles"]
    R --> S3["Movimiento de la secuencia y subtítulo"]
    S3 --> V3
```

## De las fuentes al modelo

1. **Video → keypoints → espacio tensorial.** MediaPipe Holistic registra hasta 553 puntos por cuadro, con sus tiempos y máscaras de observación. El extractor conserva la secuencia y calcula tensores de cada mano, cuerpo y regiones del rostro, incluidos labios, ojos y cejas. También calcula relaciones entre regiones, como el movimiento relativo de ambas manos y su posición respecto del rostro. Las máscaras permiten distinguir una observación ausente de un movimiento de valor cero.
2. **Subtítulos → tokens.** Se tokeniza el texto de referencia en su orden original en español. Las marcas de tiempo de un archivo SRT o VTT permiten mostrar los subtítulos en el reproductor. El corpus aporta el texto de referencia sin anotaciones de correspondencia entre sus palabras y los instantes de la seña.
3. **Tensores y tokens → entrenamiento.** La entrada reúne los tensores regionales y de interacción con sus máscaras. La supervisión es la secuencia de tokens de la referencia. El eje temporal de los tensores conserva el movimiento y el orden de los tokens conserva el orden del español. Ambos pueden tener longitudes distintas. El objetivo es aprender a generar español a partir de esa información visual, sin asignar tokens a cuadros ni a tensores anatómicos individuales.
4. **Modelo → español escrito.** En inferencia, el extractor calcula los tensores de una nueva seña. El modelo recibe esos tensores, genera tokens y el tokenizador los decodifica como texto en español.

## Recorrido en Windows

### Del habla en español al señante virtual en LSA

En **Voz a señas**, elegí **Dictar con micrófono**, grabá una intervención breve y tocá **Terminar dictado**. También podés cargar un audio de hasta 30 segundos o escribir directamente. Whisper tiny multilingüe se ejecuta en un trabajador del navegador. La primera transcripción carga unos 55 MB de modelo y motor desde el mismo sitio. El micrófono necesita permiso y HTTPS o localhost. Desde el enlace HTTP de Wi-Fi podés escribir o seleccionar un audio grabado en el teléfono. [Abrir el señante](https://gatdeguin.github.io/Extrae_Visualiza/?entrada=voz)

El texto reconocido queda a la vista y se puede corregir. Si coincide con el texto de una frase completa de LSA-T disponible para ajuste, MANUS reproduce la secuencia con su movimiento, ritmo y expresión capturados. Para una etiqueta de LSA64, reproduce una toma de esa seña aislada. Los paquetes H553 incorporados al repertorio tienen prioridad. La versión web también puede abrir las poses del catálogo y permite importar una secuencia H553 con su referencia. El detalle visible depende de los puntos presentes en la fuente.

Pages incluye 64 etiquetas de LSA64 y un índice de coincidencia exacta para 72 frases de ajuste de LSA-T. Para probar una referencia completa, elegí **¡Muchas gracias!** o escribí **Ya terminamos.** El navegador coteja una huella del texto normalizado y descarga la pose original cuando la reproducís. El índice publicado contiene identificadores y huellas. El H553 de una toma importada tiene prioridad sobre su pose de catálogo.

Cuando faltan señas, el panel señala las palabras sin cobertura. La reproducción de varias etiquetas aisladas sigue el orden de selección en español. Para sugerir una referencia cercana, el modelo de recuperación aprende el peso de los rasgos textuales sobre el repertorio disponible para ajuste. La sugerencia muestra el texto de la referencia y requiere confirmación. Podés corregir la transcripción, ensayar esa referencia o reproducir las coincidencias. Este modo permite comunicar las expresiones documentadas en el repertorio. La traducción productiva de oraciones nuevas y la comprensión del resultado por usuarios de LSA requieren otra evaluación.

### Captura y entrenamiento de LSA a español

Desde `D:\2026\SLT_LSA\Extrae_Visualiza`, el lanzador abre la biblioteca compartida en `..\data\lsa_tensor_studio`. Usa el entorno de MediaPipe para captura y el de PyTorch para entrenamiento y predicción. En una instalación independiente usa el entorno del repositorio o el Python activo. Para el modelo se necesita la implementación de `training_tools` de SLT_LSA.

| Etapa | Qué hacer | Qué queda disponible |
| --- | --- | --- |
| Capturar | En escritorio, elegí **Video**, **Webcam** o **Lote**. También podés usar los comandos `video`, `camera` y `batch`. | Paquete con puntos, reloj, máscaras e índice tensorial. Si elegiste guardar sólo puntos, usá `convert` después. |
| Revisar | Abrí el paquete en la biblioteca. Alterná video, puntos, **Avatar 3D · MANUS** y tensores. | Podés recorrer el mismo instante en las distintas vistas. **Descargar secuencia para Pages** conserva el movimiento de una captura propia o de un corpus. |
| Preparar supervisión | Para los corpus, usá `repos-train` por dataset y partición. Para material propio, indicá texto o un SRT/VTT que transcriba la secuencia completa, la grabación y su partición. | LSA-T aporta español por secuencia tensorial. LSA64 aporta una etiqueta por seña aislada. En una captura sin referencia también podés visualizar y ejecutar inferencia. |
| Entrenar | Ejecutá `train` con índices de una misma tarea y una carpeta nueva. | Pesos, vocabulario aprendido en Train, contrato de canales y recibo de la corrida. |
| Probar el modelo | Ejecutá `predict` sobre un paquete con tensores. En escritorio o Pages, abrí **Resultado del modelo** y seleccioná el JSON. | El visor comprueba la identidad del paquete, las huellas de puntos y tensores y el número de instantes. Muestra la hipótesis para la secuencia completa. Los subtítulos conservan su propia pista de reproducción. |

Para abrir el escritorio con la biblioteca de esta instalación:

```powershell
.\estudio.ps1 serve
```

Abrí la dirección que imprima el servidor. Para consultar la biblioteca desde un celular en la misma red, usá `serve --wifi IP_DE_LA_PC/24` con el prefijo que corresponda a tu red. El servidor imprime un enlace privado de acceso.

Para una grabación propia, estos ejemplos usan rutas de muestra. El archivo de referencia es opcional. Los cuadros del video conservan su reloj y los intervalos SRT/VTT sirven para mostrar texto durante la reproducción.

```powershell
.\estudio.ps1 video D:\Videos\toma.mp4 --reference-subtitles D:\Videos\toma.vtt --recording entrevista-01 --split train
.\estudio.ps1 batch --manifest D:\Videos\lote.jsonl
```

En un lote, cada fila JSONL puede declarar `path`, `reference_subtitles`, `recording` y `split`. Las rutas son relativas al manifiesto. Para LSA-T usá las anotaciones y los recibos de pista de la integración con repos_train. [Preparación de LSA-T y LSA64](corpus-lsa.md)

### Repetir una corrida con los datos locales verificados

Desde la raíz del repositorio del extractor, el siguiente ejemplo usa los índices LSA-T de esta instalación. Para experimentar con otras particiones indicá sus índices en `train`.

```powershell
$datos = '..\reports\datasets_lsa_20261204'
$corrida = Join-Path '..\data\entrenamientos' ('lsat-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
.\estudio.ps1 train --train "$datos\indices\lsat-local-train.jsonl" --dev "$datos\indices\lsat-local-dev.jsonl" --epochs 1 --output $corrida
$muestra = Get-Content -Encoding utf8 "$datos\indices\lsat-local-dev.jsonl" -TotalCount 1 | ConvertFrom-Json
$paquete = (Resolve-Path (Join-Path "$datos\indices" $muestra.package_path)).Path
.\estudio.ps1 predict $paquete --run $corrida --save "$corrida\prediccion.json"
.\estudio.ps1 export-sequence $paquete --save "$corrida\secuencia.json"
```

En [GitHub Pages](https://gatdeguin.github.io/Extrae_Visualiza/), abrí `secuencia.json` con **Abrir secuencia H553** y después `prediccion.json` en **Resultado del modelo**. Ambos archivos se leen en tu navegador. Para LSA64 elegí `lsa64-catalogo-train.jsonl` y `lsa64-catalogo-dev.jsonl` y una corrida nueva. Si ya tenés un checkpoint, podés empezar en `predict` con el ID de la biblioteca o la ruta de otro paquete del mismo espacio tensorial. El JSON registra los tokens emitidos y si la generación terminó con EOS o por el límite de longitud.

## Contrato de los archivos

| Archivo del extractor | Qué aporta |
| --- | --- |
| `manifest.json` | Identidad del paquete y referencia a los puntos extraídos. |
| `derived.json` | Índice de la secuencia tensorial. Identifica los puntos de origen, la receta y los archivos de tensores. |
| `spaces.json` y archivos `.npz` del directorio indicado por el índice | Descripción de los espacios y sus ejes, valores tensoriales y máscaras. |
| `dataset.jsonl` | Índice que vincula `tensors_index` con el texto de referencia `text`. También registra el origen (`clip_id`) y la partición del corpus. |

En el índice `lsa-repos-train-pair/2`, LSA-T usa `task=translation` y `target_unit=complete_video_published_text`. LSA64 usa `task=isolated_sign` y `target_unit=isolated_sign_class`, con clase, participante y repetición. El lector interpreta también los paquetes históricos. En ambos casos `word_sign_alignment` vale `null`. Se sigue `tensors_index` para cargar los valores y se tokeniza `text` de la misma referencia. [Integración de los corpus](corpus-lsa.md) · [Importación de repos_train](../visualization_tools/lsa_tensor_studio/repos_train.py)

## Ejecutar el entrenamiento

Desde la raíz de este repositorio, usá un entorno Python con NumPy, PyTorch y SentencePiece. Indicá en `--slt-root` la copia local de SLT_LSA que contiene el Transformer de investigación en `training_tools/train_lsa_char_transformer.py`. El entrenador inicia pesos nuevos con una proyección de entrada para H553. La extracción con MediaPipe puede hacerse en otro entorno.

```powershell
python -m visualization_tools.lsa_tensor_studio.train_h553 --slt-root "D:/2026/SLT_LSA" --train "./indices/lsat-train.jsonl" --dev "./indices/lsat-dev.jsonl" --epochs 2 --output "./corridas/lsat-01"
```

Reemplazá las rutas de los índices y elegí una carpeta de salida nueva. Cada partición acepta uno o más índices de `repos-train` o archivos `dataset.jsonl` de paquetes individuales. La lectura verifica las huellas de puntos y tensores, preserva las particiones y comprueba que las grabaciones identificadas de desarrollo estén separadas de entrenamiento. Se cargan 18 arreglos H553, sus máscaras y dos canales temporales. SentencePiece aprende sólo del texto de entrenamiento. El decodificador predice cada token a partir de los anteriores y de la memoria visual. [Implementación](../visualization_tools/lsa_tensor_studio/train_h553.py)

Cada época guarda los pesos y el estado del optimizador en `ultimo.pt`, y la pérdida media por token en `recibo.json`. El vocabulario se guarda en `vocabulario.model` y el orden de canales, las opciones del modelo y las huellas de los insumos en `contrato.json`.

La verificación en GPU del 4 de diciembre de 2026 completó ocho actualizaciones sobre 14 referencias de oraciones LSAT. Evaluó dos referencias de grabaciones distintas de las de entrenamiento. En otra corrida se verificó el formato de índices de `repos_train` con 18 ejemplos de señas aisladas de LSA64 y seis de desarrollo. Al recargar los pesos se reprodujo la pérdida en ambos conjuntos de desarrollo. La generación libre alcanzó 0/2 coincidencias exactas en LSAT y 0/6 en LSA64. La calidad de traducción requiere un estudio mayor. [Resultados de verificación](verificacion/entrenamiento-h553.json)
