"use strict";
const { performance } = require("node:perf_hooks");
const Commands = require("./play-commands-core.js");
const Law = require("./spectral-law.js");
const Fleet = require("./fleet-intelligence.js"), Combat = require("./combat-model.js");
const { quoteText } = require("./json-snapshot.js");
let parser;
function loadParser() {
  if (parser) return parser;
  const filename = require.resolve("acorn"), acorn = require(filename);
  const hash = require("node:crypto").createHash("sha256")
    .update(require("node:fs").readFileSync(filename)).digest("hex");
  if (acorn.version !== "8.15.0" || hash !== "fdb08546776ec6228b03e8d02b40d4ab3255bae5f401adba7ff5dad927ac5c9c")
    throw Object.assign(new Error("Restore the pinned acorn 8.15.0 dependency before compiling/replaying doctrines."), { code: "CAPTAIN_DOCTRINE_DEPENDENCY" });
  return parser = acorn;
}

const VERSION = "js-fuel-v3", DEFAULT_FUEL = 2000, SECOND_FUEL = 20000, MAX_DEPTH = 64, BACKSTOP_MS = 25;
let wallDiagnosticsEnabled = false;
const cache = new Map(), installed = new WeakMap(), metrics = { enabled: false, calls: 0, micros: [], totalMicros: 0, integratedMicros: 0, reviews: 0 };
const viewSizes = new WeakMap();
const blocked = new Set(["constructor", "prototype", "__proto__", "caller", "callee", "arguments",
  "eval", "Function", "Date", "random", "globalThis", "global", "process", "require", "performance",
  "setTimeout", "setInterval", "queueMicrotask", "Promise", "Reflect", "Proxy", "WebAssembly", "Atomics"]);
const regexMethods = new Set(["match", "matchAll", "search"]);
const globals = new Set(["undefined", "Infinity", "NaN", "Math", "Object", "Array", "Number", "String", "Boolean"]);
const SQUADRON_FUEL = 4000, SQUADRON_SECOND_FUEL = 40000, squadronCache = new Map(), squadronInstalled = new WeakMap();
const squadronMethods = {
  Array: new Set(["at", "concat", "every", "filter", "find", "findIndex", "flat", "flatMap", "forEach", "includes",
    "indexOf", "join", "map", "pop", "push", "reduce", "reduceRight", "reverse", "shift", "slice", "some", "sort", "unshift"]),
  String: new Set(["at", "charAt", "endsWith", "includes", "indexOf", "lastIndexOf", "padEnd", "padStart", "repeat",
    "slice", "split", "startsWith", "substring", "toLowerCase", "toUpperCase", "trim"]),
};
const squadronStatics = {
  Object: new Set(["keys", "values", "entries", "hasOwn"]),
  Array: new Set(["isArray", "of"]),
  Number: new Set(["isFinite", "isInteger", "isSafeInteger", "isNaN", "parseFloat", "parseInt"]),
};
const squadronKeys = new Set(["toString", "valueOf", "toJSON", "length"]);
const scalar = v => v == null || !["function", "object", "symbol"].includes(typeof v);
function squadronScalar(v) {
  if (!scalar(v)) throw error("SQUADRON_BLOCK_EXCEPTION", "Use scalar values in numeric and string operations.");
  return v;
}
const recovery = "Edit this named doctrine with set_captain_orders (or revise_watch_orders), validate_draft, then seal; simplify loops/filter contacts or narrow the delegated writes. Standing orders were retained.";
const error = (code, message, field = "source") => Object.assign(new Error(message),
  { code, field, recovery });
const plain = v => v && typeof v === "object" && !Array.isArray(v);
const children = node => Object.values(node).flatMap(v => Array.isArray(v) ? v.filter(n => n?.type) : v?.type ? [v] : []);
function binding(node, names) {
  if (!node) return;
  if (node.type === "Identifier") names.add(node.name);
  else if (node.type === "Property") binding(node.value, names);
  else for (const child of children(node)) binding(child, names);
}
function instrument(source, squadron) {
  let ast;
  try { ast = loadParser().parse(`(${source}\n)`, { ecmaVersion: 2022 }); }
  catch (cause) { throw error("CAPTAIN_DOCTRINE_COMPILE", `JavaScript syntax: ${cause.message}`); }
  const root = ast.body[0]?.expression;
  if (ast.body.length !== 1 || !["ArrowFunctionExpression", "FunctionExpression"].includes(root?.type) ||
      root.async || root.generator || root.params.length !== 1 || root.params[0].type !== "Identifier")
    throw error("CAPTAIN_DOCTRINE_COMPILE", `Supply one synchronous function: ${squadron ? "(sq) => result" : "(s) => patch"}.`);
  const text = `(${source}\n)`, names = new Set(globals);
  const renderedNodes = squadron ? new WeakMap() : null;
  const collect = node => {
    if (/Function/.test(node.type)) { binding(node.id, names); node.params.forEach(p => binding(p, names)); }
    if (node.type === "VariableDeclarator") binding(node.id, names);
    if (node.type === "CatchClause") binding(node.param, names);
    children(node).forEach(collect);
  };
  collect(root);
  function render(node, parent, key) {
    if (["ThisExpression", "NewExpression", "ClassExpression", "ClassDeclaration", "ImportExpression",
      "AwaitExpression", "YieldExpression", "WithStatement", "TaggedTemplateExpression", "MetaProperty"].includes(node.type) ||
        node.async || node.generator || node.regex || typeof node.value === "bigint" || node.kind === "get" || node.kind === "set" ||
        node.type === "CallExpression" && node.optional)
      throw error("CAPTAIN_DOCTRINE_COMPILE", `${node.type} is not synchronous deterministic doctrine JavaScript.`);
    if (squadron && (node.type === "TryStatement" || node.type === "WithStatement" ||
        node.type === "Property" && node.computed && parent?.type === "ObjectPattern" ||
        node.type === "UnaryExpression" && node.operator === "delete" ||
        node.type === "AssignmentExpression" && !["Identifier", "MemberExpression"].includes(node.left.type) ||
        ["ForInStatement", "ForOfStatement"].includes(node.type) && !["Identifier", "VariableDeclaration"].includes(node.left.type)))
      throw error("CAPTAIN_DOCTRINE_COMPILE", `${node.type} is not available in a squadron block.`);
    if (node.type === "Identifier") {
      const property = parent?.type === "MemberExpression" && key === "property" && !parent.computed ||
        parent?.type === "Property" && key === "key" && !parent.computed && !parent.shorthand;
      if (node.name.startsWith("__") || blocked.has(node.name) || !property && !names.has(node.name))
        throw error("CAPTAIN_DOCTRINE_COMPILE", `Unavailable name: ${node.name}. Use only the input, local variables and deterministic JS.`);
    }
    if (node.type === "Literal" && blocked.has(node.value))
      throw error("CAPTAIN_DOCTRINE_COMPILE", `Unavailable property: ${node.value}.`);
    if (squadron && node.type === "MemberExpression" && node.object.type === "Identifier" &&
        Object.hasOwn(squadronStatics, node.object.name)) {
      const key = node.computed ? node.property.value : node.property.name;
      if (typeof key === "string" && !squadronStatics[node.object.name].has(key))
        throw error("CAPTAIN_DOCTRINE_COMPILE", `Unavailable method: ${node.object.name}.${key}.`);
    }
    const entries = [];
    for (const [k, value] of Object.entries(node)) {
      if (Array.isArray(value)) value.forEach(child => { if (child?.type) entries.push([child, k]); });
      else if (value?.type) entries.push([value, k]);
    }
    const renderChild = (child, owner, key) => {
      if (!renderedNodes) return render(child, owner, key);
      if (!renderedNodes.has(child)) renderedNodes.set(child, render(child, owner, key));
      return renderedNodes.get(child);
    };
    const rendered = new Map(entries.map(([n, k]) => [n, renderChild(n, node, k)]));
    if (/Function/.test(node.type)) {
      const body = rendered.get(node.body);
      rendered.set(node.body, `{__enter();try{${node.body.type === "BlockStatement" ? body.slice(1,-1) : `return (${body});`}}finally{__exit();}}`);
    }
    if (["ForStatement", "ForInStatement", "ForOfStatement", "WhileStatement", "DoWhileStatement"].includes(node.type)) {
      const body = rendered.get(node.body);
      rendered.set(node.body, node.body.type === "BlockStatement" ? `{__fuel();${body.slice(1)}` : `{__fuel();${body}}`);
    }
    let start = node.start, out = "";
    for (const [child] of entries.sort((a, b) => a[0].start - b[0].start)) {
      if (child.start < start) continue;
      out += text.slice(start, child.start) + rendered.get(child); start = child.end;
    }
    out += text.slice(start, node.end);
    if (node.type === "ArrowFunctionExpression")
      out = `(${node.params.map(p => rendered.get(p)).join(",")})=>${rendered.get(node.body)}`;
    const memberArgs = c => `${renderChild(c.object, c, "object")},${c.computed ?
      `__scalar(${renderChild(c.property, c, "property")})` : quoteText(c.property.name)}`;
    if (squadron && node.type === "Property" && node.computed)
      return `[__scalar(${rendered.get(node.key)})]:${rendered.get(node.value)}`;
    if (squadron && node.type === "MemberExpression")
      out = `__read(${memberArgs(node)},${!!node.optional})`;
    if (squadron && (node.type === "AssignmentExpression" || node.type === "UpdateExpression") &&
        (node.left ?? node.argument).type === "MemberExpression") {
      const args = memberArgs(node.left ?? node.argument);
      if (node.operator === "+=")
        return `((__o,__k)=>__slot(__o,__k).value=__add(__read(__o,__k),${rendered.get(node.right)}))(${args})`;
      const slot = `__slot(${args}).value`;
      if (node.type === "UpdateExpression" || !["=", "&&=", "||=", "??="].includes(node.operator))
        throw error("CAPTAIN_DOCTRINE_COMPILE", "Assign an expression to a local property instead of using a compound update.");
      return `(${slot}${node.operator}(${rendered.get(node.right)}))`;
    }
    if (node.type === "CallExpression") {
      if (node.callee.type === "MemberExpression") {
        const c = node.callee;
        out = `__method(${rendered.get(c.object) || renderChild(c.object, c, "object")},${c.computed ?
          renderChild(c.property, c, "property") : quoteText(c.property.name)},[${node.arguments.map(a => rendered.get(a)).join(",")}],${!!c.optional})`;
      } else out = `__call(${rendered.get(node.callee)},[${node.arguments.map(a => rendered.get(a)).join(",")}])`;
    }
    if (node.type === "BinaryExpression" && node.operator === "+")
      out = `__add(${rendered.get(node.left)},${rendered.get(node.right)})`;
    else if (squadron && node.type === "BinaryExpression" && !["===", "!==", "instanceof"].includes(node.operator))
      out = node.operator === "in" ? `(__scalar(${rendered.get(node.left)}) in (${rendered.get(node.right)}))` :
        `(__scalar(${rendered.get(node.left)}) ${node.operator} __scalar(${rendered.get(node.right)}))`;
    if (squadron && node.type === "UnaryExpression" && ["+", "-", "~"].includes(node.operator))
      out = `(${node.operator}__scalar(${rendered.get(node.argument)}))`;
    if (squadron && node.type === "UpdateExpression")
      return `(__scalar(${rendered.get(node.argument)}),${out})`;
    if (squadron && node.type === "AssignmentExpression" && !["=", "+=", "&&=", "||=", "??="].includes(node.operator))
      return `(__scalar(${rendered.get(node.left)}),(${rendered.get(node.left)}${node.operator}__scalar(${rendered.get(node.right)})))`;
    if (node.type === "AssignmentExpression" && node.operator === "+=") {
      if (node.left.type === "Identifier")
        out = `${rendered.get(node.left)}=__add(${rendered.get(node.left)},${rendered.get(node.right)})`;
      else {
        const c = node.left;
        out = `((__o,__k)=>__o[__k]=__add(__o[__k],${rendered.get(node.right)}))(${render(c.object,c,"object")},${
          c.computed ? render(c.property,c,"property") : quoteText(c.property.name)})`;
      }
      out = `(${out})`;
    }
    if (node.type === "TemplateLiteral")
      out = `__template([${node.quasis.map(q => quoteText(q.value.cooked)).join(",")}],[${node.expressions.map(e => rendered.get(e)).join(",")}])`;
    if (node.type === "SpreadElement") out = `...__spread(${rendered.get(node.argument)})`;
    return out;
  }
  return { code: render(root), names: [...names] };
}
function builtin(original) {
  const safe = (...args) => original(...args);
  Object.defineProperty(safe, "name", { value: original.name });
  for (const key of Object.getOwnPropertyNames(original)) {
    if (blocked.has(key) || key === "name" || key === "length") continue;
    const value = original[key];
    Object.defineProperty(safe, key, { value: typeof value === "function" ?
      Object.freeze((...args) => value(...args)) : value });
  }
  return Object.freeze(safe);
}
const safeGlobals = Object.freeze({ undefined, Infinity, NaN,
  Math: Object.freeze(Object.fromEntries(Object.getOwnPropertyNames(Math).filter(k => k !== "random")
    .map(k => [k, typeof Math[k] === "function" ? Object.freeze((...args) => Math[k](...args)) : Math[k]]))),
  Object: builtin(Object), Array: builtin(Array), Number: builtin(Number), String: builtin(String), Boolean: builtin(Boolean) });
function compile(source, squadron = false) {
  const maxSource = squadron ? 4096 : 8000, cacheForMode = squadron ? squadronCache : cache;
  if (typeof source !== "string" || !source.trim() || source.length > maxSource)
    throw error("CAPTAIN_DOCTRINE_COMPILE", `Use a function source string of 1–${maxSource} characters.`);
  if (cacheForMode.has(source)) return cacheForMode.get(source);
  const transformed = instrument(source, squadron);
  let remaining = 0, spent = 0, exceeded = false, depth = 0, checks = 0, deadline = 0;
  const wallGuard = () => {
    if (performance.now() > deadline) throw error("DOCTRINE_METERING_FAULT",
      "Non-authoritative doctrine wall backstop fired; reject this resolution and investigate metering before retrying.", "source");
  };
  const fuel = (amount = 1) => {
    if (!Number.isFinite(amount) || amount < 0) { exceeded = true; throw error("BUDGET_EXCEEDED", "Unbounded native operation.", "fuel"); }
    remaining -= amount; spent += amount;
    if (remaining < 0 || exceeded) {
      exceeded = true;
      throw error("BUDGET_EXCEEDED", `${squadron ? "Squadron block" : "Doctrine"} fuel budget exceeded.`, "fuel");
    }
    if (!squadron && wallDiagnosticsEnabled && (++checks & 127) === 0) wallGuard();
  };
  const call = (fn, args) => {
    fuel();
    if (squadron && [safeGlobals.Number, safeGlobals.String].includes(fn)) args.forEach(squadronScalar);
    if (fn.name === "Array" && args.length === 1 && typeof args[0] === "number") fuel(Math.max(0, args[0]));
    return fn(...args);
  };
  const keyOf = key => {
    if (typeof key !== "string" && typeof key !== "number" || blocked.has(key) || String(key).startsWith("__"))
      throw error("SQUADRON_BLOCK_EXCEPTION", "Use an ordinary property key.");
    return String(key);
  };
  const read = (object, key, optional) => {
    fuel();
    if (object == null && optional) return undefined;
    key = keyOf(key);
    if (object == null) throw error("SQUADRON_BLOCK_EXCEPTION", `Cannot read ${key} on a missing value.`);
    if (squadronKeys.has(key) && key !== "length" || typeof object === "function") return undefined;
    if (object === safeGlobals.Math && typeof object[key] !== "number") return undefined;
    return Object.hasOwn(object, key) ? object[key] : undefined;
  };
  const slot = (object, key) => {
    fuel();
    key = keyOf(key);
    if (!object || typeof object !== "object" || Object.isFrozen(object) || squadronKeys.has(key))
      throw error("SQUADRON_BLOCK_EXCEPTION", "Only local data can be changed.");
    if (Array.isArray(object) && /^\d+$/.test(key) && Number(key) >= object.length)
      fuel(Number(key) + 1 - object.length);
    return { get value() { return Object.hasOwn(object, key) ? object[key] : undefined; },
      set value(value) { Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true }); } };
  };
  const squadronMethod = (object, key) => {
    const builtin = Array.isArray(object) ? "Array" : typeof object === "string" ? "String" : null;
    if (builtin && squadronMethods[builtin].has(key) && !Object.hasOwn(object, key)) return object[key];
    if (object === safeGlobals.Math && Object.hasOwn(object, key)) return object[key];
    if (object === safeGlobals.Object && squadronStatics.Object.has(key) ||
        object === safeGlobals.Array && squadronStatics.Array.has(key) ||
        object === safeGlobals.Number && squadronStatics.Number.has(key))
      return object[key];
    return read(object, key);
  };
  const method = (object, key, args, optional) => {
    fuel();
    if (optional && object == null) return undefined;
    const fn = squadron ? squadronMethod(object, key = keyOf(key)) : null;
    if (squadron && typeof fn !== "function")
      throw error("SQUADRON_BLOCK_EXCEPTION", `Method ${key} is unavailable.`);
    if (blocked.has(key)) throw error("CAPTAIN_DOCTRINE_EXCEPTION", `Unavailable property ${key}.`);
    if (typeof object === "string" && regexMethods.has(key))
      throw error("CAPTAIN_DOCTRINE_EXCEPTION", "Regex string methods are unavailable; use includes or ordinary comparisons.");
    if (squadron && (typeof object === "string" || object === safeGlobals.Math || object === safeGlobals.Number ||
        Array.isArray(object) && ["at", "flat", "slice"].includes(key))) args.forEach(squadronScalar);
    if (squadron && object === safeGlobals.Object && key === "hasOwn") squadronScalar(args[1]);
    const size = typeof object === "string" || Array.isArray(object) ? object.length : viewSizes.get(object) ??
      (squadron ? typeof args[0] === "string" || Array.isArray(args[0]) ? args[0].length :
        plain(args[0]) ? Object.keys(args[0]).length : 0 :
        args[0]?.length ?? (plain(args[0]) ? Object.keys(args[0]).length : 0));
    fuel(Math.max(0, size));
    if (squadron && ["concat", "join", "split", "includes", "indexOf", "lastIndexOf"].includes(key)) {
      for (const arg of args) fuel(typeof arg === "string" || Array.isArray(arg) ? arg.length : 1);
      if (key === "join") {
        const separator = args[0] === undefined ? "," : args[0];
        if (typeof separator !== "string" || Array.prototype.some.call(object, v => !scalar(v)))
          throw error("SQUADRON_BLOCK_EXCEPTION", "Join only scalar values with a string separator.");
        fuel(object.length * separator.length);
        for (const value of object) if (typeof value === "string") fuel(value.length);
      }
    }
    if (Array.isArray(object) && key === "flat") {
      const out = [], stack = [{ items: object, at: 0, depth: args.length ? Math.max(0, Number(args[0]) || 0) : 1 }];
      while (stack.length) {
        fuel();
        const row = stack[stack.length-1], index = row.at++;
        if (index >= row.items.length) { stack.pop(); continue; }
        if (!Object.hasOwn(row.items,index)) continue;
        const value = row.items[index];
        if (Array.isArray(value) && row.depth > 0) stack.push({ items: value, at: 0, depth: row.depth-1 });
        else out.push(value);
      }
      return out;
    }
    if (["repeat", "padStart", "padEnd"].includes(key)) fuel(Math.max(0, Number(args[0]) || 0) * Math.max(1, size));
    const callbackIndex = key === "from" ? 1 :
      ["map", "filter", "forEach", "flatMap", "find", "findIndex", "some", "every", "reduce", "reduceRight", "sort"].includes(key) ? 0 : -1;
    if (callbackIndex >= 0 && typeof args[callbackIndex] === "function") {
      const callback = args[callbackIndex];
      if (squadron && Object.values(safeGlobals).includes(callback))
        throw error("SQUADRON_BLOCK_EXCEPTION", "Wrap built-ins in a local callback.");
      args[callbackIndex] = function (...values) {
        fuel();
        const value = callback.apply(this, values);
        if (key === "flatMap" && Array.isArray(value)) fuel(value.length);
        if (squadron && key === "sort") squadronScalar(value);
        return value;
      };
    }
    if (squadron && key === "sort" && args[0] === undefined && Array.isArray(object) &&
        Array.prototype.some.call(object, v => !scalar(v)))
      throw error("SQUADRON_BLOCK_EXCEPTION", "Supply a comparator when sorting objects.");
    return squadron ? fn.apply(object, args) : object[key](...args);
  };
  const enter = () => {
    fuel();
    if (++depth > MAX_DEPTH) {
      exceeded = true;
      throw error("BUDGET_EXCEEDED", `Function-depth budget exceeded (${MAX_DEPTH}).`, "functionDepth");
    }
  };
  const add = (a, b) => {
    if (squadron) { squadronScalar(a); squadronScalar(b); }
    if (typeof a === "string" || typeof b === "string") {
      a = String(a); b = String(b); fuel(a.length+b.length);
    }
    return a+b;
  };
  const template = (strings, values) => {
    let out = strings[0];
    for (let i=0;i<values.length;i++) out = add(add(out,String(squadron ? squadronScalar(values[i]) : values[i])),strings[i+1]);
    return out;
  };
  const spread = value => {
    fuel(value == null ? 0 : typeof value === "string" || Array.isArray(value) ? value.length : Object.keys(value).length);
    return value;
  };
  let program;
  try {
    // Shadow every admitted binding too: a name declared in another user scope
    // must not accidentally resolve to an ambient main-realm global.
    program = Object.freeze(Function(...transformed.names, "__fuel", "__enter", "__exit", "__method", "__call", "__add", "__template", "__spread", "__read", "__slot", "__scalar",
      `"use strict";return (${transformed.code});`)(...transformed.names.map(k => Object.hasOwn(safeGlobals,k) ? safeGlobals[k] : undefined), fuel,
        enter, () => { depth--; }, method, call, add, template, spread, read, slot, squadronScalar));
  } catch (cause) { throw error("CAPTAIN_DOCTRINE_COMPILE", `JavaScript compilation: ${cause.message}`); }
  const compiled = {
    run(view, budget) {
      remaining = budget; spent = 0; exceeded = false; depth = 0; checks = 0;
      if (!squadron && wallDiagnosticsEnabled) deadline = performance.now() + BACKSTOP_MS;
      const value = program(view);
      if (!squadron && wallDiagnosticsEnabled) wallGuard();
      if (exceeded) throw error("BUDGET_EXCEEDED", `${squadron ? "Squadron block" : "Doctrine"} fuel budget exceeded.`, "fuel");
      return { value: data(value, fuel, 0, squadron ? undefined : view.log, squadron), fuel: Math.min(spent, budget) };
    },
    charge: fuel,
    get spent() { return spent; },
  };
  cacheForMode.set(source, compiled);
  if (cacheForMode.size > 256) cacheForMode.delete(cacheForMode.keys().next().value);
  return compiled;
}
function data(value, fuel, depth = 0, log, squadron = false) {
  fuel();
  const outputCode = squadron ? "SQUADRON_BLOCK_OUTPUT" : "CAPTAIN_DOCTRINE_OUTPUT";
  if (squadron && value === undefined && depth) throw error("SQUADRON_BLOCK_OUTPUT", "Use finite JSON values, not undefined.", "result");
  if (value === undefined || value === null) return null;
  if (squadron && typeof value === "string") fuel(Math.ceil(value.length / 16));
  if (typeof value === "number" && Number.isFinite(value) || ["string", "boolean"].includes(typeof value)) return value;
  if (depth > 12 || typeof value !== "object")
    throw error(outputCode, "Return finite data, not functions or cyclic/deep objects.", squadron ? "result" : "patch");
  if (Array.isArray(value)) {
    if (squadron) fuel(value.length);
    return squadron ? Array.from(value, v => data(v, fuel, depth + 1, undefined, true)) : value.map(v => data(v, fuel, depth + 1));
  }
  if (squadron && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    throw error("SQUADRON_BLOCK_OUTPUT", "Return plain data objects.", "result");
  const out = {};
  for (const key of Object.keys(value)) {
    if (key === "log" && log) {
      const entry = value[key];
      if (plain(entry)) log(entry.message, entry.key);
      else log(entry);
      continue;
    }
    if (blocked.has(key)) throw error(outputCode, "Return ordinary data fields.", key);
    out[key] = data(value[key], fuel, depth + 1, undefined, squadron);
  }
  return out;
}
const freeze = Object.freeze;
function project(make) { return make(); }
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o?.[k] !== undefined).map(k => [k, o[k]]));
const unmetered = () => {};
function frozenData(value, charge = unmetered, memo) {
  charge();
  if (value === null || typeof value !== "object") return value;
  if (memo?.has(value)) return memo.get(value);
  const result = freeze(Array.isArray(value) ? value.map(v=>frozenData(v,charge,memo)) :
    Object.fromEntries(Object.entries(value).map(([k, v]) => [k, frozenData(v,charge,memo)])));
  memo?.set(value, result);
  return result;
}
function compileSquadronBlock(source) {
  return compile(source, true);
}
function runSquadronBlock(block, context, meter) {
  const second = Math.floor(context.time);
  if (meter.second !== second) { meter.second = second; meter.fuel = 0; }
  const budget = Math.min(SQUADRON_FUEL, SQUADRON_SECOND_FUEL - meter.fuel);
  let charged = false, compiled;
  try {
    if (budget <= 0) throw error("BUDGET_EXCEEDED", "Per-squadron simulated-second fuel cap exceeded.", "fuelPerSecond");
    const source = block.params.source, entry = squadronInstalled.get(block);
    compiled = entry?.source === source ? entry.compiled : compileSquadronBlock(source);
    if (entry?.source !== source) squadronInstalled.set(block, { source, compiled });
    const logs = [];
    const log = (message, key) => {
      compiled.charge(4);
      if (logs.length >= 2 || typeof message !== "string") return;
      message = message.slice(0, 160).trim();
      if (message) logs.push({ message, key: typeof key === "string" ? key.slice(0, 48).trim() : "" });
    };
    const point = p => {
      if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y))
        throw error("SQUADRON_BLOCK_EXCEPTION", "Geometry helpers require finite x and y coordinates.");
      return p;
    };
    const geometry = (a, b, fn) => { compiled.charge(4); return fn(point(a), point(b)); };
    const view = Object.freeze({ ...frozenData(context, unmetered, new WeakMap()),
      bearing: freeze((a, b) => geometry(a, b, (p, q) => Math.atan2(q.y - p.y, q.x - p.x))),
      distance: freeze((a, b) => geometry(a, b, (p, q) => Math.hypot(q.x - p.x, q.y - p.y))),
      offset: freeze((a, bearing, distance) => {
        compiled.charge(4);
        point(a);
        if (!Number.isFinite(bearing) || !Number.isFinite(distance))
          throw error("SQUADRON_BLOCK_EXCEPTION", "Offset requires a finite bearing and distance.");
        return freeze({ x: a.x + distance * Math.cos(bearing), y: a.y + distance * Math.sin(bearing),
          vx: a.vx ?? 0, vy: a.vy ?? 0, layer: a.layer ?? 0 });
      }),
      role: freeze(name => { compiled.charge(view.allMembers.length + 1); return freeze(view.allMembers.filter(m => m.role === name)); }),
      keep: freeze(() => { compiled.charge(); return freeze({ keep: true }); }),
      log: freeze(log),
    });
    charged = true;
    const { value } = compiled.run(view, budget);
    return { value, logs };
  } catch (cause) {
    const diagnostic = cause instanceof Error ? cause : null;
    return { error: { code: diagnostic?.code ?? "SQUADRON_BLOCK_EXCEPTION", field: diagnostic?.field ?? "source",
      message: String(diagnostic?.message ?? (typeof cause === "string" ? cause : "Squadron block threw an exception.")).slice(0, 240) } };
  } finally {
    if (charged) meter.fuel += Math.min(budget, compiled.spent);
  }
}
const viewReads = new WeakMap();
const ownSources = new WeakMap(), ownFacets = ["flight","flightProgress","captureTarget","extraction","cargoModules","incomingBeams","sensorHealth"];
const ownScalars = ["id","layer","x","y","vx","vy","mass","acceleration"];
const ownGetters = Object.fromEntries([...ownScalars,...ownFacets,"resources"].map(key=>[key,{enumerable:true,get() {
  const {source,values,charge,reads}=ownSources.get(this);
  reads["own."+key]=true;
  if (!Object.hasOwn(values,key)) values[key]=project(()=>{
    const value=key==="resources"?pick(source,["shieldBank"]):source[key];
    return value && typeof value==="object" ? frozenData(value,charge) : value;
  });
  return values[key];
}}]));
function ownProjection(own,charge,reads) {
  const view={};
  for (const key of [...ownScalars,...ownFacets]) if(key in own)Object.defineProperty(view,key,ownGetters[key]);
  Object.defineProperty(view,"resources",ownGetters.resources);
  ownSources.set(view,{source:own,values:Object.create(null),charge,reads});
  return freeze(view);
}
const contactStateScratch = Combat.trackScratch();
class ContactView {
  #source; #time; #evidence; #bands;
  has = ContactView.prototype.has;
  constructor(c, own, time) {
    this.#source = c; this.#time = time;
    const epoch = Fleet.observationEpoch(c), state = Fleet.playerContactState(c, time, contactStateScratch);
    const dt = time-state.epoch, ranged = c.kind !== "bearing" && c.layer === own.layer &&
      [state.x,state.y,state.epoch].every(Number.isFinite) && dt >= 0;
    const x = ranged ? state.x+(state.vx||0)*dt : null, y = ranged ? state.y+(state.vy||0)*dt : null;
    const dx = x-own.x, dy = y-own.y, vx = (state.vx||0)-(own.vx||0), vy = (state.vy||0)-(own.vy||0);
    this.id = c.id; this.kind = c.kind; this.layer = c.layer ?? null;
    this.age = Number.isFinite(epoch) ? Math.max(0,time-epoch) : null;
    this.ranged = ranged; this.range = ranged ? Math.hypot(dx,dy) : null;
    this.bearing = ranged ? Math.atan2(dy,dx) : c.bearing ?? c.angle ?? null;
    this.pose = ranged ? freeze({x,y,vx:state.vx??null,vy:state.vy??null}) : null;
    this.sigma = ranged ? state.positionSigma??null : c.bearingSigma??null;
    this.closing = ranged && this.range > 0 ? -(dx*vx+dy*vy)/this.range : null;
    this.tca = ranged && vx*vx+vy*vy > 0 ? Math.max(0,-(dx*vx+dy*vy)/(vx*vx+vy*vy)) : null;
    Object.defineProperty(this,"bands",contactBands);
    freeze(this);
  }
  #band(kind) {
    if (!Law.BANDS.includes(kind)) return undefined;
    return (this.#evidence ||= {})[kind] ||= project(() => {
      const evidence = Law.bandEvidence(this.#source.bands,kind,this.#time);
      evidence.age = evidence.epoch == null ? null : this.#time - evidence.epoch;
      return freeze(evidence);
    });
  }
  get bands() { return this.#bands ||= project(() => freeze(Object.fromEntries(Law.BANDS.map(b=>[b,this.#band(b)])))); }
  has(kind, confidence = .5) { return this.#band(kind)?.confidence >= confidence; }
}
const contactBands = { get: Object.getOwnPropertyDescriptor(ContactView.prototype,"bands").get, enumerable: true };
freeze(ContactView.prototype.has); freeze(ContactView.prototype);
function merge(...patches) {
  const out = {};
  for (const patch of patches.flat()) if (patch) {
    for (const [key, value] of Object.entries(patch)) {
      if (["systems", "moduleMissions"].includes(key)) {
        for (const [id, settings] of Object.entries(value || {}))
          (out[key] ||= {})[id] = settings === null ? null : { ...out[key][id], ...settings };
      } else out[key] = value;
    }
  }
  return out;
}
const estimateFields = ["epoch", "x", "y", "vx", "vy", "positionSigma"];
function patternEstimateStamp(contact) {
  const estimate = Combat.contactEstimateBase(contact);
  if (contact.kind !== "track" || !estimateFields.every(field => Number.isFinite(estimate[field]))) return null;
  const { _crossFix, _evidence } = Combat.contactEstimator(contact);
  return { ...pick(estimate, estimateFields),
    velocitySigma: estimate.velocitySigma ?? null,
    covariance: estimate.covariance?.map(row => Array.from(row)) ?? null,
    evidence: _crossFix?.evidence?.slice() ?? _evidence?.map(m => [m.sourceId, m.observationId]) ?? [] };
}
function matchesPatternEstimate(contact, stamp) {
  if (!stamp) return false;
  const estimate = Combat.contactEstimateBase(contact);
  if (estimateFields.some(key => !Number.isFinite(estimate[key]) || stamp[key] !== estimate[key]) ||
      stamp.velocitySigma !== (estimate.velocitySigma ?? null)) return false;
  const covariance = estimate.covariance;
  if (covariance ? !stamp.covariance || covariance.length !== stamp.covariance.length ||
    covariance.some((row, i) => row.length !== stamp.covariance[i].length ||
      row.some((value, j) => value !== stamp.covariance[i][j])) : stamp.covariance !== null) return false;
  const { _crossFix, _evidence } = Combat.contactEstimator(contact);
  const keys = _crossFix?.evidence;
  if (keys) return keys.length === stamp.evidence.length && keys.every((key, i) =>
    Array.isArray(key) ? key[0] === stamp.evidence[i]?.[0] && key[1] === stamp.evidence[i]?.[1] : key === stamp.evidence[i]);
  return (_evidence?.length ?? 0) === stamp.evidence.length &&
    (!_evidence || _evidence.every((m, i) => m.sourceId === stamp.evidence[i]?.[0] && m.observationId === stamp.evidence[i]?.[1]));
}
function buildView(packet, charge = unmetered, captureLog) {
  // The live caller supplies scoped getters, not a captain decision packet.
  const own = packet.own, time = packet.time, live = own.inventory || [];
  const reads = {}, read = key => { reads[key] = true; };
  let sensorIntents, ownView, contacts, modules, authority, bodies, sites, friendly, pattern;
  const moduleViews = new Map();
  const sensorPatch = edits => { read("settings"); return ({ systems: { sensor: { groups: live.filter(m => m.hp > 0 && m.type === "sensor").map(m => {
    const settings = { policy: "coverage", focusWidth: .7, ...Commands.moduleSettings(own, m), ...edits.get(m.id) };
    delete settings.groups;
    return { ...settings, id: `doctrine-${m.id}`, name: m.id, moduleIds: [m.id],
      focusWidth: Math.min(settings.focusWidth, settings.width ?? Math.PI) };
  }) } } }); };
  const moduleView = m => {
    if (moduleViews.has(m)) return moduleViews.get(m);
    let settings, resources;
    const aim = (target, options = {}) => {
      const heading = typeof target === "number" ? target : target?.bearing;
      if (!Number.isFinite(heading)) throw error("CAPTAIN_DOCTRINE_OUTPUT", "aim needs a delivered bearing or ranged contact.", `moduleMissions.${m.id}.heading`);
      return set({ mode: "fixed", heading, ...pick(options, m.type === "deceiver" ?
        ["width", "effect", "bearingOffset", "projectBands", "signalTargetId"] : ["width"]) });
    };
    const set = patch => {
      if (m.type !== "sensor") return { moduleMissions: { [m.id]: patch } };
      const fragment = sensorPatch(new Map([[m.id, patch]]));
      (sensorIntents ||= new WeakMap()).set(fragment, [m.id, patch]);
      return fragment;
    };
    const view = freeze({ id: m.id, type: m.type, hp: m.hp, operational: m.hp > 0,
      get settings() { read("settings"); return settings ||= project(() => frozenData(Commands.moduleSettings(own, m),charge)); },
      get resources() {
        read("resources");
        if (Number.isFinite(m.nextFire)) read("time");
        return resources ||= project(() => frozenData({...pick(m, ["shieldCharge", "shieldCooldownUntil", "driveHeat", "nextFire", "cargo"]),
          ...(Number.isFinite(m.nextFire) ? {nextFire:Math.max(time,m.nextFire)} : {})},charge));
      },
      aim, set });
    moduleViews.set(m, view);
    return view;
  };
  const view = {
    get time() { read("time"); return time; },
    get own() { read("own"); return ownView ||= project(() => ownProjection(own,charge,reads)); },
    get contacts() { return contacts ||= project(() => {
      read("contacts"); read("time");
      const visible=(packet.contacts||[]).filter(c=>c.kind!=="friendly"&&!(c.deliveredAt>time));
      charge(visible.length);
      return freeze(visible.map(c=>new ContactView(c,own,time)));
    }); },
    get inventory() { read("modules"); return modules ||= project(() => freeze(live.map(moduleView))); },
    get authority() { read("authority"); return authority ||= project(() => frozenData(packet.standingOrders?.authority || {},charge)); },
    get bodies() { read("bodies"); read("time"); return bodies ||= project(() => frozenData((packet.bodies || [])
      .map(b => pick(b, ["id", "name", "layer", "x", "y", "vx", "vy", "radius", "parentId"])),charge)); },
    get sites() { read("sites"); return sites ||= project(() => frozenData(packet.public?.publicRelicSites || [],charge)); },
    get friendly() { return friendly ||= project(() => { read("friendly"); read("time"); return frozenData((packet.intelligence?.friendly || []).filter(f => f.id !== own.id)
      .map(f => pick(f, ["id", "layer", "x", "y", "vx", "vy", "epoch"])),charge); }); },
    modules: type => { read("modules"); return live.filter(m => m.hp > 0 && (!type || m.type === type)).map(moduleView); },
    merge: (...patches) => {
      if (!sensorIntents) return merge(...patches);
      let out = {};
      const edits = new Map();
      for (const patch of patches.flat()) {
        const intent = patch && sensorIntents.get(patch);
        if (intent) { edits.set(intent[0], { ...edits.get(intent[0]), ...intent[1] }); out = merge(out, sensorPatch(edits)); }
        else out = merge(out, patch);
      }
      return out;
    }, hold: () => ({}),
    log(message, key) {
      charge(1 + (typeof message === "string" ? message.length : 0) + (typeof key === "string" ? key.length : 0));
      captureLog?.(message, key);
    },
    fire: targets => {
      const ids = targets.map(c => typeof c === "string" ? c : c.id);
      return ids.length ? { systems: { laser: { enabled: true, mode: "track", targetId: ids[0], targetIds: ids } } } : {};
    },
    escort: (friendly, offset = { x: 0, y: 0 }) => {
      read("friendly"); read("time");
      if (!(packet.intelligence?.friendly || []).some(f => f.id === friendly?.id && f.id !== own.id))
        throw error("CAPTAIN_DOCTRINE_OUTPUT", "escort needs a delivered allied hull.", "flight.shipId");
      return { flight: { mode: "station", shipId: friendly.id, offset: { x: offset.x, y: offset.y } } };
    },
    evade: (from, { seconds = 5, power = 1 } = {}) => {
      const bearing = typeof from === "number" ? from : from?.bearing;
      if (!Number.isFinite(bearing)) throw error("CAPTAIN_DOCTRINE_OUTPUT", "evade needs a delivered contact or bearing.", "flight.heading");
      return { flight: { mode: "burn", heading: Math.atan2(Math.sin(bearing + Math.PI), Math.cos(bearing + Math.PI)), power, duration: seconds } };
    },
  };
  if (packet.pattern) Object.defineProperty(view, "pattern", { enumerable: true, get() {
    read("pattern");
    return pattern ||= project(() => {
      charge();
      const { slot, outwardHeading, directive } = packet.pattern;
      if (directive?.conditions) {
        const received = packet.patternContact?.(directive.contactId);
        return freeze({ slot: slot ? frozenData(pick(slot, ["member", "forwardKm", "lateralKm"]), charge) : null,
          outwardHeading, directive: received ? freeze({ expiresAt: directive.expiresAt, deliveredAt: directive.deliveredAt,
            boundaryKm: directive.boundaryKm, observedAt: directive.observedAt,
            conditions: frozenData(directive.conditions, charge), contact: new ContactView(received, own, time) }) : null });
      }
      const scoped = directive && Number.isFinite(directive.expiresAt) && directive.expiresAt > time &&
        Number.isFinite(directive.deliveredAt) && directive.deliveredAt <= time ? directive : null;
      const received = scoped && (packet.contacts || []).find(c => {
        charge();
        return c.id === scoped.contactId && c.kind !== "friendly" && c.layer === own.layer &&
          c.retiredAt == null && !c.mergedInto && !c.supersededBy && (c.deliveredAt ?? Infinity) <= time &&
          Fleet.observationEpoch(c) <= time;
      });
      const observedAt = received && Fleet.observationEpoch(received);
      const observationId = received?.observationId ?? received?.measurement?.observationId ?? received?._measurement?.observationId;
      const currentSample = Number.isFinite(observedAt) && scoped.observedAt === observedAt &&
        observationId != null && scoped.observationId === observationId && received.kind === "track" &&
        matchesPatternEstimate(received, scoped.estimate);
      const previous = scoped?.previous;
      return freeze({ slot: slot ? frozenData(pick(slot, ["member", "forwardKm", "lateralKm"]), charge) : null,
        outwardHeading: Number.isFinite(outwardHeading) ? outwardHeading : null,
        directive: received ? freeze({ expiresAt: scoped.expiresAt, deliveredAt: scoped.deliveredAt,
          boundaryKm: currentSample && Number.isFinite(scoped.boundaryKm) ? scoped.boundaryKm : null,
          previous: currentSample && previous?.contactId === received.id && [previous.observedAt, previous.boundaryKm, previous.sigmaKm].every(Number.isFinite) &&
            previous.sigmaKm >= 0 ? frozenData({ ...pick(previous, ["boundaryKm", "observedAt", "sigmaKm"]),
              age: time - previous.observedAt }, charge) : null,
          contact: new ContactView(received, own, time), observedAt: currentSample ? observedAt : null }) : null });
    });
  } });
  freeze(view);
  viewSizes.set(view, live.length);
  viewReads.set(view, reads);
  return view;
}
function inputs(packet, reads) {
  const values = [], own = packet.own;
  // An admitted review advances time; explicit same-epoch switches bypass memoization.
  if (reads.time) return reads.pattern ? [packet.time, packet.pattern?.revision] : [packet.time];
  const append = value => {
    if (value === null || typeof value !== "object") {
      values.push(typeof value,typeof value === "number" && !Number.isFinite(value) ? String(value) : value ?? null); return;
    }
    const keys = Object.keys(value); values.push(keys.length);
    for (const key of keys) { values.push(key); append(value[key]); }
  };
  if (reads.time) values.push(packet.time);
  if (reads.own) {
    for (const key of [...ownScalars,...ownFacets]) {
      values.push(key in own);
      if (reads["own."+key]) append(own[key]);
    }
    if (reads["own.resources"]) append(own.shieldBank);
  }
  if (reads.modules || reads.settings || reads.resources) for (const m of own.inventory) {
    values.push(m.id,m.type,m.hp);
    if (reads.settings) append(Commands.moduleSettings(own,m));
    if (reads.resources) append(pick(m,["shieldCharge","shieldCooldownUntil","driveHeat","nextFire","cargo"]));
  }
  if (reads.sites) append(packet.public.publicRelicSites);
  if (reads.pattern) values.push(packet.pattern?.revision);
  return values;
}
function validate(program) {
  if (program.doctrines === undefined) {
    if (program.doctrine !== undefined || program.doctrineDwellSeconds !== undefined)
      throw error("CAPTAIN_DOCTRINE_COMPILE", "Name an installed doctrine from doctrines.", "doctrine");
    return;
  }
  if (!Array.isArray(program.doctrines) || !program.doctrines.length || program.doctrines.length > 8)
    throw error("CAPTAIN_DOCTRINE_COMPILE", "Use 1–8 named doctrines.", "doctrines");
  const ids = new Set();
  for (const [i, d] of program.doctrines.entries()) {
    const field = `doctrines[${i}]`;
    if (!plain(d) || Object.keys(d).some(k => !["id", "description", "source", "fuel"].includes(k)) ||
        typeof d.id !== "string" || !/^[a-z][a-z0-9_-]{0,47}$/.test(d.id) || ids.has(d.id))
      throw error("CAPTAIN_DOCTRINE_COMPILE", "Use distinct short lowercase doctrine IDs with source, optional description and optional fuel.", field);
    if (d.description !== undefined && (typeof d.description !== "string" ||
        d.description.length < 1 || d.description.length > 240))
      throw error("CAPTAIN_DOCTRINE_COMPILE", "Use a description of 1–240 characters.", field + ".description");
    if (d.fuel !== undefined && (!Number.isSafeInteger(d.fuel) || d.fuel < 50 || d.fuel > 10000))
      throw error("CAPTAIN_DOCTRINE_COMPILE", "fuel must be an integer from 50 to 10000 (default 2000).", field + ".fuel");
    try {
      if (installed.get(d)?.source !== d.source) installed.set(d, { source: d.source, compiled: compile(d.source) });
    }
    catch (e) { e.field = field + "." + (e.field || "source"); throw e; }
    ids.add(d.id);
  }
  if (!ids.has(program.doctrine)) throw error("CAPTAIN_DOCTRINE_COMPILE", "Choose an initial named doctrine.", "doctrine");
  if (program.doctrineDwellSeconds !== undefined && (!Number.isFinite(program.doctrineDwellSeconds) ||
      program.doctrineDwellSeconds < 5 || program.doctrineDwellSeconds > 600))
    throw error("CAPTAIN_DOCTRINE_COMPILE", "Use 5–600 seconds minimum switching dwell (default 30).", "doctrineDwellSeconds");
  for (const [i, option] of (program.watch?.options || []).entries()) if (option.doctrine !== undefined && !ids.has(option.doctrine))
    throw error("CAPTAIN_DOCTRINE_COMPILE", "Switch only to an installed named doctrine.", `watch.options[${i}].doctrine`);
}
function diagnostic(cause, packet, definition) {
  return { code: cause.code || "CAPTAIN_DOCTRINE_EXCEPTION", shipId: packet.own.id, programId: definition.id,
    budget: definition.fuel ?? DEFAULT_FUEL, perSimSecondBudget: SECOND_FUEL, functionDepthBudget: MAX_DEPTH, unit: VERSION,
    field: cause.field || cause.issues?.[0]?.path || "source",
    message: String(cause.issues?.[0]?.message || cause.message || "Doctrine exception").slice(0, 240), recovery };
}
function checkModules(patch, packet) {
  for (const [id] of Object.entries(patch.moduleMissions || {})) {
    const m = packet.own.inventory.find(m => m.id === id && m.hp > 0);
    if (!m) throw error("CAPTAIN_DOCTRINE_OUTPUT", "Use an operational owned module ID.", `moduleMissions.${id}`);
    if (m.type === "capture")
      throw error("CAPTAIN_DOCTRINE_OUTPUT", "Temporary capture-module assignments are not supported. Use standing module orders or a capture flight with authority.", `moduleMissions.${id}`);
    if (["shield", "laser", "sensor", "deceiver"].includes(m.type) &&
        !packet.standingOrders?.authority?.systems?.includes(m.type))
      throw error("CAPTAIN_AUTHORITY", `Request ${m.type} authority or remove this write.`, `moduleMissions.${id}`);
  }
}
function run(definition, packet, state, validatePatch) {
  const budget = definition.fuel ?? DEFAULT_FUEL, second = Math.floor(packet.time);
  const meter = state || {}, start = metrics.enabled ? process.hrtime.bigint() : null;
  if (meter.second !== second) { meter.second = second; meter.fuel = 0; }
  let compiled;
  try {
    if (meter.fuel + budget > SECOND_FUEL) throw error("BUDGET_EXCEEDED", "Per-hull simulated-second fuel cap exceeded.", "fuelPerSecond");
    const entry = installed.get(definition);
    compiled = entry?.source === definition.source ? entry.compiled : compile(definition.source);
    if (!entry || entry.source !== definition.source) installed.set(definition, { source: definition.source, compiled });
    let logs;
    const view = buildView(packet, compiled.charge, (message, key) => {
      if (logs?.length === 2 || typeof message !== "string") return;
      message = message.trim().slice(0, 160);
      if (!message) return;
      (logs ||= []).push({ key: (typeof key === "string" && key.trim().slice(0, 48)) || message, message });
    });
    const result = compiled.run(view, budget);
    const patch = result.value ?? {};
    if (!plain(patch) || Object.keys(patch).some(k => !["flight", "systems", "moduleMissions", "resetModuleMissions"].includes(k)))
      throw error("CAPTAIN_DOCTRINE_OUTPUT", "Return {flight?,systems?,moduleMissions?,resetModuleMissions?,log?} or s.hold().", "patch");
    if (validatePatch) validatePatch(patch);
    else checkModules(patch,packet);
    return { patch, fuel: result.fuel, reads: viewReads.get(view), logs: logs || [] };
  } catch (cause) {
    if (cause === null || typeof cause !== "object")
      cause = error("CAPTAIN_DOCTRINE_EXCEPTION", `Doctrine threw ${String(cause).slice(0,200)}.`);
    if (cause.code === "DOCTRINE_METERING_FAULT") {
      const fault = error("DOCTRINE_METERING_FAULT",
        "Non-authoritative doctrine wall backstop fired; reject this resolution and investigate metering before retrying.", "source");
      fault.diagnostic = diagnostic(fault, packet, definition);
      process.emitWarning("Doctrine wall backstop fired: " + definition.id, { code: fault.code });
      throw fault;
    }
    return { error: diagnostic(cause, packet, definition), fuel: Math.min(budget, compiled?.spent ?? 0), logs: [] };
  } finally {
    meter.fuel += Math.min(budget, compiled?.spent ?? 0);
    if (start !== null) {
      const us = Number(process.hrtime.bigint() - start) / 1000;
      metrics.calls++; metrics.totalMicros += us;
      if (metrics.micros.length < 65536) metrics.micros.push(us);
    }
  }
}
function timing(enabled) {
  if (enabled !== undefined) { metrics.enabled = enabled; metrics.calls = 0; metrics.micros = []; metrics.totalMicros = 0; metrics.integratedMicros = 0; metrics.reviews = 0; }
  const sorted = [...metrics.micros].sort((a, b) => a - b);
  return { calls: metrics.calls, totalMicros: metrics.totalMicros, integratedMicros: metrics.integratedMicros,
    integratedMicrosPerCall: metrics.calls ? metrics.integratedMicros/metrics.calls : null, reviews: metrics.reviews,
    wallDiagnosticsEnabled, sampleCount: sorted.length,
    p50: sorted[Math.max(0, Math.ceil(sorted.length * .5) - 1)] ?? null,
    p99: sorted[Math.max(0, Math.ceil(sorted.length * .99) - 1)] ?? null, unit: "microseconds" };
}
const beginTiming = () => metrics.enabled ? process.hrtime.bigint() : null;
function endTiming(start) {
  if (start !== null) { metrics.integratedMicros += Number(process.hrtime.bigint()-start)/1000; metrics.reviews++; }
}
const evaluationModes = new WeakMap();
function wallDiagnostics(enabled) {
  if (enabled !== undefined) wallDiagnosticsEnabled = !!enabled;
  return wallDiagnosticsEnabled;
}
function evaluationMode(world, mode) {
  if (mode !== undefined) {
    if (!["none","evaluate-only","active"].includes(mode)) throw Error("DOCTRINE_COST_MODE");
    evaluationModes.set(world,mode);
  }
  return evaluationModes.get(world) || "active";
}
module.exports = { VERSION, DEFAULT_FUEL, SECOND_FUEL, MAX_DEPTH, BACKSTOP_MS, compile, validate, buildView, patternEstimateStamp, inputs, checkModules, merge, run, timing, beginTiming, endTiming, evaluationMode, wallDiagnostics,
  compileSquadronBlock, runSquadronBlock };
