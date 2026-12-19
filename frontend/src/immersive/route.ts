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
      xyz.push(x + s * dx - r * 0.76 * dz, 0.052, z + s * dz + r * 0.76 * dx);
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
    uniforms: { travelled: { value: 0 }, reach: { value: 0 } },
    vertexShader: `
      varying vec2 lane;
      void main() {
        lane=uv;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec2 lane;
      uniform float travelled, reach;
      void main(){
        float ahead=lane.y-travelled;
        if(ahead<0.) discard;
        float crossTrack=abs(lane.x);
        // Soft light spill, crisp rails and projected arrows share true metres.
        float w=max(.006,fwidth(crossTrack));
        float line=1.-smoothstep(.58-w,.58+w,crossTrack);
        float rail=1.-smoothstep(.018,.028+w,abs(crossTrack-.57));
        float glow=exp(-8.*abs(crossTrack-.56));
        float cycle=lane.y+crossTrack*1.11;
        float phase=abs(mod(cycle+.3,2.9)-1.45);
        float a=min(.32,max(fwidth(cycle),.006));
        float mark=(1.-smoothstep(.145-a,.155+a,phase))*
          (1.-smoothstep(.39-w,.39+w,crossTrack))*(1.-smoothstep(13.,32.,ahead));
        float alpha=clamp(.81*line+.36*glow+.75*rail+.4*mark,0.,1.)*(1.-smoothstep(30.,70.,ahead));
        // The projected light feathers out in a chevron at each waypoint.
        float tip=reach-lane.y-.52*crossTrack;
        alpha*=smoothstep(0.,.55,tip);
        vec3 color=mix(vec3(.001,.145,.34),vec3(.003,.47,.57),crossTrack);
        color=mix(color,vec3(.09,1.,.93),clamp(rail+.42*glow,0.,1.));
        color=mix(color,vec3(.97,1.,1.),mark);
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
      material.uniforms.reach.value = shape.length;
      ribbon.visible = shape.length > 0;
    },
    advance(s: number) {
      material.uniforms.travelled.value = s;
    },
  };
}
