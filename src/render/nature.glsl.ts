/** Shader code for the natural view. Everything works with directions from the middle of the planet. */

/** Looks up the fields of the simulation, bent a little so that no border follows the grid. */
export const FIELDS = /* glsl */ `
  precision highp sampler3D;
  uniform samplerCube groundMap;
  uniform samplerCube coverMap;
  uniform samplerCube shapeMap;
  uniform samplerCube windMap;
  uniform sampler3D noiseMap;
  uniform float clock;
  uniform vec3 sun;

  // Turned away from the axes, so that the noise shows no rows.
  const mat3 TURN = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);

  vec4 noise(vec3 p, float often) { return texture(noiseMap, TURN * p * often); }
  vec4 noiseFar(vec3 p, float often) { return textureLod(noiseMap, TURN * p * often, 0.0); }

  vec3 bend(vec3 p) {
    vec3 wide = vec3(noiseFar(p, 5.0).r, noiseFar(p.zxy + 0.31, 5.0).r, noiseFar(p.yzx + 0.77, 5.0).r);
    vec2 fine = noiseFar(p, 23.0).rg;
    return normalize(p + 0.021 * (wide - 0.5) + 0.006 * (fine.rgr - 0.5));
  }

  /** How much rock breaks through: none in the lowlands, all of it in high mountains. */
  float rugged(float lift) { return smoothstep(0.004, 0.04, lift); }

  /** Height the noise adds, planet radii. Ridges need mountains to stand on. */
  float crags(vec4 broad, vec4 close, float lift, float shore) {
    float rock = rugged(lift);
    float hills = (broad.r - 0.5) * 0.004;
    return smoothstep(0.0, 0.5, shore) * (hills + rock * ((broad.g - 0.3) * 0.034 + (close.g - 0.3) * 0.009));
  }
`;

/** Light on whatever stands on the ground, and the air in front of it. */
export const LIGHT = /* glsl */ `
  const vec3 SUNSHINE = vec3(1.62, 1.5, 1.3);
  const vec3 SKYLIGHT = vec3(0.3, 0.4, 0.58);

  /** Daylight at a place: 1 where the sun is up, fading through dusk. */
  float day(vec3 up) { return smoothstep(-0.35, 0.45, dot(up, sun)); }

  vec3 lit(vec3 color, vec3 normal, vec3 up, float sunshine) {
    vec3 across = normalize(cameraPosition * 0.35 - sun);
    float fill = 0.5 * max(0.0, dot(normal, across));
    float facing = max(0.0, dot(normal, sun)), daylight = day(up);
    vec3 dusk = mix(vec3(1.0, 0.62, 0.42), vec3(1.0), smoothstep(-0.05, 0.45, dot(up, sun)));
    float open = 0.55 + 0.45 * dot(normal, up);
    return color * (SUNSHINE * dusk * facing * sunshine * daylight + SKYLIGHT * (open * (0.4 + 0.6 * daylight) + fill));
  }

  /** Blue air, thicker toward the rim. */
  vec3 throughAir(vec3 color, vec3 up, vec3 eye) {
    float rim = 1.0 - max(0.0, dot(up, eye));
    float daylight = day(up), air = (0.02 + 0.6 * pow(rim, 4.0)) * (0.25 + 0.75 * daylight);
    return mix(color, mix(vec3(0.1, 0.2, 0.5), vec3(0.36, 0.64, 1.05), daylight) * (0.1 + 0.9 * daylight), air);
  }

  /** Rolls off bright light instead of cutting it. */
  vec3 develop(vec3 color) {
    vec3 bright = max(vec3(0.0), color - 0.5);
    return 0.9 * min(max(color, vec3(0.0)), vec3(0.5)) + 0.55 * (1.0 - exp(-1.64 * bright));
  }
`;

export const CLOUDS = /* glsl */ `
  uniform vec4 brush;
  uniform float cloudy;

  /** How thick the cloud is, 0 to 1. It drifts with the wind, in two takes that fade into each other. */
  float cloudAt(vec3 p, bool finely) {
    vec4 cover = textureLod(coverMap, p, 0.0);
    if (cloudy == 0.0 || cover.a < 0.01) return 0.0;
    vec3 wind = textureLod(windMap, p, 0.0).xyz * 0.011;
    float density = 0.0, bar = mix(0.62, 0.42, cover.a);
    for (int take = 0; take < 2; take++) {
      float age = fract(clock / 60.0 + 0.5 * float(take));
      vec3 q = p - wind * (age - 0.5) * 2.0 + 0.37 * float(take);
      vec4 broad = noiseFar(q, 1.1);
      q += 0.05 * (broad.rgr - 0.5);
      float shape = 0.55 * broad.r + 0.45 * noiseFar(q, 3.1).r;
      if (finely && shape > bar - 0.17) shape += 0.17 * (noise(q, 9.0).r - 0.5) + 0.1 * (noise(q, 24.0).r - 0.5) + 0.06 * (noise(q, 61.0).r - 0.5);
      density += (1.0 - abs(2.0 * age - 1.0)) * shape;
    }
    float thick = smoothstep(bar, bar + 0.2, density) * smoothstep(0.0, 0.15, cover.a);
    return cloudy * thick * (1.0 - brush.w * (1.0 - smoothstep(0.16, 0.36, distance(p, brush.xyz))));
  }
`;

export const GROUND_VERTEX = /* glsl */ `
  ${FIELDS}
  varying vec3 vPlace;
  varying vec3 vWorld;
  void main() {
    vec3 p = bend(position);
    vec4 shape = textureLod(shapeMap, p, 0.0);
    float lift = shape.x + crags(noiseFar(position, 9.0), noiseFar(position, 31.0), shape.x, shape.y);
    vPlace = position;
    vWorld = position * (1.0 + max(0.0, lift));
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  }
`;

export const GROUND_FRAGMENT = /* glsl */ `
  ${FIELDS}
  ${LIGHT}
  ${CLOUDS}
  varying vec3 vPlace;
  varying vec3 vWorld;

  void main() {
    vec3 up = normalize(vPlace), eye = normalize(cameraPosition - vWorld);
    vec3 p = bend(up);
    vec4 shape = textureLod(shapeMap, p, 0.0), cover = textureLod(coverMap, p, 0.0), ground = textureLod(groundMap, p, 0.0);
    float shore = shape.y, land = max(ground.a, 0.04), lift = shape.x;
    vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), up) + vec3(1e-5, 0.0, 0.0)), north = cross(up, east);
    vec4 broad = noise(up, 9.0), close = noise(up, 31.0), speck = noise(vWorld, 90.0);

    // Clouds dim the light a little way off, toward the sun.
    vec3 toSun = normalize(sun - up * dot(sun, up));
    float shade = 1.0 - 0.62 * cloudAt(normalize(up + toSun * 0.035), false);

    vec3 color;
    if (shore > 0.0) {
      // Slope of the land, from the simulation and from the noise on top.
      const float FAR = 0.009, NEAR = 0.0016;
      vec2 slope = vec2(
        textureLod(shapeMap, normalize(p + east * FAR), 0.0).x - textureLod(shapeMap, normalize(p - east * FAR), 0.0).x,
        textureLod(shapeMap, normalize(p + north * FAR), 0.0).x - textureLod(shapeMap, normalize(p - north * FAR), 0.0).x
      ) / (2.0 * FAR);
      float here = crags(broad, close, lift, shore);
      vec3 pe = up + east * NEAR, pn = up + north * NEAR;
      vec2 rough = vec2(
        crags(noise(pe, 9.0), noise(pe, 31.0), lift, shore) - here, crags(noise(pn, 9.0), noise(pn, 31.0), lift, shore) - here
      ) / NEAR;
      vec2 tilt = 0.62 * slope + 0.5 * rough;

      vec3 bare = ground.rgb / land;
      float trees = clamp(cover.r / land, 0.0, 1.0), snow = clamp(cover.g / land, 0.0, 1.0);
      bare *= 0.8 + 0.42 * broad.r + 0.24 * (close.r - 0.5) + 0.2 * (speck.r - 0.5);

      // Rock on steep and high ground, in a shade that suits the land around it.
      float steep = length(tilt), rock = rugged(lift) * smoothstep(0.28, 0.75, steep + 0.4 * broad.g + 6.0 * lift);
      vec3 stone = mix(vec3(0.2, 0.17, 0.145), bare, 0.3) * (0.5 + 0.6 * broad.g + 0.35 * close.g + 0.25 * speck.r);
      color = mix(bare, stone, rock);

      // Treetops: round, lit from one side, and dark in between.
      const float OFTEN = 24.0, REACH = 0.0012;
      vec4 crown = noise(vWorld, OFTEN);
      float wood = trees * (1.0 - 0.85 * rock);
      float grows = smoothstep(0.0, 0.12, wood - crown.a * 0.92 + 0.35 * (broad.r - 0.5)) * smoothstep(0.02, 0.2, crown.b) * smoothstep(0.12, 0.3, shore);
      vec2 round = (vec2(noise(vWorld + east * REACH, OFTEN).b, noise(vWorld + north * REACH, OFTEN).b) - crown.b) / REACH * 0.0034;
      vec3 leaves = mix(bare * vec3(0.42, 0.62, 0.36), bare * (0.72 + 0.62 * crown.a), smoothstep(0.2, 0.8, trees));
      color = mix(color * (1.0 - 0.45 * smoothstep(0.3, 0.8, wood)), leaves * (0.5 + 0.75 * crown.b), grows);
      tilt += grows * round;

      // Dunes in the desert, long ridges side by side.
      float dry = smoothstep(0.52, 0.68, ground.r / land) * (1.0 - rock) * (1.0 - smoothstep(0.02, 0.1, trees)) * smoothstep(0.1, 0.4, shore);
      if (dry > 0.0) {
        const vec3 LONG = vec3(0.35, 1.0, 0.6);
        vec3 sand = (up + 0.012 * (broad.rgr - 0.5)) * LONG;
        float dune = noise(sand, 26.0).g;
        tilt += dry * 0.0011 * (vec2(noise(sand + east * LONG * NEAR, 26.0).g, noise(sand + north * LONG * NEAR, 26.0).g) - dune) / NEAR;
        color *= 1.0 + dry * 0.16 * (dune - 0.35);
      }

      // Sand where the land runs out, unless it is frozen.
      float beach = (1.0 - smoothstep(0.05, 0.17, shore + 0.12 * (close.r - 0.5))) * (1.0 - smoothstep(0.1, 0.3, snow)) * (1.0 - rugged(lift));
      color = mix(color, vec3(0.74, 0.62, 0.42), 0.85 * beach);

      // Snow settles on high and gentle ground first.
      float drifts = mix(0.75 * (broad.r - 0.5) + 0.35 * (close.r - 0.5), 0.4 * (0.4 - broad.g) + 0.2 * (close.r - 0.5) - 0.34 * max(0.0, steep - 0.4), rugged(lift));
      float white = smoothstep(0.36, 0.5, snow + drifts);
      color = mix(color, vec3(0.84, 0.89, 0.96), white);
      tilt *= 1.0 - 0.35 * white;

      vec3 normal = normalize(up - east * tilt.x - north * tilt.y);
      // Mountains between here and the sun.
      float hidden = 0.0;
      for (int n = 1; n <= 3; n++) {
        float away = 0.017 * float(n);
        float wall = textureLod(shapeMap, normalize(p + toSun * away), 0.0).x - lift - here;
        hidden = max(hidden, smoothstep(0.0, 0.35, wall / away - dot(sun, up) / max(0.25, length(sun - up * dot(sun, up)))));
      }
      color = lit(color, normal, up, shade * (1.0 - 0.7 * hidden));
    } else {
      float depth = shape.z / max(1.0 - ground.a, 0.05), fresh = clamp(shape.w / max(1.0 - ground.a, 0.05), 0.0, 1.0);
      float shelf = smoothstep(0.0, 0.9, -shore) * mix(1.0, 0.35, fresh);
      // Lakes have no depth of their own, so they get one from the way to the shore.
      depth = max(depth * shelf, 0.42 * fresh * smoothstep(0.1, 0.95, -shore));
      depth = clamp(depth + (0.16 * (broad.r - 0.5) + 0.09 * (close.r - 0.5)) * (1.0 - 0.6 * depth), 0.0, 1.0);
      vec3 water = mix(vec3(0.07, 0.4, 0.4), vec3(0.012, 0.17, 0.32), smoothstep(0.0, 0.36, depth));
      water = mix(water, vec3(0.004, 0.047, 0.15), smoothstep(0.3, 0.95, depth));

      // Waves are too small to see, but they spread the sun into a glitter.
      vec3 drift = vec3(0.0011, 0.0007, -0.0009) * clock;
      vec4 swell = noise(up + drift, 40.0), chop = noise(up.zxy - drift.yzx * 1.7, 58.0);
      vec3 waves = vec3(swell.r, chop.r, noise(up.yzx + drift, 47.0).r) - 0.5;
      vec3 normal = normalize(up + 0.1 * waves * (0.4 + 1.2 * smoothstep(0.35, 0.65, broad.r)));
      vec3 half_ = normalize(sun + eye);
      float glance = pow(1.0 - max(0.0, dot(up, eye)), 4.0);
      float glint = 0.5 * pow(max(0.0, dot(normal, half_)), 210.0) + 0.09 * pow(max(0.0, dot(up, half_)), 34.0);
      color = lit(water, normalize(mix(up, normal, 0.4)), up, shade);
      color += (vec3(1.0, 0.88, 0.68) * glint * shade * shade + vec3(0.3, 0.5, 0.75) * glance * 0.25) * day(up);

      // Surf, in lines that roll toward the shore.
      float reach = -shore + 0.1 * (close.r - 0.5);
      float roll = 0.5 + 0.5 * sin(70.0 * reach + 1.1 * clock + 9.0 * broad.r);
      float foam = (1.0 - smoothstep(0.02, 0.07, reach)) + 0.5 * smoothstep(0.55, 0.95, roll) * (1.0 - smoothstep(0.06, 0.26, reach)) * smoothstep(0.35, 0.65, swell.r);
      color = mix(color, lit(vec3(0.82, 0.93, 0.95), up, up, shade), clamp(foam, 0.0, 1.0) * mix(0.7, 0.2, fresh));

      // Ice breaks into floes toward open water.
      float ice = clamp(cover.b / max(1.0 - ground.a, 0.05), 0.0, 1.0);
      if (ice > 0.01) {
        vec4 floe = noise(p, 9.0), chip = noise(p, 30.0);
        // Old ice at the heart of the pack is whole but for a few long cracks. Its edge is all loose pieces.
        float crack = smoothstep(0.66, 0.8, noise(p + 0.012 * (close.rgr - 0.5), 2.3).g + 0.16 * (close.r - 0.5)) * smoothstep(0.4, 0.6, noise(p, 3.1).r + 0.05);
        float sheet = smoothstep(0.0, 0.05, ice - 0.2 - 0.6 * floe.a) * smoothstep(0.04, 0.1, floe.b + 0.5 * smoothstep(0.6, 1.0, ice) - 0.15 * (1.0 - ice));
        float loose = smoothstep(0.0, 0.08, ice - 0.08 - 0.7 * chip.a) * smoothstep(0.12, 0.2, chip.b);
        float frozen = max(sheet * (1.0 - 0.85 * crack), loose * (1.0 - 0.6 * crack));
        vec3 pack = mix(vec3(0.4, 0.58, 0.7), vec3(0.72, 0.81, 0.88), clamp(0.25 + 0.75 * floe.a + 1.4 * (broad.r - 0.5), 0.0, 1.0));
        pack *= 0.86 + 0.2 * smoothstep(0.0, 0.35, chip.b);
        vec3 bump = normalize(up + 0.2 * (vec3(chip.r, close.r, speck.r) - 0.5));
        color = mix(color, lit(pack, bump, up, shade), frozen);
      }
    }
    gl_FragColor = vec4(develop(throughAir(color, up, eye)), 1.0);
    #include <colorspace_fragment>
  }
`;

export const CLOUD_VERTEX = /* glsl */ `
  varying vec3 vPlace;
  varying vec3 vWorld;
  void main() {
    vPlace = position;
    vWorld = position * RISE;
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  }
`;

export const CLOUD_FRAGMENT = /* glsl */ `
  ${FIELDS}
  ${LIGHT}
  ${CLOUDS}
  varying vec3 vPlace;
  varying vec3 vWorld;
  void main() {
    vec3 up = normalize(vPlace);
    float thick = cloudAt(up, true);
    if (thick < 0.004) discard;
    vec3 eye = normalize(cameraPosition - vWorld), toSun = normalize(sun - up * dot(sun, up));
    // Thicker cloud toward the sun leaves this side in the shade.
    float shaded = clamp(0.5 + 1.15 * (cloudAt(normalize(up + toSun * 0.02), true) - thick), 0.0, 1.0);
    float daylight = day(up);
    vec3 color = mix(vec3(1.18, 1.14, 1.08), vec3(0.5, 0.6, 0.78), shaded * 0.85) * (0.22 + 0.9 * daylight);
    float rim = smoothstep(0.02, 0.3, dot(up, eye));
    gl_FragColor = vec4(develop(throughAir(color, up, eye)), 0.94 * smoothstep(0.0, 0.75, thick) * rim);
    #include <colorspace_fragment>
  }
`;

/** Air seen against the dark: brightest at the edge of the planet, gone a little way out. */
export const HALO_FRAGMENT = /* glsl */ `
  uniform vec3 sun;
  varying vec3 vWorld;
  void main() {
    vec3 ray = normalize(vWorld - cameraPosition);
    vec3 nearest = cameraPosition - ray * dot(cameraPosition, ray);
    float height = max(0.0, length(nearest) - 1.0);
    float side = smoothstep(-0.75, 0.75, dot(normalize(nearest), sun));
    float glow = exp(-height * 26.0) * 0.8 + exp(-height * 9.0) * 0.32;
    glow *= smoothstep(RISE - 1.0, 0.5 * (RISE - 1.0), height);
    vec3 color = mix(vec3(0.1, 0.3, 0.9), vec3(0.42, 0.72, 1.0), exp(-height * 22.0));
    gl_FragColor = vec4(color, glow * (0.1 + 0.9 * side));
    #include <colorspace_fragment>
  }
`;

/** Rivers lie on the same ground, so they work out its height the same way. */
export const RIVER_VERTEX = /* glsl */ `
  ${FIELDS}
  attribute vec2 flow;
  varying vec2 vFlow;
  varying vec3 vPlace;
  varying vec3 vWorld;
  void main() {
    vec3 up = normalize(position);
    vec4 shape = textureLod(shapeMap, bend(up), 0.0);
    float lift = shape.x + crags(noiseFar(up, 9.0), noiseFar(up, 31.0), shape.x, shape.y);
    vFlow = flow;
    vPlace = up;
    vWorld = position * (1.0 + max(0.0, lift) + 0.0012);
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
    // The ground between two of its corners can stand a little higher than the river.
    gl_Position.z -= 0.0011 * gl_Position.w;
  }
`;

export const RIVER_FRAGMENT = /* glsl */ `
  ${FIELDS}
  ${LIGHT}
  ${CLOUDS}
  varying vec2 vFlow;
  varying vec3 vPlace;
  varying vec3 vWorld;
  void main() {
    vec3 up = normalize(vPlace), eye = normalize(cameraPosition - vWorld);
    vec3 toSun = normalize(sun - up * dot(sun, up));
    float shade = 1.0 - 0.62 * cloudAt(normalize(up + toSun * 0.035), false);
    float across = abs(vFlow.y), rough = noise(up, 60.0).r - 0.5;
    vec3 water = mix(vec3(0.012, 0.17, 0.3), vec3(0.04, 0.27, 0.3), smoothstep(0.2, 1.0, across));
    vec3 color = lit(water, up, up, shade);
    float ripple = smoothstep(0.6, 0.75, noise(up + 0.002 * vec3(vFlow.x + 0.5 * clock), 75.0).r);
    color += vec3(0.5, 0.65, 0.75) * 0.22 * ripple * day(up) * shade;
    float edge = 1.0 - smoothstep(0.55, 0.95, across + 0.5 * rough);
    gl_FragColor = vec4(develop(throughAir(color, up, eye)), 0.95 * edge);
    #include <colorspace_fragment>
  }
`;
