#!/usr/bin/env node
"use strict";
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module");
const { execFileSync } = require("node:child_process"), { performance } = require("node:perf_hooks");
const H = require("./doctrine-writability.cjs"), C = require("../captain-model.js");
const Commands = require("../play-commands.js"), { SOURCE } = require("./doctrine-cost.cjs");
const ROOT = path.resolve(__dirname, "..");
const median = xs => [...xs].sort((a,b)=>a-b)[Math.floor(xs.length/2)];
function profiled(source) {
  const stages = {}, stack = [];
  let fuelCalls = 0;
  const measure = (name, fn) => {
    const row = { start: performance.now(), children: 0 };
    stack.push(row);
    try { return fn(); }
    finally {
      const elapsed = performance.now()-row.start;
      stack.pop(); stages[name] = (stages[name] || 0) + (elapsed-row.children)*1000;
      if (stack.length) stack[stack.length-1].children += elapsed;
    }
  };
  const replace = (before, after) => {
    if (!source.includes(before)) throw new Error("Unrecognized profile marker: "+before);
    source = source.replace(before,after);
  };
  replace("const fuel = (amount = 1) => {", "const fuel = (amount = 1) => { __profile.fuel();");
  const viewCall=source.includes("buildView(packet,compiled.charge)")?"buildView(packet,compiled.charge)":"buildView(packet)";
  if(source.includes(`compiled.run(${viewCall}, budget)`))
    replace(`compiled.run(${viewCall}, budget)`, `compiled.run(__profile.measure('view',()=>${viewCall}), budget)`);
  else replace(`const view = ${viewCall}`,`const view = __profile.measure('view',()=>${viewCall})`);
  if(source.includes("validatePatch?.(patch);"))
    replace("validatePatch?.(patch);", "__profile.measure('validation',()=>validatePatch?.(patch));");
  else replace("if (validatePatch) validatePatch(patch);","if (validatePatch) __profile.measure('validation',()=>validatePatch(patch));");
  if (source.includes("script.runInContext(context, { timeout: BACKSTOP_MS });")) {
    replace("script.runInContext(context, { timeout: BACKSTOP_MS });",
      "__profile.measure('execution',()=>script.runInContext(context, { timeout: BACKSTOP_MS }));");
    replace("data(context.__result, fuel)", "__profile.measure('output',()=>data(context.__result, fuel))");
  } else {
    replace("program(view)", "__profile.measure('execution',()=>program(view))");
    replace("data(value, fuel)", "__profile.measure('output',()=>data(value, fuel))");
    replace("function project(make) { return make(); }", "function project(make) { return __profile.measure('view',make); }");
  }
  const filename = path.join(ROOT,"captain-doctrine.cjs"), mod = new Module(filename,module);
  mod.filename = filename; mod.paths = Module._nodeModulePaths(ROOT);
  mod.__profile = { measure, fuel() { fuelCalls++; } };
  mod._compile("const __profile=module.__profile;\n"+source,filename);
  return { D: mod.exports, reset() { for (const k of Object.keys(stages)) delete stages[k]; fuelCalls=0; },
    snapshot() { return { ...stages, fuelCalls }; } };
}
function fuelCalibration() {
  const n=2000000, values=[];
  for(let trial=0;trial<5;trial++) {
    let remaining=n+1,spent=0,exceeded=false;
    const charge=(amount=1)=>{
      if(!Number.isFinite(amount)||amount<0) throw Error("fuel");
      remaining-=amount;spent+=amount;
      if(remaining<0||exceeded)throw Error("fuel");
    };
    let start=performance.now();
    for(let i=0;i<n;i++)charge();
    values.push((performance.now()-start)*1000/n);
    if(spent!==n)throw Error("calibration");
  }
  return { microsPerCall: median(values),
    scope:"Isolated charge-function calibration, approximate lower bound; included in execution/output, not an additive stage. No production fuel disabled." };
}
function run({ out, ref, iterations=2000 }) {
  const target=path.resolve(out);
  if(!target.startsWith(ROOT+path.sep)||fs.existsSync(target)||iterations<100||iterations>20000)
    throw Error("Use fresh worktree-local --out FILE [--ref COMMIT] [--iterations N].");
  const source=ref?execFileSync("git",["show",`${ref}:captain-doctrine.cjs`],{cwd:ROOT,encoding:"utf8"}):
    fs.readFileSync(path.join(ROOT,"captain-doctrine.cjs"),"utf8");
  const {D,reset,snapshot}=profiled(source), calibration=fuelCalibration(), views=H.fixtures();
  const dense=structuredClone(views[0]);
  dense.contacts=Array.from({length:128},(_,i)=>({...dense.contacts[i%dense.contacts.length],id:`c-${i}`}));
  const rows=[];
  for(const [name,packet] of [["quiet",views[1]],["six-contacts",views[0]],["128-contacts",dense]]) {
    const definition={id:"profile",source:SOURCE};
    const program=require("../captain-orders.js").compile({doctrines:[definition],doctrine:"profile"},packet.own);
    const p={...packet,standingOrders:program};
    const invoke=()=>{
      const result=D.run(definition,p,{},patch=>{
        if(!Object.keys(patch).length)return;
        C.authorize({kind:"propose",orders:patch},p);C.validateOrders(patch);
        for(const [id,settings] of Object.entries(patch.moduleMissions||{}))
          Commands.validate(settings,Commands.settings[packet.own.inventory.find(m=>m.id===id).type]);
      });
      if(result.error)throw Error(JSON.stringify(result.error));
      return result;
    };
    for(let i=0;i<100;i++)invoke();
    const values=[],buckets={};let calls=0,fuel;
    for(let i=0;i<iterations;i++) {
      reset();const start=performance.now(),result=invoke(),elapsed=(performance.now()-start)*1000,stages=snapshot();
      values.push(elapsed);calls+=stages.fuelCalls;fuel=result.fuel;
      let sum=0;
      for(const stage of ["view","execution","output","validation"]) {
        (buckets[stage]||=[]).push(stages[stage]||0);sum+=stages[stage]||0;
      }
      (buckets.other||=[]).push(elapsed-sum);
    }
    const entry=D.compile("s=>({})"),entrySamples=[];
    for(let i=0;i<iterations;i++) {const start=performance.now();entry.run({},2000);entrySamples.push((performance.now()-start)*1000);}
    rows.push({fixture:name,calls:iterations,fuel,p50Micros:median(values),
      stageP50Micros:Object.fromEntries(Object.entries(buckets).map(([k,v])=>[k,median(v)])),
      realmEntryEnvelopeP50Micros:median(entrySamples),fuelCallsPerInvocation:calls/iterations,
      fuelBookkeepingEstimatedMicros:calls/iterations*calibration.microsPerCall});
  }
  const report={schema:"doctrine-stage-profile/1",ref:ref||"working-tree",policy:D.VERSION,iterations,rows,fuelCalibration:calibration,
    scope:"Boundary-clock self time; lazy projection time is charged to view even when accessed during execution. Per-stage medians are not additive; profiling clocks/counters are excluded from the separate unprofiled cost table."};
  fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,JSON.stringify(report,null,2)+"\n");
  return report;
}
if(require.main===module) {
  const args=process.argv.slice(2),options={};
  for(let i=0;i<args.length;i++){const key={"--out":"out","--ref":"ref","--iterations":"iterations"}[args[i]];
    if(!key)throw Error("Unknown profile option");options[key]=key==="iterations"?Number(args[++i]):args[++i];}
  console.log(JSON.stringify(run(options),null,2));
}
module.exports={run,profiled};
