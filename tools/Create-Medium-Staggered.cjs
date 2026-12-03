const fs=require('node:fs'),assert=require('node:assert/strict');
const {LocalTraining,geometry}=require('../electron-app/src/local-training');
const bedpost=process.argv.includes('--bedpost-8000');
const base=require('../scenarios/FL110/CYYZ-West-70-Default-1-FL110.json');
const pick=star=>base.aircraft.filter(a=>a.procedures[0]===star);
const north=pick('BOXUM7'),south=[pick('LINNG3'),pick('NUBER6')];
const aircraft=Array.from({length:20},(_,i)=>{
 const k=Math.floor(i/2),a=i%2?south[k%2][Math.floor(k/2)]:north[k];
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
function measure(){
 const sim=new LocalTraining();sim.load(scenario);
 const events=new Map();
 for(let t=2;t<=6000&&events.size<20;t+=2){
  sim.tick(2);
  for(const a of sim.aircraft)if(!events.has(a.callsign)&&a.active&&a.navigation==='heading'&&a.navigationNotice?.includes('discontinuity'))events.set(a.callsign,t);
 }
 assert.equal(events.size,20);return aircraft.map(a=>events.get(a.callsign));
}
const transit=measure(),start=Math.max(...transit.map((t,i)=>t-i*60));
aircraft.forEach((a,i)=>a.spawnTime=start+i*60-transit[i]);
const events=measure(),gaps=events.slice(1).map((t,i)=>t-events[i]);
assert(gaps.every(t=>Math.abs(t-60)<=4));assert.equal(new Set(aircraft.map(a=>a.callsign)).size,20);
aircraft.sort((a,b)=>a.spawnTime-b.spawnTime);
for(const file of process.argv.slice(2).filter(f=>f!=='--bedpost-8000'))fs.writeFileSync(file,JSON.stringify(scenario,null,2)+'\n',{flag:'wx'});
console.log({start,end:events.at(-1),minGap:Math.min(...gaps),maxGap:Math.max(...gaps)});
