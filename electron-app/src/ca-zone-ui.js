(()=>{
 const root=document.getElementById('caZones');
 let last,send,busy=false;
 root.innerHTML='<h3>3D conflict ignore zones</h3><p>Only pairs inside the same active zone are suppressed. Invisible hides the outline, not the rule. Altitudes in feet, inclusive.</p>'+
 '<div class="buttons"><label>Zone name<input id="zoneTitle" maxlength="48" placeholder="South final"></label><label>Floor<input type="number" id="zoneFloor" value="2000"></label><label>Ceiling<input type="number" id="zoneCeiling" value="5000"></label></div>'+
 '<div class="buttons" id="zoneDraw"></div><p role="status" id="zoneMessage"></p><div id="zoneRows"></div>'+
 '<h4>Presets · entire zone set</h4><div class="buttons" id="zonePresets"><input placeholder="New preset name" maxlength="48"><select aria-label="Saved zone sets"></select></div>';
 const el=id=>document.getElementById(id),note=el('zoneMessage'),bar=el('zonePresets'),list=bar.querySelector('select');
 async function run(action,fields={}){
  if(busy||!last)return;
  busy=true;
  try{
   const state=await send({revision:last,action,...fields});
   draw(state);
   note.textContent=action==='draw'?'Switch to EuroScope within 10 seconds. Left-click corners and right-click to finish.':['undo','done','cancel'].includes(action)?'Request sent to EuroScope.':'Saved.';
  }catch(e){note.textContent=e.message;}
  finally{busy=false;}
 }
 function button(parent,label,fn){
  const b=document.createElement('button');b.textContent=label;b.type='button';b.onclick=fn;parent.append(b);
 }
 button(el('zoneDraw'),'Draw in EuroScope',()=>run('draw',{name:el('zoneTitle').value,low:el('zoneFloor').valueAsNumber,high:el('zoneCeiling').valueAsNumber}));
 for(const [label,a] of [['Undo corner','undo'],['Finish','done'],['Cancel drawing','cancel']])button(el('zoneDraw'),label,()=>run(a));
 button(bar,'Save as preset',()=>run('save',{name:bar.querySelector('input').value.trim()}));
 button(bar,'Load preset',()=>{if(list.value&&confirm('Replace current zones with this preset?'))run('load',{index:list.selectedIndex});});
 button(bar,'Delete preset',()=>{if(list.value&&confirm('Delete this preset?'))run('forget',{index:list.selectedIndex});});
 function draw(s){
  if(s.revision===last)return;
  last=s.revision;
  const old=list.value;list.replaceChildren(...s.presets.map(n=>new Option(n,n)));
  if(s.presets.includes(old))list.value=old;
  const rows=el('zoneRows');rows.replaceChildren();
  rows.textContent=s.zones.length+' zones · '+s.zones.filter(z=>z.active&&z.invisible).length+' active but invisible';
  s.zones.forEach((z,index)=>{
   const row=document.createElement('div');row.className='buttons';rows.append(row);
   row.innerHTML='<label>Name<input maxlength="48"></label><label>Floor<input type="number"></label><label>Ceiling<input type="number"></label><label class="check"><input type="checkbox">Active</label><label class="check"><input type="checkbox">Invisible</label>';
   const [name,low,high,on,hide]=row.querySelectorAll('input');
   name.value=z.name;low.value=z.low;high.value=z.high;on.checked=z.active;hide.checked=z.invisible;
   const edit=()=>run('edit',{index,name:name.value,low:low.valueAsNumber,high:high.valueAsNumber,active:on.checked,invisible:hide.checked});
   on.onchange=hide.onchange=edit;
   button(row,'Apply',edit);
   button(row,'Delete',()=>{if(confirm('Delete '+z.name+'?'))run('delete',{index});});
  });
 }
 window.renderCAZones=(s,call)=>{send=call;if(!busy)draw(s);};
})();
