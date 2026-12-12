import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {identifyDevice,readPlan} from '../dist/device/capabilities.js';
import {ConfigSession} from '../dist/config/session.js';
import {createPresetLibrary} from '../dist/config/presets.js';
import {mountCoreEditors} from '../dist/ui/core-editors.js';
import {translate} from '../dist/i18n.js';
import {stagePages,checkStagePaths,inlineScriptHashes,cspCoversInlineScripts,contentSecurityPolicy,within,replaceDir} from '../scripts/stage-pages.mjs';

class Element{
  constructor(tag='div'){
    this.tag=tag;this.children=[];this.parentElement=null;this.listeners=new Map();this.attributes={};this.dataset={};
    this.textContent='';this.value='';this.hidden=false;this.disabled=false;this.tabIndex=0;this.classes=new Set();const self=this;
    this.style={setProperty(){}};
    this.classList={toggle(name,on){if(on===undefined)on=!self.classes.has(name);if(on)self.classes.add(name);else self.classes.delete(name);return on;},contains:name=>self.classes.has(name),add:name=>self.classes.add(name),remove:name=>self.classes.delete(name)};
  }
  append(...nodes){for(const n of nodes){if(n&&typeof n==='object'){n.parentElement=this;this.children.push(n);}else if(typeof n==='string')this.textContent+=n;}}
  prepend(...nodes){for(const n of [...nodes].reverse()){if(n&&typeof n==='object'){n.parentElement=this;this.children.unshift(n);}}}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  setAttribute(k,v){this.attributes[k]=String(v);}getAttribute(k){return this.attributes[k]??null;}removeAttribute(k){delete this.attributes[k];}
  addEventListener(t,fn){this.listeners.set(t,fn);}removeEventListener(t){this.listeners.delete(t);}
  async trigger(t,event={}){await this.listeners.get(t)?.({target:this,preventDefault(){},stopPropagation(){},...event});}
  focus(){}remove(){}closest(){return this;}querySelector(){return null;}querySelectorAll(){return [];}get options(){return this.children;}
}
const settle=async()=>{for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));};
function* walk(el){yield el;for(const child of el.children)yield* walk(child);}

async function runAppWithHost({tag,hostname,origin,bridgeConfig=null}){
  const elements=new Map(),get=id=>{if(!elements.has(id)){const el=new Element();el.id=id;elements.set(id,el);}return elements.get(id);};
  get('autostart-row').hidden=true;get('web-notice').hidden=true;
  const old={
    document:globalThis.document,
    window:globalThis.window,
    navigator:Object.getOwnPropertyDescriptor(globalThis,'navigator'),
    location:Object.getOwnPropertyDescriptor(globalThis,'location'),
    fetch:globalThis.fetch,
    EventSource:globalThis.EventSource,
    Notification:globalThis.Notification,
  };
  const fetched=[],sseUrls=[];
  const hid=new EventTarget();hid.getDevices=async()=>[];hid.requestDevice=async()=>[];
  globalThis.document={getElementById:get,createElement:t=>new Element(t),createTextNode:text=>({textContent:text}),title:'A80RT Configurator',activeElement:null};
  globalThis.window={isSecureContext:true};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{hid}});
  Object.defineProperty(globalThis,'location',{configurable:true,value:{hostname,origin}});
  globalThis.fetch=async(url,options)=>{
    fetched.push({url,method:options?.method??'GET'});
    if(url==='./hotkeys/config'&&bridgeConfig)return {ok:true,status:200,json:async()=>bridgeConfig};
    if(url==='./hotkeys/bindings'&&bridgeConfig)return {ok:true,status:200,json:async()=>({registered:bridgeConfig.registered??[],failed:[]})};
    return {ok:false,status:404,json:async()=>({})};
  };
  globalThis.EventSource=class {constructor(url){sseUrls.push(url);}};
  globalThis.Notification={permission:'default'};
  const restore=()=>{
    globalThis.document=old.document;globalThis.window=old.window;
    if(old.navigator)Object.defineProperty(globalThis,'navigator',old.navigator);else delete globalThis.navigator;
    if(old.location)Object.defineProperty(globalThis,'location',old.location);else delete globalThis.location;
    globalThis.fetch=old.fetch;
    if(old.EventSource===undefined)delete globalThis.EventSource;else globalThis.EventSource=old.EventSource;
    if(old.Notification===undefined)delete globalThis.Notification;else globalThis.Notification=old.Notification;
  };
  try{
    await import(`../dist/app.js?${tag}`);await settle();
    return {get,fetched,sseUrls,restore};
  }catch(error){restore();throw error;}
}

test('hosted web origin skips local hotkey bridge probes and hides desktop-only notification prompts',async()=>{
  const {get,fetched,sseUrls,restore}=await runAppWithHost({
    tag:'web-hosted-origin',
    hostname:'buinam1920.github.io',
    origin:'https://buinam1920.github.io',
  });
  try{
    assert.deepEqual(fetched,[],'hosted web origin must not probe ./hotkeys/config');
    assert.deepEqual(sseUrls,[],'hosted web origin must not open EventSource');
    assert.match(get('hotkey-status-text').textContent,/^Phím tắt \(chỉ trong trang này\): /);
    assert.equal(get('notify-enable').hidden,true,'web version does not prompt for desktop hotkey notifications');
    assert.equal(get('autostart-row').hidden,true,'Start with Windows stays hidden on web');
    assert.equal(translate(get('hotkey-status-text').textContent),'Shortcuts (this tab only): Ctrl+Alt+1 → LoL · Ctrl+Alt+2 → Apex');
    // Writes stay enabled on the web, with a clear warning about the tray exe and other tabs.
    assert.equal(get('web-notice').hidden,false,'hosted web warns before Apply');
    // Every OS, not only Windows, and the limit of the pre-write check is stated.
    assert.match(get('web-notice').textContent,/Windows, macOS hay Linux/);assert.match(get('web-notice').textContent,/vẫn có thể bị ghi đè/);
    assert.match(translate(get('web-notice').textContent),/^Web version: before you Apply, close everything else that writes to the keyboard, on Windows, macOS or Linux: .*can still be overwritten\.$/);
  }finally{restore();}
});

test('loopback origin still probes the local hotkey bridge, opens SSE, and offers browser-bridge notifications',async()=>{
  const {get,fetched,sseUrls,restore}=await runAppWithHost({
    tag:'loopback-origin',
    hostname:'localhost',
    origin:'http://localhost:8787',
    bridgeConfig:{tray:false,bindable:true,registered:['Ctrl+Alt+1','Ctrl+Alt+2']},
  });
  try{
    assert.ok(fetched.some(req=>req.url==='./hotkeys/config'),'loopback probes ./hotkeys/config');
    assert.equal(sseUrls.length,1,'loopback opens the hotkey SSE stream');
    assert.match(sseUrls[0],/^\.\/hotkeys\/events\?client=/);
    assert.match(get('hotkey-status-text').textContent,/^Phím tắt: /);
    assert.equal(get('notify-enable').hidden,false,'Python browser bridge still offers notification opt-in');
    assert.equal(get('web-notice').hidden,true,'the local app does not show the hosted-web warning');
  }finally{restore();}
});

async function runThemeWithHost({tag,hostname}){
  const elements=new Map(),get=id=>{if(!elements.has(id)){const el=new Element();el.id=id;elements.set(id,el);}return elements.get(id);};
  const iconLink={href:'',removeAttribute(){}};
  const old={
    document:globalThis.document,
    window:globalThis.window,
    location:Object.getOwnPropertyDescriptor(globalThis,'location'),
    localStorage:Object.getOwnPropertyDescriptor(globalThis,'localStorage'),
    indexedDB:Object.getOwnPropertyDescriptor(globalThis,'indexedDB'),
    fetch:globalThis.fetch,
  };
  const posts=[],store=new Map();
  globalThis.document={
    getElementById:get,
    createElement:t=>new Element(t),
    createElementNS:(_ns,t)=>new Element(t),
    querySelectorAll:selector=>selector==='link[rel="icon"]'?[iconLink]:[],
    addEventListener(){},
    documentElement:{style:{setProperty(){}},dataset:{},classList:{toggle(){},remove(){},add(){}}},
    body:new Element('body'),
  };
  globalThis.window={matchMedia:()=>({matches:false,addEventListener(){}})};
  Object.defineProperty(globalThis,'location',{configurable:true,value:{hostname}});
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v))}});
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open:()=>{const req={};queueMicrotask(()=>req.onerror?.());return req;}}});
  globalThis.fetch=async(url,options)=>{posts.push({url,body:options?.body});return {ok:true};};
  const restore=()=>{
    globalThis.document=old.document;globalThis.window=old.window;
    if(old.location)Object.defineProperty(globalThis,'location',old.location);else delete globalThis.location;
    if(old.localStorage)Object.defineProperty(globalThis,'localStorage',old.localStorage);else delete globalThis.localStorage;
    if(old.indexedDB)Object.defineProperty(globalThis,'indexedDB',old.indexedDB);else delete globalThis.indexedDB;
    globalThis.fetch=old.fetch;
  };
  try{
    await import(`../dist/ui/theme.js?${tag}`);
    get('theme-accent').value='#7cc8ff';
    await get('theme-accent').trigger('input');
    await new Promise(resolve=>setTimeout(resolve,480));
    return {posts,iconLink,restore};
  }catch(error){restore();throw error;}
}

test('theme accent changes update the favicon without posting to ./hotkeys/accent on hosted web, while loopback still posts',async()=>{
  const hosted=await runThemeWithHost({tag:'theme-hosted',hostname:'buinam1920.github.io'});
  try{
    assert.match(hosted.iconLink.href,/7cc8ff/i,'tab favicon updates on hosted web');
    assert.deepEqual(hosted.posts,[],'hosted web never posts ./hotkeys/accent');
  }finally{hosted.restore();}

  const local=await runThemeWithHost({tag:'theme-loopback',hostname:'localhost'});
  try{
    assert.match(local.iconLink.href,/7cc8ff/i,'tab favicon updates on loopback');
    assert.equal(local.posts.length,1,'loopback posts the final accent to ./hotkeys/accent');
    assert.equal(local.posts[0].url,'./hotkeys/accent');
    assert.deepEqual(JSON.parse(local.posts[0].body),{accent:'#7cc8ff'});
  }finally{local.restore();}
});

test('hosted web origin shows focus-scoped shortcut hint while loopback keeps the in-game hint',()=>{
  const oldDoc=globalThis.document,oldLoc=Object.getOwnPropertyDescriptor(globalThis,'location');
  const cap=identifyDevice({vendorId:0xc45,productId:0x80a1,productName:'A80RT U'});
  const blocks=Object.fromEntries(readPlan(cap).map(({id,length})=>[id,new Uint8Array(length)]));
  const session=new ConfigSession({identity:cap.identity,blocks,coverage:Object.fromEntries(readPlan(cap).map(({id,length})=>[id,{complete:true,expectedBytes:length,receivedBytes:length}])),provenance:{source:'sample'}},cap);
  const memory=()=>({getItem:()=>null,setItem(){}});
  globalThis.document={createElement:tag=>new Element(tag)};
  const webHint='Lưu trong trình duyệt này · phím tắt chỉ chạy khi trang cấu hình đang được chọn (bản Windows .exe hỗ trợ phím tắt trong game)';
  const localHint='Lưu trên máy này · phím tắt chạy cả trong game';
  try{
    Object.defineProperty(globalThis,'location',{configurable:true,value:{hostname:'buinam1920.github.io'}});
    const webHost=new Element();
    const webMount=mountCoreEditors(webHost,{session,capability:cap,selectedSlots:[34],library:createPresetLibrary(memory())});
    const webHints=[...walk(webHost)].filter(el=>el.tag==='p').map(el=>el.textContent);
    assert.ok(webHints.includes(webHint),'hosted web origin clarifies focus-scoped shortcuts');
    assert.equal(translate(webHint),'Stored in this browser · shortcuts work while the configurator has focus (the Windows app adds in-game hotkeys)');
    webMount.destroy();

    Object.defineProperty(globalThis,'location',{configurable:true,value:{hostname:'localhost'}});
    const localHost=new Element();
    const localMount=mountCoreEditors(localHost,{session,capability:cap,selectedSlots:[34],library:createPresetLibrary(memory())});
    const localHints=[...walk(localHost)].filter(el=>el.tag==='p').map(el=>el.textContent);
    assert.ok(localHints.includes(localHint),'loopback origin keeps the in-game shortcut hint');
    localMount.destroy();
  }finally{
    globalThis.document=oldDoc;
    if(oldLoc)Object.defineProperty(globalThis,'location',oldLoc);else delete globalThis.location;
  }
});

test('stagePages stamps a unique PWA cache revision and keeps every asset inside the GitHub Pages subpath',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'a80rt-pages-'));
  const base='https://buinam1920.github.io/a80rt-community-configurator/';
  const assertInSubpath=(raw,label)=>{
    const resolved=new URL(raw,base);
    assert.ok(resolved.href.startsWith(base),`${label} escapes Pages subpath: ${raw} -> ${resolved.href}`);
    const rel=resolved.pathname.slice(new URL(base).pathname.length);
    if(rel)assert.ok(fs.existsSync(path.join(tmp,rel)),`${label} target exists in staged artifact: ${rel}`);
  };
  try{
    const {token}=stagePages({outDir:tmp,revision:'abc1234'});
    assert.match(token,/-abc1234$/);
    const html=fs.readFileSync(path.join(tmp,'index.html'),'utf8');
    const sw=fs.readFileSync(path.join(tmp,'service-worker.js'),'utf8');
    const manifest=JSON.parse(fs.readFileSync(path.join(tmp,'manifest.json'),'utf8'));
    assert.equal(sw.match(/const VERSION='([^']+)'/)[1],token,'service worker VERSION is commit-stamped');
    assert.doesNotMatch(html,/(?:href|src)="\/(?!\/)/,'HTML assets stay relative');
    const map=JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
    for(const [specifier,target]of Object.entries(map)){
      assert.equal(target,`${specifier}?v=${token}`);
      assertInSubpath(specifier,`importmap key ${specifier}`);
      assertInSubpath(target,`importmap target ${target}`);
    }
    assertInSubpath(html.match(/<link rel="stylesheet" href="([^"]+)"/)[1],'stylesheet');
    for(const match of html.matchAll(/<script type="module" src="([^"]+)"/g))assertInSubpath(match[1],'module script');
    assertInSubpath(manifest.id,'manifest.id');
    assertInSubpath(manifest.start_url,'manifest.start_url');
    assertInSubpath(manifest.scope,'manifest.scope');
    for(const icon of manifest.icons)assertInSubpath(icon.src,`manifest icon ${icon.src}`);
    const modules=JSON.parse(sw.match(/const MODULES=(\[[^\]]*\])/)[1].replaceAll("'",'"'));
    for(const mod of modules)assertInSubpath(`./${mod}?v=${token}`,`sw module ${mod}`);
    for(const asset of ['./','./index.html',`./styles.css?v=${token}`,'./manifest.json','./icons/icon-192.png','./icons/icon-512.png','./icons/icon-maskable-512.png'])assertInSubpath(asset,`sw asset ${asset}`);
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('GitHub Pages workflow pins actions by SHA, scopes deploy permissions, and stages dist with a revision',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/pages.yml',import.meta.url),'utf8');
  assert.match(workflow,/permissions:\s*\{\}/,'top-level default permissions are empty');
  assert.match(workflow,/persist-credentials:\s*false/);
  assert.match(workflow,/node scripts\/stage-pages\.mjs _site/);
  const testStep=workflow.indexOf('run: npm test'),stageStep=workflow.indexOf('node scripts/stage-pages.mjs');
  assert.ok(testStep>0&&testStep<stageStep,'the test suite runs before anything is staged or deployed');
  assert.match(workflow,/path:\s*_site/);
  const uses=[...workflow.matchAll(/uses:\s*([^\s#]+)/g)].map(m=>m[1]);
  assert.ok(uses.length>=5,'all workflow actions are present');
  for(const ref of uses)assert.match(ref,/@[0-9a-f]{40}$/,`action must be pinned to a full commit SHA: ${ref}`);
});

// ---------- 1.1.3: CSP and staging safety ----------
test('index.html ships a Content-Security-Policy that allows exactly its inline scripts by hash and the media the app uses',()=>{
  const html=fs.readFileSync(new URL('../dist/index.html',import.meta.url),'utf8');
  const policy=contentSecurityPolicy(html),directives=Object.fromEntries(policy.split(';').map(d=>d.trim().split(/\s+/)).map(([name,...values])=>[name,values]));
  assert.ok(html.indexOf('http-equiv="Content-Security-Policy"')<html.indexOf('<script'),'CSP precedes every script');
  assert.equal(inlineScriptHashes(html).length,2,'import map and theme bootstrap');
  assert.ok(cspCoversInlineScripts(html),'every inline script is allowed by hash');
  assert.ok(!policy.includes("'unsafe-inline'")&&!policy.includes("'unsafe-eval'"));
  assert.deepEqual(directives['default-src'],["'self'"]);
  assert.deepEqual(directives['object-src'],["'none'"]);assert.deepEqual(directives['base-uri'],["'none'"]);
  for(const source of ['data:','blob:'])assert.ok(directives['img-src'].includes(source),`img-src ${source} (logo favicon, theme background)`);
  assert.ok(directives['media-src'].includes('blob:'),'video background');
  assert.ok(directives['connect-src'].includes("'self'")&&directives['connect-src'].includes('data:'),'local bridge and theme import');
  assert.deepEqual(directives['worker-src'],["'self'"]);
  assert.match(html,/<link rel="icon" href="data:image\/svg\+xml/,'the SVG data-URI favicon is covered by img-src data:');
});

const tempDist=()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'a80rt-stage-src-')),source=path.join(root,'dist');
  fs.cpSync(new URL('../dist/',import.meta.url),source,{recursive:true});return {root,source};
};
test('stagePages refuses an output that is, contains or sits inside the source, before deleting anything',()=>{
  const {root,source}=tempDist();
  try{
    const marker=path.join(source,'marker.txt');fs.writeFileSync(marker,'keep');
    for(const outDir of [source,path.join(source,'_site'),path.join(source,'icons'),root,path.join(source,'..')]){
      assert.throws(()=>stagePages({sourceDir:source,outDir,revision:'abc1234'}),/Refusing to stage/,outDir);
      assert.ok(fs.existsSync(marker),`source untouched after ${outDir}`);
    }
    if(process.platform==='win32')assert.throws(()=>checkStagePaths(source,source.toUpperCase()),/Refusing/,'case-insensitive on Windows');
    assert.throws(()=>stagePages({sourceDir:source}),/outDir is required/);
    assert.throws(()=>stagePages({sourceDir:path.join(root,'missing'),outDir:path.join(root,'out')}),/Source directory not found/);
    assert.equal(fs.readdirSync(source).length,fs.readdirSync(new URL('../dist/',import.meta.url)).length+1,'nothing was added to the source');
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('a failed stage leaves an existing output untouched and removes its temporary directory',()=>{
  const {root,source}=tempDist(),out=path.join(root,'_site');
  try{
    fs.mkdirSync(out);fs.writeFileSync(path.join(out,'previous.txt'),'last good deploy');
    const sw=path.join(source,'service-worker.js');
    // Same count, different module: a length-only comparison would accept this.
    fs.writeFileSync(sw,fs.readFileSync(sw,'utf8').replace("'ui/theme.js'","'ui/themes.js'"));
    assert.throws(()=>stagePages({sourceDir:source,outDir:out,revision:'abc1234'}),/MODULES and importmap mismatch.*ui\/themes\.js/);
    assert.equal(fs.readFileSync(path.join(out,'previous.txt'),'utf8'),'last good deploy');
    assert.deepEqual(fs.readdirSync(root).sort(),['_site','dist'],'no staging leftovers');
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('a staged artifact replaces the previous output and keeps the CSP hashes in step with the stamped import map',()=>{
  const {root,source}=tempDist(),out=path.join(root,'_site');
  try{
    fs.mkdirSync(out);fs.writeFileSync(path.join(out,'stale.txt'),'old');
    const {token,outDir}=stagePages({sourceDir:source,outDir:out,revision:'def5678'});
    assert.equal(outDir,fs.realpathSync.native(out));
    assert.ok(!fs.existsSync(path.join(out,'stale.txt')),'previous output replaced');
    const html=fs.readFileSync(path.join(out,'index.html'),'utf8');
    assert.ok(html.includes(`./app.js?v=${token}`));
    assert.ok(cspCoversInlineScripts(html),'stamped import map hash is in the CSP');
    assert.notDeepEqual(inlineScriptHashes(html),inlineScriptHashes(fs.readFileSync(path.join(source,'index.html'),'utf8')),'the import map hash changed with the token');
    assert.deepEqual(fs.readdirSync(root).sort(),['_site','dist']);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

// ---------- 1.1.3 re-review: path segments, links as output, safe swap ----------
test('containment is decided by path segments: "..release" inside dist is inside, "..dist" next to the output is inside it',()=>{
  const root=path.resolve(os.tmpdir(),'a80rt-within');
  assert.equal(within(path.join(root,'dist'),path.join(root,'dist','..release')),true,'./dist/..release is inside dist');
  assert.equal(within(root,path.join(root,'..dist')),true,'a source named ..dist sits inside the output parent');
  assert.equal(within(path.join(root,'dist'),path.join(root,'release')),false);
  assert.equal(within(path.join(root,'dist'),root),false);
  assert.equal(within(path.join(root,'dist'),path.join(root,'dist')),true);
  const {root:tmp,source}=tempDist();
  try{
    const marker=path.join(source,'marker.txt');fs.writeFileSync(marker,'keep');
    assert.throws(()=>stagePages({sourceDir:source,outDir:path.join(source,'..release'),revision:'abc1234'}),/Refusing to stage.*inside it/);
    assert.ok(fs.existsSync(marker));assert.ok(!fs.existsSync(path.join(source,'..release')),'nothing staged into the source');
    const dotted=path.join(tmp,'..dist');fs.cpSync(source,dotted,{recursive:true});
    assert.throws(()=>stagePages({sourceDir:dotted,outDir:tmp,revision:'abc1234'}),/Refusing to stage.*contains the source/);
    assert.ok(fs.existsSync(path.join(dotted,'index.html')),'source named ..dist untouched');
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('an output that is a symbolic link or junction is refused and its target is never deleted',()=>{
  const {root,source}=tempDist(),target=path.join(root,'precious'),link=path.join(root,'_site');
  try{
    fs.mkdirSync(target);fs.writeFileSync(path.join(target,'keep.txt'),'do not delete');
    fs.symlinkSync(target,link,process.platform==='win32'?'junction':'dir');
    assert.throws(()=>stagePages({sourceDir:source,outDir:link,revision:'abc1234'}),/symbolic link or junction/);
    assert.equal(fs.readFileSync(path.join(target,'keep.txt'),'utf8'),'do not delete');
    assert.ok(fs.lstatSync(link).isSymbolicLink(),'the link itself is left alone');
    const file=path.join(root,'file.txt');fs.writeFileSync(file,'x');
    assert.throws(()=>checkStagePaths(source,file),/not a directory/);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('the output swap restores the previous output when moving the new one in fails',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'a80rt-swap-')),out=path.join(root,'_site'),staging=path.join(root,'.staging');
  try{
    fs.mkdirSync(out);fs.writeFileSync(path.join(out,'previous.txt'),'last good deploy');fs.mkdirSync(staging);fs.writeFileSync(path.join(staging,'index.html'),'new');
    const failing={...fs,existsSync:fs.existsSync,rmSync:fs.rmSync,renameSync:(from,to)=>{if(from===staging)throw new Error('rename failed');return fs.renameSync(from,to);}};
    assert.throws(()=>replaceDir(staging,out,failing),/rename failed/);
    assert.equal(fs.readFileSync(path.join(out,'previous.txt'),'utf8'),'last good deploy','old output restored');
    assert.deepEqual(fs.readdirSync(root).sort(),['.staging','_site'],'no backup left behind');
    replaceDir(staging,out);
    assert.equal(fs.readFileSync(path.join(out,'index.html'),'utf8'),'new');
    assert.deepEqual(fs.readdirSync(root),['_site'],'backup removed after a good swap');
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('every new 1.1.3 Vietnamese UI string has an English translation',()=>{
  const blocks=['Thông tin thiết bị','Thiết lập chung','Gán phím','Thiết lập đèn','Màu từng phím','Macro','Lớp Fn','Rapid Trigger','DKS'];
  const strings=[
    'Dừng tự kết nối','Đã dừng tự kết nối lại. Bấm Kết nối khi bàn phím đã thức.',
    'Bấm một phím để đánh thức · app tự thử lại khoảng vài giây một lần (lâu hơn khi cửa sổ bị ẩn)',
    'Bản web: trước khi Áp dụng, đóng mọi nơi khác đang ghi vào bàn phím — trên Windows, macOS hay Linux: các tab hoặc cửa sổ A80RT khác, driver hãng, và trên Windows cả A80RT Configurator (.exe) ở khay hệ thống. Bản web không thấy và không khóa được các nơi đó. App đọc lại bàn phím ngay trước khi ghi và dừng nếu thấy thay đổi, nhưng một lần ghi khác chen vào đúng lúc đang gửi vẫn có thể bị ghi đè.',
    'Đang kiểm tra thay đổi từ nơi khác…',...blocks.map(name=>`Đang kiểm tra thay đổi từ nơi khác · ${name}…`),
    'Chưa đọc được cấu hình sau 3 lần tự thử. Bấm Đọc cấu hình để thử lại.',
    'Đã gửi nhưng bàn phím vừa bị ghi từ nơi khác trong lúc áp dụng (Màu từng phím); chưa xác nhận được. Đóng nơi đang ghi rồi bấm Đọc cấu hình trước khi chỉnh tiếp.',
    'Đã đọc lại và đưa lại 2 thay đổi của bạn; thay đổi từ nơi khác được giữ. Kiểm tra rồi bấm Áp dụng.',
    'Đã đọc lại và đưa lại 1 thay đổi của bạn. Trùng chỗ với thay đổi từ nơi khác nên giữ giá trị đang có trên bàn phím: Màu từng phím · W, DKS · mẫu 3, Gán phím · vị trí 99, Macro · danh sách. Kiểm tra rồi bấm Áp dụng.',
    'Đã đọc lại nhưng chưa đưa lại được thay đổi của bạn: keymap[3] macro reference requires repair in the same transaction. Hãy chỉnh lại trên bản đọc mới.',
    'Chưa gửi gì: cấu hình trên bàn phím đã bị đổi từ nơi khác kể từ lần đọc (Màu từng phím, Thiết lập đèn). Bản nháp vẫn giữ nguyên. Đóng nơi đang ghi (app .exe ở khay, tab A80RT khác, driver hãng) rồi bấm Đọc cấu hình: app chỉ đưa lại các thay đổi bạn đã sửa lên bản đọc mới, thay đổi từ nơi khác được giữ.',
    'Chưa chuyển được sang Apex: cấu hình trên bàn phím đã bị đổi từ nơi khác; chưa gửi gì. Bấm Đọc cấu hình (app chỉ đưa lại thay đổi của profile, giữ thay đổi từ nơi khác) rồi Áp dụng.',
  ];
  for(const text of strings){const english=translate(text);assert.notEqual(english,text,text);assert.doesNotMatch(english,/[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i,english);}
  assert.match(translate(strings.at(-2)),/\(Per-key colors, Lighting settings\)/,'block names are translated inside the conflict message');
  // Every Vietnamese literal the 1.1.3 code renders is one of the strings above.
  const app=fs.readFileSync(new URL('../dist/app.js',import.meta.url),'utf8');
  for(const literal of ['Dừng tự kết nối','kiểm tra thay đổi từ nơi khác','Chưa gửi gì: cấu hình trên bàn phím','lần tự thử','đã bị đổi từ nơi khác; chưa gửi gì','Đã đọc lại và đưa lại','Trùng chỗ với thay đổi từ nơi khác','Đã đọc lại nhưng chưa đưa lại được','vừa bị ghi từ nơi khác trong lúc áp dụng','Windows, macOS hay Linux'])assert.ok(app.includes(literal),literal);
  assert.match(translate(strings.at(-4)),/kept: Per-key colors · W, DKS · pattern 3, Key bindings · position 99, Macro · list\. Check/);
  assert.match(translate(strings.at(-5)),/^Read again and re-applied your 2 changes;/);
});
