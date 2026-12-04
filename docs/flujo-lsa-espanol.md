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
```

## De las fuentes al modelo

1. **Video → keypoints → espacio tensorial.** MediaPipe Holistic registra hasta 553 puntos por cuadro, con sus tiempos y máscaras de observación. El extractor conserva la secuencia y calcula tensores de cada mano, cuerpo y regiones del rostro, incluidos labios, ojos y cejas. También calcula relaciones entre regiones, como el movimiento relativo de ambas manos y su posición respecto del rostro. Las máscaras permiten distinguir una observación ausente de un movimiento de valor cero.
2. **Subtítulos → tokens.** Se tokeniza el texto de referencia en su orden original en español. Las marcas de tiempo de un archivo SRT o VTT permiten mostrar los subtítulos en el reproductor. El corpus aporta el texto de referencia sin anotaciones de correspondencia entre sus palabras y los instantes de la seña.
3. **Tensores y tokens → entrenamiento.** La entrada reúne los tensores regionales y de interacción con sus máscaras. La supervisión es la secuencia de tokens de la referencia. El eje temporal de los tensores conserva el movimiento y el orden de los tokens conserva el orden del español. Ambos pueden tener longitudes distintas. El objetivo es aprender a generar español a partir de esa información visual, sin asignar tokens a cuadros ni a tensores anatómicos individuales.
4. **Modelo → español escrito.** En inferencia, el extractor calcula los tensores de una nueva seña. El modelo recibe esos tensores, genera tokens y el tokenizador los decodifica como texto en español.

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
