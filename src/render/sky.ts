import * as THREE from 'three';

const STARS = 1100;

/** A scatter of round stars, and flat rings of light around the planet. */
export function sky(): { stars: THREE.Object3D; rings: THREE.Object3D[] } {
  const ring = (radius: number, color: number, order: number): THREE.Mesh => {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(radius, 96, 48),
      new THREE.MeshBasicMaterial({ color, side: THREE.BackSide, depthWrite: false }),
    );
    mesh.renderOrder = order;
    return mesh;
  };
  return { stars: stars(), rings: [ring(1.24, 0x2a3468, -4), ring(1.12, 0x35457f, -3)] };
}

function stars(): THREE.Points {
  const places: number[] = [], colors: number[] = [];
  const place = new THREE.Vector3();
  const random = (n: number, salt: number): number => {
    const x = Math.sin(n * 127.1 + salt * 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  for (let n = 0; n < STARS; n++) {
    const height = 2 * random(n, 1) - 1, turn = 2 * Math.PI * random(n, 2);
    const wide = Math.sqrt(1 - height * height);
    place.set(wide * Math.cos(turn), height, wide * Math.sin(turn)).setLength(12);
    places.push(place.x, place.y, place.z);
    const glow = random(n, 3) ** 2.5;
    // From just above the night blue up to warm white.
    colors.push(0.06 + 0.94 * glow, 0.08 + 0.9 * glow, 0.24 + 0.58 * glow);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(places, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const material = new THREE.PointsMaterial({
    size: 3.2, sizeAttenuation: false, vertexColors: true, depthWrite: false, transparent: true,
  });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>', '#include <color_fragment>\nif (length(gl_PointCoord - 0.5) > 0.5) discard;',
    );
  };
  const points = new THREE.Points(geometry, material);
  points.renderOrder = -5;
  return points;
}
