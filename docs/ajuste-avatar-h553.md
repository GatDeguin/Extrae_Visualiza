# Cómo evaluar el avatar sobre una seña

Para revisar una seña, abrí **Avatar 3D · MANUS → Comparar**. La reconstrucción permite examinar lo que registró el detector, incluidas las ausencias de puntos. El personaje permite juzgar la forma de la mano, la postura, la silueta y la expresión en movimiento. Las dos superficies usan el mismo cuadro, tiempo y reconstrucción de las manos. Podés abrir el mismo paquete desde la biblioteca del escritorio o importar su secuencia H553 en Pages.

La vista inicial es **Avatar 3D**. Para ver esa seña sobre el cuerpo articulado elegí **Personaje MANUS**. En **Comparar**, seguí la posición de la muñeca respecto de la cara y la dirección del índice en ambas vistas. La muñeca y las falanges de MANUS toman como referencia la mano reconstruida por Avatar 3D. El brazo ajusta el alcance a la longitud de los huesos del personaje. La postura de los codos y la separación entre las puntas pueden variar con las proporciones del modelo y la corrección de colisiones.

En MANUS, **De pie, pies fijos** mantiene la pelvis y los apoyos mientras el tren superior sigue la seña. Para inspeccionar un paso o un cambio de apoyo, elegí **Cuerpo completo capturado**. **Guardar pose** conserva la adaptación original de los puntos del detector. **Piel con ajuste visual (.glb)** guarda el personaje o la mano de detalle tal como aparecen en pantalla.

Los dos cuerpos MANUS nativos incorporan 45 controles de superficie cada uno para la base del pulgar, la palma, los espacios interdigitales, los extensores, los nudillos, los pulpejos, los labios y las mejillas. Las manos HD conservan sus formas esculpidas e incorporan 11 controles adicionales por mano. La geometría se prepara una vez sobre cada malla. Durante la reproducción se actualizan sólo las regiones afectadas cuando cambian los valores. El apoyo de los pulpejos y el volumen muscular son estimaciones visuales. La aplicación conserva las máscaras y los puntos H553 medidos y mantiene disponibles la comparación, la edición manual y la vista de anatomía.

1. Pausá sobre la configuración de mano o la expresión que querés revisar. El listado por región indica cuántos puntos se observaron.
2. Encuadrá la mano izquierda, la derecha o el rostro. Seleccioná **Inspeccionar puntos H553** en MANUS. Al seleccionar un punto en una vista, ambas muestran el mismo identificador. En el encuadre HD se puede revisar la mano por separado de su colocación respecto del cuerpo.
3. Leé el error XY en píxeles de la imagen de origen. El cálculo alinea escala y posición con referencias del cuerpo o de la palma. Excluye las articulaciones usadas como anclas de la media. Una buena coincidencia local de dedos puede coexistir con un error de posición de la muñeca respecto al torso.
4. En el escritorio, volvé a **Video y puntos** para contrastar con el RGB del paquete cuando esté disponible. Usá la pausa para revisar una oclusión. Durante la reproducción, el aviso de pose retenida identifica una breve pérdida de seguimiento.

### Encuadre durante la reproducción

En **Torso**, la cámara queda en el lugar que elegiste para ver la seña. La cabeza, los hombros y las manos se mueven dentro de ese encuadre. Podés seguir una región con **Rostro**, **Mano izq.** o **Mano der.**, y usar **Reencuadrar** para volver a centrarla. En escritorio, el panel inferior permite leer los subtítulos largos desplazando el texto dentro del panel.

Cuando los hombros siguen visibles y se pierde brevemente la referencia de las caderas, MANUS usa la última inclinación disponible durante un máximo de 120 ms del tiempo de la captura. El eje que une los hombros sigue la muestra actual. Un aviso identifica esa corrección durante la reproducción. Pausá o buscá el cuadro para inspeccionar la observación original.

### Qué tan cerca queda MANUS de Avatar 3D

Se reprodujeron doce tomas adicionales con el cuerpo femenino nativo y la protección de colisiones activa. Se compararon las direcciones de los segmentos de los dedos en tres dimensiones y la posición frontal de la muñeca respecto del centro de los hombros. Para el recorrido se comparó también el desplazamiento de la muñeca entre muestras consecutivas. Las distancias están expresadas como porcentaje del ancho de hombros proyectado. Las flechas comparan la versión anterior con la que sigue el movimiento de Avatar 3D.

| Diferencia media respecto de Avatar 3D | LSA64 · 9 tomas, 413 cuadros | LSA-T · 3 tomas, 328 cuadros |
| --- | ---: | ---: |
| Dirección de las falanges | 9,57° → 0,13° | 11,30° → 2,74° |
| Posición de la muñeca | 10,24 % → 2,43 % | 9,62 % → 3,39 % |
| Desplazamiento de la muñeca entre muestras | 1,44 % → 0,56 % | 3,42 % → 1,59 % |
| Posición de las puntas de los dedos | 13,76 % → 8,02 % | 16,33 % → 13,83 % |

La posición del codo en LSA64 pasó de 14,46 % a 16,33 % de diferencia y la separación frontal entre puntas del pulgar y del índice pasó de 7,16 % a 8,00 %. La dirección tridimensional del antebrazo también tuvo más diferencia en ambos corpus. Para revisar una seña que depende de ese ángulo o de un contacto preciso, podés contrastar las dos representaciones con el video. Estas medidas describen la geometría reproducida. La legibilidad lingüística requiere evaluación por señantes de LSA.

## Resultados de la adaptación a los puntos del detector

Se cotejaron los bloques de puntos con los manifiestos de 36 secuencias locales. En LSA-T se midieron 294 cuadros de seis secuencias. En LSA64 se midieron 480 cuadros de 30 secuencias, con tres clases y diez participantes. La medición aplicó la pose a un segundo esqueleto MANUS nativo y comparó la proyección contra la observación. Las distancias se expresan como porcentajes del ancho de hombros de la persona visible. Las flechas van de la versión anterior a la integrada.

| Medida media | LSA-T | LSA64 |
| --- | --- | --- |
| Posición de muñeca, izquierda / derecha | 21,1 → 9,4 % / 15,2 → 5,9 % | 14,5 → 7,8 % / 16,9 → 6,9 % |
| Posición de puntas, izquierda / derecha | 21,1 → 17,9 % / 16,2 → 12,9 % | 16,4 → 12,3 % / 19,3 → 10,3 % |
| Flexión del codo en proyección | 4,80 → 1,39° | 1,55 → 1,31° |
| Centro de los ojos | 6,7 → 2,5 % | 8,1 → 4,1 % |

En LSA-T, el percentil 95 de la distancia de muñeca quedó en 27,2 % a izquierda y 17,0 % a derecha. En LSA64 hubo sólo 15 observaciones directas de la muñeca de la mano izquierda. Cuando falta el punto de la mano, la evaluación del brazo usa el punto de muñeca corporal disponible. La muestra respalda el ajuste frontal sobre estos cuerpos nativos. Un contacto real en profundidad requiere otra vista sincronizada y la inteligibilidad de la seña requiere revisión por usuarios de LSA.

En los dos cuerpos nativos, la flexión de codo estimada de las observaciones mueve la forma de bíceps correspondiente. Los coeficientes de expresión del detector animan párpados, elevación de cejas y comisuras por lado cuando están disponibles. En una muestra de LSA-T, los pesos de cierre de párpado fueron 0,504 a izquierda y 0,104 a derecha. La malla admite también la edición simétrica. En la mano HD, el giro de las falanges distales y la forma de la base del pulgar usan información de la reconstrucción con soporte suficiente. Las uñas y el tejido cambian de orientación y volumen alrededor de los centros articulares.

El mismo giro distal alcanza las manos del cuerpo completo en ambos GLB nativos. En el cuadro 20 de una toma LSA-T desplazó la piel hasta 2,49 mm en el cuerpo femenino y 2,71 mm en el masculino, en unidades de la malla. Los 96 centros articulares conservaron su lugar y las diez puntas se mantuvieron dentro de la precisión numérica. **Piel con ajuste visual (.glb)** guarda esa superficie o la mano HD activa. **Personaje en pose** y **Mano de detalle** guardan el ajuste al cuadro original.

Los puntos de rostro pueden examinarse en toda su extensión. MANUS anima los controles que contiene cada personaje. La equivalencia entre un punto facial particular y un vértice de la piel requiere una correspondencia específica para ese personaje. Los archivos de observaciones y los tensores para entrenamiento proceden del extractor. El archivo de pose o de personaje exportado en MANUS representa la animación.

## Movimiento de rostro en MANUS

Para comparar una expresión, abrí **Comparar**, elegí **Rostro** y pausá la secuencia. Los dos visores reciben la misma muestra H553. La orientación de MANUS toma como referencia las esquinas externas de los ojos, la frente y la base de la nariz, igual que Avatar 3D. La mandíbula puede abrirse o desplazarse hacia un lado mientras la cabeza conserva su orientación. Cada ojo tiene su propia mirada y su propio cierre.

En los dos cuerpos MANUS, la elevación interior y exterior de las cejas, el entrecejo, el contorno de los párpados, las mejillas y los labios mueven la piel. Las cejas y las pestañas acompañan esa deformación. Las comisuras pueden moverse de forma asimétrica y el redondeo, la presión y la apertura de los labios tienen controles distintos. Los otros personajes utilizan las articulaciones y las formas faciales que trae su propio GLB.

Cuando el cuadro contiene coeficientes de MediaPipe, se conserva el valor observado, incluido el cero. Para los canales ausentes se estiman los movimientos que permiten los puntos visibles. Durante la reproducción se sostiene una región ocluida hasta 120 ms desde su última observación. Al pausar o saltar de cuadro se muestra la muestra elegida. **Piel con ajuste visual (.glb)** guarda las deformaciones visibles. El JSON de pose conserva la captura original con sus coeficientes y los controles derivados en `capture.faceMotion`.

Se compararon 324 cuadros con rostro de una toma de LSA-T y 50 de LSA64, en los dos cuerpos nativos. En el femenino de LSA-T, usando sólo los puntos, el movimiento de la ceja izquierda coincidió en dirección con 191 de 209 cambios observados y el de la derecha con 203 de 215. Antes coincidían 25 y 24, respectivamente. Con los coeficientes originales, el error de apertura de la boca bajó de 0,066 a 0,050 distancias interoculares. En LSA64, el error de apertura palpebral con coeficientes aumentó en esta toma. Las medidas comparan el movimiento con los puntos observados en cámara. La lectura lingüística de la expresión requiere evaluación por señantes de LSA. [Mediciones por rasgo, cuerpo y fuente](verificacion/rostro-manus.json)

![Tres cuadros de LSA-T que muestran las cejas elevadas, los párpados casi cerrados y los labios abiertos en Avatar 3D y en las dos versiones de MANUS](verificacion/rostro-manus.jpg)

### Aperturas y cierres leves de los párpados

MANUS mide la distancia vertical entre el borde superior e inferior de cada ojo en el sistema de coordenadas de la cabeza de Avatar 3D. La divide por la distancia entre los centros de ambos ojos. Cada cuerpo MANUS tiene su propia apertura en reposo y su propio recorrido. La adaptación compensa lo que ya movieron las cejas y el gesto de entornar los ojos. Cuando los bordes observados se tocan o cruzan, el objetivo es el contacto. Si falta un borde, el visor aprovecha el coeficiente disponible para ese ojo. El ajuste se puede ver al reproducir y al reabrir **Piel con ajuste visual**.

En el cierre completo, las raíces de las pestañas siguen el borde de la piel incluso con las cejas elevadas. En una prueba frontal de la malla, el centro se cerró en ambos cuerpos. En el extremo del ojo quedó visible una franja de globo ocular de hasta 0,75 mm en el femenino con la ceja baja y 1 mm en el masculino con la ceja alta.

Se reservaron doce tomas para la comparación, con nueve de LSA64 y tres de LSA-T. En los 741 cuadros con rostro se midió el cambio de apertura entre muestras consecutivas y se contó por separado cada ojo. Se consideró leve un cambio de al menos 0,1 % y menor que 2 % de la distancia interocular. La tabla muestra cuántas veces el **MANUS femenino** siguió el sentido de ese movimiento con la entrada original.

| Corpus | Aperturas leves, antes → ahora | Cierres leves, antes → ahora |
| --- | --- | --- |
| LSA64 | 312 → 354 de 354 | 249 → 278 de 278 |
| LSA-T | 220 → 234 de 246 | 194 → 218 de 227 |

En LSA-T, los 21 cambios restantes incluyen un cuadro donde los bordes de Avatar 3D se cruzan. En las 433 transiciones leves de ese corpus con ambos cuadros en posición anatómica, MANUS siguió el sentido de las 433. Los dos cuerpos también reprodujeron el cierre y la reapertura de los 34 episodios amplios evaluados por ojo. La comparación mide el seguimiento entre dos representaciones de los mismos puntos. La exactitud respecto del ojo de la persona requeriría una referencia independiente. [Resultados por cuerpo, corpus y tipo de entrada](verificacion/parpados-manus.json)

![Apertura del párpado izquierdo durante dos señas y error de las dos versiones de MANUS respecto de Avatar 3D](verificacion/parpados-manus.png)

## Brazos delante del cuerpo y contacto entre las manos

Al reproducir una captura, el frente del señante sigue la orientación de su pecho. Si la estimación de profundidad deja un brazo activo detrás de la espalda, MANUS lleva la muñeca al espacio anterior y elige una posición de codo compatible con la longitud de ambos huesos. Girar la cámara permite ver la corrección de perfil. Un brazo que pasa lateralmente junto a las costillas puede seguir allí. Las manos pueden tocarse y cruzarse en la imagen conservando una delante de la otra.

Para distinguir un roce de una penetración, el visor comprueba superficies articuladas derivadas en Blender de las dos pieles MANUS. También comprueba si una mano quedó encerrada en el tronco. En el hombro prueba primero un giro del húmero que mantiene el codo y la muñeca en su lugar. En codos y muñecas flexionados ajusta el pliegue del tejido sobre la propia malla. Al reproducir una secuencia comprueba la transición entre correcciones. Los personajes alternativos reciben los cambios del esqueleto de referencia. La medición geométrica de cada piel corresponde a los dos cuerpos MANUS nativos.

**Para compararlo**, pausá una seña en **Avatar 3D · MANUS**, encuadrá el torso y girá a perfil. **Piel con ajuste visual (.glb)** guarda el resultado que se muestra en pantalla. **Personaje en pose** y el JSON de pose permiten inspeccionar la adaptación original. El extractor sigue generando los puntos y tensores de la observación.

En 374 cuadros observados de LSA-T y LSA64, 44 tenían alguna muñeca detrás del plano de su hombro y 155 tenían algún codo detrás. Al reproducir la secuencia corregida, ambas cuentas bajaron a cero en el cuerpo femenino y en el masculino. Se verificó también un brazo colocado deliberadamente detrás de la espalda, con la persona de frente y girada 125°. La profundidad de una toma monocular sigue siendo una estimación. [Mediciones por cuerpo y modo de reproducción](verificacion/contacto-corporal.json)

En reproducción, los cruces de mano o antebrazo con torso, cabeza o miembro opuesto pasaron de 155 a cero cuadros en el cuerpo femenino y de 160 a cero en el masculino. Persisten solapamientos locales de piel en los pliegues. En el hombro derecho masculino se midió un cruce fuera del pliegue de 0,022 mm de longitud de contorno. Las correcciones grandes de profundidad todavía pueden verse como un salto entre dos cuadros.

![El mismo cuadro de LSA-T visto de perfil, con la pose original y con las manos delante del pecho](verificacion/contacto-corporal-perfil.jpg)
