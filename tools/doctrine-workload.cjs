#!/usr/bin/env node
"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const { spawnSync, execFileSync } = require("node:child_process"), { performance } = require("node:perf_hooks");
const ROOT = path.resolve(__dirname,".."), SIDES = ["a","b"];
const SOURCE = `(s)=>{
 const contacts=s.contacts.filter(c=>c.layer===s.own.layer&&c.ranged&&c.age<=30);
 const shooters=contacts.filter(c=>c.has("laser")).sort((a,b)=>a.range-b.range);
 const fire=contacts.sort((a,b)=>Number(b.has("warhead"))-Number(a.has("warhead"))||a.range-b.range).slice(0,8);
 return s.merge(s.modules("shield").map((m,i)=>shooters[i]?m.aim(shooters[i],{width:.2}):{}),s.fire(fire));
}`;
const sha = value => crypto.createHash("sha256").update(typeof value==="string"?value:JSON.stringify(value)).digest("hex");
const median = xs => [...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)];
function fixture(S) {
  const F = require("./cost-fixture.cjs"), log = F.makeLog(S,{totalHulls:10,shape:"clustered",rulesVersion:20});
  log.options.budget = 125;
  for (const side of SIDES) {
    const ships = log.plans[side].ships;
    for (const [i,ship] of ships.entries())
      ship.modules = {drive:3,sensor:1,laser:1,shield:3,...(i===0?{capture:1}:{})};
    const spent = ships.reduce((sum,s)=>sum+Object.entries(s.modules).reduce((n,[k,v])=>n+S.COSTS[k]*v,0),0);
    if (spent>125) throw Error("DOCTRINE_FIXTURE_BUDGET");
    for(let i=0;i<125-spent;i++)ships[i%ships.length].modules.drive++;
  }
  log.fixture = {version:"doctrine-skirmish-10@1",totalHulls:10,shape:"clustered",
    geometry:"cost-fixture clustered predeployment poses; unchanged finite-light/sensor/weapon physics",
    note:"Five armed hulls per side; each has 3 shields, 1 laser, 1 sensor, budget-filling drives; one capture per side."};
  return log;
}
function profileSummary(raw) {
  const nodes=new Map(raw.nodes.map(n=>[n.id,n])),parents=new Map(),self={},inclusive={};
  for(const n of raw.nodes)for(const child of n.children||[])parents.set(child,n.id);
  const name=n=>`${path.basename(n.callFrame.url)}:${n.callFrame.lineNumber+1}:${n.callFrame.functionName}`;
  for(let i=0;i<raw.samples.length;i++){
    const ms=raw.timeDeltas[i]/1000,node=nodes.get(raw.samples[i]);
    self[name(node)]=(self[name(node)]||0)+ms;
    for(let n=node;n;n=nodes.get(parents.get(n.id)))inclusive[name(n)]=(inclusive[name(n)]||0)+ms;
  }
  const top=rows=>Object.fromEntries(Object.entries(rows).sort((a,b)=>b[1]-a[1]).slice(0,35));
  return {selfMs:top(self),inclusiveMs:top(inclusive)};
}
async function worker(config) {
  const S=require("../system-model.js"), C=require("../captain-model.js"), D=require("../captain-doctrine.cjs");
  const Orders=require("../captain-orders.js"), F=require("./cost-fixture.cjs");
  const sourceFiles=Object.fromEntries(["captain-doctrine.cjs","captain-model.js","system-model.js","tools/cost-fixture.cjs",
    path.relative(ROOT,__filename)].map(f=>[f,sha(fs.readFileSync(path.join(ROOT,f)).toString())]));
  const log=fixture(S), world=F.deployLog(S,log);
  if(config.mode==="doctrine")for(const ship of world.ships) {
    const program=Orders.compile({doctrines:[{id:"cover-and-prioritize",source:SOURCE}],doctrine:"cover-and-prioritize",
      reviewSeconds:5,authority:{flightModes:[],systems:["shield","laser"],moduleMissions:true,moduleSystems:["shield","laser"]}},ship);
    C.validateDoctrines(program,{...C.observation(world,S,ship),standingOrders:program});
    C.assign(ship,program,0);
  }
  D.timing(true);
  let peakRSS=0,peakHeap=0,samples=0;
  const sample=()=>{const m=process.memoryUsage();peakRSS=Math.max(peakRSS,m.rss);peakHeap=Math.max(peakHeap,m.heapUsed);samples++;};
  const timer=setInterval(sample,1000),windows=[];
  let elapsed=0,cpu=0,doctrineErrors=0,firstContacts=null,maxDeliveredContacts=0;
  let view=Object.fromEntries(SIDES.map(side=>[side,S.observe(world,side)]));
  let session,profile,profiling=false;
  const post=(method,params={})=>new Promise((resolve,reject)=>session.post(method,params,(e,v)=>e?reject(e):resolve(v)));
  if(config.profile){session=new (require("node:inspector").Session)();session.connect();await post("Profiler.enable");}
  sample();
  try {
    while(world.time<config.until-1e-6&&world.phase!=="complete") {
      if(windows.length>10000)throw Error("DOCTRINE_FIXTURE_WINDOW_CAP");
      const duration=Math.min(60,config.until-world.time),from=world.time;
      const commands=Object.fromEntries(SIDES.map(side=>[side,F.commandFor(view[side],Math.ceil(duration))]));
      if(config.profile&&!profiling&&from>=config.until-60){await post("Profiler.start");profiling=true;}
      const start=performance.now(),startCPU=process.cpuUsage();
      for(const side of SIDES)S.applyCommands(world,side,commands[side]);
      await S.advance(world,duration);
      view=Object.fromEntries(SIDES.map(side=>[side,S.observe(world,side)]));
      const delta=performance.now()-start,c=process.cpuUsage(startCPU);
      elapsed+=delta;cpu+=(c.user+c.system)/1000;sample();
      if(!(world.time>from))throw Error("DOCTRINE_FIXTURE_NO_PROGRESS");
      const contacts=Object.values(view).reduce((n,v)=>n+(v.contacts?.length||0),0);
      maxDeliveredContacts=Math.max(maxDeliveredContacts,contacts);
      if(contacts&&firstContacts===null)firstContacts=world.time;
      const failures=world.ships.filter(s=>s.captain?.doctrineState?.error).map(s=>s.captain.doctrineState.error);
      doctrineErrors+=failures.length;
      windows.push({from,to:world.time,turn:world.turn,wallMs:delta,cpuMs:(c.user+c.system)/1000,
        deliveredContacts:contacts,armedHulls:world.ships.filter(s=>s.alive&&s.inventory.some(m=>m.hp>0&&m.type==="laser")).length,
        doctrineErrors:failures});
      fs.writeFileSync(config.progressFile,JSON.stringify({phase:"numeric-benchmark",mode:config.mode,time:world.time,
        turn:world.turn,until:config.until,windows:windows.length})+"\n");
    }
    if(profiling){
      const raw=(await post("Profiler.stop")).profile;
      fs.writeFileSync(config.resultFile+".cpuprofile",JSON.stringify(raw));
      profile=profileSummary(raw);
    }
    const timing=D.timing(),body={ships:world.ships.map(s=>({id:s.id,alive:s.alive,x:s.x,y:s.y,vx:s.vx,vy:s.vy,
      inventory:s.inventory.map(m=>({id:m.id,hp:m.hp,mission:m.mission}))})),time:world.time,turn:world.turn};
    return {schema:"doctrine-workload-run/1",status:world.time>=config.until-1e-6&&!doctrineErrors?"complete":"INCOMPLETE",
      mode:config.mode,sourceFiles,fixture:log.fixture,fixtureSha256:sha(log),rulesVersion:20,sourceSha256:sha(SOURCE),
      requestedSeconds:config.until,actualSeconds:world.time,turns:world.turn,wallMs:elapsed,cpuMs:cpu,
      wallMsPerSimSecond:elapsed/world.time,cpuMsPerSimSecond:cpu/world.time,peakRSSBytes:peakRSS,peakHeapBytes:peakHeap,
      memorySamples:samples,firstContacts,maxDeliveredContacts,doctrineErrors,doctrineTiming:timing,windows,
      observationSha256:sha(view),physicalSha256:sha(body),profile,
      scope:"Command application + ordinary advance + both private observations; no providers, live replay or persistence. Setup/compile/dry-run and result hashing excluded. 1 Hz + boundary whole-process RSS."};
  } finally {clearInterval(timer);D.timing(false);session?.disconnect();}
}
function run({out,until=300,pairs=3,profile=false}) {
  out=path.resolve(out);
  if(!out.startsWith(ROOT+path.sep)||fs.existsSync(out)||!Number.isInteger(until)||until<300||until>1200||
    !Number.isInteger(pairs)||pairs<1||pairs>3)throw Error("Use fresh worktree-local --out DIR [--until 300..1200] [--pairs 1..3].");
  fs.mkdirSync(out,{recursive:true,mode:0o700});
  const rows=[];
  for(let pair=0;pair<pairs;pair++)for(const mode of pair%2?["doctrine","none"]:["none","doctrine"]) {
    const name=`${pair+1}-${mode}`,resultFile=path.join(out,name+".json"),progressFile=path.join(out,name+"-progress.json");
    const config={mode,until,resultFile,progressFile,profile};
    const configFile=path.join(out,name+"-config.json");fs.writeFileSync(configFile,JSON.stringify(config));
    const result=spawnSync(process.execPath,["--max-old-space-size=4096",__filename,"--worker",configFile],{
      cwd:ROOT,encoding:"utf8",timeout:600000,maxBuffer:16384});
    if(result.status!==0)throw Error(`Workload ${name} failed: ${result.error?.code||result.stderr||result.status}`);
    rows.push({pair:pair+1,...JSON.parse(fs.readFileSync(resultFile))});
    console.log(JSON.stringify({pair:pair+1,mode,seconds:rows.at(-1).actualSeconds,wallMs:rows.at(-1).wallMs}));
  }
  const deltas=Array.from({length:pairs},(_,i)=>{
    const base=rows.find(r=>r.pair===i+1&&r.mode==="none"),candidate=rows.find(r=>r.pair===i+1&&r.mode==="doctrine");
    return {pair:i+1,addedWallMsPerSimSecond:candidate.wallMsPerSimSecond-base.wallMsPerSimSecond,
      addedCpuMsPerSimSecond:candidate.cpuMsPerSimSecond-base.cpuMsPerSimSecond,overheadPercent:100*(candidate.wallMs/base.wallMs-1)};
  });
  const repeatable=["none","doctrine"].every(mode=>new Set(rows.filter(r=>r.mode===mode).map(r=>r.observationSha256)).size===1);
  const sameSource=new Set(rows.map(r=>JSON.stringify(r.sourceFiles))).size===1;
  const report={schema:"doctrine-workload/1",status:rows.every(r=>r.status==="complete")&&repeatable&&sameSource?"complete":"INCOMPLETE",
    revision:execFileSync("git",["rev-parse","HEAD"],{cwd:ROOT,encoding:"utf8"}).trim(),
    sourceFiles:Object.fromEntries(["captain-doctrine.cjs","captain-model.js",path.relative(ROOT,__filename)].map(f=>
      [f,sha(fs.readFileSync(path.join(ROOT,f)).toString())])),
    fixture:rows[0].fixture,fixtureSha256:rows[0].fixtureSha256,source:SOURCE,repeatableWithinMode:repeatable,sameSource,pairs,deltas,
    medianAddedWallMsPerSimSecond:median(deltas.map(r=>r.addedWallMsPerSimSecond)),
    medianAddedCpuMsPerSimSecond:median(deltas.map(r=>r.addedCpuMsPerSimSecond)),
    medianOverheadPercent:median(deltas.map(r=>r.overheadPercent)),
    medianByMode:Object.fromEntries(["none","doctrine"].map(mode=>[mode,{
      wallMs:median(rows.filter(r=>r.mode===mode).map(r=>r.wallMs)),cpuMs:median(rows.filter(r=>r.mode===mode).map(r=>r.cpuMs))}])),
    rows,limitations:["Synthetic fallback, NOT relic-late or archived combat turn12/13; no <2% relic-late acceptance claim.",
      "Real doctrine writes may change physical outcomes/work; compare repeated hashes within mode, never require equality across modes.",
      "Shared-host wall/CPU/RSS are measurements, not deterministic CI limits. Added ms/sim-s is median of paired differences."]};
  fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2)+"\n",{mode:0o600});
  return report;
}
if(require.main===module) {
  if(process.argv[2]==="--worker") {
    const config=JSON.parse(fs.readFileSync(process.argv[3]));
    worker(config).then(result=>fs.writeFileSync(config.resultFile,JSON.stringify(result,null,2)+"\n"))
      .catch(error=>{console.error(error.stack);process.exitCode=1;});
  }else{
    const options={},args=process.argv.slice(2);
    for(let i=0;i<args.length;i++){if(args[i]==="--profile"){options.profile=true;continue;}const key={"--out":"out","--until":"until","--pairs":"pairs"}[args[i]];
      if(!key)throw Error("Unknown workload option");options[key]=key==="out"?args[++i]:Number(args[++i]);}
    run(options);
  }
}
module.exports={SOURCE,fixture,worker,run};
