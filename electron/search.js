// Search across every subfolder: file and folder names, plus the text inside PDFs.
// The text is read once per file and kept on this computer, so searching is instant afterwards.
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { Worker } = require("worker_threads");
const { HIDDEN } = require("./files");

class SearchIndex {
  constructor({ indexFile, getRoot, onStatus }) {
    Object.assign(this, { indexFile, getRoot, onStatus });
    this.text = {};       // relative path -> { s: size, m: mtime, t: text }
    this.names = [];      // [{ rel, name, folder, isDir, size, mtime }]
    this.queue = []; this.busy = false; this.dirty = false; this.scanning = false;
    this.status = { state: "idle", done: 0, total: 0 };
    try { const j = JSON.parse(fs.readFileSync(indexFile, "utf8")); if (j && j.root === getRoot() && j.v === 2) this.text = j.text || {}; } catch (e) {}
    this.saveTimer = setInterval(() => this.persist(), 30000);
  }
  persist() {
    if (!this.dirty) return;
    try { fs.writeFileSync(this.indexFile + ".tmp", JSON.stringify({ v: 2, root: this.getRoot(), text: this.text })); fs.renameSync(this.indexFile + ".tmp", this.indexFile); this.dirty = false; } catch (e) {}
  }
  setStatus(s) { this.status = Object.assign({}, this.status, s); this.onStatus(this.status); }

  // walk the whole folder: refresh the name list and queue PDFs whose text isn't known yet
  async rescan() {
    const root = this.getRoot(); if (!root || this.scanning) return;
    this.scanning = true; this.setStatus({ state: "scanning" });
    const names = [], seen = new Set(), todo = [];
    const walk = async (dirAbs, rel, depth) => {
      if (depth > 25) return;
      let ents; try { ents = await fsp.readdir(dirAbs, { withFileTypes: true }); } catch (e) { return; }
      for (const e of ents) {
        if (HIDDEN(e.name)) continue;
        const r = rel ? rel + "/" + e.name : e.name, abs = path.join(dirAbs, e.name);
        if (e.isDirectory()) { names.push({ rel: r, name: e.name, folder: rel, isDir: true }); await walk(abs, r, depth + 1); continue; }
        if (!e.isFile()) continue;
        let st; try { st = await fsp.stat(abs); } catch (err) { continue; }
        names.push({ rel: r, name: e.name, folder: rel, isDir: false, size: st.size, mtime: st.mtimeMs });
        if (/\.pdf$/i.test(e.name)) {
          seen.add(r);
          const k = this.text[r];
          if (!k || k.s !== st.size || k.m !== Math.round(st.mtimeMs)) todo.push({ rel: r, abs, size: st.size, mtime: Math.round(st.mtimeMs) });
        }
      }
    };
    await walk(root, "", 0);
    for (const k of Object.keys(this.text)) if (!seen.has(k)) { delete this.text[k]; this.dirty = true; }
    this.names = names;
    this.scanning = false;
    this.queue = todo;
    this.setStatus({ state: todo.length ? "reading" : "ready", done: 0, total: todo.length, files: names.length });
    this.pump();
  }
  pump() {
    if (this.busy) return;
    const job = this.queue.shift();
    if (!job) { this.persist(); if (this.status.state !== "ready") this.setStatus({ state: "ready" }); return; }
    this.busy = true;
    if (!this.worker) {
      this.worker = new Worker(path.join(__dirname, "text-worker.mjs"));
      this.worker.unref();
      this.worker.on("error", () => { this.worker = null; this.busy = false; setTimeout(() => this.pump(), 1000); });
    }
    const timer = setTimeout(() => { try { this.worker.terminate(); } catch (e) {} this.worker = null; this.busy = false; this.pump(); }, 60000);
    this.worker.once("message", m => {
      clearTimeout(timer);
      this.text[job.rel] = { s: job.size, m: job.mtime, t: m.text || "" };
      this.dirty = true; this.busy = false;
      this.status.done++;
      if (this.status.done % 10 === 0 || !this.queue.length) this.onStatus(this.status);
      setImmediate(() => this.pump());
    });
    this.worker.postMessage({ id: job.rel, abs: job.abs });
  }

  search(q, folder) {
    const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const inScope = r => !folder || r === folder || r.startsWith(folder + "/");
    const out = [];
    for (const n of this.names) {
      if (!inScope(n.rel)) continue;
      const nameL = n.name.toLowerCase();
      const t = !n.isDir && this.text[n.rel] ? this.text[n.rel].t : "";
      const tl = t ? t.toLowerCase() : "";
      let inName = 0, inText = 0;
      for (const w of words) { if (nameL.includes(w)) inName++; else if (tl.includes(w)) inText++; else { inName = -1; break; } }
      if (inName < 0) continue;
      let snippet = "";
      if (inText) {
        const w = words.find(x => !nameL.includes(x)); const i = tl.indexOf(w);
        snippet = (i > 40 ? "…" : "") + t.slice(Math.max(0, i - 40), i + 80).replace(/\s+/g, " ").trim() + "…";
      }
      out.push({ rel: n.rel, name: n.name, folder: n.folder, isDir: n.isDir, size: n.size, mtime: n.mtime, snippet, score: inName * 2 + inText });
      if (out.length > 2000) break;
    }
    out.sort((a, b) => b.score - a.score || (b.mtime || 0) - (a.mtime || 0));
    return out.slice(0, 300);
  }
  // a file changed: forget its text so the next pass reads it again
  touched() { clearTimeout(this.rescanTimer); this.rescanTimer = setTimeout(() => this.rescan(), 8000); }
  close() { clearInterval(this.saveTimer); this.persist(); try { this.worker && this.worker.terminate(); } catch (e) {} }
}

module.exports = { SearchIndex };
