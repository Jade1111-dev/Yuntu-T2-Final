import * as T from "three";

// A shared widebody and its stand. Local y=0 is apron level, z points aft.
// Bake the small fittings into the same vertex buffers as the airframe so
// adding a row of windows or another turbine does not add any draw calls.
type Point = [number, number, number];
const tau = Math.PI * 2;
const white = 0xf8fbff,
  navy = 0x092864,
  blue = 0x0759d0,
  aqua = 0x34d7fe;
const rubber = 0x152331,
  glass = 0x061731,
  steel = 0x899eaf;

class Batch {
  positions: number[] = [];
  colors: number[] = [];
  normals: number[] = [];
  color = new T.Color();
  barrel = false;
  paintZone: number[] = [];

  face(color: number, points: Point[], smooth?: Point[]) {
    const [a, b, c] = points;
    const v = new T.Vector3().fromArray(a);
    const normal = new T.Vector3()
      .fromArray(b)
      .sub(v)
      .cross(new T.Vector3().fromArray(c).sub(v))
      .normalize()
      .toArray();
    const { r, g, b: bl } = this.color.setHex(color);
    for (const i of points.length === 3 ? [0, 1, 2] : [0, 1, 2, 0, 2, 3]) {
      this.positions.push(...points[i]);
      this.paintZone.push(+this.barrel);
      this.colors.push(r, g, bl);
      this.normals.push(...(smooth ? smooth[i] : normal));
    }
  }

  box(
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) {
    const corners: Point[] = [];
    for (const i of [-w / 2, w / 2])
      for (const j of [-h / 2, h / 2])
        for (const k of [-d / 2, d / 2]) corners.push([x + i, y + j, z + k]);
    for (const face of [
      [0, 1, 3, 2],
      [4, 6, 7, 5],
      [0, 4, 5, 1],
      [2, 3, 7, 6],
      [0, 2, 6, 4],
      [1, 5, 7, 3],
    ])
      this.face(
        color,
        face.map((i) => corners[i]),
      );
  }

  // A tapered, optionally offset set of rings. Each section has
  // [axial position, radius, centre height, colour leading to next ring].
  hull(x: number, sections: [number, number, number, number][], sides: number) {
    for (let i = 1; i < sections.length; i++) {
      const [z, r, y, paint] = sections[i - 1],
        [Z, R, Y] = sections[i];
      const ring = (k: number, back: boolean): Point => {
        const a = (tau * k) / sides,
          radius = back ? R : r;
        return [
          x + Math.cos(a) * radius,
          (back ? Y : y) + Math.sin(a) * radius,
          back ? Z : z,
        ];
      };
      const norm = (k: number): Point => {
        const a = (tau * k) / sides;
        return [
          Math.cos(a),
          Math.sin(a),
          (r - R + (y - Y) * Math.sin(a)) / (Z - z),
        ];
      };
      for (let k = 0; k < sides; k++) {
        const a = norm(k),
          b = norm(k + 1);
        this.face(
          paint,
          [
            ring(k, false),
            ring(k + 1, false),
            ring(k + 1, true),
            ring(k, true),
          ],
          [a, b, b, a],
        );
      }
    }
  }

  span(color: number, sections: Point[][]) {
    for (let i = 1; i < sections.length; i++) {
      const a = sections[i - 1],
        b = sections[i];
      for (let k = 0; k < a.length; k++) {
        const next = (k + 1) % a.length;
        this.face(color, [a[k], a[next], b[next], b[k]]);
      }
    }
    this.face(color, sections[sections.length - 1]);
  }

  build() {
    const geo = new T.BufferGeometry();
    for (const [name, values] of [
      ["position", this.positions],
      ["color", this.colors],
      ["normal", this.normals],
    ] as const)
      geo.setAttribute(name, new T.Float32BufferAttribute(values, 3));
    geo.setAttribute("barrel", new T.Float32BufferAttribute(this.paintZone, 1));
    return geo;
  }
}

function aircraft() {
  const b = new Batch();
  // Rounded radome, raised flight deck, constant cabin barrel, tapered tail.
  const body: [number, number, number, number][] = [
    [-34, 0.02, 4.72, white],
    [-33.86, 0.55, 4.75, white],
    [-33.25, 1.23, 4.86, white],
    [-32, 1.95, 5.12, white],
    [-30.85, 2.44, 5.41, white],
    [-29, 2.95, 5.75, white],
    [-26.5, 3.12, 5.85, white],
    [-23, 3.16, 5.86, white],
    [14, 3.16, 5.86, white],
    [18, 3.06, 5.96, white],
    [21, 2.8, 6.09, blue],
    [25, 2.14, 6.39, blue],
    [29, 1.36, 6.76, blue],
    [32.6, 0.69, 7.04, blue],
    [34.45, 0.34, 7.16, steel],
    [34.6, 0.02, 7.16, steel],
  ];
  b.barrel = true;
  b.hull(0, body, 32);
  b.barrel = false;
  for (const side of [-1, 1]) {
    const skin = (z: number, angle: number, offset = 0.026): Point => {
      const i = body.findIndex((s) => s[0] >= z);
      const [p, r, h] = body[i - 1],
        [P, R, H] = body[i],
        f = (z - p) / (P - p);
      const a = r + (R - r) * f + offset;
      return [
        side * a * Math.cos(angle),
        h + (H - h) * f + a * Math.sin(angle),
        z,
      ];
    };
    function stripe(
      color: number,
      z: number,
      end: number,
      lo: number,
      hi: number,
      rise = 0,
      offset = 0.026,
    ) {
      const steps = Math.ceil((end - z) / 1.2);
      for (let i = 0; i < steps; i++) {
        const a = i / steps,
          c = (i + 1) / steps,
          u = z + (end - z) * a,
          v = z + (end - z) * c;
        b.face(color, [
          skin(u, lo + a * rise, offset),
          skin(v, lo + c * rise, offset),
          skin(v, hi + c * rise, offset),
          skin(u, hi + a * rise, offset),
        ]);
      }
    }
    // Cockpit panes follow the narrowing cross section.
    for (const [z, Z, l, h] of [
      [-32.83, -31.95, 1.55, 0.89],
      [-31.94, -30.99, 0.86, 0.54],
      [-30.94, -29.95, 0.515, 0.42],
    ]) {
      b.face(glass, [
        skin(z, l - 0.3, 0.064),
        skin(Z, h - 0.3, 0.064),
        skin(Z + 0.32, h + 0.055, 0.066),
        skin(z + 0.32, l + 0.055, 0.064),
      ]);
    }
    const doors = [-26, -13.8, 7.65, 17];
    for (let i = 0; i < 56; i++) {
      const z = -24.7 + i * 0.736;
      if (doors.some((d) => Math.abs(d - z) < 0.77)) continue;
      b.face(glass, [
        skin(z - 0.17, 0.004),
        skin(z + 0.17, 0.004),
        skin(z + 0.17, 0.151),
        skin(z - 0.17, 0.151),
      ]);
    }
    for (const z of doors) {
      stripe(steel, z - 0.53, z + 0.53, -0.29, 0.36, 0, 0.056);
      stripe(white, z - 0.45, z + 0.45, -0.27, 0.34, 0, 0.11);
      stripe(glass, z - 0.12, z + 0.12, 0.02, 0.115, 0, 0.12);
    }
    // Swept wing with a bevelled leading edge, winglet and separate tailplane.
    const foil = (
      span: number,
      h: number,
      lead: number,
      chord: number,
      t: number,
    ): Point[] => [
      [side * span, h, lead],
      [side * span, h + t, lead + 0.28 * chord],
      [side * span, h + 0.12 * t, lead + chord],
      [side * span, h - 0.46 * t, lead + 0.24 * chord],
    ];
    const outer = foil(30.5, 6.32, 13.5, 2.3, 0.22);
    b.span(
      0xc9d9e5,
      [
        [2, 3.82, -9, 14, 1.16],
        [11, 4.48, -1.8, 8.2, 0.69],
        [22, 5.25, 7.1, 4, 0.4],
      ]
        .map((s) => foil(s[0], s[1], s[2], s[3], s[4]))
        .concat([outer]),
    );
    b.span(blue, [
      outer,
      foil(31.8, 7.2, 15, 1.8, 0.15),
      foil(32.52, 9.57, 16.3, 0.8, 0.09),
    ]);
    b.span(0xb7cfdf, [
      foil(0, 7.7, 24.6, 7, 0.65),
      foil(11, 9.1, 31.2, 2, 0.17),
    ]);
    b.box(
      side > 0 ? 0xff4242 : 0x43ffd0,
      side * 32.52,
      9.59,
      16.6,
      0.16,
      0.12,
      0.5,
    );
    // Twin high-bypass turbofans with inlet lip, exhaust and fan blades.
    const x = side * 10.9;
    b.box(steel, x, 4.28, -1.83, 0.8, 1.76, 3.9);
    const engine: [number, number, number, number][] = [
      [-6.34, 0.01, 2.39, navy],
      [-6.55, 1.66, 2.39, rubber],
      [-7.1, 1.76, 2.39, steel],
      [-7.06, 1.94, 2.39, white],
      [-6.75, 2.03, 2.39, blue],
      [-5.5, 2.07, 2.39, blue],
      [-2.52, 1.8, 2.39, navy],
      [-2.5, 1.21, 2.39, steel],
      [-1.48, 0.95, 2.39, rubber],
      [-0.68, 0.04, 2.39, rubber],
    ];
    b.hull(x, engine, 24);
    for (let j = 0; j < 16; j++) {
      const blade = (a: number, r: number): Point => [
        x + r * Math.sin(a),
        2.39 + r * Math.cos(a),
        -6.56,
      ];
      const a = (tau * j) / 16;
      b.face(0x55677c, [
        blade(a, 0.22),
        blade(a + 0.4, 1.62),
        blade(a + 0.63, 1.62),
        blade(a + 0.2, 0.22),
      ]);
    }
    b.hull(
      x,
      [
        [-6.95, 0.04, 2.39, white],
        [-6.5, 0.35, 2.39, rubber],
      ],
      12,
    );
    // Wheel trucks and oleos.
    for (const [span, z, r] of [
      [0.23, -25, 0.39],
      [5.38, 3.5, 0.61],
    ]) {
      b.box(steel, side * span, 2, z, 0.18, 3.45, 0.25);
      for (const off of span > 1 ? [-1.32, 0, 1.32] : [0]) {
        const ring = (dx: number): Point[] =>
          Array.from({ length: 10 }, (_, k) => [
            side * (span + dx),
            r * (1 + Math.sin((tau * k) / 10)),
            z + off + r * Math.cos((tau * k) / 10),
          ]);
        const a = ring(-0.16),
          c = ring(0.16);
        for (let k = 0; k < 10; k++) {
          const n = (k + 1) % 10;
          b.face(rubber, [a[k], c[k], c[n], a[n]]);
          b.face(0x232e3c, [c[k], c[n], [side * (span + 0.16), r, z + off]]);
        }
      }
    }
    const fin = (
      width: number,
      y: number,
      lead: number,
      trail: number,
    ): Point[] => [
      [-width, y, lead],
      [width, y, lead],
      [width, y, trail],
      [-width, y, trail],
    ];
    if (side > 0)
      b.span(blue, [
        fin(0.5, 7.38, 17.8, 32.2),
        fin(0.38, 9.5, 23, 32.6),
        fin(0.1, 16.25, 29.7, 34.2),
      ]);
    const decal = (y: number, z: number): Point => [
      side * (0.54 - (y - 7.4) * 0.043),
      y,
      z,
    ];
    b.face(white, [
      decal(9.65, 24.6),
      decal(10.4, 29.6),
      decal(15.47, 32.01),
      decal(11.68, 28.95),
    ]);
    b.face(aqua, [
      decal(9.14, 24.2),
      decal(9.47, 30.21),
      decal(13.56, 32.8),
      decal(10.5, 29.87),
    ]);
  }
  return b.build();
}

function surroundings() {
  const b = new Batch();
  // Painted stop marks and taxi guidance.
  b.box(0xc3ced8, 0, -0.12, 0, 79, 0.2, 85);
  b.box(0xfeb928, 0, 0.01, -18, 0.21, 0.02, 49);
  for (const side of [-1, 1]) {
    b.box(0xd35037, 37 * side, 0.01, 0, 0.22, 0.02, 80);
    for (let i = -5; i <= 5; i++) {
      b.box(0x8f9dab, i * 7.5, 0.005, 0, 0.035, 0.008, 84);
      b.box(0x8f9dab, 0, 0.005, i * 7.5, 78, 0.008, 0.035);
      b.box(white, 34 * side, 0.02, i * 7.4, 0.3, 0.03, 4.7);
    }
  }
  for (let i = 0; i < 4; i++)
    b.box(0xfeb928, 0, 0.025, -24 - i * 2, 6, 0.02, 0.18);
  // A baggage train and a low tow tractor.
  for (let j = 0; j < 3; j++) {
    const z = 8 + 5 * j;
    b.box(steel, -20, 0.6, z, 2.2, 0.25, 4.4);
    b.box(0xe5e9f0, -20, 1.56, z, 2, 1.8, 3.55);
    b.box(0x1374bb, -20, 1.56, z, 2.07, 0.3, 3.6);
    for (const i of [-1, 1])
      b.box(rubber, -20, 0.32, z + i * 1.55, 2.17, 0.57, 0.52);
  }
  b.box(white, -20, 0.9, 3, 2.5, 1.44, 4.45);
  b.box(0xffbc35, -20, 1.05, 3, 2.53, 0.29, 4.46);
  b.box(navy, -20, 2, 2.24, 2.34, 0.91, 2);
  b.box(white, -20, 2.55, 2.24, 2.5, 0.18, 2.22);
  return b.build();
}

// Fixed scenery beyond the facade. Keep the skyline at world coordinates
// so parallax, window mullions and the polished-floor reflection agree.
function horizon(lower: boolean) {
  const b = new Batch();
  const [x, z] = lower ? [38, 110] : [535, -283];
  const corners = (y: number, w: number): Point[] => [
    [x - w, y, z - w],
    [x + w, y, z - w],
    [x + w, y, z + w],
    [x - w, y, z + w],
  ];
  b.span(0xc2ced7, [corners(0, 3.5), corners(23, 2.3), corners(27, 5)]);
  b.box(0x35506a, x, 28, z, 10, 3, 10);
  b.box(white, x, 29.6, z, 13, 0.7, 13);
  b.span(0x0a2c4c, [corners(30, 5.15), corners(34.1, 7.22)]);
  b.box(0xf7faff, x, 34.5, z, 15.3, 0.9, 15.3);
  b.box(steel, x, 35.4, z, 9, 1.1, 9);
  b.box(0x29425b, x, 38, z, 0.66, 7, 0.66);
  b.box(0xe35b38, x, 39.1, z, 3.2, 0.81, 1.4);
  for (let side of [-1, 1]) b.box(steel, x, 36.8, z + side * 4, 0.21, 4, 0.21);
  if (!lower) {
    // Service sheds, apron edge lights, and a distant ridgeline.
    b.box(0xa6b3be, 572, -0.25, -160, 460, 0.34, 620);
    for (let i = 0; i < 33; i++) {
      const h = 4 + 5 * (0.5 + 0.5 * Math.sin(1.96 * i));
      const y = 315 + i * 4,
        p = i * 19 - 454;
      b.box(0x8c9fad, 315 + y, h / 2, p, 23, h, 17.3);
      b.box(0x5d728e, 315 + y, h * 0.74, p, 23.5, 1.7, 17.3);
      b.box(0xf4f8ff, 315 + y, h, p, 25, 0.5, 18);
    }
    for (let i = -4; i <= 4; i++) {
      b.box(0x3c4e64, 506, 7, -165 + i * 61, 0.24, 14, 0.24);
      b.box(0x55677e, 506, 14, -165 + i * 61, 0.7, 0.5, 3);
    }
  }
  for (let layer = 0; layer < 2; layer++) {
    const edge = (i: number): Point => {
      const t = i * 0.022;
      const r = 440 + layer * 67 + 8 * Math.sin(i * 0.53);
      const h =
        18 +
        layer * 7 +
        6 * Math.sin(i * 0.23 + layer) +
        3 * Math.sin(i * 0.49) +
        1.5 * Math.cos(i * 1.94 + 0.1 * layer);
      // F2 extends east as far as x=536. Keep the ridge entirely
      // beyond that outline, even for Live routes on the other piers.
      return lower
        ? [118 + r, h * 1.69, -95 + i * 9.3]
        : [318 + r * Math.cos(t), h, -153 + r * Math.sin(t)];
    };
    for (let i = -49; i < 49; i++) {
      const a = edge(i),
        c = edge(i + 1);
      b.face(layer ? 0x7688a4 : 0x546e86, [
        a,
        c,
        [c[0], 0, c[2]],
        [a[0], 0, a[2]],
      ]);
    }
  }
  return b.build();
}

function apronMaterial() {
  return new T.ShaderMaterial({
    side: T.DoubleSide,
    vertexColors: true,
    vertexShader: `
      attribute float barrel;
      varying vec3 tint, N, P, local;
      varying float hull;
      void main(){
        vec4 p=modelMatrix*vec4(position,1.);
        P=p.xyz;
        local=position;
        N=mat3(modelMatrix)*normal;
        tint=color;
        hull=barrel;
        gl_Position=projectionMatrix*viewMatrix*p;
      }`,
    fragmentShader: `
      varying vec3 tint, N, P, local;
      varying float hull;
      void main(){
        vec3 eye=cameraPosition-P;
        vec3 n=normalize(N);
        if(dot(n,eye)<0.)n=-n;
        vec3 sun=normalize(vec3(-.63,.75,-.44));
        vec3 light=vec3(.44,.56,.75)+vec3(.99,.92,.82)*max(0.,dot(n,sun));
        vec3 albedo = tint;
        if(hull>.5 && local.z<34.45) {
          // Evaluate the livery on the surface itself, so it has a single
          // depth at grazing angles and is stable on mobile GPUs.
          float arc=clamp((local.z-7.)/14.,0.,1.);
          float distanceToBand=local.y-(4.31-2.1*smoothstep(24.,31.,-local.z)+6.*arc*arc*arc);
          float aa=clamp(fwidth(distanceToBand)*.5,.022,.45);
          albedo=mix(vec3(.002,.081,.52),vec3(.94,.966,1.),smoothstep(-aa,aa,distanceToBand));
          albedo=mix(albedo,vec3(.035,.69,1.),1.-smoothstep(.105-aa,.105+aa,abs(distanceToBand)));
        }
        vec3 c=light*albedo+.17*pow(max(0.,dot(reflect(-sun,n),normalize(eye))),38.);
        if(local.y<.09){
          float fus=1.-smoothstep(2.8,6.,length(vec2(local.x-1.6,max(abs(local.z)-23.,0.))));
          float wings=(1.-smoothstep(2.,6.,abs(local.z-.61*abs(local.x)+3.8)))*(1.-smoothstep(23.,34.,abs(local.x)));
          c*=.82-.36*max(fus,wings);
        }
        c=mix(c,vec3(.53,.715,.92),smoothstep(89.,680.,length(eye))*.70);
        gl_FragColor=vec4(c,1.);
        #include <colorspace_fragment>
      }`,
  });
}

export function airside(scene: T.Scene) {
  const shape = aircraft(),
    stand = surroundings(),
    paint = apronMaterial();
  // F2 has an open 210 x 91 m apron beyond the glass at x=-224.
  // F4's curtain wall runs diagonally from (311,-113) to (362,-200).
  const sites = [
    { floor: 2, x: -183, z: -70, ground: -2.6, angle: 0.36 },
    { floor: 4, x: 382, z: -150, ground: -4.26, angle: 0.39 },
  ].map((site) => {
    const group = new T.Group();
    group.position.set(site.x, site.ground, site.z);
    group.rotation.y = site.angle;
    group.add(new T.Mesh(shape, paint), new T.Mesh(stand, paint));
    const background = new T.Mesh(horizon(site.floor === 2), paint);
    background.position.y = site.ground;
    // The far ridge can lie beyond the decorative sky sphere.
    background.renderOrder = 1;
    scene.add(group, background);
    return { ...site, group, background };
  });
  return (level: number, camera: T.PerspectiveCamera) => {
    for (const { group, background, floor } of sites)
      background.visible = group.visible =
        level === floor &&
        group.position.distanceToSquared(camera.position) < 310 * 310;
  };
}
