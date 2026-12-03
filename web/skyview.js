/* Flybit Composer - the flight preview as a night scene (WebGL2).
   A real camera standing where the audience stands: starry sky, far skyline,
   a field with a grid and the launch pad, drones as glowing lights that also
   light the ground under them. Only draws what was exported: no movement is
   invented here.

   Far away a drone is its light. Near the camera it is the aircraft itself: a
   250 g class quadcopter (body, battery, four arms, motors, turning propellers,
   legs, the show lamp under its belly), lit by its own lamp, leaning into its
   acceleration the way a real one does. Which drones are drawn as aircraft is
   decided every frame from their size on screen (level of detail); all of them
   go to the GPU in one instanced draw call per detail level.

   Quality (low, medium, high, ultra) sets the resolution, the anti-aliasing
   (4x MSAA into an off-screen buffer), the bloom of the lamps and how many
   aircraft are drawn. "auto" picks a level from the GPU's name and steps down
   if the picture runs slower than 28 frames a second.

   The camera orbits the show, stands in the audience, or flies freely
   ("fly": W A S D, Q and E, Shift, drag to look, wheel to move). */
"use strict";

const SKY = (() => {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
  if (!gl) return { ok: false };

  const VS_FULL = `#version 300 es
layout(location=0) in vec2 aCorner;
out vec2 vNdc;
void main(){ vNdc=aCorner; gl_Position=vec4(aCorner,0.,1.); }`;

  const FS_SKY = `#version 300 es
precision highp float;
in vec2 vNdc; out vec4 o;
uniform vec3 uEye,uR,uU,uF;
uniform vec2 uTan;
uniform float uTime;
uniform vec4 uPad;
uniform vec4 uFence;
uniform vec3 uGlowPos;
uniform vec3 uGlowCol;
uniform sampler2D uPhoto,uMap;
uniform vec3 uVenue;        // photo of the site: on, how much night, guides
uniform vec3 uPR,uPU,uPF;   // the camera that took the photo
uniform vec2 uPTan;
uniform vec4 uMapRect;      // map of the site on the ground: centre, width, depth (m)
uniform vec3 uMapRot;       // cos, sin, strength
uniform vec3 uAud;          // where the audience stands, on
float h1(float n){return fract(sin(n*12.9898)*43758.5453);}
float h2(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float h3(vec3 p){return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*noise(p);p*=2.03;a*=.5;}return s;}
vec3 skyBase(vec3 d){
  float e=max(d.z,0.);
  vec3 c=mix(vec3(.034,.052,.105),vec3(.004,.007,.02),1.-exp(-e*4.2));
  float toward=max(0.,d.x/max(length(d.xy),1e-4));
  c+=vec3(.19,.10,.04)*exp(-e*11.)*(.22+.78*toward*toward);     // the glow of a town behind the show
  return c;
}
vec3 stars(vec3 d){
  vec3 p=d*260.,i=floor(p),f=p-i;
  float h=h3(i);
  if(h<.968) return vec3(0.);
  vec3 sp=vec3(h3(i+11.),h3(i+23.),h3(i+37.))*.6+.2;
  float s=smoothstep(.30,.0,length(f-sp));
  float mag=pow(h3(i+5.),5.)*1.25+.14;
  float tw=.78+.22*sin(uTime*(1.2+h3(i+3.)*5.)+h*90.);
  return mix(vec3(.75,.85,1.),vec3(1.,.88,.72),h3(i+7.))*s*s*mag*tw;
}
void main(){
  vec3 d=normalize(uF+uR*vNdc.x*uTan.x+uU*vNdc.y*uTan.y);
  vec3 col;
  // the photo is fixed to the world: every direction of view finds its own spot in it
  float pz=dot(d,uPF);
  vec2 pq=vec2(dot(d,uPR),dot(d,uPU))/max(pz,1e-3)/uPTan;
  vec2 puv=vec2(.5+.5*pq.x,.5-.5*pq.y);
  vec3 ph=texture(uPhoto,puv).rgb;
  if(uVenue.x>.5){
    // the real site, photographed from where the audience stands, turned into night
    float pl=dot(ph,vec3(.299,.587,.114));
    col=mix(ph,mix(ph,vec3(pl)*vec3(.55,.72,1.12),.7)*.22,uVenue.y);
    col*=1.-.55*smoothstep(1.,2.6,abs(pq.x));                       // beside the photo the site continues, dimmer
    if(d.z>0.) col+=stars(d)*smoothstep(0.,.35,-puv.y)*uVenue.y;    // above the photo the sky goes on
    if(pz<=.02) col=vec3(.008,.011,.02);
    if(d.z<0.){
      float t=-uEye.z/min(d.z,-1e-5);
      vec3 P=uEye+d*t;
      vec2 gd=P.xy-uGlowPos.xy;
      col+=uGlowCol*exp(-dot(gd,gd)/(uGlowPos.z*uGlowPos.z))*.8*exp(-t/2500.);
      if(uVenue.z>.5){             // guides for lining the photo up: 10 m grid, launch pad, flight area
        vec2 gp=P.xy/10.,gw=fwidth(gp);
        vec2 gl2=abs(fract(gp-.5)-.5)/max(gw,vec2(1e-5));
        col+=vec3(.2,.55,.9)*(1.-min(min(gl2.x,gl2.y),1.))*.4*exp(-t/700.)/(1.+max(gw.x,gw.y)*7.);
        vec2 q=max(uPad.xy-P.xy,P.xy-uPad.zw);
        float dp=max(q.x,q.y),fw=fwidth(dp)+1e-4;
        col+=vec3(1.,.7,.2)*(1.-smoothstep(0.,fw*1.5+.1,abs(dp)));
        if(uFence.z>uFence.x){
          vec2 fq=max(uFence.xy-P.xy,P.xy-uFence.zw);
          float fd=max(fq.x,fq.y),ffw=fwidth(fd)+1e-4;
          col+=vec3(.9,.45,.1)*(1.-smoothstep(0.,ffw*1.5+.12,abs(fd)))*step(.5,fract((abs(fq.x)>abs(fq.y)?P.x:P.y)/6.));
        }
      }
    }
  }else if(d.z>0.){
    col=skyBase(d);
    float cl=smoothstep(.48,.86,fbm(d.xy/(d.z+.22)*1.5+uTime*.003));
    col+=vec3(.045,.05,.065)*cl+vec3(.05,.028,.012)*cl*exp(-d.z*5.);
    col+=stars(d)*smoothstep(.02,.22,d.z)*(1.-cl*.85);
    // far away: hills and a town with a few lit windows
    float az=atan(d.y,d.x);
    float hill=.010+.020*noise(vec2(az*6.,3.))+.005*noise(vec2(az*40.,9.));
    float bx=az*150.,bi=floor(bx);
    float town=smoothstep(.42,.7,noise(vec2(az*3.+5.,1.)));
    float bh=(.012+.040*h1(bi)*h1(bi+.37))*town*step(.1,fract(bx));
    float sil=max(hill,bh),aa=fwidth(d.z)+1e-5;
    float inside=1.-smoothstep(sil-aa,sil+aa,d.z);
    vec3 dark=vec3(.006,.008,.013);
    vec2 w=vec2(fract(bx)*4.,d.z*650.);
    float lit=step(.84,h2(floor(w)+bi*1.7))*step(.3,fract(w.x))*step(.35,fract(w.y))*step(d.z,bh)*step(hill*.6,d.z);
    dark+=vec3(1.,.72,.38)*.30*lit;
    col=mix(col,dark,inside);
  }else{
    float t=-uEye.z/min(d.z,-1e-5);
    vec3 P=uEye+d*t;
    vec3 g=vec3(.016,.024,.019)*(.65+.7*fbm(P.xy*.07));
    // a map or satellite picture of the site lies on the ground, to scale
    vec2 ml=P.xy-uMapRect.xy;
    vec2 mr=vec2(ml.x*uMapRot.x+ml.y*uMapRot.y,-ml.x*uMapRot.y+ml.y*uMapRot.x);
    vec2 muv=vec2(.5-mr.y/uMapRect.z,.5-mr.x/uMapRect.w);
    vec3 mt=texture(uMap,muv).rgb;
    vec2 me=min(muv,1.-muv);
    g=mix(g,mt*vec3(.21,.25,.31)+vec3(.004),smoothstep(0.,.02,min(me.x,me.y))*uMapRot.z);
    vec2 gp=P.xy/10.,gw=fwidth(gp);
    vec2 gl2=abs(fract(gp-.5)-.5)/max(gw,vec2(1e-5));
    float line=1.-min(min(gl2.x,gl2.y),1.);
    g+=vec3(.06,.10,.16)*line*.7*exp(-t/420.)/(1.+max(gw.x,gw.y)*7.);
    vec2 q=max(uPad.xy-P.xy,P.xy-uPad.zw);
    float dp=max(q.x,q.y),fw=fwidth(dp)+1e-4;
    g+=vec3(.018,.02,.024)*smoothstep(fw,-fw,dp);
    g+=vec3(.30,.22,.10)*.5*(1.-smoothstep(0.,fw*1.5+.06,abs(dp)));
    if(uAud.z>.5){                    // where the audience stands
      float ad=abs(length(P.xy-uAud.xy)-2.5),aw=fwidth(ad)+1e-4;
      g+=vec3(.10,.55,.70)*(1.-smoothstep(0.,aw*1.5+.12,ad));
    }
    if(uFence.z>uFence.x){            // the flight area: a dashed line on the ground
      vec2 fq=max(uFence.xy-P.xy,P.xy-uFence.zw);
      float fd=max(fq.x,fq.y),ffw=fwidth(fd)+1e-4;
      float dash=step(.5,fract((abs(fq.x)>abs(fq.y)?P.x:P.y)/6.));
      g+=vec3(.55,.30,.06)*(1.-smoothstep(0.,ffw*1.5+.12,abs(fd)))*dash*exp(-t/900.);
    }
    vec2 gd=P.xy-uGlowPos.xy;
    g+=uGlowCol*exp(-dot(gd,gd)/(uGlowPos.z*uGlowPos.z))*(.55+.7*noise(P.xy*.6));
    col=mix(g,skyBase(vec3(d.xy,0.))*.5,1.-exp(-t/1500.));
  }
  col*=1.-.20*dot(vNdc,vNdc);
  col+=(h2(gl_FragCoord.xy+fract(uTime)*61.)-.5)/170.;          // no banding in the dark gradients
  o=vec4(max(col,0.),1.);
}`;

  const VS_DRONE = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aPos;
layout(location=2) in vec3 aCol;
uniform mat4 uVP; uniform vec2 uView; uniform vec3 uSize;
out vec2 vUv; out vec3 vCol;
void main(){
  vec4 c=uVP*vec4(aPos,1.);
  float lum=max(aCol.r,max(aCol.g,aCol.b));
  if(lum<.012||c.w<=.5){gl_Position=vec4(2.,2.,2.,1.);return;}
  float px=clamp(uSize.x/c.w,uSize.y,uSize.z)*(.82+.18*lum)*7.;
  c.xy+=aCorner*px*2./uView*c.w;
  gl_Position=c; vUv=aCorner; vCol=aCol;
}`;

  const FS_DRONE = `#version 300 es
precision highp float;
in vec2 vUv; in vec3 vCol; out vec4 o;
void main(){
  float r=length(vUv);
  if(r>1.) discard;
  float edge=smoothstep(1.,.55,r);
  float core=exp(-r*r*110.);
  float glow=exp(-r*6.5)*.26*edge;
  float streak=exp(-abs(vUv.y)*70.)*exp(-abs(vUv.x)*4.5)*.10*edge;
  float lum=max(vCol.r,max(vCol.g,vCol.b));
  vec3 c=vCol*(core*1.5+glow+streak)+vec3(core*core)*.6*lum;       // the lamp itself burns out to white
  o=vec4(c,1.);
}`;

  const VS_POOL = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aPos;
layout(location=2) in vec3 aCol;
uniform mat4 uVP;
out vec2 vUv; out vec3 vCol;
void main(){
  float z=max(aPos.z,0.);
  float k=.5/(1.+z*z/30.);
  float lum=max(aCol.r,max(aCol.g,aCol.b));
  if(k*lum<.01){gl_Position=vec4(2.,2.,2.,1.);return;}
  float R=1.3+z*.55;
  gl_Position=uVP*vec4(aPos.xy+aCorner*R,.03,1.);
  vUv=aCorner; vCol=aCol*k;
}`;

  const FS_POOL = `#version 300 es
precision highp float;
in vec2 vUv; in vec3 vCol; out vec4 o;
void main(){ float r2=dot(vUv,vUv); if(r2>1.) discard; o=vec4(vCol*exp(-r2*3.2)*(1.-r2),1.); }`;

  const LED_Z = "0.018", PROP_R = "0.047";

  const VS_DRONE_NEAR = VS_DRONE.replace("vec4 c=uVP*vec4(aPos,1.);", "vec3 lamp=aPos+vec3(0.,0.," + LED_Z + ");\n  vec4 c=uVP*vec4(lamp+normalize(uEye-lamp)*.021,1.);")
    .replace("uniform mat4 uVP;", "uniform mat4 uVP; uniform vec3 uEye;");

  const VS_MESH = `#version 300 es
layout(location=0) in vec3 aP;
layout(location=1) in vec3 aN;
layout(location=2) in vec4 aK;
layout(location=3) in vec3 iPos;
layout(location=4) in vec3 iCol;
layout(location=5) in vec3 iUp;
layout(location=6) in float iSpin;
uniform mat4 uVP;
out vec3 vW,vN,vAlb,vCol,vLed; out vec2 vDisc; out float vKind,vSpin;
void main(){
  vec3 up=normalize(iUp);
  vec3 fx=normalize(vec3(1.,0.,0.)-up*up.x);
  vec3 sd=cross(up,fx);
  bool prop=aK.w>1.5&&aK.w<2.5;
  vec3 n=prop?vec3(0.,0.,1.):aN;
  vW=iPos+fx*aP.x+sd*aP.y+up*aP.z;
  vN=fx*n.x+sd*n.y+up*n.z;
  vLed=iPos+up*${LED_Z};
  vAlb=aK.rgb; vKind=aK.w; vCol=iCol; vDisc=aN.xy; vSpin=iSpin;
  gl_Position=uVP*vec4(vW,1.);
}`;

  const FS_MESH = `#version 300 es
precision highp float;
in vec3 vW,vN,vAlb,vCol,vLed; in vec2 vDisc; in float vKind,vSpin;
uniform vec3 uEye,uAmb; uniform float uTime,uStudio;
out vec4 o;
float h2(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
void main(){
  vec3 n=normalize(vN); if(!gl_FrontFacing) n=-n;
  vec3 v=normalize(uEye-vW);
  vec3 tl=vLed-vW; float d2=dot(tl,tl)+2e-4; vec3 l=tl*inversesqrt(d2);
  float lum=max(vCol.r,max(vCol.g,vCol.b));
  vec3 led=vCol*min(.0022/d2,2.5);                       // the show lamp lights its own aircraft
  vec3 alb=vAlb; float alpha=1.;
  if(vKind>1.5&&vKind<2.5){                              // a propeller: a blur while it turns, two blades at rest
    float r=length(vDisc)/${PROP_R};
    float a=atan(vDisc.y,vDisc.x);
    if(vSpin<-50.){ if(abs(sin(a+vSpin))>.17/max(r,.17)||r>1.) discard; }
    else{
      float blades=pow(abs(cos(a+vSpin)),6.);
      alpha=(.13+.25*blades)*smoothstep(1.,.93,r)*smoothstep(.08,.2,r)+.16*smoothstep(.80,.96,r)*smoothstep(1.,.96,r);
    }
    alb=vec3(.06,.06,.07);
    n=vec3(0.,0.,sign(v.z+1e-4));
    l.z=abs(l.z);
  }
  float sky=.5+.5*n.z;
  const vec3 moonDir=vec3(-.39,.29,.87);
  float moon=max(dot(n,moonDir),0.);
  vec3 c=alb*(uAmb*(.35+.65*sky)+vec3(.30,.36,.52)*moon+led*(max(dot(n,l),0.)*.9+.1));
  c+=vec3(.05,.06,.09)*pow(max(dot(n,normalize(moonDir+v)),0.),40.)*(vKind<1.5?1.:0.);
  float metal=vKind>.5&&vKind<1.5?1.:0.;
  vec3 hv=normalize(l+v);
  c+=led*pow(max(dot(n,hv),0.),mix(18.,60.,metal))*mix(.08,.6,metal);
  c+=uAmb*pow(1.-max(dot(n,v),0.),3.)*.6;                // the night sky on its edges
  if(uStudio>0.){                                        // looked at closely: a soft lamp above the camera, as in a workshop
    vec3 kd=normalize(v+vec3(0.,0.,.55));
    c+=uStudio*(alb*mix(1.,.42,metal)*(.5+2.5*max(dot(n,kd),0.))+pow(max(dot(n,normalize(kd+v)),0.),mix(26.,90.,metal))*mix(.10,.85,metal)
      +vec3(.5,.6,.8)*alb*pow(1.-max(dot(n,v),0.),2.5));
  }
  if(vKind>2.5){                                         // the lamp itself
    float f=.55+.45*max(dot(n,v),0.);
    c=vCol*2.2*f+vec3(lum*lum)*.9*f+vec3(.02)*(1.-lum);
  }
  o=vec4(c,alpha);
}`;

  const FS_BRIGHT = `#version 300 es
precision highp float;
in vec2 vNdc; out vec4 o; uniform sampler2D uTex; uniform vec2 uPx;
void main(){
  vec2 uv=vNdc*.5+.5; vec3 c=vec3(0.);
  for(int i=0;i<4;i++){ vec2 q=vec2(float(i&1),float(i>>1))*2.-1.; c+=texture(uTex,uv+q*uPx).rgb; }
  c*=.25; float l=max(c.r,max(c.g,c.b));
  o=vec4(c*smoothstep(.5,1.,l),1.);
}`;

  const FS_BLUR = `#version 300 es
precision highp float;
in vec2 vNdc; out vec4 o; uniform sampler2D uTex; uniform vec2 uPx;
void main(){
  vec2 uv=vNdc*.5+.5;
  vec3 c=texture(uTex,uv).rgb*.227;
  c+=(texture(uTex,uv+uPx*1.385).rgb+texture(uTex,uv-uPx*1.385).rgb)*.316;
  c+=(texture(uTex,uv+uPx*3.231).rgb+texture(uTex,uv-uPx*3.231).rgb)*.0703;
  o=vec4(c,1.);
}`;

  const FS_COMP = `#version 300 es
precision highp float;
in vec2 vNdc; out vec4 o; uniform sampler2D uTex,uBloom; uniform float uGain;
void main(){ vec2 uv=vNdc*.5+.5; o=vec4(texture(uTex,uv).rgb+texture(uBloom,uv).rgb*uGain,1.); }`;

  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }

  /* ---- the aircraft: a quadcopter of the 250 g class, 18 cm from motor to motor, drawn in metres with its
     feet on z = 0 and its nose toward +x. Every vertex: place, normal, colour, kind (0 body, 1 metal,
     2 propeller: its normal holds the place on the disc, 3 the show lamp). */
  function aircraft(fine) {
    const v = [], pv = [];
    const put = (p, n, c, k) => (k === 2 ? pv : v).push(p[0], p[1], p[2] - .012, n[0], n[1], n[2], c[0], c[1], c[2], k);
    const tri = (a, b, c2, n, col, k) => { put(a, n, col, k); put(b, n, col, k); put(c2, n, col, k); };
    const turn = (q, ang) => [q[0] * Math.cos(ang) - q[1] * Math.sin(ang), q[0] * Math.sin(ang) + q[1] * Math.cos(ang), q[2]];
    const box = (c, h, col, k = 0, ang = 0) => {
      for (let axis = 0; axis < 3; axis++) for (const sgn of [-1, 1]) {
        const a1 = (axis + 1) % 3, a2 = (axis + 2) % 3, corner = (s1, s2) => { const q = [0, 0, 0]; q[axis] = sgn * h[axis]; q[a1] = s1 * h[a1]; q[a2] = s2 * h[a2]; const t = turn(q, ang); return [c[0] + t[0], c[1] + t[1], c[2] + t[2]]; };
        const n0 = [0, 0, 0]; n0[axis] = sgn; const n = turn(n0, ang);
        const A = corner(-1, -1), B = corner(1, -1), C = corner(1, 1), D = corner(-1, 1);
        tri(A, B, C, n, col, k); tri(A, C, D, n, col, k);
      }
    };
    const cyl = (c, r, h, seg, col, k = 0, r2 = r) => {                 // axis z, from c up by h; r2: radius at the top
      for (let i = 0; i < seg; i++) {
        const a = i / seg * 2 * Math.PI, b = (i + 1) / seg * 2 * Math.PI, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
        const A = [c[0] + r * ca, c[1] + r * sa, c[2]], B = [c[0] + r * cb, c[1] + r * sb, c[2]], C = [c[0] + r2 * cb, c[1] + r2 * sb, c[2] + h], D = [c[0] + r2 * ca, c[1] + r2 * sa, c[2] + h];
        put(A, [ca, sa, 0], col, k); put(B, [cb, sb, 0], col, k); put(C, [cb, sb, 0], col, k);
        put(A, [ca, sa, 0], col, k); put(C, [cb, sb, 0], col, k); put(D, [ca, sa, 0], col, k);
        tri([c[0], c[1], c[2] + h], D, C, [0, 0, 1], col, k); tri([c[0], c[1], c[2]], B, A, [0, 0, -1], col, k);
      }
    };
    const dome = (c, r, seg, rings, dir, col, k, flat = 1, sx = 1, sy = 1) => {      // half a ball, up (dir 1) or down (-1)
      const at = (i, j) => { const th = j / rings * Math.PI / 2, ph = i / seg * 2 * Math.PI, n = [Math.cos(th) * Math.cos(ph), Math.cos(th) * Math.sin(ph), dir * Math.sin(th)];
        return [[c[0] + r * sx * n[0], c[1] + r * sy * n[1], c[2] + r * flat * n[2]], n]; };
      for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
        const [A, nA] = at(i, j), [B, nB] = at(i + 1, j), [C, nC] = at(i + 1, j + 1), [D, nD] = at(i, j + 1);
        put(A, nA, col, k); put(B, nB, col, k); put(C, nC, col, k); put(A, nA, col, k); put(C, nC, col, k); put(D, nD, col, k);
      }
    };
    const carbon = [.05, .052, .058], shell = [.17, .175, .19], steel = [.42, .43, .47], seg = fine ? 20 : 8;
    if (fine) {
      for (const dir of [1, -1]) dome([0, 0, .052], .024, 20, 6, dir, shell, 0, .5, 2, 1);   // the body: a rounded shell
      dome([.014, 0, .056], .024, 14, 5, 1, [.09, .095, .11], 0, .5, 1.3, .8);       // its cover
      box([-.012, 0, .0745], [.031, .016, .0085], [.07, .07, .085]);                 // the battery, strapped on top
      box([-.012, 0, .0745], [.006, .0163, .0088], [.85, .55, .06]);                 // and its label
      box([-.046, 0, .0745], [.004, .006, .004], [.5, .08, .06]);                    // the plug
      cyl([.034, 0, .058], .008, .005, 12, [.75, .76, .78]);                         // the GPS puck
      for (const y of [-.011, .011]) cyl([-.04, y, .055], .0012, .036, 5, carbon);   // two antennas
    } else { box([0, 0, .052], [.044, .021, .011], shell); box([-.012, 0, .072], [.031, .016, .008], [.07, .07, .085]); }
    for (const [mx, my] of [[.062, .062], [.062, -.062], [-.062, .062], [-.062, -.062]]) {
      const ang = Math.atan2(my, mx);
      box([mx / 2, my / 2, .05], [.044, .0065, .004], carbon, 0, ang);               // an arm
      cyl([mx, my, .054], .0105, .014, seg, steel, 1);                               // its motor
      if (fine) { cyl([mx, my, .068], .0045, .0065, 10, steel, 1, .003); cyl([mx, my, .014], .0032, .036, 6, carbon); dome([mx, my, .016], .0055, 8, 3, -1, [.02, .02, .02], 0, .75); }
      const R = 0.047, n = fine ? 28 : 12, z = .0735;                                // the propeller: a disc, shaded as blades or as their blur
      for (let i = 0; i < n; i++) {
        const a = i / n * 2 * Math.PI, b = (i + 1) / n * 2 * Math.PI, A = [R * Math.cos(a), R * Math.sin(a)], B = [R * Math.cos(b), R * Math.sin(b)];
        put([mx, my, z], [0, 0, 0], carbon, 2); put([mx + A[0], my + A[1], z], [A[0], A[1], 0], carbon, 2); put([mx + B[0], my + B[1], z], [B[0], B[1], 0], carbon, 2);
      }
    }
    cyl([0, 0, .034], .021, .007, fine ? 20 : 8, [.03, .03, .035]);                  // the lamp's housing
    dome([0, 0, .034], .0175, fine ? 20 : 8, fine ? 6 : 2, -1, [1, 1, 1], 3, .75);   // and the lamp
    return { verts: new Float32Array(v.concat(pv)), solid: v.length / 10 };
  }

  /** One detail level of the aircraft on the GPU, with the buffer its drones are written to every frame. */
  function model(fine) {
    const made = aircraft(fine), verts = made.verts, va = gl.createVertexArray();
    gl.bindVertexArray(va);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 40, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 40, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 40, 24);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    [[3, 3, 0], [4, 3, 12], [5, 3, 24], [6, 1, 36]].forEach(([loc, size, off]) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 40, off); gl.vertexAttribDivisor(loc, 1); });
    return { va, buf, count: verts.length / 10, solid: made.solid, data: new Float32Array(0), room: 0, n: 0 };
  }

  let sky, drone, droneNear, pool, mesh, bright, blur, comp, vao, inst, data = new Float32Array(0), capacity = 0, photoTex, mapTex;
  const models = {};
  try {
    sky = program(VS_FULL, FS_SKY); drone = program(VS_DRONE, FS_DRONE); pool = program(VS_POOL, FS_POOL);
    droneNear = program(VS_DRONE_NEAR, FS_DRONE); mesh = program(VS_MESH, FS_MESH);
    bright = program(VS_FULL, FS_BRIGHT); blur = program(VS_FULL, FS_BLUR); comp = program(VS_FULL, FS_COMP);
    vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    inst = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, inst);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 0); gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 24, 12); gl.vertexAttribDivisor(2, 1);
    gl.disable(gl.DEPTH_TEST);
    const texture = (unit, mip) => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (mip) { const ext = gl.getExtension("EXT_texture_filter_anisotropic"); if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT))); }
      return t;
    };
    photoTex = texture(0, false); mapTex = texture(1, true);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, photoTex); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    for (const detail of ["near", "far"]) models[detail] = model(detail === "near");
    gl.bindVertexArray(vao);
  } catch (e) { console.warn("Night scene unavailable:", e.message); return { ok: false }; }

  const api = { ok: true, canvas, mode: "audience", quality: "auto", level: "medium", drones: true, aircraft: 0, fps: 60 };
  canvas.addEventListener("webglcontextlost", () => { api.ok = false; });

  /* ---- quality: resolution, anti-aliasing, bloom, and how many drones are drawn as aircraft */
  const LEVELS = {
    low: { dpr: 1, scale: 0.75, msaa: 0, bloom: false, aircraft: 0, px: 1e9 },
    medium: { dpr: 1.25, scale: 1, msaa: 0, bloom: false, aircraft: 300, px: 7 },
    high: { dpr: 1.5, scale: 1, msaa: 4, bloom: false, aircraft: 1500, px: 4.5 },
    ultra: { dpr: 2, scale: 1, msaa: 4, bloom: true, aircraft: 6000, px: 3 },
  };
  const ORDER = ["low", "medium", "high", "ultra"];
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  api.gpu = String((info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || "");
  /** The level a GPU of this name usually holds at 60 frames a second. */
  function levelFor(name) {
    if (/swiftshader|llvmpipe|software|basic render/i.test(name)) return "low";
    if (/rtx|gtx (1[06]|9)\d\d|rx [5-9]\d{3}|radeon pro|arc\(tm\) [ab]\d|apple m\d|quadro|geforce (mx[3-9]|[2-9]\d{3})/i.test(name)) return "ultra";
    if (/iris|arc|radeon|geforce|apple|intel\(r\) graphics/i.test(name)) return "high";
    return "medium";
  }
  const floatBuffers = !!gl.getExtension("EXT_color_buffer_float");
  let slow = 0, lastNow = 0, brokenTargets = false;
  api.level = levelFor(api.gpu);
  api.setQuality = (q) => { api.quality = LEVELS[q] ? q : "auto"; api.level = LEVELS[q] ? q : levelFor(api.gpu); slow = 0; };
  api.setDrones = (on) => { api.drones = !!on; };

  /* ---- the picture is drawn off screen when it is anti-aliased or blooms */
  let rt = null;
  function texTarget(w, h, format) {
    const tex = gl.createTexture(), fbo = gl.createFramebuffer();
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    for (const [k, val] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, val);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo, w, h };
  }
  function targets(W, H, L) {
    const key = [W, H, L.msaa, L.bloom].join();
    if (rt && rt.key === key) return rt;
    if (rt) {
      for (const t of rt.tex) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }
      for (const r of rt.rb) gl.deleteRenderbuffer(r);
      gl.deleteFramebuffer(rt.scene);
    }
    const format = L.bloom && floatBuffers ? gl.RGBA16F : gl.RGBA8, samples = Math.min(L.msaa, gl.getParameter(gl.MAX_SAMPLES));
    const scene = gl.createFramebuffer(), colour = gl.createRenderbuffer(), depth = gl.createRenderbuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene);
    gl.bindRenderbuffer(gl.RENDERBUFFER, colour); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, W, H);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colour);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, W, H);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    rt = { key, scene, rb: [colour, depth], tex: [], ok };
    if (ok) {
      // the anti-aliased picture is resolved into a texture of its own format (a canvas may not take it directly)
      rt.flat = texTarget(W, H, format); rt.tex = [rt.flat];
      rt.ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    }
    if (rt.ok && L.bloom) {
      const w4 = Math.max(2, W >> 2), h4 = Math.max(2, H >> 2);
      rt.a = texTarget(w4, h4, format); rt.b = texTarget(w4, h4, format);
      rt.tex.push(rt.a, rt.b);
      rt.ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return rt;
  }

  /* ---- the free camera: flies like the camera of a game, anywhere above the ground */
  const fly = { pos: [0, 0, 2], vel: [0, 0, 0], yaw: 0, pitch: 0, speed: 14, keys: {} };
  let lastEye = [-200, 0, 2], lastF = [1, 0, 0];
  const FLY_KEYS = { KeyW: 1, KeyS: 1, KeyA: 1, KeyD: 1, KeyQ: 1, KeyE: 1, ShiftLeft: 1, ShiftRight: 1 };
  window.addEventListener("keydown", (e) => {
    if (api.mode !== "fly" || e.ctrlKey || e.altKey || e.metaKey || !FLY_KEYS[e.code] || ["INPUT", "SELECT", "TEXTAREA"].includes((e.target && e.target.tagName) || "")) return;
    fly.keys[e.code] = true; e.preventDefault();
  });
  window.addEventListener("keyup", (e) => { delete fly.keys[e.code]; });
  window.addEventListener("blur", () => { fly.keys = {}; });

  /* ---- one drone picked out: the camera turns around it and travels with it */
  const focus = { cur: { az: 0, el: 0.2, dist: 1 }, goal: { az: 0, el: 0.2, dist: 1 }, from: [0, 0, 0], blend: 1, back: "audience" };
  let lastM = null, lastView = [1, 1, 1], lastN = 0;
  api.selected = -1; api.info = null;

  /** The drone under a point of the picture (x, y in CSS pixels of a picture w by h), or -1. It becomes the selected one. */
  api.pick = (x, y, w, h) => {
    let best = -1, score = 1;
    if (lastM) for (let i = 0, j = 0; i < lastN; i++, j += 6) {
      const X = data[j], Y = data[j + 1], Z = data[j + 2];
      const cw = lastM[3] * X + lastM[7] * Y + lastM[11] * Z + lastM[15];
      if (cw < 0.05) continue;
      const sx = ((lastM[0] * X + lastM[4] * Y + lastM[8] * Z + lastM[12]) / cw * 0.5 + 0.5) * w, sy = (0.5 - (lastM[1] * X + lastM[5] * Y + lastM[9] * Z + lastM[13]) / cw * 0.5) * h;
      const reach = Math.max(14, 0.17 * lastView[2] / cw * h / lastView[1]), s = Math.hypot(sx - x, sy - y) / reach;
      if (s < score) { score = s; best = i; }
    }
    if (best >= 0 || api.mode !== "focus") api.selected = best;
    if (api.selected < 0) api.info = null;
    return best;
  };

  /** Where the selected drone is in the picture, with what is known about it; null when none is selected. */
  api.spot = (w, h) => {
    const i = api.selected;
    if (i < 0 || i >= lastN || !lastM || !api.info) return null;
    const [X, Y, Z] = api.info.pos, cw = lastM[3] * X + lastM[7] * Y + lastM[11] * Z + lastM[15];
    const seen = cw > 0.05;
    return { ...api.info, seen, x: seen ? ((lastM[0] * X + lastM[4] * Y + lastM[8] * Z + lastM[12]) / cw * 0.5 + 0.5) * w : 0,
      y: seen ? (0.5 - (lastM[1] * X + lastM[5] * Y + lastM[9] * Z + lastM[13]) / cw * 0.5) * h : 0, r: seen ? 0.2 * lastView[2] / cw * h / lastView[1] : 0 };
  };

  /** Flies to the selected drone and stays with it. */
  api.focus = () => {
    const i = api.selected;
    if (i < 0 || i >= lastN) return false;
    const c = [data[i * 6], data[i * 6 + 1], data[i * 6 + 2] + 0.045];
    const d = [lastEye[0] - c[0], lastEye[1] - c[1], lastEye[2] - c[2]], dist = Math.hypot(...d) || 1;
    if (api.mode !== "focus") focus.back = api.mode;
    focus.cur = { az: Math.atan2(-d[1], -d[0]), el: Math.asin(Math.max(-1, Math.min(1, d[2] / dist))), dist };
    focus.goal = { az: focus.cur.az, el: 0.24, dist: 0.62 };
    focus.from = [lastEye[0] + lastF[0] * dist, lastEye[1] + lastF[1] * dist, lastEye[2] + lastF[2] * dist];
    focus.blend = 0;
    api.mode = "focus"; custom = true;
    return true;
  };
  /** Back to the camera that was in use before. */
  api.unfocus = () => {
    if (api.mode !== "focus") return;
    if (focus.back === "free") { api.mode = "free"; custom = true; } else api.preset(focus.back === "focus" ? "audience" : focus.back);
  };

  /* ---- camera: orbits the middle of the show, never goes below the ground */
  const FOV = 50 * Math.PI / 180, TAN = Math.tan(FOV / 2), EYE = 1.7;
  const cur = { az: 0, el: 0, dist: 200 }, goal = { az: 0, el: 0, dist: 200 };
  let box = null, target = [0, 0, 40], aspect = 1.6, custom = false, fitted = "";

  const eyeOf = (c) => [target[0] - c.dist * Math.cos(c.el) * Math.cos(c.az), target[1] - c.dist * Math.cos(c.el) * Math.sin(c.az), target[2] + c.dist * Math.sin(c.el)];
  const groundEl = (dist, height = EYE) => Math.asin(Math.max(-1, Math.min(1, (height - target[2]) / dist)));

  function basis(c) {
    const eye = eyeOf(c), f = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]], fl = Math.hypot(...f);
    for (let k = 0; k < 3; k++) f[k] /= fl;
    let r = [f[1], -f[0], 0];                      // forward x up(0,0,1)
    const rl = Math.hypot(r[0], r[1]) || 1; r = [r[0] / rl, r[1] / rl, 0];
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    return { eye, f, r, u };
  }

  /** View-projection matrix (column-major) of a camera. */
  function matrix(b, tanX, tanY) {
    const { eye, f, r, u } = b, near = 0.06, far = 20000, a = 1 / tanY;
    const tx = -(r[0] * eye[0] + r[1] * eye[1] + r[2] * eye[2]), ty = -(u[0] * eye[0] + u[1] * eye[1] + u[2] * eye[2]), tz = f[0] * eye[0] + f[1] * eye[1] + f[2] * eye[2];
    // view rows: r, u, -f ; then the perspective
    const A = (far + near) / (near - far), B = 2 * far * near / (near - far), sx = 1 / tanX;
    return new Float32Array([
      sx * r[0], a * u[0], -A * f[0], f[0],
      sx * r[1], a * u[1], -A * f[1], f[1],
      sx * r[2], a * u[2], -A * f[2], f[2],
      sx * tx, a * ty, A * tz + B, -tz]);
  }

  function fits(c) {
    const m = matrix(basis(c), TAN * aspect, TAN);
    for (let i = 0; i < 8; i++) {
      const x = i & 1 ? box.hi[0] : box.lo[0], y = i & 2 ? box.hi[1] : box.lo[1], z = i & 4 ? box.hi[2] : 0;
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (w <= 1) return false;
      if (Math.abs((m[0] * x + m[4] * y + m[8] * z + m[12]) / w) > 0.86 || Math.abs((m[1] * x + m[5] * y + m[9] * z + m[13]) / w) > 0.8) return false;
    }
    return true;
  }

  /** Nearest camera on this bearing that still shows the whole show. `height` keeps it at a fixed height above the ground. */
  function fit(az, el, height) {
    const c = { az, el, dist: Math.max(40, target[2] + 5) };
    for (let i = 0; i < 120; i++) {
      if (height !== undefined) c.el = groundEl(c.dist, height);
      if (fits(c)) break;
      c.dist *= 1.06;
    }
    return c;
  }

  const PRESETS = {
    audience: () => fit(0, 0, EYE),
    wide: () => { const c = fit(0.6, 0.1); c.dist *= 1.12; return c; },
    top: () => fit(0, 1.42),
    cinematic: () => fit(0.5, 0, 9),
  };

  /* ---- the venue: a photo taken from the audience and a map of the site */
  let venue = null, photoOf = null, mapOf = null, photoSize = [1, 1], mapSize = [1, 1], padC = [0, 0];

  function upload(tex, unit, img, mip) {
    const max = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    let src = img, w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    if (Math.max(w, h) > max) {
      const k = max / Math.max(w, h), c = document.createElement("canvas");
      c.width = Math.round(w * k); c.height = Math.round(h * k); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); src = c;
    }
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    if (mip) { gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); }
    return [w, h];
  }

  /** Settings of the venue and its two pictures (loaded images, or null). */
  api.setVenue = (settings, photo, map) => {
    venue = settings || null;
    try {
      if (photo && photo !== photoOf) photoSize = upload(photoTex, 0, photo, false);
      if (map && map !== mapOf) mapSize = upload(mapTex, 1, map, true);
    } catch (e) { console.warn("Venue picture could not be used:", e.message); photo = photoOf; map = mapOf; }
    photoOf = venue ? photo || null : null; mapOf = venue ? map || null : null;
    if (api.mode === "venue" && !photoOf) api.preset("audience");
  };
  api.hasVenue = () => !!(venue && photoOf);

  const look = { cur: { yaw: 0, pitch: 0.2, tan: 0.5 }, goal: { yaw: 0, pitch: 0.2, tan: 0.5 } };
  const venueEye = () => [padC[0] - (venue.distance || 150), padC[1] - (venue.side || 0), venue.eye || 1.6];
  function aim(yaw, pitch) {
    const f = [Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)];
    const rl = Math.hypot(f[0], f[1]) || 1, r = [f[1] / rl, -f[0] / rl, 0];
    return { f, r, u: [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]] };
  }
  /** The camera that took the photo: its lens, and its tilt found from where the horizon is in the picture. */
  function photoCamera() {
    const tanX = Math.tan((venue.fov || 66) * Math.PI / 360), tanY = tanX * photoSize[1] / photoSize[0];
    return { ...aim(-(venue.pan || 0) * Math.PI / 180, Math.atan(((venue.horizon ?? 0.6) - 0.5) * 2 * tanY)), tanX, tanY };
  }
  /** Looks at the show the way a spectator does: from the ground in front of the pad up to its highest drone. */
  function frameShow() {
    const eye = venueEye(), near = Math.max(15, box.lo[0] - eye[0]);
    const top = Math.atan2(box.hi[2] * 1.05 + 4 - eye[2], near), bottom = Math.atan2(-eye[2], Math.max(8, padC[0] - eye[0])) - 0.07;
    const half = Math.atan2(Math.max(Math.abs(box.lo[1] - eye[1]), Math.abs(box.hi[1] - eye[1])) + 4, near);
    const pitch = (top + bottom) / 2;
    const tan = Math.max(Math.tan((top - bottom) * 0.55), Math.tan(Math.min(1.4, half * 1.1)) / aspect / Math.max(0.3, Math.cos(pitch)));
    return { yaw: Math.atan2(padC[1] - eye[1], padC[0] - eye[0]), pitch, tan: Math.max(0.12, Math.min(1.25, tan)) };
  }

  api.preset = (name, jump) => {
    if (name === "fly") {                        // takes off from wherever the camera is now
      if (api.mode !== "fly") { fly.pos = lastEye.slice(); fly.vel = [0, 0, 0]; fly.yaw = Math.atan2(lastF[1], lastF[0]); fly.pitch = Math.asin(Math.max(-1, Math.min(1, lastF[2]))); fly.keys = {}; }
      api.mode = "fly"; custom = true;
      return;
    }
    if (name === "venue" && api.hasVenue()) { api.mode = "venue"; custom = false; if (box) { Object.assign(look.goal, frameShow()); if (jump) Object.assign(look.cur, look.goal); } return; }
    api.mode = PRESETS[name] ? name : "audience"; custom = false;
    if (!box) return;
    Object.assign(goal, PRESETS[api.mode]());
    fitted = api.mode + aspect.toFixed(2);
    if (jump) Object.assign(cur, goal);
  };

  /** Puts the free camera somewhere, looking at a point. */
  api.flyTo = (eye, at) => {
    const d = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]], len = Math.hypot(...d) || 1;
    api.mode = "fly"; custom = true;
    fly.pos = [eye[0], eye[1], Math.max(0.25, eye[2])]; fly.vel = [0, 0, 0]; fly.yaw = Math.atan2(d[1], d[0]); fly.pitch = Math.asin(d[2] / len);
  };

  api.drag = (dx, dy) => {
    if (api.mode === "focus") { focus.goal.az -= dx * 0.006; focus.goal.el = Math.max(-1.45, Math.min(1.45, focus.goal.el + dy * 0.005)); return; }
    if (api.mode === "fly") { fly.yaw += dx * 0.0032; fly.pitch = Math.max(-1.55, Math.min(1.55, fly.pitch + dy * 0.0032)); return; }
    if (api.mode === "venue") {                  // this camera stands where the photo was taken: it only turns
      custom = true;
      look.goal.yaw += dx * 0.0022 * look.goal.tan; look.goal.pitch = Math.max(-0.35, Math.min(1.45, look.goal.pitch + dy * 0.0022 * look.goal.tan));
      return;
    }
    custom = true; api.mode = "free";
    goal.az -= dx * 0.005;
    goal.el = Math.max(groundEl(goal.dist, 1.2), Math.min(1.5, goal.el + dy * 0.004));
  };

  api.zoom = (factor) => {
    if (api.mode === "focus") { focus.goal.dist = Math.max(0.22, Math.min(600, focus.goal.dist * factor)); return; }
    if (api.mode === "fly") {                    // the wheel moves the camera along its view
      const step = -Math.log(factor) * 22, a = aim(fly.yaw, fly.pitch);
      for (let k = 0; k < 3; k++) fly.pos[k] += a.f[k] * step;
      fly.pos[2] = Math.max(0.25, fly.pos[2]);
      return;
    }
    if (api.mode === "venue") { custom = true; look.goal.tan = Math.max(0.08, Math.min(1.3, look.goal.tan * factor)); return; }
    custom = true; if (api.mode !== "free") api.mode = "free";
    goal.dist = Math.max(12, Math.min(6000, goal.dist * factor));
    goal.el = Math.max(groundEl(goal.dist, 1.2), goal.el);
  };

  /** Reads the exported flight once: typed arrays, the space it fills, the launch pad. */
  api.load = (flight) => {
    const P = Float32Array.from(flight.positions), n = flight.count;
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { const v = (P[i + k] /= 100); if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
    const pad = [1e9, 1e9, -1e9, -1e9];
    for (let i = 0; i < n * 3; i += 3) { pad[0] = Math.min(pad[0], P[i]); pad[1] = Math.min(pad[1], P[i + 1]); pad[2] = Math.max(pad[2], P[i]); pad[3] = Math.max(pad[3], P[i + 1]); }
    flight.P = P; flight.C = Uint8Array.from(flight.colors);
    flight.pad = [pad[0] - 2, pad[1] - 2, pad[2] + 2, pad[3] + 2];
    box = { lo, hi }; padC = [(pad[0] + pad[2]) / 2, (pad[1] + pad[3]) / 2];
    target = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, Math.max(8, hi[2] * 0.5)];
    if (capacity < n) { capacity = n; data = new Float32Array(n * 6); gl.bindBuffer(gl.ARRAY_BUFFER, inst); gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW); }
    api.selected = -1; api.info = null; lastM = null; lastN = 0;
    api.preset("audience", true);
  };

  /** Draws the flight at its current time. w, h in CSS pixels. */
  api.render = (flight, w, h, dpr, dt) => {
    // how fast the picture really runs; "auto" gives up a level when it stays under 24 frames a second
    const now = performance.now(), real = lastNow ? Math.min(0.25, (now - lastNow) / 1000) : 1 / 60;
    lastNow = now;
    api.fps += (1 / Math.max(real, 1e-3) - api.fps) * 0.05;
    if (api.quality === "auto" && real < 0.2) {
      slow = real > 1 / 24 ? slow + 1 : Math.max(0, slow - 2);
      if (slow > 90 && api.level !== "low") { api.level = ORDER[ORDER.indexOf(api.level) - 1]; slow = 0; }
    }
    let L = LEVELS[api.level] || LEVELS.medium;
    const focused = api.mode === "focus" && api.selected >= 0 && api.selected < flight.count;
    if (focused && ORDER.indexOf(api.level) < 2) L = LEVELS.high;          // a drone looked at closely is always drawn as an aircraft
    if (brokenTargets && (L.msaa || L.bloom)) L = LEVELS.medium;
    dpr = Math.min(dpr, L.dpr) * L.scale;
    const W = Math.max(2, Math.round(w * dpr)), H = Math.max(2, Math.round(h * dpr));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    aspect = W / H;
    if (!custom && api.mode !== "venue" && fitted !== api.mode + aspect.toFixed(2)) api.preset(api.mode);          // the stage was resized
    if (api.mode === "cinematic") {
      const base = PRESETS.cinematic();
      goal.az = 0.5 * Math.sin(flight.t * 2 * Math.PI / 80); goal.dist = base.dist * (1 - 0.06 * Math.cos(flight.t * 2 * Math.PI / 53)); goal.el = groundEl(goal.dist, 9);
    }
    const k = 1 - Math.exp(-Math.min(0.1, dt) * 5);
    for (const key of ["az", "el", "dist"]) cur[key] += (goal[key] - cur[key]) * k;

    // where every drone is right now: a smooth curve through the stored moments
    const n = flight.count, P = flight.P, C = flight.C, last = flight.frames - 1;
    const exact = Math.min(last, flight.t * flight.fps), f1 = Math.floor(exact), u = exact - f1, u2 = u * u, u3 = u2 * u;
    const o0 = Math.max(0, f1 - 1) * n * 3, o1 = f1 * n * 3, o2 = Math.min(last, f1 + 1) * n * 3, o3 = Math.min(last, f1 + 2) * n * 3;
    const w0 = (-u3 + 2 * u2 - u) / 2, w1 = (3 * u3 - 5 * u2 + 2) / 2, w2 = (-3 * u3 + 4 * u2 + u) / 2, w3 = (u3 - u2) / 2;
    let sx = 0, sy = 0, sz = 0, sw = 0, cr = 0, cg = 0, cb = 0, sxx = 0;
    for (let i = 0, j = 0; i < n * 3; i += 3, j += 6) {
      const x = P[o0 + i] * w0 + P[o1 + i] * w1 + P[o2 + i] * w2 + P[o3 + i] * w3;
      const y = P[o0 + i + 1] * w0 + P[o1 + i + 1] * w1 + P[o2 + i + 1] * w2 + P[o3 + i + 1] * w3;
      const z = Math.max(0, P[o0 + i + 2] * w0 + P[o1 + i + 2] * w1 + P[o2 + i + 2] * w2 + P[o3 + i + 2] * w3);
      const r = (C[o1 + i] + (C[o2 + i] - C[o1 + i]) * u) / 255, g = (C[o1 + i + 1] + (C[o2 + i + 1] - C[o1 + i + 1]) * u) / 255, b = (C[o1 + i + 2] + (C[o2 + i + 2] - C[o1 + i + 2]) * u) / 255;
      data[j] = x; data[j + 1] = y; data[j + 2] = z; data[j + 3] = r; data[j + 4] = g; data[j + 5] = b;
      const l = Math.max(r, g, b);
      sx += x * l; sy += y * l; sz += z * l; sw += l; cr += r; cg += g; cb += b; sxx += (x * x + y * y) * l;
    }
    if (api.selected >= 0 && api.selected < n) {
      const i3 = api.selected * 3, j = api.selected * 6, moving = f1 < last ? flight.fps : 0;
      api.info = { index: api.selected, pos: [data[j], data[j + 1], data[j + 2]], colour: [data[j + 3], data[j + 4], data[j + 5]],
        speed: Math.hypot(P[o2 + i3] - P[o1 + i3], P[o2 + i3 + 1] - P[o1 + i3 + 1], P[o2 + i3 + 2] - P[o1 + i3 + 2]) * moving };
    } else { api.selected = -1; api.info = null; }
    const mx = sw ? sx / sw : 0, my = sw ? sy / sw : 0, mz = sw ? sz / sw : 0;
    const spread = Math.sqrt(Math.max(0, (sw ? sxx / sw : 0) - mx * mx - my * my));
    const strength = 0.34 / (1 + (mz / 75) * (mz / 75)) / n;

    let b, tanX = TAN * aspect, tanY = TAN, shot = { r: [0, -1, 0], u: [0, 0, 1], f: [1, 0, 0], tanX: 1, tanY: 1 };
    const onSite = api.mode === "venue" && venue && photoOf;
    if (onSite) {
      // standing where the photo was taken: the camera may look up and zoom, the photo stays where it belongs
      shot = photoCamera();
      if (!custom) Object.assign(look.goal, frameShow());
      for (const key of ["yaw", "pitch", "tan"]) look.cur[key] += (look.goal[key] - look.cur[key]) * k;
      tanY = look.cur.tan; tanX = tanY * aspect;
      b = { eye: venueEye(), ...aim(look.cur.yaw, look.cur.pitch) };
    } else if (focused) {
      const j = api.selected * 6, e = 1 - Math.exp(-real * 7), fc = focus.cur, fg = focus.goal;
      for (const key of ["az", "el", "dist"]) fc[key] += (fg[key] - fc[key]) * e;
      focus.blend += (1 - focus.blend) * e;
      const c = [data[j], data[j + 1], data[j + 2] + 0.045];
      const eye = [c[0] - fc.dist * Math.cos(fc.el) * Math.cos(fc.az), c[1] - fc.dist * Math.cos(fc.el) * Math.sin(fc.az), Math.max(0.12, c[2] + fc.dist * Math.sin(fc.el))];
      const f = [0, 0, 0];
      for (let q = 0; q < 3; q++) f[q] = focus.from[q] + (c[q] - focus.from[q]) * focus.blend - eye[q];
      const fl = Math.hypot(...f) || 1;
      for (let q = 0; q < 3; q++) f[q] /= fl;
      const rl = Math.hypot(f[0], f[1]), r = rl > 1e-4 ? [f[1] / rl, -f[0] / rl, 0] : [Math.sin(fc.az), -Math.cos(fc.az), 0];
      tanY = TAN + (0.30 - TAN) * focus.blend; tanX = tanY * aspect;          // a longer lens: the aircraft without distortion
      b = { eye, f, r, u: [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]] };
    } else if (api.mode === "fly") {
      const a = aim(fly.yaw, fly.pitch), K = fly.keys, speed = fly.speed * (K.ShiftLeft || K.ShiftRight ? 5 : 1) * Math.max(0.35, Math.min(3, fly.pos[2] / 25 + 0.4));
      const ahead = (K.KeyW ? 1 : 0) - (K.KeyS ? 1 : 0), side = (K.KeyD ? 1 : 0) - (K.KeyA ? 1 : 0), rise = (K.KeyE ? 1 : 0) - (K.KeyQ ? 1 : 0), ease = 1 - Math.exp(-real * 7);
      for (let q = 0; q < 3; q++) {
        const want = (a.f[q] * ahead + a.r[q] * side + (q === 2 ? rise : 0)) * speed;
        fly.vel[q] += (want - fly.vel[q]) * ease;
        fly.pos[q] += fly.vel[q] * real;
      }
      if (fly.pos[2] < 0.25) { fly.pos[2] = 0.25; fly.vel[2] = Math.max(0, fly.vel[2]); }
      b = { eye: fly.pos.slice(), ...a };
    } else b = basis(cur);
    lastEye = b.eye.slice(); lastF = b.f.slice();
    const m = matrix(b, tanX, tanY);
    lastM = m; lastN = n;

    // level of detail: a drone that is large enough on screen is drawn as the aircraft it is
    const near = models.near, far = models.far;
    near.n = far.n = 0;
    lastView = [W, H, H / (2 * tanY)];
    if ((api.drones || focused) && L.aircraft > 0) {
      const perMetre = H / (2 * tanY), size = 0.27 * perMetre, reach = size / L.px, reach2 = reach * reach, picks = [], fps = flight.fps;
      for (let i = 0, j = 0; i < n; i++, j += 6) {
        const dx = data[j] - b.eye[0], dy = data[j + 1] - b.eye[1], dz = data[j + 2] - b.eye[2], d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > reach2) continue;
        const depth = dx * b.f[0] + dy * b.f[1] + dz * b.f[2];
        if (depth < -0.5 || Math.abs(dx * b.r[0] + dy * b.r[1] + dz * b.r[2]) > (depth + 0.6) * tanX * 1.15 + 0.6 || Math.abs(dx * b.u[0] + dy * b.u[1] + dz * b.u[2]) > (depth + 0.6) * tanY * 1.15 + 0.6) continue;
        picks.push(i, d2);
      }
      let count = picks.length / 2, order = null;
      if (count > L.aircraft) { order = Array.from({ length: count }, (_, q) => q).sort((p, q) => picks[p * 2 + 1] - picks[q * 2 + 1]); count = L.aircraft; }
      for (const md of [near, far]) if (md.room < count) { md.room = Math.max(count, 64); md.data = new Float32Array(md.room * 10); gl.bindBuffer(gl.ARRAY_BUFFER, md.buf); gl.bufferData(gl.ARRAY_BUFFER, md.data.byteLength, gl.DYNAMIC_DRAW); }
      const fine2 = (size / 42) * (size / 42), v0 = (-3 * u2 + 4 * u - 1) / 2, v1 = (9 * u2 - 10 * u) / 2, v2 = (-9 * u2 + 8 * u + 1) / 2, v3 = (3 * u2 - 2 * u) / 2, spin = (now / 1000 * 9) % 6.2832;
      for (let q = 0; q < count; q++) {
        const at = order ? order[q] : q, i = picks[at * 2], d2 = picks[at * 2 + 1], j = i * 6, i3 = i * 3;
        const md = d2 < fine2 ? near : far, out = md.data, o = md.n * 10;
        md.n++;
        // it leans the way its thrust points: against gravity, into its acceleration and a little into the wind of its own speed
        let ux = 0, uy = 0, uz = 9.81;
        for (let c = 0; c < 2; c++) {
          const p0 = P[o0 + i3 + c], p1 = P[o1 + i3 + c], p2 = P[o2 + i3 + c], p3 = P[o3 + i3 + c];
          const acc = ((p0 - 2 * p1 + p2) * (1 - u) + (p1 - 2 * p2 + p3) * u) * fps * fps, vel = (p0 * v0 + p1 * v1 + p2 * v2 + p3 * v3) * fps;
          if (c) uy = acc + 0.25 * vel; else ux = acc + 0.25 * vel;
        }
        const lean = Math.hypot(ux, uy), most = 5.2;                 // never more than 28 degrees
        if (lean > most) { ux *= most / lean; uy *= most / lean; }
        const grounded = data[j + 2] < 0.03;
        out[o] = data[j]; out[o + 1] = data[j + 1]; out[o + 2] = data[j + 2];
        out[o + 3] = data[j + 3]; out[o + 4] = data[j + 4]; out[o + 5] = data[j + 5];
        out[o + 6] = grounded ? 0 : ux; out[o + 7] = grounded ? 0 : uy; out[o + 8] = uz;
        out[o + 9] = grounded ? -100 + (i % 7) : spin + i * 1.7;
      }
    }
    api.aircraft = near.n + far.n;

    let off = L.msaa || L.bloom ? targets(W, H, L) : null;
    if (off && !off.ok) { brokenTargets = true; off = null; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, off ? off.scene : null);
    gl.viewport(0, 0, W, H);
    gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, photoTex);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, inst);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * 6);

    gl.disable(gl.BLEND);
    gl.useProgram(sky.p);
    gl.uniform3fv(sky.u.uEye, b.eye); gl.uniform3fv(sky.u.uR, b.r); gl.uniform3fv(sky.u.uU, b.u); gl.uniform3fv(sky.u.uF, b.f);
    gl.uniform2f(sky.u.uTan, tanX, tanY);
    gl.uniform1i(sky.u.uPhoto, 0); gl.uniform1i(sky.u.uMap, 1);
    gl.uniform3f(sky.u.uVenue, onSite ? 1 : 0, venue ? venue.night ?? 0.7 : 0, venue && venue.guides ? 1 : 0);
    gl.uniform3fv(sky.u.uPR, shot.r); gl.uniform3fv(sky.u.uPU, shot.u); gl.uniform3fv(sky.u.uPF, shot.f);
    gl.uniform2f(sky.u.uPTan, shot.tanX, shot.tanY);
    if (venue && mapOf) {
      const width = Math.max(10, venue.map_width || 300), rot = (venue.map_rot || 0) * Math.PI / 180;
      gl.uniform4f(sky.u.uMapRect, padC[0] + (venue.map_x || 0), padC[1] - (venue.map_y || 0), width, width * mapSize[1] / mapSize[0]);
      gl.uniform3f(sky.u.uMapRot, Math.cos(rot), Math.sin(rot), venue.map_strength ?? 1);
    } else { gl.uniform4f(sky.u.uMapRect, 0, 0, 1, 1); gl.uniform3f(sky.u.uMapRot, 1, 0, 0); }
    gl.uniform3f(sky.u.uAud, padC[0] - ((venue && venue.distance) || 0), padC[1] - ((venue && venue.side) || 0), venue && venue.distance && !onSite ? 1 : 0);
    gl.uniform1f(sky.u.uTime, (performance.now() / 1000) % 3600);
    gl.uniform4fv(sky.u.uPad, flight.pad);
    gl.uniform4fv(sky.u.uFence, flight.fence || [0, 0, 0, 0]);
    gl.uniform3f(sky.u.uGlowPos, mx, my, spread * 1.4 + mz * 0.6 + 12);
    gl.uniform3f(sky.u.uGlowCol, cr * strength, cg * strength, cb * strength);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(pool.p);
    gl.uniformMatrix4fv(pool.u.uVP, false, m);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);

    const shown = near.n + far.n > 0;
    if (shown) {
      gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true);
      gl.useProgram(mesh.p);
      gl.uniformMatrix4fv(mesh.u.uVP, false, m);
      gl.uniform3fv(mesh.u.uEye, b.eye);
      gl.uniform3f(mesh.u.uAmb, 0.020 + cr * strength * 2.5, 0.025 + cg * strength * 2.5, 0.036 + cb * strength * 2.5);
      gl.uniform1f(mesh.u.uTime, (now / 1000) % 60);
      gl.uniform1f(mesh.u.uStudio, focused ? focus.blend : 0);
      for (const md of [near, far]) {
        if (!md.n) continue;
        gl.bindVertexArray(md.va);
        gl.bindBuffer(gl.ARRAY_BUFFER, md.buf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, md.data, 0, md.n * 10);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, md.solid, md.n);
      }
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); gl.depthMask(false);
      for (const md of [near, far]) {
        if (!md.n) continue;
        gl.bindVertexArray(md.va);
        gl.drawArraysInstanced(gl.TRIANGLES, md.solid, md.count - md.solid, md.n);
      }
      gl.bindVertexArray(vao);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);    // the glare of a lamp hides behind an aircraft in front of it
    }
    const glare = (api.drones || focused) && L.aircraft > 0 ? droneNear : drone;
    gl.useProgram(glare.p);
    gl.uniformMatrix4fv(glare.u.uVP, false, m);
    if (glare.u.uEye) gl.uniform3fv(glare.u.uEye, b.eye);
    gl.uniform2f(glare.u.uView, W, H);
    gl.uniform3f(glare.u.uSize, 0.42 * H / (2 * tanY), 1.5 * dpr, 8 * dpr);       // a 40 cm glare, never smaller than a good pixel
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(true);

    if (off) {
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, off.scene);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, off.flat.fbo);
      gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      if (L.bloom) {
        // bloom: what is bright spills light around itself, as in a lens
        const pass = (prog, src, dst, px, py) => {
          gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fbo : null);
          gl.viewport(0, 0, dst ? dst.w : W, dst ? dst.h : H);
          gl.useProgram(prog.p);
          gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, src.tex);
          gl.uniform1i(prog.u.uTex, 2);
          if (prog.u.uPx) gl.uniform2f(prog.u.uPx, px, py);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        };
        pass(bright, off.flat, off.a, 1 / W, 1 / H);
        for (let round = 0; round < 2; round++) { pass(blur, off.a, off.b, (1 + round) / off.a.w, 0); pass(blur, off.b, off.a, 0, (1 + round) / off.a.h); }
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, W, H);
      gl.useProgram(comp.p);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, off.flat.tex); gl.uniform1i(comp.u.uTex, 2);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, (L.bloom ? off.a : off.flat).tex); gl.uniform1i(comp.u.uBloom, 3);
      gl.uniform1f(comp.u.uGain, L.bloom ? 0.85 : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.activeTexture(gl.TEXTURE0);
    }
  };

  return api;
})();
