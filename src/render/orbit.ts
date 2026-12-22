import * as THREE from 'three';

const MIN_DISTANCE = 1.7;
const MAX_DISTANCE = 7;
/** Keeps the poles from flipping over. */
const MAX_TILT = 1.45;
/** Time for a coasting turn to lose 63% of its speed, seconds. */
const COAST_SECONDS = 0.35;
/** Time for a camera move to cover 63% of the way, seconds. */
const FACE_SECONDS = 0.22;
/** Slow turning before anyone has touched the planet: how far each way, and how fast, radians. */
const SWAY = { reach: 0.42, perSecond: 0.075, start: 2.35 } as const;

/** Circles the camera around the planet. Drags move the ground with the pointer. */
export class Orbit {
  private readonly camera: THREE.PerspectiveCamera;
  private longitude = 0;
  private latitude = 0.2;
  private distance = 4.3;
  private spin = { longitude: 0, latitude: 0 };
  private goal: { longitude: number; latitude: number } | undefined;
  /** Longitude the planet turns around while idle, and how far along it is. */
  private sway: { home: number; phase: number } | undefined;
  /** Whether the planet may move on its own: idle turning, coasting and gliding. */
  coasts = true;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.apply();
  }

  /** Turns the planet slowly back and forth, so the place now in view stays in view. */
  idle(): void {
    if (this.coasts) this.sway = { home: this.longitude, phase: SWAY.start };
  }

  /** Stops idle turning where it is. */
  rest(): void {
    this.sway = undefined;
  }

  /** Turns by a pointer movement in pixels, given the canvas height. */
  turn(dx: number, dy: number, viewHeight: number): void {
    const radiansPerPixel = this.radiansPerPixel(viewHeight);
    this.goal = undefined;
    this.spin = { longitude: 0, latitude: 0 };
    this.turnBy(-dx * radiansPerPixel, dy * radiansPerPixel);
  }

  /** Lets the planet coast at a pointer speed in pixels per ms. */
  release(vx: number, vy: number, viewHeight: number): void {
    if (!this.coasts) return;
    const scale = this.radiansPerPixel(viewHeight) * 1000;
    this.spin = { longitude: -vx * scale, latitude: vy * scale };
  }

  /** Turns by angles, radians. Used by the arrow keys. */
  turnBy(longitude: number, latitude: number): void {
    this.longitude += longitude / Math.max(0.35, Math.cos(this.latitude));
    this.latitude = Math.max(-MAX_TILT, Math.min(MAX_TILT, this.latitude + latitude));
    this.apply();
  }

  zoom(factor: number): void {
    // Scale the height above ground, so zooming slows near the surface.
    this.distance = Math.max(MIN_DISTANCE, Math.min(MAX_DISTANCE, 1 + (this.distance - 1) * factor));
    this.apply();
  }

  /** Looks at a place, a little from the south so hills show their height. */
  face(x: number, y: number, z: number, glide: boolean): void {
    const latitude = Math.max(-MAX_TILT, Math.min(MAX_TILT, Math.asin(y) - 0.25));
    let longitude = Math.atan2(x, z);
    this.spin = { longitude: 0, latitude: 0 };
    this.rest();
    if (glide && this.coasts) {
      const turn = 2 * Math.PI;
      longitude += Math.round((this.longitude - longitude) / turn) * turn;
      this.goal = { longitude, latitude };
      return;
    }
    this.goal = undefined;
    this.longitude = longitude;
    this.latitude = latitude;
    this.apply();
  }

  /** The place at the centre of the view, as a unit vector. */
  get center(): [number, number, number] {
    const p = this.camera.position;
    return [p.x / this.distance, p.y / this.distance, p.z / this.distance];
  }

  update(seconds: number): void {
    if (this.sway) {
      this.sway.phase += SWAY.perSecond * seconds;
      this.longitude = this.sway.home + SWAY.reach * Math.sin(this.sway.phase);
      this.apply();
      return;
    }
    if (this.goal) {
      const share = 1 - Math.exp(-seconds / FACE_SECONDS);
      const dLon = this.goal.longitude - this.longitude, dLat = this.goal.latitude - this.latitude;
      this.longitude += dLon * share;
      this.latitude += dLat * share;
      if (Math.abs(dLon) + Math.abs(dLat) < 1e-3) this.goal = undefined;
      this.apply();
      return;
    }
    const { spin } = this;
    if (Math.abs(spin.longitude) + Math.abs(spin.latitude) < 1e-3) return;
    this.turnBy(spin.longitude * seconds, spin.latitude * seconds);
    const keep = Math.exp(-seconds / COAST_SECONDS);
    spin.longitude *= keep;
    spin.latitude *= keep;
  }

  private radiansPerPixel(viewHeight: number): number {
    // Height of the view, in planet radii, at the surface nearest the camera.
    const visible = 2 * Math.tan((this.camera.fov * Math.PI) / 360) * (this.distance - 1);
    return Math.min(visible / viewHeight, 0.012);
  }

  private apply(): void {
    const ring = Math.cos(this.latitude) * this.distance;
    this.camera.position.set(
      ring * Math.sin(this.longitude), Math.sin(this.latitude) * this.distance, ring * Math.cos(this.longitude),
    );
    this.camera.lookAt(0, 0, 0);
  }
}
