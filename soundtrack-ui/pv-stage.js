'use strict';

const pvStyleKey = 'soundtrack.stage.pvStyle';
const pv = {
  root: null, playing: false, frame: 0,
  units: [], segments: new Intl.Segmenter(undefined, {granularity: 'grapheme'})
};

function initPvStage() {
  if (pv.root) return;
  pv.root = $('#pvStage');
  pv.main = $('#pvMain');
  pv.clockRight = $('#pvClockRight');
  for (const event of ['durationchange','seeked','timeupdate']) audio.addEventListener(event, updatePvClock);
  pv.dots = $('#pvInterlude');
  if (typeof initPvGpu === 'function') initPvGpu();
  pv.buttons = document.querySelectorAll('#pvStyleBar button');
  for (const button of pv.buttons) button.onclick = () => setPvStyle(button.dataset.pvStyle);
  let saved;
  try { saved = localStorage.getItem(pvStyleKey); } catch {}
  setPvStyle(saved, false);
  document.addEventListener('visibilitychange', syncPvMotion);
  new MutationObserver(syncPvMotion).observe(document.body, {attributeFilter: ['class']});
  window.addEventListener('resize', () => { pv.layoutDirty = true; syncPvMotion(); });
  syncPvPlayback(document.body.classList.contains('is-playing'));
}

function setPvStyle(style, persist = true) {
  if (!['lumiere', 'sonnet', 'prism3d', 'clock', 'loop'].includes(style)) style = 'lumiere';
  Object.assign(pvView,{x:0,y:0,zoom:1,angle:Math.PI/4});
  pv.speed={x:0,y:0,zoom:0};
  pv.layoutDirty=false;
  pv.main.style.transform = '';
  pv.root.dataset.pvStyle = style;
  for (const button of pv.buttons) {
    button.setAttribute('aria-pressed', String(button.dataset.pvStyle === style));
  }
  if (persist) {
    try { localStorage.setItem(pvStyleKey, style); } catch {}
  }
  pv.lines = null;
  syncPvMotion();
  if (!pv.root.hidden) syncLyric(audio.currentTime);
}

function syncPvPlayback(playing) {
  if (!pv.root) return;
  pv.playing = playing;
  const active = isVinylStageOpen() && $('#vinylStage').dataset.mode === 'pv';
  const entering = active && pv.root.hidden;
  pv.root.hidden = !active;
  syncPvMotion();
  if (entering) {
    pv.lines = null;
    syncLyric(audio.currentTime);
  }
}

function pvCharacters(line, title) {
  const chars = [];
  const words = line?.desktopWords;
  const fallback = line?.row.querySelector('.lyric-main')?.textContent || title;
  for (const word of words?.length ? words : [{text: fallback}]) {
    const pieces = Array.from(pv.segments.segment(word.text), part => part.segment);
    const start = word.t ?? chars.at(-1)?.end ?? line?.t ?? 0;
    const step = ((word.end ?? start) - start) / pieces.length;
    pieces.forEach((text, i) => chars.push({text, t:start+i*step, end:start+(i+1)*step}));
  }
  return chars;
}

function pvText(line) {
  return line?.desktopWords?.map(w => w.text).join('') || line?.row.querySelector('.lyric-main')?.textContent || '';
}

function renderPvLine(lines, index, track) {
  const line = lines[index];
  const title = track?.song_name || $('#npTitle').textContent || '声轨';
  const artist = track?.singers || $('#npArtist').textContent || '未知艺人';
  const style = pv.root.dataset.pvStyle;
  const chars = pvCharacters(line, title);
  if (line && chars.length && !chars.some(c => c.end > c.t)) {
    const end = line.end > line.t ? line.end : lines[index+1]?.t ?? line.t+4;
    const step = (end-line.t)/chars.length;
    chars.forEach((c,i) => {
      c.t = line.t+i*step;
      c.end = c.t+step;
    });
  }
  const text = chars.map(c => c.text).join('');
  pv.root.classList.toggle('instrumental', !line);
  pv.root.classList.toggle('vertical', !!line && style === 'lumiere' && index % 2 === 1 &&
    chars.length <= 14 && /[\p{Script=Han}\p{Script=Kana}\p{Script=Hira}\p{Script=Hangul}]/u.test(text));
  const phrase = document.createElement('div');
  phrase.className = 'pv-phrase';
  let word;
  for (const char of chars) {
    // Merge across timing boundaries, including separately timed syllables.
    if (/^[\p{Script=Latin}\p{N}'’]/u.test(char.text)) {
      if (!word) {
        word = document.createElement('span');
        word.className = 'pv-word';
        phrase.append(word);
      }
    } else word = null;
    char.el = document.createElement('span');
    char.el.className = 'pv-char';
    char.el.textContent = char.text;
    (word || phrase).append(char.el);
  }
  pv.units = line ? chars : [];
  if(!line) pv.main.style.transform='';
  if(line && style==='sonnet') composeSonnet(phrase,index);
  if(line && style==='loop') composeOrbit(phrase,lines,index);
  pv.main.replaceChildren(phrase);
  if (style === 'clock') $('#pvClockLeft').textContent = title + ' · ' + artist;
  $('#pvWatermark').textContent = line ? text : '';
  $('#pvTrans').textContent = line
    ? Array.from(line.row.querySelectorAll('.lyric-translation'), el => el.textContent).join(' · ') : artist;
  $('#pvTrackTag').textContent = '';
  for (const [id, other] of [['#pvPrev', lines[index-1]], ['#pvNext', lines[index+1]]]) {
    const button = $(id);
    button.hidden = !line || !other || (style !== 'prism3d' && style !== 'clock');
    button.textContent = pvText(other);
    button.onclick = other ? () => seekPlayback(Math.max(0,other.t)) : null;
  }
  Object.assign(pv,{lines,index,track,line,layoutDirty:true});
}

function composeSonnet(phrase,index){
  const nodes=Array.from(phrase.children);
  let remaining=nodes.filter(n=>n.textContent.trim()).length;
  const count=Math.min(remaining,Math.max(2,Math.min(4,Math.ceil(pv.units.length/4))));
  const spots=[[-.105,-.07,.185,.48],[.235,-.08,.078,.41],
    [.015,.19,.091,.42],[-.36,.115,.053,.3]];
  pv.blocks=[];
  let cursor=0;
  for(let i=0;i<count;i++){
    const [dx,y,size,limit]=spots[i], x=index%2?-dx:dx;
    const el=document.createElement('span');
    el.className='pv-block';
    let take=Math.ceil(remaining/(count-i));
    remaining-=take;
    while(cursor<nodes.length && (take || !nodes[cursor].textContent.trim())){
      const node=nodes[cursor++];
      el.append(node);
      if(node.textContent.trim()) take--;
    }
    const first=pv.units.find(u=>el.contains(u.el));
    el.style.left=x*100+'vmin';
    el.style.top=y*100+'vmin';
    phrase.append(el);
    pv.blocks.push({el,x,y,size,limit,t:first.t});
  }
}

function composeOrbit(phrase,lines,index){
  function tail(other,previous){
    const chars=pvCharacters(other,'');
    const limit=8;
    const units=previous?chars.slice(-limit):chars.slice(0,limit);
    const group=document.createElement('span');
    group.setAttribute('aria-hidden','true');
    for(const u of units){
      u.el=document.createElement('span');
      u.el.textContent=u.text;
      u.el.className='pv-char echo';
      group.append(u.el);
    }
    if(previous) phrase.prepend(group);
    else phrase.append(group);
    return units;
  }
  const before=tail(lines[index-1],true), after=tail(lines[index+1],false);
  if(before.length && pv.units.length) pv.units[0].gapBefore=true;
  if(after.length) after[0].gapBefore=true;
  pv.orbit=[...before,...pv.units,...after];
  pv.orbitEnd=lines[index+1]?.t;
}

function paintOrbit(time){
  const units=pv.units, first=units[0], last=units.at(-1);
  const unit=Math.min(innerWidth,innerHeight), radius=.44*unit;
  // Interpolate between vocal midpoints, including rests between words.
  // Meet at the middle of the gap when the active line changes.
  let left=first.gapBefore ? first.center-(first.advance+pv.orbitGap)/2 : first.center-.0445*unit;
  let start=first.t, end=Math.max(last.end,pv.orbitEnd??last.end);
  let right=last.center+(pv.orbitEnd==null ? .0445*unit : (last.advance+pv.orbitGap)/2);
  for(const u of units){
    const mid=(u.t+u.end)/2;
    if(mid>time){right=u.center;end=mid;break;}
    left=u.center;
    start=mid;
  }
  const pos=left+(right-left)*Math.max(0,Math.min(1,(time-start)/Math.max(.001,end-start)));
  pvView.angle=pvBladeAngle();
  pv.main.style.transform='rotate('+(pvView.angle-Math.PI/2)+'rad)';
  // Slide a partial turn over the full lyric without wrapping its ends together.
  const maxAngle=Math.PI*.78;
  for(const u of pv.orbit){
    const a=(u.center-pos)/radius;
    const hidden=Math.abs(a)>=maxAngle;
    if(hidden!==u.hidden){
      u.hidden=hidden;
      u.el.style.visibility=hidden?'hidden':'visible';
    }
    if(hidden) continue;
    // At the sides the projected spacing is mostly vertical.
    const z=Math.cos(a), sin=Math.sin(a);
    const scale=Math.min(1+.32*z,1.25*Math.max(Math.abs(z),.25*Math.abs(sin)));
    const x=radius*sin;
    const y=.14*unit*(1-z);
    const bloom=Math.exp(-95*a*a);
    const opacity=(z>0 ? .25+.75*z : .25+.13*z)*Math.min(1,(maxAngle-Math.abs(a))*4);
    u.el.style.transform=`translate3d(${x}px,${y}px,${z*unit*.16}px) translate(-50%,-50%) scale(${scale})`;
    u.el.style.opacity=opacity;
    u.el.style.setProperty('--bloom',bloom<.002?0:bloom.toFixed(3));
  }
}

function paintCamera(style,time,dt){
  if(style==='sonnet' && pv.blocks?.length){
    const blocks=pv.blocks;
    let i=0;
    while(i+1<blocks.length && blocks[i+1].t<=time) i++;
    const b=blocks[i];
    if(pv.focus!==b){
      pv.focus?.el.classList.remove('focus');
      b.el.classList.add('focus');
      pv.focus=b;
    }
    const progress=Math.min(1,Math.max(0,(time-b.t)/Math.max(.1,(blocks[i+1]?.t??pv.units.at(-1).end)-b.t)));
    const target={x:-b.x*.55,y:-b.y*.62,zoom:(i?1.13:1)+.045*progress};
    for(const key of ['x','y','zoom']){
      for(let j=0;j<4;j++){
        pv.speed[key]+=((target[key]-pvView[key])*125-pv.speed[key]*17)*dt/4;
        pvView[key]+=pv.speed[key]*dt/4;
      }
    }
    pv.main.style.transform=`translate(${100*pvView.x}vmin,${100*pvView.y}vmin) scale(${pvView.zoom})`;
  }else if(style==='prism3d'){
    const age=Math.max(0,time-pv.line.t);
    pvView.zoom=1+.095*Math.exp(-3.6*age)*Math.sin(8*age);
    const untilNext=(pv.lines[pv.index+1]?.t??Infinity)-time;
    pv.root.style.setProperty('--distance-fade',Math.max(0,Math.min(1,age*3,untilNext*3)));
    pv.main.style.transform=`perspective(95vmin) rotateY(${5*Math.sin(time*.37)}deg) rotateX(-4deg) scale(${pvView.zoom})`;
  }
}

function fitPvText() {
  const main = pv.main;
  const style = pv.line && pv.root.dataset.pvStyle;
  if (style === 'loop') {
    main.style.fontSize = '8vmin';
    let distance=0;
    const unit=Math.min(innerWidth,innerHeight);
    const minAdvance=.064*unit;
    pv.orbitGap=6*minAdvance;
    for(const u of pv.orbit){
      if(u.gapBefore) distance+=pv.orbitGap;
      u.advance=Math.max(minAdvance,u.el.offsetWidth*1.32+unit*.006);
      u.center=distance+u.advance/2;
      distance+=u.advance;
    }
  } else if(style==='sonnet'){
    main.style.fontSize='';
    const unit=Math.min(innerWidth,innerHeight);
    for(const b of pv.blocks||[]) b.el.style.fontSize=b.size*unit+'px';
    const sizes=(pv.blocks||[]).map(({el,size,limit})=>
      size*unit*Math.min(1,limit*unit/Math.max(1,el.offsetWidth,el.offsetHeight)));
    sizes.forEach((size,i)=>pv.blocks[i].el.style.fontSize=size+'px');
  } else if (pv.root.dataset.pvStyle === 'clock') {
    const radius = Math.min(innerHeight*.365, innerWidth*.245);
    let low=1, high=radius*.205;
    while (high-low>.25) {
      const size=(low+high)/2;
      main.style.fontSize=size+'px';
      if (main.scrollWidth<=main.clientWidth && main.scrollHeight<=radius*.37) low=size;
      else high=size;
    }
    main.style.fontSize=low+'px';
    pv.root.style.setProperty('--clock-half-line',main.offsetHeight/2+'px');
  } else {
    let low=1, high=Math.min(innerHeight,innerWidth)*(style==='prism3d' ? .103 : style ? .14 : .085);
    while (high-low>1) {
      const size=(low+high)/2;
      main.style.fontSize=size+'px';
      if (main.scrollWidth<=innerWidth*.84 && main.scrollHeight<=innerHeight*.56) low=size;
      else high=size;
    }
    main.style.fontSize=low+'px';
  }
  pv.layoutDirty=false;
}

function paintPvText(time,dt=0) {
  const style=pv.root.dataset.pvStyle;
  if(!pv.units.length) return;
  if(style==='loop') return paintOrbit(time);
  paintCamera(style,time,dt);
  for (const u of pv.units) {
    const progress = u.end>u.t ? Math.min(1,Math.max(0,(time-u.t)/(u.end-u.t))) : +(time>=u.t);
    const fill=Math.round(progress*100);
    if (fill===u.fill) continue;
    u.fill=fill;
    u.el.style.setProperty('--fill',fill+'%');
    u.el.classList.toggle('singing',fill>0 && fill<100);
  }
}

function syncPvLyric(lines,index,time,track) {
  if (!pv.root || pv.root.hidden) return;
  if (pv.lines!==lines || pv.index!==index || pv.track!==track) {
    const next=pv.track!==track || pv.line!==lines[index];
    renderPvLine(lines,index,track);
    syncPvMotion();
    if (next && pv.moving && pv.line) triggerPvGpuBeat(1);
  }
  if (document.body.matches('.is-resizing,.window-hidden') || document.hidden) return;
  if (pv.layoutDirty) fitPvText();
  const start=lines[index]?.end ?? 0, stop=lines[index+1]?.t;
  const gap=stop-start>=4 && time>=start && time<stop;
  pv.dots.hidden=!gap;
  pv.timeOffset=time-audio.currentTime;
  if (gap) pv.dots.style.setProperty('--progress',(time-start)/(stop-start));
  paintPvText(time);
}

function pvClockTime(seconds) {
  return String(Math.floor(seconds/60)).padStart(2,'0') + ':' + String(seconds%60).padStart(2,'0');
}

function updatePvClock() {
  if (pv.root.hidden || pv.root.dataset.pvStyle!=='clock') return;
  const current=Math.max(0,audio.currentTime || 0);
  const duration=Number.isFinite(audio.duration) && audio.duration>0 ? audio.duration : 0;
  pvGpu.setProgress(duration ? current/duration : 0);
  const second=Math.floor(current), total=Math.floor(duration);
  if (second===pv.second && total===pv.total) return;
  pv.second=second;
  pv.total=total;
  pv.clockRight.textContent=pvClockTime(second)+' / '+pvClockTime(total);
}

function syncPvMotion() {
  const active=!pv.root.hidden && isVinylStageOpen() && $('#vinylStage').dataset.mode==='pv';
  pv.moving=active && pv.playing && !document.hidden &&
    !document.body.matches('.window-hidden,.is-resizing');
  pv.root.classList.toggle('still',!pv.moving);
  const style=pv.root.dataset.pvStyle;
  if (active && style==='clock') updatePvClock();
  if (pv.moving && (style==='clock' || (pv.line && ['loop','sonnet','prism3d'].includes(style)))) {
    if (!pv.frame) pv.frame=requestAnimationFrame(stepPvLoop);
  } else {
    pv.lastFrame=0;
    cancelAnimationFrame(pv.frame);
    pv.frame=0;
  }
  if (active && pv.layoutDirty && !document.hidden && !document.body.matches('.window-hidden,.is-resizing')) {
    fitPvText();
    paintPvText(audio.currentTime+(pv.timeOffset||0));
  }
  syncPvGpu(active,pv.playing,pv.root.dataset.pvStyle);
}

function stepPvLoop(now) {
  if (!pv.moving || document.hidden || document.body.matches('.window-hidden,.is-resizing')) {
    pv.frame=0;
    return;
  }
  const dt=pv.lastFrame?Math.min(.05,(now-pv.lastFrame)/1000):1/60;
  pv.lastFrame=now;
  if (pv.root.dataset.pvStyle==='clock') updatePvClock();
  paintPvText(audio.currentTime+(pv.timeOffset || 0),dt);
  pv.frame=requestAnimationFrame(stepPvLoop);
}
