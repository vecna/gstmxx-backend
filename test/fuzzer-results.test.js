"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const store = require("../fuzzerResultStore.js");
const { normalizeSubmission, CONSENT_VERSION } = require("../routes/fuzzer-results.js");

function payload() {
  return {
    schemaVersion: "1",
    consentVersion: CONSENT_VERSION,
    app: { version: "1.1.0" },
    runtime: { platform: "linux", arch: "arm64", node: "v22", backend: "swiftshader" },
    subjectCode: "A",
    feedback: "The local boundary was clear.",
    preset: "quick",
    durationSeconds: 123,
    atlas: { imprints: 14, yaw: [-20, 17], pitch: [-25, 9], unrecognisedBins: 2 },
    attempts: { total: 30, complete: 24, pruned: 6 },
    recipes: [{
      recipeId: "custom-123",
      cellName: "custom",
      definition: { name: "custom", shape: "line", count: 3 },
      trials: 30,
      complete: 24,
      pruned: 6,
      aggregate: { escapeRate: 0.4, lostRate: 0.2, descriptorEscape: 0.2 },
      coverage: 0.17,
      best: { seed: 42, scores: { escapeRate: 0.8 }, coverage: 0.2 }
    }],
    selectedGhostyles: [{
      recipeId: "custom-123",
      seed: 42,
      scores: { escapeRate: 0.8 },
      coverage: 0.2,
      palette: ["#000000"]
    }]
  };
}

test("normalization keeps the public statistics and drops private fields and Ghostyle source", () => {
  const input = payload();
  input.video = "face.mp4";
  input.atlas.skinLab = [1, 2, 3];
  input.atlas.descriptors = [[1, 2]];
  input.selectedGhostyles[0].source = "{\"format\":\"ghostyle/1\"}";
  const normalized = normalizeSubmission(input);
  assert.equal(normalized.consentVersion, "2026-11-v2");
  assert.equal(normalized.atlas.imprints, 14);
  assert.equal(normalized.selectedGhostyles[0].seed, 42);
  assert.equal("source" in normalized.selectedGhostyles[0], false);
  assert.equal("subjectCode" in normalized, false);
  assert.equal("video" in normalized, false);
  assert.equal("skinLab" in normalized.atlas, false);
  assert.equal("descriptors" in normalized.atlas, false);
});

test("normalization requires explicit current consent and refuses the legacy package", () => {
  for (const version of ["old", "2026-11-v1"]) {
    const input = payload();
    input.consentVersion = version;
    assert.throws(() => normalizeSubmission(input), /consentVersion/);
  }
});

test("store creates, lists and irreversibly clears a deleted payload", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gstmxx-fuzzer-results-"));
  try {
    const created = store.create(directory, normalizeSubmission(payload()), { now: "2026-11-02T12:00:00Z" });
    assert.equal(store.verifyDeleteToken(created, created.deleteToken), true);
    assert.equal(store.list(directory).length, 1);
    store.markDeleted(directory, created.id, { now: "2026-11-02T13:00:00Z" });
    assert.equal(store.list(directory).length, 0);
    const deleted = store.read(directory, created.id);
    assert.equal(deleted.status, "deleted");
    assert.equal(deleted.payload, null);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
