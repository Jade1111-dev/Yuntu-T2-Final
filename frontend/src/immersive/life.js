// Adapted from RBCC 4770b7d, frontend/src/walk/life.js
// Lightweight procedural actors. Shapes are batched by primitive for mobile GPUs.
import * as T from "three";
import { buildPopulation, nearestStation, onRoute } from "./actor-layout";
export function life(scene) {
  const light = new T.HemisphereLight(0xfff9eb, 0x919fbb, 1.73);
  const fill = new T.DirectionalLight(0xfff4dc, 1.78);
  fill.position.set(6, 9, 3);
  scene.add(light, fill);
  return populationLayer(scene, buildPopulation());
}

// Both terminal models use the same figures. Report only actors that made it
// through route, density, proximity and collision culling to the picking layer.
export function populationLayer(scene, population, onPerson, floorHeight) {
  function batch(geo, mat = new T.MeshStandardMaterial({ roughness: 0.71 })) {
    const ob = new T.InstancedMesh(geo, mat, 3500);
    ob.frustumCulled = false;
    ob.count = 0;
    ob.instanceMatrix.setUsage(T.DynamicDrawUsage);
    scene.add(ob);
    return ob;
  }
  const ball = batch(new T.SphereGeometry(0.5, 10, 7)),
    box = batch(new T.BoxGeometry()),
    rod = batch(new T.CylinderGeometry(0.43, 0.52, 1, 9)),
    shade = batch(
      new T.PlaneGeometry(),
      new T.MeshBasicMaterial({
        transparent: true,
        opacity: 0.43,
        depthWrite: false,
      }),
    );
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d"),
    gradient = g.createRadialGradient(32, 32, 1, 32, 32, 32);
  gradient.addColorStop(0, "#010715");
  gradient.addColorStop(0.6, "#01071577");
  gradient.addColorStop(1, "#01071500");
  g.fillStyle = gradient;
  g.fillRect(0, 0, 64, 64);
  shade.material.map = new T.CanvasTexture(c);
  const o = new T.Object3D(),
    group = new T.Object3D(),
    color = new T.Color(),
    matrix = new T.Matrix4();
  const vector = new T.Vector3(),
    up = new T.Vector3(0, 1, 0);
  function part(m, col, a, h, b, w, H, d, r = 0, rot = 0) {
    let n = m.count++;
    o.position.set(a, h, b);
    o.rotation.set(r, 0, rot);
    o.scale.set(w, H, d);
    o.updateMatrix();
    m.setMatrixAt(n, matrix.multiplyMatrices(group.matrix, o.matrix));
    m.setColorAt(n, color.set(col));
  }
  function link(col, a, h, b, u, v, w, width) {
    let n = rod.count++;
    o.position.set((a + u) / 2, (h + v) / 2, (b + w) / 2);
    vector.set(u - a, v - h, w - b);
    o.scale.set(width, vector.length() + width * 0.22, width);
    o.quaternion.setFromUnitVectors(up, vector.normalize());
    o.updateMatrix();
    rod.setMatrixAt(n, matrix.multiplyMatrices(group.matrix, o.matrix));
    rod.setColorAt(n, color.set(col));
  }
  function base(a, h, b, ang, size = 1) {
    group.position.set(a, h + (floorHeight?.(a, b) ?? 0), b);
    group.rotation.y = ang;
    group.scale.setScalar(size);
    group.updateMatrix();
  }
  function suitcase(k, x, z, handle) {
    part(box, k, x, 0.37, z, 0.41, 0.59, 0.264);
    for (const s of [-1, 1]) {
      part(box, 0x222229, x, 0.37, z + s * 0.132, 0.377, 0.58, 0.012);
      part(box, k, x, 0.37, z + s * 0.137, 0.354, 0.552, 0.014);
      for (let i = -2; i <= 2; i++)
        part(box, k, x + 0.068 * i, 0.37, z + s * 0.144, 0.018, 0.48, 0.01);
      part(rod, 0x191b28, x + s * 0.149, 0.041, z, 0.082, 0.083, 0.082);
      if (handle)
        part(rod, 0x9097ab, x + 0.07 * s, 0.763, z, 0.014, 0.216, 0.014);
    }
    part(box, 0x21212b, x, handle ? 0.877 : 0.683, z, 0.184, 0.034, 0.036);
    part(box, 0xf0e6d8, x + 0.08, 0.597, z - 0.15, 0.063, 0.129, 0.01);
  }
  const cloth = [
    0x24354b, 0xeca078, 0x232432, 0xddddda, 0xeee0c9, 0x7a4340, 0x50525c,
    0x476176, 0xb3b0a2, 0x2a2b30, 0x3d584e,
  ];
  const cases = [0x803436, 0x6a7280, 0x243c54, 0x292633, 0x8d6340, 0x4f6266];
  function human(i, x, z, a, t) {
    const k = cloth[i % cloth.length],
      tr = [0x1b2029, 0x3e4858, 0x2c3850, 0x786859][i % 4],
      skin = [0xb88364, 0xe0b394, 0xdeb096][i % 3],
      hair = i % 4 ? 0x211d1d : 0x423229,
      sex = i % 2,
      step = Math.sin(t),
      b = 0.034 * Math.cos(t * 2),
      waist = 0.904 + b;
    const coat = i % 7 === 2;
    base(x, 0, z, a, 0.935 + ((i * 17) % 13) / 100);
    part(shade, 0x141821, 0, 0.018, 0, 1.27, 1.75, 1, -Math.PI / 2);
    part(ball, tr, 0, waist, 0, 0.347, 0.278, 0.225);
    part(
      rod,
      k,
      0,
      waist + 0.275,
      -0.012,
      0.385 - sex * 0.044,
      0.481,
      0.252,
      0.043,
    );
    part(ball, k, 0, waist + 0.458, -0.026, 0.457 - sex * 0.05, 0.165, 0.23);
    if (coat) part(rod, k, 0, 0.89, 0, 0.42, 0.426, 0.308);
    part(rod, skin, 0, waist + 0.557, -0.027, 0.111, 0.157, 0.116);
    part(ball, skin, 0, waist + 0.71, -0.05, 0.173, 0.233, 0.199);
    part(ball, hair, 0, waist + 0.771, -0.02, 0.194, 0.164, 0.216);
    part(ball, hair, 0, waist + 0.708, 0.033, 0.178, 0.177, 0.119);
    if (sex) part(ball, hair, 0, waist + 0.61, 0.075, 0.195, 0.33, 0.12, -0.31);
    part(ball, skin, 0, waist + 0.691, -0.146, 0.032, 0.047, 0.026);
    for (const s of [-1, 1]) {
      part(
        ball,
        0x332228,
        0.036 * s,
        waist + 0.724,
        -0.14,
        0.024,
        0.009,
        0.006,
      );
      part(ball, skin, 0.085 * s, waist + 0.694, -0.027, 0.026, 0.047, 0.03);
      let dx = s * 0.088,
        heel = s * step * 0.292,
        raise = Math.max(0, s * Math.cos(t)),
        knee = 0.49 + raise * 0.052,
        kz = heel * 0.49 - 0.065 - raise * 0.111;
      link(tr, dx, waist, 0, dx, knee, kz, 0.162);
      link(tr, dx, knee, kz, dx, 0.101 + 0.143 * raise, heel, 0.123);
      part(
        ball,
        i % 4 === 1 ? 0xd8d7d2 : 0x161822,
        dx,
        0.066 + 0.146 * raise,
        heel - 0.038,
        0.12,
        0.107,
        0.271,
        raise * -0.45,
      );
      let arm = s < 0 || i % 4 === 0 ? -s * 0.205 * step : 0.236,
        el = s * 0.233;
      link(
        k,
        s * (0.178 - sex * 0.021),
        waist + 0.442,
        -0.027,
        el,
        waist + 0.168,
        arm * 0.6,
        0.122,
      );
      link(
        k,
        el,
        waist + 0.168,
        arm * 0.6,
        s * 0.264,
        waist - 0.051,
        arm - 0.074,
        0.097,
      );
      part(
        ball,
        skin,
        s * 0.264,
        waist - 0.07,
        arm - 0.074,
        0.078,
        0.132,
        0.087,
      );
    }
    if (i % 3 !== 1) {
      part(box, 0x242935, 0, waist + 0.262, 0.149, 0.308, 0.41, 0.123);
      part(ball, 0x323644, 0, waist + 0.266, 0.193, 0.311, 0.41, 0.125);
    }
    if (i % 4 !== 0) suitcase(cases[i % 6], 0.326, 0.162, true);
  }

  // Uniforms, seated figures, and phone poses adapted from the team's T2-Live scene.
  const uniforms = {
    agent: 0x203a60,
    gate: 0x293859,
    barista: 0x25504b,
    retail: 0x272637,
    screen: 0x37547c,
    guide: 0x1468a0,
  };
  function person(s, t, r, service) {
    const { x, y, role, id: i, a, mode } = s,
      work = role !== "guest",
      seated = mode === "sit",
      staff = uniforms[role],
      female = i % 2;
    const skin = [0xd19b74, 0xf0c5a5, 0xc58c71, 0xe6b898, 0xeab294][i % 5],
      hair = [0x201916, 0x44312a, 0x272021, 0x231e21][i % 4];
    const shirt = work ? staff : cloth[i % cloth.length],
      pant = work ? 0x1a2944 : [0x30333f, 0x625653, 0x2e4555, 0x3b3e45][i % 4];
    const age = t * 1.8 + i * 2.71,
      sway = 0.013 * Math.sin(age),
      hip = seated ? 0.557 : 0.894,
      h = hip + sway * 0.46;
    base(x, 0, y, a + 0.029 * Math.sin(age * 0.76), 0.983 + 0.015 * (i % 5));
    part(shade, 0x21252d, 0, 0.013, 0, 1.22, 1.12, 1, -Math.PI / 2);
    for (const d of [-1, 1]) {
      const ox = d * 0.095,
        foot = seated ? -0.437 : d * 0.072,
        kn = seated ? -0.367 : foot * 0.5 - 0.028;
      link(pant, ox, hip, 0, ox, 0.5, kn, 0.164);
      if (r < 32) {
        link(pant, ox, 0.51, kn, ox, 0.104, foot, 0.13);
        part(
          ball,
          work ? 0x161923 : i % 3 ? 0x231f21 : 0xe7e6da,
          ox,
          0.073,
          foot - 0.052,
          0.127,
          0.129,
          0.255,
        );
      } else link(pant, ox, 0.51, kn, ox, 0.055, foot, 0.154);
    }
    part(ball, pant, 0, hip, 0, 0.349, 0.23, 0.24);
    part(rod, shirt, 0, h + 0.23, 0, 0.397 - female * 0.026, 0.48, 0.246);
    part(ball, shirt, 0, h + 0.439, -0.015, 0.45 - 0.04 * female, 0.17, 0.241);
    part(rod, skin, 0, h + 0.531, -0.03, 0.113, 0.153, 0.11);
    part(ball, skin, 0, h + 0.691, -0.045, 0.195, 0.253, 0.213);
    part(ball, hair, 0, h + 0.764, -0.019, 0.211, 0.143, 0.23);
    part(ball, hair, 0, h + 0.706, 0.021, 0.205, 0.21, 0.151);
    if (female) part(ball, hair, 0, h + 0.669, 0.107, 0.119, 0.126, 0.12);
    if (r < 13) {
      part(ball, skin, 0, h + 0.67, -0.149, 0.034, 0.054, 0.039);
      part(ball, 0xa65b54, 0, h + 0.632, -0.139, 0.047, 0.009, 0.011);
      for (let d of [-1, 1]) {
        part(ball, skin, d * 0.092, h + 0.675, -0.032, 0.027, 0.05, 0.036);
        part(ball, 0x352f2d, d * 0.039, h + 0.704, -0.141, 0.024, 0.013, 0.016);
        part(ball, 0x3b2c29, d * 0.041, h + 0.728, -0.14, 0.039, 0.009, 0.014);
        if (i % 5 === 2)
          part(
            box,
            0x49352a,
            d * 0.041,
            h + 0.695,
            -0.149,
            0.066,
            0.004,
            0.012,
          );
      }
    }
    for (let d of [-1, 1]) {
      const active = work && d === -1,
        phone = mode === "wait" || seated,
        ex = d * 0.242,
        wave = active ? Math.sin(age * 1.35) * 0.045 : 0;
      if (active && service != null) {
        // A staged gesture is driven by the same fraction as the service UI.
        // It can be scrubbed backwards or paused without restarting a clip.
        const scan = role === "screen";
        const motion = scan
          ? T.MathUtils.smoothstep(service, 0.18, 0.66)
          : T.MathUtils.smoothstep(service, 0.4, 0.665);
        const signal = scan ? Math.sin(motion * Math.PI) : motion;
        const wrist = scan ? -0.27 - 0.35 * signal : -0.21 + 0.08 * signal;
        const handY = h + 0.26 + 0.23 * signal;
        const handZ = -0.27 - (scan ? 0.11 : 0.3) * signal;
        const elbowY = h + 0.15 + 0.09 * signal;
        const elbowX = ex - (scan ? 0.12 : 0.025) * signal;
        const elbowZ = -0.12 - 0.13 * signal;
        link(shirt, -0.17, h + 0.433, 0, elbowX, elbowY, elbowZ, 0.126);
        link(shirt, elbowX, elbowY, elbowZ, wrist, handY, handZ, 0.096);
        part(ball, skin, wrist, handY, handZ, 0.084, 0.094, 0.12);
        if (!scan && service > 0.38) {
          // Pass, stripe, and barcode all share the agent's hand transform.
          part(
            box,
            0xf9f7ef,
            wrist + 0.115,
            handY + 0.052,
            handZ - 0.034,
            0.269,
            0.129,
            0.012,
            -0.19,
          );
          part(
            box,
            0x2863b8,
            wrist + 0.115,
            handY + 0.099,
            handZ - 0.051,
            0.27,
            0.032,
            0.015,
            -0.19,
          );
          for (let q = 0; q < 12; q++)
            part(
              box,
              0x14283d,
              wrist + 0.159 + 0.0062 * q,
              handY + 0.034,
              handZ - 0.039,
              0.0028 + (q % 3) * 0.001,
              0.063,
              0.007,
              -0.19,
            );
          part(
            box,
            0x1a375c,
            wrist + 0.081,
            handY + 0.051,
            handZ - 0.043,
            0.102,
            0.015,
            0.009,
            -0.19,
          );
        }
        continue;
      }
      const ty = active
        ? h + 0.285 + wave
        : phone
          ? h + 0.359
          : sway + h + 0.045;
      const tz = active ? -0.438 + wave : phone ? -0.317 : -0.097;
      link(
        shirt,
        d * 0.177,
        h + 0.433,
        0,
        ex,
        h + 0.18,
        active ? -0.179 : -0.064,
        0.121,
      );
      link(
        shirt,
        ex,
        h + 0.18,
        active ? -0.179 : -0.064,
        phone ? 0.077 * d : ex,
        ty,
        tz,
        0.096,
      );
      if (r < 23)
        part(
          ball,
          skin,
          phone ? 0.077 * d : ex,
          ty,
          tz - 0.01,
          0.08,
          0.087,
          0.108,
        );
    }
    if (mode === "wait" || seated)
      part(box, 0x18202b, 0, h + 0.405, -0.34, 0.105, 0.184, 0.019, 0.31);
    if (work) {
      part(rod, 0xe4ecf3, 0, h + 0.49, -0.04, 0.18, 0.054, 0.144);
      const accent =
        role === "screen" ? 0x192538 : role === "barista" ? 0xcda676 : 0xd7474a;
      part(box, accent, 0, h + 0.401, -0.137, 0.046, 0.18, 0.019);
      part(box, 0xe2f2ff, -0.103, h + 0.367, -0.122, 0.094, 0.047, 0.012);
      part(box, 0x2f6492, -0.103, h + 0.361, -0.132, 0.078, 0.01, 0.009);
      if (role === "screen" || role === "gate") {
        part(rod, 0x142341, 0, h + 0.815, -0.038, 0.24, 0.087, 0.244);
        part(ball, 0x101b2b, 0, h + 0.784, -0.131, 0.207, 0.018, 0.175);
        part(box, 0xf1cc66, 0, h + 0.818, -0.15, 0.036, 0.026, 0.012);
        for (let d of [-1, 1])
          part(
            box,
            0xdbba78,
            d * 0.166,
            h + 0.492,
            -0.016,
            0.092,
            0.012,
            0.095,
          );
      }
      if (role === "barista" || role === "retail")
        part(box, 0x182b30, 0, h + 0.13, -0.123, 0.29, 0.28, 0.026);
    } else if (!seated && i % 3 !== 1 && r < 25)
      suitcase(cases[i % cases.length], 0.345, 0.08, true);
  }
  function checkpoint(station, progress) {
    // The physical scanner and its belt are part of the terminal. The tray
    // rides just above its rollers; it disappears inside the X-ray housing.
    if (progress == null) return;
    const travel = T.MathUtils.smoothstep(progress, 0.69, 0.95);
    base(station.x + 2.09, 0.98, station.y + 1.85 - 4.26 * travel, 0);
    part(box, 0x3274b3, 0, 0.02, 0, 1.12, 0.04, 0.76);
    for (const s of [-1, 1]) {
      part(box, 0x3376c2, s * 0.54, 0.1, 0, 0.044, 0.16, 0.76);
      part(box, 0x2967a8, 0, 0.1, s * 0.355, 1.06, 0.16, 0.044);
      part(box, 0x7fcaff, 0, 0.18, s * 0.355, 1.08, 0.014, 0.044);
    }
    const put = (start) =>
      0.32 * (1 - T.MathUtils.smoothstep(progress, start, start + 0.11));
    if (progress > 0.34) {
      const h = put(0.34);
      part(box, 0xba6742, -0.22, h + 0.154, 0, 0.43, 0.202, 0.498);
      part(box, 0xdb9253, -0.22, h + 0.262, 0, 0.387, 0.036, 0.315);
      part(box, 0x563d32, -0.22, h + 0.282, 0.094, 0.331, 0.015, 0.021);
    }
    if (progress > 0.43) {
      const h = put(0.43);
      part(box, 0xc7cdd3, 0.23, h + 0.074, -0.11, 0.395, 0.045, 0.272);
      part(box, 0x94a5b1, 0.23, h + 0.1, -0.11, 0.046, 0.009, 0.046);
    }
    if (progress > 0.52) {
      const h = put(0.52);
      part(box, 0x15233a, 0.23, h + 0.071, 0.15, 0.207, 0.033, 0.113);
      part(box, 0x50bcff, 0.23, h + 0.09, 0.15, 0.167, 0.009, 0.093);
    }
  }
  const all = [ball, rod, box, shade];
  let path, station, localPeople;
  return function update(f, cam, t, step, crowd, service) {
    for (const m of all) m.count = 0;
    const floor = population[f];
    if (path !== step || !localPeople) {
      station = nearestStation(floor.stations, step);
      const next = floor.people.filter(
        (s) => s.role !== "guest" || !onRoute(s.x, s.y, step.path_xy),
      );
      if (station?.t === "check") {
        // A roving attendant stands beside the active kiosk or counter.
        // Keep clear of the lane and face the passenger.
        const a = station.a,
          u = station.n === "自助值机" ? 0.91 : 1.09,
          v = station.n === "自助值机" ? 0.49 : 0.83;
        next.push({
          role: "guide",
          mode: "work",
          id: 73,
          x: station.x + u * Math.cos(a) - v * Math.sin(a),
          y: station.y + u * Math.sin(a) + v * Math.cos(a),
          a: Math.PI - a - 0.44,
          station,
        });
      }
      localPeople = next;
      path = step;
    }
    const busy = crowd === "busy",
      hidden = crowd === "off",
      visitors = [];
    for (const s of localPeople) {
      const guest = s.role === "guest";
      if (guest && (hidden || (!busy && s.id % 3 === 2))) continue;
      const d = Math.hypot(cam.x - s.x, cam.z - s.y);
      if (d > 46 || (d > 30 && s.id % 2) || d < (guest ? 1.4 : 0.62)) continue;
      visitors.push({ s, d, rank: station && s.station === station ? 0 : d });
    }
    if (!hidden)
      for (const lane of floor.routes) {
        const { id, x, z, dx, dz, length, phase } = lane;
        if (!busy && id % 2) continue;
        const speed = 1.09 + (id % 5) * 0.071;
        const p = ((t * speed) / length + phase + id * 0.618033) % 2;
        const v = 1 - Math.abs(1 - p);
        const X = x + v * dx,
          Y = z + v * dz;
        const d = Math.hypot(cam.x - X, cam.z - Y);
        if (d > 60 || d < 1.48 || onRoute(X, Y, step.path_xy)) continue;
        visitors.push({
          id,
          X,
          Y,
          d,
          rank: d,
          a: lane.a + (p > 1 ? Math.PI : 0),
          cycle: t * speed * 4.16 + id * 2,
        });
      }
    // Keep the most relevant figures in a bounded draw budget. Prevent moving
    // luggage from intersecting the camera, a queue, or another passer-by.
    visitors.sort((a, b) => a.rank - b.rank);
    let guests = 0,
      staff = 0;
    const occupied = [];
    for (const item of visitors) {
      if (guests + staff >= (busy ? 105 : 67)) break;
      const { s, d } = item,
        x = s ? s.x : item.X,
        z = s ? s.y : item.Y;
      if (
        (!s || s.role === "guest") &&
        occupied.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < 0.84)
      )
        continue;
      occupied.push({ x, z });
      onPerson?.(x, z, s?.role ?? "guest", !!s);
      if (s)
        person(
          s,
          t,
          d,
          station &&
            s.station === station &&
            (s.role === "guide" || (s.role === "screen" && s.y > station.y))
            ? service
            : undefined,
        );
      else human(item.id, x, z, item.a, item.cycle);
      if (s && s.role !== "guest") staff++;
      else guests++;
    }
    if (station?.t === "sec") checkpoint(station, service);
    for (const m of all) {
      if (!m.count) continue;
      for (const attr of [m.instanceMatrix, m.instanceColor]) {
        if (!attr) continue;
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, m.count * attr.itemSize);
        attr.needsUpdate = true;
      }
    }
    return { guests, staff };
  };
}
