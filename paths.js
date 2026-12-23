"use strict";

/**
 * @module paths
 *
 * Single source of truth for on-disk locations. Both the durable state under
 * `data/` and the media under `storage/` are resolved here so the server,
 * routes, services and tests all agree.
 *
 * Backup guidance (see the env tutorial): back up everything under `data/`
 * (posts, uploads ledger, keys, followers, kv) and `storage/approved` +
 * `storage/thumbnails`. Do NOT back up `storage/incoming` — it is ephemeral
 * pre-moderation media.
 *
 * Face sets (`data/face-sets`, `storage/face-sets`) are pictures of the faces
 * of volunteers, given for one research purpose. They are never served to the
 * public and never committed. A backup of `storage/face-sets/approved` keeps a
 * face that its owner deleted until that backup expires: keep such backups
 * short-lived, or leave the folder out.
 */

const path = require("node:path");

/** Repository root (this file lives at the root). @type {string} */
const ROOT = __dirname;

/** Durable state directory (posts, uploads, keys, followers, kv). @type {string} */
const DATA_DIR = path.resolve(process.env.LAB_DATA_DIR || path.join(ROOT, "data"));

/** Published posts, one JSON file each. @type {string} */
const POST_DIR = path.join(DATA_DIR, "posts");

/** Moderation ledger, one JSON file per submission. @type {string} */
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");

/** Anonymous Local Fuzzer beta submissions, one JSON record per contribution. */
const FUZZER_RESULTS_DIR = path.join(DATA_DIR, "fuzzer-results");

/** Ledger of the face sets given for research, one JSON file per submission. */
const FACE_SETS_DIR = path.join(DATA_DIR, "face-sets");

/** Published Ghostyles: one `<id>.json` file each. */
const GHOSTYLES_DIR = path.join(DATA_DIR, "ghostyles");

/** Ghostyles sent from Ghostyle Showroom and Ghostyle Editor that wait for a review. */
const GHOSTYLE_SUBMISSIONS_DIR = path.join(DATA_DIR, "ghostyle-submissions");

/** Media root. @type {string} */
const STORAGE_DIR = path.resolve(process.env.GSTMXX_STORAGE_DIR || path.join(ROOT, "storage"));

/** Raw pre-moderation media (ephemeral). @type {string} */
const STORAGE_INCOMING_DIR = path.join(STORAGE_DIR, "incoming");

/** Published, normalized media. @type {string} */
const STORAGE_APPROVED_DIR = path.join(STORAGE_DIR, "approved");

/** Generated poster-frame thumbnails. @type {string} */
const STORAGE_THUMBNAILS_DIR = path.join(STORAGE_DIR, "thumbnails");

/**
 * Avatar and header images for the local actors. Content-addressed, immutable,
 * and served through `/api/actors/:handle/media/:file` so that no extra nginx
 * location is required. Back this up together with `data/`.
 * @type {string}
 */
const STORAGE_PROFILE_DIR = path.join(STORAGE_DIR, "profile");

/** Face pictures given for research. Private: no route serves these to the public. */
const STORAGE_FACE_SETS_DIR = path.join(STORAGE_DIR, "face-sets");

/** Face sets that wait for a review. Deleted after 30 days with no decision. */
const STORAGE_FACE_SETS_INCOMING_DIR = path.join(STORAGE_FACE_SETS_DIR, "incoming");

/** Face sets that a reviewer accepted. */
const STORAGE_FACE_SETS_APPROVED_DIR = path.join(STORAGE_FACE_SETS_DIR, "approved");

/** Copies of the accepted face sets, in the layout that the analysis reads. */
const STORAGE_FACE_SETS_EXPORTS_DIR = path.join(STORAGE_FACE_SETS_DIR, "exports");

/**
 * Research data that is public: only sets where `dataset.json` says
 * `"synthetic": true` are served, by `routes/research-data.js`.
 */
const STORAGE_RESEARCH_DIR = path.join(STORAGE_DIR, "research");

/**
 * Directories that must exist before the server serves a request.
 * @type {ReadonlyArray<string>}
 */
const RUNTIME_DIRS = Object.freeze([
  DATA_DIR,
  POST_DIR,
  UPLOADS_DIR,
  FUZZER_RESULTS_DIR,
  GHOSTYLES_DIR,
  GHOSTYLE_SUBMISSIONS_DIR,
  FACE_SETS_DIR,
  STORAGE_INCOMING_DIR,
  STORAGE_APPROVED_DIR,
  STORAGE_THUMBNAILS_DIR,
  STORAGE_PROFILE_DIR,
  STORAGE_FACE_SETS_INCOMING_DIR,
  STORAGE_FACE_SETS_APPROVED_DIR
]);

module.exports = {
  ROOT,
  DATA_DIR,
  POST_DIR,
  UPLOADS_DIR,
  FUZZER_RESULTS_DIR,
  GHOSTYLES_DIR,
  GHOSTYLE_SUBMISSIONS_DIR,
  FACE_SETS_DIR,
  STORAGE_FACE_SETS_DIR,
  STORAGE_FACE_SETS_INCOMING_DIR,
  STORAGE_FACE_SETS_APPROVED_DIR,
  STORAGE_FACE_SETS_EXPORTS_DIR,
  STORAGE_RESEARCH_DIR,
  STORAGE_DIR,
  STORAGE_INCOMING_DIR,
  STORAGE_APPROVED_DIR,
  STORAGE_THUMBNAILS_DIR,
  STORAGE_PROFILE_DIR,
  RUNTIME_DIRS,
  /** Convenience bag of the three media dirs. */
  mediaDirs: Object.freeze({
    incoming: STORAGE_INCOMING_DIR,
    approved: STORAGE_APPROVED_DIR,
    thumbnails: STORAGE_THUMBNAILS_DIR,
    profile: STORAGE_PROFILE_DIR
  })
};

