import { useEffect, useRef, useState, type ReactNode } from "react";
import { File, FileImage, FileSpreadsheet, FileText, Folder, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { cachedPageCount, getPdfThumbnail } from "@/lib/pdf-thumbnails";
import { FolderTree } from "@/components/folder-tree";
import { useCfg } from "@/lib/cfg";
import { dm, fileUrl, isPdf, type FileEntry, type Loc } from "@/lib/dm";

// ---------- dragging files onto folders ----------
export type DragPayload = { loc: Loc; rels: string[] };
export function writeDrag(e: React.DragEvent, p: DragPayload) { e.dataTransfer.setData("application/x-dm", JSON.stringify(p)); e.dataTransfer.effectAllowed = "copyMove"; }
export function readDrag(e: React.DragEvent): DragPayload | null { try { const t = e.dataTransfer.getData("application/x-dm"); return t ? JSON.parse(t) : null; } catch { return null; } }

// ---------- tiles ----------
export function FileIcon({ name, className }: { name: string; className?: string }) {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  if (ext === "pdf") return <FileText className={cn("text-red-500", className)} />;
  if (["xls", "xlsx", "xlsm", "csv"].includes(ext)) return <FileSpreadsheet className={cn("text-green-600", className)} />;
  if (["png", "jpg", "jpeg", "gif", "bmp", "tif", "tiff", "heic"].includes(ext)) return <FileImage className={cn("text-sky-500", className)} />;
  if (["doc", "docx", "rtf", "txt"].includes(ext)) return <FileText className={cn("text-blue-600", className)} />;
  return <File className={cn("text-muted-foreground", className)} />;
}

// the first page, shown like a sheet of paper on a light desk
function Thumb({ loc, rel, f, onPages }: { loc: Loc; rel: string; f: FileEntry; onPages?: (n: number | null) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setUrl(null); setFailed(false);
    if (!isPdf(f.name)) return;
    let alive = true;
    const el = ref.current; if (!el) return;
    const io = new IntersectionObserver(ents => {
      if (!ents.some(x => x.isIntersecting)) return;
      io.disconnect();
      getPdfThumbnail(`${loc}:${rel}`, f.rev, fileUrl(loc, rel, f.rev)).then(u => {
        if (!alive) return;
        setUrl(u);
        if (!onPages) return;
        const n = cachedPageCount(`${loc}:${rel}`, f.rev);
        if (n) onPages(n); else dm.pages(loc, rel, f.rev).then(x => alive && onPages(x)).catch(() => {});
      }).catch(() => alive && setFailed(true));
    }, { rootMargin: "300px" });
    io.observe(el);
    return () => { alive = false; io.disconnect(); };
  }, [loc, rel, f.rev, f.name]);
  return (
    <div ref={ref} className="flex h-full w-full items-center justify-center">
      {url
        ? <img src={url} alt="" draggable={false} className="max-h-full max-w-full rounded-[2px] bg-white object-contain shadow-[0_1px_2px_rgba(15,23,42,.12),0_6px_16px_rgba(15,23,42,.14)] transition-transform duration-200 group-hover:-translate-y-0.5" />
        : <div className="flex aspect-[8.5/11] h-[86%] items-center justify-center rounded-[2px] bg-white shadow-[0_1px_2px_rgba(15,23,42,.10),0_6px_16px_rgba(15,23,42,.10)]">
            <FileIcon name={f.name} className={cn("h-12 w-12", !failed && isPdf(f.name) && "animate-pulse opacity-40")} />
          </div>}
    </div>
  );
}

const TYPE_TAG: Record<string, string> = { pdf: "bg-red-600", xls: "bg-green-700", xlsx: "bg-green-700", xlsm: "bg-green-700", csv: "bg-green-700", doc: "bg-blue-700", docx: "bg-blue-700", png: "bg-sky-600", jpg: "bg-sky-600", jpeg: "bg-sky-600" };

export function FileTile({ loc, rel, f, selected, order, onClick, onDoubleClick, onContext, dragRels, sub }: {
  loc: Loc; rel: string; f: FileEntry; selected: boolean; order?: number; sub?: ReactNode;
  onClick: (e: React.MouseEvent) => void; onDoubleClick?: () => void; onContext?: (e: React.MouseEvent) => void; dragRels: () => string[];
}) {
  const [pages, setPages] = useState<number | null>(null);
  const ext = (f.ext || f.name.split(".").pop() || "").toLowerCase();
  const stem = f.name.replace(/\.[^.]+$/, "");
  return (
    <div
      className={cn("group relative flex cursor-pointer flex-col rounded-xl p-2 transition-colors hover:bg-white hover:shadow-[0_2px_12px_rgba(15,23,42,.10)] dark:hover:bg-white/5",
        selected && "bg-primary/10 ring-2 ring-primary hover:bg-primary/10")}
      onClick={onClick} onDoubleClick={onDoubleClick} onContextMenu={onContext}
      draggable onDragStart={e => writeDrag(e, { loc, rels: dragRels() })}
      title={f.name}
    >
      <div className="relative aspect-[5/6] w-full overflow-hidden rounded-lg bg-gradient-to-b from-slate-100 to-slate-200/80 p-3 dark:from-slate-800 dark:to-slate-900">
        <Thumb loc={loc} rel={rel} f={f} onPages={setPages} />
        {ext && <span className={cn("absolute bottom-2 left-2 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow-sm", TYPE_TAG[ext] || "bg-slate-500")}>{ext}</span>}
        {pages !== null && <span className="absolute bottom-2 right-2 rounded-full bg-slate-900/70 px-2 py-0.5 text-[11px] font-semibold text-white">{pages} {pages === 1 ? "page" : "pages"}</span>}
        {f.lock && <span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-semibold text-white shadow"><Lock className="h-3 w-3" />{f.lock.by}</span>}
        {order !== undefined && <span className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground shadow ring-2 ring-white">{order}</span>}
      </div>
      <div className="mt-2 px-1 text-center">
        <div className="line-clamp-2 break-words text-[13px] font-semibold leading-snug text-foreground">{stem}</div>
        {sub && <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{sub}</div>}
      </div>
    </div>
  );
}

export function FolderTile({ name, onOpen, onContext, onDropItems, dragRels, loc }: { name: string; loc: Loc; onOpen: () => void; onContext?: (e: React.MouseEvent) => void; onDropItems: (p: DragPayload) => void; dragRels: () => string[] }) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={cn("flex cursor-pointer items-center gap-2 rounded-lg border bg-card px-3 py-2.5 shadow-sm hover:bg-muted/60", over && "bg-primary/15 ring-2 ring-primary")}
      onClick={onOpen} onContextMenu={onContext} title={name}
      draggable onDragStart={e => writeDrag(e, { loc, rels: dragRels() })}
      onDragOver={e => { if (e.dataTransfer.types.includes("application/x-dm")) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={e => { setOver(false); const p = readDrag(e); if (p) { e.preventDefault(); e.stopPropagation(); onDropItems(p); } }}
    >
      <Folder className="h-5 w-5 shrink-0 fill-amber-200 text-amber-500" />
      <span className="truncate text-sm font-medium">{name}</span>
    </div>
  );
}

// ---------- small dialogs ----------
export function NameDialog({ open, title, description, label, initial, selectStem, okLabel, onOk, onClose }: {
  open: boolean; title: string; description?: string; label: string; initial: string; selectStem?: boolean; okLabel: string;
  onOk: (v: string) => Promise<void> | void; onClose: () => void;
}) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setV(initial);
    setTimeout(() => { const el = ref.current; if (!el) return; el.focus(); const dot = initial.lastIndexOf("."); el.setSelectionRange(0, selectStem && dot > 0 ? dot : initial.length); }, 30);
  }, [open, initial, selectStem]);
  const ok = async () => { if (!v.trim()) return; setBusy(true); try { await onOk(v.trim()); } finally { setBusy(false); } };
  return (
    <Dialog open={open} onOpenChange={o => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
        <div className="grid gap-2"><Label htmlFor="nd">{label}</Label><Input id="nd" ref={ref} value={v} onChange={e => setV(e.target.value)} onKeyDown={e => { if (e.key === "Enter") void ok(); }} /></div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={ok} disabled={busy || !v.trim()}>{okLabel}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PickFolderDialog({ open, title, description, okLabel, initial, onOk, onClose, extra }: {
  open: boolean; title: string; description?: string; okLabel: string; initial?: string; extra?: ReactNode;
  onOk: (rel: string) => Promise<void> | void; onClose: () => void;
}) {
  const { cfg } = useCfg();
  const [sel, setSel] = useState(initial || "");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setSel(initial || ""); }, [open, initial]);
  return (
    <Dialog open={open} onOpenChange={o => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
        {extra}
        <div className="max-h-[50vh] min-h-[240px] overflow-auto rounded-md border p-2">
          <FolderTree loc="root" rootLabel={cfg.rootName} selected={sel} onSelect={setSel} compact />
        </div>
        <div className="truncate text-sm text-muted-foreground">To: <b className="text-foreground">{cfg.rootName}{sel ? " › " + sel.split("/").join(" › ") : ""}</b></div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={busy} onClick={async () => { setBusy(true); try { await onOk(sel); } finally { setBusy(false); } }}>{okLabel}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ConfirmDialog({ open, title, description, okLabel, danger, onOk, onClose }: { open: boolean; title: string; description: ReactNode; okLabel: string; danger?: boolean; onOk: () => Promise<void> | void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={o => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription asChild><div>{description}</div></DialogDescription></DialogHeader>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button variant={danger ? "destructive" : "default"} disabled={busy} onClick={async () => { setBusy(true); try { await onOk(); } finally { setBusy(false); } }}>{okLabel}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
