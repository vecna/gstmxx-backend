#!/usr/bin/env node
"use strict";

/** Export collected Local Fuzzer beta submissions for offline analysis. */

const store = require("./fuzzerResultStore.js");
const paths = require("./paths.js");

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const format = arg("--format", "ndjson");
const rows = store.list(paths.FUZZER_RESULTS_DIR).map((record) => ({
  submissionId: record.id,
  receivedAt: record.createdAt,
  ...record.payload
}));

const csv = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;

if (format === "json") {
  process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
} else if (format === "ndjson") {
  for (const row of rows) process.stdout.write(`${JSON.stringify(row)}\n`);
} else if (format === "csv") {
  process.stdout.write("submission_id,received_at,subject_code,preset,recipe_id,cell_name,trials,complete,pruned,escape_rate,lost_rate,descriptor_escape,coverage,best_seed\n");
  for (const row of rows) {
    for (const recipe of row.recipes || []) {
      process.stdout.write([
        row.submissionId, row.receivedAt, row.subjectCode, row.preset,
        recipe.recipeId, recipe.cellName, recipe.trials, recipe.complete, recipe.pruned,
        recipe.aggregate && recipe.aggregate.escapeRate,
        recipe.aggregate && recipe.aggregate.lostRate,
        recipe.aggregate && recipe.aggregate.descriptorEscape,
        recipe.coverage,
        recipe.best && recipe.best.seed
      ].map(csv).join(",") + "\n");
    }
  }
} else {
  process.stderr.write("Usage: node export-fuzzer-results.js --format json|ndjson|csv\n");
  process.exitCode = 2;
}
