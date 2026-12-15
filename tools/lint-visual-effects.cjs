#!/usr/bin/env node
"use strict";
// Fail closed: no inline disables, and no guessing at values that could hide motion.
const fs = require("node:fs");
const path = require("node:path");
const { parse, generate, lexer, ident, toPlainObject, walk } = require("css-tree");

const ROOT = path.resolve(__dirname, "..");
const SCALE_ALLOWLIST = new Map([
  // The transmitting glyph compresses its waveform bars vertically. Only the bare SVG moves,
  // not the button, its border, or its focus outline.
  ["system.css:adjutant-signal", {
    selector: "#adjutantDock.is-transmitting #adjutantToggle svg",
    function: "scaley",
  }],
]);
const WHY = {
  scale: "WHY: Scale multiplies by the element's width and height, so wide buttons grow much farther sideways than vertically and border strokes stretch unevenly. Animate equal pixel inset, outline-offset, or box-shadow spread instead.",
  edges: "WHY: Expanding borders must grow by equal pixel offsets on all four sides. Use one pixel inset at each stop (or four equal offsets); use translate for positional motion.",
  motion: "WHY: Unguarded animations violate reduced-motion accessibility and break deterministic visual checks. Disable animation in @media (prefers-reduced-motion: reduce) with the matching selector or an applicable universal animation: none !important rule.",
  parse: "WHY: Unparsed CSS can hide distorted effects or motion overrides. Fix the syntax so the guard can inspect it.",
};
const nameOf = node => node.type === "String" ? node.value : ident.decode(node.name);
const keyword = name => ident.decode(name).toLowerCase().replace(/^-(?:webkit|moz|ms|o)-/, "");
const isBorder = p => /^(?:border|outline)(?:-|$)/.test(p) && !/^border-(?:radius|.*-radius|collapse|spacing)$/.test(p);
const isFrame = text => /(?:^|[^a-z])(?:ping|halo|ripple|beacon|ring|overlay)(?:$|[^a-z])/i.test(text.replace(/([a-z])([A-Z])/g, "$1-$2"));
const EDGES = ["top", "right", "bottom", "left"];
const isEdge = p => EDGES.includes(p) || p === "inset" || /^inset-(?:block|inline)(?:-|$)/.test(p);

function selectorInfo(node) {
  const text = generate(node), compound = [];
  for (const child of node.children) {
    if (child.type === "Combinator") compound.length = 0;
    else compound.push(child);
  }
  const pseudo = compound.find(n => n.type === "PseudoElementSelector" ||
    n.type === "PseudoClassSelector" && /^(?:before|after|first-line|first-letter)$/.test(keyword(n.name)));
  return {
    text,
    subject: compound.filter(n => n.type === "IdSelector" || n.type === "ClassSelector").map(n => `${n.type}:${nameOf(n)}`),
    tag: compound.find(n => n.type === "TypeSelector" && n.name !== "*")?.name,
    pseudo: pseudo && keyword(pseudo.name),
    frame: isFrame(text) || compound.some(n => typeof n.name === "string" && isFrame(nameOf(n))),
  };
}

function carriesBorder(selector, border) {
  if (selector.pseudo && selector.pseudo !== border.pseudo) return false;
  return selector.text === border.text ||
    selector.subject.some(id => border.subject.includes(id)) ||
    (!!selector.tag && selector.tag === border.tag && !border.subject.length);
}

function animationNames(decl, property) {
  const match = lexer.matchProperty(property, decl.value);
  const parts = decl.value.children || [];
  if (match.error || parts.some(n => n.type === "Identifier" && /^(?:inherit|revert|revert-layer)$/.test(keyword(n.name)))) return null;
  return parts.filter(n => match.isType(n, "keyframes-name")).map(nameOf);
}

function collect(css, file) {
  const findings = [], animations = [], borders = [], keyframes = [];
  function report(rule, at, message, why) {
    const { line = 1, column = 1 } = at?.loc?.start ?? at ?? {};
    findings.push({ file, line, column, rule, message: `${message} ${WHY[why]}` });
  }
  const parseError = error => report("css-parse", error, error.message, "parse");
  let ast;
  try { ast = toPlainObject(parse(css, { positions: true, filename: file, onParseError: parseError })); }
  catch (error) {
    if (error.name !== "SyntaxError") throw error;
    parseError(error);
  }
  function visit(block, conditions = [], layers = [], reduce = false, selector = null, nested = false) {
    for (const node of block?.children || []) {
      if (node.type === "Atrule") {
        const type = keyword(node.name);
        if (type === "keyframes") {
          const names = node.prelude?.children;
          if (names?.length === 1 && ["Identifier", "String"].includes(names[0].type)) {
            keyframes.push({ name: nameOf(names[0]), file, block: node.block, report });
          } else report("css-parse", node, "Cannot identify this keyframe animation.", "parse");
          continue;
        }
        const prelude = node.prelude ? generate(node.prelude) : "";
        if (type === "media" && /^\(prefers-reduced-motion:reduce\)$/i.test(prelude)) {
          visit(node.block, conditions, layers, true, selector, nested);
        } else if (type === "layer") {
          visit(node.block, conditions, [...layers, prelude || node.loc.start.offset], reduce, selector, nested);
        } else {
          visit(node.block, [...conditions, `${type}:${prelude}`], layers, reduce, selector, nested);
        }
      } else if (node.type === "Rule") {
        visit(node.block, conditions, layers, reduce, node.prelude, nested || selector !== null);
      } else if (node.type === "Declaration" && selector?.type === "SelectorList") {
        const property = keyword(node.property);
        if (isBorder(property) && !/^(?:none|0)$/i.test(generate(node.value))) {
          borders.push(...selector.children.map(selectorInfo));
        } else if (property === "animation" || property === "animation-name") {
          const names = animationNames(node, property);
          if (names === null || nested) {
            report("static-animation", node, "Use literal animation names and a flat selector so their targets and reduced-motion override can be verified.", "motion");
          } else {
            for (const s of selector.children) animations.push({ selector: selectorInfo(s), node, names, conditions, layers, reduce });
          }
        }
      }
    }
  }
  visit(ast);
  return { findings, animations, borders, keyframes, report };
}

function sameLayer(a, b) {
  return a.layers.length === b.layers.length && a.layers.every((layer, i) => layer === b.layers[i]);
}

function covers(guard, use) {
  if (!sameLayer(guard, use) || !guard.conditions.every(c => use.conditions.includes(c))) return false;
  if (use.node.important && !guard.node.important) return false;
  const { text, pseudo } = use.selector;
  const reset = guard.selector.text;
  if (reset === text) return (guard.node.important && !use.node.important) ||
    guard.node.loc.start.offset > use.node.loc.start.offset;
  return guard.node.important && !use.node.important && reset === (pseudo ? `*::${pseudo}` : "*");
}

const pixelOffset = n => n && (n.type === "Dimension" && keyword(n.unit) === "px" ||
  n.type === "Number" && Number(n.value) === 0) ? Number(n.value) : NaN;
const factor = n => n?.type === "Number" ? Number(n.value) :
  n?.type === "Percentage" ? Number(n.value) / 100 : NaN;

function scales(decl, property) {
  const result = [];
  function add(fn, args) {
    const [a, b] = args.map(factor);
    const [x, y] = fn === "scalex" ? [a, 1] : fn === "scaley" ? [1, a] : [a, args.length > 1 ? b : a];
    result.push({ fn, asymmetric: x !== y });
  }
  if (property === "scale" && generate(decl.value).toLowerCase() !== "none") {
    add("scale", decl.value.children || []);
  } else if (property === "transform") {
    walk(decl.value, {
      visit: "Function", enter(n) {
        const fn = keyword(n.name);
        if (/^scale(?:x|y|z|3d)?$/.test(fn)) add(fn, n.children.filter(n => n.type !== "Operator"));
        if (fn === "var" || fn === "env" || fn === "attr") result.push({ fn, asymmetric: true });
      },
    });
  }
  return result;
}

function lintKeyframes({ name, file, block, report }, uses, borders) {
  const allow = SCALE_ALLOWLIST.get(`${file}:${name}`);
  const frames = block?.children.filter(n => n.type === "Rule") || [];
  const carriesStroke = frames.some(f => f.block.children.some(n => n.type === "Declaration" && isBorder(keyword(n.property))));
  const framed = carriesStroke || isFrame(name) || uses.some(({ selector }) =>
    selector.frame || borders.some(border => carriesBorder(selector, border)));
  for (const frame of frames) {
    const offsets = [], edgeDecls = [];
    for (const decl of frame.block.children) {
      if (decl.type !== "Declaration" || decl.important) continue;
      const property = keyword(decl.property);
      for (const { fn, asymmetric } of scales(decl, property)) {
        if (!framed && (!asymmetric || allow?.function === fn && uses.length &&
          uses.every(use => use.selector.text === allow.selector))) continue;
        report(framed ? "framed-scale" : "asymmetric-scale", decl,
          `@keyframes ${name}: ${fn} cannot ${framed ? "scale a bordered or halo effect" : "prove equal scaling on both axes"}.`, "scale");
      }
      if (!isEdge(property)) continue;
      edgeDecls.push(decl);
      const values = (decl.value.children || []).map(pixelOffset);
      if (property === "inset") {
        const [top, right = top, bottom = top, left = right] = values;
        offsets.splice(0, 4, top, right, bottom, values.length <= 4 ? left : NaN);
      } else if (EDGES.includes(property)) {
        offsets[EDGES.indexOf(property)] = values.length === 1 ? values[0] : NaN;
      }
    }
    if (edgeDecls.length && (edgeDecls.some(d => /^inset-/.test(keyword(d.property))) ||
      !EDGES.every((_, i) => Number.isFinite(offsets[i]) && offsets[i] === offsets[0]))) {
      report("asymmetric-inset", edgeDecls[0], `@keyframes ${name} has unequal or unverifiable edge offsets.`, "edges");
    }
  }
}

function lintSheets(sheets) {
  const uses = new Map(), borders = sheets.flatMap(sheet => sheet.borders);
  for (const { animations, report } of sheets) {
    const guards = animations.filter(a => a.reduce && a.names.length === 0);
    const restarts = animations.filter(a => a.reduce && a.names.length);
    for (const use of animations) {
      if (use.names.length && !use.reduce && !guards.some(guard => covers(guard, use) &&
        restarts.every(restart => restart.selector.text !== use.selector.text || covers(guard, restart)))) {
        report("reduced-motion", use.node, `${use.selector.text} animates without an effective reduced-motion reset.`, "motion");
      }
      for (const name of use.names) {
        if (!uses.has(name)) uses.set(name, []);
        uses.get(name).push(use);
      }
    }
  }
  for (const sheet of sheets) {
    for (const keyframe of sheet.keyframes) lintKeyframes(keyframe, uses.get(keyframe.name) || [], borders);
  }
  return sheets.flatMap(sheet => sheet.findings);
}

function lintCssText(css, file = "<css>") {
  return lintSheets([collect(css, file)]);
}

function lintVisualEffects(rootDir = ROOT) {
  const files = fs.readdirSync(rootDir).filter(file => file.endsWith(".css")).sort();
  return { files, findings: lintSheets(files.map(file => collect(fs.readFileSync(path.join(rootDir, file), "utf8"), file))) };
}

if (require.main === module) {
  const { files, findings } = lintVisualEffects();
  for (const f of findings) console.error(`${f.file}:${f.line}:${f.column} [${f.rule}] ${f.message}`);
  console[findings.length ? "error" : "log"](
    `Visual-effect lint ${findings.length ? "failed" : "passed"}: ${findings.length} violation(s) across ${files.length} stylesheets.`);
  process.exitCode = findings.length ? 1 : 0;
}

module.exports = { lintCssText, lintVisualEffects };
