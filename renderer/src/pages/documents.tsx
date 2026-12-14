import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRightLeft, ChevronRight, Copy, ExternalLink, FilePlus2, FolderInput, FolderPlus, FolderSearch, Loader2, Merge,
  MousePointerClick, PencilLine, RefreshCw, Search, Trash2, Upload, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { useNav } from "@/lib/nav";
import { useCfg } from "@/lib/cfg";
import { dm, errText, fileUrl, fmtDate, fmtSize, isPdf, joinRel, parentOf, useFsChanged, type Listing, type SearchHit, type SearchStatus } from "@/lib/dm";
import { FolderTree } from "@/components/folder-tree";
import { FileIcon, FileTile, readDrag } from "@/components/files";
import { useFileOps } from "@/components/file-ops";
import { useContextMenu, type MenuItem } from "@/components/context-menu";
import { MainPdfMergeDialog, type MainMergePdf } from "@/components/documents/main-pdf-merge-dialog";

export default function DocumentsPage({ folder }: { folder: string }) {
  const { go } = useNav();
  const { cfg } = useCfg();
  const { toast } = useToast();
  const [list, setList] = useState<Listing | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<string[]>([]);           // selected paths, in the order they were picked
  const [selectMode, setSelectMode] = useState(false);
  const [q, setQ] = useState("");
  const [scope, setScope] = useState<"folder" | "all">("folder");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [status, setStatus] = useState<SearchStatus | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeList, setMergeList] = useState<MainMergePdf[]>([]);
  const [dropping, setDropping] = useState(false);
  const lastClicked = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const menu = useContextMenu();

  const load = useCallback(async () => {
    try { setList(await dm.list("root", folder)); setErr(null); }
    catch (e) { setErr(errText(e)); setList(null); }
  }, [folder]);
  useEffect(() => { setList(null); setSel([]); setSelectMode(false); void load(); }, [load]);
  useFsChanged(m => { if (m.loc === "root" && m.dirs.some(d => d === folder || parentOf(d) === folder || d.startsWith(folder ? folder + "/" : ""))) void load(); });
  const { ops, element: opsDialogs } = useFileOps(() => { setSel([]); void load(); if (hits) void runSearch(); });

  // ----- search -----
  useEffect(() => { void dm.searchStatus().then(setStatus).catch(() => {}); return dm.onSearchStatus(setStatus); }, []);
  const runSearch = useCallback(async () => {
    if (scope !== "all" || !q.trim()) { setHits(null); return; }
    setHits(await dm.search(q, ""));
  }, [q, scope]);
  useEffect(() => { const t = setTimeout(() => void runSearch(), 200); return () => clearTimeout(t); }, [runSearch, status?.done]);

  const visible = useMemo(() => {
    if (!list) return { files: [] };
    const words = scope === "folder" ? q.toLowerCase().split(/\s+/).filter(Boolean) : [];
    const ok = (n: string) => words.every(w => n.toLowerCase().includes(w));
    return { files: list.files.filter(f => ok(f.name)) };
  }, [list, q, scope]);
  const allRels = useMemo(() => visible.files.map(f => joinRel(folder, f.name)), [visible, folder]);

  // ----- selecting -----
  const click = (rel: string, e: React.MouseEvent, open: () => void) => {
    if (e.shiftKey && lastClicked.current) {
      const a = allRels.indexOf(lastClicked.current), b = allRels.indexOf(rel);
      if (a >= 0 && b >= 0) { const range = allRels.slice(Math.min(a, b), Math.max(a, b) + 1); setSel(s => [...s, ...range.filter(r => !s.includes(r))]); setSelectMode(true); return; }
    }
    if (selectMode || e.ctrlKey || e.metaKey) { setSel(s => s.includes(rel) ? s.filter(x => x !== rel) : [...s, rel]); lastClicked.current = rel; if (!selectMode) setSelectMode(true); return; }
    lastClicked.current = rel; open();
  };
  const dragRels = (rel: string) => () => sel.includes(rel) ? sel : [rel];
  const selPdfs = sel.filter(isPdf);

  const fileMenu = (rel: string, isFolder: boolean): MenuItem[] => {
    const group = sel.includes(rel) && sel.length > 1 ? sel : [rel];
    const n = group.length > 1 ? ` (${group.length})` : "";
    return [
      ...(isFolder ? [{ label: "Open", icon: <FolderInput className="h-4 w-4" />, onClick: () => go({ page: "docs", folder: rel }) }] :
        [{ label: isPdf(rel) ? "Open" : "Open in its program", icon: <ExternalLink className="h-4 w-4" />, onClick: () => ops.open("root", rel) },
         ...(isPdf(rel) ? [{ label: "Open in another program", icon: <ExternalLink className="h-4 w-4" />, onClick: () => ops.openOutside("root", rel) }] : [])]),
      "sep",
      { label: "Rename", icon: <PencilLine className="h-4 w-4" />, onClick: () => ops.rename("root", rel), disabled: group.length > 1 },
      { label: "Move to…" + n, icon: <ArrowRightLeft className="h-4 w-4" />, onClick: () => ops.move("root", group) },
      { label: "Copy to…" + n, icon: <Copy className="h-4 w-4" />, onClick: () => ops.copy("root", group) },
      { label: "Show in Explorer", icon: <FolderSearch className="h-4 w-4" />, onClick: () => ops.showInFolder("root", rel) },
      "sep",
      { label: "Delete" + n, icon: <Trash2 className="h-4 w-4" />, danger: true, onClick: () => ops.del("root", group) },
    ];
  };

  const folderMenu = (rel: string): MenuItem[] => [
    { label: "New folder inside", icon: <FolderPlus className="h-4 w-4" />, onClick: () => ops.mkdir(rel) },
    { label: "Show in Explorer", icon: <FolderSearch className="h-4 w-4" />, onClick: () => ops.showInFolder("root", rel) },
    ...(rel ? ["sep" as const,
      { label: "Rename", icon: <PencilLine className="h-4 w-4" />, onClick: () => ops.rename("root", rel) },
      { label: "Move to…", icon: <ArrowRightLeft className="h-4 w-4" />, onClick: () => ops.move("root", [rel]) },
      { label: "Copy to…", icon: <Copy className="h-4 w-4" />, onClick: () => ops.copy("root", [rel]) },
      "sep" as const,
      { label: "Delete folder", icon: <Trash2 className="h-4 w-4" />, danger: true, onClick: () => ops.del("root", [rel]) }] : []),
  ];

  const importDropped = async (files: FileList | File[]) => {
    try {
      const r = await dm.importFiles(files, "root", folder);
      if (r.done.length) toast({ title: `Added ${r.done.length === 1 ? "“" + r.done[0] + "”" : r.done.length + " files"}` });
      if (r.skipped.length) toast({ title: `${r.skipped.length} not added`, description: `Already in this folder: ${r.skipped.slice(0, 4).join(", ")}`, variant: "destructive" });
      void load();
    } catch (e) { toast({ title: "Couldn't add the files", description: errText(e), variant: "destructive" }); }
  };

  const crumbs = folder ? folder.split("/") : [];
  const searchingAll = scope === "all" && q.trim();
  return (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-72 shrink-0 flex-col border-r bg-card/60">
        <div className="border-b px-4 py-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Folders</div>
        <div className="min-h-0 flex-1 overflow-auto p-2">
          <FolderTree loc="root" rootLabel={cfg.rootName} selected={folder} onSelect={r => go({ page: "docs", folder: r })} onDropItems={(d, p) => ops.drop(d, p)} onContext={(e, r) => menu.open(e, folderMenu(r))} />
        </div>
      </aside>

      <section className="relative flex min-w-0 flex-1 flex-col"
        onDragOver={e => { if (e.dataTransfer.types.includes("Files") && !e.dataTransfer.types.includes("application/x-dm")) { e.preventDefault(); setDropping(true); } }}
        onDragLeave={e => { if (e.currentTarget === e.target) setDropping(false); }}
        onDrop={e => { setDropping(false); if (readDrag(e)) return; if (e.dataTransfer.files.length) { e.preventDefault(); void importDropped(e.dataTransfer.files); } }}>
        <header className="shrink-0 space-y-3 border-b bg-card px-5 py-3">
          <div className="flex flex-wrap items-center gap-1 text-sm">
            <button className="rounded px-1.5 py-0.5 font-semibold hover:bg-muted" onClick={() => go({ page: "docs", folder: "" })}>{cfg.rootName}</button>
            {crumbs.map((c, i) => (
              <span key={i} className="flex items-center gap-1"><ChevronRight className="h-4 w-4 text-muted-foreground" />
                <button className={cn("rounded px-1.5 py-0.5 hover:bg-muted", i === crumbs.length - 1 && "font-semibold")} onClick={() => go({ page: "docs", folder: crumbs.slice(0, i + 1).join("/") })}>{c}</button></span>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[260px] flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input value={q} onChange={e => setQ(e.target.value)} placeholder={scope === "all" ? "Search all folders: names and words inside PDFs" : "Filter this folder by name"} className="pl-8 pr-8" />
              {q && <button className="absolute right-2 top-2.5 text-muted-foreground hover:text-foreground" onClick={() => setQ("")}><X className="h-4 w-4" /></button>}
            </div>
            <div className="flex rounded-md border p-0.5 text-sm">
              <button className={cn("rounded px-2.5 py-1", scope === "folder" && "bg-primary text-primary-foreground")} onClick={() => setScope("folder")}>This folder</button>
              <button className={cn("rounded px-2.5 py-1", scope === "all" && "bg-primary text-primary-foreground")} onClick={() => setScope("all")}>Everywhere</button>
            </div>
            <div className="mx-1 h-6 w-px bg-border" />
            <Button variant="outline" size="sm" onClick={() => ops.mkdir(folder)}><FolderPlus className="mr-1.5 h-4 w-4" />New folder</Button>
            <Button variant="outline" size="sm" onClick={() => fileInput.current?.click()}><Upload className="mr-1.5 h-4 w-4" />Add files</Button>
            <Button variant={selectMode ? "default" : "outline"} size="sm" onClick={() => { setSelectMode(m => !m); setSel([]); }}><MousePointerClick className="mr-1.5 h-4 w-4" />{selectMode ? "Cancel" : "Select"}</Button>
            <Button variant="outline" size="sm" disabled={selPdfs.length < 2} onClick={() => { setMergeList(selPdfs.map(r => { const f = list?.files.find(x => joinRel(folder, x.name) === r); return { id: r, name: f?.name || r, size: f?.size || 0, version: f?.rev }; })); setMergeOpen(true); }}><Merge className="mr-1.5 h-4 w-4" />Merge{selPdfs.length > 1 ? ` (${selPdfs.length})` : ""}</Button>
            <Button variant="outline" size="sm" onClick={() => go({ page: "blank", folder, back: { page: "docs", folder } })}><FilePlus2 className="mr-1.5 h-4 w-4" />Blank page</Button>
            <Button variant="ghost" size="icon" title="Refresh" onClick={() => void load()}><RefreshCw className="h-4 w-4" /></Button>
            <input ref={fileInput} type="file" multiple hidden onChange={e => { if (e.target.files?.length) void importDropped(Array.from(e.target.files)); e.target.value = ""; }} />
          </div>
          {sel.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md bg-primary/10 px-3 py-1.5 text-sm">
              <b>{sel.length} selected</b>
              <Button size="sm" variant="ghost" onClick={() => ops.move("root", sel)}><ArrowRightLeft className="mr-1.5 h-4 w-4" />Move to…</Button>
              <Button size="sm" variant="ghost" onClick={() => ops.copy("root", sel)}><Copy className="mr-1.5 h-4 w-4" />Copy to…</Button>
              <Button size="sm" variant="ghost" className="text-destructive" onClick={() => ops.del("root", sel)}><Trash2 className="mr-1.5 h-4 w-4" />Delete</Button>
              <Button size="sm" variant="ghost" onClick={() => setSel([])}>Clear</Button>
              <span className="text-muted-foreground">Tip: Ctrl-click or Shift-click to pick more. Drag onto a folder to move.</span>
            </div>
          )}
        </header>

        <div className="min-h-0 flex-1 overflow-auto p-5" onClick={e => { if (e.target === e.currentTarget && !selectMode) setSel([]); }}>
          {searchingAll ? (
            <SearchResults hits={hits} status={status} q={q}
              onOpen={h => h.isDir ? go({ page: "docs", folder: h.rel }) : ops.open("root", h.rel)}
              onFolder={h => go({ page: "docs", folder: h.isDir ? h.rel : h.folder })}
              onMenu={(e, h) => menu.open(e, fileMenu(h.rel, h.isDir))} />
          ) : err ? (
            <div className="mx-auto mt-16 max-w-md rounded-lg border bg-card p-6 text-center"><p className="font-semibold">This folder can't be opened</p><p className="mt-1 text-sm text-muted-foreground">{err}</p><Button className="mt-4" onClick={() => go({ page: "docs", folder: "" })}>Go to the top folder</Button></div>
          ) : !list ? (
            <div className="flex justify-center pt-20"><Loader2 className="h-7 w-7 animate-spin text-primary" /></div>
          ) : !visible.files.length ? (
            <div className="mx-auto mt-16 max-w-md text-center text-muted-foreground">{q ? `No files in this folder match “${q}”. Try Everywhere to search all folders and inside PDFs.` : list.folders.length ? "No files in this folder. Its subfolders are in the list on the left." : "This folder is empty. Drag files here from Explorer, or use Add files."}</div>
          ) : (
            <div className="space-y-5">
              <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-4">
                {visible.files.map(f => { const rel = joinRel(folder, f.name); const i = sel.indexOf(rel); return (
                  <FileTile key={rel} loc="root" rel={rel} f={f} selected={i >= 0} order={i >= 0 ? i + 1 : undefined} dragRels={dragRels(rel)}
                    sub={`${fmtSize(f.size)} · ${fmtDate(f.mtime)}`}
                    onClick={e => click(rel, e, () => ops.open("root", rel))}
                    onContext={e => menu.open(e, fileMenu(rel, false))} />); })}
              </div>
            </div>
          )}
        </div>
        {dropping && <div className="pointer-events-none absolute inset-3 flex items-center justify-center rounded-xl border-4 border-dashed border-primary bg-primary/10 text-lg font-semibold text-primary">Drop to add to {folder ? folder.split("/").pop() : cfg.rootName}. Nothing gets replaced.</div>}
      </section>
      {menu.element}
      {opsDialogs}
      <MainPdfMergeDialog open={mergeOpen} onOpenChange={setMergeOpen} selectedPdfs={mergeList} onSelectionChange={setMergeList}
        loadPdfBytes={async p => new Uint8Array(await (await fetch(fileUrl("root", p.id, p.version))).arrayBuffer())}
        saveOutput={async file => { await dm.create("root", folder, file.name, new Uint8Array(await file.arrayBuffer()), "Merged PDFs into"); toast({ title: "PDFs merged", description: `${file.name} was made in this folder. The originals weren't changed.` }); }}
        onSuccess={() => { setSel([]); setSelectMode(false); void load(); }} />
    </div>
  );
}

function SearchResults({ hits, status, q, onOpen, onFolder, onMenu }: { hits: SearchHit[] | null; status: SearchStatus | null; q: string; onOpen: (h: SearchHit) => void; onFolder: (h: SearchHit) => void; onMenu: (e: React.MouseEvent, h: SearchHit) => void }) {
  const reading = status && (status.state === "reading" || status.state === "scanning");
  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-3 text-sm text-muted-foreground">
        {hits ? `${hits.filter(h => !h.isDir).length >= 300 ? "300+" : hits.filter(h => !h.isDir).length} found for “${q}” in all folders` : "Searching…"}
        {reading && <span className="ml-2 rounded bg-amber-100 px-2 py-0.5 text-amber-800">Still reading PDFs for the first time{status!.total ? `: ${status!.done} of ${status!.total}` : "…"} Results get more complete as it goes.</span>}
      </div>
      <div className="divide-y rounded-lg border bg-card">
        {(hits || []).filter(h => !h.isDir).map(h => (
          <div key={h.rel} className="flex cursor-pointer items-start gap-3 px-4 py-2.5 hover:bg-muted/60" onClick={() => onOpen(h)} onContextMenu={e => onMenu(e, h)}>
            <FileIcon name={h.isDir ? "folder" : h.name} className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{h.name}</div>
              <div className="truncate text-xs text-muted-foreground">{h.folder ? h.folder.split("/").join(" › ") : "Top folder"}{h.mtime ? " · " + fmtDate(h.mtime) : ""}</div>
              {h.snippet && <div className="mt-1 line-clamp-2 text-xs text-foreground/80">{h.snippet}</div>}
            </div>
            <Button size="sm" variant="ghost" onClick={e => { e.stopPropagation(); onFolder(h); }}>Show folder</Button>
          </div>
        ))}
        {hits && !hits.some(h => !h.isDir) && <div className="px-4 py-8 text-center text-sm text-muted-foreground">No file names or PDF text match “{q}”.{reading ? " Some PDFs haven't been read yet." : ""}</div>}
      </div>
    </div>
  );
}
