import React,{useState,useEffect} from 'react';

const kinds={at:'At',max:'At or below',min:'At or above'};
const categories={jet:'Jets',prop:'Props',all:'All aircraft'};
const tokens=['airport','procedure','runway','fix'];
const normalize=value=>value.trim().toUpperCase();

export function WaypointSpeeds({host}){
 const [model,set]=useState(host.model);
 useEffect(()=>{
  const refresh=()=>set(host.model);
  host.addEventListener('refresh',refresh);refresh();
  return ()=>host.removeEventListener('refresh',refresh);
 },[host]);
 if(!model?.session)return <p>Start a scenario paused or running to edit its restrictions.</p>;
 if(!Array.isArray(model.rules))return <p>Update ZYZTools Server to edit restrictions.</p>;
 return <RuleDesk key={model.session} {...model}/>;
}

function RuleDesk({mode,rules,revision,selected,fixes,save}){
 const [query,search]=useState(''),[draft,edit]=useState(null),[status,tell]=useState(''),[pending,setPending]=useState(false);
 const matches=rules.map((rule,index)=>({rule,index})).filter(({rule})=>{
  const text=tokens.map(k=>rule[k]).join(' ');
  return normalize(query).split(/\s+/).every(term=>text.includes(term));
 });
 function open(index){
  const rule=rules[index]||{airport:selected?.destination||'CYYZ',procedure:selected?.procedures?.[0]||'',runway:selected?.arrivalRunway||'',fix:selected?.remaining?.[0]||'',kind:'at',knots:210,aircraftCategory:selected?.category==='prop'?'prop':'jet'};
  edit({index,revision,rule:{...rule,aircraftCategory:rule.aircraftCategory||'all'}});
  tell('');
 }
 const update=(field,value)=>edit({...draft,rule:{...draft.rule,[field]:value}});
 async function apply(remove){
  if(remove&&!window.confirm('Remove the '+draft.rule.fix+' restriction from this scenario?'))return;
  setPending(true);tell('');
  try{
   const rule={...draft.rule,knots:Number(draft.rule.knots)};
   for(const k of tokens)rule[k]=normalize(rule[k]);
   await save({index:draft.index,revision:draft.revision,rule:remove?null:rule});
   edit(null);tell(remove?'Restriction removed.':'Saved '+rule.procedure+' · '+rule.runway+' · '+rule.fix+' on this server.');
  }catch(error){tell(error.message);}
  finally{setPending(false);}
 }
 async function preset(action){
  if(!window.confirm(action==='save'?'Replace the saved speed set on this server slot with these '+rules.length+' rules?':'Replace the current scenario’s rules with the saved set from this slot?'))return;
  setPending(true);
  try{await save({preset:action,revision});search('');tell(action==='save'?'Saved on this slot. Load this set after importing another scenario.':'Loaded saved restrictions.');}
  catch(e){tell(e.message);}finally{setPending(false);}
 }
 const stale=draft&&draft.revision!==revision;
 async function transfer(importing){
  setPending(true);tell('');
  try{
   const api=window.preferredCyyzPdc.trainingInstructor;
   if(!importing){
    if(await api('exportPublished',{speedRules:rules}))tell('Exported all '+rules.length+' restrictions to one JSON file.');
    return;
   }
   const speedRules=await api('importPublished',{});
   if(!speedRules||!window.confirm('Replace all '+rules.length+' scenario restrictions with '+speedRules.length+' imported restrictions? This applies live. The saved slot preset stays unchanged.'))return;
   await save({preset:'import',revision,speedRules});
   search('');tell('Imported '+speedRules.length+' restrictions. Use Save speed set to keep these as the slot preset.');
  }catch(e){tell(e.message);}finally{setPending(false);}
 }
 return <div className="speed-desk">
  <p><strong>{mode==='free'?'Realistic Free · active':'Fixed mode · rules inactive'}</strong> · {mode!=='free'&&'Choose Realistic Free in Aircraft speed profiles. '}Edits stay with this server’s scenario through resets and restarts. Manual instructions take priority.</p>
  {draft?<fieldset disabled={pending}>
   <legend>{draft.index<0?'Add restriction':'Edit restriction'}</legend>
   <div className="rule-fields">
    {tokens.map((key,i)=><label key={key}>{['Airport','STAR / procedure','Runway','Waypoint'][i]}
     <input aria-label={key} maxLength={[4,32,3,16][i]} value={draft.rule[key]} list={key==='fix'?'speed-fixes':undefined} onChange={e=>update(key,e.target.value.toUpperCase())}/>
    </label>)}
    <datalist id="speed-fixes">{(fixes||[]).map(f=><option key={f.name} value={f.name}/>)}</datalist>
    {Object.entries({aircraftCategory:categories,kind:kinds}).map(([key,opts])=><label key={key}>{key==='kind'?'Crossing':'Aircraft'}
     <select value={draft.rule[key]} onChange={e=>update(key,e.target.value)}>{Object.entries(opts).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select>
    </label>)}
    <label>IAS · kt<input type="number" min="80" max="400" value={draft.rule.knots} onChange={e=>update('knots',e.target.value)}/></label>
   </div>
   {stale?<p role="alert">Restrictions changed elsewhere. Cancel and reopen the rule.</p>:
    draft.rule.fix&&fixes?.length&&!fixes.some(f=>f.name===normalize(draft.rule.fix))?<p>Waypoint not in this scenario’s current fix list.</p>:null}
   <div className="buttons">
    <button className="primary" disabled={!!stale} onClick={()=>apply(false)}>Save restriction</button>
    <button onClick={()=>{edit(null);tell('');}}>Cancel</button>
    {draft.index>=0&&<button className="warn" disabled={!!stale} onClick={()=>apply(true)}>Remove</button>}
   </div>
  </fieldset>:<>
   <div className="rule-search"><input type="search" aria-label="Search restrictions" value={query} placeholder="Find STAR, runway or waypoint" onChange={e=>search(e.target.value)}/>
    <button className="primary" disabled={pending} onClick={()=>open(-1)}>Add restriction</button></div>
   <div className="buttons"><button disabled={pending} onClick={()=>transfer(true)}>Import JSON</button><button disabled={pending||!rules.length} onClick={()=>transfer(false)}>Export JSON</button></div>
   <div className="buttons"><button disabled={pending||!rules.length} onClick={()=>preset('save')}>Save speed set · {rules.length}</button><button disabled={pending} onClick={()=>preset('load')}>Load saved speeds</button></div>
   <div className="rule-list">
    {matches.map(({index,rule:r})=><button disabled={pending} key={index} title={r.source} onClick={()=>open(index)}>
     <strong>{r.fix}</strong><span>{kinds[r.kind]} {r.knots} kt</span>
     <span>{r.procedure} · {r.airport}/{r.runway}</span><span>{categories[r.aircraftCategory||'all']}</span><span>Edit</span>
    </button>)}
    {!matches.length&&<p>{rules.length?'No matching restrictions.':'No published speeds in this scenario yet.'}</p>}
   </div>
  </>}
  <div role="status">{pending?'Saving…':status}</div>
 </div>;
}
