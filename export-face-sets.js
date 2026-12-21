#!/usr/bin/env node
"use strict";

/**
 * Copy the accepted face sets to one private folder for the false-positive
 * analysis.
 *
 *   npm run export:face-sets -- --name v0.2
 *
 * The folder is storage/face-sets/exports/<name>/, with a dataset.json in
 * format 2 (see tutorials/face-sets.md). The folder is private: do not copy
 * it to a public place and do not commit it. When an owner deletes a face
 * set, the server removes it from each export too.
 *
 * Run this with the same LAB_DATA_DIR and GSTMXX_STORAGE_DIR as the service.
 */

const store = require("./faceSetStore.js");
const paths = require("./paths.js");
const { exportFaceSets } = require("./services/faceSetExport.js");

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const name = arg("--name", null);
if (!name || process.argv.includes("--help")) {
  process.stderr.write("Usage: node export-face-sets.js --name <folder name, for example v0.2>\n");
  process.exitCode = name ? 0 : 2;
} else {
  try {
    const result = exportFaceSets({
      store,
      directory: paths.FACE_SETS_DIR,
      dirs: { approved: paths.STORAGE_FACE_SETS_APPROVED_DIR, exports: paths.STORAGE_FACE_SETS_EXPORTS_DIR },
      name
    });
    process.stdout.write(`export: ${result.identities} identities, ${result.frames} pictures -> ${result.folder}\n`);
    const counts = store.counts(paths.FACE_SETS_DIR);
    process.stdout.write(`ledger: ${counts.approved} approved, ${counts.pending} pending, ${counts.rejected} rejected, ${counts.expired} expired, ${counts.deleted} deleted\n`);
    process.stdout.write("next: in ghostmaxxing, node scripts-dev/false-positives.cjs measure --dataset <this folder>, then analyse.\n");
    process.stdout.write("      Only results.public.json can be published. See tutorials/face-sets.md.\n");
  } catch (error) {
    process.stderr.write(`export-face-sets: ${error.message}\n`);
    process.exitCode = 1;
  }
}
