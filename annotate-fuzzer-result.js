#!/usr/bin/env node
"use strict";

const { parseArgs } = require("node:util");
const store = require("./fuzzerResultStore.js");
const { FUZZER_RESULTS_DIR } = require("./paths.js");

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { title: { type: "string" }, url: { type: "string" }, note: { type: "string" } }
  });
  if (positionals.length !== 1) {
    throw new Error("Usage: npm run annotate:fuzzer-result -- <submission-id> [--title <title> --url <url>] [--note <text>]");
  }
  const annotation = store.annotate(FUZZER_RESULTS_DIR, positionals[0], values);
  process.stdout.write(`Published annotation ${annotation.id}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
