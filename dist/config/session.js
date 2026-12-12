import {identifyDevice,readPlan} from '../device/capabilities.js';
import {decodeBlock,patchBlock,fieldChanges} from './codecs.js';
import {createMacroPatcher,decodeMacros} from './macros.js';
import {validateReferenceEdits,advancedEdits,decodePattern} from './advanced.js';
import {A80Transport} from '../device/transport.js';
import {KEYS} from '../layout.js';

const origins=new WeakMap(),busyTransports=new WeakSet();
const copy=object=>structuredClone(object);
const copyBlocks=blocks=>Object.fromEntries(Object.entries(blocks).map(([id,bytes])=>[id,bytes.slice()]));
const freeze=object=>{for(const value of Object.values(object))if(value&&typeof value==='object')freeze(value);return Object.freeze(object);};
const stopped=()=>new DOMException('Đã dừng giao dịch.','AbortError');
// Apply found the device no longer matching the baseline snapshot; nothing was written.
export const EXTERNAL_CHANGE='A80RT_EXTERNAL_CHANGE';
const sameBytes=(a,b)=>a.length===b.length&&a.every((byte,i)=>byte===b[i]);
const editPath=(id,edit)=>id==='settings'||id==='lighting'||id==='macro'?`fields.${edit.field}`:`records[${edit.slot}].${edit.field}`;
// Rapid Trigger records are 8 bytes; byte 0 is the switch id that bounds DKS thresholds.
const sameSwitches=(a,b)=>a.length===b.length&&a.every((byte,i)=>i%8!==0||byte===b[i]);
// Post-write read-back of a whole written block. Macro and DKS compare every decoded macro /
// pattern (firmware may restamp their reserved and opaque bytes); other blocks compare bytes.
function sameWritten(id,actual,written,capability){
  if(id==='macro')return !fieldChanges(id,written,actual,[{field:'macros',value:null}],capability).length;
  if(id==='dks')return !fieldChanges(id,written,actual,Array.from({length:written.length/16},(_,slot)=>({slot,field:'pattern',value:null})),capability).length;
  return sameBytes(actual,written);
}
// Draft macro index -> index of the same macro in the read (null = created in this draft).
const macroIdentity=(bytes,capability)=>{try{return decodeMacros(bytes,capability).map((_,index)=>index);}catch{return null;}};
// What a key bound to macro `index` / DKS pattern `index` actually does. Firmware-owned flag
// and reserved bytes are left out, as in semantic read-back; a missing or unreadable target
// compares as its own value.
const macroContent=(bytes,index,capability)=>{try{const macro=decodeMacros(bytes,capability)[index];return JSON.stringify(macro?macro.events.map(({flags,...event})=>event):null);}catch{return 'unreadable';}};
const patternContent=(bytes,index)=>JSON.stringify(decodePattern(bytes,index));
const hasBinding=(bytes,type)=>{for(let offset=0;offset<bytes.length;offset+=4)if(bytes[offset]===type)return true;return false;};
// Keys ("layer:slot") bound to DKS pattern `index`. A pattern has one owner key at a time.
const dksOwners=(blocks,index)=>{const owners=[];for(const id of ['keymap','fn']){const data=blocks[id];if(data)for(let o=0;o<data.length;o+=4)if(data[o]===8&&data[o+1]===index)owners.push(`${id}:${o/4}`);}return owners;};
// The other key of the RS/SOCD pair a key belongs to in `blocks`, if any.
const pairPartner=(data,slot)=>{if(!data)return null;const o=slot*4;if(data[o]!==11&&data[o]!==12)return null;
  const members=[data[o+2],data[o+3]].map(usage=>KEYS.find(key=>key.usage===usage)?.slot);return members.includes(slot)?members.find(member=>member!==undefined&&member!==slot)??null:null;};
// Blocks that hold references into the blocks being written (or that a written block points
// into). They are not written, but another client changing them since the read can leave a
// dangling or misdirected reference: a deleted macro still bound to a key, a DKS pattern now
// shared with another key, a switch whose travel no longer fits a DKS threshold. Fn stays
// read-only: it is only ever re-read here, never written.
function dependentBlocks(planIds,edits,draft){
  const deps=new Map(),add=(id,mode='bytes')=>{if(!planIds.has(id)&&deps.get(id)!=='bytes')deps.set(id,mode);};
  const layers=planIds.has('keymap')||planIds.has('fn');
  if(planIds.has('macro')){add('keymap');add('fn');}
  if(planIds.has('dks')){add('keymap');add('fn');add('rt','switches');}
  if(layers){add('keymap');add('fn');add('macro');add('dks');if(hasBinding(draft.keymap,8)||hasBinding(draft.fn,8))add('rt','switches');}
  if(planIds.has('rt')&&[...(edits.get('rt')?.values()??[])].some(edit=>edit.field==='switchId')){add('keymap');add('fn');add('dks');}
  return deps;
}
function checkConnection(transport,capability,sessionId,signal){
  if(signal?.aborted)throw stopped();
  const state=transport.getState();
  if(!state.opened||state.sessionId!==sessionId)throw new Error('Device session changed or disconnected. Read a new snapshot.');
  if(identifyDevice(transport.device)!==capability)throw new Error('Device identity does not match snapshot.');
}
function snapshotView(identity,blocks,coverage,provenance){
  // Typed arrays cannot be frozen. Return fresh byte copies on every access.
  const saved=copyBlocks(blocks);
  return Object.freeze({identity:freeze(copy(identity)),get blocks(){return copyBlocks(saved);},coverage:freeze(copy(coverage)),provenance:freeze(copy(provenance))});
}
function completeCoverage(blocks,coverage,plan){
  return plan.every(({id,length})=>blocks[id]?.length===length&&coverage?.[id]?.complete===true&&coverage[id].expectedBytes===length&&coverage[id].receivedBytes===length);
}

// Only this complete device read can mint live provenance. Serialized snapshots
// remain useful for drafts, but cannot recover this nonserializable origin token.
export async function readSnapshot(transport,capability,{signal,onProgress=()=>{}}={}){
  const plan=readPlan(capability);
  if(!(transport instanceof A80Transport))throw new Error('Snapshot requires A80Transport.');
  if(busyTransports.has(transport))throw new Error('Một giao dịch đang chạy.');
  const sessionId=transport.getState().sessionId;
  checkConnection(transport,capability,sessionId,signal);busyTransports.add(transport);
  try{
    return await transport.withTransaction(async io=>{
      const {writeEpoch}=transport.getState(),blocks={},coverage={};
      const total=plan.reduce((sum,block)=>sum+block.length,0);let completed=0;
      for(const {id,command,length} of plan){
        checkConnection(transport,capability,sessionId,signal);
        const bytes=await io.readBlock(command,length,{signal});
        checkConnection(transport,capability,sessionId,signal);
        blocks[id]=decodeBlock(id,bytes,capability).bytes;
        coverage[id]={complete:true,expectedBytes:length,receivedBytes:bytes.length};completed+=length;
        onProgress({phase:'read',block:id,completed,total});
      }
      checkConnection(transport,capability,sessionId,signal);
      if(transport.getState().writeEpoch!==writeEpoch)throw new Error('Snapshot became stale during reading; read a new snapshot.');
      const snapshot=snapshotView(capability.identity,blocks,coverage,{source:'device',sessionId,writeEpoch,readAt:new Date().toISOString()});
      origins.set(snapshot,{transport,sessionId,writeEpoch,capability});return snapshot;
    },{signal,sessionId});
  }finally{busyTransports.delete(transport);}
}

// Independent re-apply units for a rebase whose combined transaction failed. Edits that are
// only valid together stay together: the macro list with every key bound to a macro or repaired
// for it, each DKS pattern with its key, the two keys of an advanced pair, and each Rapid
// Trigger slot (switch and distances are validated together).
// Keys of an RS/SOCD pair, in the read or the fresh snapshot, that are both edited (e.g. both
// cleared by "Bỏ gán") form one unit: clearing either key alone leaves half a pair.
function rebaseUnits(kept,repairs,base,fresh){
  const keyOf=(id,edit)=>{
    const value=edit.field==='binding'?edit.value:null;
    if(id==='macro'||value?.type==='macro'||repairs.has(`${id}:${edit.slot}`))return 'macro';
    if(id==='dks')return `dks:${edit.slot}`;
    if(value?.type==='dks')return `dks:${value.index}`;
    if(value?.type==='rs'||value?.type==='socd')return `pair:${id}:${JSON.stringify(value)}`;
    if(id==='rt')return `rt:${edit.slot}`;
    return `${id}:${edit.slot??'global'}:${edit.field}`;
  };
  const parent=new Map(),root=key=>{while(parent.get(key)!==key){parent.set(key,parent.get(parent.get(key)));key=parent.get(key);}return key;};
  const join=(a,b)=>{a=root(a);b=root(b);if(a!==b)parent.set(b,a);};
  const entries=[],bindingKeys=new Map();
  for(const [id,edits]of Object.entries(kept))for(const edit of edits){
    const key=keyOf(id,edit);if(!parent.has(key))parent.set(key,key);entries.push({id,edit,key});
    if((id==='keymap'||id==='fn')&&edit.field==='binding')bindingKeys.set(`${id}:${edit.slot}`,key);
  }
  for(const [member,key]of bindingKeys){
    const [id,slot]=member.split(':');
    for(const blocks of [base,fresh]){const partner=pairPartner(blocks?.[id],Number(slot));const other=partner===null?undefined:bindingKeys.get(`${id}:${partner}`);if(other)join(key,other);}
  }
  const units=new Map();
  for(const {id,edit,key}of entries){const unitKey=root(key),unit=units.get(unitKey)??{};(unit[id]??=[]).push(edit);units.set(unitKey,unit);}
  return [...units.values()];
}
function dksCycles(units,draft){
  const ownerUnit=new Map();
  units.forEach((unit,i)=>{for(const id of ['keymap','fn'])for(const edit of unit[id]??[])if(edit.field==='binding')ownerUnit.set(`${id}:${edit.slot}`,i);});
  const deps=units.map((unit,i)=>{
    const next=new Set();
    for(const id of ['keymap','fn'])for(const edit of unit[id]??[])if(edit.field==='binding'&&edit.value?.type==='dks'){
      for(const owner of dksOwners(draft,edit.value.index)){const target=ownerUnit.get(owner);if(target!==undefined&&target!==i)next.add(target);}
    }
    return [...next];
  });
  let clock=0;const index=Array(units.length).fill(-1),low=Array(units.length).fill(0),onStack=Array(units.length).fill(false),stack=[],cycles=[];
  const visit=u=>{
    index[u]=low[u]=clock++;stack.push(u);onStack[u]=true;
    for(const v of deps[u]){
      if(index[v]===-1){visit(v);low[u]=Math.min(low[u],low[v]);}
      else if(onStack[v])low[u]=Math.min(low[u],index[v]);
    }
    if(low[u]===index[u]){
      const scc=[];for(let v=-1;v!==u;){v=stack.pop();onStack[v]=false;scc.push(v);}
      if(scc.length>1)cycles.push(scc);
    }
  };
  for(let i=0;i<units.length;i++)if(index[i]===-1&&deps[i].length)visit(i);
  return cycles;
}
export class ConfigSession {
  #capability;#snapshot;#blocks;#draft;#edits=new Map();#origin;#applying=false;#plan;#invalidReason=null;#patchMacro;
  // #macroSource: which read macro each draft macro came from, across chained macro edits, so a
  // stored macro list always names read macros (never an intermediate draft index).
  // #macroRepairs: key bindings changed only to repair references of a macro list edit
  // ("id:slot"). They are only valid together with that macro list.
  #macroSource=null;#macroRepairs=new Set();
  constructor(snapshot,capability){
    this.#plan=readPlan(capability);this.#capability=capability;
    if(!snapshot||identifyDevice(snapshot.identity)!==capability)throw new Error('Snapshot identity does not match capability.');
    const blocks=snapshot.blocks;
    if(!blocks||typeof blocks!=='object')throw new Error('Snapshot blocks are required.');
    for(const id of Object.keys(blocks))if(!Object.hasOwn(capability.blocks,id))throw new Error(`Unknown block ${id}.`);
    this.#blocks=Object.fromEntries(Object.entries(blocks).map(([id,bytes])=>[id,decodeBlock(id,bytes,capability).bytes]));
    this.#snapshot=snapshotView(capability.identity,this.#blocks,snapshot.coverage??{},snapshot.provenance??{source:'unknown'});
    this.#origin=origins.get(snapshot);this.#draft=copyBlocks(this.#blocks);
    if(this.#blocks.macro){this.#patchMacro=createMacroPatcher(this.#blocks.macro,capability);this.#macroSource=macroIdentity(this.#blocks.macro,capability);}
    if(this.#origin)origins.set(this.#snapshot,this.#origin);
  }
  get snapshot(){return this.#snapshot;}
  get draft(){return copyBlocks(this.#draft);}
  get applying(){return this.#applying;}
  get invalidated(){return this.#invalidReason!==null;}
  get invalidReason(){return this.#invalidReason;}
  invalidate(reason='Snapshot đã hết hiệu lực; đọc lại cấu hình.'){this.#invalidReason=reason;}
  #editable(){
    if(this.#applying)throw new Error('Một giao dịch đang chạy.');
    if(this.invalidated)throw new Error(this.#invalidReason);
    if(!completeCoverage(this.#blocks,this.#snapshot.coverage,this.#plan))throw new Error('Complete snapshot coverage is required before editing.');
  }
  edit(blockId,edits){return this.transaction({[blockId]:edits});}
  advanced(binding){return this.transaction(advancedEdits(this.#draft,binding,this.#capability));}
  preview(groups){
    const shadow=new ConfigSession({...this.#snapshot,blocks:this.#draft,provenance:{source:'profile'}},this.#capability);
    shadow.#patchMacro=this.#patchMacro;return shadow.transaction(groups);
  }
  transaction(groups){
    this.#editable();if(!groups||typeof groups!=='object'||Array.isArray(groups))throw new Error('Edit groups required.');
    // A macro list has one identity mapping per transaction. Reject ambiguous
    // repeated lists before any group is staged or reference identity is lost.
    if(Array.isArray(groups.macro)&&groups.macro.filter(edit=>edit?.field==='macros').length>1)throw new Error('Duplicate macro list edits are not allowed in one transaction.');
    const draft=copyBlocks(this.#draft),saved=new Map(this.#edits);let remaps=[];
    for(const [id,edits]of Object.entries(groups)){
      const result=patchBlock(id,draft[id],edits,this.#capability,{patchMacro:this.#patchMacro});draft[id]=result.bytes;
      if(id==='macro')remaps=result.referenceChanges??[];
      const fields=new Map(saved.get(id)??[]);for(const edit of edits)fields.set(`${edit.slot??'global'}:${edit.field}`,copy(edit));saved.set(id,fields);
    }
    if(groups.macro?.some(edit=>edit.field==='macros')){
      for(const id of ['keymap','fn'])for(let slot=0;slot<this.#draft[id].length/4;slot++){
        const offset=slot*4;if(this.#draft[id][offset]!==6||!remaps.some(r=>r.before===this.#draft[id][offset+1]))continue;
        if(!groups[id]?.some(e=>e.slot===slot&&e.field==='binding'))throw new Error(`${id}[${slot}] macro reference requires repair in the same transaction.`);
      }
    }
    // One owner per DKS pattern, checked on the draft this transaction produces: a key bound to
    // pattern N while another key still holds N (e.g. a rebase fallback unit whose handoff partner
    // failed) would make two keys share one pattern.
    for(const id of ['keymap','fn'])for(const edit of groups[id]??[]){
      if(edit?.field!=='binding'||edit.value?.type!=='dks')continue;
      const others=dksOwners(draft,edit.value.index).filter(owner=>owner!==`${id}:${edit.slot}`);
      if(others.length)throw new Error(`${id}[${edit.slot}] DKS pattern ${edit.value.index} already used by another key reference (${others.join(', ')}).`);
    }
    if(Object.keys(groups).some(id=>['keymap','fn','macro','dks','rt'].includes(id))){
      const errors=validateReferenceEdits(this.#draft,draft,groups,this.#capability);
      if(errors.length)throw new Error(errors.join('; '));
    }
    let source=this.#macroSource;const repairs=new Set(this.#macroRepairs),list=groups.macro?.find(edit=>edit.field==='macros');
    if(list){
      // Re-express the list against the read: a macro that came from read macro k keeps
      // sourceIndex k, a macro created in this draft (even one edited again) carries none.
      source=list.value.map(macro=>macro.sourceIndex===undefined?null:(this.#macroSource?.[macro.sourceIndex]??null));
      saved.get('macro').set('global:macros',{...copy(list),value:list.value.map((macro,index)=>{const {sourceIndex,...rest}=copy(macro);return source[index]===null?rest:{...rest,sourceIndex:source[index]};})});
    }
    for(const id of ['keymap','fn'])for(const edit of groups[id]??[]){
      if(edit.field!=='binding')continue;
      const offset=edit.slot*4,repair=!!list&&this.#draft[id][offset]===6&&remaps.some(r=>r.before===this.#draft[id][offset+1]);
      repairs[repair?'add':'delete'](`${id}:${edit.slot}`);
    }
    this.#draft=draft;this.#edits=saved;this.#macroSource=source;this.#macroRepairs=repairs;return this.diff();
  }
  revert(){this.#editable();this.#edits.clear();this.#draft=copyBlocks(this.#blocks);this.#macroSource=this.#blocks.macro?macroIdentity(this.#blocks.macro,this.#capability):null;this.#macroRepairs.clear();}
  // The user's own edits (only fields that still differ from the read) and the read they were
  // made on. After another client changed the keyboard, rebase() re-applies exactly these onto
  // a fresh read instead of a whole-draft copy, so untouched fields keep their new values.
  pendingEdits(){
    const changed=new Set(this.diff().map(change=>`${change.block}:${change.path}`)),groups={};
    const macroList=[...(this.#edits.get('macro')?.values()??[])].some(edit=>changed.has(`macro:${editPath('macro',edit)}`));
    for(const [id,fields]of this.#edits){
      // Macro repairs must travel with the macro list even when a binding byte did not change.
      const edits=[...fields.values()].filter(edit=>changed.has(`${id}:${editPath(id,edit)}`)||(macroList&&(id==='keymap'||id==='fn')&&edit.field==='binding'));
      if(edits.length)groups[id]=edits.map(edit=>copy(edit));
    }
    const macroRepairs=[...this.#macroRepairs].filter(key=>{const [id,slot]=key.split(':');return groups[id]?.some(edit=>edit.field==='binding'&&edit.slot===Number(slot));});
    return {identity:copy(this.#capability.identity),baseline:copyBlocks(this.#blocks),groups,macroRepairs};
  }
  // Field-level three-way merge: base = pending.baseline, theirs = this session's fresh read,
  // ours = pending.groups. A field the other client also changed is a conflict and keeps the
  // device value; every other edit is re-applied in one atomic transaction.
  rebase(pending){
    this.#editable();
    if(!pending?.baseline||!pending.groups||typeof pending.groups!=='object')throw new Error('No pending edits to re-apply.');
    if(identifyDevice(pending.identity)!==this.#capability)throw new Error('Pending edits belong to another device model.');
    const base=pending.baseline,fresh=this.#blocks,conflicts=[],kept={};
    const conflict=(id,edit)=>conflicts.push({block:id,path:editPath(id,edit)});
    for(const [id,edits]of Object.entries(pending.groups)){
      if(!Object.hasOwn(fresh,id)||!base[id]||base[id].length!==fresh[id].length)throw new Error(`Pending edits for ${id} do not match this snapshot.`);
      for(const edit of edits){
        // A block that no longer decodes (e.g. a macro pointer another client left out of range)
        // cannot be merged field by field: only the edits on that block conflict.
        let changed;try{changed=fieldChanges(id,base[id],fresh[id],[edit],this.#capability).length>0;}catch{changed=true;}
        if(changed)conflict(id,edit);
        else (kept[id]??=[]).push(edit);
      }
    }
    // References: if another client changed which keys use macros or DKS patterns, a re-applied
    // macro list or pattern could hit their keys. Keep theirs and skip ours for that reference.
    const refsChanged=type=>['keymap','fn'].some(id=>{for(let o=0;o<fresh[id].length;o+=4)if((base[id][o]===type||fresh[id][o]===type)&&!sameBytes(base[id].slice(o,o+4),fresh[id].slice(o,o+4)))return true;return false;});
    let macroSkipped=conflicts.some(c=>c.block==='macro');
    if(!macroSkipped&&kept.macro&&refsChanged(6)){for(const edit of kept.macro)conflict('macro',edit);delete kept.macro;macroSkipped=true;}
    // DKS is scoped per pattern: a pattern edit is skipped only when another client changed which
    // keys use that same pattern; a key bound to pattern N elsewhere leaves pattern M alone.
    const skippedPatterns=new Set(conflicts.filter(c=>c.block==='dks').map(c=>Number(/records\[(\d+)\]/.exec(c.path)[1])));
    const ownersChanged=index=>dksOwners(base,index).join()!==dksOwners(fresh,index).join();
    if(kept.dks){
      kept.dks=kept.dks.filter(edit=>{if(!ownersChanged(edit.slot))return true;skippedPatterns.add(edit.slot);conflict('dks',edit);return false;});
      if(!kept.dks.length)delete kept.dks;
    }
    const repairs=new Set(Array.isArray(pending.macroRepairs)?pending.macroRepairs:[]);
    // A key assigned to a macro or DKS pattern whose content another client changed (or
    // removed) would now run something the user never chose: keep the keyboard's binding.
    const targetChanged=value=>{
      if(value?.type==='macro')return !base.macro||!fresh.macro||macroContent(base.macro,value.index,this.#capability)!==macroContent(fresh.macro,value.index,this.#capability);
      if(value?.type==='dks')return !base.dks||!fresh.dks||patternContent(base.dks,value.index)!==patternContent(fresh.dks,value.index);
      return false;
    };
    for(const id of ['keymap','fn'])if(kept[id]){
      kept[id]=kept[id].filter(edit=>{
        const value=edit.field==='binding'?edit.value:null;
        const drop=(macroSkipped&&(value?.type==='macro'||repairs.has(`${id}:${edit.slot}`)))||(value?.type==='dks'&&skippedPatterns.has(value.index))||targetChanged(value);
        if(drop)conflict(id,edit);return !drop;
      });
      if(!kept[id].length)delete kept[id];
    }
    // One owner per DKS pattern: a key the user binds to pattern N is a conflict when another key
    // owns N in the fresh read and is not moved off it by the user's own re-applied edits.
    for(let dropped=true;dropped;){
      dropped=false;const rebound=new Map();
      for(const id of ['keymap','fn'])for(const edit of kept[id]??[])if(edit.field==='binding')rebound.set(`${id}:${edit.slot}`,edit.value);
      for(const id of ['keymap','fn'])if(kept[id]){
        kept[id]=kept[id].filter(edit=>{
          const value=edit.field==='binding'?edit.value:null;if(value?.type!=='dks')return true;
          const self=`${id}:${edit.slot}`,foreign=dksOwners(fresh,value.index).some(owner=>{if(owner===self)return false;const next=rebound.get(owner);return !next||(next.type==='dks'&&next.index===value.index);});
          if(foreign){conflict(id,edit);dropped=true;}return !foreign;
        });
        if(!kept[id].length)delete kept[id];
      }
    }
    if(!Object.keys(kept).length)return {applied:[],conflicts};
    try{this.transaction(kept);}catch(error){
      // One edit that no longer fits the fresh read must not discard the others: retry each
      // independent unit (a macro list with its key repairs, a DKS pattern with its key, an
      // advanced pair, or one block's plain edits) on its own and report what still failed.
      // Units are retried until none succeeds any more, so their order does not matter: a unit that
      // depends on another (a key taking a DKS pattern another key moves off) applies only after it.
      // Mutual DKS pattern swaps (e.g. W 1->2 and S 2->1) cannot succeed one key at a time, so any
      // cycle of remaining DKS units is tried together in one transaction before giving up.
      const failed=[],reasons=new Map();let message=error.message??String(error),remaining=rebaseUnits(kept,repairs,base,fresh);
      for(let progress=true;progress&&remaining.length;){
        progress=false;remaining=remaining.filter(unit=>{try{this.transaction(unit);progress=true;return false;}catch(unitError){reasons.set(unit,unitError.message??String(unitError));return true;}});
        if(!progress&&remaining.length>1){
          const applied=new Set();
          for(const scc of dksCycles(remaining,this.#draft)){
            const merged={};for(const i of scc)for(const [id,edits]of Object.entries(remaining[i]))(merged[id]??=[]).push(...edits);
            try{this.transaction(merged);for(const i of scc)applied.add(i);progress=true;}catch{}
          }
          if(applied.size)remaining=remaining.filter((_,i)=>!applied.has(i));
        }
      }
      for(const unit of remaining){message=reasons.get(unit);for(const [id,edits]of Object.entries(unit))for(const edit of edits)failed.push({block:id,path:editPath(id,edit)});}
      return {applied:this.diff().map(({block,path})=>({block,path})),conflicts,failed,error:message};
    }
    return {applied:this.diff().map(({block,path})=>({block,path})),conflicts};
  }
  // Chụp bản nháp để "Lấy lại" sau khi người dùng bấm Hoàn tác nhầm.
  checkpoint(){return {draft:copyBlocks(this.#draft),edits:new Map([...this.#edits].map(([id,fields])=>[id,new Map(fields)])),macroSource:this.#macroSource?.slice()??null,macroRepairs:new Set(this.#macroRepairs)};}
  restore(point){
    this.#editable();if(!point?.draft||!(point.edits instanceof Map))throw new Error('Không có bản nháp để lấy lại.');
    this.#draft=copyBlocks(point.draft);this.#edits=new Map([...point.edits].map(([id,fields])=>[id,new Map(fields)]));
    this.#macroSource=Array.isArray(point.macroSource)?point.macroSource.slice():(this.#blocks.macro?macroIdentity(this.#blocks.macro,this.#capability):null);
    this.#macroRepairs=new Set(point.macroRepairs??[]);return this.diff();
  }
  diff(){
    return this.#plan.flatMap(({id})=>this.#edits.has(id)?fieldChanges(id,this.#blocks[id],this.#draft[id],[...this.#edits.get(id).values()],this.#capability):[]);
  }
  // verifyBaseline (the app always sets it): re-read the blocks about to be written and
  // abort before any write frame when another client changed them since the snapshot.
  // Off by default so direct transport callers keep frame-exact behaviour.
  async apply(transport,{signal,onProgress=()=>{},verifyBaseline=false}={}){
    if(this.#applying||busyTransports.has(transport))throw new Error('Một giao dịch đang chạy.');
    const result={status:'failed',writtenBlocks:[],verifiedFields:[],attemptedBlocks:[]};
    if(!(transport instanceof A80Transport))return {...result,error:'Apply requires A80Transport.'};
    this.#applying=true;busyTransports.add(transport);
    let activeBlock;
    try{
      if(this.invalidated)throw new Error(this.#invalidReason);
      if(!this.#origin||this.#origin.transport!==transport||this.#origin.capability!==this.#capability||this.#snapshot.provenance.source!=='device')throw new Error('Only a complete device-read snapshot from this transport can write; sample/import provenance is not writable.');
      if(!completeCoverage(this.#blocks,this.#snapshot.coverage,this.#plan))throw new Error('Complete snapshot coverage is required before writing.');
      return await transport.withTransaction(async io=>{
        const sessionId=this.#origin.sessionId;let writeEpoch=this.#origin.writeEpoch;
        const check=()=>{
          checkConnection(transport,this.#capability,sessionId,signal);
          if(transport.getState().writeEpoch!==writeEpoch)throw new Error('Snapshot is stale after another write; read a new snapshot.');
        };
        check();
        if(!transport.getWriteState().qualified)throw new Error('Write ACK qualification is unavailable for this device.');
        const changes=this.diff(),changedIds=new Set(changes.map(change=>change.block));
        const plan=this.#plan.filter(block=>changedIds.has(block.id));
        if(!plan.length)return {...result,status:'verified'};
        // Preflight the entire atomic intent before any write/control or progress
        // callback. A known blocked command keeps the fresh baseline and draft.
        for(const command of [...plan.map(block=>this.#capability.blocks[block.id].writeCommand),0]){
          const state=transport.getWriteState(command);
          if(!state.ready)throw new Error(state.reason??'Write command qualification is unavailable for this device.');
        }
        // Overwrite guard: each changed block is written whole, so a change made
        // since the baseline read by another client (the tray exe, another tab or
        // the vendor driver) would be silently reverted. Re-read exactly those
        // blocks with the same read commands as the snapshot and stop before any
        // write frame if one differs. Reads do not change the write epoch.
        if(verifyBaseline){
          const conflicts=[],deps=dependentBlocks(changedIds,this.#edits,this.#draft);
          const checks=[...plan.map(block=>({...block,mode:'bytes'})),...this.#plan.filter(block=>deps.has(block.id)).map(block=>({...block,mode:deps.get(block.id)}))];
          let checked=0;
          for(const {id,command,length,mode} of checks){
            check();
            onProgress({phase:'preflight',block:id,completed:checked,total:checks.length});
            check();
            const current=decodeBlock(id,await io.readBlock(command,length,{signal}),this.#capability).bytes;
            check();checked++;
            if(!(mode==='switches'?sameSwitches:sameBytes)(current,this.#blocks[id]))conflicts.push(id);
          }
          if(conflicts.length){
            const error=new Error(`Device configuration changed outside this session since it was read (${conflicts.join(', ')}); nothing was sent.`);
            error.code=EXTERNAL_CHANGE;error.conflicts=conflicts;throw error;
          }
        }
        for(const {id} of plan){
          check();
          onProgress({phase:'write',block:id,completed:result.writtenBlocks.length,total:plan.length});
          check();
          activeBlock=id;result.attemptedBlocks.push(id);
          writeEpoch++;
          await io.writeBlock(this.#capability.blocks[id].writeCommand,this.#draft[id],{signal});
          result.writtenBlocks.push(id);activeBlock=undefined;
        }
        check();
        onProgress({phase:'control',completed:plan.length,total:plan.length});
        check();
        // Source post-write step. This does not establish flash persistence.
        writeEpoch++;
        await io.sendControl(0,Uint8Array.of(0,0,0,0),{signal});
        const actualBlocks=copyBlocks(this.#blocks),mismatches=[],external=[];
        for(const {id,command,length} of plan){
          check();
          onProgress({phase:'readback',block:id,completed:result.verifiedFields.length,total:changes.length});
          check();
          const actual=await io.readBlock(command,length,{signal});
          check();
          actualBlocks[id]=decodeBlock(id,actual,this.#capability).bytes;
          const fields=changes.filter(change=>change.block===id),paths=new Set(fields.map(change=>change.path));
          const edits=[...this.#edits.get(id).values()].filter(edit=>paths.has(id==='settings'||id==='lighting'||id==='macro'?`fields.${edit.field}`:`records[${edit.slot}].${edit.field}`));
          if(edits.length!==fields.length)throw new Error(`Read-back cannot resolve every semantic field in ${id}; verification is unavailable.`);
          // Reapplying desired semantic values to the read bytes must be a no-op.
          // This checks all owned channels/bits, without comparing volatile or
          // opaque neighbors and without depending on a write-payload echo.
          const different=new Set((id==='macro'?fieldChanges(id,actualBlocks[id],this.#draft[id],edits,this.#capability):patchBlock(id,actualBlocks[id],edits,this.#capability).changes).map(change=>change.path));
          for(const {block,path} of fields){
            if(different.has(path))mismatches.push(`${block}:${path}`);
            else result.verifiedFields.push({block,path});
          }
          // The whole block was written, so with the overwrite guard on, every byte must read
          // back as written. A difference outside the edited fields means another client wrote
          // during this Apply (its later write landed on top of ours).
          if(verifyBaseline&&!sameWritten(id,actualBlocks[id],this.#draft[id],this.#capability))external.push(id);
        }
        if(mismatches.length)throw new Error(`Read-back mismatch: ${mismatches.join(', ')}.`);
        if(external.length){
          const error=new Error(`Read-back of ${external.join(', ')} differs outside this draft: another app or tab wrote to the keyboard during this Apply. Read the configuration again.`);
          error.code=EXTERNAL_CHANGE;error.conflicts=external;throw error;
        }
        check();
        onProgress({phase:'verified',completed:changes.length,total:changes.length});
        check();
        this.#blocks=actualBlocks;this.#draft=copyBlocks(actualBlocks);this.#edits.clear();
        this.#macroSource=macroIdentity(actualBlocks.macro,this.#capability);this.#macroRepairs.clear();
        // Semantic verification does not attest opaque readback bytes. Rebase
        // ownership conservatively from the actual capture after verified apply.
        this.#patchMacro=createMacroPatcher(actualBlocks.macro,this.#capability);
        this.#origin={...this.#origin,writeEpoch};
        this.#snapshot=snapshotView(this.#capability.identity,actualBlocks,this.#snapshot.coverage,{...this.#snapshot.provenance,writeEpoch,verifiedAt:new Date().toISOString()});
        origins.set(this.#snapshot,this.#origin);return {...result,status:'verified'};
      },{signal,sessionId:this.#origin.sessionId,writeEpoch:this.#origin.writeEpoch});
    }catch(error){
      const mayHaveWritten=result.writtenBlocks.length>0||(error.writeProgress?.sentChunks??0)>0;
      if(mayHaveWritten)this.invalidate('Chưa xác nhận trạng thái thiết bị sau khi ghi; đọc lại đủ 9 nhóm cấu hình trước khi chỉnh sửa hoặc áp dụng tiếp. Bản nháp chỉ còn đến khi đọc lại; hoàn tác cục bộ không chứng minh thiết bị đã khôi phục.');
      if(activeBlock&&(error.writeProgress?.sentChunks??0)>0)result.partialBlock=activeBlock;
      if(error.writeProgress)result.writeProgress=copy(error.writeProgress);
      if(error.code===EXTERNAL_CHANGE)result[mayHaveWritten?'externalChanges':'conflicts']=[...error.conflicts];
      return {...result,status:mayHaveWritten?'unconfirmed':'failed',error:error.message??String(error)};
    }finally{this.#applying=false;busyTransports.delete(transport);}
  }
}
