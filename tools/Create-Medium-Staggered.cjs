const fs=require('node:fs'),assert=require('node:assert/strict');
const {LocalTraining,geometry}=require('../electron-app/src/local-training');
const mixed=process.argv.includes('--mixed');
const extended=mixed||process.argv.includes('--extended');
const bedpost=extended||process.argv.includes('--bedpost-8000');
const count=extended?30:20,spacing=extended?72:60;
const base=require('../scenarios/FL110/CYYZ-West-70-Default-1-FL110.json');
const pick=star=>base.aircraft.filter(a=>a.procedures[0]===star);
const north=pick('BOXUM7'),south=[pick('LINNG3'),pick('NUBER6')];
if(extended){
 for(const [i,callsign] of [[0,'ACA114'],[3,'WJA718'],[6,'POE423'],[5,'WJA1606'],[6,'POE427']])
  north.push({...north[i],callsign,squawk:String(2650+north.length)});
 north.reverse();south.forEach(rows=>rows.reverse());
}
if(mixed){
 let seed=71041;
 for(const rows of [north,...south])for(let i=rows.length-1;i>0;i--){
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  const j=seed%(i+1);[rows[i],rows[j]]=[rows[j],rows[i]];
 }
}
const aircraft=Array.from({length:count},(_,i)=>{
 const k=Math.floor(i/2);
 let a=i%2?south[k%2][Math.floor(k/2)]:north[k];
 if(mixed&&i===10)a=pick('IMEBA9').find(a=>a.callsign==='ACA409');
 if(mixed&&i===19)a=pick('RAGID6').find(a=>a.callsign==='AFR356');
 assert.equal(a.arrivalRunway,i%2?'24R':'23');
 assert(a.altitude===11000&&a.remarks.includes('/v/'));
 if(bedpost){
  const [first,second]=a.route.split(' '),fix=base.waypoints.find(w=>w.name===first);
  assert.equal(first,a.procedures[0].slice(0,-1));
  return {...a,lat:fix.lat,lon:fix.lon,heading:geometry(fix,base.waypoints.find(w=>w.name===second)).bearing,
   altitude:8000,speed:210,spawnTime:0,spawnFix:first};
 }
 return {...a,spawnTime:0};
});
const scenario={...base,name:'CYYZ West - Medium staggered downwinds - 23 and 24R',aircraft};
if(bedpost)scenario.name+=' - Bedpost 8000';
if(extended)scenario.name='CYYZ West - Staggered 30 - 23 and 24R - Bedpost 8000';
if(mixed)scenario.name='CYYZ West - Mixed sequence 30 - Two straight-ins at 8000';
function measure(mode='fixed',check=false){
 const sim=new LocalTraining();sim.automaticSpeedMode=mode;sim.load(scenario);
 const verko=scenario.waypoints.find(w=>w.name==='VERKO'),times=new Map();
 let min=Infinity;
 const events=new Map();
 for(let t=2;t<=6000&&events.size<count;t+=2){
  sim.tick(2);
  if(check){
   const near=[];
   for(const a of sim.aircraft)if(a.active&&a.arrivalRunway==='24R'&&a.route.includes('VERKO')){
    const d=geometry(a,verko).distance;
    if(d<12){
     if(d<(times.get(a.callsign)?.d??Infinity))times.set(a.callsign,{d,t});
     for(const b of near)min=Math.min(min,geometry(a,b).distance);
     near.push(a);
    }
   }
  }
  for(const a of sim.aircraft)if(!events.has(a.callsign)&&a.active&&a.navigation==='heading'&&a.navigationNotice?.includes('discontinuity'))events.set(a.callsign,t);
 }
 if(check){
  const t=[...times.values()].map(x=>x.t).sort((a,b)=>a-b);
  assert.equal(t.length,count/2-(mixed?1:0));
  console.log(mode,{min,shortestGap:Math.min(...t.slice(1).map((v,i)=>v-t[i]))});
  assert(min>5);
 }
 assert.equal(events.size,count);return aircraft.map(a=>events.get(a.callsign));
}
const transit=measure(),start=Math.max(...transit.map((t,i)=>t-i*spacing));
aircraft.forEach((a,i)=>a.spawnTime=start+i*spacing-transit[i]);
const events=measure('fixed',extended),gaps=events.slice(1).map((t,i)=>t-events[i]);
if(extended)measure('free',true);
assert(gaps.every(t=>Math.abs(t-spacing)<=4));assert.equal(new Set(aircraft.map(a=>a.callsign)).size,count);
assert.equal(new Set(aircraft.map(a=>a.squawk)).size,count);
aircraft.sort((a,b)=>a.spawnTime-b.spawnTime);
if(mixed)console.log(aircraft.map(a=>a.callsign+' '+a.spawnFix+' '+a.spawnTime));
for(const file of process.argv.slice(2).filter(f=>!f.startsWith('--')))fs.writeFileSync(file,JSON.stringify(scenario,null,2)+'\n',{flag:'wx'});
console.log({start,end:events.at(-1),minGap:Math.min(...gaps),maxGap:Math.max(...gaps)});
