import * as THREE from 'three';

// Rest-pose ray thickness in metres and smooth surface normals approximate light
// lost in the epidermis and scattered back through cheeks, ears and fingers.
export function attachSkinThickness(mesh,buffer){
  const values=new Uint8Array(buffer);
  if(values.length!==mesh.geometry.getAttribute('position').count)return;
  mesh.geometry.setAttribute('_thickness',new THREE.BufferAttribute(values,1,true));
  const material=mesh.material;
  material.customProgramCacheKey=()=> 'ManusThinSkin-v2';
  material.onBeforeCompile=shader=>{
    shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nattribute float _thickness; varying float manusThickness;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\nmanusThickness=_thickness;');
    shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\nvarying float manusThickness;')
      .replace('#include <lights_fragment_end>',`#include <lights_fragment_end>
#if NUM_DIR_LIGHTS > 0
  float pathLength=.065*manusThickness;
  vec3 transmissionColor=exp(-pathLength*vec3(122.,245.,420.))*smoothstep(.0004,.002,pathLength);
  for(int i=0;i<NUM_DIR_LIGHTS;i++){
    vec3 L=directionalLights[i].direction;
    float incidence=dot(nonPerturbedNormal,L);
    // Broad lobes return progressively more red light near the terminator.
    vec3 radius=vec3(.32,.19,.10);
    vec3 diffuseWrap=max(vec3(0.),(incidence+radius)/(1.+radius))-max(0.,incidence);
    vec3 source=directionalLights[i].color*diffuseColor.rgb;
    reflectedLight.directDiffuse+=.13*max(vec3(0.),diffuseWrap)*source;
    float back=smoothstep(.10,.91,-incidence);
    float facing=.36+.64*pow(max(0.,dot(-L,normalize(vViewPosition))),3.);
    reflectedLight.directDiffuse+=.33*source*transmissionColor*back*facing;
  }
#endif
`);
  };
  material.needsUpdate=true;
}
