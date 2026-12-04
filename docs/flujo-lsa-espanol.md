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

En los paquetes importados desde `repos_train`, el campo `target_unit` conserva el valor histórico `complete_video_published_text`. Describe el alcance del **texto publicado**. El campo `word_sign_alignment` vale `null`. Al preparar los datos se sigue `tensors_index` para cargar los valores numéricos y se tokeniza `text` de la misma referencia. [Generación del índice de pares](../visualization_tools/lsa_tensor_studio/jobs.py) · [Importación de repos_train](../visualization_tools/lsa_tensor_studio/repos_train.py)

## Estado de la integración

El extractor ya exporta los tensores H553 y el índice que permite recuperar su referencia textual. El proyecto de investigación cuenta con un entrenador experimental que usa una representación visual previa y un tokenizador de español. Queda por verificar una corrida de entrenamiento y evaluación que consuma los tensores H553 exportados y mida la traducción sobre grabaciones reservadas.
