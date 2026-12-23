const { app, BrowserWindow, ipcMain, dialog, shell, protocol, Menu, net, screen, nativeTheme } = require("electron");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const os = require("os");
const { pathToFileURL } = require("url");
const { Files } = require("./files");
const { SearchIndex } = require("./search");
const { createUpdater } = require("./updater");

app.setAppUserModelId("app.filesort.desktop");
if (!app.requestSingleInstanceLock()) app.quit();
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const CONFIG = () => path.join(app.getPath("userData"), "config.json");
// settings from when the program was called "Maple Valley Docs" carry over
try {
  const old = path.join(app.getPath("appData"), "Maple Valley Docs");
  if (!fs.existsSync(CONFIG()) && fs.existsSync(path.join(old, "config.json"))) {
    fs.mkdirSync(path.dirname(CONFIG()), { recursive: true });
    for (const f of ["config.json", "search-index.json"]) if (fs.existsSync(path.join(old, f))) fs.copyFileSync(path.join(old, f), path.join(app.getPath("userData"), f));
  }
} catch (e) {}
let cfg = readCfg();
let win = null, index = null, watchers = [];
const files = new Files(() => cfg);
const heldLocks = new Map();
let quitting = false;
const updater = createUpdater({ repo: "maplevalleyinc/file-sort", program: "file-sort", title: "FileSort", onStatus: s => send("update:status", s) });     // "loc:rel" -> lock file path

function readCfg() { try { return JSON.parse(fs.readFileSync(CONFIG(), "utf8")); } catch (e) { return null; } }
function writeCfg(c) { fs.mkdirSync(path.dirname(CONFIG()), { recursive: true }); fs.writeFileSync(CONFIG(), JSON.stringify(c, null, 1)); cfg = c; }
const me = () => ({ id: cfg.id, name: cfg.name });
const send = (ch, msg) => { if (win && !win.isDestroyed()) win.webContents.send(ch, msg); };
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } };
const slugId = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "me";

// ---------- activity log: one file per person in the documents folder, so two computers never write the same file ----------
// The activity list lives in Dropbox (so both computers share it) but not inside the documents folder:
// one level up, in a hidden ".filesort" folder. If that spot can't be written, it falls back to a hidden
// ".docmanager" folder inside the documents folder, as before.
let actDir = null, actWatcher = null;
const hideOnWindows = p => { if (process.platform === "win32") require("child_process").execFile("attrib", ["+h", p], () => {}); };
function chooseActivityDir() {
  actDir = null;
  if (!cfg || !cfg.root) return;
  const root = path.resolve(cfg.root), old = path.join(root, ".docmanager", "activity"), parent = path.dirname(root);
  let dir = old;
  if (parent !== root) {
    const cand = path.join(parent, ".filesort", "activity", path.basename(root).replace(/[^\w .-]+/g, "_"));
    try {
      fs.mkdirSync(cand, { recursive: true });
      const t = path.join(cand, ".write-test"); fs.writeFileSync(t, "x"); fs.unlinkSync(t);
      dir = cand; hideOnWindows(path.join(parent, ".filesort"));
    } catch (e) {}
  }
  if (dir !== old) {
    // bring along what's already been logged, then remove the old folder from the documents folder
    try {
      for (const n of fs.readdirSync(old)) {
        const from = path.join(old, n), to = path.join(dir, n);
        try { if (fs.existsSync(to)) { fs.appendFileSync(to, fs.readFileSync(from)); fs.unlinkSync(from); } else fs.renameSync(from, to); } catch (e) {}
      }
    } catch (e) {}
    try { if (fs.existsSync(path.join(root, ".docmanager"))) fs.rmSync(path.join(root, ".docmanager"), { recursive: true, force: true }); } catch (e) {}
  } else {
    try { fs.mkdirSync(old, { recursive: true }); hideOnWindows(path.join(root, ".docmanager")); } catch (e) {}
  }
  actDir = dir;
  // the other computer's activity shows up here as Dropbox brings it in
  try { if (actWatcher) actWatcher.close(); } catch (e) {}
  try { actWatcher = fs.watch(actDir, () => send("fs:changed", { loc: "root", dirs: [".docmanager/activity"] })); actWatcher.on("error", () => {}); } catch (e) {}
}
function activityDir() { if (!actDir) chooseActivityDir(); return actDir || path.join(cfg.root, ".docmanager", "activity"); }
async function logActivity(action, file, detail) {
  if (!cfg || !cfg.root) return;
  try {
    await fsp.mkdir(activityDir(), { recursive: true });
    await fsp.appendFile(path.join(activityDir(), cfg.id + ".jsonl"), JSON.stringify({ at: new Date().toISOString(), who: cfg.name, action, file: file || "", detail: detail || "" }) + "\n");
  } catch (e) {}
}
async function readActivity(limit = 300) {
  const out = [];
  let names = []; try { names = await fsp.readdir(activityDir()); } catch (e) { return out; }
  for (const n of names) {
    if (!/\.jsonl$/.test(n)) continue;
    try { for (const line of (await fsp.readFile(path.join(activityDir(), n), "utf8")).split("\n")) if (line.trim()) { try { out.push(JSON.parse(line)); } catch (e) {} } } catch (e) {}
  }
  out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return out.slice(0, limit);
}

// ---------- watching the folders so changes from the other computer show up ----------
function startWatching() {
  for (const w of watchers) try { w.close(); } catch (e) {}
  watchers = [];
  const pending = { root: new Set(), scan: new Set() }; let timer = null;
  const flush = () => { timer = null; for (const loc of ["root", "scan"]) if (pending[loc].size) { send("fs:changed", { loc, dirs: [...pending[loc]] }); pending[loc].clear(); } };
  for (const [loc, dir] of [["root", cfg && cfg.root], ["scan", cfg && cfg.scanFolder]]) {
    if (!dir || !isDir(dir)) continue;
    try {
      const w = fs.watch(dir, { recursive: true }, (_ev, name) => {
        if (!name) return;
        const rel = String(name).split(path.sep).join("/");
        // Dropbox's own cache and other hidden folders change all the time: ignore them (but not the activity list)
        if (rel.split("/").some(seg => seg.startsWith(".") && seg !== ".docmanager")) return;
        pending[loc].add(rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
        if (loc === "root" && /\.pdf$/i.test(rel) && index) index.touched();
        clearTimeout(timer); timer = setTimeout(flush, 350);
      });
      w.on("error", () => {});
      watchers.push(w);
    } catch (e) {}
  }
}

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({ width: 1400, height: 900, show: false, title: "FileSort", backgroundColor: "#f5f6f4",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true } });
  win.maximize(); win.show();
  win.loadURL("app://local/ui/index.html");
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("app://local/")) e.preventDefault(); });
  win.on("close", e => {
    const open = [...pdfWins.values()].filter(w => !w.isDestroyed());
    if (!open.length || quitting) return;
    const r = dialog.showMessageBoxSync(win, { type: "question", buttons: ["Keep working", "Close everything"], defaultId: 0, cancelId: 0, title: "FileSort",
      message: `${open.length} PDF${open.length > 1 ? "s are" : " is"} still open.`, detail: "Close everything? Marks you haven't saved can be brought back the next time you open that PDF." });
    if (r === 0) { e.preventDefault(); open[0].focus(); return; }
    for (const w of open) { w.allowClose = true; w.close(); }
  });
  win.on("closed", () => { win = null; for (const w of pdfWins.values()) if (!w.isDestroyed()) { w.allowClose = true; w.close(); } });
}
// ---------- each PDF opens in its own window; its X closes only that PDF ----------
const pdfWins = new Map();   // "loc:rel" -> window
const winPrefs = () => ({ preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true });
function guard(w) {
  w.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
  w.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("app://local/")) e.preventDefault(); });
}
function openPdfWindow(loc, rel) {
  const key = loc + ":" + rel, ex = pdfWins.get(key);
  if (ex && !ex.isDestroyed()) { if (ex.isMinimized()) ex.restore(); ex.focus(); return; }
  // open on the same screen as the FileSort window
  const area = (win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay()).workArea;
  const w = new BrowserWindow({ x: area.x + 40, y: area.y + 40, width: Math.min(1300, area.width - 80), height: Math.min(900, area.height - 80), show: false, title: path.basename(rel) + " - FileSort", backgroundColor: "#ffffff",
    icon: path.join(__dirname, "..", "build", "icon.png"), autoHideMenuBar: true, webPreferences: winPrefs() });
  w.setMenuBarVisibility(false);
  w.allowClose = false;
  w.maximize(); w.show();
  w.loadURL("app://local/ui/index.html#pdf=" + encodeURIComponent(JSON.stringify({ loc, rel })));
  guard(w);
  // the X asks the PDF screen first, so unsaved marks get the "Save changes?" question.
  // If the PDF screen doesn't answer within a few seconds (stuck or broken), the window closes anyway.
  w.on("close", e => {
    if (w.allowClose) return;
    e.preventDefault();
    w.closeAcked = false;
    w.webContents.send("pdf:close-request");
    clearTimeout(w.ackTimer);
    w.ackTimer = setTimeout(() => { if (!w.isDestroyed() && !w.closeAcked) { w.allowClose = true; w.close(); } }, 3000);
  });
  // once FileSort has asked its own "Save changes?" question, the page's browser-style guard must not block the close
  w.webContents.on("will-prevent-unload", e => { if (w.allowClose) e.preventDefault(); });
  w.on("closed", () => {
    pdfWins.delete(key);
    const lp = heldLocks.get(key); if (lp) { heldLocks.delete(key); files.unlock(lp, me()).catch(() => {}); }
  });
  pdfWins.set(key, w);
}
ipcMain.handle("win:openPdf", (_e, loc, rel) => { try { files.abs(loc, rel); openPdfWindow(loc, rel); return { ok: true, value: true }; } catch (e) { return { ok: false, error: e.message, code: "ERROR" }; } });
ipcMain.handle("win:closeAck", e => { const w = BrowserWindow.fromWebContents(e.sender); if (w) { w.closeAcked = true; clearTimeout(w.ackTimer); } return { ok: true, value: true }; });
ipcMain.handle("win:close", e => { const w = BrowserWindow.fromWebContents(e.sender); if (w && w !== win) { w.allowClose = true; w.close(); } return { ok: true, value: true }; });

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "File", submenu: [
      { label: "Open the documents folder in Explorer", click: () => cfg && cfg.root && shell.openPath(cfg.root) },
      { label: "Open the scanner folder in Explorer", click: () => cfg && cfg.scanFolder && shell.openPath(cfg.scanFolder) },
      { type: "separator" }, { label: "Reload", accelerator: "F5", click: () => win && win.reload() }, { role: "quit", label: "Close" } ] },
    { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    { label: "View", submenu: [{ role: "zoomIn", label: "Bigger" }, { role: "zoomOut", label: "Smaller" }, { role: "resetZoom", label: "Normal size" }, { type: "separator" }, { role: "togglefullscreen" }, { role: "toggleDevTools", visible: false }] },
    { label: "Help", submenu: [{ label: "Check for updates…", click: () => updater.check(true) }, { label: "Update key…", click: () => updater.openKeyWindow(win) }, { label: "About FileSort", click: () => dialog.showMessageBox(win, { type: "info", title: "FileSort", message: `FileSort ${app.getVersion()}`,
      detail: cfg ? `Signed in as ${cfg.name}.\nDocuments folder: ${cfg.root}\nScanner folder: ${cfg.scanFolder || "not set"}` : "" }) }] },
  ]));
}

// the window's own files, and the user's documents, served on one private address
function registerProtocol() {
  const ui = path.join(__dirname, "..", "renderer", "dist");
  protocol.handle("app", async req => {
    const u = new URL(req.url);
    const p = decodeURIComponent(u.pathname);
    if (p.startsWith("/ui/")) {
      const f = path.normalize(path.join(ui, p.slice(4)));
      if (!f.startsWith(ui)) return new Response("no", { status: 403 });
      return net.fetch(pathToFileURL(f).toString());
    }
    const m = /^\/f\/(root|scan)\/(.*)$/.exec(p);
    if (m) {
      try {
        const abs = files.abs(m[1], m[2]);
        const data = await fsp.readFile(abs);
        return new Response(data, { headers: { "content-type": files.mime(abs), "cache-control": "no-store" } });
      } catch (e) { return new Response("not found", { status: 404 }); }
    }
    return new Response("not found", { status: 404 });
  });
}

// ---------- calls from the window ----------
const wrap = fn => async (_e, ...a) => {
  try { return { ok: true, value: await fn(...a) }; }
  catch (e) { return { ok: false, error: e.userFacing ? e.message : friendly(e), code: e.code || "ERROR" }; }
};
function friendly(e) {
  if (e.code === "ENOENT") return "That file or folder isn't there any more. It may have been moved or deleted on the other computer.";
  if (e.code === "EBUSY" || e.code === "EPERM") return "Windows says the file is in use. Close it in other programs and try again.";
  if (e.code === "EACCES") return "Windows didn't allow that. Check the file isn't read-only.";
  return (e && e.message) || "Something went wrong.";
}
const H = (name, fn) => ipcMain.handle(name, wrap(fn));
const label = (loc, rel) => (loc === "scan" ? "Scans/" : "") + rel;

H("cfg:get", () => cfg ? { name: cfg.name, root: cfg.root, rootName: path.basename(cfg.root || ""), scanFolder: cfg.scanFolder || null, scanName: cfg.scanFolder ? path.basename(cfg.scanFolder) : null, version: app.getVersion() } : null);
H("cfg:defaults", () => {
  const u = os.userInfo().username || "";
  let dropbox = null;
  for (const base of [process.env.LOCALAPPDATA, process.env.APPDATA].filter(Boolean)) {
    try { const info = JSON.parse(fs.readFileSync(path.join(base, "Dropbox", "info.json"), "utf8")); for (const v of Object.values(info)) if (v && v.path && isDir(v.path)) { dropbox = v.path; break; } } catch (e) {}
    if (dropbox) break;
  }
  return { name: /^(admin|user|owner|pc)/i.test(u) ? "" : u.charAt(0).toUpperCase() + u.slice(1), dropbox };
});
H("cfg:pickFolder", async (title, start) => {
  const r = await dialog.showOpenDialog(win, { title, defaultPath: start || undefined, properties: ["openDirectory", "createDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});
H("cfg:save", c => {
  const name = String(c.name || "").trim();
  if (!name) throw Object.assign(new Error("Type your name first."), { userFacing: true });
  if (!c.root || !isDir(c.root)) throw Object.assign(new Error("Choose the documents folder first."), { userFacing: true });
  if (c.scanFolder && !isDir(c.scanFolder)) throw Object.assign(new Error("That scanner folder can't be found."), { userFacing: true });
  const rootChanged = !cfg || cfg.root !== c.root;
  writeCfg({ name, id: (cfg && cfg.name === name && cfg.id) || slugId(name) + "-" + Math.random().toString(36).slice(2, 6), root: c.root, scanFolder: c.scanFolder || null });
  startWatching();
  chooseActivityDir();
  if (rootChanged || !index) startIndex();
  return true;
});

H("fs:list", (loc, rel) => files.list(loc, rel));
H("fs:stat", (loc, rel) => files.stat(loc, rel));
const pageCache = new Map();
H("fs:pages", async (loc, rel, rev) => {
  const k = loc + ":" + rel + "@" + rev;
  if (pageCache.has(k)) return pageCache.get(k);
  let n = null;
  try {
    const t = (await fsp.readFile(files.abs(loc, rel))).toString("latin1");
    const counts = [...t.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)].map(m => +(m[1] || m[2]));
    n = counts.length ? Math.max(...counts) : ((t.match(/\/Type\s*\/Page\b(?!s)/g) || []).length || null);
  } catch (e) {}
  if (pageCache.size > 5000) pageCache.clear();
  pageCache.set(k, n);
  return n;
});
H("fs:save", async (loc, rel, bytes, expectedHash) => { const r = await files.save(loc, rel, bytes, expectedHash); logActivity("Saved", label(loc, rel)); return r; });
H("fs:create", async (loc, relDir, name, bytes, why) => { const r = await files.create(loc, relDir, name, bytes); logActivity(why || "Created", label(loc, r.rel)); return r; });
H("fs:mkdir", async (loc, relDir, name) => { const r = await files.mkdir(loc, relDir, name); logActivity("New folder", label(loc, r.rel)); return r; });
H("fs:rename", async (loc, rel, name) => { const r = await files.rename(loc, rel, name); logActivity("Renamed", label(loc, rel), "to " + r.name); return r; });
H("fs:move", async (loc, rel, dLoc, dRel) => { const r = await files.move(loc, rel, dLoc, dRel); logActivity(loc === "scan" ? "Filed scan" : "Moved", label(loc, rel), "to " + (label(dLoc, dRel) || "top folder")); return r; });
H("fs:copy", async (loc, rel, dLoc, dRel) => { const r = await files.copy(loc, rel, dLoc, dRel); logActivity("Copied", label(loc, rel), "to " + (label(dLoc, dRel) || "top folder")); return r; });
H("fs:trash", async (loc, rel) => { await files.trash(loc, rel, shell); logActivity("Deleted", label(loc, rel), "moved to the Recycle Bin"); return true; });
H("fs:import", async (paths, loc, relDir) => { const r = await files.importPaths(paths, loc, relDir); for (const n of r.done) logActivity("Added", label(loc, (relDir ? relDir + "/" : "") + n)); return r; });
H("fs:openExternal", async (loc, rel) => { const err = await shell.openPath(files.abs(loc, rel)); if (err) throw Object.assign(new Error("Windows couldn't open it: " + err), { userFacing: true }); return true; });
H("fs:showInFolder", (loc, rel) => { shell.showItemInFolder(files.abs(loc, rel)); return true; });
H("fs:folders", async (loc, rel) => (await files.list(loc, rel)).folders);

H("lock:take", async (loc, rel) => {
  const r = await files.lock(loc, rel, me());
  if (r.ok) { heldLocks.set(loc + ":" + rel, r.path); logActivity("Opened for editing", label(loc, rel)); }
  return { ok: r.ok, by: r.by, at: r.at };
});
H("lock:release", async (loc, rel) => { const k = loc + ":" + rel, lp = heldLocks.get(k); if (lp) { heldLocks.delete(k); await files.unlock(lp, me()); } return true; });
setInterval(() => { for (const lp of heldLocks.values()) files.writeLock(lp, me()).catch(() => {}); }, 25000);

H("activity:list", () => readActivity());
H("theme:set", t => { nativeTheme.themeSource = t === "light" || t === "dark" ? t : "system"; for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#181c24" : "#f5f6f4"); return true; });
H("update:check", () => updater.check(true));
H("update:install", () => updater.install());
H("search:query", (q, folder) => index ? index.search(q, folder) : []);
H("search:status", () => index ? index.status : { state: "off" });

function startIndex() {
  if (index) index.close();
  index = new SearchIndex({ indexFile: path.join(app.getPath("userData"), "search-index.json"), getRoot: () => cfg && cfg.root, onStatus: s => send("search:status", s) });
  setTimeout(() => index.rescan(), 3000);
}

async function releaseAll() { for (const lp of heldLocks.values()) await files.unlock(lp, me()); heldLocks.clear(); }

app.on("second-instance", () => { if (!win) { createWindow(); return; } if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  registerProtocol(); buildMenu(); createWindow(); updater.start(() => win);
  if (cfg && cfg.root) { startWatching(); startIndex(); chooseActivityDir(); }
});
app.on("before-quit", e => { if (quitting) return; e.preventDefault(); quitting = true; for (const w of pdfWins.values()) if (!w.isDestroyed()) w.allowClose = true; if (index) index.close(); releaseAll().finally(() => app.quit()); });
app.on("window-all-closed", () => app.quit());

