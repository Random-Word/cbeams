"use strict";
module.exports = function overlay() {
  addEventListener("DOMContentLoaded", () => {
    const root = document.createElement("div");
    root.id = "ux-harness-overlay"; root.dataset.uxHarness = ""; root.setAttribute("aria-hidden", "true");
    root.style.cssText = "position:fixed;inset:0;pointer-events:none!important;z-index:2147483647";
    const shadow = root.attachShadow({ mode: "open" });
    shadow.innerHTML = `<style>
      *{box-sizing:border-box;pointer-events:none!important}
      #caption{position:fixed;top:8px;left:50%;transform:translateX(-50%);max-width:70vw;padding:9px 16px;background:#07131eef;border:1px solid #56dbff;color:#e7faff;font:15px monospace;text-align:center}
      #cursor{position:fixed;left:0;top:0;width:18px;height:18px;border:2px solid #fff;border-radius:50%;transform:translate(-50%,-50%);box-shadow:0 0 0 2px #07131e;display:none}
      #keys{position:fixed;bottom:70px;left:50%;transform:translateX(-50%);padding:8px 18px;color:white;background:#17243bf2;border:1px solid #a7caff;font:18px monospace;opacity:0}
      .ripple{position:fixed;width:12px;height:12px;border:3px solid #ffdb65;border-radius:50%;animation:ripple .65s ease-out forwards}
      .trail{position:fixed;width:5px;height:5px;background:#ffdb65;border-radius:50%;animation:trail .8s forwards}
      @keyframes ripple{from{transform:translate(-50%,-50%) scale(1);opacity:1}to{transform:translate(-50%,-50%) scale(5);opacity:0}}
      @keyframes trail{to{opacity:0}}
    </style><div id="caption">Preparing scenario</div><div id="cursor"></div><div id="keys"></div>`;
    document.documentElement.append(root);
    // A z-index cannot outrank a modal's top layer. Keep instrumentation inside
    // the active dialog without participating in its layout or focus handling.
    new MutationObserver(records => {
      if (!records.some(r => r.target.tagName === "DIALOG")) return;
      const dialogs = [...document.querySelectorAll("dialog[open]")];
      (dialogs.at(-1) || document.documentElement).append(root);
    }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["open"] });
    const cursor = shadow.querySelector("#cursor"), keys = shadow.querySelector("#keys");
    let down = false, timer;
    function dot(kind, x, y) {
      const e = document.createElement("div"); e.className = kind;
      e.style.left = x + "px"; e.style.top = y + "px"; shadow.append(e);
      e.addEventListener("animationend", () => e.remove(), { once: true });
    }
    function move(e) {
      cursor.style.display = "block"; cursor.style.left = e.clientX + "px"; cursor.style.top = e.clientY + "px";
      if (down) dot("trail", e.clientX, e.clientY);
    }
    addEventListener("pointermove", move, true);
    addEventListener("pointerdown", e => { down = true; move(e); dot("ripple", e.clientX, e.clientY); }, true);
    addEventListener("pointerup", () => { down = false; }, true);
    addEventListener("pointercancel", () => { down = false; }, true);
    addEventListener("keydown", e => {
      keys.textContent = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Meta", e.key === " " ? "Space" : e.key].filter(Boolean).join(" + ");
      keys.style.opacity = "1"; clearTimeout(timer); timer = setTimeout(() => { keys.style.opacity = "0"; }, 1100);
    }, true);
    window.__uxCaption = text => { shadow.querySelector("#caption").textContent = text; };
    window.__uxHideKeys = () => { clearTimeout(timer); keys.style.opacity = "0"; };
    window.__uxGetCaption?.().then(window.__uxCaption).catch(() => {});
  });
};
