import { useEffect, useRef, useState, type ReactNode } from "react";
import { File, FileImage, FileSpreadsheet, FileText, Folder, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { getPdfThumbnail } from "@/lib/pdf-thumbnails";
import { FolderTree } from "@/components/folder-tree";
import { useCfg } from "@/lib/cfg";
import { fileUrl, isPdf, type FileEntry, type Loc } from "@/lib/dm";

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

function Thumb({ loc, rel, f }: { loc: Loc; rel: string; f: FileEntry }) {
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
      getPdfThumbnail(`${loc}:${rel}`, f.rev, fileUrl(loc, rel, f.rev)).then(u => alive && setUrl(u)).catch(() => alive && setFailed(true));
    }, { rootMargin: "300px" });
    io.observe(el);
    return () => { alive = false; io.disconnect(); };
  }, [loc, rel, f.rev, f.name]);
  return (
    <div ref={ref} className="flex h-full w-full items-center justify-center overflow-hidden bg-white">
      {url ? <img src={url} alt="" className="h-full w-full object-contain" draggable={false} /> : <FileIcon name={f.name} className={cn("h-12 w-12", !failed && isPdf(f.name) && "opacity-40")} />}
    </div>
  );
}

export function FileTile({ loc, rel, f, selected, order, onClick, onDoubleClick, onContext, dragRels, sub }: {
  loc: Loc; rel: string; f: FileEntry; selected: boolean; order?: number; sub?: ReactNode;
  onClick: (e: React.MouseEvent) => void; onDoubleClick?: () => void; onContext?: (e: React.MouseEvent) => void; dragRels: () => string[];
}) {
  return (
    <div
      className={cn("group relative flex cursor-pointer flex-col overflow-hidden rounded-lg border bg-card shadow-sm transition hover:shadow-md", selected && "ring-2 ring-primary")}
      onClick={onClick} onDoubleClick={onDoubleClick} onContextMenu={onContext}
      draggable onDragStart={e => writeDrag(e, { loc, rels: dragRels() })}
      title={f.name}
    >
      <div className="aspect-[4/5] w-full border-b"><Thumb loc={loc} rel={rel} f={f} /></div>
      <div className="px-2 py-1.5">
        <div className="line-clamp-2 break-words text-[13px] font-medium leading-tight">{f.name}</div>
        {sub && <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{sub}</div>}
      </div>
      {f.lock && <div className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-semibold text-white shadow"><Lock className="h-3 w-3" />{f.lock.by}</div>}
      {order !== undefined && <div className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground shadow">{order}</div>}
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
