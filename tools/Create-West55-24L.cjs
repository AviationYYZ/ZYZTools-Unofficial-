const fs=require('node:fs'),assert=require('node:assert/strict');
const {LocalTraining,geometry,move}=require('../electron-app/src/local-training');
const base=require('../scenarios/FL110/CYYZ-West-70-Default-1-FL110.json');
const library=require('../electron-app/src/training-routes').builtInStars;
const points=new Map([...library.fixes,...base.waypoints].map(w=>[w.name,w]));
const aircraft=[],used=new Set();
let seed=241223;
const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
const pool=star=>base.aircraft.filter(a=>a.procedures[0]===star);
const pools={};
for(const name of ['LINNG3','NUBER6','BOXUM7','RAGID6','IMEBA9']){
 const list=pool(name).filter(a=>a.type!=='A388');
 if(name==='LINNG3'){
  for(const [i,cs] of [[2,'ACA1651'],[3,'ACA1671'],[4,'ACA1655'],[5,'ACA1017'],[6,'ACA1027'],[7,'POE528'],[8,'POE508'],[9,'WJA1117'],[10,'WJA1041'],[11,'DAL2819'],[1,'AAL1572']])
   list.push({...list[i],callsign:cs});
 }
 for(let i=list.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[list[i],list[j]]=[list[j],list[i]];}
 pools[name]=list;
}
function add(star,rwy,slot){
 const a=pools[star].pop();
 const names=star==='RAGID6'?['RAGID','DENKA','AMILU','LISDU','KIREX']:library.procedures.find(p=>p.name===star&&p.runway===rwy).fixes;
 names.forEach(n=>{assert(points.has(n),n);used.add(n);});
 const [first,second]=names.map(n=>points.get(n));
 const plan=first.name+' '+star+' CYYZ/'+rwy;
 assert(a.remarks.includes('/v/'));
 const straight=['IMEBA9','RAGID6'].includes(star);
 const inbound=geometry(first,second).bearing;
 const start=straight?first:move(first,10,(inbound+180)%360);
 assert(Math.abs(geometry(start,first).distance-(straight?0:10))<.001);
 aircraft.push({...a,route:names.join(' '),flightPlanRoute:plan,compiledPlan:plan,arrivalRunway:rwy,compiledRunway:rwy,
  lat:start.lat,lon:start.lon,heading:straight?inbound:geometry(start,first).bearing,spawnFix:straight?first.name:'',spawnTime:0,
  scratchpad:rwy==='23'?' N':' L',squawk:(1025+aircraft.length).toString(8),altitude:straight?8000:11000,speed:straight?210:230,speedBasis:'IAS'});
}
for(let i=0;i<34;i++)add([4,9,14,20,25,29].includes(i)?'RAGID6':'LINNG3','24L',i);
for(let i=0;i<21;i++)add([6,15].includes(i)?'IMEBA9':[1,4,9,13,18].includes(i)?'BOXUM7':'NUBER6','23',i);
const scenario={...base,name:'CYYZ West · South priority · 55 AAR · 24L and 23 · 10 NM 11000 / straight-ins 8000',aircraft,
 waypoints:[...used].map(n=>points.get(n))};
delete scenario.jetSpeedProfile;delete scenario.aircraftSpeedProfiles;
assert.equal(new Set(aircraft.map(a=>a.callsign)).size,55);
function measure(){
 const sim=new LocalTraining();sim.load(scenario);
 const times=new Map();
 for(let t=0;t<6000&&times.size<55;t+=2){
  sim.tick(2);
  for(const a of sim.aircraft)if(a.active&&a.navigation==='heading'&&!times.has(a.callsign)){
   assert.match(a.navigationNotice,/discontinuity/i);
   assert.equal(a.altitude,a.spawnFix?8000:11000);
   assert(a.passedFixes.includes(a.route.split(' ')[0]));
   times.set(a.callsign,t+2);
  }
 }
 assert.equal(times.size,55);
 return aircraft.map(a=>times.get(a.callsign));
}
const transit=measure();
for(const [start,count] of [[0,34],[34,21]]){
 const delays=transit.slice(start,start+count).map((t,i)=>i*3600/count-t);
 const min=Math.min(...delays);
 delays.forEach((t,i)=>aircraft[start+i].spawnTime=Math.round((t-min)+(start?28:0)));
}
const times=measure();
console.log('last downwind',Math.max(...times));
for(const runway of ['24L','23']){
 const group=aircraft.filter(a=>a.arrivalRunway===runway);
 console.log(runway,group.map(a=>a.spawnTime+' '+a.spawnFix).join(', '));
}
aircraft.sort((a,b)=>a.spawnTime-b.spawnTime);
assert(aircraft.every(a=>a.spawnTime<3600));
if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify(scenario,null,2)+'\n',{flag:'wx'});
