"use strict";

/**
 * @module services/faceCheck
 *
 * Counts the faces in the pictures of a face-set submission, before anything
 * is saved. The count comes from the MediaPipe FaceLandmarker, with the same
 * model file that the lab uses in the browser.
 *
 * MediaPipe for JavaScript needs WebGL, so it does not run in Node. This
 * module starts `services/face_check.py` (MediaPipe for Python) and sends the
 * pictures on standard input: a picture with no face never touches the disk.
 *
 * Network: the MediaPipe library tries to send usage logs to a Google host.
 * The child process gets proxy variables that point to a closed local port,
 * so those requests fail. Set `GSTMXX_FACE_CHECK_ISOLATE=unshare` to also run
 * the child in a network namespace with no interface (Linux, needs
 * unprivileged user namespaces). A firewall rule for the service user is the
 * strongest guard.
 *
 * When Python, MediaPipe or the model is missing, `check` rejects with a
 * `FACE_CHECK_UNAVAILABLE` error: the intake must then refuse the submission,
 * not accept it unchecked.
 */

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const SCRIPT = path.join(__dirname, "face_check.py");
const DEAD_PROXY = "http://127.0.0.1:9";
const MAX_WAITING = 4;

function unavailable(message) {
  const error = new Error(message);
  error.code = "FACE_CHECK_UNAVAILABLE";
  return error;
}

/**
 * @param {Object} [options]
 * @param {string} [options.python="python3"] - Python with the `mediapipe` package.
 * @param {string} [options.model] - Path of `face_landmarker.task`.
 * @param {ReadonlyArray<string>} [options.modelCandidates] - Paths tried in order when `model` is not set.
 * @param {("none"|"unshare")} [options.isolate="none"]
 * @param {number} [options.timeoutMs=30000]
 * @returns {{check:(buffers:Buffer[])=>Promise<Array<{faces:number,width:?number,height:?number}>>, selfTest:()=>Promise<{ok:boolean,message?:string}>, modelPath:()=>?string}}
 */
function createFaceCheck(options = {}) {
  const python = options.python || "python3";
  const timeoutMs = options.timeoutMs || 30000;
  const isolate = options.isolate === "unshare" ? "unshare" : "none";
  const modelPath = () => options.model || (options.modelCandidates || []).find((candidate) => fs.existsSync(candidate)) || null;

  // One Python process at a time: each one loads the model and needs memory.
  let chain = Promise.resolve();
  let waiting = 0;

  function run(args, input) {
    return new Promise((resolve, reject) => {
      const command = isolate === "unshare" ? "unshare" : python;
      const argv = isolate === "unshare" ? ["-r", "-n", python, SCRIPT, ...args] : [SCRIPT, ...args];
      const env = {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LANG: "C.UTF-8",
        TF_CPP_MIN_LOG_LEVEL: "3",
        GLOG_minloglevel: "3",
        HTTPS_PROXY: DEAD_PROXY, https_proxy: DEAD_PROXY,
        HTTP_PROXY: DEAD_PROXY, http_proxy: DEAD_PROXY,
        ALL_PROXY: DEAD_PROXY, all_proxy: DEAD_PROXY,
        NO_PROXY: "", no_proxy: ""
      };
      let child;
      try {
        child = spawn(command, argv, { env, stdio: ["pipe", "pipe", "ignore"] });
      } catch (error) {
        reject(unavailable(`face check could not start: ${error.message}`));
        return;
      }
      const chunks = [];
      const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
      child.stdout.on("data", (chunk) => chunks.push(chunk));
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(unavailable(`face check could not start: ${error.message}`));
      });
      child.on("close", () => {
        clearTimeout(timer);
        const lines = Buffer.concat(chunks).toString("utf8").trim().split("\n");
        let answer = null;
        try {
          answer = JSON.parse(lines[lines.length - 1]);
        } catch {
          answer = null;
        }
        if (!answer) reject(unavailable("face check gave no answer"));
        else if (!answer.ok) reject(unavailable(`face check failed: ${answer.message}`));
        else resolve(answer);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(input || Buffer.alloc(0));
    });
  }

  function queued(task) {
    if (waiting >= MAX_WAITING) return Promise.reject(unavailable("face check is busy, try again later"));
    waiting += 1;
    const result = chain.then(task, task);
    chain = result.then(() => {}, () => {}).finally(() => { waiting -= 1; });
    return result;
  }

  return {
    modelPath,
    async check(buffers) {
      const model = modelPath();
      if (!model) throw unavailable("face model file not found");
      const header = Buffer.from(`${JSON.stringify({ sizes: buffers.map((buffer) => buffer.length) })}\n`);
      const answer = await queued(() => run([model], Buffer.concat([header, ...buffers])));
      if (!Array.isArray(answer.results) || answer.results.length !== buffers.length) throw unavailable("face check gave a wrong answer");
      return answer.results.map((row) => ({ faces: Number(row.faces), width: row.width ?? null, height: row.height ?? null }));
    },
    async selfTest() {
      const model = modelPath();
      if (!model) return { ok: false, message: "face model file not found" };
      try {
        const answer = await queued(() => run([model, "--self-test"]));
        return { ok: true, mediapipe: answer.mediapipe || null, model };
      } catch (error) {
        return { ok: false, message: error.message };
      }
    }
  };
}

module.exports = { createFaceCheck, SCRIPT };
