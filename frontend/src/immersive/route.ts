import * as T from "three";

export type WalkStep = {
  floor: number;
  path_xy: number[][];
  yaw: number;
  name: string;
  kind: string;
  to_floor?: number | null;
  exit_xy?: number[] | null;
};

export const angle = (v: number) => Math.atan2(Math.sin(v), Math.cos(v));
const smooth = T.MathUtils.smoothstep;

// The route and camera share the same arc-length parameter. Only the view
// direction anticipates a bend. The eye stays on the solver's walkable path.
export function route(step: WalkStep) {
  const points = step.path_xy;
  if (
    !points.length ||
    !Number.isFinite(step.yaw) ||
    points.some(([x, z]) => !Number.isFinite(x) || !Number.isFinite(z))
  ) {
    throw Error("Invalid route");
  }
  const segments = [];
  let length = 0;
  const xyz: number[] = [],
    uv: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const [x, z] = points[i - 1];
    const [u, v] = points[i];
    const len = Math.hypot(u - x, v - z);
    if (len < 0.001) continue;
    const dx = (u - x) / len,
      dz = (v - z) / len;
    segments.push({ x, z, dx, dz, from: length, to: length + len });
    // A geometry ribbon with signed width and route distance as UVs, so
    // chevrons stay fixed to the actual floor as the viewpoint moves.
    for (const [s, r] of [
      [0, -1],
      [0, 1],
      [len, -1],
      [0, 1],
      [len, 1],
      [len, -1],
    ]) {
      xyz.push(x + s * dx - r * 0.35 * dz, 0.052, z + s * dz + r * 0.35 * dx);
      uv.push(r, s + length);
    }
    length += len;
  }
  const path = segments;
  const last = points[points.length - 1];
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("position", new T.Float32BufferAttribute(xyz, 3));
  geometry.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));

  function sample(s: number) {
    if (!length || s >= length) return last;
    const line = path.find((p) => s < p.to)!;
    const offset = Math.max(0, s - line.from);
    return [line.x + line.dx * offset, line.z + line.dz * offset];
  }
  const targetPitch: Record<string, number> = {
    gate: 0.22,
    shop: 0.23,
    lift: 0.085,
    sec: 0.07,
    check: -0.055,
  };
  return {
    length,
    geometry,
    pose(progress: number) {
      const s = length * T.MathUtils.clamp(progress || 0, 0, 1),
        remaining = length - s;
      const [x, z] = sample(s);
      const [ax, az] = sample(s - 1.25);
      const [bx, bz] = sample(s + 3.1);
      const direction = Math.atan2(bx - ax, az - bz);
      const align = 1 - smooth(remaining, 0.12, 4.3);
      const yaw = direction + angle(step.yaw - direction) * align;
      const pitch = T.MathUtils.lerp(
        -0.12,
        targetPitch[step.kind] ?? -0.055,
        align,
      );
      return { x, z, yaw, pitch, s, align };
    },
  };
}

export function guide(scene: T.Object3D) {
  const material = new T.ShaderMaterial({
    side: T.DoubleSide,
    transparent: true,
    depthWrite: false,
    forceSinglePass: true,
    uniforms: { travelled: { value: 0 } },
    vertexShader: `
      varying vec2 lane;
      void main() {
        lane=uv;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec2 lane;
      uniform float travelled;
      void main(){
        float ahead=lane.y-travelled;
        if(ahead<0.) discard;
        float crossTrack=abs(lane.x);
        float phase=mod(lane.y+.42*crossTrack,3.1);
        float arrow=(1.-smoothstep(.15,.26,abs(phase-1.2)));
        float bar=.24+arrow*.57;
        float a=max(fwidth(crossTrack),.012);
        float weight=1.-smoothstep(bar-.08-a,bar-.08+a,crossTrack);
        float edge=1.-smoothstep(bar-a,bar+a,crossTrack);
        float alpha=(.77*edge+.23*weight)*(1.-smoothstep(24.,68.,ahead));
        vec3 color=mix(vec3(.032,.055,.11),vec3(1.,.61,.036),weight);
        gl_FragColor=vec4(color,alpha);
        #include <colorspace_fragment>
      }`,
  });
  const ribbon = new T.Mesh(new T.BufferGeometry(), material);
  ribbon.renderOrder = 4;
  scene.add(ribbon);
  return {
    set(shape: ReturnType<typeof route>) {
      ribbon.geometry.dispose();
      ribbon.geometry = shape.geometry;
      ribbon.visible = shape.length > 0;
    },
    advance(s: number) {
      material.uniforms.travelled.value = s;
    },
  };
}
