# Atlas anatómico de Manus

La geometría de **avatar-anatomy.glb** deriva de **BodyParts3D, © The Database Center for Life Science (DBCLS)**. El atlas original representa un adulto de referencia. Las inserciones, el ajuste al cuerpo de Manus y el movimiento son aproximaciones de visualización.

## Procedencia

- **BodyParts3D 4.0.** Superficies identificadas por códigos FJ, distribuidas por DBCLS bajo Creative Commons Atribución 4.0 Internacional. Manus lee la conversión de geometría de JIC y conserva el identificador de origen de cada estructura. [Base de datos](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html) · [Licencia de DBCLS](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html) · [Distribución de JIC](https://github.com/JICio/tcm-3d) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- **BodyParts3D 3.0.** Las superficies complementarias del rostro y del tronco con identificadores FMA provienen de las conversiones STL distribuidas por Kevin-Mattheus Moerman. Se conservan sus atribuciones y condiciones Creative Commons Atribución-CompartirIgual 2.1 Japón. [Distribución y licencia de los datos STL](https://github.com/Kevin-Mattheus-Moerman/BodyParts3D/blob/main/LICENSE_content) · [CC BY-SA 2.1 JP](https://creativecommons.org/licenses/by-sa/2.1/jp/).
- **Publicación original.** Mitsuhashi y colaboradores (2009), *BodyParts3D. 3D structure database for anatomical concepts*. [Nucleic Acids Research](https://doi.org/10.1093/nar/gkn613).

## Adaptaciones

Manus registró los dos atlas sobre la malla exterior del avatar, redujo polígonos por estructura, calculó normales, asignó pesos para la animación, creó materiales y texturas y tradujo las etiquetas al español. Los músculos que atraviesan articulaciones distribuyen sus influencias a lo largo de la superficie. Las cabezas y porciones musculares tienen etiquetas independientes cuando la fuente las distingue.

La capa ósea presenta también dientes, cartílagos costales y discos. La capa tendinosa combina tendones individualizados por DBCLS, fascias identificadas y porciones distales o proximales delimitadas sobre el músculo fuente. La unión musculotendinosa se ha delimitado para la visualización. Cada tramo conserva el identificador de su superficie original. La anatomía y la malla externa proceden de sujetos y modelos diferentes.

La adaptación combinada **avatar-anatomy.glb** se distribuye bajo [CC BY-SA 2.1 JP](https://creativecommons.org/licenses/by-sa/2.1/jp/). Los derechos de los datos fuente y las atribuciones anteriores se conservan.

En la versión femenina se conserva la topología de las tres capas, los nombres de las estructuras y el rig. La posición de las superficies se adaptó a la forma del cuerpo mediante correspondencias geométricas y puntos articulares. Esta adaptación conserva las licencias del atlas combinado.
