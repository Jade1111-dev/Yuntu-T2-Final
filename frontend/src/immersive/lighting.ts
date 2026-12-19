// Material shaders from RBCC 4770b7d, frontend/src/walk/optics.js.
// The shader uses the original model’s local coordinates and display atlas.
const common = `
uniform float day,clock,pulse,deck;
uniform vec3 sky;
uniform sampler2D ao;
float hash(vec2 p){
 vec3 a=fract(p.xyx*vec3(.1031,.1030,.0973));a+=dot(a,a.yzx+33.33);return fract((a.x+a.y)*a.z);
}
float shade(vec2 p){return texture2D(ao,vec2((p.x+550.)*3.6/4096.,1.-(p.y+370.)*3.6/4096.)).r;}
float hall(vec2 p){return float(deck==3.)*smoothstep(12.,23.,p.y)*(1.-smoothstep(230.,243.,abs(p.x)))*(1.-smoothstep(167.,182.,p.y));}
float pool(vec2 p){
 vec2 r=vec2(sin(p.x*.45),cos(p.y*.524));return pow(max(0.,1.-.53*dot(r,r)),2.);
}
vec3 lighting(vec2 p){
 float k=hall(p);
 float side=smoothstep(127.,165.,p.y)*k;
 vec3 panels=vec3(.24,.20,.16)*pool(p)+.095*sin(p.x*.145+p.y*.04);
 vec3 base=mix(vec3(.56,.69,.88),vec3(.99,.882,.69),.52+.31*cos(p.x*.18));
 base+=vec3(-.18,.12,.39)*side;
 return (base+panels)*(.85+day*.45)+day*side*vec3(.65,.69,.75);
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
 vec3 q=P-cameraPosition;float d=length(q);vec3 view=-q/d;vec3 n=normalize(N)*(gl_FrontFacing?1.:-1.);
 float t=col.w;vec3 al=col.rgb;vec3 c=al;float alpha=1.;
 float up=n.y;
 float f=pow(1.-max(0.,dot(view,n)),4.);
 vec3 r=reflect(-view,n);vec2 p=P.xz;
 float hz=hall(p);
 if(t<.5||abs(t-2.)<.4||abs(t-3.)<.4||abs(t-4.)<.4){
  if(t>2.5&&t<3.5){
   vec2 uv=vec2(P.x+P.z,P.y);al*=.92+.055*sin(uv.y*218.+2.5*sin(uv.x*3.4))+.11*hash(floor(uv*vec2(8.,147.)));
  }
  if(t>3.5){
   float rib=smoothstep(.015,.025,abs(fract(P.z*3.)-.5));
   al*=.73+.27*rib;
   al*=.82+.17*cos(P.z*1.047);
  }
  vec3 L=lighting(p);
  float contact=mix(shade(p),1.,smoothstep(0.,1.58,P.y));
  float hemi=.53+.28*up+.22*max(dot(n,normalize(vec3(.7,1.,.4))),0.)+.075*n.z;
  hemi+=.28*smoothstep(6.,25.,P.y);
  vec3 cool=vec3(.21,.32,.53);
  vec3 spec=mix(cool,vec3(.94,.83,.71),.62+.4*sin(r.x*6.))*(.32+.31*r.y);
  float win=pow(max(0.,1.-abs(r.y-.12)),10.);
  spec+=win*(.25+.74*smoothstep(-.55,-.48,sin(33.*r.x+12.*r.z+P.x*.2)))*vec3(.6,.76,1.);
  spec+=pow(max(0.,dot(r,normalize(vec3(.47,.83,-.2)))),42.)*1.2;
  c=al*L*hemi*contact+spec*(.017+.13*f)*contact;
  if(abs(t-2.)<.45)c=mix(c,spec*al*(.6+f),.59);
  c+=vec3(.1,.24,.45)*smoothstep(145.,167.,p.y)*hz*al;
  float weight=exp(-.12*abs(P.y-4.1))*float(hz>.1&&p.y<128.&&p.y>62.&&abs(mod(p.x+17.5,35.)-17.5)<6.);
  c+=al*vec3(.61,.49,.33)*weight;
 }else if(abs(t-1.)<.45){
   c=texture2D(atlas,V).rgb*1.28+vec3(.002,.003,.004);
 }else if(t>6.5){
   c=al*(pulse>0.?2.7:.085);
 }else if(t>5.5){
   vec2 uv=vec2(P.x+P.z,P.y);
   vec2 row=uv*vec2(85.,4.5);
   row.y+=clock*(2.+6.*hash(vec2(floor(row.x),1.)));
   float rain=(step(.977,hash(floor(row)))*smoothstep(.95,.18,fract(row.y))+.19*step(.96,hash(floor(uv*vec2(174.,174.)))))*(1.-day);
   c=vec3(.12,.23,.42)+vec3(.65,.73,.98)*pow(max(0.,cos(r.y*36.)),76.)+rain*.29;
   alpha=.105+.34*f+.28*rain;
 }else{c=al*(t>4.5?3.4:1.);}
 float haze=1.-exp(-.0038*max(d-7.,0.));c=mix(c,sky,haze);
 gl_FragColor=vec4(c,alpha);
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
 float noise=hash(floor(p*157.));
 vec2 u=fract(p/1.2);u=min(u,1.-u);
 float edge=min(u.x,u.y);
 float tile=hash(floor(p/1.2));
 vec2 c=vUv.xy/vUv.w;
 float fade=1.-smoothstep(7.,56.,d);
 c+=vec2((noise-.5)*.001,(tile-.5)*.002+(noise-.5)*.0025);
 vec2 z=vec2(.0007,.0015+fade*.001);
 vec3 ref=texture2D(tDiffuse,c).rgb*.38;
 ref+=.155*(texture2D(tDiffuse,c+z).rgb+texture2D(tDiffuse,c-z).rgb+texture2D(tDiffuse,c+z*vec2(1.,-1.)).rgb+texture2D(tDiffuse,c-z*vec2(1.,-1.)).rgb);
 float trim=abs(mod(p.x+17.5,35.)-17.5);
 float line=1.-smoothstep(.08,.11,abs(trim-14.5));
 line=max(line,1.-smoothstep(.02,.04,abs(trim-14.25)));
 vec3 base=mix(vec3(.247,.249,.257),vec3(.052,.068,.095),line);
 base*=.89+tile*.125+fade*(noise-.5)*.28;
 base*=1.-.42*fade*(1.-smoothstep(.001,.009+fwidth(edge)*.3,edge));
 float ao1=shade(p);
 float fv=pow(1.-abs(normalize(view).y),3.);
 vec3 diffuse=base*lighting(p)*(.84+.42*day);
 vec3 outp=diffuse*ao1*ao1+ref*(.178+.27*fv)*(.56+.44*ao1);
 float glow=exp(-dot((p-vec2(0.,36.))/vec2(23.,12.),(p-vec2(0.,36.))/vec2(23.,12.)));
 outp+=vec3(.0,.13,.29)*glow*pulse*hall(p);
 gl_FragColor=vec4(mix(outp,sky,1.-exp(-.0045*max(d-14.,0.))),1.);
 #include <colorspace_fragment>
 }`,
};
export const skyShaders = {
  vertexShader: `varying vec3 r;void main(){r=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader:
    common +
    `varying vec3 r;
 void main(){vec3 v=normalize(r);float t=clamp(v.y*3.,0.,1.);
 vec3 b=mix(vec3(.074,.167,.32),vec3(.003,.011,.045),sqrt(t));
 b=mix(b,mix(vec3(2.,2.,1.8),vec3(.27,.63,1.24),sqrt(t)),day);
 vec2 u=v.xz/max(.006,-v.y);
 if(v.y<0.){
  b=mix(vec3(.007,.017,.044),vec3(.31,.4,.49),day)+.025*hash(floor(u*120.));
  float w=fract(u.x*.19);float h=fract(u.y*.18);
  b+=step(.981,w)*smoothstep(.79,.97,h)*vec3(.93,.61,.23);
 }
 if(abs(v.y)<.063){
  vec2 id=vec2(atan(v.x,v.z)*340.,v.y*400.);
  b+=step(.86,hash(floor(id)))*smoothstep(.34,.0,length(fract(id)-.5))*mix(vec3(2.1,1.3,.56),vec3(.65,1.4,2.),hash(floor(id)*3.))*(1.-day);
 }
 gl_FragColor=vec4(b,1.);
 #include <colorspace_fragment>
 }`,
};
