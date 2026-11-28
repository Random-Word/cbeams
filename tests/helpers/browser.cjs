"use strict";

function launchOptions(extra = {}) {
  return {
    ...extra,
    ...(process.env.CBEAMS_TEST_BROWSER_CHANNEL ? { channel: process.env.CBEAMS_TEST_BROWSER_CHANNEL } : {}),
  };
}

function launch(playwright, extra = {}) {
  return playwright.chromium.launch(launchOptions(extra));
}

function launchPersistentContext(playwright, userDataDir, extra = {}) {
  return playwright.chromium.launchPersistentContext(userDataDir, launchOptions(extra));
}

module.exports = { launchOptions, launch, launchPersistentContext };
