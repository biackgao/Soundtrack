'use strict';

const pvView = {angle: Math.PI/4, x:0, y:0, zoom:1};
function pvBladeAngle(){return Math.PI/4+.051*Math.sin(audio.currentTime*.63);}
const pvGpu = (() => {
  const vertex = `#version 300 es
  void main(){
    vec2 v=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
    gl_Position=vec4(v*2.-1.,0.,1.);
  }`;
  const fragment = `#version 300 es
  precision highp float;
  uniform vec2 size;
  uniform float t, pulse, bass, spin, scan, px;
  uniform float progress;
  uniform int mode;
  uniform vec3 camera;
  uniform float angle;
  out vec4 color;
  const float tau=6.283185307;
  float hash(vec2 p){return fract(sin(dot(p,vec2(41.37,79.23)))*43758.54);}
  float stroke(float d){return 1.-smoothstep(.12*px,1.05*px,abs(d));}

  const vec3 steel=vec3(.79,.86,.96), gold=vec3(230.,201.,146.)/255.;
  float divisions(float a,float count,float d){
    return abs(fract(a*count/tau+.5)-.5)*tau*d/count;
  }

  vec3 jewel(vec2 p,float radius,vec3 tint){
    float d=length(p)/px;
    return tint*(.42*exp(-d/(radius*1.9))+1.2*(1.-smoothstep(radius-.6,radius+.6,d)))
      +vec3(.68)*exp(-d*d);
  }
  vec2 orbit(float a){return vec2(sin(a),cos(a));}

  vec3 bridge(vec2 p,float r){
    vec2 q=abs(p);
    float x=q.x/r;
    // Two mirrored arches settle horizontally at the balance wheel.
    float u=clamp((1.36-x)/.68,0.,1.);
    float slope=2.*u/.68;
    float y=q.y-.117*r;
    float outer=(y-.62*r*u*u)/length(vec2(1.,.62*slope));
    float inner=(y+.024*r-.45*r*u*u)/length(vec2(1.,.45*slope));
    vec2 hub=q-vec2(1.36*r,0.);
    float d=length(hub);
    vec3 light=steel*(.38*stroke(outer)+.21*stroke(inner))*smoothstep(.088,.098,d/r);
    if(d<.13*r){
      float a=atan(hub.y,hub.x+.0001);
      float vernier=stroke(max(divisions(a,48.,d),abs(d-.079*r)-.009*r));
      float rim=.76*stroke(d-.094*r)+.44*stroke(d-.063*r)+.31*stroke(d-.051*r);
      light+=(.68+.23*bass+.32*scan)*(steel*(rim+.54*vernier)+gold*stroke(d-.021*r));
      light+=jewel(hub,1.2,gold)*(.55+.3*bass+.35*scan);
    }
    return light;
  }
  vec3 clockFace(vec2 p){
    float r=min(.365*size.y,.245*size.x), d=length(p);
    vec3 light=vec3(6.,7.,11.)/255.+vec3(.026,.038,.059)*exp(-1.14*d*d/(r*r));
    light+=(hash(gl_FragCoord.xy)-.5)/255.;
    if(d>r && abs(p.x)>.70*r) light+=bridge(p,r);
    if(d>1.12*r) return light;
    float a=mod(atan(p.x,p.y+.00001)+tau,tau);
    float shine=.79+.21*cos(4.*a+.11*t);
    light+=steel*shine*(.63*stroke(d-r)+.43*stroke(d-.935*r)+.33*stroke(d-.85*r)
      +.22*stroke(d-.73*r)+.15*stroke(d-.62*r));
    if(d>.82*r){
      float fine=stroke(max(divisions(a,120.,d),abs(d-.958*r)-.009*r));
      float minute=stroke(max(divisions(a,60.,d),abs(d-.956*r)-.022*r));
      float hour=stroke(max(divisions(a,12.,d)*.75,abs(d-.912*r)-.055*r));
      vec2 axis=vec2(min(abs(p.x),abs(p.y)),max(abs(p.x),abs(p.y)));
      float diamond=axis.x+.30*abs(axis.y-.915*r)-.021*r;
      light+=steel*max(.31*fine,.60*minute);
      light+=gold*mix(.93*hour,(.91+.42*scan)*stroke(diamond),1.-smoothstep(.025,.04,axis.x/r));
      float radial=abs(d-r)/px;
      float arc=1.-smoothstep(-.5,.5,(a-tau*progress)*r/px);
      light+=gold*arc*(.94*stroke((d-r)*.74)+.24*exp(-radial*.38));
      light+=jewel(p-r*orbit(tau*progress),2.7,gold);
    }
    float shift=.23*spin;
    light+=jewel(p-.85*r*orbit(.083*t+shift+.7),1.65,steel);
    light+=jewel(p-.73*r*orbit(-.116*t+shift+3.8),1.9,gold);
    light+=jewel(p-.62*r*orbit(.147*t+shift+5.2),1.35,steel);
    return light;
  }
  vec3 blade(vec2 p){
    vec2 axis=vec2(cos(angle),-sin(angle));
    float d=abs(dot(p,vec2(-axis.y,axis.x)));
    float along=abs(dot(p,axis));
    float fade=1.-smoothstep(.04,.68,along);
    float energy=.12+.25*bass+.52*pulse;
    float light=fade*(.88*stroke(d*min(size.x,size.y))+.15*exp(-d*180.));
    light+=energy*exp(-length(p)*10.)*(.38+exp(-d*42.));
    return vec3(7.,7.,9.)/255.+light;
  }
  vec3 sonnet(vec2 screen){
    float unit=min(size.x,size.y);
    vec2 p=(screen/unit-camera.xy*.38)/mix(1.,camera.z,.42);
    vec2 q=mod(p+vec2(.175,.14),vec2(.35,.28))-vec2(.175,.14);
    vec2 a=abs(q);
    float line=stroke(min(a.x,a.y)*unit);
    float ink=line*(.13+.46*(1.-smoothstep(.008,.012,max(a.x,a.y))));
    vec2 box=abs(p-vec2(.045,-.025))-vec2(.395,.255);
    float edge=max(box.x,box.y);
    float run=box.x>box.y?p.y:p.x;
    ink=max(ink,.54*stroke(edge*unit)*step(.45,fract(run*68.)));
    vec2 corner=size*.5-abs(screen)-unit*.065;
    if(min(corner.x,corner.y)>-px && max(corner.x,corner.y)<unit*.036)
      ink=max(ink,.84*stroke(min(corner.x,corner.y)));
    vec2 f=abs(p-vec2(-.33,.24));
    float flower=length(vec2(max(f.x,f.y)-.035,min(f.x,f.y)))-.035;
    vec2 h=abs(p-vec2(.35,-.28));
    float hex=max(h.x,dot(h,vec2(.5,.8660254)))-.056;
    float ring=length(p-vec2(.35,.28))-.019;
    ink=max(ink,.74*stroke(unit*min(abs(flower),min(abs(hex),abs(ring)))));
    vec2 dotPos=vec2(.14*sin(t*.49+floor(p.y/.28+.5)*2.),0.);
    float dist=length(q-dotPos)*unit;
    ink+=1.-smoothstep(1.2*px,2.3*px,dist)+.34*exp(-dist/(4.*px));
    return vec3(7.,7.,9.)/255.+ink;
  }
  vec3 lumiere(vec2 p,vec2 screen){
    float radius=length(p);
    float a=atan(p.y,p.x+.00001);
    float cone=abs(p.x)/max(.05,.69-p.y);
    float rays=.52+.21*sin(41.*cone+t*.23)+.16*sin(93.*cone-t*.37)+.1*sin(183.*cone+t*.15);
    float light=(.14+.08*bass)*exp(-cone*3.)*rays*(.8+p.y);
    float star=pow(abs(cos(7.*a+.08*t)),20.)+.5*pow(abs(sin(11.*a-.1*t)),38.);
    light+=pulse*(.38+star)*exp(-radius*6.);
    light+=.042*exp(-radius*5.);
    light*=1.+.12*smoothstep(.55,1.,sin(.47*t))*sin(128.*p.y);
    vec2 grid=p*14.+vec2(.18*sin(.4*t+p.y),-.22*t);
    vec2 cell=floor(grid);
    float seed=hash(cell);
    vec2 dust=fract(grid)-.15-.7*vec2(seed,hash(cell+3.));
    light+=.38*seed*seed*exp(-dot(dust,dust)*950.)*(.6+.4*sin(t+seed*35.));
    vec2 q=abs(size*.5-abs(screen)-.052*min(size.x,size.y));
    vec2 inside=size*.5-abs(screen)-.052*min(size.x,size.y);
    float frame=min(inside.x,inside.y)>-px && max(q.x,q.y)<.034*min(size.x,size.y)
      ? stroke(min(q.x,q.y)) : 0.;
    return vec3(6.,6.,8.)/255.+light*vec3(1.,.9,.74)+.54*frame;
  }
  void main(){
    vec2 p=gl_FragCoord.xy-size*.5;
    vec2 uv=p/min(size.x,size.y);
    if(mode==1) color=vec4(clockFace(p),1.);
    else if(mode==2) color=vec4(blade(uv),1.);
    else if(mode==3) color=vec4(sonnet(p),1.);
    else color=vec4(lumiere(uv,p),1.);
  }`;

  // 12 solids, 180 surface samples per solid, generated entirely from vertex IDs.
  const pointVertex=`#version 300 es
  precision highp float;
  uniform vec2 size;
  uniform float t,bass,zoom,px;
  out float intensity;
  mat2 turn(float a){return mat2(cos(a),sin(a),-sin(a),cos(a));}
  void main(){
    int id=gl_VertexID/180, k=gl_VertexID%180;
    float n=float(id), u=float(k%18)*.34906585, v=float(k/18)/9.*2.-1.;
    vec2 circle=vec2(cos(u),sin(u));
    vec3 p;
    if(id%4==0){
      vec2 face=vec2(float(k%6)/5.,float(k%30/6)/4.)*2.-1.;
      p=vec3(face,k%60<30?1.:-1.);
      if(k>=120) p=p.zxy;
      else if(k>=60) p=p.yzx;
    }else if(id%4==1) p=vec3(circle,v);
    else if(id%4==2){
      float r=1.-float(k%45/5)/9.;
      p=vec3(turn(float(k/45)*1.5707963)*vec2(r,r*(float(k%5)*.4-1.)),1.3-2.6*r);
    }else{
      float b=float(k/18)*.62831853;
      p=vec3(circle*(1.+.28*cos(b)),.28*sin(b));
    }
    p.xy=turn(n+t*.094)*p.xy;
    p.yz=turn(n*4.+t*.17)*p.yz;
    p.xz=turn(n*2.-t*.13)*p.xz;
    float a=n*.5235988+.09*sin(.12*t+n);
    float depth=2.4+mod(n*1.73,3.6)+.22*sin(t*.32+n);
    vec2 center=vec2(cos(a),sin(a))*(.36+.055*sin(n*7.))*size/min(size.x,size.y);
    vec3 world=vec3(center*depth,depth)+p*.245*(1.+.095*bass);
    vec2 ndc=2.*world.xy*min(size.x,size.y)/size*zoom;
    gl_Position=vec4(ndc,0.,world.z);
    gl_PointSize=max(1.5,px*8./world.z);
    intensity=min(1.,2.65/world.z);
  }`;
  const pointFragment=`#version 300 es
  precision highp float;
  in float intensity;
  out vec4 color;
  void main(){
    float alpha=1.-smoothstep(.24,.5,length(gl_PointCoord-.5));
    color=vec4(vec3(intensity),alpha);
  }`;
  let points;
  let gl, canvas, program, bins, active=false, playing=false, style='lumiere';
  let raf=0,last=0,t=0,bass=0,baseline=0,pulse=0,scan=0,spin=0,target=0,velocity=0;
  const uniforms={};
  function compile(vs,fs,keys){
    const handle=gl.createProgram();
    for(const [type,source] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){
      const shader=gl.createShader(type);
      gl.shaderSource(shader,source);
      gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) console.warn(gl.getShaderInfoLog(shader));
      gl.attachShader(handle,shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(handle);
    if(!gl.getProgramParameter(handle,gl.LINK_STATUS)){
      console.warn(gl.getProgramInfoLog(handle));
      gl.deleteProgram(handle);
      return null;
    }
    for(const key of Object.keys(keys)) keys[key]=gl.getUniformLocation(handle,key);
    return handle;
  }
  const pointKeys={size:null,t:null,bass:null,px:null,zoom:null};
  function setup(){
    for(const key of ['size','mode','px','t','pulse','bass','spin','scan','progress','angle','camera']) uniforms[key]=null;
    program=compile(vertex,fragment,uniforms);
    points=compile(pointVertex,pointFragment,pointKeys);
    canvas.hidden=!program;
    canvas.parentElement.classList.toggle('ready',!!program);
  }
  function init(){
    canvas=document.createElement('canvas');
    document.getElementById('pvGpuHost').append(canvas);
    gl=canvas.getContext('webgl2',{alpha:false,antialias:false,preserveDrawingBuffer:true});
    if(!gl){canvas.hidden=true;return;}
    canvas.addEventListener('webglcontextlost',e=>{
      e.preventDefault();
      canvas.parentElement.classList.remove('ready');
      canvas.hidden=true;
      program=points=null;
      stop();
      if(typeof syncStageFluid==='function') syncStageFluid();
    });
    canvas.addEventListener('webglcontextrestored',()=>{
      setup();
      if(!program) return;
      sync(active,playing,style);
      if(typeof syncStageFluid==='function') syncStageFluid();
    });
    setup();
  }
  function sample(dt){
    const node=typeof analyser==='undefined'?null:analyser;
    if(!node?.frequencyBinCount) return;
    if(bins?.length!==node.frequencyBinCount) bins=new Uint8Array(node.frequencyBinCount);
    node.getByteFrequencyData(bins);
    const count=Math.max(1,Math.ceil(400*bins.length/(node.context?.sampleRate||48000)));
    let low=0;
    for(let i=0;i<count;i++) low+=bins[i]/(255*count);
    bass+=(low-bass)*(1-Math.exp(-12*dt));
    if(low>baseline+.18 && pulse<.38) pulse=Math.min(1,(low-baseline)*2);
    baseline+=(low-baseline)*(1-Math.exp(-4*dt));
  }
  function beat(value=1){
    pulse=value;
    scan=1;
    target+=Math.PI/18;
  }
  let progress=0;
  function setProgress(value){
    const next=Number.isFinite(value)?Math.max(0,Math.min(1,value)):0;
    if(next===progress) return;
    progress=next;
    if(program && style==='clock' && !playing && visible()) draw();
  }
  function draw(){
    const ratio=Math.min(devicePixelRatio,1.5,1920/innerWidth);
    const w=Math.round(innerWidth*ratio), h=Math.round(innerHeight*ratio);
    if(canvas.width!==w || canvas.height!==h){
      canvas.width=w;
      canvas.height=h;
      gl.viewport(0,0,w,h);
    }
    if(style==='prism3d' && points){
      gl.clearColor(6/255,6/255,8/255,1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(points);
      gl.uniform2f(pointKeys.size,w,h);
      gl.uniform1f(pointKeys.t,t);
      gl.uniform1f(pointKeys.px,ratio);
      gl.uniform1f(pointKeys.bass,bass);
      gl.uniform1f(pointKeys.zoom,pvView.zoom);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.POINTS,0,12*180);
      gl.disable(gl.BLEND);
      return;
    }
    gl.useProgram(program);
    gl.uniform1f(uniforms.angle,style==='loop'?pvBladeAngle():0);
    gl.uniform3f(uniforms.camera,pvView.x,-pvView.y,pvView.zoom);
    gl.uniform2f(uniforms.size,w,h);
    gl.uniform1i(uniforms.mode,style==='clock'?1:style==='loop'?2:style==='sonnet'?3:0);
    gl.uniform1f(uniforms.px,Math.max(1,ratio));
    gl.uniform1f(uniforms.t,t);
    gl.uniform1f(uniforms.bass,bass);
    gl.uniform1f(uniforms.pulse,pulse);
    gl.uniform1f(uniforms.spin,spin);
    gl.uniform1f(uniforms.scan,scan);
    if(style==='clock') gl.uniform1f(uniforms.progress,progress);
    gl.drawArrays(gl.TRIANGLES,0,3);
  }
  function visible(){
    const stage=document.getElementById('vinylStage');
    return active && stage.classList.contains('open') && stage.dataset.mode==='pv'
      && !document.hidden && !document.body.matches('.window-hidden,.is-resizing');
  }
  function stop(){
    cancelAnimationFrame(raf);
    raf=last=0;
  }
  function frame(now){
    if(!playing || !visible()){stop();return;}
    raf=requestAnimationFrame(frame);
    if(last && now-last<15.8) return;
    const dt=last?Math.min(.05,(now-last)/1000):1/60;
    last=now;
    t+=dt;
    scan=Math.max(0,scan-dt*1.55);
    pulse*=Math.exp(-dt*2.35);
    sample(dt);
    for(let i=0;i<4;i++){
      velocity+=((target-spin)*390-velocity*26)*dt/4;
      spin+=velocity*dt/4;
    }
    draw();
  }
  function sync(on,play,mode='lumiere'){
    active=on;
    playing=play;
    style=mode;
    if(!program || !visible()){stop();return;}
    if(!playing){
      stop();
      draw();
    }else if(!raf) raf=requestAnimationFrame(frame);
  }
  return {init,sync,beat,setProgress};
})();
function initPvGpu(){pvGpu.init();}
function syncPvGpu(active,playing,style){pvGpu.sync(active,playing,style);}
function triggerPvGpuBeat(value){pvGpu.beat(value);}
