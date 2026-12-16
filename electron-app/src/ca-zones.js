const fs=require('fs'),path=require('path');
function check(z){
 if(!z||typeof z.name!=='string'||!z.name.trim()||z.name.length>48||/[\x00-\x1f]/.test(z.name))throw Error('Enter a name (1–48 characters).');
 if(!Number.isInteger(z.low)||!Number.isInteger(z.high)||z.low<0||z.high>60000||z.low>=z.high)throw Error('Use whole feet from 0 to 60000, floor below ceiling.');
}
function manage(folder,v){
 const file=path.join(folder,'CAZones.txt'),store=path.join(folder,'CAZonePresets.json');
 function write(p,s){fs.writeFileSync(p+'.tmp',s);fs.renameSync(p+'.tmp',p);}
 const presets=fs.existsSync(store)?JSON.parse(fs.readFileSync(store,'utf8')):[];
 const raw=fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';
 const zones=raw.split(/\r?\n/).filter(Boolean).map(line=>{
  const [lo,hi,on,hide,n,...rest]=line.split(' ');
  return {low:+lo,high:+hi,active:on==='1',invisible:hide==='1',points:rest.slice(0,2*n).map(Number),name:rest.slice(2*n).join(' ')};
 });
 const revision=require('crypto').createHash('sha256').update(raw+JSON.stringify(presets)).digest('hex');
 if(!v)return {zones,presets:presets.map(p=>p.name),revision};
 if(v.revision!==revision)throw Error('Zones changed. Refresh and retry.');
 const i=v.index,z=zones[i];
 if(['draw','cancel','undo','done'].includes(v.action)){
  if(v.action==='draw'){check(v);if(zones.length>=32)throw Error('Limit: 32 zones.');}
  write(path.join(folder,'CAZoneCommand.txt'),Math.floor(Date.now()/1000+10)+' '+v.action+(v.action==='draw'?' '+v.low+' '+v.high+' '+v.name.trim():''));
 }else if(v.action==='save'||v.action==='forget'){
  if(v.action==='save'){
   check({name:v.name,low:0,high:1});
   if(presets.some(p=>p.name===v.name))throw Error('Choose a different preset name.');
   presets.push({name:v.name,zones});
  }else if(Number.isInteger(i)&&presets[i])presets.splice(i,1);
  write(store,JSON.stringify(presets));
 }else{
  if(v.action==='load'&&Number.isInteger(i)&&presets[i])zones.splice(0,zones.length,...presets[i].zones);
  else if(Number.isInteger(i)&&z&&v.action==='delete')zones.splice(i,1);
  else if(Number.isInteger(i)&&z&&v.action==='edit'){check(v);Object.assign(z,{name:v.name.trim(),low:v.low,high:v.high,active:!!v.active,invisible:!!v.invisible});}
  else throw Error('Select a zone or preset.');
  if(zones.length>32)throw Error('Too many zones.');
  write(file,zones.map(a=>{
   check(a);const p=a.points;
   if(!Array.isArray(p)||p.length<6||p.length>256||p.length%2||!p.every(Number.isFinite))throw Error('Invalid polygon.');
   return [a.low,a.high,+!!a.active,+!!a.invisible,p.length/2,...p,a.name].join(' ')+'\n';
  }).join(''));
 }
 return manage(folder);
}
module.exports=manage;
