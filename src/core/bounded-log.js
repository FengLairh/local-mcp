import fs from "node:fs";

export const logLimit = 5 * 1024 * 1024;

function size(file) {
  return fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
}

export function boundExistingLog(file) {
  if (size(file) > logLimit) {
    fs.truncateSync(file, logLimit);
    fs.renameSync(file, file + ".1");
  } else if (size(file + ".1") > logLimit) {
    fs.truncateSync(file + ".1", logLimit);
  }
}

export function appendLog(file, data, { wholeRecord = false } = {}) {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
  boundExistingLog(file);
  if (wholeRecord && bytes.length > logLimit) return;
  for (let offset = 0; offset < bytes.length; offset += logLimit) {
    const chunk = bytes.subarray(offset, offset + logLimit);
    if (size(file) + chunk.length > logLimit) fs.renameSync(file, file + ".1");
    fs.appendFileSync(file, chunk, { mode: 0o600 });
  }
}

export function redirectDaemonLog(file) {
  boundExistingLog(file);
  for (const stream of [process.stdout, process.stderr]) {
    stream.write = (chunk, encoding, callback) => {
      if (typeof encoding === "function") callback = encoding;
      appendLog(file, typeof chunk === "string" ? Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8") : chunk);
      if (callback) process.nextTick(callback);
      return true;
    };
  }
}
