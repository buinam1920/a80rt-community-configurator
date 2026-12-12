import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const repoRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const defaultSource=path.join(repoRoot,'dist');
const defaultVersion=()=>JSON.parse(fs.readFileSync(path.join(repoRoot,'package.json'),'utf8')).version;

const CSP_META=/(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(">)/;
const IMPORT_MAP=/<script type="importmap">([\s\S]*?)<\/script>/;
const SW_MODULES=/const MODULES=(\[[^\]]*\])/;

// Browsers hash the parsed text of an inline script; the HTML parser turns CRLF/CR into LF.
const sha256=text=>`'sha256-${createHash('sha256').update(text.replace(/\r\n?/g,'\n'),'utf8').digest('base64')}'`;
export function inlineScriptHashes(html){
  return [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(match=>sha256(match[1]));
}
export function contentSecurityPolicy(html){
  const match=html.match(CSP_META);if(!match)throw new Error('Missing Content-Security-Policy meta in index.html');
  return match[2];
}
// Rebuild script-src from the inline scripts actually in the page (the import map changes
// whenever the version token does), keeping every other directive as written.
export function stampCsp(html){
  const policy=contentSecurityPolicy(html),hashes=inlineScriptHashes(html);
  const directives=policy.split(';').map(item=>item.trim()).filter(Boolean);
  if(!directives.some(item=>item.startsWith('script-src ')))throw new Error('Content-Security-Policy has no script-src');
  const next=directives.map(item=>item.startsWith('script-src ')?["script-src 'self'",...hashes].join(' '):item).join('; ');
  return html.replace(CSP_META,(_,open,_old,close)=>`${open}${next}${close}`);
}
export function cspCoversInlineScripts(html){
  const scriptSrc=contentSecurityPolicy(html).split(';').map(item=>item.trim()).find(item=>item.startsWith('script-src '))??'';
  const allowed=new Set(scriptSrc.split(/\s+/).slice(1));
  return !allowed.has("'unsafe-inline'")&&inlineScriptHashes(html).every(hash=>allowed.has(hash));
}

// Windows paths compare case-insensitively; realpath resolves symlinks/junctions of the part that exists.
const sameFs=process.platform==='win32'?value=>value.toLowerCase():value=>value;
function realish(target){
  const absolute=path.resolve(target);let existing=absolute;const rest=[];
  while(!fs.existsSync(existing)){const parent=path.dirname(existing);if(parent===existing)break;rest.unshift(path.basename(existing));existing=parent;}
  return path.join(fs.realpathSync.native(existing),...rest);
}
// Path-segment containment: '..release' or '..dist' is a child name, not a step up.
export function within(parent,child){
  const rel=path.relative(sameFs(parent),sameFs(child));
  if(rel==='')return true;
  if(path.isAbsolute(rel))return false;
  return rel!=='..'&&!rel.startsWith(`..${path.sep}`)&&!rel.startsWith('../');
}
export function checkStagePaths(sourceDir,outDir){
  if(!outDir)throw new Error('outDir is required');
  // A link as the output would make the swap below delete whatever it points at.
  const literal=path.resolve(outDir);let stat=null;
  try{stat=fs.lstatSync(literal);}catch(error){if(error.code!=='ENOENT')throw error;}
  if(stat?.isSymbolicLink())throw new Error(`Refusing to stage into ${literal}: it is a symbolic link or junction.`);
  if(stat&&!stat.isDirectory())throw new Error(`Refusing to stage into ${literal}: it exists and is not a directory.`);
  const source=realish(sourceDir),out=realish(outDir);
  if(!fs.existsSync(source)||!fs.statSync(source).isDirectory())throw new Error(`Source directory not found: ${source}`);
  if(within(source,out))throw new Error(`Refusing to stage into ${out}: it is the source directory or inside it (${source}).`);
  if(within(out,source))throw new Error(`Refusing to stage into ${out}: it contains the source directory (${source}).`);
  if(path.parse(out).root===out)throw new Error(`Refusing to stage into a filesystem root: ${out}`);
  return {source,out};
}

// Swap the validated staging folder into place: move the old output aside, move the new one
// in, then delete the old one. If the second move fails the old output is put back.
export function replaceDir(staging,out,ops=fs){
  const backup=ops.existsSync(out)?path.join(path.dirname(out),`.${path.basename(out)}.old-${randomBytes(4).toString('hex')}`):null;
  if(backup)ops.renameSync(out,backup);
  try{ops.renameSync(staging,out);}
  catch(error){if(backup)ops.renameSync(backup,out);throw error;}
  if(backup)ops.rmSync(backup,{recursive:true,force:true});
}

function stamp(dir,version,token){
  const htmlPath=path.join(dir,'index.html'),swPath=path.join(dir,'service-worker.js');
  const html=fs.readFileSync(htmlPath,'utf8'),sw=fs.readFileSync(swPath,'utf8');

  const queryNeedle=`?v=${version}`;
  if(!html.includes(queryNeedle))throw new Error(`Expected ${queryNeedle} tokens in index.html`);
  const nextHtml=stampCsp(html.replaceAll(queryNeedle,`?v=${token}`));

  const swNeedle=`const VERSION='${version}'`;
  if(!sw.includes(swNeedle))throw new Error(`Expected ${swNeedle} in service-worker.js`);
  const nextSw=sw.replace(swNeedle,`const VERSION='${token}'`);

  const mapText=nextHtml.match(IMPORT_MAP),modulesText=nextSw.match(SW_MODULES);
  if(!mapText||!modulesText)throw new Error('Missing importmap or service-worker MODULES');
  const map=JSON.parse(mapText[1]).imports;
  const modules=JSON.parse(modulesText[1].replaceAll("'",'"'));
  // Exact sets, not counts: a renamed module must not slip through with the same length.
  const mapped=Object.keys(map).sort(),cached=[...new Set(modules.map(file=>`./${file}`))].sort();
  if(cached.length!==modules.length||mapped.length!==cached.length||mapped.some((key,i)=>key!==cached[i]))
    throw new Error(`Staged service-worker MODULES and importmap mismatch: ${JSON.stringify({onlyImportmap:mapped.filter(k=>!cached.includes(k)),onlyServiceWorker:cached.filter(k=>!mapped.includes(k))})}`);
  for(const [key,value]of Object.entries(map)){
    if(value!==`${key}?v=${token}`)throw new Error(`Unstamped importmap entry: ${key} -> ${value}`);
    if(!fs.existsSync(path.join(dir,key)))throw new Error(`Import map module missing from artifact: ${key}`);
  }
  if(!nextHtml.includes(`./styles.css?v=${token}`))throw new Error('Unstamped stylesheet URL in index.html');
  if(!nextHtml.includes(`./app.js?v=${token}`))throw new Error('Unstamped app.js entry in index.html');
  if(!nextHtml.includes(`./ui/theme.js?v=${token}`))throw new Error('Unstamped ui/theme.js entry in index.html');
  if(!cspCoversInlineScripts(nextHtml))throw new Error('Content-Security-Policy does not cover every inline script');

  fs.writeFileSync(htmlPath,nextHtml,'utf8');
  fs.writeFileSync(swPath,nextSw,'utf8');
}

// Stage into a fresh sibling directory, validate it completely, and only then replace outDir.
// A failed stage leaves an existing outDir untouched; nothing is deleted before the path checks.
export function stagePages({sourceDir=defaultSource,outDir,version=defaultVersion(),revision='',ops=fs}={}){
  const {source,out}=checkStagePaths(sourceDir,outDir);
  const suffix=String(revision||'').trim();
  if(suffix&&!/^[A-Za-z0-9._-]+$/.test(suffix))throw new Error(`Invalid revision token: ${suffix}`);
  const token=suffix?`${version}-${suffix}`:version;
  fs.mkdirSync(path.dirname(out),{recursive:true});
  const staging=path.join(path.dirname(out),`.${path.basename(out)}.staging-${randomBytes(4).toString('hex')}`);
  try{
    fs.cpSync(source,staging,{recursive:true,errorOnExist:true});
    stamp(staging,version,token);
    replaceDir(staging,out,ops);
  }finally{fs.rmSync(staging,{recursive:true,force:true});}
  return {outDir:out,token};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [outDir,revision]=process.argv.slice(2);
  const result=stagePages({outDir:path.resolve(outDir||'_site'),revision:revision||process.env.GITHUB_SHA?.slice(0,7)||''});
  console.log(`Staged GitHub Pages artifact in ${result.outDir} (cache revision ${result.token})`);
}
