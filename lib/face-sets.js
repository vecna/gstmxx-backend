"use strict";

/**
 * @module lib/face-sets
 *
 * Rules of a face set: the pictures of one face for the research on false
 * positives. Pure functions, no file and no network.
 *
 * A face set has one of two sources. "volunteer": a person gives pictures of
 * their own face with the Ghostyle Fuzzer and accepts the consent text.
 * "film": the Ghostmaxxing research browser extension sends pictures of one
 * actor from a film, with the name of the actor and the title of the film.
 *
 * A face set is biometric data. The consent has one purpose, the research,
 * and the server keeps nothing that the purpose does not need: the manifest
 * goes through a fixed projection, and each picture loses its metadata.
 */

const CONSENT_VERSION = "faces-2026-12-v1";
const APP_NAME = "ghostmaxxing-localfuzzer";
const EXTENSION_APP_NAME = "ghostmaxxing-research-extension";
const SOURCE_VOLUNTEER = "volunteer";
const SOURCE_FILM = "film";
/** Characters of the name of the actor and of the title of the film, at most. */
const LABEL_MAX = 80;
const RESEARCH_PATH = "/research-false-positives.html";

/** A submission has the frontal picture and up to eight head poses. */
const MAX_FRAMES = 9;
const MIN_FRAMES = 1;
const MAX_FRAME_BYTES = 400 * 1024;
const MIN_SIDE = 160;
const MAX_SIDE = 1024;
/** Days that a face set can wait for a review before the server deletes it. */
const PENDING_DAYS = 30;

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const FRAME_FILE = /^frame-\d{2}\.jpg$/;
const RELEASE = /^(?:v)?\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/**
 * The text that the volunteer accepts. The fuzzer shows these sentences with
 * the link to the research page. A change of meaning needs a new version.
 * @type {ReadonlyArray<string>}
 */
const CONSENT_TEXT = Object.freeze([
  "I send up to 9 pictures of my face to the Ghostmaxxing research on false positives.",
  "The research measures the distance between the faces of different persons for a face-recognition model, and what a Ghostyle changes. This is the only use of my pictures.",
  "I am 18 or older and this is my face.",
  "The package has the pictures and the head angle of each picture. It has no video and no name.",
  "If I select it, the package also has the public ID of the results that I published. Then the research can connect a Ghostyle result with my face.",
  "The server deletes a picture where it finds no face, before it saves the package.",
  "Ghostmaxxing keeps the pictures on its server and does not publish them. The research publishes numbers only.",
  "The developer of the research looks at the pictures to accept or reject them. This does not happen at a fixed time. If the pictures are not accepted in 30 days, the server deletes them.",
  "I can delete my pictures at any time with the delete token."
]);

const finite = (value) => (Number.isFinite(value) ? value : null);
const angle = (value, limit) => (Number.isFinite(value) && Math.abs(value) <= limit ? Math.round(value * 100) / 100 : null);

/**
 * One line of a label: no control characters, single spaces, a length limit.
 * The reviewer reads it to check the pictures and to find two face sets of
 * the same actor. Two sets of one person must not be two identities.
 *
 * @param {*} value
 * @param {string} name - "actor" or "title", for the error message.
 * @returns {string}
 */
function labelText(value, name) {
  if (typeof value !== "string") throw new Error(`label.${name} is necessary for a face set from a film`);
  // eslint-disable-next-line no-control-regex
  const text = value.normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) throw new Error(`label.${name} is necessary for a face set from a film`);
  if (text.length > LABEL_MAX) throw new Error(`label.${name} has ${LABEL_MAX} characters at most`);
  return text;
}

/**
 * Keep the allowed fields of a manifest and refuse the rest.
 *
 * @param {*} input - The parsed `manifest` field of the submission.
 * @returns {Object} The manifest that the server stores.
 * @throws {Error} With a message for the volunteer when a rule is broken.
 */
function normalizeManifest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("manifest must be a JSON object");
  if (input.schemaVersion !== "1") throw new Error("schemaVersion must be 1");
  if (input.source !== undefined && input.source !== SOURCE_VOLUNTEER && input.source !== SOURCE_FILM) throw new Error("Unsupported source");
  const film = input.source === SOURCE_FILM;
  if (!film) {
    if (input.consentVersion !== CONSENT_VERSION) throw new Error("Unsupported consentVersion");
    if (input.consent !== true) throw new Error("Explicit consent is required");
  }
  const rawLabel = input.label && typeof input.label === "object" && !Array.isArray(input.label) ? input.label : {};
  const label = film ? { actor: labelText(rawLabel.actor, "actor"), title: labelText(rawLabel.title, "title") } : null;
  const frames = Array.isArray(input.frames) ? input.frames : [];
  if (frames.length < MIN_FRAMES || frames.length > MAX_FRAMES) {
    throw new Error(`frames must contain ${MIN_FRAMES}-${MAX_FRAMES} entries`);
  }
  const seen = new Set();
  const normalizedFrames = frames.map((frame) => {
    const item = frame && typeof frame === "object" ? frame : {};
    if (typeof item.file !== "string" || !FRAME_FILE.test(item.file)) throw new Error("frame file names must look like frame-00.jpg");
    if (seen.has(item.file)) throw new Error(`frame ${item.file} is listed twice`);
    seen.add(item.file);
    const yaw = angle(item.yaw, 90);
    const pitch = angle(item.pitch, 90);
    if (yaw === null || pitch === null) throw new Error(`frame ${item.file} needs yaw and pitch in degrees`);
    return { file: item.file, yaw, pitch, roll: angle(item.roll, 180), anchor: item.anchor === true };
  });
  if (normalizedFrames.filter((frame) => frame.anchor).length !== 1) {
    throw new Error("exactly one frame must be the anchor, the frontal picture");
  }
  const app = input.app && typeof input.app === "object" ? input.app : {};
  const method = input.method && typeof input.method === "object" ? input.method : {};
  const atlas = method.atlas && typeof method.atlas === "object" ? method.atlas : {};
  let linkedResultId = null;
  if (!film && input.fuzzerResultId !== undefined && input.fuzzerResultId !== null) {
    if (typeof input.fuzzerResultId !== "string" || !UUID.test(input.fuzzerResultId)) throw new Error("fuzzerResultId must be a public submission ID");
    linkedResultId = input.fuzzerResultId.toLowerCase();
  }
  return {
    schemaVersion: "1",
    source: film ? SOURCE_FILM : SOURCE_VOLUNTEER,
    consentVersion: film ? null : CONSENT_VERSION,
    app: { name: film ? EXTENSION_APP_NAME : APP_NAME, version: typeof app.version === "string" && RELEASE.test(app.version) ? app.version : null },
    method: {
      geometryVersion: finite(method.geometryVersion),
      atlas: { sampleFps: finite(atlas.sampleFps), bin: finite(atlas.bin) }
    },
    linkedResultId,
    label,
    frames: normalizedFrames
  };
}

/**
 * Read one JPEG picture and remove its metadata.
 *
 * The segments before the image data are copied one by one. EXIF, XMP, ICC
 * profiles, comments and every other application segment are left out, so a
 * picture cannot carry a place, a date or a device name. JFIF (APP0) and the
 * Adobe colour marker (APP14) stay, because a decoder needs them. Bytes after
 * the end marker are cut.
 *
 * @param {Buffer} buffer
 * @returns {{width:number, height:number, clean:Buffer, removed:number}}
 * @throws {Error} When the buffer is not a complete JPEG picture.
 */
function inspectJpeg(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    throw new Error("not a JPEG picture");
  }
  const kept = [buffer.subarray(0, 2)];
  let width = null;
  let height = null;
  let removed = 0;
  let offset = 2;
  for (;;) {
    if (offset + 4 > buffer.length || buffer[offset] !== 0xff) throw new Error("damaged JPEG picture");
    let marker = buffer[offset + 1];
    // Fill bytes before a marker are legal.
    while (marker === 0xff && offset + 2 < buffer.length) {
      offset += 1;
      marker = buffer[offset + 1];
    }
    if (marker === 0xd9 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0x00) {
      throw new Error("damaged JPEG picture");
    }
    const length = buffer.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > buffer.length) throw new Error("damaged JPEG picture");
    if (marker === 0xda) break; // start of scan: the image data follows
    const isFrameHeader = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrameHeader) {
      if (length < 7) throw new Error("damaged JPEG picture");
      height = buffer.readUInt16BE(offset + 5);
      width = buffer.readUInt16BE(offset + 7);
    }
    const isMetadata = (marker >= 0xe1 && marker <= 0xed) || marker === 0xef || marker === 0xfe;
    if (isMetadata) removed += 1;
    else kept.push(buffer.subarray(offset, end));
    offset = end;
  }
  if (!width || !height) throw new Error("JPEG picture with no size");
  const last = buffer.lastIndexOf(Buffer.from([0xff, 0xd9]));
  if (last < offset) throw new Error("JPEG picture with no end marker");
  kept.push(buffer.subarray(offset, last + 2));
  return { width, height, clean: Buffer.concat(kept), removed };
}

/**
 * Check the size rules of one picture.
 * @param {{width:number, height:number}} picture
 * @returns {?string} The broken rule, or null.
 */
function sizeProblem(picture) {
  if (picture.width < MIN_SIDE || picture.height < MIN_SIDE) return `smaller than ${MIN_SIDE} px`;
  if (picture.width > MAX_SIDE || picture.height > MAX_SIDE) return `larger than ${MAX_SIDE} px`;
  return null;
}

module.exports = {
  CONSENT_VERSION,
  CONSENT_TEXT,
  APP_NAME,
  EXTENSION_APP_NAME,
  SOURCE_VOLUNTEER,
  SOURCE_FILM,
  LABEL_MAX,
  RESEARCH_PATH,
  MAX_FRAMES,
  MIN_FRAMES,
  MAX_FRAME_BYTES,
  MIN_SIDE,
  MAX_SIDE,
  PENDING_DAYS,
  UUID,
  FRAME_FILE,
  normalizeManifest,
  inspectJpeg,
  sizeProblem
};
