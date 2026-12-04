# Implementación y verificación de las manos del avatar

La versión del 4 de diciembre de 2026 usa las mismas articulaciones para el avatar completo y los acercamientos. El video, los puntos observados y los tensores originales siguen siendo la referencia de captura. Las poses corregidas, las presiones y los contactos pertenecen a la representación del avatar. [Auditoría original con los criterios de cada mejora](critica-manos.md) · [Recibo de la versión](../../docs/verificacion/hand50-release.json)

## Comparación en el visor

Abrí **Avatar**, elegí **Mano izquierda** o **Mano derecha** y pulsá **Comparar mano**. Podés cambiar la referencia mientras girás la mano o avanzás cuadro a cuadro. Las cuatro imágenes sintéticas tienen 1254 × 1254 píxeles. La palma inicial sirvió de referencia de apariencia para los otros tres ángulos. El visor carga sólo la imagen elegida al abrir la comparación y la refleja al inspeccionar la izquierda. En el paquete de ejemplo, el cuadro 103 muestra la mano abierta y el 15 permite examinar el acercamiento entre índice y pulgar. [Palma](web/assets/referencias-mano/palma.png) · [Dorso](web/assets/referencias-mano/dorso.png) · [Canto](web/assets/referencias-mano/canto.png) · [Pinza](web/assets/referencias-mano/pinza.png) · [Instrucciones de generación](referencias-mano.md)

## Cambios por propuesta

| N.º | Cambio en la versión |
| ---: | --- |
| 1 | Longitudes de 15 segmentos por lado estimadas de varios cuadros de la toma. La captura en vivo las fija tras reunir observaciones suficientes. |
| 2 | Ajuste conjunto de cada cadena con pesos de visibilidad, coherencia espacial y temporal. Se limita cuánto se aparta de la dirección medida. |
| 3 | Escala estable por mano y toma. El arco de los metacarpianos puede cambiar sin que una sola observación altere el calibre de los cinco dedos. |
| 4 | La oposición usa el primer metacarpiano, los planos de flexión y el acercamiento a la palma. Un indicio visible de la uña puede ajustar el giro. |
| 5 | El cálculo de distancias entre superficies aproxima la pulpa, la punta y el lateral. Conserva los contactos estimados y los huecos compatibles con los puntos. |
| 6 | El modelo detecta solapes entre manos próximas y limita la corrección de profundidad según su orden observado. |
| 7 | Dos zonas de mejilla, barbilla y parte superior del pecho aportan superficies para estimar contacto. Es una aproximación geométrica. |
| 8 | El contacto tiene fases de inicio, sostén y liberación en el reloj del video. La interpolación conserva el instante de un cambio. |
| 9 | Se rellenan huecos breves compatibles con la trayectoria y el lado. El estado identifica por punto las reconstrucciones y el visor informa su cantidad. |
| 10 | Entre cuadros compatibles se interpolan rotaciones relativas a la palma y a la falange anterior. |
| 11 | Se pueden aportar medidas de borde exterior y centros en los mismos cuadros. La calibración del clip de ejemplo usó tres cuadros, y se contrastó con otros tres. |
| 12 | Largo, ancho y espesor de la palma tienen parámetros distintos. Se admiten medidas de perfil. Cuando falta esa vista, el espesor procede de la mano genérica. |
| 13 | La toma aporta largos por falange. Los contornos con suficiente contraste y orientación apropiada pueden ajustar el ancho y el espesor de cada dedo. |
| 14 | Los perfiles izquierdo y derecho tienen soporte y recuentos de muestras independientes. |
| 15 | La deformación transversal sigue los cuatro metacarpianos e incorpora la curvatura del borde cubital al ahuecarse. |
| 16 | El relieve tenar se desplaza con el metacarpiano del pulgar y su grado de oposición. |
| 17 | El volumen hipotenar y el collar del meñique comparten una transición dirigida por la primera falange. Se revisó en el cuadro 103. |
| 18 | Se esculpieron por separado los dos bordes de muñeca. El ajuste del antebrazo distribuye el giro y conserva la sección compartida con la palma. |
| 19 | Las tres comisuras tienen cotas, inclinaciones y profundidades diferentes en Blender. |
| 20 | La membrana entre pulgar e índice tiene espesor propio y sigue una fracción acotada de su apertura y cierre. |
| 21 | Los giros distinguen el dedo y la articulación. El radio de transición afecta el tejido alrededor del centro de la articulación. |
| 22 | La apertura lateral cerca de las bases se regula suavemente en flexión cuando la observación es incierta. |
| 23 | Los cuatro dedos largos tienen direcciones de cierre diferentes en los ajustes de baja confianza. |
| 24 | La estimación acopla las falanges distales en ausencia de evidencia fiable y conserva la independencia de las configuraciones bien observadas. |
| 25 | El volumen dorsal de los nudillos varía con el ángulo. El editable incorpora controles de flexión en los cinco dedos. |
| 26 | La flexión comprime el lado palmar y ensancha moderadamente los costados. Se desvanece el correctivo en la unión con la palma. |
| 27 | Cada yema tiene su propio espesor, contorno y excentricidad respecto del lecho ungueal. Sus espesores canónicos son decisiones de escultura. |
| 28 | La pulpa puede aplanarse y ensancharse en la zona de apoyo según la presión geométrica estimada. Blender también permite inspeccionar este correctivo. |
| 29 | Un desplazamiento longitudinal del tejido, distinto en el dorso y en la palma, acompaña el doblez. Los centros articulares quedan fijos. |
| 30 | Los cuatro relieves metacarpianos tienen alturas y transiciones diferenciadas en la malla. |
| 31 | La apertura y relieve de los pliegues palmares responden a la concavidad de la palma y a la oposición del pulgar. |
| 32 | La orientación de las crestas sintéticas varía con el dedo. El shader filtra el patrón cuando ocupa menos de un píxel. |
| 33 | La textura de la piel dorsal diferencia falanges, nudillos y orientación del dedo. |
| 34 | Pigmento, microrrelieve y rugosidad se controlan por separado. Se comprobó que los tres modifican independientemente el render WebGL. |
| 35 | El material incorpora el contraste regional de muestras del mismo video para palma, dorso y lecho de uña. La calibración cromática cubre una grabación sin carta de color. |
| 36 | El shader aproxima transmisión de luz en yemas y tejidos finos según orientación y espesor. |
| 37 | Cada placa tiene un perfil propio de arco, caída distal y forma de la base, conservando el dibujado por instancias. |
| 38 | Se ajustó el asiento de cada placa y se comprobaron por rayos su raíz y los repliegues de ambos lados en la pose neutra. |
| 39 | El borde libre y la lúnula tienen parámetros independientes por dedo. |
| 40 | Las dos manos y la cara intercambian volúmenes de oclusión. El sombreado usa la distancia y orientación de las superficies cercanas. |
| 41 | Una placa lejana baja de 1.436 a 236 triángulos. La variante próxima conserva la geometría completa. |
| 42 | Cada dedo elige entre tres densidades por su tamaño en pantalla. Se conservaron las secciones de encastre y los extremos. |
| 43 | Se redistribuyeron los 58 anillos de cada dedo. Frente a la escultura densa, el error RMS cerca de las bisagras en una flexión sintética pasó de 0,056 a 0,027 mm. |
| 44 | Los mismos ejes y secciones gobiernan piel, uña y uniones. Se reutilizan búferes y se omiten las transformaciones de secciones estables. |
| 45 | Las normales se actualizan en los triángulos afectados y sus vecinos. Se conserva el suavizado de las costuras y se retiran los cierres internos cuando el dedo está conectado. |
| 46 | El tamaño proyectado local gobierna la microtextura, el brillo y la transición de detalle de las uñas. |
| 47 | Primer plano y cuerpo completo comparten las coordenadas corregidas en la escena. Los puntos de inspección muestran la observación original. |
| 48 | Cada dedo largo combina su plano de flexión con una corrección limitada de giro cuando el video distingue la placa de los pliegues laterales. |
| 49 | La órbita sigue el centro de la mano, contempla su profundidad y conserva el encuadre al cambiar de cuadro u orientación. Se obtuvo una captura visible de la pinza oblicua. |
| 50 | El presupuesto de geometría, sombra, detalle y resolución se adapta durante la reproducción. **Capas → Medir reproducción** informa intervalos, actualizaciones por segundo y cuadros de fuente omitidos en el dispositivo que abre el visor. |

## Verificación y límites

- Se verificaron por huella 14 paquetes y sus fuentes, que suman 1.088 cuadros. En el clip de ejemplo la mediana del desplazamiento proyectado de las puntas respecto del detector fue de 4,62 px a izquierda y 4,25 px a derecha. Algunos cuadros de otros clips muestran errores mayores. La concordancia con el detector mide estabilidad y fidelidad geométrica. La inteligibilidad requiere evaluación con personas sordas usuarias de LSA. [Mediciones por paquete](../../docs/verificacion/hand-motion-20261204.json)
- En la comparación de 38 anchos del clip de ejemplo, el error absoluto medio con el umbral central pasó de 3,31 a 2,88 px. Con el umbral más inclusivo pasó de 6,13 a 4,84 px y con el más restrictivo subió de 2,69 a 3,53 px. Esto delimita cuánto depende el resultado de dónde se ubica el borde de la piel en un video comprimido. [Recibo de contornos](../../docs/verificacion/hand50-release.json)
- El modo lejano representa una mano en 8.392 triángulos y el cercano en 21.592. En cinco dedos y tres ángulos sintéticos, la diferencia máxima del contorno frente a la máxima resolución fue de 0,45 px en dedos a 9 px de calibre y 0,20 px en placas a 12 px de ancho. Son pruebas de geometría del modelo. [Pruebas de superficie](../../tests/test_lsa_tensor_studio_hand_surface.mjs)
- En Chrome con pantalla móvil emulada de 390 × 844, usando la dirección Wi-Fi y el QR existentes, la sesión duró 122,7 s. Completó 31 recorridos con subtítulos y cargó bajo demanda las cuatro referencias. En 112,8 s de reproducción contabilizada hubo 23,3 actualizaciones por segundo, intervalo P90 de 34,2 ms y 127 cuadros de fuente omitidos. La prueba usó renderizado por software. En una primera corrida que compartió el navegador con capturas, la pestaña en segundo plano se detuvo varias veces. Para la medición final se usó un proceso dedicado en primer plano. [Recibo de la prueba móvil emulada](../../docs/verificacion/hand50-mobile-emulation.json)
- Las referencias generadas muestran la apariencia buscada. Los datos de la toma original sostienen los ajustes ópticos. Faltan capturas multicámara con contacto anotado, más tonos de piel bajo luz controlada y reproducción en un celular físico para completar la validación externa.

Los paquetes nuevos de cámara, video y lote calculan la evidencia óptica durante la extracción. Para incorporar esa evidencia a un paquete antiguo con el original verificable se puede ejecutar `python -m visualization_tools.lsa_tensor_studio measure-hands ID`. El comando agrega mediciones vinculadas por huella al video y a los puntos. [Implementación óptica](hand_appearance.py) · [Cinemática](hand_motion.py) · [Editable de Blender](blender/avatar-lsa.blend)

## Revisión con Mano Atelier v03 y video de LSA

Se abrió la demostración del adjunto en WebGL y se inspeccionó su malla de 14.097 vértices y 27.920 triángulos. Sus cuatro radios metacarpianos distribuyen el movimiento bajo la palma y su orientación del pulgar transporta el eje local desde la pose de reposo. La línea muñeca–pulgar y la gradación hacia las comisuras se leen con claridad en su mano abierta. El video del paquete _21032021_66 permite contrastar esos rasgos en la seña de la persona. Se conservó el modelo editable del proyecto y se corrigió lo siguiente.

| Problema observado | Corrección aplicada |
| --- | --- |
| Una muesca bajo el pulgar separaba visualmente el dedo del talón de la mano. | El primer metacarpiano arrastra una región más amplia de la palma. La unión con el pulgar llega al 75 % del trayecto entre su base y su primer nudillo. El tejido tenar y la cara dorsal del primer espacio interdigital se adaptan a la apertura. |
| Algunas comisuras formaban esquinas al cambiar de pose. | Un suavizado local de la superficie en la pose distribuye la curvatura y fija los anillos de unión. El visor emplea entre dos y ocho pasadas según el tamaño en pantalla y el nivel de detalle. |
| La almohadilla del pulgar derecho y su unión a la palma tenían asimetrías opuestas. El giro cerca de la normal de la palma podía invertir la uña. | Ambas superficies usan la misma lateralidad, incluida la orientación de los triángulos. El pulgar transporta su orientación de reposo y suma la evidencia de la flexión. |
| Los pliegues en dedos extendidos parecían anillos. El volumen del músculo junto al pulgar se leía poco. | Se redujo el contraste del pliegue en reposo, se redondearon las almohadillas y se revisaron los volúmenes tenar, hipotenar e interóseo. La orientación de las falanges largas usa el plano de flexión cuando es observable. |
| En el primer plano se cortaba la malla en el pliegue de la muñeca. | El visor reutiliza el extremo del mismo antebrazo que anima el avatar completo cuando hay hombros, codo y muñeca observables. Palma y antebrazo comparten contorno, normales y dirección en la unión. |

En el cuadro 103, la profundidad horizontal de la muesca pasó de 24,26 a 2,66 px en una captura de 813 × 503 px con idénticos cámara, proyección y pose. Se midió la desviación máxima del contorno respecto de la cuerda entre las filas 264 y 344. Con dos umbrales alternativos la reducción fue de 24,25 a 3,55 px y de 23,55 a 2,66 px. Se revisaron además el cuadro 18 a derecha, el 15 a izquierda en vista oblicua y el avatar completo en el cuadro 72. La presión y el contacto oculto siguen siendo estimaciones del modelo. [Recibo, método y huellas](../../docs/verificacion/manos-atelier-20261204.json)

Pasaron 62 pruebas Python y 39 JavaScript. Se comprobó la reapertura del editable en Blender 5.3 y la entrega de las mismas mallas y deformadores en el enlace Wi-Fi. En Chrome móvil emulado a 390 × 844 con renderizado por software, seis reproducciones parciales contabilizaron 20,5 s, 20,7 actualizaciones/s, P90 de 53,2 ms y 165 cuadros de fuente omitidos. El navegador registró un HTTP 400 al solicitar el icono de pestaña. La medición en un celular físico sigue pendiente.
