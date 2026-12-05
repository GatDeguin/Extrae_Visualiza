# Cómo evaluar el avatar sobre una seña

Para revisar una seña, abrí **Avatar 3D · MANUS → Comparar**. La reconstrucción permite examinar lo que registró el detector, incluidas las ausencias de puntos. El personaje permite juzgar la forma de la mano, la postura, la silueta y la expresión en movimiento. Las dos superficies usan el mismo cuadro, tiempo y reconstrucción de las manos. Podés abrir el mismo paquete desde la biblioteca del escritorio o importar su secuencia H553 en Pages.

La vista inicial del avatar usa el modelo MANUS. Con **De pie, pies fijos** la pelvis y los apoyos conservan la postura neutra mientras el torso, los brazos, las manos, el rostro y la mirada siguen la seña. Para inspeccionar un paso o un cambio de apoyo, elegí **Cuerpo completo capturado**. La exportación de pose conserva la captura original. Al exportar el GLB podés elegir la presentación visual que ves en pantalla.

Los dos cuerpos MANUS nativos incorporan 45 controles de superficie cada uno para la base del pulgar, la palma, los espacios interdigitales, los extensores, los nudillos, los pulpejos, los labios y las mejillas. Las manos HD conservan sus formas esculpidas e incorporan 11 controles adicionales por mano. La geometría se prepara una vez sobre cada malla. Durante la reproducción se actualizan sólo las regiones afectadas cuando cambian los valores. El apoyo de los pulpejos y el volumen muscular son estimaciones visuales. La aplicación conserva las máscaras y los puntos H553 medidos y mantiene disponibles la comparación, la edición manual y la vista de anatomía.

1. Pausá sobre la configuración de mano o la expresión que querés revisar. El listado por región indica cuántos puntos se observaron.
2. Encuadrá la mano izquierda, la derecha o el rostro. Seleccioná **Inspeccionar puntos H553** en MANUS. Al seleccionar un punto en una vista, ambas muestran el mismo identificador. En el encuadre HD se puede revisar la mano por separado de su colocación respecto del cuerpo.
3. Leé el error XY en píxeles de la imagen de origen. El cálculo alinea escala y posición con referencias del cuerpo o de la palma. Excluye las articulaciones usadas como anclas de la media. Una buena coincidencia local de dedos puede coexistir con un error de posición de la muñeca respecto al torso.
4. En el escritorio, volvé a **Video y puntos** para contrastar con el RGB del paquete cuando esté disponible. Usá la pausa para revisar una oclusión. Durante la reproducción, el aviso de pose retenida identifica una breve pérdida de seguimiento.

## Resultados de la adaptación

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
