// Adapted from RBCC 4770b7d, frontend/src/walk/optics.js.
// The T2 atlas and geometry use the model's local (east, up, south) axes.
// Work in linear light throughout, including the planar reflection render.
const common = `
uniform float day,clock,pulse,deck;
uniform vec3 sky;
uniform sampler2D ao;
float hash(vec2 p){
 vec3 a=fract(p.xyx*vec3(.1031,.1030,.0973));a+=dot(a,a.yzx+33.33);return fract((a.x+a.y)*a.z);
}
float shade(vec2 p){return texture2D(ao,vec2((p.x+550.)*3.6/4096.,1.-(p.y+370.)*3.6/4096.)).r;}
// Soft highlight rolloff keeps blue/white signs and polished stone in gamut.
vec3 shoulder(vec3 c){
 vec3 hot=max(c-.68,vec3(0.));
 return min(c,vec3(.68))+.32*hot/(hot+.32);
}
float hall(vec2 p){
 return float(deck==3.)*smoothstep(12.,23.,p.y)*(1.-smoothstep(230.,243.,abs(p.x)))*(1.-smoothstep(167.,182.,p.y));
}
// Project sunlight through the curtain wall at the departures kerb and
// the east-facing faces of the two piers. No extra shadow-map pass.
const vec3 sunRay=vec3(1.10,1.,.83);
float daylight(vec3 q,float footprint){
 vec2 pane=vec2(0.);
 float height=8.;
 float wall=0.;
 if(deck==3.){
  float reach=(167.-q.z)/sunRay.z;
  pane=vec2(q.x+reach*sunRay.x+153.,q.y+reach);
  height=21.5;
  wall=(1.-smoothstep(232.,238.,abs(pane.x-153.)))*step(0.,reach);
 }else if(deck==2.){
  float reach=(-224.-q.x)/sunRay.x;
  pane=vec2(q.z+reach*sunRay.z+95.,q.y+reach);
  wall=(1.-smoothstep(23.,30.,abs(pane.x-5.)))*step(0.,reach);
 }else if(deck==4.){
  vec2 facade=vec2(1.,.543);
  float reach=(252.25-dot(q.xz,facade))/dot(sunRay.xz,facade);
  pane=vec2((q.z+reach*sunRay.z+157.)*1.138,q.y+reach);
  wall=(1.-smoothstep(32.,38.,abs(pane.x)))*step(0.,reach);
 }
 if(wall==0.) return 0.;
 float blur=min(.62,.052+.007*max(0.,pane.y)+.32*footprint);
 vec2 edges=abs(fract(pane/vec2(4.2,4.)+.5)-.5)*vec2(4.2,4.);
 float frame=smoothstep(.09-blur,.09+blur,edges.x)*smoothstep(.062-blur,.062+blur,edges.y);
 return day*wall*(1.-smoothstep(height-.6,height+.35,pane.y))*(.15+.85*frame);
}
vec3 lighting(vec2 p){
 float lobby=hall(p);
 vec2 r=vec2(sin(p.x*.45),cos(p.y*.524));
 float pool=max(0.,1.-.49*dot(r,r));
 float lamps=pool*pool;
 vec3 wash=mix(vec3(.56,.68,.82),vec3(.92,.85,.78),.39+.22*cos(p.x*.18));
 wash+=vec3(.18,.14,.088)*lamps+.032*sin(p.x*.145+p.y*.04);
 wash+=vec3(.02,.075,.15)*lobby*smoothstep(119.,164.,p.y);
 return wash*(.62+day*.53);
}
`;
export const solidVert = `
attribute float shadeId;uniform vec4 palette[48];varying vec4 col; varying vec3 P,N;varying vec2 V;
uniform float clock,pulse;
void main(){
 V=uv;col=palette[int(shadeId)];
 P=position;N=normal;
 if(col.w>6.5) P.y+=pulse*.88*sin(clock*.9+P.x*.21+P.z*.18);
 gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);
}`;
export const solidFrag =
  common +
  `
varying vec4 col;varying vec3 P,N;varying vec2 V;
uniform sampler2D atlas;
void main(){
 vec3 q=P-cameraPosition;float d=max(.001,length(q));
 vec3 view=-q/d;vec3 n=normalize(N)*(gl_FrontFacing?1.:-1.);
 float t=col.w;vec3 al=col.rgb;vec3 c=al;float alpha=1.;
 float rim=1.-max(0.,dot(view,n));float fresnel=rim*rim*rim*rim;
 vec3 r=reflect(-view,n);vec2 p=P.xz;
 vec3 span=fwidth(P);
 float footprint=max(span.y,max(span.x,span.z));
 if(t<.5||abs(t-2.)<.4||abs(t-3.)<.4||abs(t-4.)<.4){
  bool metal=abs(t-2.)<.45;
  bool roof=abs(t-4.)<.45;
  if(t>2.5&&t<3.5){
   vec2 wood=vec2(P.x+P.z,P.y+abs(n.y)*P.z);
   float grain=sin(wood.y*101.+1.8*sin(wood.x*1.64)+.74*sin(wood.x*4.3));
   al*=.98+.046*grain*(1.-smoothstep(.008,.045,footprint))+.045*sin(wood.y*16.+sin(wood.x*.7));
  }
  if(roof){
   float ribDist=abs(fract(P.z*3.)-.5);
   float aa=clamp(1.5*span.z,.005,.41);
   float rib=(1.-smoothstep(.022-aa,.022+aa,ribDist))*(1.-smoothstep(.065,.25,span.z));
   al*=(1.-.36*rib)*(.90+.10*cos(P.z*1.0472));
  }
  vec3 L=lighting(p);
  float contact=mix(shade(p),1.,smoothstep(.0,1.58,P.y));
  float sun=max(0.,dot(n,normalize(sunRay)));
  vec3 hemi=mix(vec3(.47,.49,.52),vec3(1.05,1.05,1.04),.5+.5*n.y);
  hemi+=.20*sun+.17*smoothstep(6.,25.,P.y);
  vec3 direct=daylight(P,footprint)*sun*vec3(.8,.64,.42);
  float trim=abs(mod(p.x+17.5,35.)-17.5);
  float desks=hall(p)*smoothstep(61.,65.,p.y)*(1.-smoothstep(126.,131.,p.y))*(1.-smoothstep(5.,7.,trim));
  L+=vec3(.78,.53,.3)*desks*exp(-.18*abs(P.y-4.1));
  vec3 ambient=al*L*hemi;
  if(roof) ambient+=vec3(.017,.025,.046)+al*vec3(.048,.047,.053);
  // Broad studio-like skylight reflection on brushed metal, with a
  // narrower reflection of the window bays at grazing angles.
  float band=1.-smoothstep(.02,.36,abs(r.y-.14));
  float bay=smoothstep(-.76,-.33,sin(20.*r.x+17.*r.z+P.x*.21));
  vec3 env=mix(vec3(.046,.074,.14),vec3(.43,.62,.87),smoothstep(-.52,.54,r.y));
  env+=band*vec3(.62,.78,1.)*(.28+.72*bay);
  env+=vec3(1.,.89,.70)*pow(max(0.,dot(r,normalize(sunRay))),32.)*.84;
  vec3 diffuse=ambient+al*direct;
  c=diffuse+env*(.011+.104*fresnel);
  if(metal) c=mix(diffuse,env*(al+.05),.48+.43*fresnel);
  c=shoulder(c*contact);
 }else if(abs(t-1.)<.45){
  c=texture2D(atlas,V).rgb*1.21+vec3(.002,.003,.004);
 }else if(t>6.5){
  c=al*(pulse>0.?2.7:.085);
 }else if(t>5.5){
  // A broad blue tint leaves the apron legible through both faces of a pane.
  float reflectedLight=pow(max(0.,cos(r.y*24.)),44.)*(1.-smoothstep(.05,.38,footprint));
  c=mix(vec3(.052,.15,.255),vec3(.23,.45,.72),smoothstep(-.42,.63,r.y));
  c+=reflectedLight*vec3(.32,.38,.43);
  alpha=.056+.38*fresnel+reflectedLight*.045;
 }else{c=al*1.95;}
 float haze=1.-exp(-.0026*max(d-12.,0.));
 gl_FragColor=vec4(mix(c,sky,haze),alpha);
 #include <colorspace_fragment>
}`;

export const floorShaders = {
  vertexShader: `uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 P;
 void main(){P=(modelMatrix*vec4(position,1.)).xyz;vUv=textureMatrix*vec4(position,1.);gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);}`,
  fragmentShader:
    common +
    `
 uniform sampler2D tDiffuse;varying vec4 vUv;varying vec3 P;
 void main(){
 vec2 p=P.xz;vec3 view=cameraPosition-P;float d=length(view);
 vec2 surface=fwidth(p);
 float footprint=max(surface.x,surface.y);
 vec2 st=p/1.2;
 vec2 edge=abs(fract(st+.5)-.5);
 vec2 aa=max(vec2(.0001),surface/2.4);
 // Integrate a 6 mm grout line over the pixel footprint instead of
 // sampling subpixel seams in the distance.
 vec2 joint=clamp((.0025+aa-edge)/(2.*aa),vec2(0.),min(vec2(1.),.0025/aa));
 float seam=max(joint.x,joint.y);
 float tile=hash(floor(st))-.5;
 float fade=1.-smoothstep(5.,38.,d);
 float trim=abs(mod(p.x+17.5,35.)-17.5);
 float width=clamp(surface.x*.5,.001,.26);
 float inlay=(1.-smoothstep(.096-width,.096+width,abs(trim-14.5)))*min(1.,.096/width);
 float brass=(1.-smoothstep(.023-width,.023+width,abs(trim-14.25)))*min(1.,.023/width);
 vec3 base=mix(vec3(.26,.285,.325),vec3(.031,.055,.097),inlay);
 base=mix(base,vec3(.43,.315,.156),brass);
 float cloud=sin(p.x*3.4+p.y*2.1+sin(6.*p.y));
 base*=1.+fade*(tile*.076+cloud*.012);
 vec2 uv=vUv.xy/vUv.w;
 // Fixed world-space tiles, no per-pixel UV jitter. A five-tap rough
 // reflection filter broadens the highlights towards the horizon.
 vec2 z=vec2(1.12,.94)/vec2(textureSize(tDiffuse,0))*(1.42-.53*fade);
 vec3 ref=texture2D(tDiffuse,uv).rgb*.28;
 ref+=.18*(texture2D(tDiffuse,uv+z).rgb+texture2D(tDiffuse,uv-z).rgb+
            texture2D(tDiffuse,uv+z*vec2(1.,-1.)).rgb+texture2D(tDiffuse,uv-z*vec2(1.,-1.)).rgb);
 float ao1=shade(p);
 float fv=1.-clamp(view.y/d,.0,1.);
 float gloss=.106+.265*fv*fv*fv;
 float sun=daylight(P,footprint);
 vec3 diffuse=base*(lighting(p)+sun*vec3(.68,.52,.31));
 vec3 outp=diffuse*ao1*ao1*(1.-gloss*.62)+shoulder(ref)*gloss*(.38+.62*ao1);
 outp*=1.-.31*seam;
 gl_FragColor=vec4(mix(shoulder(outp),sky,1.-exp(-.0032*max(d-14.,0.))),1.);
 #include <colorspace_fragment>
 }`,
};
export const skyShaders = {
  vertexShader: `varying vec3 r;void main(){r=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader:
    common +
    `varying vec3 r;
 void main(){
 vec3 v=normalize(r);
 float t=sqrt(clamp(v.y*2.25,0.,1.));
 vec3 b=mix(vec3(.80,.925,1.08),vec3(.086,.411,.905),t);
 float sun=pow(max(0.,dot(v,normalize(sunRay))),12.);
 b+=vec3(.56,.41,.23)*sun;
 b=mix(b,vec3(.245,.327,.418),1.-smoothstep(-.035,.0,v.y));
 gl_FragColor=vec4(b,1.);
 #include <colorspace_fragment>
 }`,
};
