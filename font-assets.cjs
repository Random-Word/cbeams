"use strict";
const path = require("node:path");

// Binary, versioned presentation assets stay outside the UTF-8 simulation build.
const FONTS = Object.freeze([
  "ibm-plex-6.4.1-sans-condensed-400.woff2",
  "ibm-plex-6.4.1-sans-condensed-500.woff2",
  "ibm-plex-6.4.1-sans-condensed-600.woff2",
  "ibm-plex-6.4.1-mono-400.woff2",
  "ibm-plex-6.4.1-mono-500.woff2",
]);
function fontFile(pathname, root = __dirname) {
  const name = pathname.slice("/fonts/".length);
  return pathname.startsWith("/fonts/") && FONTS.includes(name) ? path.join(root, "fonts", name) : null;
}
module.exports = { FONTS, fontFile };
