# Manus · Estudio de avatares 3D

Abrí `index.html` desde un servidor local. Manus mantiene un personaje activo, una cámara, una pose y una línea de tiempo. La pose reúne el cuerpo, la expresión y las dos manos. Los enlaces de las versiones anteriores llevan al mismo estudio.

## Usarlo con una seña en Extrae Visualiza

Abrí **Avatar 3D · MANUS** en el explorador o en el visor de paquetes. Elegí **Personaje MANUS** o **Comparar** para verlo junto a la reconstrucción. **Seguir captura** usa los puntos H553 y el reloj del extractor. Podés reproducir la fuente, buscar un cuadro, alternar personajes, acercarte a una mano y consultar el subtítulo activo. Los contadores indican cuántos puntos de cuerpo, cara y manos estuvieron disponibles.

Activá **Inspeccionar puntos H553** y tocá un marcador o una articulación. El inspector muestra la separación proyectada en píxeles del video para los pares que se pueden comparar. Podés encuadrar ambas vistas desde cualquiera de ellas. Los movimientos de demostración del estudio siguen disponibles en edición.

**Editar copia** conserva la pose del instante para ajustar articulaciones, expresión o dedos. **Seguir captura** vuelve al instante actual de la fuente. La exportación de pose conserva la referencia, el tiempo, las observaciones disponibles y las rotaciones reconstruidas. Los paquetes tensoriales de entrenamiento se obtienen del extractor.

Al seguir una captura, **Piel con ajuste visual (.glb)** guarda la superficie del personaje con los ajustes que estás viendo. Con **Detalle HD** activo guarda esa mano. El nombre del archivo incluye el cuadro fuente. **Personaje en pose**, **Mano de detalle** y el JSON permiten recuperar la pose de captura exacta.

## Posar un personaje

1. Abrí **Cambiar personaje** junto al nombre del modelo y elegí una de las seis figuras. También podés importar un GLB propio. Los controles disponibles dependen de las articulaciones y expresiones reconocidas en el archivo.
2. En **Pose**, elegí una postura, una región y una articulación. **Rig** permite seleccionar una articulación en el visor. **Rostro** acerca la cámara y permite editar la expresión y la mirada.
3. Elegí **Manos** o tocá **Mano izq.** o **Mano der.** debajo del personaje. Cada lado puede seguir la animación o conservar un gesto. Elegí un gesto y ajustá los dedos y las falanges. Volvé a **Cuerpo** para ver el resultado sobre la figura.
4. En la misma vista de manos podés activar **Detalle HD**. Muestra una malla de estudio de 48.832 triángulos con el gesto de esa mano. La geometría y los materiales del personaje se conservan al regresar a su superficie.
5. Probá un movimiento, pausalo o arrastrá el control de tiempo. La pose manual y los gestos se pueden usar durante los movimientos compartidos y los clips originales compatibles. **Aspecto** permite cambiar prendas, tinte, luz, exposición, acabado y fondo.

## Mostrar y exportar

**Anatomía** permite alternar huesos, músculos y tendones, identificar las estructuras por nombre, aislarlas y acercar la cámara. Los cuerpos femenino y masculino de Manus usan un atlas BodyParts3D registrado a sus proporciones. Los cuatro personajes Rocketbox tienen una representación esquemática sobre sus articulaciones. El detalle de mano tiene su propia anatomía ilustrativa con 27 huesos, 15 volúmenes musculares y 26 trayectos o ramas tendinosas.

Desde **Exportar** podés descargar el personaje vestido con sus animaciones, el personaje en la pose actual, una captura PNG, el JSON de la pose o el código y los recursos del proyecto en ZIP. En la vista anatómica también podés descargar las capas visibles o la estructura aislada. En Detalle HD podés exportar esa mano con su rig de 26 huesos, sus texturas y 21 correctivos, o sus tejidos en la pose elegida. El GLB de personaje usa la malla de manos propia del avatar.

**Guardar pose** y **Cargar pose** reúnen postura, articulaciones, expresión, gestos de ambos lados y tiempo del movimiento. El archivo se puede aplicar a otro personaje compatible. Los ajustes que usan el nombre original de un hueso se conservan por personaje. También se admiten los archivos anteriores de poses de mano y los ajustes de huesos de la versión anterior del catálogo.

## Abrir el proyecto descargado

Descomprimí el ZIP y, desde la carpeta que contiene `index.html`, ejecutá este comando.

```sh
python -m http.server 8000
```

En Windows podés usar `py -m http.server 8000`. Abrí http://localhost:8000. Se incluyen Three.js r180, las seis figuras, los dos modelos HD de mano, los atlas, las texturas y los módulos. WebGL 2 dibuja los materiales PBR. Cuando el navegador usa el render por CPU, calcula una iluminación aproximada sobre las mismas mallas.

## Estructura del código

- `avatar-app.js` conecta los controles con la escena. `studio-session.js` intercambia poses, resuelve los movimientos compatibles y mantiene los dos gestos independientes.
- `avatar-viewer.js` administra la escena, los encuadres, las luces y las vistas de superficie, rig y anatomía. `avatar-raster.js` implementa el render por CPU.
- `avatar-rig.js`, `avatar-binding.js` y `avatar-poses.js` definen el rig de Manus, los límites de movimiento y los ciclos. `avatar-animation.js` y `avatar-export.js` preparan las animaciones y las exportaciones.
- `studio-character.js` carga los cuatro personajes adicionales y los GLB importados. `studio-retarget.js` adapta los controles comunes a sus esqueletos y `studio-character-anatomy.js` genera la anatomía esquemática.
- `studio-hands.js` comparte los controles de ambas manos entre el personaje y el detalle HD. `studio-hand-detail.js` usa las mallas de `assets/left.glb` y `assets/right.glb`. `kinematics.js`, `hand-calibration.js`, `tissue.js`, `skin.js` y `anatomy.js` describen gestos calibrados, correctivos, materiales y tejidos.
- `assets/avatar.glb` y `assets/avatar-female.glb` contienen los dos cuerpos Manus. Los archivos de vestuario y atlas en `assets` se ensamblan sobre el rig de 96 articulaciones. Los GLB de Sophia, Daniel, Mia y Ethan están en `personajes/assets`. Cada uno incluye 80 huesos, 52 controles de forma facial y 13 clips originales.

## Usar una descarga en Three.js

Este fragmento carga uno de los modelos incluidos. Para usar tu exportación, cambiá la ruta del archivo.

```js
import * as THREE from 'three';
import { GLTFLoader } from './vendor/loaders/GLTFLoader.js';

const file = await new GLTFLoader().loadAsync('./assets/manus-avatar-completo.glb');
scene.add(file.scene);
file.scene.traverse(node => {
  if (node.userData.layer === 'anatomy') node.visible = false;
});
const mixer = new THREE.AnimationMixer(file.scene);
if (file.animations.length) mixer.clipAction(file.animations[0]).play();
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  mixer.update(clock.getDelta());
  renderer.render(scene, camera);
});
```

## Créditos y licencias

Los créditos se incluyen junto a las mallas y las texturas. [Cuerpo masculino](assets/CREDITOS-AVATAR.md) · [Cuerpo femenino](assets/CREDITOS-FEMENINO.md) · [Vestuario](assets/CREDITOS-VESTUARIO.md) · [Anatomía BodyParts3D](assets/ANATOMIA-CREDITOS.md) · [Manos de Miodrag Sejic y Godot XR Tools](assets/CREDITOS.md) · [Personajes Rocketbox](personajes/CREDITOS.txt) · [Three.js](vendor/LICENSE-three.txt).
