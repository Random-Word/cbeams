"use strict";
const { brief, cli: clientCli, parseDeadline, usage } = require("./system-ai-client.cjs");
const { debriefCLI } = require("./system-player-run.cjs");

async function cli(argv, runtime = {}) {
  const args = [...argv];
  if (args[0] === "debrief") {
    args.shift();
    const flags = {};
    while (args.length) {
      const flag = args.shift();
      if (["--brief", "--wait", "--timing"].includes(flag)) flags[flag.slice(2)] = true;
      else if (["--url", "--out", "--input", "--player", "--deadline", "--action"].includes(flag) && args.length) flags[flag.slice(2)] = args.shift();
      else throw new Error(`Unknown or incomplete flag ${flag}.\n${usage}`);
    }
    const result = await debriefCLI(flags);
    (runtime.output || console.log)(JSON.stringify(result, null, 2));
    return result;
  }
  return clientCli(argv, runtime);
}

if (require.main === module) cli(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ error: error instanceof SyntaxError ? "Invalid JSON input or API response." : error.message,
    ...(error.code ? { code: error.code } : {}) })); process.exitCode = 1;
});

module.exports = { brief, cli, parseDeadline };
