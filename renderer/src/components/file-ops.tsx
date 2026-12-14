import { useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { useNav } from "@/lib/nav";
import { useCfg } from "@/lib/cfg";
import { baseName, dm, errText, isPdf, joinRel, parentOf, type Loc } from "@/lib/dm";
import { ConfirmDialog, NameDialog, PickFolderDialog, type DragPayload } from "@/components/files";

type Dlg =
  | { kind: "rename"; loc: Loc; rel: string }
  | { kind: "move" | "copy"; loc: Loc; rels: string[] }
  | { kind: "delete"; loc: Loc; rels: string[] }
  | { kind: "mkdir"; dir: string }
  | null;

// Rename, move, copy, delete, new folder and open, shared by Documents, Scan inbox and search results
export function useFileOps(onDone: () => void) {
  const { toast } = useToast();
  const { route, go } = useNav();
  const { cfg } = useCfg();
  const [dlg, setDlg] = useState<Dlg>(null);
  const where = (rel: string) => (rel ? rel.split("/").join(" › ") : cfg.rootName);

  const many = async (loc: Loc, rels: string[], fn: (rel: string) => Promise<unknown>, verb: string, dest?: string) => {
    let ok = 0; const errs: string[] = [];
    for (const r of rels) { try { await fn(r); ok++; } catch (e) { errs.push(`${baseName(r)}: ${errText(e)}`); } }
    if (ok) toast({ title: `${verb} ${ok === 1 ? "“" + baseName(rels.find(Boolean) || "") + "”" : ok + " items"}${dest !== undefined ? " to " + where(dest) : ""}` });
    if (errs.length) toast({ title: `${errs.length} couldn't be ${verb.toLowerCase()}`, description: errs.slice(0, 3).join("\n"), variant: "destructive" });
    onDone();
  };

  const ops = {
    open(loc: Loc, rel: string) {
      if (isPdf(rel)) dm.openPdf(loc, rel).catch(e => toast({ title: "Couldn't open it", description: errText(e), variant: "destructive" }));
      else dm.openExternal(loc, rel).catch(e => toast({ title: "Couldn't open it", description: errText(e), variant: "destructive" }));
    },
    openOutside(loc: Loc, rel: string) { dm.openExternal(loc, rel).catch(e => toast({ title: "Couldn't open it", description: errText(e), variant: "destructive" })); },
    showInFolder(loc: Loc, rel: string) { void dm.showInFolder(loc, rel); },
    rename: (loc: Loc, rel: string) => setDlg({ kind: "rename", loc, rel }),
    move: (loc: Loc, rels: string[]) => setDlg({ kind: "move", loc, rels }),
    copy: (loc: Loc, rels: string[]) => setDlg({ kind: "copy", loc, rels }),
    del: (loc: Loc, rels: string[]) => setDlg({ kind: "delete", loc, rels }),
    mkdir: (dir: string) => setDlg({ kind: "mkdir", dir }),
    // dropped onto a folder in the tree or grid
    drop(destRel: string, p: DragPayload) {
      const rels = p.rels.filter(r => p.loc !== "root" || (parentOf(r) !== destRel && r !== destRel && !destRel.startsWith(r + "/")));
      if (rels.length) void many(p.loc, rels, r => dm.move(p.loc, r, "root", destRel), p.loc === "scan" ? "Filed" : "Moved", destRel);
    },
  };

  const close = () => setDlg(null);
  const element = (
    <>
      <NameDialog open={dlg?.kind === "rename"} title="Rename" label="New name" okLabel="Rename" selectStem
        initial={dlg?.kind === "rename" ? baseName(dlg.rel) : ""}
        onClose={close}
        onOk={async v => {
          if (dlg?.kind !== "rename") return;
          let name = v; const old = baseName(dlg.rel);
          const oldExt = old.includes(".") ? old.slice(old.lastIndexOf(".")) : "";
          if (oldExt && !name.toLowerCase().endsWith(oldExt.toLowerCase()) && !name.includes(".")) name += oldExt;   // keep .pdf if it was left off
          try { await dm.rename(dlg.loc, dlg.rel, name); toast({ title: `Renamed to “${name}”` }); close(); onDone(); }
          catch (e) { toast({ title: "Couldn't rename it", description: errText(e), variant: "destructive" }); }
        }} />
      <NameDialog open={dlg?.kind === "mkdir"} title="New folder" description={dlg?.kind === "mkdir" ? "In " + where(dlg.dir) : ""} label="Folder name" okLabel="Create folder" initial="New folder"
        onClose={close}
        onOk={async v => {
          if (dlg?.kind !== "mkdir") return;
          try { const r = await dm.mkdir("root", dlg.dir, v); toast({ title: `Folder “${r.name}” created` }); close(); onDone(); }
          catch (e) { toast({ title: "Couldn't make the folder", description: errText(e), variant: "destructive" }); }
        }} />
      <PickFolderDialog open={dlg?.kind === "move" || dlg?.kind === "copy"}
        title={dlg?.kind === "copy" ? "Copy to…" : dlg?.kind === "move" && dlg.loc === "scan" ? "File into…" : "Move to…"}
        description={dlg && "rels" in dlg ? (dlg.rels.length === 1 ? baseName(dlg.rels[0]) : dlg.rels.length + " items") : ""}
        okLabel={dlg?.kind === "copy" ? "Copy here" : dlg?.kind === "move" && dlg.loc === "scan" ? "File here" : "Move here"}
        initial={dlg && "rels" in dlg && dlg.loc === "root" ? parentOf(dlg.rels[0]) : (route.page === "docs" ? route.folder : "") || ""}
        onClose={close}
        onOk={async dest => {
          if (!dlg || !("rels" in dlg)) return;
          const d = dlg; close();
          if (d.kind === "copy") await many(d.loc, d.rels, r => dm.copy(d.loc, r, "root", dest), "Copied", dest);
          else await many(d.loc, d.rels, r => dm.move(d.loc, r, "root", dest), d.loc === "scan" ? "Filed" : "Moved", dest);
        }} />
      <ConfirmDialog open={dlg?.kind === "delete"} danger okLabel="Delete"
        title={dlg?.kind === "delete" && dlg.rels.length > 1 ? `Delete ${dlg.rels.length} items?` : "Delete this?"}
        description={<>{dlg?.kind === "delete" && dlg.rels.length === 1 ? <b>{baseName(dlg.rels[0])}</b> : null} goes to the Recycle Bin on this computer, and Dropbox keeps a copy in its deleted files for a while, so it can be brought back.</>}
        onClose={close}
        onOk={async () => { if (dlg?.kind !== "delete") return; const d = dlg; close(); await many(d.loc, d.rels, r => dm.trash(d.loc, r), "Deleted"); }} />
    </>
  );
  return { ops, element };
}

export const relIn = joinRel;
