import * as THREE from 'three';

/** Where the lamp sits as seen by the camera: up and to the left. */
const LAMP = new THREE.Vector3(-3, 2.6, 2.7).normalize();
/** Multiplies colours in full shadow, linear RGB. Slightly cool. */
const SHADE = [0.5, 0.56, 0.7] as const;
/** Multiplies colours on slopes that face the lamp. */
const GLINT = 1.16;

const glsl = (values: readonly number[]): string => `vec3(${values.map((n) => n.toFixed(4)).join(', ')})`;

const STEP = /* glsl */ `
    float stepAt(float edge, float x) {
      float blur = max(fwidth(x), 1e-4);
      return smoothstep(edge - blur, edge + blur, x);
    }`;

/**
 * Cartoon light for the terrain: a few flat steps with hard edges instead of a
 * smooth fade. The planet's roundness and its slopes are stepped separately,
 * so mountains stand out on the lit side and in the shade alike. Level ground
 * in the light keeps its exact colour and so matches the legend.
 *
 * Expects `vPaint`, `vUp` (smooth, straight up) and `vTilt` (one per cell, how
 * far the ground leans), the last two in view space.
 */
export const TOON_FRAGMENT = {
  head: /* glsl */ `
    varying vec3 vPaint;
    varying vec3 vUp;
    varying vec3 vTilt;
    ${STEP}`,
  color: /* glsl */ `
    const vec3 lamp = ${glsl(LAMP.toArray())};
    vec3 up = normalize(vUp);
    float round = dot(up, lamp);
    float slope = dot(normalize(up + vTilt), lamp) - round;
    float shadow = 0.42 * (1.0 - stepAt(0.3, round)) + 0.3 * (1.0 - stepAt(-0.12, round));
    shadow += 0.42 * (1.0 - step(-0.1, slope)) + 0.34 * (1.0 - step(-0.32, slope));
    vec3 light = mix(vec3(1.0), ${glsl(SHADE)}, min(shadow, 1.15));
    diffuseColor.rgb = vPaint * light * mix(1.0, ${GLINT.toFixed(2)}, step(0.1, slope));`,
};

/** The same light for things standing on the ground. Expects `vUp` and `vFace`. */
export const PROP_FRAGMENT = {
  head: /* glsl */ `
    varying vec3 vUp;
    varying vec3 vFace;
    ${STEP}`,
  color: /* glsl */ `
    const vec3 lamp = ${glsl(LAMP.toArray())};
    float shadow = 0.36 * (1.0 - stepAt(0.3, dot(normalize(vUp), lamp)));
    shadow += 0.52 * (1.0 - stepAt(0.22, dot(normalize(vFace), lamp)));
    diffuseColor.rgb *= mix(vec3(1.0), ${glsl(SHADE)}, shadow);`,
};
