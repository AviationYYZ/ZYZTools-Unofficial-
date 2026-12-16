// Host-side tape. Independent compressed frames allow random access and
// recovery without a footer, a graceful disconnect or a final index write.
const fs=require('node:fs'),path=require('node:path'),z=require('node:zlib'),crypto=require('node:crypto');
const max=64*1024*1024;
const valid=id=>typeof id==='string'&&/^\d{13}-(?:[a-f0-9-]{36}|live-\d{1,10})\.zyzr$/.test(id);
function liveAircraft([callsign,lat,lon,altitude,gs,heading,sq,type,origin,destination,route,runway,cruiseAltitude,owner,clearedAltitude]){
 const squawk=/^[0-7]{4}$/.test(sq)?sq:'2000';
 return {active:true,callsign,lat,lon,altitude,groundSpeed:gs,speed:gs,heading,targetHeading:heading,groundTrack:heading,
  squawk,assignedSquawk:squawk,type:type||'ZZZZ',origin:origin||'ZZZZ',destination:destination||'ZZZZ',arrivalRunway:runway||'',
  flightPlanRoute:route||'',route:route||'',remaining:[],procedures:[],navigation:'replay',trackingController:owner||'',clearedAltitude,
  flightRules:'I',equipment:'S',cruiseAltitude:cruiseAltitude||0,cruiseSpeed:0,departureTime:'0000',actualDepartureTime:'0000',
  enrouteHours:0,enrouteMinutes:0,fuelHours:0,fuelMinutes:0,alternate:'',remarks:'',spawnTime:0};
}
function append(file,time,data){
 const raw=Buffer.from(JSON.stringify(data));
 if(raw.length>max)throw Error('Recording frame too large.');
 const payload=z.deflateRawSync(raw,{level:1}),head=Buffer.alloc(12);
 head.writeDoubleLE(time);head.writeUInt32LE(payload.length,8);
 fs.appendFileSync(file,Buffer.concat([head,payload]));
}
function read(fd,{offset,length},live=false){
 const b=Buffer.alloc(length);
 if(fs.readSync(fd,b,0,length,offset)!==length)throw Error('Incomplete recording.');
 return JSON.parse(live?b:z.inflateRawSync(b,{maxOutputLength:max}));
}
class Tape{
 constructor(file){
  this.live=path.basename(file).includes('-live-');
  this.fd=fs.openSync(file,'r');
  try{
   const size=fs.fstatSync(this.fd).size,head=Buffer.alloc(12);
   this.frames=[];this.cache=new Map();
   let cursor=0;
   while(cursor+12<=size){
    if(fs.readSync(this.fd,head,0,12,cursor)!==12)break;
    const time=head.readDoubleLE(),length=head.readUInt32LE(8),offset=cursor+12;
    if(!Number.isFinite(time)||!length||length>max||offset+length>size)break;
    if(!cursor){
     this.meta=read(this.fd,{length,offset},this.live);
     if(this.meta.format!==(this.live?'ZYZLive1':'ZYZReplay1'))throw Error('Unknown recording format.');
    }else{
     if(time<0||time<this.frames.at(-1)?.time)break;
     this.frames.push({time,offset,length});
    }
    cursor=offset+length;
   }
   this.recovered=cursor!==size;
   while(this.frames.length){
    try{this.get(this.frames.length-1);break;}catch{this.frames.pop();this.recovered=true;}
   }
   if(!this.frames.length)throw Error('No complete frames in this recording.');
   this.duration=this.frames.at(-1).time;
  }catch(e){this.close();throw e;}
 }
 close(){fs.closeSync(this.fd);}
 get(i){
  if(!this.cache.has(i)){
   const rows=read(this.fd,this.frames[i],this.live);
   if(!Array.isArray(rows))throw Error('Invalid traffic frame.');
   if(this.cache.size>=3)this.cache.delete(this.cache.keys().next().value);
   this.cache.set(i,new Map((this.live?rows.map(liveAircraft):rows).map(a=>[a.callsign,a])));
  }
  return this.cache.get(i);
 }
 sample(t){
  let lo=0,hi=this.frames.length;
  while(lo+1<hi){const mid=(lo+hi)>>1;if(this.frames[mid].time<=t)lo=mid;else hi=mid;}
  const current=this.get(lo),next=hi<this.frames.length?this.get(hi):null;
  const f=next?(t-this.frames[lo].time)/(this.frames[hi].time-this.frames[lo].time):0;
  return Array.from(current.values(),a=>{
   const b=next?.get(a.callsign),out={...a};
   if(b&&f>0){
    for(const k of ['lat','lon','altitude','ias','speed','groundSpeed','verticalSpeed','bank'])
     if(Number.isFinite(a[k])&&Number.isFinite(b[k]))out[k]+=f*(b[k]-a[k]);
    for(const k of ['heading','groundTrack'])if(Number.isFinite(a[k])&&Number.isFinite(b[k]))
     out[k]=(a[k]+f*((b[k]-a[k]+540)%360-180)+360)%360;
   }
   return out;
  });
 }
}
class Replay{
 constructor(sim,folder){this.sim=sim;this.folder=folder;this.rate=1;this.error='';}
 status(){
  return {recording:!!this.file&&!this.tape,playing:!!this.tape,rate:this.rate,duration:this.tape?.duration,
   name:this.tape?.meta.name,recovered:this.tape?.recovered,error:this.error};
 }
 record(force=false){
  const s=this.sim;
  if(this.tape||this.failed||(!s.running&&!this.file)||(!force&&this.file&&s.elapsed-this.last<.999))return;
  try{
   if(!this.file){
    fs.mkdirSync(this.folder,{recursive:true});
    this.file=path.join(this.folder,Date.now()+'-'+crypto.randomUUID()+'.zyzr');
    append(this.file,-1,{format:'ZYZReplay1',name:s.scenario.name,waypoints:s.runtimeWaypoints,variation:s.scenario.magneticVariationWest});
   }
   // Never record sockets, login packets, pairing codes or weather services.
   append(this.file,s.elapsed,s.aircraft.filter(a=>a.active));
   this.last=s.elapsed;
  }catch(e){this.error='Recording stopped: '+e.message;this.failed=true;this.file=null;}
 }
 finish(){
  if(this.tape)this.exit();
  if(this.file)this.record(true);
  this.file=null;this.failed=false;
 }
 list(){
  if(!fs.existsSync(this.folder))return [];
  const rows=[];
  for(const id of fs.readdirSync(this.folder).filter(valid).sort().reverse()){
   const file=path.join(this.folder,id);
   let fd;
   try{
    fd=fs.openSync(file,'r');
    const head=Buffer.alloc(12);
    if(fs.readSync(fd,head,0,12,0)!==12||head.readUInt32LE(8)>max)continue;
    const live=id.includes('-live-'),meta=read(fd,{offset:12,length:head.readUInt32LE(8)},live);
    if(meta.format===(live?'ZYZLive1':'ZYZReplay1'))rows.push({id,name:meta.name,bytes:fs.fstatSync(fd).size});
   }catch{}finally{if(fd!==undefined)fs.closeSync(fd);}
  }
  return rows;
 }
 control({op,id,value}){
  const s=this.sim;
  if(op==='list')return this.list();
  if(!s.server)throw Error('Start the training server paused first.');
  if(op==='open'){
   if(s.running||this.tape||!valid(id))throw Error('Pause the exercise and choose a recording first.');
   if(this.file)this.record(true);
   const tape=new Tape(path.join(this.folder,id));
   try{tape.sample(0);}catch(e){tape.close();throw e;}
   this.live={aircraft:s.aircraft,elapsed:s.elapsed,runtimeWaypoints:s.runtimeWaypoints,sessionId:s.sessionId,scenario:s.scenario};
   this.tape=tape;this.error='';this.rate=1;
   s.scenario={...s.scenario,name:tape.meta.name,magneticVariationWest:tape.meta.variation,initialOwnership:undefined};
   s.runtimeWaypoints=tape.meta.waypoints;s.sessionId=crypto.randomUUID();
   this.seek(0);
  }else if(!this.tape)throw Error('Open a recording first.');
  else if(op==='play')s.run();
  else if(op==='pause')s.pause();
  else if(op==='exit')this.exit();
  else if(op==='rate'&&Number.isFinite(value)&&value>=.1&&value<=32)this.rate=value;
  else if(op==='seek'&&Number.isFinite(value))this.seek(value);
  else throw Error('Use a playback speed between 0.1 and 32.');
  return this.status();
 }
 seek(t){
  const s=this.sim;
  const at=Math.min(this.tape.duration,Math.max(0,t));
  const aircraft=this.tape.sample(at);
  s.elapsed=at;s.replaceTraffic(aircraft,true);this.publish=0;
 }
 frame(seconds){
  const s=this.sim;
  this.publish+=seconds;
  if(!s.running){if(this.publish>=5){s.broadcastAll();this.publish=0;}return;}
  const at=Math.min(this.tape.duration,s.elapsed+seconds*this.rate);
  // Keep successive radar samples at most one simulated second apart
  // until the host timer's 10 Hz ceiling. Never burst old packets on a stall.
  const interval=Math.max(.1,Math.min(1,1/this.rate));
  if(this.publish+1e-6>=interval||at>=this.tape.duration){
   try{s.replaceTraffic(this.tape.sample(at));this.publish=Math.max(0,this.publish-interval)%interval;}
   catch(e){s.running=false;this.error='Replay paused: '+e.message;return;}
  }
  s.elapsed=at;
  if(at>=this.tape.duration)s.running=false;
 }
 exit(){
  const s=this.sim,old=s.aircraft;
  this.tape.close();this.tape=null;s.running=false;
  Object.assign(s,this.live);s.aircraft=old;s.replaceTraffic(this.live.aircraft,true);this.live=null;
 }
}
module.exports={Replay,Tape};
