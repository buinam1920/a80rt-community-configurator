import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import http from 'node:http';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('../scripts/a80rt_local.py',import.meta.url));
const python=['python','python3','py'].find(cmd=>spawnSync(cmd,['--version']).status===0);
const port=18000+Math.floor(Math.random()*2000);
let base=`http://127.0.0.1:${port}`,origin=`http://localhost:${port}`;

function request(path,{method='GET',headers={},body}={}){
  return new Promise((resolve,reject)=>{
    const req=http.request(base+path,{method,headers:{...headers,'Content-Length':Buffer.byteLength(body??'')}},res=>{let data='';res.on('data',chunk=>data+=chunk);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:data}));});
    req.on('error',reject);if(body)req.write(body);req.end();
  });
}
async function waitReady(){for(let i=0;i<50;i++){try{return await request('/hotkeys/config');}catch{await new Promise(r=>setTimeout(r,100));}}throw new Error('server did not start');}

test('local bridge serves the app, guards writes by origin and relays hotkeys over SSE',{skip:!python&&'python not available'},async t=>{
  const child=spawn(python,['-I',script,'--port',String(port),'--no-hotkeys','--no-sound','--test-trigger'],{stdio:'ignore'});
  t.after(()=>child.kill());process.once('exit',()=>child.kill());
  const config=await waitReady();
  assert.equal(config.status,200);
  assert.deepEqual(JSON.parse(config.body).hotkeys.map(h=>[h.preset,h.keys]),[['lol','Ctrl+Alt+1'],['apex','Ctrl+Alt+2']]);
  const index=await request('/');assert.equal(index.status,200);assert.match(index.body,/A80RT Configurator/);assert.equal(index.headers['cache-control'],'no-cache');
  // Other sites/processes cannot post results or triggers without the app origin.
  assert.equal((await request('/hotkeys/result',{method:'POST',body:'{}'})).status,403);
  assert.equal((await request('/hotkeys/test-trigger',{method:'POST',headers:{Origin:'https://evil.example'},body:'{"preset":"lol"}'})).status,403);
  assert.equal((await request('/hotkeys/result',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{"status":"verified","label":"LoL"}'})).status,200);
  assert.equal((await request('/hotkeys/nope',{method:'POST',headers:{Origin:origin}})).status,404);
  // A connected app window receives the preset chosen by the hotkey.
  const received=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('no SSE event within 5s')),5000);
    const req=http.get(base+'/hotkeys/events',res=>{
      assert.match(res.headers['content-type'],/text\/event-stream/);let buffer='';
      res.on('data',chunk=>{buffer+=chunk;
        if(buffer.includes(': connected'))request('/hotkeys/test-trigger',{method:'POST',headers:{Origin:origin},body:'{"preset":"apex"}'}).catch(reject);
        const match=buffer.match(/data: (.*)\n\n/);if(match){clearTimeout(timer);req.destroy();resolve(JSON.parse(match[1]));}});
    });req.on('error',error=>{if(error.code!=='ECONNRESET')reject(error);});
  });
  const event=await received;
  assert.equal(event.preset,'apex');assert.match(event.event,/^[0-9a-f]+-\d+$/);
});

// Opens one simulated app window (SSE client) and collects the events it receives.
function openWindow(client){
  const events=[];let req;
  const opened=new Promise((resolve,reject)=>{
    req=http.get(`${base}/hotkeys/events?client=${client}`,res=>{let buffer='';
      res.on('data',chunk=>{buffer+=chunk;if(buffer.includes(': connected'))resolve();
        let match;while((match=buffer.match(/data: (.*)\n\n/))){events.push(JSON.parse(match[1]));buffer=buffer.slice(match.index+match[0].length);}});
    });req.on('error',error=>{if(error.code!=='ECONNRESET')reject(error);});
  });
  return {events,opened,close:()=>req.destroy()};
}
const post=(path,body)=>request(path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)}).then(r=>({status:r.status,body:JSON.parse(r.body)}));
const settle=ms=>new Promise(r=>setTimeout(r,ms));

test('each hotkey press goes to exactly one app window and only its first result counts',{skip:!python&&'python not available'},async t=>{
  const port2=port+1,child=spawn(python,['-I',script,'--port',String(port2),'--no-hotkeys','--no-sound','--test-trigger'],{stdio:'ignore'});
  t.after(()=>child.kill());process.once('exit',()=>child.kill());
  const realBase=base;base=`http://127.0.0.1:${port2}`;origin=`http://localhost:${port2}`;
  t.after(()=>{base=realBase;origin=`http://localhost:${port}`;});
  await waitReady();
  const a=openWindow('windowAAAA'),b=openWindow('windowBBBB');t.after(()=>{a.close();b.close();});
  await Promise.all([a.opened,b.opened]);
  // A is connected+read; B opened later (more recent) but has no keyboard session.
  assert.deepEqual((await post('/hotkeys/state',{client:'windowAAAA',ready:true})).body,{known:true});
  assert.deepEqual((await post('/hotkeys/state',{client:'windowBBBB',ready:false,active:true})).body,{known:true});
  const first=(await post('/hotkeys/test-trigger',{preset:'lol'})).body;
  assert.equal(first.listeners,2);await settle(300);
  assert.deepEqual(a.events,[{preset:'lol',event:first.event}],'ready window handles the press');
  assert.deepEqual(b.events,[],'other windows never see it');
  // Only the window that received the event can resolve it, and only once.
  assert.equal((await post('/hotkeys/result',{client:'windowBBBB',event:first.event,status:'error'})).body.ignored,true);
  assert.equal((await post('/hotkeys/result',{client:'windowAAAA',event:first.event,status:'verified'})).body.ok,true);
  assert.equal((await post('/hotkeys/result',{client:'windowAAAA',event:first.event,status:'verified'})).body.ignored,true);
  assert.equal((await post('/hotkeys/result',{client:'windowAAAA',status:'verified'})).body.ignored,true,'results without an event id are ignored');
  // Once B is also ready and was used most recently, the next press goes to B only.
  await post('/hotkeys/state',{client:'windowBBBB',ready:true,active:true});
  const second=(await post('/hotkeys/test-trigger',{preset:'apex'})).body;await settle(300);
  assert.equal(a.events.length,1);assert.deepEqual(b.events,[{preset:'apex',event:second.event}]);
  assert.notEqual(first.event,second.event);
  // Unknown windows and malformed ids are rejected without crashing the bridge.
  assert.deepEqual((await post('/hotkeys/state',{client:['x'],ready:true})).body,{known:false});
  assert.equal((await post('/hotkeys/result',{client:'windowBBBB',event:{x:1},status:'ok'})).body.ignored,true);
});

const exe=process.env.A80RT_TEST_EXE || fileURLToPath(new URL('../A80RT-Configurator.exe',import.meta.url));
test('standalone A80RT-Configurator.exe serves embedded assets and dispatches single-window hotkeys without external files',{skip:process.platform!=='win32'},async t=>{
  const port3=port+2,child=spawn(exe,['--port',String(port3),'--no-hotkeys','--no-sound','--test-trigger'],{stdio:'ignore'});
  t.after(()=>child.kill());process.once('exit',()=>child.kill());
  const realBase=base;base=`http://127.0.0.1:${port3}`;origin=`http://localhost:${port3}`;
  t.after(()=>{base=realBase;origin=`http://localhost:${port}`;});
  const config=await waitReady();assert.equal(config.status,200);
  assert.equal(JSON.parse(config.body).tray,true,'the exe shows hotkey results as tray balloons');
  const index=await request('/');assert.equal(index.status,200);assert.match(index.body,/A80RT Configurator/);assert.equal(index.headers['cache-control'],'no-cache');
  const appJs=await request('/app.js?v=0.3.9');assert.equal(appJs.status,200);assert.match(appJs.headers['content-type'],/javascript/);
  const a=openWindow('exeWinAAAA'),b=openWindow('exeWinBBBB');t.after(()=>{a.close();b.close();});
  await Promise.all([a.opened,b.opened]);
  assert.deepEqual((await post('/hotkeys/state',{client:'exeWinAAAA',ready:true})).body,{known:true});
  assert.deepEqual((await post('/hotkeys/state',{client:'exeWinBBBB',ready:false,active:true})).body,{known:true});
  const first=(await post('/hotkeys/test-trigger',{preset:'lol'})).body;
  assert.equal(first.listeners,2);await settle(300);
  assert.deepEqual(a.events,[{preset:'lol',event:first.event}]);
  assert.deepEqual(b.events,[]);
  assert.equal((await post('/hotkeys/result',{client:'exeWinBBBB',event:first.event,status:'error'})).body.ignored,true);
  assert.equal((await post('/hotkeys/result',{client:'exeWinAAAA',event:first.event,status:'verified'})).body.ok,true);
  assert.equal((await post('/hotkeys/result',{client:'exeWinAAAA',event:first.event,status:'verified'})).body.ignored,true);
});

// Tray battery: only the window that owns the reading may clear it or mark it stale; a fresh
// reading from another window takes over; unknown windows are ignored.
test('standalone exe keeps the tray battery owned by the reporting window',{skip:process.platform!=='win32'},async t=>{
  const port7=port+6,child=spawn(exe,['--port',String(port7),'--no-hotkeys','--no-sound','--test-trigger'],{stdio:'ignore'});
  t.after(()=>child.kill());process.once('exit',()=>child.kill());
  const realBase=base;base=`http://127.0.0.1:${port7}`;origin=`http://localhost:${port7}`;t.after(()=>{base=realBase;origin=`http://localhost:${port}`;});
  await waitReady();
  const tray=async()=>{const body=JSON.parse((await request('/hotkeys/config')).body);return {battery:body.battery,stale:body.batteryStale};};
  const a=openWindow('battWinAAAA'),b=openWindow('battWinBBBB');t.after(()=>{a.close();b.close();});
  await Promise.all([a.opened,b.opened]);
  assert.deepEqual(await tray(),{battery:-1,stale:false});
  assert.deepEqual((await post('/hotkeys/state',{client:'nobodyXXXX',ready:true,battery:12})).body,{known:false});
  assert.deepEqual(await tray(),{battery:-1,stale:false},'an unknown window cannot set the battery');
  await post('/hotkeys/state',{client:'battWinAAAA',ready:true,battery:55,batteryStale:false});
  assert.deepEqual(await tray(),{battery:55,stale:false});
  await post('/hotkeys/state',{client:'battWinBBBB',ready:false,battery:-1});
  assert.deepEqual(await tray(),{battery:55,stale:false},'a second window without a keyboard cannot wipe it');
  await post('/hotkeys/state',{client:'battWinBBBB',ready:false,battery:20,batteryStale:true});
  assert.deepEqual(await tray(),{battery:55,stale:false},'nor replace it with its own stale value');
  await post('/hotkeys/state',{client:'battWinAAAA',ready:true,battery:54,batteryStale:true});
  assert.deepEqual(await tray(),{battery:54,stale:true},'the owner marks it last known');
  await post('/hotkeys/state',{client:'battWinBBBB',ready:true,battery:53,batteryStale:false});
  assert.deepEqual(await tray(),{battery:53,stale:false},'a fresh reading from another window takes over');
  await post('/hotkeys/state',{client:'battWinAAAA',ready:false,battery:-1});
  assert.deepEqual(await tray(),{battery:53,stale:false},'the previous owner can no longer clear it');
  await post('/hotkeys/state',{client:'battWinBBBB',ready:false,battery:-1});
  assert.deepEqual(await tray(),{battery:-1,stale:false},'the owner clears its own reading (manual disconnect)');
  await post('/hotkeys/state',{client:'battWinAAAA',ready:true,battery:40,batteryStale:true});
  assert.deepEqual(await tray(),{battery:40,stale:true},'with no owner, any live window may report again');
});

// 1.1.3 re-review: POSTs can arrive out of order, and heartbeats/focus re-send an old reading.
test('standalone exe drops out-of-order battery reports and never lets a restated older reading take over',{skip:process.platform!=='win32'},async t=>{
  const port8=port+7,child=spawn(exe,['--port',String(port8),'--no-hotkeys','--no-sound','--test-trigger'],{stdio:'ignore'});
  t.after(()=>child.kill());process.once('exit',()=>child.kill());
  const realBase=base;base=`http://127.0.0.1:${port8}`;origin=`http://localhost:${port8}`;t.after(()=>{base=realBase;origin=`http://localhost:${port}`;});
  await waitReady();
  const tray=async()=>{const body=JSON.parse((await request('/hotkeys/config')).body);return {battery:body.battery,stale:body.batteryStale};};
  const a=openWindow('seqWinAAAA'),b=openWindow('seqWinBBBB');t.after(()=>{a.close();b.close();});
  await Promise.all([a.opened,b.opened]);
  const now=Date.now();
  await post('/hotkeys/state',{client:'seqWinAAAA',seq:2,ready:true,battery:-1,batteryAt:0});// switched to the USB cable
  const late=await post('/hotkeys/state',{client:'seqWinAAAA',seq:1,ready:true,battery:61,batteryStale:false,batteryAt:now-5000});
  assert.deepEqual(late.body,{known:true,ignored:true},'an older POST arriving late is dropped');
  assert.deepEqual(await tray(),{battery:-1,stale:false},'the late receiver reading does not reclaim the tray');
  await post('/hotkeys/state',{client:'seqWinAAAA',seq:3,ready:true,battery:70,batteryStale:false,batteryAt:now});
  assert.deepEqual(await tray(),{battery:70,stale:false});
  // Window B restates an older reading as not stale (heartbeat / focus): it must not take over.
  await post('/hotkeys/state',{client:'seqWinBBBB',seq:1,ready:true,active:true,battery:35,batteryStale:false,batteryAt:now-60000});
  assert.deepEqual(await tray(),{battery:70,stale:false},'an older reading from another window does not take over');
  await post('/hotkeys/state',{client:'seqWinBBBB',seq:2,ready:true,battery:34,batteryStale:false,batteryAt:now+1000});
  assert.deepEqual(await tray(),{battery:34,stale:false},'a newer reading from another window does');
  await post('/hotkeys/state',{client:'seqWinBBBB',seq:2,ready:true,battery:-1});
  assert.deepEqual(await tray(),{battery:34,stale:false},'a repeated sequence number is ignored too');
});

// 1.1.3 final review: the sequence of a window survives its event stream reconnecting.
test('standalone exe keeps a window\'s highest battery sequence across an event-stream reconnect',{skip:process.platform!=='win32'},async t=>{
  const port9=port+8,child=spawn(exe,['--port',String(port9),'--no-hotkeys','--no-sound','--test-trigger'],{stdio:'ignore'});
  t.after(()=>child.kill());process.once('exit',()=>child.kill());
  const realBase=base;base=`http://127.0.0.1:${port9}`;origin=`http://localhost:${port9}`;t.after(()=>{base=realBase;origin=`http://localhost:${port}`;});
  await waitReady();
  const tray=async()=>{const body=JSON.parse((await request('/hotkeys/config')).body);return {battery:body.battery,stale:body.batteryStale};};
  const now=Date.now(),windows=[];t.after(()=>windows.forEach(w=>w.close()));
  const open=async client=>{const w=openWindow(client);windows.push(w);await w.opened;return w;};
  // Stream replaced while the old one is still open.
  const first=await open('reconWinAAAA');
  await post('/hotkeys/state',{client:'reconWinAAAA',seq:20,ready:true,battery:66,batteryStale:false,batteryAt:now});
  await open('reconWinAAAA');await settle(100);
  assert.deepEqual((await post('/hotkeys/state',{client:'reconWinAAAA',seq:19,ready:false,battery:-1})).body,{known:true,ignored:true},'a delayed older POST after the reconnect is dropped');
  assert.deepEqual(await tray(),{battery:66,stale:false},'and cannot clear the battery');
  // Stream closed, then reopened by the same window.
  first.close();windows.at(-1).close();await settle(300);
  await open('reconWinAAAA');
  assert.deepEqual((await post('/hotkeys/state',{client:'reconWinAAAA',seq:18,ready:false,battery:-1})).body,{known:true,ignored:true},'still dropped after the stream was gone for a moment');
  assert.deepEqual(await tray(),{battery:66,stale:false});
  assert.deepEqual((await post('/hotkeys/state',{client:'reconWinAAAA',seq:21,ready:true,battery:65,batteryStale:false,batteryAt:now+1000})).body,{known:true},'newer POSTs still count');
  assert.deepEqual(await tray(),{battery:65,stale:false});
  // A new window (fresh client id) starts its own sequence at 1.
  await open('reconWinBBBB');
  assert.deepEqual((await post('/hotkeys/state',{client:'reconWinBBBB',seq:1,ready:false})).body,{known:true});
});

// The app window sends the user's profile shortcuts; the host replaces its list,
// rejects other origins and malformed keys, and dispatches the new preset ids.
async function checkBindings(t){
  assert.equal((await request('/hotkeys/bindings',{method:'POST',headers:{Origin:'https://evil.example'},body:'{"bindings":[]}'})).status,403);
  assert.equal((await post('/hotkeys/bindings',{nope:1})).status,400);
  const set=await post('/hotkeys/bindings',{bindings:[{preset:'u-abcd1234',label:'Valorant',keys:'Ctrl+Alt+V'},{preset:'bad',label:'x',keys:'V'},{preset:'apex',label:'Apex',keys:'Ctrl+Shift+F5'}]});
  assert.equal(set.status,200);assert.equal(set.body.bindable,true);
  assert.deepEqual(set.body.hotkeys.map(h=>[h.preset,h.label,h.keys]),[['u-abcd1234','Valorant','Ctrl+Alt+V'],['apex','Apex','Ctrl+Shift+F5']]);
  assert.deepEqual(JSON.parse((await request('/hotkeys/config')).body).hotkeys,set.body.hotkeys);
  assert.equal((await post('/hotkeys/test-trigger',{preset:'lol'})).status,400,'an unbound preset is no longer dispatched');
  const win=openWindow('bindWinAAAA');t.after(()=>win.close());await win.opened;
  const fired=(await post('/hotkeys/test-trigger',{preset:'u-abcd1234'})).body;await settle(300);
  assert.deepEqual(win.events,[{preset:'u-abcd1234',event:fired.event}]);
}
test('python bridge accepts user hotkey bindings from the app',{skip:!python&&'python not available'},async t=>{
  const port4=port+3,child=spawn(python,['-I',script,'--port',String(port4),'--no-hotkeys','--no-sound','--test-trigger'],{stdio:'ignore'});
  t.after(()=>child.kill());process.once('exit',()=>child.kill());
  const realBase=base;base=`http://127.0.0.1:${port4}`;origin=`http://localhost:${port4}`;t.after(()=>{base=realBase;origin=`http://localhost:${port}`;});
  await waitReady();await checkBindings(t);
});
test('standalone exe accepts user hotkey bindings from the app',{skip:process.platform!=='win32'},async t=>{
  const port5=port+4,child=spawn(exe,['--port',String(port5),'--no-hotkeys','--no-sound','--test-trigger'],{stdio:'ignore'});
  t.after(()=>child.kill());process.once('exit',()=>child.kill());
  const realBase=base;base=`http://127.0.0.1:${port5}`;origin=`http://localhost:${port5}`;t.after(()=>{base=realBase;origin=`http://localhost:${port}`;});
  await waitReady();await checkBindings(t);
});

// A raw request can claim any Content-Length; the bridge must not read without a bound.
test('the Python bridge rejects negative and oversized Content-Length',{skip:!python&&'python not available'},async t=>{
  const net=await import('node:net');
  const port6=port+5,child=spawn(python,['-I',script,'--port',String(port6),'--no-hotkeys','--no-sound','--test-trigger'],{stdio:'ignore'});
  t.after(()=>child.kill());process.once('exit',()=>child.kill());
  const realBase=base;base=`http://127.0.0.1:${port6}`;t.after(()=>{base=realBase;});
  await waitReady();
  const raw=length=>new Promise((resolve,reject)=>{
    const socket=net.connect(port6,'127.0.0.1',()=>socket.write(`POST /hotkeys/state HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: http://localhost:${port6}\r\nContent-Type: application/json\r\nContent-Length: ${length}\r\n\r\n{}`));
    let data='';socket.setTimeout(3000,()=>{socket.destroy();resolve('timeout');});
    socket.on('data',chunk=>{data+=chunk;if(/\r\n\r\n/.test(data)){socket.destroy();resolve(data.split(' ')[1]);}});socket.on('error',reject);
  });
  assert.equal(await raw(-1),'400');
  assert.equal(await raw(999999),'413');
});
