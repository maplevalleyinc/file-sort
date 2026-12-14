// File work on this computer's synced Dropbox folder. Every path from the window is a
// location ("root" = the chosen documents folder, "scan" = the scanner folder) plus a path
// inside it, and is checked so nothing outside those two folders can be touched.
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");

const HIDDEN = n => n.startsWith(".") || n.startsWith("~$") || /\.organizer$/i.test(n) || /^(desktop\.ini|thumbs\.db|icon\r)$/i.test(n);
const MIME = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml", txt: "text/plain" };

class Files {
  constructor(getCfg) { this.getCfg = getCfg; }

  base(loc) {
    const c = this.getCfg() || {};
    const b = loc === "scan" ? c.scanFolder : loc === "root" ? c.root : null;
    if (!b) throw userError(loc === "scan" ? "No scanner folder is set. Choose one in Settings." : "No documents folder is set.");
    return b;
  }
  // a path inside a location, refusing anything that would leave it
  abs(loc, rel) {
    const b = path.resolve(this.base(loc));
    const parts = String(rel || "").split(/[\\/]+/).filter(Boolean);
    if (parts.some(p => p === ".." || p === ".")) throw userError("That path isn't allowed.");
    const full = path.resolve(b, ...parts);
    const r = path.relative(b, full);
    if (r.startsWith("..") || path.isAbsolute(r)) throw userError("That path isn't allowed.");
    return full;
  }
  relOf(loc, full) { return path.relative(path.resolve(this.base(loc)), full).split(path.sep).join("/"); }

  async list(loc, rel) {
    const dir = this.abs(loc, rel);
    const ents = await fsp.readdir(dir, { withFileTypes: true });
    const folders = [], files = [];
    for (const e of ents) {
      if (HIDDEN(e.name)) continue;
      if (e.isDirectory()) { folders.push({ name: e.name }); continue; }
      if (!e.isFile()) continue;
      try {
        const st = await fsp.stat(path.join(dir, e.name));
        files.push({ name: e.name, size: st.size, mtime: st.mtimeMs, rev: `${st.size}-${Math.round(st.mtimeMs)}`, ext: path.extname(e.name).slice(1).toLowerCase() });
      } catch (err) {}
    }
    const nat = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    folders.sort(nat); files.sort(nat);
    const locks = await this.locksIn(dir);
    for (const f of files) if (locks[f.name]) f.lock = locks[f.name];
    return { folders, files };
  }
  async locksIn(dir) {
    const out = {};
    let names = [];
    try { names = await fsp.readdir(dir); } catch (e) { return out; }
    for (const n of names) {
      const m = /^~\$(.+)\.dmlock$/.exec(n); if (!m) continue;
      try { const l = JSON.parse(await fsp.readFile(path.join(dir, n), "utf8")); if (!isStale(l)) out[m[1]] = { by: l.name, id: l.id, at: l.at }; } catch (e) {}
    }
    return out;
  }

  async stat(loc, rel) {
    const f = this.abs(loc, rel);
    const st = await fsp.stat(f);
    return { size: st.size, mtime: st.mtimeMs, rev: `${st.size}-${Math.round(st.mtimeMs)}`, hash: await hashFile(f) };
  }
  async read(loc, rel) { return fsp.readFile(this.abs(loc, rel)); }
  mime(name) { return MIME[path.extname(name).slice(1).toLowerCase()] || "application/octet-stream"; }

  // Save over the file that was opened, only if nobody changed it since then
  async save(loc, rel, bytes, expectedHash) {
    const f = this.abs(loc, rel);
    let cur;
    try { cur = await hashFile(f); } catch (e) { throw userError("The original file is gone. It may have been moved, renamed or deleted on the other computer. Use Save a copy instead.", "GONE"); }
    if (expectedHash && cur !== expectedHash) throw userError("This file was changed on the other computer after you opened it, so saving here would wipe out those changes. Close it and open it again, or save your version as a copy.", "CONFLICT");
    const tmp = path.join(path.dirname(f), "~$" + path.basename(f) + ".dmsaving");
    await fsp.writeFile(tmp, Buffer.from(bytes));
    await fsp.rename(tmp, f);
    return this.stat(loc, rel);
  }
  // New file: never replaces one that's already there
  async create(loc, relDir, name, bytes) {
    name = cleanName(name);
    const f = path.join(this.abs(loc, relDir), name);
    try { await fsp.writeFile(f, Buffer.from(bytes), { flag: "wx" }); }
    catch (e) { if (e.code === "EEXIST") throw userError(`A file named “${name}” is already in that folder. Pick another name.`, "EXISTS"); throw e; }
    return { name, rel: this.relOf(loc, f) };
  }
  async mkdir(loc, relDir, name) {
    name = cleanName(name);
    const f = path.join(this.abs(loc, relDir), name);
    if (fs.existsSync(f)) throw userError(`There's already a folder or file named “${name}” there.`, "EXISTS");
    await fsp.mkdir(f);
    return { name, rel: this.relOf(loc, f) };
  }
  async rename(loc, rel, newName) {
    newName = cleanName(newName);
    const f = this.abs(loc, rel), to = path.join(path.dirname(f), newName);
    if (f === to) return { rel };
    await this.assertNotLockedByOther(f);
    if (fs.existsSync(to) && f.toLowerCase() !== to.toLowerCase()) throw userError(`There's already something named “${newName}” in this folder.`, "EXISTS");
    await fsp.rename(f, to);
    return { name: newName, rel: this.relOf(loc, to) };
  }
  async move(loc, rel, destLoc, destRelDir) {
    const f = this.abs(loc, rel), to = path.join(this.abs(destLoc, destRelDir), path.basename(f));
    if (path.dirname(f) === path.dirname(to)) return { rel };
    await this.assertNotLockedByOther(f);
    if (fs.existsSync(to)) throw userError(`“${path.basename(f)}” is already in that folder. Rename one of them first.`, "EXISTS");
    if (to.toLowerCase().startsWith(f.toLowerCase() + path.sep)) throw userError("A folder can't be moved into itself.");
    try { await fsp.rename(f, to); }
    catch (e) { if (e.code !== "EXDEV") throw e; await fsp.cp(f, to, { recursive: true, errorOnExist: true, force: false }); await fsp.rm(f, { recursive: true }); }
    return { rel: this.relOf(destLoc, to) };
  }
  async copy(loc, rel, destLoc, destRelDir) {
    const f = this.abs(loc, rel), dir = this.abs(destLoc, destRelDir);
    const ext = fs.statSync(f).isDirectory() ? "" : path.extname(f), stem = path.basename(f, ext);
    let to = path.join(dir, path.basename(f));
    for (let i = 1; fs.existsSync(to); i++) to = path.join(dir, `${stem} - Copy${i > 1 ? " (" + i + ")" : ""}${ext}`);
    await fsp.cp(f, to, { recursive: true, errorOnExist: true, force: false });
    return { rel: this.relOf(destLoc, to), name: path.basename(to) };
  }
  // into the Recycle Bin (Dropbox also keeps deleted files for a while)
  async trash(loc, rel, shell) {
    const f = this.abs(loc, rel);
    await this.assertNotLockedByOther(f);
    await shell.trashItem(f);
  }
  async importPaths(paths, loc, relDir) {
    const dir = this.abs(loc, relDir), done = [], skipped = [];
    for (const p of paths) {
      const to = path.join(dir, path.basename(p));
      if (fs.existsSync(to)) { skipped.push(path.basename(p)); continue; }
      await fsp.cp(p, to, { recursive: true, errorOnExist: true, force: false });
      done.push(path.basename(p));
    }
    return { done, skipped };
  }

  // ----- edit locks: a small hidden file beside the document, kept fresh while it's open -----
  lockPath(f) { return path.join(path.dirname(f), "~$" + path.basename(f) + ".dmlock"); }
  async lock(loc, rel, me) {
    const f = this.abs(loc, rel), lp = this.lockPath(f);
    try {
      const l = JSON.parse(await fsp.readFile(lp, "utf8"));
      if (l.id !== me.id && !isStale(l)) return { ok: false, by: l.name, at: l.at };
    } catch (e) {}
    await this.writeLock(lp, me);
    return { ok: true, path: lp };
  }
  async writeLock(lp, me) {
    await fsp.writeFile(lp, JSON.stringify({ id: me.id, name: me.name, at: new Date().toISOString() }));
    if (process.platform === "win32") execFile("attrib", ["+h", lp], () => {});
  }
  async unlock(lp, me) {
    try { const l = JSON.parse(await fsp.readFile(lp, "utf8")); if (l.id === me.id) await fsp.unlink(lp); } catch (e) {}
  }
  async assertNotLockedByOther(f, me) {
    try {
      const l = JSON.parse(await fsp.readFile(this.lockPath(f), "utf8"));
      const myId = (this.getCfg() || {}).id;
      if (l.id !== myId && !isStale(l)) throw userError(`${l.name} has this file open right now. Try again when they've closed it.`, "LOCKED");
    } catch (e) { if (e.code === "LOCKED") throw e; }
  }
}

const isStale = l => !l || !l.at || Date.now() - Date.parse(l.at) > 90 * 1000;
function userError(message, code) { const e = new Error(message); e.code = code || "USER"; e.userFacing = true; return e; }
function cleanName(n) {
  n = String(n || "").replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  if (!n) throw userError("Type a name first.");
  if (n.length > 200) throw userError("That name is too long.");
  return n;
}
function hashFile(f) {
  return new Promise((res, rej) => {
    const h = crypto.createHash("sha1"); const s = fs.createReadStream(f);
    s.on("data", d => h.update(d)); s.on("end", () => res(h.digest("hex"))); s.on("error", rej);
  });
}

module.exports = { Files, HIDDEN, userError, hashFile };
