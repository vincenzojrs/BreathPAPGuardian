// SPDX-License-Identifier: GPL-3.0-or-later
// Barre per notte. Il canvas è largo quanto l'area visibile: a scorrere è il contenitore.
const HEIGHT=300,TOP=16,BASE=262,LABEL=78;

// host: elemento che scorre. onHover(key|null) e onSelect(key|null).
export function createChart({host,onHover,onSelect}){
 const track=document.createElement('div'),canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
 track.append(canvas);host.replaceChildren(track);
 let keys=[],series=[],selected=null,group=1,width=0,right=0,drawnLeft=-1,frame=0,visible=false,changed=false,stale=false;

 // Più richieste nello stesso fotogramma fanno un disegno solo. A vista nascosta si aspetta che ricompaia.
 function request(){
  stale=true;
  if(visible&&!frame)frame=requestAnimationFrame(()=>{frame=0;if(visible)draw();});
 }
 function layout(){
  width=host.clientWidth;group=Math.max(50,series.length*15+20,width/keys.length);
  track.style.width=keys.length*group+'px';canvas.style.width=width+'px';
  // Resta ferma la notte sul bordo destro, anche se cambia la larghezza delle barre.
  host.scrollLeft=right*group-width;
  changed=false;
 }
 function draw(){
  stale=false;
  if(!keys.length)return;
  if(changed||width!==host.clientWidth)layout();
  const dpr=devicePixelRatio||1,left=drawnLeft=host.scrollLeft,css=getComputedStyle(host);
  const w=Math.round(width*dpr),h=Math.round(HEIGHT*dpr);
  if(canvas.width!==w)canvas.width=w;if(canvas.height!==h)canvas.height=h;
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,width,HEIGHT);
  const first=Math.max(0,Math.floor(left/group)-1),last=Math.min(keys.length,Math.ceil((left+width)/group)+1),x=i=>i*group-left;
  if(selected!==null){ctx.fillStyle=css.getPropertyValue('--selected');ctx.fillRect(x(keys.indexOf(selected)),0,group,HEIGHT);}
  ctx.fillStyle=css.getPropertyValue('--line');
  for(let j=0;j<=4;j++)ctx.fillRect(0,BASE-j*(BASE-TOP)/4,width,1);
  const bar=Math.min(19,(group-12)/series.length);
  series.forEach(({color,values,lo,hi},n)=>{
   const y=v=>BASE-(v-lo)/(hi-lo||1)*(BASE-TOP),zero=y(0);
   ctx.fillStyle=color;
   for(let i=first;i<last;i++){
    if(values[i]===null)continue;
    // Due pixel anche per lo zero: si distingue da un valore assente.
    ctx.fillRect(x(i)+group/2+(n-series.length/2)*bar,Math.min(zero,y(values[i])),bar,Math.max(2,Math.abs(zero-y(values[i]))));
   }
  });
  ctx.fillStyle=css.color;ctx.font='11px system-ui';ctx.textAlign='center';
  const step=Math.ceil(LABEL/group);
  for(let i=first;i<last;i++)if(i%step===0)ctx.fillText(keys[i],Math.max(LABEL/2-left,Math.min(keys.length*group-left-LABEL/2,x(i)+group/2)),BASE+22);
 }

 function select(key){if(key===selected)return;selected=key;onSelect(key);request();}
 const at=e=>keys[Math.max(0,Math.min(keys.length-1,Math.floor((e.clientX-host.getBoundingClientRect().left+host.scrollLeft)/group)))];
 // Scorrendo o usando la tastiera la notte sotto il puntatore fermo non conta più.
 host.onscroll=()=>{if(host.scrollLeft===drawnLeft)return;onHover(null);right=(host.scrollLeft+host.clientWidth)/group;request();};
 canvas.onpointermove=e=>onHover(at(e));
 canvas.onpointerleave=()=>onHover(null);
 canvas.onclick=e=>select(at(e));
 host.onkeydown=e=>{
  const now=selected===null?keys.length:keys.indexOf(selected),i={ArrowLeft:now-1,ArrowRight:now+1,Home:0,End:keys.length-1}[e.key];
  if(i===undefined||e.altKey||e.ctrlKey||e.metaKey)return;
  e.preventDefault();onHover(null);
  const next=Math.max(0,Math.min(keys.length-1,i));
  if(next*group<host.scrollLeft)host.scrollLeft=next*group;
  else if((next+1)*group>host.scrollLeft+width)host.scrollLeft=(next+1)*group-width;
  select(keys[next]);
 };
 new ResizeObserver(()=>{if(host.clientWidth!==width)request();}).observe(host);
 addEventListener('resize',request);
 new IntersectionObserver(entries=>{visible=entries.at(-1).isIntersecting;if(visible&&stale)request();}).observe(host);

 // series: [{color, values, lo, hi}], un valore o null per notte. Con notti diverse si riparte dalle più recenti.
 return {show(view){
  if(view.keys.length!==keys.length||view.keys.some((k,i)=>k!==keys[i]))right=view.keys.length;
  ({keys,series}=view);changed=true;
  if(selected!==null&&!keys.includes(selected))select(null);
  request();
 }};
}
