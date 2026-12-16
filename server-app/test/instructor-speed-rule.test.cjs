const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {InstructorHub}=require('../src/instructor.cjs');
const engine=require('../src/engine.cjs');

// Exercise the worker control messages, but keep file writes in memory and
// replace all listeners, discovery and external services with offline stubs.
test('instructor edits persist across worker restarts without touching slot profiles',async()=>{
 const disk=new Map([['scenario.json',JSON.stringify(engine('training-demo.json'))]]);
 const memory={
  existsSync:file=>disk.has(path.basename(file)),
  readFileSync:file=>disk.get(path.basename(file)),
  writeFileSync:(file,data)=>disk.set(path.basename(file),data),
  renameSync:(tmp,file)=>{disk.set(path.basename(file),disk.get(path.basename(tmp)));disk.delete(path.basename(tmp));}
 };
 class Local extends engine('local-training').LocalTraining{async start(){this.server={};}}
 class Shared extends engine('training-multiplayer').TrainingMultiplayer{async start(){}}
 class Tunnel{status(){return {running:true,state:'offline'};}}
 const stub={'local-training':{LocalTraining:Local},'training-multiplayer':{TrainingMultiplayer:Shared},'training-tunnel':{TrainingTunnel:Tunnel}};
 async function start(){
  const proc=Object.assign(new EventEmitter(),{argv:['','',1,'test',''],env:{ZYZTOOLS_CALM_WEATHER:'1'},connected:true,send(){}});
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/worker.cjs'),'utf8'),{
   process:proc,setInterval:()=>0,require:name=>name==='node:fs'?memory:name==='./engine.cjs'?id=>stub[id]||engine(id):require(name)
  });
  const call=(slot,action,payload)=>new Promise((resolve,reject)=>{
   assert.equal(slot,1);
   proc.send=({result,error})=>error?reject(Error(error)):resolve(result);
   proc.emit('message',{id:1,action,...payload});
  });
  await call(1,'start',{automaticSpeedMode:'free'});
  return {call,snapshot:()=>call(1,'instructor',{operation:'snapshot'})};
 }
 const manager=await start(),before=await manager.snapshot();
 const payload={sessionId:before.sessionId,revision:before.speedRuleRevision,index:-1,rule:{airport:'CYYZ',procedure:'TEST1',fix:'TRAINA',runway:'24R',kind:'max',aircraftCategory:'all',knots:195}};
 const apply=()=>InstructorHub.prototype.apply.call({manager},{slot:1,action:'speedRule',payload});
 const result=await apply();
 assert.equal(result.speedRules.at(-1).knots,195);
 assert.equal(result.sessionId,before.sessionId);
 await assert.rejects(apply,/changed/);
 const saved=JSON.parse(disk.get('scenario.json'));
 assert.equal(saved.jetSpeedProfile,undefined);
 assert.equal(saved.aircraft[0].callsign,before.aircraft[0].callsign);
 const reopened=await (await start()).snapshot();
 assert.notEqual(reopened.sessionId,before.sessionId);
 assert.equal(reopened.speedRules.at(-1).knots,195);
 const preset=(name,revision)=>InstructorHub.prototype.apply.call({manager},{slot:1,action:'speedRule',payload:{sessionId:before.sessionId,revision,preset:name}});
 await preset('save',1);
 const cleared=await InstructorHub.prototype.apply.call({manager},{slot:1,action:'speedRule',payload:{sessionId:before.sessionId,revision:1,index:result.speedRules.length-1,rule:null}});
 assert.equal(cleared.speedRules.length,result.speedRules.length-1);
 const restored=await preset('load',2);
 assert.equal(restored.speedRules.at(-1).knots,195);
 assert.equal(restored.speedRuleRevision,3);
 await assert.rejects(preset('load',2),/changed/);
 const upload=(speedRules,revision=3)=>InstructorHub.prototype.apply.call({manager},{slot:1,action:'speedRule',payload:{sessionId:before.sessionId,revision,preset:'import',speedRules}});
 const sample={airport:'cyyz',procedure:'linng3',runway:'24l',fix:'bimpo',kind:'max',knots:210};
 const prior=disk.get('scenario.json');
 for(const invalid of [[],[sample,sample],[sample,{...sample,fix:'YOUTH',knots:401}],[{...sample,runway:'00'}]]){
  await assert.rejects(upload(invalid));
  assert.equal(disk.get('scenario.json'),prior);
 }
 const imported=await upload([sample,{...sample,runway:'24R'}]);
 assert.equal(imported.speedRules.length,2);
 assert.equal(imported.speedRules[0].fix,'BIMPO');
 assert.equal(imported.speedRules[0].runway,'24L');
 await assert.rejects(upload([sample]),/changed/);
 const validate=engine('training-flight').importSpeedRules;
 const bundle=validate(engine('training-speed-data').rules);
 assert.equal(bundle.length,59);
 assert.deepEqual(validate(JSON.parse(JSON.stringify({speedRules:bundle}))),bundle);
 assert.deepEqual(structuredClone((await (await start()).snapshot()).speedRules),structuredClone(imported.speedRules));
});
