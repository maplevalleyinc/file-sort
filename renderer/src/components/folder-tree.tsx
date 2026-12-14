import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Folder, FolderOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { dm, joinRel, parentOf, useFsChanged, type Loc } from "@/lib/dm";
import { readDrag, type DragPayload } from "@/components/files";

type Props = {
  loc: Loc;
  rootLabel: string;
  selected: string;
  onSelect: (rel: string) => void;
  onDropItems?: (destRel: string, p: DragPayload) => void;
  onContext?: (e: React.MouseEvent, rel: string) => void;
  compact?: boolean;
};

type NodeProps = {
  rel: string; name: string; depth: number;
  kids: Record<string, string[] | undefined>; open: Record<string, boolean>; selected: string;
  toggle: (rel: string) => void; select: (rel: string) => void;
  onDropItems?: (destRel: string, p: DragPayload) => void;
  onContext?: (e: React.MouseEvent, rel: string) => void;
};

// One folder row. It is its own steady component, so the row stays put while the list refreshes
// (otherwise a click could get lost when Dropbox changes something at the same moment).
const TreeNode = memo(function TreeNode(p: NodeProps) {
  const { rel, name, depth, kids, open, selected } = p;
  const [over, setOver] = useState(false);
  const isOpen = !!open[rel], sel = selected === rel, children = kids[rel];
  const empty = children !== undefined && children.length === 0;
  return (
    <div>
      <div
        className={cn("group flex cursor-pointer items-center gap-1 rounded-md py-1 pr-2 text-sm", sel ? "bg-primary/10 font-semibold text-primary" : "hover:bg-muted", over && "bg-primary/20 ring-2 ring-primary")}
        style={{ paddingLeft: 4 + depth * 14 }}
        onClick={() => p.select(rel)}
        onContextMenu={p.onContext ? e => p.onContext!(e, rel) : undefined}
        onDragOver={e => { if (p.onDropItems && e.dataTransfer.types.includes("application/x-dm")) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setOver(true); } }}
        onDragLeave={() => setOver(false)}
        onDrop={e => { setOver(false); const d = readDrag(e); if (d && p.onDropItems) { e.preventDefault(); p.onDropItems(rel, d); } }}
        title={name}
      >
        <span
          role="button"
          aria-label={isOpen ? "Close folder" : "Open folder"}
          className={cn("-my-1 flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-black/10", empty && "invisible")}
          onMouseDown={e => { e.preventDefault(); e.stopPropagation(); p.toggle(rel); }}
          onClick={e => e.stopPropagation()}
        >
          {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </span>
        {isOpen ? <FolderOpen className="h-4 w-4 shrink-0 text-amber-500" /> : <Folder className="h-4 w-4 shrink-0 text-amber-500" />}
        <span className="truncate">{name}</span>
      </div>
      {isOpen && children && children.map(c => (
        <TreeNode key={c} {...p} rel={joinRel(rel, c)} name={c} depth={depth + 1} />
      ))}
    </div>
  );
});

// Folder tree on the left: folders load when opened, and refresh when something changes on disk
export function FolderTree({ loc, rootLabel, selected, onSelect, onDropItems, onContext, compact }: Props) {
  const [kids, setKids] = useState<Record<string, string[] | undefined>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({ "": true });
  const kidsRef = useRef(kids); kidsRef.current = kids;

  const load = useCallback(async (rel: string) => {
    try {
      const names = (await dm.folders(loc, rel)).map(x => x.name);
      setKids(k => (JSON.stringify(k[rel]) === JSON.stringify(names) ? k : { ...k, [rel]: names }));
    } catch { setKids(k => ({ ...k, [rel]: [] })); }
  }, [loc]);
  useEffect(() => { void load(""); }, [load]);

  // open the branches leading to the selected folder
  useEffect(() => {
    const parts = selected ? selected.split("/") : [];
    const want = [""];
    for (let i = 1; i < parts.length; i++) want.push(parts.slice(0, i).join("/"));
    setOpen(o => { const n = { ...o }; for (const w of want) n[w] = true; return n; });
    for (const w of want) if (kidsRef.current[w] === undefined) void load(w);
  }, [selected, load]);

  useFsChanged(m => {
    if (m.loc !== loc) return;
    const todo = new Set<string>();
    for (const d of m.dirs) for (const k of [d, parentOf(d)]) if (kidsRef.current[k] !== undefined) todo.add(k);
    for (const k of todo) void load(k);
  });

  const toggle = useCallback((rel: string) => {
    setOpen(o => ({ ...o, [rel]: !o[rel] }));
    if (kidsRef.current[rel] === undefined) void load(rel);
  }, [load]);
  const select = useCallback((rel: string) => {
    onSelect(rel);
    setOpen(o => (o[rel] ? o : { ...o, [rel]: true }));
    if (kidsRef.current[rel] === undefined) void load(rel);
  }, [onSelect, load]);

  return (
    <div className={cn("select-none", compact ? "text-sm" : "")}>
      <TreeNode rel="" name={rootLabel} depth={0} kids={kids} open={open} selected={selected} toggle={toggle} select={select} onDropItems={onDropItems} onContext={onContext} />
    </div>
  );
}
