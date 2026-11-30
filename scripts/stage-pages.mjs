import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const repoRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const defaultSource=path.join(repoRoot,'dist');
const defaultVersion=()=>JSON.parse(fs.readFileSync(path.join(repoRoot,'package.json'),'utf8')).version;

export function stagePages({sourceDir=defaultSource,outDir,version=defaultVersion(),revision=''}={}){
  if(!outDir)throw new Error('outDir is required');
  const suffix=String(revision||'').trim();
  if(suffix&&!/^[A-Za-z0-9._-]+$/.test(suffix))throw new Error(`Invalid revision token: ${suffix}`);
  const token=suffix?`${version}-${suffix}`:version;
  fs.rmSync(outDir,{recursive:true,force:true});
  fs.cpSync(sourceDir,outDir,{recursive:true});

  const htmlPath=path.join(outDir,'index.html');
  const swPath=path.join(outDir,'service-worker.js');
  const html=fs.readFileSync(htmlPath,'utf8');
  const sw=fs.readFileSync(swPath,'utf8');

  const queryNeedle=`?v=${version}`;
  if(!html.includes(queryNeedle))throw new Error(`Expected ${queryNeedle} tokens in index.html`);
  const nextHtml=html.replaceAll(queryNeedle,`?v=${token}`);

  const swNeedle=`const VERSION='${version}'`;
  if(!sw.includes(swNeedle))throw new Error(`Expected ${swNeedle} in service-worker.js`);
  const nextSw=sw.replace(swNeedle,`const VERSION='${token}'`);

  const map=JSON.parse(nextHtml.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]).imports;
  const modules=JSON.parse(nextSw.match(/const MODULES=(\[[^\]]*\])/)[1].replaceAll("'",'"'));
  if(modules.length!==Object.keys(map).length)throw new Error('Staged service-worker MODULES and importmap mismatch');
  for(const [key,value]of Object.entries(map)){
    if(value!==`${key}?v=${token}`)throw new Error(`Unstamped importmap entry: ${key} -> ${value}`);
  }
  if(!nextHtml.includes(`./styles.css?v=${token}`))throw new Error('Unstamped stylesheet URL in index.html');
  if(!nextHtml.includes(`./app.js?v=${token}`))throw new Error('Unstamped app.js entry in index.html');
  if(!nextHtml.includes(`./ui/theme.js?v=${token}`))throw new Error('Unstamped ui/theme.js entry in index.html');

  fs.writeFileSync(htmlPath,nextHtml,'utf8');
  fs.writeFileSync(swPath,nextSw,'utf8');
  return {outDir,token};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [outDir,revision]=process.argv.slice(2);
  const result=stagePages({outDir:path.resolve(outDir||'_site'),revision:revision||process.env.GITHUB_SHA?.slice(0,7)||''});
  console.log(`Staged GitHub Pages artifact in ${result.outDir} (cache revision ${result.token})`);
}
