import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeSettings,inkFor,dominantAccent,SWATCHES,LOGO_PATH,faviconSvg} from '../dist/ui/theme.js';

test('theme settings are clamped and fall back to defaults',()=>{
  assert.deepEqual(normalizeSettings(null),{accent:'#c3f56b',scrim:60,blur:0,panel:88,paused:false,focus:'center'});
  assert.deepEqual(normalizeSettings({accent:'#FF8FC7',scrim:200,blur:-4,panel:10,paused:'yes',focus:'sideways'}),{accent:'#ff8fc7',scrim:90,blur:0,panel:60,paused:false,focus:'center'});
  assert.equal(normalizeSettings({accent:'red'}).accent,'#c3f56b','only #rrggbb is accepted');
  assert.equal(normalizeSettings({scrim:'35.6',focus:'top',paused:true}).scrim,36);
});

test('text on the accent keeps readable contrast for light and dark accents',()=>{
  const lum=hex=>{const [r,g,b]=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*r+.7152*g+.0722*b;};
  const ratio=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((m,n)=>n-m);return (x+.05)/(y+.05);};
  for(const [color]of SWATCHES)assert.ok(ratio(color,inkFor(color))>=4.5,color);
  assert.equal(inkFor('#2a1a6e'),'#ffffff','dark accents get white text');
});

test('the picked accent follows the most vivid color, not the dark background',()=>{
  const pixels=[];
  for(let i=0;i<80;i++)pixels.push(18,20,30,255);// dark navy background
  for(let i=0;i<20;i++)pixels.push(250,120,190,255);// pink highlights
  const accent=dominantAccent(new Uint8ClampedArray(pixels));
  const [r,g,b]=[1,3,5].map(i=>parseInt(accent.slice(i,i+2),16));
  assert.ok(r>b&&b>g,`pink-ish accent, got ${accent}`);
  assert.equal(dominantAccent(new Uint8ClampedArray([128,128,128,255,30,30,30,255])),null,'grey images keep the current accent');
});

test('accent-derived colors in the stylesheet come from --accent tokens',()=>{
  // Token defaults (--accent:…, --accent-ink:…) are the one place a literal belongs.
  const css=fs.readFileSync(new URL('../dist/styles.css',import.meta.url),'utf8').replace(/--accent(-ink)?:#[0-9a-f]{6}/gi,'');
  for(const hex of ['#d5ff8c','#19270a','#252f23','#36472c','#8ebc44','#a2c97b'])assert.ok(!css.toLowerCase().includes(hex),hex);
  assert.match(css,/--accent-soft:color-mix\(in srgb,var\(--accent\)/);
});

test('the logo follows the accent: tab icon colours and one shared shape',()=>{
  const svg=faviconSvg('#7cc8ff');
  assert.match(svg,/fill='#7cc8ff'/);assert.match(svg,new RegExp(`fill='${inkFor('#7cc8ff')}'`));
  const html=fs.readFileSync(new URL('../dist/index.html',import.meta.url),'utf8');
  assert.ok(html.includes(`d="${LOGO_PATH}"`),'sidebar logo uses the same path');
  const native=fs.readFileSync(new URL('../scripts/native/NativeShell.cs',import.meta.url),'utf8');
  assert.match(native,/Outer = \{ 11\.1f, 3f, 12\.9f, 3f, 21\.4f, 20\.8f, 2\.6f, 20\.8f \}/,'exe draws the same outline');
});

test('the exe and the Python bridge both accept the accent colour',()=>{
  const exe=fs.readFileSync(new URL('../scripts/build-exe.mjs',import.meta.url),'utf8'),py=fs.readFileSync(new URL('../scripts/a80rt_local.py',import.meta.url),'utf8');
  assert.match(exe,/path == "\/hotkeys\/accent"/);assert.match(exe,/AccentIcon\.LoadSaved\(\)/);
  assert.match(py,/'\/hotkeys\/accent'/);
});

test('Start with Windows is a toggle in the exe only, off until the user ticks it',()=>{
  const exe=fs.readFileSync(new URL('../scripts/build-exe.mjs',import.meta.url),'utf8');
  const html=fs.readFileSync(new URL('../dist/index.html',import.meta.url),'utf8');
  const app=fs.readFileSync(new URL('../dist/app.js',import.meta.url),'utf8');
  const py=fs.readFileSync(new URL('../scripts/a80rt_local.py',import.meta.url),'utf8');
  assert.match(html,/<label id="autostart-row"[^>]*hidden>/,'hidden until the exe reports the setting');
  assert.match(exe,/body\["autostart"\] = AutoStartEnabled\(\)/);
  assert.match(exe,/path == "\/hotkeys\/autostart"/);
  assert.doesNotMatch(exe,/SetAutoStart\(true\)/,'nothing turns startup on by itself');
  assert.ok(!py.includes("'autostart'"),'the browser bridge never offers the toggle');
  assert.match(app,/typeof hotkeyBridge\?\.autostart==='boolean'/);
});

// ---------- 1.1.3: the Appearance preview follows "Pause animation" / reduced motion ----------
class FakeElement{
  constructor(tag='div'){this.tag=tag;this.children=[];this.listeners=new Map();this.attributes={};this.dataset={};this.style={setProperty(){}};this.hidden=false;this.disabled=false;this.value='';this.checked=false;this.textContent='';this.open=false;this.paused=true;this.plays=0;
    const self=this;this.classList={toggle(){},add(){},remove(){},contains:()=>false};}
  get firstElementChild(){return this.children[0]??null;}
  append(...n){this.children.push(...n);}prepend(...n){this.children.unshift(...n);}replaceChildren(...n){this.children=n;}
  setAttribute(k,v){this.attributes[k]=String(v);}getAttribute(k){return k==='src'?this.src??null:this.attributes[k]??null;}removeAttribute(k){delete this.attributes[k];}
  addEventListener(t,f){this.listeners.set(t,f);}async trigger(t,e={}){await this.listeners.get(t)?.({target:this,...e});}
  closest(){return this;}querySelector(sel){return this.children.find(child=>child.tag===sel)??null;}
  getContext(){return {drawImage(){}};}toBlob(callback){callback(new Blob([new Uint8Array(4)],{type:'image/png'}));}
  showModal(){this.open=true;}close(){this.open=false;this.listeners.get('close')?.({});}
  play(){this.paused=false;this.plays++;return Promise.resolve();}pause(){this.paused=true;}
}
async function themeWithVideo(options){return themeWithMedia({...options,type:'video/mp4'});}
async function themeWithMedia({tag,paused,reduced=false,type}){
  const elements=new Map(),get=id=>{if(!elements.has(id)){const el=new FakeElement();el.id=id;elements.set(id,el);}return elements.get(id);};
  const old={document:globalThis.document,window:globalThis.window,matchMedia:globalThis.matchMedia,localStorage:Object.getOwnPropertyDescriptor(globalThis,'localStorage'),indexedDB:Object.getOwnPropertyDescriptor(globalThis,'indexedDB')};
  const stored={blob:new Blob([new Uint8Array(16)],{type}),type,name:type==='video/mp4'?'loop.mp4':'loop.gif'};
  const indexedDB={open(){const request={};queueMicrotask(()=>{request.result={
    transaction(){const tx={objectStore:()=>({get(){const req={result:stored};queueMicrotask(()=>tx.oncomplete?.());return req;},put(){const req={result:undefined};queueMicrotask(()=>tx.oncomplete?.());return req;}})};return tx;},close(){}};request.onsuccess?.();});return request;}};
  globalThis.document={getElementById:get,createElement:t=>new FakeElement(t),querySelectorAll:()=>[],addEventListener(){},hidden:false,documentElement:{style:{setProperty(){}},dataset:{},classList:{add(){},remove(){},toggle(){}}},body:new FakeElement('body')};
  globalThis.window={};globalThis.matchMedia=()=>({matches:reduced,addEventListener(){}});
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>k==='a80rt-theme'?JSON.stringify({paused}):null,setItem(){}}});
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:indexedDB});
  const restore=()=>{globalThis.document=old.document;globalThis.window=old.window;if(old.matchMedia===undefined)delete globalThis.matchMedia;else globalThis.matchMedia=old.matchMedia;
    for(const key of ['localStorage','indexedDB'])if(old[key])Object.defineProperty(globalThis,key,old[key]);else delete globalThis[key];};
  try{await import(`../dist/ui/theme.js?${tag}`);for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r));return {get,restore};}
  catch(error){restore();throw error;}
}
test('the preview video in the Appearance dialog stays paused when animation is paused or reduced motion is on',async()=>{
  for(const [tag,options]of [['preview-paused',{paused:true}],['preview-reduced',{paused:false,reduced:true}]]){
    const {get,restore}=await themeWithVideo({tag,...options});
    try{
      await get('theme-button').trigger('click');await new Promise(r=>setImmediate(r));
      const video=get('theme-preview').firstElementChild;
      assert.equal(video?.tag,'video',tag);assert.equal(video.autoplay,false,`${tag}: no autoplay`);
      assert.equal(video.paused,true,`${tag}: paused`);assert.equal(video.plays,0);
    }finally{restore();}
  }
});
test('the preview video plays while the dialog is open and stops when it closes or animation is paused',async()=>{
  const {get,restore}=await themeWithVideo({tag:'preview-moving',paused:false});
  try{
    await get('theme-button').trigger('click');await new Promise(r=>setImmediate(r));
    const video=get('theme-preview').firstElementChild;
    assert.equal(video.autoplay,true);assert.equal(video.paused,false,'plays while open');
    get('theme-paused').checked=true;await get('theme-paused').trigger('change',{target:{checked:true}});await new Promise(r=>setImmediate(r));
    assert.equal(video.paused,true,'Pause animation stops the preview too');
    get('theme-paused').checked=false;await get('theme-paused').trigger('change',{target:{checked:false}});await new Promise(r=>setImmediate(r));
    assert.equal(video.paused,false);
    get('theme-dialog').close();await new Promise(r=>setImmediate(r));
    assert.equal(video.paused,true,'closing the dialog stops the preview');
  }finally{restore();}
});

test('exe hygiene: Start with Windows keeps a custom --port, replaced accent icons are disposed, the battery icon is destroyed on exit',()=>{
  const exe=fs.readFileSync(new URL('../scripts/build-exe.mjs',import.meta.url),'utf8');
  assert.match(exe,/if \(_port != DefaultPort[^)]*\) command \+= " --port " \+ _port/,'Run entry carries the custom port');
  assert.match(exe,/private const int DefaultPort = 8787;/);
  const accent=exe.slice(exe.indexOf('private static bool ApplyAccent'),exe.indexOf('private static void RefreshBatteryTray'));
  assert.match(accent,/DisposeIcon\(oldApp\)/);assert.match(accent,/DisposeIcon\(oldBase\)/);
  assert.ok(accent.indexOf('NativeShell.SetIcon(app)')<accent.indexOf('DisposeIcon(oldApp)'),'old icons are freed only after the new ones are shown');
  const exit=exe.slice(exe.indexOf('Application.Run();'),exe.indexOf('return 0;',exe.indexOf('Application.Run();')));
  assert.match(exit,/DestroyIcon\(_batteryHicon\)/);
  // Battery state is one immutable report, read and written under the bridge lock.
  assert.doesNotMatch(exe,/Interlocked\.Exchange\(ref _battery/);
  assert.match(exe,/lock \(LockObj\) return _batteryReport;/);
  assert.match(exe,/if \(!stale && newReading\) \{\s*if \(b <= 10/,'low-battery balloons only for fresh readings');
  assert.match(exe,/bool newReading = report\.At > _batteryWarnedAt;/,'and only once per reading: a heartbeat or focus restating it never warns again');
  assert.match(exe,/if \(b > 25\) _batteryWarned = 101;/,'re-arms above 25%');
});

// ---------- 1.1.3 re-review: a late still frame must not override an unpaused GIF ----------
test('a GIF still frame that finishes after the user unpaused does not stick on the preview or the background',async()=>{
  const held=[],oldImage=globalThis.Image;
  globalThis.Image=class{naturalWidth=4;naturalHeight=4;set src(value){this._src=value;held.push(()=>this.onload?.());}get src(){return this._src;}};
  const {get,restore}=await themeWithMedia({tag:'gif-unpause-race',paused:true,type:'image/gif'});
  try{
    await get('theme-button').trigger('click');await new Promise(r=>setImmediate(r));
    const preview=get('theme-preview').firstElementChild,animated=preview.dataset.src;
    assert.equal(preview.tag,'img');assert.ok(held.length>=1,'still frame is being drawn while paused');
    get('theme-paused').checked=false;await get('theme-paused').trigger('change',{target:{checked:false}});
    for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r));
    assert.equal(preview.src,animated,'unpaused: the animated GIF shows');
    for(const finish of held.splice(0))finish();
    for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r));
    assert.equal(preview.src,animated,'the late still frame did not replace the animation in the preview');
    const background=get('app-bg').querySelector('img');
    assert.equal(background?.src,animated,'nor on the page background');
    // Pausing again still shows the still frame.
    get('theme-paused').checked=true;await get('theme-paused').trigger('change',{target:{checked:true}});
    for(let i=0;i<5;i++){for(const finish of held.splice(0))finish();await new Promise(r=>setImmediate(r));}
    assert.notEqual(preview.src,animated,'paused again: still frame');assert.match(preview.src,/^blob:/);
  }finally{restore();if(oldImage===undefined)delete globalThis.Image;else globalThis.Image=oldImage;}
});

// ---------- 1.1.3 final review: a late still frame of a replaced image must not poison the cache ----------
test('a still frame of the previous GIF that finishes after the new GIF\'s frame neither revokes nor replaces the new cached frame',async()=>{
  const held=[],oldImage=globalThis.Image,create=URL.createObjectURL,revoke=URL.revokeObjectURL,blobOf=new Map(),revoked=new Set();
  URL.createObjectURL=blob=>{const url=create(blob);blobOf.set(url,blob);return url;};
  URL.revokeObjectURL=url=>{revoked.add(url);return revoke(url);};
  globalThis.Image=class{naturalWidth=4;naturalHeight=4;set src(value){this._src=value;held.push({src:value,finish:()=>this.onload?.()});}get src(){return this._src;}};
  const tick=async(n=10)=>{for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));};
  const finish=async(blob)=>{for(let round=0;round<10;round++){for(const entry of held.filter(e=>blobOf.get(e.src)===blob)){held.splice(held.indexOf(entry),1);entry.finish();}await tick(3);}};
  const {get,restore}=await themeWithMedia({tag:'gif-cache-race',paused:true,type:'image/gif'});
  try{
    const first=[...blobOf.values()].find(blob=>blob.type==='image/gif');
    assert.ok(held.some(e=>blobOf.get(e.src)===first),'frame of GIF A is being drawn');
    const second=new File([new Uint8Array(32)],'b.gif',{type:'image/gif'});
    await get('theme-file').trigger('change',{target:{files:[second],value:''}});
    await finish(second);// GIF B is set and its still frame finishes first
    const background=get('app-bg').querySelector('img'),frameB=background.src;
    assert.match(frameB,/^blob:/);assert.equal(blobOf.get(frameB).type,'image/png','B shows its still frame');
    await finish(first);// the old frame of A resolves late
    assert.equal(revoked.has(frameB),false,'B\'s cached frame URL is not revoked');
    assert.equal(background.src,frameB,'the background keeps B\'s frame');
    const stale=[...blobOf.keys()].filter(url=>blobOf.get(url).type==='image/png'&&url!==frameB);
    assert.ok(stale.length>=1&&stale.every(url=>revoked.has(url)),'the late frame of A was revoked, not cached');
    // Touch the background again (unpause, pause): the cached frame is still B's.
    get('theme-paused').checked=false;await get('theme-paused').trigger('change',{target:{checked:false}});await tick();
    get('theme-paused').checked=true;await get('theme-paused').trigger('change',{target:{checked:true}});await finish(second);
    assert.equal(background.src,frameB,'re-pausing shows B\'s frame, never A\'s');
  }finally{restore();URL.createObjectURL=create;URL.revokeObjectURL=revoke;if(oldImage===undefined)delete globalThis.Image;else globalThis.Image=oldImage;}
});
