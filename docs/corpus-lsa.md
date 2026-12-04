# Trabajar con LSA-T y LSA64

| Corpus | Unidad y objetivo | Partición de repos_train | Pose de la fuente |
| --- | --- | --- | --- |
| LSA-T | Tensores de una persona en LSA y referencia escrita en español. Traducción de secuencias. | 6.747 train, 898 dev, 814 test por episodio | GloSL `.pose` con 543 puntos. El HDF5 que distribuye MIDUSI es otra edición. |
| LSA64 | Una seña aislada con ID de clase, participante y repetición. Supervisión léxica. | 1.920 train, 640 dev, 640 test. Participantes 1–6, 7–8 y 9–10, respectivamente. | NPY de 75 puntos, pose y dos manos. La versión española de la etiqueta es orientativa. |

## Explorar

Elegí el corpus en Pages, buscá una muestra y abrí su ficha. La pose original se obtiene de la fuente versionada al solicitarla. Para ver el H553 de una extracción, abrí su JSON portátil. Podés volver al mismo cuadro después de examinar las manos en MANUS o los tensores de la vista. Cargar el CSV oficial de LSA-T habilita la búsqueda por subtítulo. Una partición local consignada en un índice se muestra junto a la de catálogo. [LSA-T](https://gatdeguin.github.io/Extrae_Visualiza/?dataset=lsat) · [LSA64](https://gatdeguin.github.io/Extrae_Visualiza/?dataset=lsa64)

En el visor de escritorio o por Wi-Fi, la biblioteca muestra los paquetes importados. Al abrir un paquete se recuperan su video local, sus puntos y sus espacios tensoriales. El botón de descarga para Pages genera un JSON de reproducción. El índice de entrenamiento aloja las rutas y huellas que permiten abrir los arreglos numéricos en su precisión original.

## Incorporar videos del corpus

Los siguientes ejemplos se ejecutan en la raíz de Extrae_Visualiza con repos_train en la carpeta contigua. Para LSA64, el cliente oficial del catálogo extrae por ID desde el ZIP de videos que ya tengas. Cada ejecución puede seleccionar un subconjunto. Para procesar una partición completa, el cliente de repos_train acepta `--all` en lugar de `--limit`. Usá una caché por partición.

```powershell
python ../repos_train/tools/train_data.py fetch --dataset lsa64 --split train --kind video --lsa64-zip D:/datos/lsa64_raw.zip --out D:/datos/cache-lsa64-train --limit 12
python -m visualization_tools.lsa_tensor_studio --output D:/datos/paquetes repos-train --dataset lsa64 --split train --catalog ../repos_train/docs/catalog --cache-manifest D:/datos/cache-lsa64-train/manifest.jsonl --index D:/datos/indices/lsa64-train.jsonl
```

Para un LSA-T oficial ya descargado, el adaptador recorre los MP4 una vez, coteja los 8.459 IDs y genera el manifiesto RGB con el texto y la grabación del CSV fijado. El argumento `--official-manifest` debe apuntar dentro de la copia privada, en una carpeta que contenga los videos. Reemplazá las rutas del ejemplo por las de tu instalación.

```powershell
python -m visualization_tools.lsa_tensor_studio.catalog_web --catalog ../repos_train/docs/catalog --destination D:/datos/catalogos --official-clips D:/datos/LSA-T/clips/cuts --annotations D:/datos/LSA-T/meta.csv --official-manifest D:/datos/LSA-T/repos-train-videos.jsonl
python -m visualization_tools.lsa_tensor_studio --output D:/datos/paquetes repos-train --dataset lsat --split train --catalog ../repos_train/docs/catalog --cache-manifest D:/datos/LSA-T/repos-train-videos.jsonl --annotations D:/datos/LSA-T/meta.csv --track-receipts D:/datos/recibos --track-archives-root D:/datos --local-partition D:/datos/ajuste-permitido.json --index D:/datos/indices/lsat-train.jsonl
```

Los recibos `<id>.json` identifican a la persona que seña y remiten al archivo de puntos revisado. Cuando el corpus contiene varias personas, la selección conserva los cuadros certificados por esa pista. Para LSA-T ya extraído se pueden pasar una o varias carpetas en `--packages`. Para LSA64 también se puede combinar `--packages` con uno o más manifiestos RGB de caché. La vinculación comprueba la identidad y las huellas de cada paquete.

## Entrenar y evaluar

Prepará un índice train y otro dev de la misma tarea y del mismo esquema tensorial. Para el protocolo local LSA-T ambos conjuntos proceden del Train del catálogo y conservan sus familias de grabación apartadas. Usá las particiones dev y test del catálogo según el protocolo de evaluación que corresponda. En LSA64 se apartan los participantes. El vocabulario del entrenador se ajusta al texto de train. Los tiempos de subtítulos pertenecen a la reproducción y `word_sign_alignment` se conserva en `null`.

```powershell
python -m visualization_tools.lsa_tensor_studio.train_h553 --slt-root D:/2026/SLT_LSA --train D:/datos/indices/lsat-train.jsonl --dev D:/datos/indices/lsat-dev.jsonl --epochs 1 --output D:/datos/corridas/lsat-01
```

Los JSONL `lsa-repos-train-pair/2` conservan tarea, partición de catálogo, partición efectiva, versión de la fuente y huellas. Los índices previos siguen siendo legibles. El entrenamiento de traducción en LSA-T y el ensayo de predicción de la etiqueta en LSA64 usan corridas independientes. [Contrato tensorial y entrenamiento](flujo-lsa-espanol.md)

## Procedencia

El catálogo público contiene metadatos de descubrimiento. El video y las poses se obtienen de la fuente o de la caché elegida por la persona usuaria. Las transcripciones completas y las secuencias privadas exportadas permanecen en la instalación local. [Catálogo fijado de repos_train](https://github.com/GatDeguin/repos_train/tree/0f28c0ed9c9950a843aba86506b3fa9c7ea7a520) · [LSA-T de MIDUSI](https://midusi.github.io/LSA-T/) · [LSA64 de Ronchetti et al.](https://facundoq.github.io/datasets/lsa64/)
