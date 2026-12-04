# Anatomía del avatar MANUS y pruebas de las 50 propuestas

El explorador abre con las dos mallas de `manus-three.zip`. Cada mano tiene 26 huesos, 25.362 vértices y mapas de color, normales, rugosidad y oclusión. Las poses de demostración provienen del archivo. En captura, el movimiento lo determinan los puntos MediaPipe y la reconstrucción de cada mano. El selector **Manos** permite alternar con la escultura paramétrica editable en Blender sin cambiar el cuadro. [Primer plano interactivo](https://gatdeguin.github.io/Extrae_Visualiza/?vista=left&ejercicio=pinch&t=2.3&angulo=perfil) · [Procedencia y licencia del modelo](../visualization_tools/lsa_tensor_studio/web/assets/manus/CREDITOS.md)

### Cambios y alcance

| Propuestas | Implementación y alcance de la prueba |
|---|---|
| 1 | Pages y el visor de paquetes usan la misma ruta de presentación. Se exportan posiciones observadas, máscara, pose derivada y contactos inferidos. El visor conserva las coordenadas corregidas de paquetes existentes. La reconstrucción en vivo usa sólo cuadros anteriores y el actual. |
| 2–3 | La referencia de dos puntos convierte distancias proyectadas a mm en el plano marcado. El perfil reutilizable expresa longitudes de tronco, brazos, antebrazos y manos por lado en unidades de ancho de hombros. |
| 4–6 | Las secciones ópticas de palma, nudillo, falanges y yema ajustan anchos y espesor con evidencia de vista y confianza. Los pivotes bajo la piel y la profundidad siguen siendo estimaciones. Se probó reutilización de perfil en dos clases distintas de la de calibración, con resultados por persona y por lado. La dominancia manual de los participantes no está documentada en esta prueba. |
| 7–8 | La base del pulgar admite oposición y rotación oblicua. El nudillo y la articulación distal siguen sus falanges de forma independiente. Se puede comparar la posición de la uña entre apertura y pinza. |
| 9–11 | El índice y el medio estabilizan el centro de la palma. Anular y meñique pueden ahuecar su borde. Cada nudillo tiene un eje de flexión y separación propio. |
| 12–14 | La flexión proximal desplaza el pivote efectivo, la punta mantiene su propio ángulo y el seguimiento usa la historia reciente al cruzarse los dedos. Se conserva la incertidumbre cuando la superposición oculta la profundidad. |
| 15–16 | La muñeca distribuye el giro entre antebrazo y carpo. El radio guía el giro hacia el pulgar. El empalme entre mano y antebrazo ajusta contorno y color para las dos mallas. |
| 17–20 | La escultura de Blender incluye correctivos tenar, hipotenar, interóseo y de comisuras. La malla MANUS combina la forma esculpida del ZIP, los pesos de piel, el perfil por dedo y las correcciones dinámicas de superficie. |
| 21–24 | La compresión direccional desplaza la pulpa alrededor de la yema. Los pliegues responden a la flexión. La uña conserva su asiento y una respuesta óptica distinta de la piel. El material usa espesor local, color y normales del atlas, cuatro tonos y dos iluminaciones. |
| 25–27 | Las posibles pinzas guardan hueco entre yemas y orientación. El contacto bimanual especifica la superficie, el dedo y la fase. El recorrido se expresa en coordenadas de la superficie para estimar el deslizamiento. |
| 28–29 | Hay superficies de apoyo en cara, torso y antebrazo. El seguimiento atenúa las hipótesis al perder una mano y se reinicia ante cortes. Un evento almacena la inferencia de contacto. Una segunda vista haría falta para verificar el toque físico. |
| 30–33 | Una cadena curva une esternón, nuca y cráneo. El cuello cambia de relieve al girar. Las clavículas y escápulas acompañan el brazo, y la cabeza del húmero y el deltoides modifican el contorno al elevarlo o cruzarlo. |
| 34–36 | El codo incorpora olécranon y epicóndilos. La flexión y el giro cambian el relieve de bíceps, braquial, tríceps y masas del antebrazo hasta la muñeca. |
| 37–38 | Tórax y pelvis tienen marcos independientes. La columna reparte la inclinación. Las mangas y la axila acompañan la elevación del brazo. |
| 39–42 | Mandíbula, labios, mejillas y nariz usan puntos y expresiones disponibles. Iris y párpados admiten mirada y cierre por separado. Las cejas conservan sus partes interna y externa, la asimetría y el tiempo del gesto. |
| 43–44 | Cráneo, patillas, pelo y orejas comparten anclajes craneales. Se revisó el perfil desde ambos lados. La forma de la oreja y el volumen oculto del cráneo dependen de la plantilla. |
| 45–48 | La pelvis tiene volumen lateral y posterior. Muslo, rótula, pantorrilla, Aquiles, talón y antepié se articulan. El pie conserva apoyo mientras hay observaciones compatibles. Las piernas se probaron con secuencias sintéticas de cuerpo entero. El clip LSAT usado aquí sólo muestra el torso. |
| 49 | La resolución de la mano depende de su tamaño en pantalla, la actividad digital y la proximidad entre dedos. Uñas y unión a la muñeca conservan detalle. La interfaz mide intervalos de reproducción y tiempo de detección y envío al visor. La latencia de captura se informa si el navegador entrega esa marca temporal. Las mediciones disponibles proceden de Chrome en computadora. |
| 50 | La prueba de lectura sortea las tres versiones, recoge respuestas abiertas, dificultades y tiempos y permite revisar con SRT/VTT después de responder. Se ensayó el flujo de software. El reconocimiento y la comprensión requieren sesiones con personas sordas usuarias de LSA. |

### Revisión de la base del pulgar y la muñeca

En **Muñeca y base del pulgar** el codo y el centro de la muñeca permanecen fijos mientras gira la palma y el pulgar pasa de extensión a oposición. La base del primer metacarpiano usa ahora las dimensiones de la palma. Las dos falanges del pulgar conservan su calibración digital. La eminencia tenar se ensancha hacia la palma y la muñeca reparte la flexión y el giro a lo largo del antebrazo. La luz rasante permite examinar el pliegue de flexión. [Probar el movimiento](https://gatdeguin.github.io/Extrae_Visualiza/?ejercicio=wrist&vista=left&angulo=perfil&t=3)

En el cuadro 103, con cámara y luz fijas, la muesca bajo el pulgar bajó de 6,10 a 0,81 px. En el contorno de la muñeca, el mayor cambio de dirección entre dos tramos de seis píxeles bajó de 30,34° a 24,23°. Son medidas de esta silueta proyectada. En cinco cuadros y ambas manos, la mediana del error de ancho siguió en 3,56 px. El máximo aumentó de 71,09 a 74,09 px en el anular derecho superpuesto a otros dedos. [Comparación visual](verificacion/pulgar-muneca.webp) · [Recibo y método](verificacion/pulgar-muneca.json)

### Mediciones de la integración inicial de MANUS

- En un clip LSAT de 111 cuadros se conservaron las 4.645 posiciones de mano disponibles del paquete. Al recalcular la pose desde los puntos con el método en vivo, la diferencia mediana con el cálculo de escritorio fue 5,24 px en puntas izquierdas y 3,84 px en derechas, sobre imagen de 1920 × 1080.
- En cinco cuadros de ese mismo clip se comparó la silueta MANUS con franjas de ancho medidas en el video. En 34 secciones comparables, la mediana del error bajó de 4,91 a 3,56 px al activar la calibración. El percentil 95 bajó de 37,93 a 22,93 px. Los dedos superpuestos siguen siendo la mayor fuente de error. El máximo observado fue 71,09 px.
- Antes de la revisión de la muñeca, la muesca bajo el pulgar en el cuadro 103 midió 6,00 px en MANUS, 4,72 px en la escultura paramétrica y 2,66 px en la revisión anterior. La métrica depende del encuadre y del umbral de color.
- Se extrajeron y cotejaron 30 videos LSA64, tres clases de diez personas, con 1.350 cuadros en total. Una clase se usó para estimar el perfil y las otras dos para medir sobre 950 cuadros. Se informa por persona, lado y partición. Un lado con cero observaciones queda sin puntuación. Los videos con guantes sirven para estudiar movimiento y proporciones proyectadas.
- Falta verificación física de latencia en celulares, profundidad y contacto multivista, escala absoluta con patrón filmado y legibilidad con señantes. El detalle de las manos y las pruebas de silueta no acreditan por sí solos el fotorrealismo del avatar completo ni la comprensión de una seña.

[Recibo de las pruebas y resultados por persona](verificacion/anatomia-manus.json) · [Prueba de lectura](https://gatdeguin.github.io/Extrae_Visualiza/pages/evaluacion.html)
