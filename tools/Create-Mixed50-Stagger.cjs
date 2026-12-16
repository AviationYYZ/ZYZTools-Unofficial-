const fs=require('fs'),assert=require('assert/strict');
const {LocalTraining,geometry,move}=require('../electron-app/src/local-training');
const {expandRoute}=require('../electron-app/src/training-routes');
const cat=require('../electron-app/src/training-sector').importSectors([process.env.APPDATA+'/EuroScope/CZYZ/CZYZ.sct']);
const b=JSON.parse(fs.readFileSync(process.argv[2]));
b.name='CYYZ West | Mixed fleet 50 AAR | Five straight-ins | 8000';
const points=new Map(b.waypoints.map(w=>[w.name,w]));
for(const line of [
 '7 CFXQH CYOS C182 L BOXUM DUVOS4 135',
 '12 JZA7970 KPIT DH8D M LINNG VERKO1 185',
 '15 CGVLJ CYOW C510 L IMEBA IMEBA9 210',
 '21 CFMZK KERI PA46 L LINNG VERKO1 155',
 '24 JZA7894 CYAM DH8D M BOXUM DUVOS4 185',
 '32 UAE241 OMDB A388 J RAGID RAGID6 210',
 '36 CGETP CYOS PC12 L BOXUM DUVOS4 185',
 '40 CGHNX CYTR PC12 L RAGID UDNOX5 185',
 '42 CGLTP CYAM BE20 L BOXUM DUVOS4 185'
]){
 const [i,callsign,origin,type,wake,entry,star,v]=line.split(' '),a=b.aircraft[i];
 const plan=entry+' '+star+' CYYZ/'+a.arrivalRunway;
 const jet=+v===210,straight=['IMEBA','RAGID'].includes(entry);
 const e=expandRoute({origin,destination:'CYYZ',arrivalRunway:a.arrivalRunway,flightPlanRoute:plan},cat);
 assert.deepEqual(e.procedures,[star]);
 const [p,q]=e.waypoints;
 assert.equal(p.name,entry);
 e.waypoints.forEach(w=>points.set(w.name,w));
 const course=geometry(p,q).bearing,start=straight?p:move(p,10,(course+180)%360);
 Object.assign(a,{callsign,origin,type,wake,category:jet?'jet':'prop',speed:+v,flightPlanRoute:plan,compiledPlan:plan,
 route:e.route,procedures:[star],lat:start.lat,lon:start.lon,heading:straight?course:geometry(start,p).bearing,
 spawnFix:straight?entry:'',cruiseSpeed:jet?440:+v+35,cruiseAltitude:jet?35000:11000});
 console.log(callsign,a.route);
}
// Offset the three shorter arrivals so they don't enter final in a single burst.
b.aircraft[15].spawnTime=1100;
b.aircraft[32].spawnTime=2460;
b.aircraft[40].spawnTime=3375;
b.aircraft.sort((a,b)=>a.spawnTime-b.spawnTime);
console.log(new Set(b.aircraft.map(a=>a.type)).size);
b.waypoints=[...points.values()];
const sim=new LocalTraining();sim.load(b);
const seen=new Set();
for(let t=0;t<6500;t+=2){
 sim.tick(2);
 for(const a of sim.aircraft)if(a.active&&a.navigation==='heading'&&/discontinuity/i.test(a.navigationNotice)){
 assert.equal(a.altitude,8000);seen.add(a.callsign);
 }
}
console.log('missing',b.aircraft.filter(a=>!seen.has(a.callsign)).map(a=>a.callsign));
assert.equal(seen.size,50);
assert.equal(b.aircraft.filter(a=>a.spawnFix).length,5);
for(const r of ['23','24L'])assert.equal(b.aircraft.filter(a=>a.arrivalRunway===r).length,25);
if(process.argv[3])fs.writeFileSync(process.argv[3],JSON.stringify(b,null,2),{flag:'wx'});
