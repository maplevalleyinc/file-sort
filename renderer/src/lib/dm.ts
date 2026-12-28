// The bridge to the Windows side (files, locks, search, settings). See electron/preload.js.
export type Loc = "root" | "scan";
export type FileEntry = { name: string; size: number; mtime: number; rev: string; ext: string; lock?: { by: string; id: string; at: string } };
export type Listing = { folders: { name: string }[]; files: FileEntry[] };
export type Cfg = { name: string; root: string; rootName: string; scanFolder: string | null; scanName: string | null; version: string };
export type SearchHit = { rel: string; name: string; folder: string; isDir: boolean; size?: number; mtime?: number; snippet: string };
export type SearchStatus = { state: "idle" | "scanning" | "reading" | "ready" | "off"; done: number; total: number; files?: number };
export type UpdateStatus = { state: "ready" | "none" | "downloading" | "error" | "keySaved"; version?: string; message?: string; notes?: string };
export type ActivityEntry = { at: string; who: string; action: string; file: string; detail: string };

type Bridge = {
  cfg(): Promise<Cfg | null>;
  defaults(): Promise<{ name: string; dropbox: string | null }>;
  pickFolder(title: string, start?: string | null): Promise<string | null>;
  saveCfg(c: { name: string; root: string; scanFolder: string | null }): Promise<boolean>;
  list(loc: Loc, rel: string): Promise<Listing>;
  folders(loc: Loc, rel: string): Promise<{ name: string }[]>;
  stat(loc: Loc, rel: string): Promise<{ size: number; mtime: number; rev: string; hash: string }>;
  pages(loc: Loc, rel: string, rev: string): Promise<number | null>;
  save(loc: Loc, rel: string, bytes: Uint8Array, hash: string): Promise<{ size: number; mtime: number; rev: string; hash: string }>;
  create(loc: Loc, relDir: string, name: string, bytes: Uint8Array, why?: string): Promise<{ name: string; rel: string }>;
  mkdir(loc: Loc, relDir: string, name: string): Promise<{ name: string; rel: string }>;
  rename(loc: Loc, rel: string, name: string): Promise<{ name: string; rel: string }>;
  move(loc: Loc, rel: string, dLoc: Loc, dRel: string): Promise<{ rel: string }>;
  copy(loc: Loc, rel: string, dLoc: Loc, dRel: string): Promise<{ rel: string; name: string }>;
  trash(loc: Loc, rel: string): Promise<boolean>;
  importFiles(files: FileList | File[], loc: Loc, relDir: string): Promise<{ done: string[]; skipped: string[] }>;
  openExternal(loc: Loc, rel: string): Promise<boolean>;
  showInFolder(loc: Loc, rel: string): Promise<boolean>;
  openPdf(loc: Loc, rel: string): Promise<boolean>;
  closeWindow(): Promise<boolean>;
  onCloseRequest(fn: () => void): () => void;
  lock(loc: Loc, rel: string): Promise<{ ok: boolean; by?: string; at?: string }>;
  unlock(loc: Loc, rel: string): Promise<boolean>;
  activity(): Promise<ActivityEntry[]>;
  setTheme(t: "light" | "dark" | "system"): Promise<boolean>;
  search(q: string, folder?: string): Promise<SearchHit[]>;
  searchStatus(): Promise<SearchStatus>;
  onChanged(fn: (m: { loc: Loc; dirs: string[] }) => void): () => void;
  onSearchStatus(fn: (s: SearchStatus) => void): () => void;
  checkUpdate(): Promise<{ state: string; version?: string }>;
  installUpdate(): Promise<boolean>;
  onUpdate(fn: (s: UpdateStatus) => void): () => void;
};
declare global { interface Window { dm: Bridge } }
// errors come across from the Windows side as "CODE::message"; turn them back into an Error with a .code
export const dm: Bridge = (() => {
  const raw = window.dm as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(raw)) {
    const v = raw[k];
    out[k] = typeof v !== "function" ? v : (...args: unknown[]) => {
      const r = (v as (...a: unknown[]) => unknown)(...args);
      if (!r || typeof (r as Promise<unknown>).then !== "function") return r;
      return Promise.resolve(r).catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        const m = /^(?:Error: )?([A-Z_]+)::([\s\S]*)$/.exec(msg);
        const err = new Error(m ? m[2] : msg) as Error & { code?: string };
        err.code = m ? m[1] : "ERROR";
        throw err;
      });
    };
  }
  return out as unknown as Bridge;
})();

export const joinRel = (dir: string, name: string) => (dir ? dir + "/" : "") + name;
export const parentOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
export const baseName = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);
export const fileUrl = (loc: Loc, rel: string, rev?: string) =>
  `app://local/f/${loc}/${rel.split("/").map(encodeURIComponent).join("/")}${rev ? "?v=" + encodeURIComponent(rev) : ""}`;
export const isPdf = (name: string) => /\.pdf$/i.test(name);
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e || "Something went wrong."));
export function fmtSize(n?: number) {
  if (n == null) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
  return (n / 1024 / 1024).toFixed(1) + " MB";
}
export const fmtDate = (ms?: number | string) =>
  ms ? new Date(ms).toLocaleString("en-CA", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";

// refresh whenever files change on disk (this computer or the other one through Dropbox)
import { useEffect, useRef } from "react";
export function useFsChanged(fn: (m: { loc: Loc; dirs: string[] }) => void) {
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => dm.onChanged(m => ref.current(m)), []);
}
