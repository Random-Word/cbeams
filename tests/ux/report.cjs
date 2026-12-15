"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const stamp = ms => (ms / 1000).toFixed(2) + "s";
const warningsHTML = step => (step.warnings || []).map(w => `<li class="${w.expected ? "passed" : "failed"}">${w.expected ? "EXPECTED" : "UNDECLARED"} ${escape(w.selector)}: ${escape(w.text)}</li>`).join("");
async function report(out, manifest, { manifestOnly = false } = {}) {
  await fs.writeFile(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  if (manifestOnly) return;
  await fs.writeFile(path.join(out, "index.html"), `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Relic Run UX review</title>
<style>
body{margin:24px auto;max-width:1200px;padding:0 20px;background:#090e15;color:#d4e2ed;font:15px/1.5 monospace}
h1,h2{font-weight:normal}section{border-top:1px solid #3a4857;margin:32px 0;padding-top:16px}
video{width:100%;max-height:75vh;background:#000}button{font:inherit;text-align:left;color:inherit;border:0;background:none;cursor:pointer;padding:8px}
button:hover,button:focus{background:#223041}.passed{color:#7ce7b2}.failed{color:#ff999e}.skipped{color:#b3af9b}
img{max-width:340px;width:100%;border:1px solid #3a4857}a{color:#91d9ff}.shots{display:flex;flex-wrap:wrap;gap:12px}
pre{white-space:pre-wrap;overflow-wrap:anywhere}small{color:#a4b3c4}
</style><h1>Relic Run · UX scenario review</h1>
<p>${escape(manifest.createdAt)} · ${escape(manifest.status)}</p>
${manifest.error ? `<pre class="failed">${escape(manifest.error)}</pre>` : ""}
<p>Click a step to seek its video. The caption, cursor, trails and key badges are test instrumentation, not game UI.
Setup is recorded before the numbered steps. All artifacts stay local; logs contain private test credentials.</p>
${manifest.scenarios.map((s, i) => `<section><h2>${escape(s.name)} <span class="${escape(s.status)}">${escape(s.status)}</span></h2>
<p>Task: ${escape(s.task)}<br>Decision: ${escape(s.decision)}</p>
${s.video ? `<video id="v${i}" controls preload="metadata" src="${escape(s.video)}"></video>` : ""}
${s.setupError ? `<pre class="failed">Setup: ${escape(s.setupError)}</pre>` : ""}
${s.setupScreenshot ? `<a href="${escape(s.setupScreenshot)}"><img src="${escape(s.setupScreenshot)}" alt="Setup failure"></a>` : ""}
<ol>${s.steps.map(st => `<li class="${escape(st.status)}"><button data-video="v${i}" data-time="${st.startMs / 1000}">
${stamp(st.startMs)}–${stamp(st.endMs)} · ${escape(st.caption)} · ${escape(st.status)}</button>
${st.error ? `<pre>${escape(st.error)}</pre>` : ""}
${st.warnings?.length ? `<ul aria-label="Player-visible warnings">${warningsHTML(st)}</ul>` : ""}
${st.notices?.length ? `<details><summary>All player-visible notices (${st.notices.length})</summary><pre>${escape(JSON.stringify(st.notices, null, 2))}</pre></details>` : ""}
${st.planDiagnostics ? `<details><summary>Own plan diagnostics</summary><pre>${escape(JSON.stringify(st.planDiagnostics, null, 2))}</pre></details>` : ""}
<div class="shots">${(st.screenshots || []).map(f => `<a href="${escape(f)}"><img loading="lazy" src="${escape(f)}" alt="${escape(st.caption)}"></a>`).join("")}</div></li>`).join("")}</ol>
<details><summary>Console errors / page errors (${s.errors.length})</summary><pre>${escape(JSON.stringify(s.errors, null, 2))}</pre></details></section>`).join("")}
<script>document.addEventListener("click",e=>{const b=e.target.closest("[data-video]");if(!b)return;const v=document.getElementById(b.dataset.video);if(v){v.currentTime=Number(b.dataset.time);v.focus();}});</script></html>`);
  await fs.writeFile(path.join(out, "ai-review.md"), `# Relic Run UX review\n\n${manifest.createdAt}\n\nThe visible harness overlay is not game UI. Timestamps are video offsets in seconds.\n\n` +
    manifest.scenarios.map(s => `## ${s.name} — ${s.status}\n\nTask: ${s.task}\n\nDecision: ${s.decision}\n\nVideo: ${s.video || "unavailable"}\n\n` +
      (s.setupError ? `Setup error: ${s.setupError}\n\nScreenshot: ${s.setupScreenshot || "unavailable"}\n\n` : "") +
      s.steps.map(st => `- ${stamp(st.startMs)}–${stamp(st.endMs)} **${st.status}** ${st.caption}${st.error ? `\n  Error: ${st.error}` : ""}\n` +
        (st.warnings || []).map(w => `  ${w.expected ? "EXPECTED" : "UNDECLARED"} warning ${w.selector}: ${w.text}\n`).join("") +
        (st.notices || []).filter(n => n.severity === "status").map(n => `  Status ${n.selector}: ${n.text}\n`).join("") +
        (st.missingWarnings || []).map(w => `  Missing expected warning: ${w}\n`).join("") +
        (st.planDiagnostics ? `  Own plan diagnostics: ${JSON.stringify(st.planDiagnostics)}\n` : "") +
        (st.screenshots || []).map(f => `  Screenshot: ${f}\n`).join("")).join("") +
      `\nConsole/page errors: ${JSON.stringify(s.errors)}\n`).join("\n"));
}
module.exports = { report };
