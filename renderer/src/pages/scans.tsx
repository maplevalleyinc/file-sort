import { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, FolderInput, FolderSearch, Loader2, Merge, PencilLine, RefreshCw, ScanLine, Settings, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useNav } from "@/lib/nav";
import { useCfg } from "@/lib/cfg";
import { dm, errText, fileUrl, fmtDate, fmtSize, isPdf, useFsChanged, type FileEntry } from "@/lib/dm";
import { FileTile } from "@/components/files";
import { useFileOps } from "@/components/file-ops";
import { useContextMenu, type MenuItem } from "@/components/context-menu";
import { MainPdfMergeDialog, type MainMergePdf } from "@/components/documents/main-pdf-merge-dialog";

// New scans from ScanSnap land here: open, rename, merge, then file them into the right folder
export default function ScansPage() {
  const { go } = useNav();
  const { cfg } = useCfg();
  const { toast } = useToast();
  const [files, setFiles] = useState<FileEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeList, setMergeList] = useState<MainMergePdf[]>([]);
  const menu = useContextMenu();

  const load = useCallback(async () => {
    if (!cfg.scanFolder) return;
    try { const l = await dm.list("scan", ""); setFiles(l.files.sort((a, b) => b.mtime - a.mtime)); setErr(null); }
    catch (e) { setErr(errText(e)); }
  }, [cfg.scanFolder]);
  useEffect(() => { void load(); }, [load]);
  useFsChanged(m => { if (m.loc === "scan") void load(); });
  const { ops, element } = useFileOps(() => { setSel([]); void load(); });
  const pdfSel = useMemo(() => sel.filter(isPdf), [sel]);

  if (!cfg.scanFolder) return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="max-w-md rounded-xl border bg-card p-6 text-center shadow-sm">
        <ScanLine className="mx-auto mb-3 h-10 w-10 text-primary" />
        <h1 className="text-lg font-semibold">No scanner folder yet</h1>
        <p className="mt-2 text-sm text-muted-foreground">Pick the folder ScanSnap saves into, and new scans show up here by themselves, ready to name and file.</p>
        <Button className="mt-5" onClick={() => go({ page: "settings" })}><Settings className="mr-1.5 h-4 w-4" />Open Settings</Button>
      </div>
    </div>
  );

  const toggle = (name: string) => setSel(s => s.includes(name) ? s.filter(x => x !== name) : [...s, name]);
  const menuFor = (name: string): MenuItem[] => {
    const group = sel.includes(name) && sel.length > 1 ? sel : [name];
    return [
      { label: "Open", icon: <ExternalLink className="h-4 w-4" />, onClick: () => ops.open("scan", name) },
      { label: "File into…" + (group.length > 1 ? ` (${group.length})` : ""), icon: <FolderInput className="h-4 w-4" />, onClick: () => ops.move("scan", group) },
      { label: "Rename", icon: <PencilLine className="h-4 w-4" />, onClick: () => ops.rename("scan", name), disabled: group.length > 1 },
      { label: "Show in Explorer", icon: <FolderSearch className="h-4 w-4" />, onClick: () => ops.showInFolder("scan", name) },
      "sep",
      { label: "Delete" + (group.length > 1 ? ` (${group.length})` : ""), icon: <Trash2 className="h-4 w-4" />, danger: true, onClick: () => ops.del("scan", group) },
    ];
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b bg-card px-5 py-3">
        <div className="mr-auto">
          <h1 className="text-lg font-bold">Scan inbox</h1>
          <p className="text-xs text-muted-foreground">New scans from {cfg.scanName}. Click one to open it, right-click to rename or file it, or select several to merge or file together.</p>
        </div>
        {sel.length > 0 && <span className="text-sm font-semibold">{sel.length} selected</span>}
        <Button size="sm" disabled={!sel.length} onClick={() => ops.move("scan", sel)}><FolderInput className="mr-1.5 h-4 w-4" />File into…</Button>
        <Button size="sm" variant="outline" disabled={pdfSel.length < 2} onClick={() => { setMergeList(pdfSel.map(n => { const f = files?.find(x => x.name === n); return { id: n, name: n, size: f?.size || 0, version: f?.rev }; })); setMergeOpen(true); }}><Merge className="mr-1.5 h-4 w-4" />Merge</Button>
        <Button size="sm" variant="outline" disabled={!sel.length} className="text-destructive" onClick={() => ops.del("scan", sel)}><Trash2 className="mr-1.5 h-4 w-4" />Delete</Button>
        {sel.length > 0 && <Button size="sm" variant="ghost" onClick={() => setSel([])}>Clear</Button>}
        <Button size="icon" variant="ghost" title="Refresh" onClick={() => void load()}><RefreshCw className="h-4 w-4" /></Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-5">
        {err ? <div className="mx-auto mt-16 max-w-md text-center text-sm text-muted-foreground">{err}</div>
          : !files ? <div className="flex justify-center pt-20"><Loader2 className="h-7 w-7 animate-spin text-primary" /></div>
          : !files.length ? <div className="mx-auto mt-20 max-w-md text-center"><ScanLine className="mx-auto mb-3 h-10 w-10 text-muted-foreground" /><p className="font-semibold">All filed</p><p className="mt-1 text-sm text-muted-foreground">New scans show up here as soon as ScanSnap saves them.</p></div>
          : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-4">
              {files.map(f => { const i = sel.indexOf(f.name); return (
                <div key={f.name} className="flex flex-col gap-1.5">
                  <FileTile loc="scan" rel={f.name} f={f} selected={i >= 0} order={i >= 0 ? i + 1 : undefined} dragRels={() => sel.includes(f.name) ? sel : [f.name]}
                    sub={`${fmtDate(f.mtime)} · ${fmtSize(f.size)}`}
                    onClick={e => { if (e.ctrlKey || e.shiftKey || sel.length) toggle(f.name); else ops.open("scan", f.name); }}
                    onContext={e => menu.open(e, menuFor(f.name))} />
                  <div className="flex gap-1">
                    <Button size="sm" variant="outline" className="h-7 flex-1 px-2 text-xs" onClick={() => toggle(f.name)}>{i >= 0 ? "Unselect" : "Select"}</Button>
                    <Button size="sm" className="h-7 flex-1 px-2 text-xs" onClick={() => ops.move("scan", [f.name])}>File…</Button>
                  </div>
                </div>); })}
            </div>
          )}
      </div>
      {menu.element}
      {element}
      <MainPdfMergeDialog open={mergeOpen} onOpenChange={setMergeOpen} selectedPdfs={mergeList} onSelectionChange={setMergeList}
        loadPdfBytes={async p => new Uint8Array(await (await fetch(fileUrl("scan", p.id, p.version))).arrayBuffer())}
        saveOutput={async file => { await dm.create("scan", "", file.name, new Uint8Array(await file.arrayBuffer()), "Merged scans into"); toast({ title: "Scans merged", description: `${file.name} is in the inbox. The separate scans are still there; delete them if you don't need them.` }); }}
        onSuccess={() => { setSel([]); void load(); }} />
    </div>
  );
}
