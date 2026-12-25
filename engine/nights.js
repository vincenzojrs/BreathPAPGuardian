// SPDX-License-Identifier: GPL-3.0-or-later
// Notti dai file interpretati (ResMed e Philips), portato da web/core.js della v1.
const DAY=86400000;
// Giorno terapeutico: dalle 12 locali del dispositivo alle 12 successive.
export function nightKey(t){return new Date(t-12*3600000).toISOString().slice(0,10);}
export function unionIntervals(intervals){
 const result=[];
 for(const [a,b] of intervals.filter(([a,b])=>Number.isFinite(a)&&b>a).sort((a,b)=>a[0]-b[0])){
  const prev=result.at(-1);if(prev&&a<=prev[1])prev[1]=Math.max(prev[1],b);else result.push([a,b]);
 }
 return result;
}
function splitInterval(a,b,visit){
 while(a<b){const key=nightKey(a),end=Math.min(b,Date.parse(key+'T12:00:00Z')+DAY);visit(key,a,end);a=end;}
}
export function coverageSeconds(intervals,coverage){
 const covered=unionIntervals(coverage);let ms=0;
 for(const [a,b] of unionIntervals(intervals))for(const [c,d] of covered)ms+=Math.max(0,Math.min(b,d)-Math.max(a,c));
 return ms/1000;
}
// I tratti di intervals che coverage non copre, oltre 1 ms.
export function uncovered(intervals,coverage){
 const covered=unionIntervals(coverage),result=[];
 for(const [a,b] of intervals){
  let from=a;
  for(const [c,d] of covered){if(d<=from||c>=b)continue;if(c-from>1)result.push([from,c]);from=d;}
  if(b-from>1)result.push([from,b]);
 }
 return result;
}
export function buildNights(files){
 const nights=new Map(),get=k=>{
  if(!nights.has(k))nights.set(k,{key:k,channels:{},events:[],settings:{},summary:{},intervals:[],sessionSettings:[],eventCoverage:[]});
  return nights.get(k);
 };
 let device='PAP',identity={},rawSettings=[];
 const sorted=[...files].sort((a,b)=>a.imported-b.imported),sessions=new Map();
 for(const f of sorted){
  if(f.tags){if(f.tags.PNA){device=f.tags.PNA.replaceAll('_',' ');identity={...identity,...f.tags};}rawSettings.push({path:f.path,tags:f.tags});}
  const p=f.parsed;if(!p)continue;
  if(p.vendor==='Philips'){
   for(const session of p.sessions||[]){const key=session.id+':'+session.start,previous=sessions.get(key);sessions.set(key,previous?{...session,intervals:unionIntervals([...previous.intervals,...session.intervals])}:session);}
   for(const [a,b] of p.eventCoverage||[])splitInterval(a,b,(k,x,y)=>{const n=get(k);n.vendor='Philips';n.eventCoverage.push([x,y]);});
  }
  if(p.summary){
   for(let r=0;r<p.records;r++){
    const t=p.start+r*p.recordDuration*1000,k=nightKey(t),vals={};
    for(const s of p.signals){const v=Array.from(s.values.slice(r*s.samplesPerRecord,(r+1)*s.samplesPerRecord));vals[s.label]=v.length===1?v[0]:v;}
    if(!Number.isFinite(vals.Duration))continue;
    const n=get(k);n.summary=vals;n.settings=Object.fromEntries(Object.entries(vals).filter(([key])=>key.startsWith('S.')||key==='Mode'));
   }
   continue;
  }
  for(const s of p.signals){
   if(s.values.every(v=>!Number.isFinite(v))||/^(Pulse|SpO2)/.test(s.label)&&s.values.every(v=>v===-1))continue;
   let i=0;
   while(i<s.values.length){
    const t=s.start+i*s.dt*1000,k=nightKey(t),boundary=Date.parse(k+'T12:00:00Z')+DAY;
    // Gli intervalli step conservano la durata effettiva anche a cavallo delle 12.
    if(s.step){
     let j=i+1;while(j<s.values.length&&s.start+(j+1)*s.dt*1000<=boundary)j++;
     const end=s.start+j*s.dt*1000;
     if(end>boundary){
      splitInterval(t,end,(key,a,b)=>{const n=get(key);if(p.vendor)n.vendor=p.vendor;const ch=n.channels[s.label]||(n.channels[s.label]={label:s.label,unit:s.unit,segments:[]});ch.segments.push({...s,start:a,dt:(b-a)/1000,values:s.values.slice(i,i+1)});});i++;continue;
     }
     const n=get(k);if(p.vendor)n.vendor=p.vendor;const ch=n.channels[s.label]||(n.channels[s.label]={label:s.label,unit:s.unit,segments:[]});
     ch.segments.push({...s,start:t,values:i===0&&j===s.values.length?s.values:s.values.slice(i,j)});i=j;continue;
    }
    const j=Math.min(s.values.length,Math.max(i+1,Math.ceil((boundary-s.start)/(s.dt*1000))));
    const n=get(k);if(p.vendor)n.vendor=p.vendor;
    const part={...s,start:t,values:i===0&&j===s.values.length?s.values:s.values.slice(i,j)};delete part.samplesPerRecord;
    const ch=n.channels[s.label]||(n.channels[s.label]={label:s.label,unit:s.unit,segments:[]});
    const duplicate=ch.segments.findIndex(q=>q.start===part.start);if(duplicate>=0)ch.segments[duplicate]=part;else ch.segments.push(part);i=j;
   }
  }
  for(const e of p.events){if(e.text==='Recording starts')continue;const n=get(nightKey(e.time));if(p.vendor)n.vendor=p.vendor;if(!n.events.some(x=>x.time===e.time&&x.text===e.text&&x.duration===e.duration))n.events.push(e);}
 }
 for(const s of sessions.values()){
  const keys=new Set();
  for(const [a,b] of s.intervals)splitInterval(a,b,(k,x,y)=>{get(k).intervals.push([x,y]);keys.add(k);});
  if(!keys.size)keys.add(nightKey(s.start));
  for(const k of keys){const n=get(k);n.vendor='Philips';n.hasTherapySummary=true;n.sessionSettings.push(s);}
 }
 for(const n of nights.values()){
  n.device=device;
  for(const ch of Object.values(n.channels)){
   ch.segments.sort((a,b)=>a.start-b.start);let end=-Infinity;
   ch.segments=ch.segments.flatMap(s=>{const cut=Math.max(0,Math.ceil((end-s.start)/(s.dt*1000)));if(cut>=s.values.length)return [];const p=cut?{...s,start:s.start+cut*s.dt*1000,values:s.values.slice(cut)}:s;end=p.start+p.values.length*p.dt*1000;return [p];});
  }
  const primary=n.channels['Flow.40ms']||n.channels['PRS1.Flow']||n.channels['Press.2s']||Object.values(n.channels)[0];
  if(!n.hasTherapySummary)n.intervals=primary?primary.segments.map(s=>[s.start,s.start+s.dt*s.values.length*1000]):[];
  n.intervals=unionIntervals(n.intervals);n.usage=n.intervals.reduce((a,[x,y])=>a+(y-x)/3600000,0);
  if(!primary&&!n.hasTherapySummary&&Number.isFinite(n.summary.Duration))n.usage=n.summary.Duration/60;
  n.origin=n.intervals[0]?.[0]||Date.parse(n.key+'T12:00:00Z');n.end=n.intervals.at(-1)?.[1]||n.origin+DAY;
  if(n.vendor==='Philips'){
   n.sessionSettings.sort((a,b)=>a.start-b.start);n.settings=n.sessionSettings.at(-1)?.settings||{};
   n.summary={SessionCount:n.sessionSettings.length,MaskOnMinutes:n.usage*60};
   n.eventCoverage=unionIntervals(n.eventCoverage);n.eventCoverageSeconds=coverageSeconds(n.intervals,n.eventCoverage);
   n.eventsComplete=!!n.hasTherapySummary&&n.usage>0&&n.usage*3600-n.eventCoverageSeconds<=1;
  }
  n.events.sort((a,b)=>a.time-b.time);
 }
 return {nights:[...nights.values()].sort((a,b)=>a.key.localeCompare(b.key)),device,identity,rawSettings};
}
