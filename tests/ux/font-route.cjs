"use strict";
const fs = require("node:fs/promises");
const { fontFile } = require("../../font-assets.cjs");
module.exports = async function fontRoute(route) {
  const file = fontFile(new URL(route.request().url()).pathname);
  if (!file) return false;
  await route.fulfill({ contentType: "font/woff2", body: await fs.readFile(file) });
  return true;
};
