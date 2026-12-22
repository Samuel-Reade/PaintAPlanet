import { WIND, WIND_BANDS } from './constants.ts';
import { gradient } from './fields.ts';
import type { Grid } from './grid.ts';
import type { Spin } from './world.ts';

export interface Wind {
  /** Surface wind, m/s, as a tangent vector (xyz) per cell. */
  readonly velocity: Float64Array;
  /** Slope of the blurred terrain that steered it, m per km, xyz per cell. */
  readonly slope: Float64Array;
}

/** Step 4: prevailing winds by latitude, steered by the blurred terrain. */
export function computeWind(grid: Grid, smoothHeightM: Float64Array, spin: Spin): Wind {
  const slope = gradient(grid, smoothHeightM);
  const velocity = new Float64Array(3 * grid.cellCount);
  for (let i = 0; i < grid.cellCount; i++) {
    const c = 3 * i;
    let [vx, vy, vz] = prevailingWind(grid.centers[c]!, grid.centers[c + 1]!, grid.centers[c + 2]!, spin);

    // Air meeting a slope is partly turned to run along it. The more squarely
    // it hits, the less there is to turn, so head-on wind mostly slows.
    const gx = slope[c]!, gy = slope[c + 1]!, gz = slope[c + 2]!;
    const steepness = Math.sqrt(gx * gx + gy * gy + gz * gz);
    const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
    if (steepness > 1e-9 && speed > 1e-9) {
      const ux = gx / steepness, uy = gy / steepness, uz = gz / steepness;
      const uphill = vx * ux + vy * uy + vz * uz;
      if (uphill > 0) {
        const alongX = vx - uphill * ux, alongY = vy - uphill * uy, alongZ = vz - uphill * uz;
        const turned = uphill * WIND.maxDeflection * (1 - Math.exp(-steepness / WIND.deflectionSlope));
        const gain = turned / speed;
        vx += gain * alongX - turned * ux;
        vy += gain * alongY - turned * uy;
        vz += gain * alongZ - turned * uz;
      }
    }
    velocity[c] = vx;
    velocity[c + 1] = vy;
    velocity[c + 2] = vz;
  }
  return { velocity, slope };
}

/** Prevailing wind at a point on the unit sphere, m/s, before any terrain. */
export function prevailingWind(x: number, y: number, z: number, spin: Spin): [number, number, number] {
  const ring = Math.sqrt(x * x + z * z); // cos(latitude)
  if (ring < 1e-6) return [0, 0, 0];
  const latDeg = (Math.atan2(Math.abs(y), ring) * 180) / Math.PI;

  let band = 0;
  while (band < WIND_BANDS.length - 2 && latDeg > WIND_BANDS[band + 1]!.latDeg) band++;
  const lower = WIND_BANDS[band]!, upper = WIND_BANDS[band + 1]!;
  const t = (latDeg - lower.latDeg) / (upper.latDeg - lower.latDeg);
  const ease = 0.5 - 0.5 * Math.cos(Math.PI * t);
  const eastward = spin * (lower.eastward + (upper.eastward - lower.eastward) * ease);
  const northward = Math.sign(y) * (lower.poleward + (upper.poleward - lower.poleward) * ease);

  // east = spin axis × position; north = position × east.
  const ex = z / ring, ez = -x / ring;
  return [
    eastward * ex + northward * (y * ez),
    northward * ring,
    eastward * ez - northward * (y * ex),
  ];
}
