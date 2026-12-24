const fs = require("fs");
const path = require("path");
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;

// Inspect the opened object, never a separate pathname lookup. Nonblocking
// opens let us reject FIFOs without waiting for a writer.
function inspectOutput(file, { directory = false, read = false, preserving = false } = {}) {
  if (O_NOFOLLOW === undefined) throw new Error("Safe output requires O_NOFOLLOW");
  let fd;
  try {
    fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  try {
    let stat = fs.fstatSync(fd);
    // An exclusive publisher briefly has both staging and final links.
    // Only a non-overwriting writer can wait for cleanup. Keep the same fd
    // and reject a persistent hard link without reading or replacing it.
    if (preserving && stat.isFile() && stat.nlink === 2) {
      const wait = new Int32Array(new SharedArrayBuffer(4));
      for (const ms of [1, 4, 16, 64]) {
        Atomics.wait(wait, 0, 0, ms);
        stat = fs.fstatSync(fd);
        if (stat.nlink !== 2) break;
      }
    }
    if (directory && stat.isDirectory()) return { directory: true };
    if (!stat.isFile() || stat.nlink !== 1) throw new Error(`Unsafe output file: ${file}`);
    return { mode: stat.mode & 0o777, text: read ? fs.readFileSync(fd, "utf8") : undefined };
  } finally {
    fs.closeSync(fd);
  }
}

// Stage privately beside the destination. Atomic rename never follows a
// destination symlink. An exclusive link preserves an independently created file.
function writeGeneratedFile(file, text, { overwrite = true, mode = 0o666 } = {}) {
  const parent = path.dirname(file);
  if (!inspectOutput(parent, { directory: true })?.directory) throw new Error(`Invalid output directory: ${parent}`);
  const existing = inspectOutput(file, { preserving: !overwrite });
  if (existing && !overwrite) return false;

  const staging = fs.mkdtempSync(path.join(parent, ".strata-"));
  const temp = path.join(staging, "output");
  try {
    const fd = fs.openSync(temp, "wx", mode);
    try {
      if (existing) fs.fchmodSync(fd, existing.mode);
      fs.writeFileSync(fd, text);
    } finally {
      fs.closeSync(fd);
    }
    if (overwrite) {
      fs.renameSync(temp, file);
    } else {
      try {
        fs.linkSync(temp, file);
      } catch (error) {
        if (error.code === "EEXIST") return false;
        throw error;
      }
    }
    return true;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = { inspectOutput, writeGeneratedFile };
