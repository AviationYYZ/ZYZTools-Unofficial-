(()=>{
 const toggle=document.getElementById('liveTrafficCapture');
 if(toggle){
  const status=document.getElementById('liveCaptureStatus');
  async function configure(value){
   toggle.disabled=true;
   try{
    toggle.checked=await window.preferredCyyzPdc.training('liveReplay',value);
    status.textContent=toggle.checked?'Enabled for connected EuroScope sessions.':'Live traffic recording is off.';
   }catch(e){status.textContent=e.message;}
   finally{toggle.disabled=false;}
  }
  toggle.onchange=()=>configure(toggle.checked);
  document.getElementById('goToLocalReplay').onclick=()=>{
   document.querySelector('[data-tab=training]').click();
   document.querySelector('[data-training-view=local]').click();
   const pane=document.querySelector('#localReplay details');
   if(pane){pane.open=true;pane.scrollIntoView({block:'center'});}
  };
  async function check(){
   if(!toggle.checked||toggle.disabled)return;
   try{const text=await window.preferredCyyzPdc.training('captureStatus');if(toggle.checked)status.textContent=text;}catch(e){status.textContent=e.message;}
  }
  configure().then(check);setInterval(check,5000);
 }
 const clock=t=>new Date(Math.max(0,t||0)*1000).toISOString().slice(11,19);
 function panel(host){
  host.innerHTML=`<details class="instructor-reference"><summary>Session replay · <span></span></summary>
   <p class="subtle">Traffic records automatically from Run on this host. Pause before opening a recording. Everyone connected to this session sees playback. Exit to restore the paused exercise. Audio is separate.</p>
   <div data-library>
    <div class="buttons"><button data-op="list">Find recordings</button>
     <select aria-label="Session recording" style="flex:1;min-width:120px"><option value="">Choose recording</option></select>
     <button data-op="open" class="primary" disabled>Open replay</button></div>
   </div>
   <div data-player hidden>
    <strong></strong>
    <input type="range" aria-label="Replay position" style="width:100%" min="0" step="0.1" value="0">
    <div class="buttons"><button data-op="play" class="primary">Play</button><button data-op="pause">Pause</button>
    <button data-op="back">−15 s</button><button data-op="forward">+15 s</button>
    <label>Speed × <input type="number" min="0.1" max="32" step="any" value="1" style="width:85px"></label>
    <button data-op="rate">Set speed</button><button data-op="exit">Exit replay</button></div>
   </div><p role="status"></p></details>`;
  const q=selector=>host.querySelector(selector),range=q('[type=range]'),rate=q('[type=number]'),list=q('select'),note=q('[role=status]');
  let state,send,pending=false,scrubbing=false,session,lastRate;
  const buttons=()=>{
   for(const b of host.querySelectorAll('button')){
    const op=b.dataset.op;
    b.disabled=pending||(!state?.listening&&op!=='list')||(op==='open'&&(!list.value||state.running))||
     (op==='pause'&&!state.running)||(op==='play'&&state.running);
   }
  };
  async function act(op){
   if(pending||(!state?.replay&&op!=='list'))return;
   const sessionId=session;
   pending=true;buttons();note.textContent='';
   try{
    let value;
    if(op==='rate')value=Number(rate.value);
    if(op==='seek')value=Number(range.value);
    if(op==='back'||op==='forward'){value=state.elapsed+(op==='back'?-15:15);op='seek';}
    const result=await send({sessionId,op,value,id:list.value});
    if(op==='list'&&session===sessionId){
     list.replaceChildren(...result.map(r=>new Option(new Date(Number(r.id.slice(0,13))).toLocaleString()+' · '+r.name+' · '+(r.bytes/1048576).toFixed(1)+' MB',r.id)));
     note.textContent=result.length?(state.listening?'Pause the exercise to open a recording.':'Start paused, then find recordings again to play.'):'No recorded sessions on this host yet.';
    }
   }catch(e){if(session===sessionId)note.textContent=e.message;}
   finally{pending=false;buttons();}
  }
  for(const b of host.querySelectorAll('button'))b.onclick=()=>act(b.dataset.op);
  list.onchange=buttons;
  range.oninput=()=>{scrubbing=true;q('strong').textContent=clock(range.value)+' / '+clock(range.max);};
  range.onchange=()=>{scrubbing=false;act('seek');};
  range.onblur=()=>{scrubbing=false;};
  rate.onkeydown=e=>{if(e.key==='Enter')act('rate');};
  return (next,callback)=>{
   state=next;send=callback;
   if(session!==state?.sessionId){
    session=state?.sessionId;list.replaceChildren();note.textContent='';scrubbing=false;lastRate=null;
   }
   const r=state?.replay;
   q('span').textContent=!state?.listening?'Browse recordings':!r?'Update the server':r.error?r.error:
    r.playing?(state.running?'Playing':'Paused')+' · '+r.rate+'×':r.recording?(state.running?'Recording':'Recording paused'):'Ready to record';
   q('[data-library]').hidden=!!r?.playing;q('[data-player]').hidden=!r?.playing;
   if(r?.playing){
    if(!scrubbing){
     range.max=r.duration;range.value=state.elapsed;
     q('strong').textContent=clock(state.elapsed)+' / '+clock(r.duration)+' · '+r.name+(r.recovered?' · Recovered partial session':'');
    }
    if(lastRate!==r.rate){rate.value=r.rate;lastRate=r.rate;}
   }
   buttons();
  };
 }
 window.showTrainingReplay=(id,state,send)=>{
  const host=document.getElementById(id);if(!host)return;
  (host.updateReplay??=panel(host))(state,send);
 };
})();
