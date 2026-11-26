"use strict";

const PUBLIC_CONSENT_VERSION = "2026-11-v2";
const ZONES = ["forehead", "eyes", "nose-cheeks", "mouth-chin"];
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const number = (value) => Number.isFinite(value) ? value : null;
const oneOf = (value, values) => values.includes(value) ? value : null;
const color = (value) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;

function recipeHash(value) {
  return typeof value === "string" ? value.match(/(?:^|-)([a-f0-9]{8})(-g\d{1,4})?$/i)?.slice(1).join("") || null : null;
}

function recipeParameters(input = {}) {
  const palette = input.palette || {};
  return {
    shape: oneOf(input.shape, ["line"]),
    count: number(input.count),
    lengthCm: number(input.lengthCm),
    widthCm: number(input.widthCm),
    opacity: number(input.opacity),
    palette: {
      pool: oneOf(palette.pool, ["xterm256"]),
      size: number(palette.size),
      contrast: oneOf(palette.contrast, ["luminance", "perceptual"]),
      quantile: number(palette.quantile),
      minPairDeltaE: number(palette.minPairDeltaE)
    },
    color: color(input.color),
    overlap: typeof input.overlap === "boolean" ? input.overlap : true,
    zones: Array.isArray(input.zones) ? ZONES.filter((zone) => input.zones.includes(zone)) : [],
    pairedSeeds: input.pairedSeeds === true
  };
}

function trialPlan(input = {}) {
  return {
    seed: number(input.seed),
    plannedTrials: number(input.plannedTrials),
    prune: typeof input.prune === "boolean" ? input.prune : null,
    pruneSubset: number(input.pruneSubset),
    pruneMargin: number(input.pruneMargin)
  };
}

/** Use a fixed projection for public records, including nested custom recipes. */
function publicPayload(normalized, input) {
  const release = /^(?:v)?\d{1,4}\.\d{1,4}\.\d{1,4}$/;
  const validRelease = (value) => release.test(value) ? value : null;
  const atlasPlan = input.method?.atlas || {};
  return {
    schemaVersion: normalized.schemaVersion,
    consentVersion: PUBLIC_CONSENT_VERSION,
    app: { name: normalized.app.name, version: validRelease(normalized.app.version) },
    runtime: {
      platform: oneOf(normalized.runtime.platform, ["linux", "darwin", "win32", "freebsd"]),
      arch: oneOf(normalized.runtime.arch, ["x64", "arm64", "ia32", "arm", "riscv64"]),
      node: validRelease(normalized.runtime.node),
      backend: oneOf(normalized.runtime.backend, ["swiftshader", "webgl"])
    },
    preset: oneOf(normalized.preset, ["quick", "standard", "deep", "custom"]),
    durationSeconds: normalized.durationSeconds,
    method: {
      geometryVersion: number(input.method?.geometryVersion),
      matchThreshold: number(input.method?.matchThreshold),
      atlas: Object.fromEntries(["sampleFps", "bin", "maxImprints", "candidates", "maxGap"].map((key) => [key, number(atlasPlan[key])])),
      anchorWindow: typeof atlasPlan.anchorWindow === "string" && /^\d{1,6}(?:\.\d{1,4})?-\d{1,6}(?:\.\d{1,4})?$/.test(atlasPlan.anchorWindow) ? atlasPlan.anchorWindow : null
    },
    atlas: normalized.atlas,
    attempts: normalized.attempts,
    recipes: normalized.recipes.map((recipe, index) => {
      const { cellName, ...metrics } = recipe;
      return {
        ...metrics,
        recipeId: recipeHash(recipe.recipeId),
        definition: recipeParameters(recipe.definition),
        plan: trialPlan(input.recipes[index]?.plan || {})
      };
    }),
    selectedGhostyles: normalized.selectedGhostyles.map((ghostyle) => ({
      ...ghostyle,
      recipeId: recipeHash(ghostyle.recipeId),
      palette: ghostyle.palette.map(color).filter(Boolean)
    }))
  };
}

function submissionSummary(record, annotations) {
  const { payload } = record;
  return {
    submissionId: record.id,
    receivedAt: record.createdAt,
    preset: payload.preset,
    attempts: payload.attempts,
    recipeCount: payload.recipes.length,
    researchCount: annotations.filter((entry) => entry.research).length,
    annotationCount: annotations.length
  };
}

function overview(records, getAnnotations, { limit, before }) {
  const total = { submissions: 0, recipes: 0, trials: 0, complete: 0, pruned: 0, linkedSubmissions: 0 };
  const rows = records.map((record) => {
    const row = submissionSummary(record, getAnnotations(record.id));
    total.submissions++;
    total.recipes += row.recipeCount;
    total.trials += row.attempts.total ?? 0;
    total.complete += row.attempts.complete ?? 0;
    total.pruned += row.attempts.pruned ?? 0;
    if (row.researchCount) total.linkedSubmissions++;
    return row;
  });
  const start = before ? rows.findIndex((row) => row.submissionId === before) + 1 : 0;
  if (before && start === 0) return null;
  const items = rows.slice(start, start + limit);
  return {
    total,
    items,
    nextBefore: start + limit < rows.length ? items.at(-1).submissionId : null
  };
}

module.exports = { PUBLIC_CONSENT_VERSION, UUID, publicPayload, submissionSummary, overview };
