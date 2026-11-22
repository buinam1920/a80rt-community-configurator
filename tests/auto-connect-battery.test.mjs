import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {identifyDevice} from '../dist/device/capabilities.js';
import {ConfigSession} from '../dist/config/session.js';

const measured=JSON.parse(fs.readFileSync(new URL('./fixtures/a80rt-dongle-write-qualification.json',import.meta.url)));
const synthetic=JSON.parse(fs.readFileSync(new URL('./fixtures/synthetic/config-blocks.json',import.meta.url)));
const cap=identifyDevice({vendorId:0x0c45,productId:0xfefc,productName:'A80RT U Dongle'});

// Synthetic receiver answering reads only; the info prefix (identity + firmware 1.37)
// is the measured one, battery byte 17 is set by each test.
class Receiver extends EventTarget {
  vendorId=0x0c45;productId=0xfefc;productName='A80RT U Dongle';opened=false;sent=[];
  collections=[{usagePage:0xff80,usage:1,inputReports:[{reportId:0,items:[{reportSize:8,reportCount:32}]}],outputReports:[{reportId:0,items:[{reportSize:8,reportCount:32}]}]}];
  blocks=Object.fromEntries(Object.entries(synthetic.blocks).map(([id,bytes])=>[id,Uint8Array.from(bytes)]));
  constructor(battery){super();this.blocks.device.set(measured.deviceInfoPrefix.payload0to10,0);this.blocks.device[17]=battery;}
  async open(){this.opened=true;} async close(){this.opened=false;}
  async sendReport(reportId,packet){
    this.sent.push(packet.slice());const command=packet[1],offset=packet[3]|packet[4]<<8,count=packet[2];
    const reply=new Uint8Array(32);reply.set([0x55,command,count,packet[3],packet[4],0,packet[6],0]);
    const block=Object.entries(cap.blocks).find(([,block])=>block.command===command);
    if(block)reply.set(this.blocks[block[0]].slice(offset,offset+count),8);
    queueMicrotask(()=>{const event=new Event('inputreport');event.reportId=0;event.data=new DataView(reply.buffer);this.dispatchEvent(event);});
  }
}
class Element {
  textContent='';hidden=false;disabled=false;open=false;listeners=new Map();style={setProperty(){}};classList={toggle(){}};dataset={};
  children=[];get options(){return this.children;}
  append(...children){this.children.push(...children);}replaceChildren(...children){this.children=children;}setAttribute(){}removeEventListener(){}
  addEventListener(type,callback){this.listeners.set(type,callback);}
  async trigger(type,event={}){await this.listeners.get(type)?.(event);}
}
const settle=async()=>{for(let i=0;i<40;i++)await new Promise(resolve=>setImmediate(resolve));};
async function host(tag,{permitted,requestDevice}){
  const elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
  const old={document:globalThis.document,window:globalThis.window,navigator:Object.getOwnPropertyDescriptor(globalThis,'navigator')};
  const hid=new EventTarget();hid.getDevices=async()=>permitted;hid.requestDevice=requestDevice??(async()=>{throw new Error('chooser must not open');});
  globalThis.document={getElementById:get,createElement:()=>new Element(),createTextNode:text=>({textContent:text}),title:'A80RT Configurator'};
  globalThis.window={isSecureContext:true};Object.defineProperty(globalThis,'navigator',{configurable:true,value:{hid}});
  const interval=globalThis.setInterval;let batteryPoll,batteryInterval;
  globalThis.setInterval=(callback,ms,...args)=>{if(callback.name==='pollBattery'){batteryPoll=callback;batteryInterval=ms;}return interval(callback,ms,...args);};
  try{await import(`../dist/app.js?${tag}`);await settle();}finally{globalThis.setInterval=interval;}
  const meta=()=>Object.fromEntries(get('device-meta').children.reduce((rows,el,i,all)=>i%2?rows:[...rows,[el.textContent,all[i+1]?.textContent]],[]));
  const restore=async()=>{await get('disconnect-button').trigger('click');globalThis.document=old.document;globalThis.window=old.window;if(old.navigator)Object.defineProperty(globalThis,'navigator',old.navigator);else delete globalThis.navigator;};
  return {get,meta,hid,restore,pollBattery:()=>batteryPoll(),batteryInterval};
}

test('battery polling replaces 80% with a critical reading and warns immediately',async()=>{
  const device=new Receiver(80),{get,meta,pollBattery,batteryInterval,restore}=await host('battery-drop',{permitted:[device]});
  try{
    assert.equal(batteryInterval,5000);
    assert.equal(meta()['Pin'],'80%');
    device.blocks.device[17]=3;
    await pollBattery();
    assert.equal(meta()['Pin'],'3%');
    assert.match(document.title,/3%/);
    assert.equal(get('battery-chip').dataset.level,'low');
    assert.match(get('toast').textContent,/Pin còn 3%/);
    assert.ok(device.sent.every(packet=>packet[1]>=0x10&&packet[1]<=0x18),'polling only reads');
  }finally{await restore();}
});

test('a failed battery poll keeps the last value, marked as last known, until a fresh reading',async()=>{
  const device=new Receiver(80),{get,meta,pollBattery,restore}=await host('battery-stale',{permitted:[device]});
  const send=device.sendReport;
  try{
    device.sendReport=async()=>{throw new Error('battery read failed');};
    await pollBattery();
    assert.equal(get('battery-chip').hidden,false,'the last value stays visible');
    assert.equal(get('battery-chip').dataset.stale,'true','and is marked as last known');
    assert.match(meta()['Pin'],/^80% · lần cuối \d\d:\d\d$/);
    device.sendReport=send;device.blocks.device[17]=3;
    await pollBattery();
    assert.equal(meta()['Pin'],'3%');
    assert.equal(get('battery-chip').dataset.stale,'false');
  }finally{device.sendReport=send;await restore();}
});

test('unchanged successful battery polls refresh the native tray without changing window activity',async()=>{
  const originalFetch=globalThis.fetch,originalEvents=globalThis.EventSource,posts=[];
  globalThis.fetch=async(url,options)=>{
    if(url==='./hotkeys/state')posts.push(JSON.parse(options.body));
    return {ok:true,json:async()=>url==='./hotkeys/config'?{tray:true,bindable:false}:{known:true}};
  };
  globalThis.EventSource=class {};
  let hosted;
  const device=new Receiver(80),send=device.sendReport;
  try{
    hosted=await host('battery-tray-freshness',{permitted:[device]});
    posts.length=0;
    // 25 five-second polls span more than the native tray's two-minute expiry.
    for(let i=0;i<25;i++){await hosted.pollBattery();await settle();}
    assert.equal(posts.length,25,'each fresh reading reaches the native tray even when unchanged');
    assert.ok(posts.every(post=>post.battery===80&&post.ready&&!post.active),'freshness does not activate a background window');
    device.sendReport=async()=>{throw new Error('battery read failed');};
    await hosted.pollBattery();await settle();
    assert.equal(posts.at(-1).battery,80,'a failed read keeps the last value in the tray');
    assert.equal(posts.at(-1).batteryStale,true,'marked as last known');
    device.sendReport=send;
    await hosted.pollBattery();await settle();
    assert.equal(posts.at(-1).battery,80,'a fresh reading refreshes the tray');
    assert.equal(posts.at(-1).batteryStale,false);
    await hosted.get('disconnect-button').trigger('click');await settle();
    assert.equal(posts.at(-1).battery,-1,'disconnect clears the tray');
  }finally{
    device.sendReport=send;
    try{await hosted?.restore();}finally{globalThis.fetch=originalFetch;if(originalEvents===undefined)delete globalThis.EventSource;else globalThis.EventSource=originalEvents;}
  }
});

test('a previously permitted receiver is opened and read on start without the chooser, and battery is shown',async()=>{
  const device=new Receiver(76),{get,meta,restore}=await host('auto-start',{permitted:[device]});
  try{
    assert.ok(device.sent.length>0,'auto connect sent read requests');
    assert.ok(device.sent.every(packet=>packet[0]===0xaa&&packet[1]>=0x10&&packet[1]<=0x18),'auto connect only reads');
    assert.match(get('message').textContent,/Đã đọc đủ 9/);
    assert.equal(meta()['Pin'],'76%');
    assert.match(globalThis.document.title,/^🔋76% · A80RT Configurator/);
    assert.equal(get('battery-chip').hidden,false);assert.equal(get('battery-chip').dataset.level,'ok');
  }finally{await restore();}
  assert.equal(get('battery-chip').hidden,true,'battery clears after disconnect');
});

test('the cable is preferred over the receiver when both are permitted, and wired shows no battery row',async()=>{
  const receiver=new Receiver(50);
  const wired=new Receiver(16);Object.assign(wired,{productId:0x80a1,productName:'A80RT U'});
  wired.collections=[{usagePage:0xff68,usage:0x61,inputReports:[{reportId:0,items:[{reportSize:8,reportCount:64}]}],outputReports:[{reportId:0,items:[{reportSize:8,reportCount:64}]}]}];
  const {meta,restore}=await host('auto-prefer-cable',{permitted:[receiver,wired]});
  try{assert.equal(receiver.sent.length,0,'receiver untouched');assert.ok(wired.opened);assert.equal(meta()['Pin'],undefined);}
  finally{await restore();}
});

test('a low battery warns once through the toast',async()=>{
  const device=new Receiver(9),{get,restore}=await host('auto-low',{permitted:[device]});
  try{assert.match(get('toast').textContent,/Pin còn 9%/);assert.equal(get('battery-chip').dataset.level,'low');}
  finally{await restore();}
});

test('no permitted device leaves the app idle and never opens the chooser by itself',async()=>{
  let chooser=0;const {get,restore}=await host('auto-none',{permitted:[],requestDevice:async()=>{chooser++;return [];}});
  try{assert.equal(chooser,0);assert.doesNotMatch(get('message').textContent,/Đã đọc/);assert.match(get('message').textContent,/A80RT U.*A80RT U Dongle/);}
  finally{await restore();}
});

// The receiver stays enumerated while the keyboard sleeps; it answers with the
// measured link-loss header 55 FC 04 instead of a reply.
class SleepyReceiver extends Receiver {
  asleep=false;
  linkLoss(){const event=new Event('inputreport');event.reportId=0;event.data=new DataView(Uint8Array.from([0x55,0xfc,4,0,0,...new Array(27).fill(0)]).buffer);this.dispatchEvent(event);}
  async sendReport(reportId,packet){if(!this.asleep)return super.sendReport(reportId,packet);this.sent.push(packet.slice());queueMicrotask(()=>this.linkLoss());}
}
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('a receiver link loss releases the stale reader and reconnects by reading once the keyboard wakes',async()=>{
  const device=new SleepyReceiver(80),{get,meta,restore}=await host('relink',{permitted:[device]});
  try{
    assert.equal(meta()['Pin'],'80%');
    device.asleep=true;device.linkLoss();await settle();
    assert.match(get('message').textContent,/mất liên lạc với bàn phím/);
    assert.equal(get('battery-chip').hidden,false,'the last battery value stays while the keyboard sleeps');
    assert.equal(get('battery-chip').dataset.stale,'true','marked as last known');
    assert.match(meta()['Pin'],/^80% · lần cuối/);
    assert.equal(device.opened,false,'stale HID handle closed');
    device.asleep=false;const before=device.sent.length;
    await wait(3300);await settle();
    assert.ok(device.sent.length>before,'retried after the first back-off');
    assert.ok(device.sent.every(packet=>packet[0]===0xaa&&packet[1]>=0x10&&packet[1]<=0x18),'recovery only reads');
    assert.match(get('message').textContent,/Đã đọc đủ 9/);
    assert.equal(meta()['Pin'],'80%');
  }finally{await restore();}
});

test('a manual disconnect after a link loss stops automatic reconnection',async()=>{
  const device=new SleepyReceiver(80),{get,restore}=await host('relink-stop',{permitted:[device]});
  try{
    device.asleep=true;device.linkLoss();await settle();
    await get('disconnect-button').trigger('click');device.asleep=false;
    const before=device.sent.length;await wait(3300);await settle();
    assert.equal(device.sent.length,before,'no traffic after the user disconnected');
  }finally{await restore();}
});

// A write that fails after sending leaves the session invalidated but keeps its edits
// (session.test covers that transition). Reconnecting would replace the session, so
// neither a relink nor a re-plug may connect on its own while those edits exist.
// The app's real session is captured; only its state is driven directly.
async function withUnconfirmedDraft(tag){
  const sessions=new Set(),diff=ConfigSession.prototype.diff;
  ConfigSession.prototype.diff=function(){sessions.add(this);return diff.call(this);};
  const device=new SleepyReceiver(80),hosted=await host(tag,{permitted:[device]});
  ConfigSession.prototype.diff=diff;
  const session=[...sessions].at(-1);assert.ok(session,'the app read a session');
  session.transaction({rt:[{slot:34,field:'actuationMm',value:0.45}]});
  session.invalidate('Chưa xác nhận trạng thái thiết bị sau khi ghi.');
  assert.ok(session.diff().length>0&&session.invalidated);
  return {...hosted,device,session};
}

test('a link loss with an unconfirmed draft does not reconnect by itself and keeps the draft',async()=>{
  const {get,device,session,restore}=await withUnconfirmedDraft('relink-draft');
  try{
    device.asleep=true;device.linkLoss();await settle();
    assert.equal(device.opened,false);
    device.asleep=false;const before=device.sent.length;
    await wait(3300);await settle();
    assert.equal(device.sent.length,before,'no reconnect traffic while the draft exists');
    assert.match(get('message').textContent,/không tự kết nối lại/);
    assert.ok(session.diff().length>0,'draft edits are still there');
    await wait(6300);await settle();
    assert.equal(device.sent.length,before,'relink stopped instead of retrying in the background');
  }finally{await restore();}
});

test('re-plugging with an unconfirmed draft only warns and does not connect',async()=>{
  const {get,hid,device,session,restore}=await withUnconfirmedDraft('plug-draft');
  try{
    await get('disconnect-button').trigger('click');assert.equal(device.opened,false);
    const before=device.sent.length;
    hid.dispatchEvent(new Event('connect'));await wait(900);await settle();
    assert.equal(device.sent.length,before,'no traffic after the plug event');assert.equal(device.opened,false);
    assert.match(get('toast').textContent,/chưa tự kết nối/);
    assert.ok(session.diff().length>0,'draft edits are still there');
  }finally{await restore();}
});

test('the last battery value is saved and shown, marked, when the receiver opens while the keyboard sleeps',async()=>{
  const store=new Map(),oldStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)}});
  try{
    const awake=new Receiver(64),first=await host('battery-save',{permitted:[awake]});
    try{assert.equal(first.meta()['Pin'],'64%');}finally{await first.restore();}
    assert.equal(JSON.parse(store.get('a80rt-last-battery')).value,64,'last reading saved');
    // Next start: the receiver opens but the keyboard does not answer the configuration read.
    const asleep=new Receiver(64);asleep.sendReport=async()=>{throw new Error('keyboard asleep');};
    const second=await host('battery-restore',{permitted:[asleep]});
    try{
      assert.equal(second.get('battery-chip').hidden,false,'saved value shown');
      assert.equal(second.get('battery-chip').dataset.stale,'true','as last known');
      assert.match(second.meta()['Pin'],/^64% · lần cuối/);
    }finally{await second.restore();}
  }finally{if(oldStorage)Object.defineProperty(globalThis,'localStorage',oldStorage);else delete globalThis.localStorage;}
});

test('a receiver opened while the keyboard slept reads the configuration once the keyboard answers a battery poll',async()=>{
  const device=new Receiver(70),send=device.sendReport;
  device.sendReport=async()=>{throw new Error('keyboard asleep');};
  const {get,meta,pollBattery,restore}=await host('battery-wake-read',{permitted:[device]});
  try{
    assert.doesNotMatch(get('message').textContent,/Đã đọc đủ 9/,'nothing read while asleep');
    device.sendReport=send;
    await pollBattery();await settle();
    assert.match(get('message').textContent,/Đã đọc đủ 9/,'woken keyboard is read automatically');
    assert.equal(meta()['Pin'],'70%');
    assert.ok(device.sent.every(packet=>packet[1]>=0x10&&packet[1]<=0x18),'only reads');
  }finally{device.sendReport=send;await restore();}
});

test('a sleeping keyboard is retried every 2.5 s without backing off, shown as asleep, and picked up within 3 s of waking',async()=>{
  const device=new SleepyReceiver(77),{get,meta,restore}=await host('wake-fast',{permitted:[device]});
  try{
    device.asleep=true;device.linkLoss();await settle();
    assert.match(get('connection-pill').children.at(-1).textContent,/Bàn phím đang ngủ/);
    // Three tries while asleep: the delay must not grow (the old back-off reached 12 s here).
    const before=device.sent.length;await wait(7800);await settle();
    assert.ok(device.sent.length-before>=3,`retried at least 3 times in 7.8 s (got ${device.sent.length-before})`);
    assert.ok(device.sent.slice(before).every(packet=>packet[1]===0x10),'asleep tries only ask for the battery, not a full read');
    assert.match(get('message').textContent,/mất liên lạc với bàn phím/,'the message stays steady between tries');
    device.asleep=false;device.blocks.device[17]=76;
    await wait(2800);await settle();
    assert.equal(meta()['Pin'],'76%','fresh battery within 3 s of waking');
    assert.equal(get('battery-chip').dataset.stale,'false');
    assert.match(get('message').textContent,/Đã đọc đủ 9/);
  }finally{await restore();}
});
