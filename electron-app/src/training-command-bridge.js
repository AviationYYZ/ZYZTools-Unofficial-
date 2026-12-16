// Instructor-only local command adapter. It never sends instructions to FSD or
// live networks: actions go solely to the paired simulator instructor API.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {normalizeCommand}=require('./training-commands');
class TrainingCommandBridge{
 situSync(value){
  const file=path.join(this.folder,'situ-sync.json');
  if(typeof value==='boolean'){
   fs.mkdirSync(this.folder,{recursive:true});fs.writeFileSync(file,JSON.stringify(value));
   this.syncEnabled=value;this.syncQueue=[];
  }
  if(this.syncEnabled===undefined){try{this.syncEnabled=JSON.parse(fs.readFileSync(file,'utf8'))===true;}catch{this.syncEnabled=false;}}
  return this.syncEnabled;
 }
 syncAccepted(v,command,result,peer){
  if(!this.binding||!this.situSync()||this.snapshot?.sessionId!==v.sessionId||result?.sessionId!==v.sessionId||result.replay?.playing)return;
  const a=result.aircraft?.find(a=>a.active&&a.callsign===v.callsign);if(!a)return;
  for(const item of command.split(',').map(s=>s.trim())){
   let order=require('./training-pilot-tags').order(item);
   if(['RESTRICTIONS SPEED CLEAR','SPEED PUBLISHED'].includes(item))order={field:'IAS',value:'0'};
   if(!order)continue;
   let {field,value}=order;
   if(field==='HDG'&&value==='PRESENT')value=String(Math.round(a.targetMagneticHeading)%360||360);
   if(field==='MACH')value=String(Math.round(Number(value)*100));
   if(field==='APP'){field='ALT';value=value==='CLEAR'?'1':'0';}
   if(!['ALT','IAS','MACH','HDG','DCT','SQ','RATE'].includes(field)||!/^[A-Z0-9_-]{1,16}$/.test(value))continue;
   this.syncQueue??=[];
   this.syncQueue.push({peer,token:this.token,at:Date.now(),data:[v.callsign,field,value].join('|')});
   if(this.syncQueue.length>100)this.syncQueue.shift();
  }
 }
 takeSync(peer){
  const out=[];
  this.syncQueue=(this.syncQueue||[]).filter(r=>{
   if(r.token!==this.token||Date.now()-r.at>5000||!this.syncEnabled)return false;
   if(r.peer!==peer)return true;
   out.push(r.data);return false;
  });
  return out;
 }
 constructor(folder,channel,client,connector,options={}){this.folder=folder;this.channel=channel;this.client=client;this.connector=connector;this.port=options.port??(channel==='test'?6815:6816);this.file=path.join(folder,'Binding.json');this.requests=new Map();this.revision=0;this.selected='';this.lastChanged=0;this.tagRequests=new Map();this.pilotOrders=new Map();}
 fingerprint(){return this.client.pair?crypto.createHash('sha256').update(this.client.pair.url+'|'+this.client.pair.token).digest('hex'):'';}
 speedPresets(value){this.presets??=new(require('./training-speed-presets').SpeedPresets)(path.dirname(this.folder));return {slots:value?.slots!==undefined?this.presets.set(value.slots):this.presets.get()};}
 controlPresets(value){this.controlSlots??=new(require('./training-control-presets').ControlPresets)(path.dirname(this.folder));return {fields:value?.fields!==undefined?this.controlSlots.set(value.fields):this.controlSlots.get()};}
 namedControlSlots(value){this.namedSlots??=new(require('./training-control-slots').ControlSlots)(path.dirname(this.folder));return {slots:value?.reset?this.namedSlots.set(require('./training-control-slots').defaults()):value?.slots!==undefined?this.namedSlots.set(value.slots):this.namedSlots.get()};}
 altitudePresets(value){this.altitudeSlots??=new(require('./training-altitude-presets').AltitudePresets)(path.dirname(this.folder));return {slots:value?.slots!==undefined?this.altitudeSlots.set(value.slots):this.altitudeSlots.get()};}
 tagControls(){return {enabled:false};}
 async tagEdit(){throw Error('Use middle-click ZYZTools pilot controls; regular tags are annotations.');}
 prediction(value){const file=path.join(this.folder,'Prediction.json');if(this.predictionMinutes===undefined){this.predictionMinutes=0;try{const saved=JSON.parse(fs.readFileSync(file,'utf8'));if([0,1,2,3,5,10].includes(saved.minutes))this.predictionMinutes=saved.minutes;}catch{}}
  if(value!==undefined){if(![0,1,2,3,5,10].includes(value))throw Error('Prediction line must be Off or 1, 2, 3, 5 or 10 minutes.');fs.mkdirSync(this.folder,{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify({minutes:value}));fs.renameSync(file+'.tmp',file);this.predictionMinutes=value;}
  return {minutes:this.predictionMinutes};}
 async bind(slot){this.tagRequests.clear();this.pilotOrders.clear();if(![1,2,3,4,5,6].includes(slot)||!this.connector.server||!this.client.pair)throw Error('Connect instructor EuroScope first.');await this.start();this.binding={slot,generation:this.connector.generation,fingerprint:this.fingerprint()};this.snapshot=null;this.updated=0;this.token=crypto.randomBytes(32).toString('hex');this.selected='';this.lastChanged=0;this.revision++;await this.refresh();if(!this.snapshot){this.disable();throw Error('Instructor command connection could not verify the server session. Try connecting again.');}this.connector.tagLayer=null;}
 async start(){if(this.server)return;fs.mkdirSync(this.folder,{recursive:true});const server=http.createServer((req,res)=>this.handle(req,res));server.requestTimeout=3000;server.headersTimeout=3000;server.maxHeadersCount=20;server.maxConnections=12;await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(this.port,'127.0.0.1',resolve);});this.port=server.address().port;this.server=server;server.on('error',()=>this.close());this.timer=setInterval(()=>this.refresh().catch(()=>{}),1000);this.timer.unref?.();}
 valid(){return this.binding&&this.connector.server&&this.connector.generation===this.binding.generation&&this.binding.fingerprint===this.fingerprint();}
 disable(){this.tagRequests.clear();this.pilotOrders.clear();this.binding=null;this.token='';this.snapshot=null;this.selected='';this.revision++;try{fs.unlinkSync(this.file);}catch{}}
 async refresh(){if(this.refreshing)return;this.refreshing=true;try{if(!this.valid()){if(this.binding)this.disable();return;}const binding=this.binding,shot=await this.client.aircraft(binding.slot);if(!this.valid()||this.binding!==binding)return;if(!shot.listening||!shot.sessionId||!Array.isArray(shot.aircraft))throw Error('Training server stopped.');if(this.snapshot?.sessionId!==shot.sessionId){this.token=crypto.randomBytes(32).toString('hex');this.selected='';this.lastChanged=0;this.revision++;this.tagRequests.clear();this.pilotOrders.clear();}this.snapshot=shot;this.updated=Date.now();for(const [id,row]of this.tagRequests)if(Date.now()-row.created>30000)this.tagRequests.delete(id);
  if(this.selected&&(!this.connector.peerForPort(this.selectedPort)||!shot.aircraft.some(a=>a.callsign===this.selected&&a.active))){this.selected='';this.lastChanged=0;this.revision++;}
  if(shot.initialOwnership==='instructor'){
   const peers=[...(this.connector.peers?.values()||[])].filter(p=>p.controller&&!p.socket.destroyed),instructor=peers.find(p=>p.controller===shot.instructorCallsign)||peers[0];
   if(instructor&&shot.instructorCallsign!==instructor.controller){const state=await this.client.state(),slot=state.slots.find(s=>s.id===binding.slot);if(!this.valid()||this.binding!==binding||!peers.includes(instructor)||!slot)throw Error('Instructor connection changed.');await this.client.action(binding.slot,'initialOwner',slot.epoch,{sessionId:shot.sessionId,callsign:instructor.controller});}
  }
  const json={channel:this.channel,nonce:this.token,sessionId:shot.sessionId,slot:binding.slot,tag_controls:0,pilot_controls:1,prediction_minutes:this.prediction().minutes,prediction_callsigns:','+shot.aircraft.filter(a=>a.active).map(a=>a.callsign).join(',')+',',sent_at:Math.floor(Date.now()/1000)};fs.writeFileSync(this.file+'.tmp',JSON.stringify(json),{mode:0o600});fs.renameSync(this.file+'.tmp',this.file);
 }catch{if(!this.valid()||Date.now()-this.updated>12000){try{fs.unlinkSync(this.file);}catch{}}}finally{this.refreshing=false;}}
 selection(){return {enabled:!!this.valid(),slot:this.binding?.slot||0,callsign:this.selected,revision:this.revision,predictionMinutes:this.prediction().minutes};}
 reply(res,status,data){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));}
 check(v){if(!v||typeof v.callsign!=='string'||!/^([A-Z][A-Z0-9]{1,11})?$/.test(v.callsign))throw Error('Invalid aircraft selection.');if(!this.valid()||!this.snapshot||Date.now()-this.updated>5000)throw Error('Instructor training connection is not ready.');if(v.sessionId!==this.snapshot.sessionId)throw Error('Scenario changed. Select the aircraft again.');const peer=this.connector.peerForPort(v.port);if(!peer||peer.controller!==v.controller)throw Error('This EuroScope is not connected through the instructor connector.');if(!Number.isInteger(v.pid)||v.pid<1||!Number.isFinite(v.sent_at)||Math.abs(Date.now()/1000-v.sent_at)>5)throw Error('Expired or invalid training request.');if(v.callsign&&!this.snapshot.aircraft.some(a=>a.callsign===v.callsign&&a.active))throw Error('Selected aircraft is not active in this simulation.');return peer;}
 async handle(req,res){try{
  const auth=req.headers.authorization||'',expected='Bearer '+this.token;if(!this.token||Buffer.byteLength(auth)!==Buffer.byteLength(expected)||!crypto.timingSafeEqual(Buffer.from(auth),Buffer.from(expected)))return this.reply(res,401,{state:'error',message:'Instructor connection required.'});if(req.headers.origin||req.headers['sec-fetch-site']==='cross-site')return this.reply(res,403,{state:'error',message:'Browser requests are not allowed.'});
  if(req.method==='GET'&&/^\/result\?id=[A-Za-z0-9_-]{8,100}$/.test(req.url)){const r=this.requests.get(req.url.slice(11));return this.reply(res,200,r?{state:r.state,message:r.message}:{state:'error',message:'Command expired.'});}
  if(req.method==='GET'&&req.url.startsWith('/pilot-')){
   const u=new URL(req.url,'http://127.0.0.1'),peer=this.connector.peerForPort(Number(u.searchParams.get('port')));if(!peer||!this.valid()||!this.snapshot||Date.now()-this.updated>5000)throw Error('Current instructor connection required.');
   const model=require('./training-pilot-tags');if(u.pathname==='/pilot-state')return this.reply(res,200,{sessionId:this.snapshot.sessionId,sync:this.takeSync(peer),tags:model.rows(this.snapshot,peer,this.pilotOrders)});
   if(u.pathname==='/pilot-menu'){const a=this.snapshot.aircraft.find(a=>a.callsign===u.searchParams.get('callsign')&&a.active);if(!a)throw Error('Aircraft is no longer active.');const field=u.searchParams.get('field');this.namedControlSlots();this.speedPresets();this.altitudePresets();const base=model.menu(field,a,this.snapshot);if(field==='ADV'){const available=require('./training-routes').builtInStars.procedures.filter(p=>p.airport===a.destination&&p.runway!==a.arrivalRunway&&a.procedures?.includes(p.name)&&(!this.snapshot.runways||this.snapshot.runways.some(r=>r.airport===p.airport&&r.name===p.runway)));base.unshift(...[...new Set(available.map(p=>p.runway))].sort().map(r=>'Divert to runway '+r));base.push('Set vertical rate','Cancel approach');}const quick=this.namedSlots.choices(field),dynamic=field==='IAS'?this.presets.choices():field==='ALT'?this.altitudeSlots.choices():[];return this.reply(res,200,{sessionId:this.snapshot.sessionId,choices:[...quick,...dynamic,...base]});}
   throw Error('Unknown pilot UI request.');
  }
  if(req.url.startsWith('/tag-state'))return this.reply(res,410,{state:'error',message:'Legacy controls retired.'});
  if(req.method!=='POST'||!['/selection','/command','/tag-edit','/flight-plans'].includes(req.url))return this.reply(res,404,{state:'error',message:'Not found.'});
  if(!/^application\/json/.test(req.headers['content-type']||''))throw Error('JSON required.');let size=0,chunks=[];for await(const b of req){size+=b.length;if(size>2048)throw Error('Training request exceeds limit.');chunks.push(b);}const v=JSON.parse(Buffer.concat(chunks));this.check(v);
  if(req.url==='/flight-plans'){
   const peer=this.connector.peerForPort(v.port),active=new Set(this.snapshot.aircraft.filter(a=>a.active).map(a=>a.callsign));
   if(!Array.isArray(v.aircraft)||!v.aircraft.length||v.aircraft.length>30||v.aircraft.some(cs=>typeof cs!=='string'||!active.has(cs)))throw Error('Only active simulator flight plans can be requested.');
   if(typeof peer.forward!=='function'||Date.now()-(peer.lastFlightPlanRecovery||0)<8000)return this.reply(res,200,{state:'waiting'});
   peer.lastFlightPlanRecovery=Date.now();
   peer.forward([...new Set(v.aircraft)].map(cs=>'$CQ'+peer.controller+':SERVER:FP:'+cs)).catch(()=>{});
   return this.reply(res,200,{state:'queued'});
  }
  if(req.url==='/selection'){if(!Number.isFinite(v.changed_at)||v.changed_at<0)throw Error('Invalid selection.');if(v.changed_at>=this.lastChanged){this.lastChanged=v.changed_at;this.selectedPort=v.port;if(this.selected!==v.callsign){this.selected=v.callsign||'';this.revision++;}}return this.reply(res,200,{state:'done'});}
  if(req.url==='/tag-edit')return this.reply(res,202,await this.tagEdit(v));
  if(!/^[A-Za-z0-9_-]{8,100}$/.test(v.id||'')||!v.callsign)throw Error('Select an aircraft before issuing a command.');const command=normalizeCommand(v.command);
  for(const [id,r]of this.requests)if(Date.now()-r.created>120000)this.requests.delete(id);if(this.requests.has(v.id))return this.reply(res,202,{state:'pending'});if(this.requests.size>=512)throw Error('Too many pending commands.');
  if(['RESTRICTIONS SPEED CLEAR','SPEED PUBLISHED'].includes(command)){const old=this.pilotOrders.get(v.callsign);if(old){delete old.IAS;delete old.MACH;}}const peer=this.connector.peerForPort(v.port),picked=require('./training-pilot-tags').order(command);const row={state:'pending',message:'Waiting for server.',created:Date.now()};if(picked){const state=this.pilotOrders.get(v.callsign)||{};state[picked.field]={...picked,peer,state:'pending',id:v.id,revision:++this.revision};this.pilotOrders.set(v.callsign,state);row.pilotOrder=state[picked.field];}this.requests.set(v.id,row);const binding=this.binding,token=this.token;
  this.execute(v,command,binding,token).then(result=>{if(row.pilotOrder&&command==='HDG PRESENT'){const a=result?.aircraft?.find(a=>a.callsign===v.callsign);if(Number.isFinite(a?.targetMagneticHeading))row.pilotOrder.value=String(Math.round(a.targetMagneticHeading)%360||360);}if(this.token===token&&this.binding===binding)this.syncAccepted(v,command,result,peer);row.state='done';if(row.pilotOrder)row.pilotOrder.state='done';row.message=v.callsign+': '+command+' applied to the training server.';},e=>{row.state='error';if(row.pilotOrder)row.pilotOrder.state='error';row.message=String(e.message||'Training command failed.').slice(0,300);});return this.reply(res,202,{state:'pending'});
 }catch(e){if(!res.destroyed&&!res.headersSent)this.reply(res,400,{state:'error',message:String(e.message||'Training request failed.').slice(0,300)});}}
 async execute(v,command,binding,token,expectedPeer=null){this.check(v);const state=await this.client.state(),shot=await this.client.aircraft(binding.slot);if(this.binding!==binding||this.token!==token)throw Error('Instructor connection changed.');this.check(v);if(expectedPeer&&this.connector.peerForPort(v.port)!==expectedPeer)throw Error('Instructor socket changed.');if(shot.sessionId!==v.sessionId||!shot.aircraft.some(a=>a.callsign===v.callsign&&a.active))throw Error('Scenario/aircraft changed.');const slot=state.slots.find(s=>s.id===binding.slot);if(!slot)throw Error('Server slot unavailable.');return await this.client.action(binding.slot,'command',slot.epoch,{sessionId:v.sessionId,callsign:v.callsign,command});}
 close(){clearInterval(this.timer);this.disable();this.server?.closeAllConnections();this.server?.close();this.server=null;}
}
module.exports={TrainingCommandBridge,normalizeCommand};
