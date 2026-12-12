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
async function host(tag,{permitted,requestDevice,locks}){
  const elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
  const old={document:globalThis.document,window:globalThis.window,navigator:Object.getOwnPropertyDescriptor(globalThis,'navigator')};
  const hid=new EventTarget();hid.getDevices=async()=>permitted;hid.requestDevice=requestDevice??(async()=>{throw new Error('chooser must not open');});
  globalThis.document={getElementById:get,createElement:()=>new Element(),createTextNode:text=>({textContent:text}),title:'A80RT Configurator'};
  globalThis.window={isSecureContext:true};Object.defineProperty(globalThis,'navigator',{configurable:true,value:locks?{hid,locks}:{hid}});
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
    // The reader is gone while the app retries, but the user must still see a way to stop it.
    assert.equal(get('disconnect-button').hidden,false,'Stop stays visible while retrying');
    assert.equal(get('disconnect-button').disabled,false);
    assert.equal(get('disconnect-button').textContent,'Dừng tự kết nối');
    await get('disconnect-button').trigger('click');device.asleep=false;
    assert.equal(get('disconnect-button').hidden,true,'nothing left to stop');
    assert.match(get('message').textContent,/Đã dừng tự kết nối lại/);
    const before=device.sent.length;await wait(3300);await settle();
    assert.equal(device.sent.length,before,'no traffic after the user disconnected');
  }finally{await restore();}
});

test('Stop works between retries: the pause is set before cleanup, and a retry already opening the receiver is abandoned',async()=>{
  const device=new SleepyReceiver(80),{get,restore}=await host('relink-stop-race',{permitted:[device]});
  try{
    device.asleep=true;device.linkLoss();await settle();
    // Let the first retry open the receiver; press Stop while that retry is still in flight.
    const open=device.open.bind(device);let release;
    device.open=()=>new Promise(resolve=>{release=()=>resolve(open());});
    await wait(2700);assert.ok(release,'a retry is opening the receiver');
    const stopping=get('disconnect-button').trigger('click');
    device.asleep=false;release();await stopping;await settle();
    assert.equal(device.opened,false,'the abandoned retry closed the receiver again');
    assert.equal(get('disconnect-button').hidden,true);
    const before=device.sent.length;await wait(3000);await settle();
    assert.equal(device.sent.length,before,'no traffic after Stop');
    assert.doesNotMatch(get('message').textContent,/Đã đọc đủ 9/);
  }finally{await restore();}
});

test('a manual connect after Stop clears the pause, so a later link loss reconnects by itself again',async()=>{
  const device=new SleepyReceiver(80),{get,meta,restore}=await host('relink-resume',{permitted:[device],requestDevice:async()=>[device]});
  try{
    device.asleep=true;device.linkLoss();await settle();
    await get('disconnect-button').trigger('click');
    device.asleep=false;await get('connect-button').trigger('click');await settle();
    assert.equal(device.opened,true,'manual connect opened the receiver');
    assert.equal(get('disconnect-button').textContent,'Ngắt kết nối');
    device.asleep=true;device.linkLoss();await settle();
    assert.equal(get('disconnect-button').hidden,false,'retrying again after the new link loss');
    device.asleep=false;await wait(3300);await settle();
    assert.match(get('message').textContent,/Đã đọc đủ 9/,'reconnected and read automatically');
    assert.equal(meta()['Pin'],'80%');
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
    // The exe's native HID shim gives each receiver an opaque id (hash of its device path).
    const awake=new Receiver(64);awake.nativeId='a1b2c3d4e5f60718';const first=await host('battery-save',{permitted:[awake]});
    try{assert.equal(first.meta()['Pin'],'64%');}finally{await first.restore();}
    const saved=JSON.parse(store.get('a80rt-last-battery')),key='3141:65276:a1b2c3d4e5f60718';
    assert.equal(saved.schema,3);assert.deepEqual(Object.keys(saved.devices),[key],'saved per physical receiver');
    assert.equal(saved.devices[key].value,64,'last reading saved');assert.ok(Number.isFinite(saved.devices[key].at),'with its time');
    // Next start: the receiver opens but the keyboard does not answer the configuration read.
    const asleep=new Receiver(64);asleep.nativeId='a1b2c3d4e5f60718';asleep.sendReport=async()=>{throw new Error('keyboard asleep');};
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

// ---------- 1.1.3: sleep/wake recovery, battery scoping ----------
const withStore=async(run)=>{
  const store=new Map(),oldStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)}});
  try{return await run(store);}finally{if(oldStorage)Object.defineProperty(globalThis,'localStorage',oldStorage);else delete globalThis.localStorage;}
};

test('a transient error during the full read does not leave polling stuck on battery only: the next answer retries the read',async()=>{
  const device=new Receiver(70),send=device.sendReport.bind(device);let failColors=1;
  device.sendReport=async(id,packet)=>{if(packet[1]===0x14&&failColors>0){failColors--;device.sent.push(packet.slice());throw new Error('transient HID error');}return send(id,packet);};
  const {get,meta,pollBattery,restore}=await host('transient-read',{permitted:[device]});
  try{
    assert.match(get('message').textContent,/Đọc chưa hoàn tất/,'the first automatic read failed part way');
    assert.equal(meta()['Pin'],'70%','battery still shown');
    await pollBattery();await settle();
    assert.match(get('message').textContent,/Đã đọc đủ 9/,'the next battery answer retried the full read');
    assert.ok(device.sent.every(packet=>packet[0]===0xaa&&packet[1]>=0x10&&packet[1]<=0x18),'only reads');
  }finally{await restore();}
});

test('automatic full reads are bounded: after 3 failed tries polling stays battery-only and says so',async()=>{
  const device=new Receiver(70),send=device.sendReport.bind(device);
  device.sendReport=async(id,packet)=>{if(packet[1]===0x14){device.sent.push(packet.slice());throw new Error('transient HID error');}return send(id,packet);};
  const {get,pollBattery,restore}=await host('bounded-read',{permitted:[device]});
  try{
    const fullReads=()=>device.sent.filter(packet=>packet[1]===0x14).length;
    assert.equal(fullReads(),1,'start read is try 1');
    await pollBattery();await settle();await pollBattery();await settle();
    assert.equal(fullReads(),3,'two more tries on the next answers');
    assert.match(get('message').textContent,/Chưa đọc được cấu hình sau 3 lần tự thử/);
    await pollBattery();await settle();await pollBattery();await settle();
    assert.equal(fullReads(),3,'no further automatic full reads');
    assert.equal(get('read-button').disabled,false,'manual Read stays available');
  }finally{await restore();}
});

test('a user-cancelled read is not restarted by the next battery answer',async()=>{
  const device=new Receiver(70),send=device.sendReport.bind(device);let hold=true;
  device.sendReport=async()=>{throw new Error('keyboard asleep');};
  const {get,pollBattery,restore}=await host('cancelled-read',{permitted:[device]});
  try{
    // The keyboard wakes; the automatic read stalls on the colors block and the user presses Stop.
    device.sendReport=async(id,packet)=>{if(packet[1]===0x14&&hold){device.sent.push(packet.slice());return;}return send(id,packet);};
    const polling=pollBattery();await settle();
    assert.equal(get('cancel-button').hidden,false,'reading');
    await get('cancel-button').trigger('click');await polling;await settle();
    assert.match(get('message').textContent,/Đã dừng đọc/);
    hold=false;const before=device.sent.filter(packet=>packet[1]===0x14).length;
    await pollBattery();await settle();
    assert.equal(device.sent.filter(packet=>packet[1]===0x14).length,before,'no automatic re-read after the user stopped it');
    await get('read-button').trigger('click');await settle();
    assert.match(get('message').textContent,/Đã đọc đủ 9/,'a manual read still works');
  }finally{await restore();}
});

test('silence (no 55 FC 04) is shown as asleep with the last battery, and waking reads fresh battery',async()=>{
  const device=new Receiver(80),send=device.sendReport.bind(device);
  const {get,meta,pollBattery,restore}=await host('silent-sleep',{permitted:[device]});
  try{
    device.sendReport=async()=>{throw new Error('no answer');};
    await pollBattery();await settle();
    assert.match(get('connection-pill').children.at(-1).textContent,/Bàn phím đang ngủ/);
    assert.match(get('next-copy').textContent,/khoảng vài giây/,'reconnect timing is worded as approximate');
    assert.match(meta()['Pin'],/^80% · lần cuối/);
    device.sendReport=send;device.blocks.device[17]=79;
    await pollBattery();await settle();
    assert.equal(meta()['Pin'],'79%');assert.doesNotMatch(get('connection-pill').children.at(-1).textContent,/đang ngủ/);
  }finally{device.sendReport=send;await restore();}
});

test('an invalid battery byte keeps the last known value, marked stale, instead of clearing it',async()=>{
  const device=new Receiver(80),{get,meta,pollBattery,restore}=await host('battery-invalid',{permitted:[device]});
  try{
    device.blocks.device[17]=200;await pollBattery();await settle();
    assert.equal(get('battery-chip').hidden,false);assert.equal(get('battery-chip').dataset.stale,'true');
    assert.match(meta()['Pin'],/^80% · lần cuối/);
  }finally{await restore();}
});

test('a saved battery from the old unscoped format is not shown for a receiver that has no reading of its own',async()=>{
  await withStore(async store=>{
    store.set('a80rt-last-battery',JSON.stringify({value:42,at:Date.now()}));
    const asleep=new Receiver(64);asleep.sendReport=async()=>{throw new Error('keyboard asleep');};
    const hosted=await host('battery-legacy',{permitted:[asleep]});
    try{assert.equal(hosted.meta()['Pin'],'Đọc cấu hình để xem','no borrowed value');assert.doesNotMatch(globalThis.document.title,/🔋/);}
    finally{await hosted.restore();}
  });
});

test('switching from the receiver to the USB cable clears the receiver battery from the page and the tray',async()=>{
  const originalFetch=globalThis.fetch,originalEvents=globalThis.EventSource,posts=[];
  globalThis.fetch=async(url,options)=>{if(url==='./hotkeys/state')posts.push(JSON.parse(options.body));return {ok:true,json:async()=>url==='./hotkeys/config'?{tray:true,bindable:false}:{known:true}};};
  globalThis.EventSource=class {};
  const receiver=new Receiver(55),wired=new Receiver(16);Object.assign(wired,{productId:0x80a1,productName:'A80RT U'});
  wired.collections=[{usagePage:0xff68,usage:0x61,inputReports:[{reportId:0,items:[{reportSize:8,reportCount:64}]}],outputReports:[{reportId:0,items:[{reportSize:8,reportCount:64}]}]}];
  const permitted=[receiver];let hosted;
  try{
    hosted=await host('battery-to-wired',{permitted});
    assert.equal(hosted.meta()['Pin'],'55%');
    const gone=new Event('disconnect');gone.device=receiver;hosted.hid.dispatchEvent(gone);await settle();
    assert.equal(hosted.get('battery-chip').dataset.stale,'true','unplugged receiver: last known');
    permitted.splice(0,1,wired);hosted.hid.dispatchEvent(new Event('connect'));await wait(900);await settle();
    assert.ok(wired.opened,'cable connected');
    assert.equal(hosted.get('battery-chip').hidden,true,'no receiver battery on the wired session');
    assert.equal(hosted.meta()['Pin'],undefined);
    assert.equal(posts.at(-1).battery,-1,'tray cleared too');
    assert.doesNotMatch(globalThis.document.title,/🔋/);
  }finally{try{await hosted?.restore();}finally{globalThis.fetch=originalFetch;if(originalEvents===undefined)delete globalThis.EventSource;else globalThis.EventSource=originalEvents;}}
});

// ---------- 1.1.3 re-review ----------
test('two receivers of the same model never share a saved battery; WebHID without a device id saves none',async()=>{
  await withStore(async store=>{
    const first=new Receiver(64);first.nativeId='1111111111111111';
    const a=await host('battery-two-receivers-a',{permitted:[first]});
    try{assert.equal(a.meta()['Pin'],'64%');}finally{await a.restore();}
    const second=new Receiver(64);second.nativeId='2222222222222222';second.sendReport=async()=>{throw new Error('keyboard asleep');};
    const b=await host('battery-two-receivers-b',{permitted:[second]});
    try{assert.equal(b.meta()['Pin'],'Đọc cấu hình để xem','the second receiver does not show the first one\'s battery');assert.doesNotMatch(globalThis.document.title,/🔋/);}
    finally{await b.restore();}
    store.clear();
    const web=new Receiver(58),c=await host('battery-webhid-nosave',{permitted:[web]});
    try{assert.equal(c.meta()['Pin'],'58%','shown while this device is open');}finally{await c.restore();}
    assert.deepEqual(JSON.parse(store.get('a80rt-last-battery')??'{"devices":{}}').devices,{},'nothing saved without a per-device id');
  });
});

test('in one page, a different receiver of the same model opened later does not inherit the last battery',async()=>{
  const a=new Receiver(64),b=new Receiver(64);b.sendReport=async()=>{throw new Error('keyboard asleep');};
  const permitted=[a],hosted=await host('battery-swap-receiver',{permitted});
  try{
    assert.equal(hosted.meta()['Pin'],'64%');
    const gone=new Event('disconnect');gone.device=a;hosted.hid.dispatchEvent(gone);await settle();
    assert.equal(hosted.get('battery-chip').dataset.stale,'true');
    permitted.splice(0,1,b);hosted.hid.dispatchEvent(new Event('connect'));await wait(900);await settle();
    assert.ok(b.opened,'the other receiver is open');
    assert.equal(hosted.get('battery-chip').hidden,true,'no borrowed battery');
  }finally{await hosted.restore();}
});

test('battery reports to the tray are numbered and carry the real reading time; a restated reading keeps its time and stale flag',async()=>{
  const originalFetch=globalThis.fetch,originalEvents=globalThis.EventSource,posts=[],sources=[];
  globalThis.fetch=async(url,options)=>{if(url==='./hotkeys/state')posts.push(JSON.parse(options.body));return {ok:true,json:async()=>url==='./hotkeys/config'?{tray:true,bindable:false}:{known:true}};};
  globalThis.EventSource=class {constructor(){sources.push(this);}};
  const device=new Receiver(80),send=device.sendReport;let hosted;
  try{
    hosted=await host('battery-tray-seq',{permitted:[device]});
    await hosted.pollBattery();await settle();
    const fresh=posts.at(-1);assert.equal(fresh.battery,80);assert.equal(fresh.batteryStale,false);
    assert.ok(Number.isFinite(fresh.batteryAt)&&fresh.batteryAt>0,'reading time sent');
    device.sendReport=async()=>{throw new Error('asleep');};await hosted.pollBattery();await settle();
    await wait(5);sources[0].onopen?.();await settle();// bridge reconnect / focus: restates the last reading
    const restated=posts.at(-1);
    assert.equal(restated.batteryStale,true,'still marked last known');assert.equal(restated.batteryAt,fresh.batteryAt,'with the time it was read, not now');
    const seqs=posts.map(post=>post.seq);assert.ok(seqs.every((seq,i)=>Number.isInteger(seq)&&(i===0||seq>seqs[i-1])),'strictly increasing sequence numbers');
  }finally{device.sendReport=send;try{await hosted?.restore();}finally{globalThis.fetch=originalFetch;if(originalEvents===undefined)delete globalThis.EventSource;else globalThis.EventSource=originalEvents;}}
});

test('Connect during a slow close of the old receiver handle waits for it, so the old close cannot kill the new session; Stop stays usable',async()=>{
  const device=new SleepyReceiver(80);let finishClose=null;
  const {get,meta,restore}=await host('slow-close',{permitted:[device],requestDevice:async()=>[device]});
  try{
    const close=device.close.bind(device);
    device.close=()=>new Promise(resolve=>{finishClose=()=>{finishClose=null;resolve(close());};});
    device.asleep=true;device.linkLoss();await settle();
    assert.ok(finishClose,'the old handle is still closing');
    assert.equal(get('disconnect-button').hidden,false,'Stop reconnecting is shown during the close');assert.equal(get('disconnect-button').disabled,false);
    device.close=close;device.asleep=false;
    const connecting=get('connect-button').trigger('click');await settle();
    assert.equal(device.opened,true,'old handle still open: the new session has not reopened it yet');
    finishClose();await connecting;await settle();
    assert.equal(device.opened,true,'the new session survived the old close');
    await get('read-button').trigger('click');await settle();
    assert.match(get('message').textContent,/Đã đọc đủ 9/,'and it works');assert.equal(meta()['Pin'],'80%');
  }finally{finishClose?.();await restore();}
});

test('a read the user stopped is not restarted after the receiver is reopened automatically (link loss), until the user asks',async()=>{
  const device=new SleepyReceiver(70),base=device.sendReport.bind(device);let silent=true,hold=true;
  device.sendReport=async(id,packet)=>{if(silent){device.sent.push(packet.slice());throw new Error('keyboard asleep');}if(packet[1]===0x14&&hold&&!device.asleep){device.sent.push(packet.slice());return;}return base(id,packet);};
  const {get,pollBattery,restore}=await host('stop-intent-relink',{permitted:[device]});
  try{
    silent=false;const polling=pollBattery();await settle();
    assert.equal(get('cancel-button').hidden,false,'automatic read running');
    await get('cancel-button').trigger('click');await polling;await settle();
    assert.match(get('message').textContent,/Đã dừng đọc/);hold=false;
    device.asleep=true;device.linkLoss();await settle();
    device.asleep=false;const before=device.sent.filter(packet=>packet[1]===0x14).length;
    await wait(3300);await settle();
    assert.equal(device.opened,true,'reconnected by itself');
    assert.equal(device.sent.filter(packet=>packet[1]===0x14).length,before,'no automatic full read on the reopened receiver');
    assert.doesNotMatch(get('message').textContent,/Đã đọc đủ 9/);
    await get('read-button').trigger('click');await settle();
    assert.match(get('message').textContent,/Đã đọc đủ 9/,'a manual Read clears the stop');
  }finally{await restore();}
});

test('waking after silence re-reads the configuration when the old read has no draft changes, but never over a draft',async()=>{
  const sessions=new Set(),diff=ConfigSession.prototype.diff;
  ConfigSession.prototype.diff=function(){sessions.add(this);return diff.call(this);};
  const device=new Receiver(80),send=device.sendReport.bind(device),reads=()=>device.sent.filter(packet=>packet[1]===0x14&&packet[3]===0&&packet[4]===0).length;
  let hosted;
  try{
    hosted=await host('wake-reread',{permitted:[device]});
    assert.match(hosted.get('message').textContent,/Đã đọc đủ 9/);
    device.sendReport=async()=>{throw new Error('no answer');};await hosted.pollBattery();await settle();
    assert.match(hosted.get('connection-pill').children.at(-1).textContent,/đang ngủ/);
    device.blocks.colors[137]^=1;// changed elsewhere while it slept
    device.sendReport=send;let before=reads();
    await hosted.pollBattery();await settle();
    assert.equal(reads(),before+1,'woken keyboard is read again even though a clean snapshot existed');
    assert.match(hosted.get('message').textContent,/Đã đọc đủ 9/);
    await hosted.pollBattery();await settle();assert.equal(reads(),before+1,'only once per wake');
    // A draft with changes is never replaced by a wake read.
    const session=[...sessions].at(-1);session.transaction({rt:[{slot:34,field:'actuationMm',value:0.45}]});
    device.sendReport=async()=>{throw new Error('no answer');};await hosted.pollBattery();await settle();
    device.sendReport=send;before=reads();await hosted.pollBattery();await settle();
    assert.equal(reads(),before,'no wake read over a draft');assert.ok(session.diff().length>0);
  }finally{ConfigSession.prototype.diff=diff;device.sendReport=send;await hosted?.restore();}
});

// Minimal Web Locks: one exclusive holder per name, shared by every "window" that uses it.
class WebLocks {
  held=new Set();
  async request(name,options,callback){
    if(this.held.has(name)){if(options?.ifAvailable)return callback(null);throw new Error('exclusive wait not modelled');}
    this.held.add(name);try{return await callback({name});}finally{this.held.delete(name);}
  }
}
test('Stop while the old receiver handle is still closing after link loss keeps the Web Lock until the close finishes',async()=>{
  const locks=new WebLocks(),device=new SleepyReceiver(80);let finishClose=null;
  const secondWindow=()=>locks.request('a80rt-keyboard',{ifAvailable:true},lock=>!!lock);
  const {get,restore}=await host('stop-during-slow-close',{permitted:[device],locks});
  try{
    assert.equal(device.opened,true);assert.equal(await secondWindow(),false,'this window holds the keyboard lock');
    const close=device.close.bind(device);
    device.close=()=>new Promise(resolve=>{finishClose=()=>{finishClose=null;resolve(close());};});
    device.asleep=true;device.linkLoss();await settle();
    assert.ok(finishClose,'the old HID handle is still closing');assert.equal(get('disconnect-button').hidden,false);
    let stopped=false;const stopping=get('disconnect-button').trigger('click').then(()=>{stopped=true;});await settle();
    assert.equal(get('disconnect-button').hidden,true,'Stop takes effect in the UI at once');
    assert.equal(device.opened,true,'handle still open');
    assert.equal(await secondWindow(),false,'a second window cannot take the keyboard while the HID handle is open');
    assert.equal(stopped,false);
    finishClose();await stopping;await settle();
    assert.equal(device.opened,false);assert.match(get('message').textContent,/Đã dừng tự kết nối lại/);
    assert.equal(await secondWindow(),true,'released once the handle is closed');
    await wait(3000);await settle();assert.equal(device.opened,false,'no reconnect after Stop');
  }finally{finishClose?.();await restore();}
});
test('Connect during the Stop wait for a slow close keeps the lock for the new session instead of dropping it',async()=>{
  const locks=new WebLocks(),device=new SleepyReceiver(80);let finishClose=null;
  const secondWindow=()=>locks.request('a80rt-keyboard',{ifAvailable:true},lock=>!!lock);
  const {get,restore}=await host('connect-during-stop-wait',{permitted:[device],requestDevice:async()=>[device],locks});
  try{
    const close=device.close.bind(device);
    device.close=()=>new Promise(resolve=>{finishClose=()=>{finishClose=null;resolve(close());};});
    device.asleep=true;device.linkLoss();await settle();
    const stopping=get('disconnect-button').trigger('click');await settle();
    device.close=close;device.asleep=false;
    const connecting=get('connect-button').trigger('click');await settle();
    finishClose();await stopping;await connecting;await settle();
    assert.equal(device.opened,true,'the new session is open');
    assert.equal(await secondWindow(),false,'and still holds the keyboard lock');
  }finally{finishClose?.();await restore();}
});
