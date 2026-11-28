#!/usr/bin/env node
"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const {spawnSync,execFileSync}=require("node:child_process");
const ROOT=path.resolve(__dirname,".."),sha=v=>crypto.createHash("sha256").update(v).digest("hex");
const median=values=>[...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
const MODES=["none","evaluate-only","active"];
function physicalHash(world) {
  const {events,turnReport,...state}=world;
  state.ships=world.ships.map(({captain,captainReview,...ship})=>ship);
  if(world.captainLog)state.captainLog=world.captainLog.map(({requestHash,...entry})=>entry);
  const hash=require("../json-hash.cjs").hashJSON;
  const parts=Object.fromEntries(Object.keys(state).filter(key=>state[key]!==undefined&&
    !["function","symbol"].includes(typeof state[key])).map(key=>[key,hash(state[key])]));
  return {hash:hash(parts),parts};
}
const SOURCE=`s=>{
 const shields=s.modules("shield"),lasers=s.modules("laser");
 if(!shields.length&&!lasers.length)return s.hold();
 const contacts=s.contacts.filter(c=>c.layer===s.own.layer&&c.ranged&&c.age<=30);
 const shooters=contacts.filter(c=>c.has("laser")).sort((a,b)=>a.range-b.range);
 const fire=contacts.sort((a,b)=>Number(b.has("warhead"))-Number(a.has("warhead"))||a.range-b.range).slice(0,8);
 return s.merge(shields.map((m,i)=>shooters[i]?m.aim(shooters[i],{width:.2}):{}),lasers.length?s.fire(fire):{});
}`;
function install(mode,S,world) {
  if(!MODES.includes(mode))throw Error("DOCTRINE_COST_MODE");
  const C=S.Captains,D=require("../captain-doctrine.cjs"),Orders=require("../captain-orders.js");
  let installed=0,errors=0;const failures=[];
  for(const ship of world.ships) {
    if(!ship.alive||!ship.inventory.some(m=>m.hp>0&&["laser","warhead"].includes(m.type)))continue;
    const systems=[...new Set(ship.inventory.filter(m=>m.hp>0&&["shield","laser"].includes(m.type)).map(m=>m.type))];
    const program=Orders.compile({...ship.captain?.program,reviewSeconds:5,
      doctrines:[{id:"cover-and-prioritize",source:SOURCE,fuel:5000}],doctrine:"cover-and-prioritize",
      authority:{flightModes:[],systems,moduleMissions:systems.length>0,moduleSystems:systems}},ship);
    C.validateDoctrines(program,{...C.observation(world,S,ship),standingOrders:program});
    C.assign(ship,program,world.time,world.rules);installed++;
  }
  D.evaluationMode(world,mode);
  const original=D.run;
  D.run=(...args)=>{
    const result=original(...args);
    if(result.error){errors++;if(failures.length<24)failures.push(result.error);}
    return result;
  };
  D.timing(true);
  return ()=>{
    const timing=D.timing();D.timing(false);D.run=original;
    const physical=physicalHash(world);
    return {mode,installed,errors,failures,timing,physicalHash:physical.hash,physicalParts:physical.parts,sourceSha256:sha(SOURCE),reviewSeconds:5,fuelBudget:5000,
      physicalHashScope:"Root of streamed per-field hashes over the complete JSON world excluding ship captain/captainReview, root events/turnReport and captainLog.requestHash, after timing. Captain decision contents/counts/times remain included. Not a CORE checkpoint or whole-state recovery proof.",
      setupScope:"Identical installed programs, review cadence and authority in all modes. Compilation/dry-run/installation and terminal physical hash excluded."};
  };
}
function run({fixture,out,pairs=3}) {
  fixture=path.resolve(fixture);out=path.resolve(out);
  if(!fixture.startsWith(ROOT+path.sep)||!out.startsWith(ROOT+path.sep)||fs.existsSync(out)||![1,3].includes(pairs))
    throw Error("Use worktree-local --fixture DIR --out NEW_DIR [--pairs 1|3]");
  const late=path.join(fixture,"relic-late"),combat=path.join(fixture,"relic-combat");
  const descriptors={late:JSON.parse(fs.readFileSync(path.join(late,"fixture.json"))),
    combat:JSON.parse(fs.readFileSync(path.join(combat,"fixture.json")))};
  const sourceFiles=Object.fromEntries(["captain-doctrine.cjs","captain-model.js","system-model.js","fleet-intelligence.js",
    "tools/cost-relic-worker.cjs","tools/cost-combat-worker.cjs","tools/doctrine-recorded-cost.cjs"].map(f=>[f,sha(fs.readFileSync(path.join(ROOT,f)))]));
  fs.mkdirSync(out,{recursive:true,mode:0o700});
  const workloads=[{id:"relic-late",directory:late,worker:"cost-relic-worker.cjs"},
    ...descriptors.combat.workloads.map(w=>({id:"relic-combat/turn-"+w.turn,directory:combat,
      worker:"cost-combat-worker.cjs",turn:w.turn}))],rows=[];
  for(const work of workloads)for(let pair=1;pair<=pairs;pair++)for(const mode of Array.from({length:3},(_,i)=>MODES[(i+pair-1)%3])) {
    const directory=path.join(out,work.id,`${pair}-${mode}`);
    fs.mkdirSync(directory,{recursive:true,mode:0o700});
    const config={directory,fixtureDirectory:work.directory,fixture:{turn:work.turn},doctrineMode:mode,
      commandsFile:path.join(directory,"commands.json"),resultFile:path.join(directory,"result.json"),
      progressFile:path.join(directory,"progress.json"),allocation:false,profile:false,instrument:false};
    const configFile=path.join(directory,"config.json");
    fs.writeFileSync(configFile,JSON.stringify(config));
    const child=spawnSync(process.execPath,["--max-old-space-size=6144",path.join(ROOT,"tools",work.worker),configFile],
      {cwd:ROOT,encoding:"utf8",timeout:600000,maxBuffer:16384,env:{...process.env,CBEAMS_COST_COUNTERS:"0"}});
    fs.writeFileSync(path.join(directory,"stderr.txt"),child.stderr||"");
    const result=fs.existsSync(config.resultFile)?JSON.parse(fs.readFileSync(config.resultFile)):null;
    if(child.status!==0||result?.status!=="complete")throw Error(`${work.id}/${pair}/${mode}: ${JSON.stringify(result)||child.error?.code||child.stderr}`);
    rows.push({workload:work.id,pair,mode,resultFile:path.relative(ROOT,config.resultFile),result});
    fs.writeFileSync(path.join(out,"progress.json"),JSON.stringify({completed:rows.length,total:workloads.length*pairs*3,last:work.id,mode})+"\n");
    console.log(JSON.stringify({workload:work.id,pair,mode,wallMs:result.windows[0].metrics.wallMs,doctrine:result.doctrine}));
  }
  const summaries=workloads.map(work=>{
    const runs=rows.filter(r=>r.workload===work.id),deltas=[];
    for(let pair=1;pair<=pairs;pair++)for(const mode of MODES.slice(1)){
      const base=runs.find(r=>r.pair===pair&&r.mode==="none").result,candidate=runs.find(r=>r.pair===pair&&r.mode===mode).result;
      const a=base.windows[0],b=candidate.windows[0];
      if(a.duration!==b.duration)throw Error("DOCTRINE_COST_DURATION_MISMATCH");
      deltas.push({pair,mode,baseWallMs:a.metrics.wallMs,candidateWallMs:b.metrics.wallMs,seconds:a.duration,
        matchedPhysicalHash:base.doctrine.physicalHash===candidate.doctrine.physicalHash,
        addedMsPerSimSecond:(b.metrics.wallMs-a.metrics.wallMs)/a.duration,
        addedCpuMsPerSimSecond:(b.metrics.cpuMs-a.metrics.cpuMs)/a.duration,
        overheadPercent:100*(b.metrics.wallMs/a.metrics.wallMs-1)});
    }
    const repeatable=MODES.every(mode=>new Set(runs.filter(r=>r.mode===mode).map(r=>r.result.windows[0].observationHash)).size===1);
    const modes=MODES.map(mode=>{
      const selected=runs.filter(r=>r.mode===mode),diff=deltas.filter(r=>r.mode===mode);
      return {mode,wallMs:median(selected.map(r=>r.result.windows[0].metrics.wallMs)),
        cpuMs:median(selected.map(r=>r.result.windows[0].metrics.cpuMs)),
        calls:median(selected.map(r=>r.result.doctrine.timing.calls)),
        doctrineMicros:median(selected.map(r=>r.result.doctrine.timing.integratedMicros)),
        doctrineMicrosPerCall:mode==="none"?null:median(selected.map(r=>r.result.doctrine.timing.integratedMicrosPerCall)),
        medianAddedMsPerSimSecond:diff.length?median(diff.map(r=>r.addedMsPerSimSecond)):0,
        medianAddedCpuMsPerSimSecond:diff.length?median(diff.map(r=>r.addedCpuMsPerSimSecond)):0,
        medianOverheadPercent:diff.length?median(diff.map(r=>r.overheadPercent)):0};
    });
    return {workload:work.id,repeatableWithinMode:repeatable,zeroDoctrineErrors:runs.every(r=>r.result.doctrine?.errors===0),
      matchedPhysics:deltas.filter(r=>r.mode==="evaluate-only").every(r=>r.matchedPhysicalHash),
      fixture:runs[0].result.fixture,pairs,deltas,modes};
  });
  const sameSource=Object.entries(sourceFiles).every(([f,hash])=>sha(fs.readFileSync(path.join(ROOT,f)))===hash);
  const report={schema:"doctrine-recorded-cost/2",status:sameSource&&summaries.every(r=>r.repeatableWithinMode&&r.zeroDoctrineErrors&&r.matchedPhysics)?"complete":"INCOMPLETE",
    revision:execFileSync("git",["rev-parse","HEAD"],{cwd:ROOT,encoding:"utf8"}).trim(),sourceFiles,sameSource,source:SOURCE,
    summaries,rows,scope:"Existing relic workers: late command+advance+both observations; combat ordinary default host with live capture, command+advance only. No providers; setup excluded.",
    limitations:["Real shield/fire orders can change physical outcomes/work; this is active-doctrine total cost, not identical-physics kernel overhead.",
      "Regenerated v2 fixtures are not the old v1 archives. No cross-version fidelity or overhead claim. Wall/CPU/RSS are shared-host measurements."]};
  fs.writeFileSync(path.join(out,"report.json"),JSON.stringify(report,null,2)+"\n",{mode:0o600});return report;
}
if(require.main===module){
  const options={},args=process.argv.slice(2);
  for(let i=0;i<args.length;i++){const key={"--fixture":"fixture","--out":"out","--pairs":"pairs"}[args[i]];
    if(!key)throw Error("Unknown doctrine recorded-cost option");options[key]=key==="pairs"?Number(args[++i]):args[++i];}
  run(options);
}
module.exports={install,run,SOURCE,physicalHash};
