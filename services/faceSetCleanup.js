"use strict";

/**
 * @module services/faceSetCleanup
 *
 * Removes the face sets that nobody reviewed in time. The consent text says
 * that pictures which are not accepted in 30 days are deleted: this sweep
 * keeps that promise. The pictures are removed and the record becomes
 * `expired`.
 */

const { removeSetFiles } = require("../routes/face-sets.js");

const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * Run one sweep now.
 *
 * @param {Object} deps
 * @param {import("../faceSetStore")} deps.store
 * @param {string} deps.directory
 * @param {{incoming:string}} deps.dirs
 * @param {number} [deps.pendingDays]
 * @param {(string|number|Date)} [deps.now]
 * @returns {{scanned:number, expired:number}}
 */
function runFaceSetSweep(deps) {
  const stale = deps.store.findStale(deps.directory, { pendingDays: deps.pendingDays, now: deps.now });
  let expired = 0;
  for (const record of stale) {
    removeSetFiles(deps.dirs.incoming, record.id);
    if (deps.store.expire(deps.directory, record.id, { now: deps.now })) expired += 1;
  }
  return { scanned: stale.length, expired };
}

/** Start the hourly sweep. The timer is `unref`'d. One sweep runs at once, for a server that was down. */
function startFaceSetCleanup(deps) {
  const sweep = () => {
    try {
      const result = runFaceSetSweep(deps);
      if (result.expired > 0) console.log(`[face-sets] removed ${result.expired} face set(s) with no review in time.`);
    } catch (error) {
      console.error("[face-sets] sweep failed:", error);
    }
  };
  setImmediate(sweep);
  const timer = setInterval(sweep, deps.intervalMs || ONE_HOUR_MS);
  if (typeof timer.unref === "function") timer.unref();
  return timer;
}

module.exports = { runFaceSetSweep, startFaceSetCleanup };
