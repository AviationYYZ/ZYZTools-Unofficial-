const fs=require('node:fs'),path=require('node:path'),engine=require('./engine.cjs');
const {LocalTraining}=engine('local-training'),{TrainingMultiplayer}=engine('training-multiplayer'),{TrainingTunnel}=engine('training-tunnel'),{DirectoryLease}=engine('training-directory');
const slot=Number(process.argv[2]),folder=process.argv[3],helper=process.argv[4];
if(![1,2,3,4,5,6].includes(slot)||!folder)process.exit(2);
const training=new LocalTraining('127.0.0.1',{liveWeather:process.env.ZYZTOOLS_CALM_WEATHER!=='1'}),shared=new TrainingMultiplayer(training,16810+slot,{pilotControls:true}),tunnel=new TrainingTunnel(helper,()=>shared.server?shared.status().url:null,{launch:(...args)=>{const child=require('node:child_process').spawn(...args);child.once('spawn',()=>send({tunnelPid:child.pid}));return child;}}),lease=new DirectoryLease();
const readiness=new (engine('training-fsd-tunnel').FsdConnector)('127.0.0.2');
tunnel.configFolder=folder;
training.enableRecording(path.join(folder,'Sweatbox Replays'));
let stopping=false,operation=Promise.resolve(),networkBusy=false,nextLease=0,nextTunnel=0,verifiedURL='',publicError='';
const instructorJournal=[];
training.planResolver=a=>{
 const library=engine('training-routes').builtInStars;
 const points=training.runtimeWaypoints?.length?training.runtimeWaypoints:training.scenario.waypoints;
 const procedures=new Map(library.procedures.map(p=>[p.airport+'/'+p.name+'/'+p.runway,p]));
 for(const plane of training.scenario.aircraft)for(const name of plane.procedures){
  const tokens=plane.flightPlanRoute.trim().toUpperCase().split(/\s+/),star=tokens.findIndex(t=>t.split('/')[0]===name);
  const bed=star>0?tokens[star-1].split('/')[0]:'',legs=plane.route.split(' '),i=legs.indexOf(bed);
  const key=plane.destination+'/'+name+'/'+plane.arrivalRunway;
  if(i>=0&&!procedures.has(key))procedures.set(key,{kind:'STAR',airport:plane.destination,name,runway:plane.arrivalRunway,fixes:legs.slice(i)});
 }
 return engine('training-routes').expandRoute(a,{fixes:library.fixes,procedures:[...procedures.values()]},points);
};
function recordInstruction(callsign,action){
 instructorJournal.push({callsign,action,time:training.elapsed});
 if(instructorJournal.length>100)instructorJournal.shift();
}
// Keep the instructor journal off the student-facing multiplayer snapshot.
function instructorSnapshot(){return {...shared.snapshot(),replay:training.replay.status(),speedRules:training.scenario.speedRules,speedRuleRevision:training.speedRuleRevision,instructorJournal:instructorJournal.slice(),runways:training.scenario.runways.map(({airport,name})=>({airport,name}))};}
function send(message){if(process.connected)process.send(message);}
function status(){const s=training.status(),t=tunnel.status(),l=lease.status();return {slot,engineMode:'zyztools',positionUpdateHz:s.positionUpdateHz,listening:s.listening,running:s.running,elapsed:s.elapsed,clients:s.clients,aircraft:s.scenario.aircraft.length,active:s.aircraft.filter(a=>a.active).length,name:s.scenario.name,tunnel:t.state==='ready'&&verifiedURL!==t.url?'verifying':t.state,code:t.state==='ready'&&verifiedURL===t.url?l.code:'',error:publicError||l.error||t.error||s.error,fsdPort:training.port||16800+slot,panelPort:16810+slot};}
async function network(){
 if(stopping||networkBusy||!training.server)return;networkBusy=true;
 try{
  let t=tunnel.status();
  if(!t.running&&Date.now()>=nextTunnel){nextTunnel=Date.now()+60000;verifiedURL='';publicError='';await lease.stop();if(stopping)return;await tunnel.start();t=tunnel.status();}
  if(t.state==='ready'&&Date.now()>=nextLease){
   nextLease=Date.now()+10000;
   if(verifiedURL!==t.url){
    readiness.url=new URL(t.url);readiness.token=shared.token;
    try{const remote=await readiness.call('/api/status');if(!remote.listening||typeof remote.sessionId!=='string')throw Error('Not ready.');verifiedURL=t.url;publicError='';}
    catch{publicError='Waiting for the public tunnel to become reachable. Retrying automatically.';return;}
   }
   if(stopping)return;
   nextLease=Date.now()+45000;await lease.sync(t.url,shared.token);
  }
 }catch{ /* sanitized, user-readable errors are in tunnel/lease status */ }
 finally{networkBusy=false;}
}
async function shutdown(){if(stopping)return;stopping=true;clearInterval(timer);readiness.stop();tunnel.stop();shared.stop();training.stop();await Promise.race([lease.stop(),new Promise(r=>setTimeout(r,1500))]);process.exit(0);}
process.on('disconnect',shutdown);process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
process.on('message',m=>{operation=operation.then(async()=>{
 try{
  if(m.action==='start'){
   training.automaticSpeedMode=engine('training-jet-profile').mode(m.automaticSpeedMode);
   training.load({...JSON.parse(fs.readFileSync(path.join(folder,'scenario.json'),'utf8')),jetSpeedProfile:engine('training-jet-profile').normalize(m.jetSpeedProfile),aircraftSpeedProfiles:m.aircraftSpeedProfiles});training.updateRate(m.positionUpdateHz??0.2);await training.start(16800+slot);
   try{await shared.start();}catch(e){training.stop();throw e;}
   if(m.run)training.run();await network();
  }else if(m.action==='pause')training.pause();
  else if(m.action==='run')training.run();
  else if(m.action==='reset'){training.reset();instructorJournal.length=0;}
  else if(m.action==='updateRate')training.updateRate(m.hz);
  else if(m.action==='speedProfile')training.speedProfile(m.profile,m.group);
  else if(m.action==='instructor'){
   if(m.operation==='snapshot'){send({id:m.id,result:instructorSnapshot()});return;}
   if(m.sessionId!==training.sessionId)throw Error('Scenario changed. Refresh the aircraft dashboard.');
   if(!training.server)throw Error('Start this server first.');
   if(m.operation==='replay'){
    send({id:m.id,result:training.replay.control(m.payload)});return;
   }
   if(m.operation==='initialOwner')training.registerInstructor(m.callsign);
   else if(m.operation==='speedRule'){
    const preset=path.join(folder,'published-speeds.json');
    if(m.preset==='save'){
     if(training.replay.tape||m.revision!==training.speedRuleRevision)throw Error('Refresh the active session first.');
     fs.writeFileSync(preset+'.tmp',JSON.stringify(training.scenario.speedRules));
     fs.renameSync(preset+'.tmp',preset);
    }else{
    if(m.preset==='load'){
     if(!fs.existsSync(preset))throw Error('No published speeds saved on this slot yet.');
     m.savedRules=JSON.parse(fs.readFileSync(preset,'utf8'));
    }
    training.editSpeedRule(m,speedRules=>{
     // Only replace the loaded scenario's rules; never serialize live tracks,
     // server-owned speed profiles or the instructor's original upload.
     const file=path.join(folder,'scenario.json'),saved=JSON.parse(fs.readFileSync(file,'utf8'));
     fs.writeFileSync(file+'.tmp',JSON.stringify({...saved,speedRules}));
     fs.renameSync(file+'.tmp',file);
    });
    }
   }
   else if(m.operation==='command'){training.command(m.callsign,m.command);recordInstruction(m.callsign,m.command);}
   else if(m.operation==='amend'){
    const allowed=['flightRules','type','wake','equipment','origin','destination','alternate','cruiseAltitude','cruiseSpeed','departureTime','actualDepartureTime','enrouteHours','enrouteMinutes','fuelHours','fuelMinutes','remarks','flightPlanRoute','arrivalRunway','squawk'];
    if(!m.fields||typeof m.fields!=='object'||Array.isArray(m.fields)||Object.keys(m.fields).some(k=>!allowed.includes(k)))throw Error('Unsupported flight-plan field.');
    training.amend(m.callsign,m.fields);
    recordInstruction(m.callsign,'Flight plan amended');
   }else throw Error('Unsupported instructor operation.');
   send({id:m.id,result:instructorSnapshot()});return;
  }
  else if(m.action==='invite'){const t=tunnel.status();if(t.state!=='ready')throw Error('Wait for the internet connection to be ready.');send({id:m.id,result:engine('training-invite').makeInvite(t.url,shared.token)});return;}
  else if(m.action==='shutdown'){await shutdown();return;}
  else if(m.action!=='status')throw Error('Unsupported action.');
  send({id:m.id,result:status()});
 }catch(e){send({id:m.id,error:e.message});}
 }).catch(()=>{});});
const timer=setInterval(()=>{send({status:status()});network();},1000);
send({ready:true});
