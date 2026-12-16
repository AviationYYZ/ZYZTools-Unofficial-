const {code,DirectoryLease}=require('./training-directory');

function selected(state,id,epoch){
 const slot=state.slots.find(s=>s.id===id);
 if(!slot||slot.epoch!==epoch)throw Error('Session changed. Refresh and try again.');
 if(!slot.code||slot.tunnel!=='ready')throw Error('Wait for the student code to become available.');
 return code(slot.code);
}

// Register local hosting only on explicit copy; retire the lease on session change.
function hosting(current){
 let active;
 async function refresh(entry){
  entry.timer=null;
  const valid=()=>{const [url,token]=current();return active===entry&&entry.url===url&&entry.token===token;};
  try{
   if(valid()){
    const status=await entry.lease.sync(entry.url,entry.token);
    if(valid())return code(status.code);
   }
   throw Error('Host session changed.');
  }finally{
   if(!valid()){
    if(active===entry)active=null;
    await entry.lease.stop();
   }else entry.timer=setTimeout(()=>refresh(entry).catch(()=>{}),45000);
  }
 }
 return {async copy(url,token){
  if(active){
   if(!active.timer)throw Error('Student code registration in progress. Try again shortly.');
   clearTimeout(active.timer);
   active.timer=null;
   if(active.url===url&&active.token===token)return refresh(active);
   void active.lease.stop();
  }
  active={url,token,lease:new DirectoryLease()};
  return refresh(active);
 }};
}
module.exports={selected,hosting};
