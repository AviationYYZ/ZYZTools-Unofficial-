const fs=require('node:fs'),assert=require('node:assert/strict');
const {LocalTraining}=require('../electron-app/src/local-training');
const base=require('../scenarios/FL110/CYYZ-West-70-Default-1-FL110.json');
const stars=['LINNG3','NUBER6'];
const streams=stars.map(star=>base.aircraft.filter(a=>a.procedures[0]===star));
const aircraft=Array.from({length:20},(_,i)=>({...streams[i%2][Math.floor(i/2)],spawnTime:90*i}));
const scenario={...base,name:'CYYZ West — Downwind Only — 40 AAR',aircraft};
assert.equal(new Set(aircraft.map(a=>a.callsign)).size,20);
for(const a of aircraft){
 assert.equal(a.arrivalRunway,'24R');assert(a.route.includes('VERKO MAROD DEKNI DAVNO DUNOL'));
 assert.equal(a.flightPlanRoute,a.route.split(' ')[0]+' '+a.procedures[0]+' CYYZ/24R');
 assert(a.remarks.includes('/v/'));
}
const sim=new LocalTraining();sim.load(scenario);
const seen=new Set();
for(let sec=0;sec<5400&&seen.size<aircraft.length;sec+=2){
 sim.tick(2);
 for(const a of sim.aircraft)if(a.active&&a.navigation==='heading'&&a.navigationNotice?.includes('discontinuity')&&a.passedFixes?.includes('VERKO'))seen.add(a.callsign);
}
assert.equal(seen.size,20,'All aircraft must reach the vector discontinuity without instructions');
for(const file of process.argv.slice(2))fs.writeFileSync(file,JSON.stringify(scenario,null,2)+'\n',{flag:'wx'});
console.log('Verified all 20 downwind discontinuities');
