import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ExternalLink, Loader2, Lock, ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PdfEditor } from "@/components/pdf-editor/PdfEditor";
import type { PdfEditorHandle } from "@/components/pdf-editor/types";
import { useToast } from "@/hooks/use-toast";
import { useNav, type Route } from "@/lib/nav";
import { useCfg } from "@/lib/cfg";
import { baseName, dm, errText, fileUrl, parentOf, type Loc } from "@/lib/dm";

// Open a PDF: take the edit lock if nobody else has it, otherwise show it read-only.
// Saving only goes through if the file is still the version that was opened.
export default function EditorPage({ loc, rel, back, standalone }: { loc: Loc; rel: string; back: Route; standalone?: boolean }) {
  const { go } = useNav();
  const { cfg } = useCfg();
  const { toast } = useToast();
  const editorRef = useRef<PdfEditorHandle>(null);
  const [info, setInfo] = useState<{ rev: string; hash: string } | null>(null);
  const [mode, setMode] = useState<"edit" | "locked" | null>(null);
  const [lockedBy, setLockedBy] = useState<string | undefined>();
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const hashRef = useRef<string>("");
  const locked = useRef(false);
  const name = baseName(rel);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const st = await dm.stat(loc, rel);
        const l = await dm.lock(loc, rel);
        if (!alive) { if (l.ok) void dm.unlock(loc, rel); return; }
        hashRef.current = st.hash; locked.current = l.ok;
        setInfo({ rev: st.rev, hash: st.hash });
        setMode(l.ok ? "edit" : "locked"); setLockedBy(l.by);
      } catch (e) { if (alive) setErr(errText(e)); }
    })();
    return () => { alive = false; if (locked.current) void dm.unlock(loc, rel); };
  }, [loc, rel]);

  // read-only because someone else has it: check now and then, and switch to editing once they close it
  useEffect(() => {
    if (mode !== "locked") return;
    const t = setInterval(async () => {
      try {
        const l = await dm.lock(loc, rel);
        if (!l.ok) { setLockedBy(l.by); return; }
        const st = await dm.stat(loc, rel);
        hashRef.current = st.hash; locked.current = true;
        setInfo({ rev: st.rev, hash: st.hash }); setMode("edit");
        toast({ title: `${lockedBy || "They"} closed it. You can edit now.`, description: "Showing their latest saved version." });
      } catch { /* try again next time */ }
    }, 8000);
    return () => clearInterval(t);
  }, [mode, loc, rel, lockedBy, toast]);

  const leave = useCallback(async () => {
    if (locked.current) { locked.current = false; await dm.unlock(loc, rel); }
    if (standalone) await dm.closeWindow(); else go(back);
  }, [back, go, loc, rel, standalone]);
  // the window's X: ask about unsaved marks first, then close just this PDF
  const leaveRef = useRef(leave); leaveRef.current = leave;
  useEffect(() => { document.title = `${name} - FileSort`; }, [name]);
  useEffect(() => dm.onCloseRequest(() => { if (editorRef.current) editorRef.current.requestClose(); else void leaveRef.current(); }), []);

  const saveCopy = async (file: File) => {
    const stem = name.replace(/\.pdf$/i, "");
    const r = await dm.create(loc, parentOf(rel), `${stem} (${cfg.name}'s changes ${new Date().toLocaleDateString("en-CA")}).pdf`, new Uint8Array(await file.arrayBuffer()), "Saved a copy of");
    toast({ title: "Saved as a copy", description: `${r.name} is next to the original.` });
  };

  const onSave = async (file: File, how: "progress" | "close") => {
    setSaving(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      try {
        const st = await dm.save(loc, rel, bytes, hashRef.current);
        hashRef.current = st.hash;
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === "CONFLICT" || code === "GONE") {
          await saveCopy(file);
          toast({ title: "The original wasn't replaced", description: errText(e) + " Your version was saved as a copy instead.", variant: "destructive" });
          if (how === "close") await leave();
          return;
        }
        throw e;
      }
      toast({ title: how === "close" ? "Saved and closed" : "Saved", description: name });
      if (how === "close") await leave();
    } catch (e) {
      toast({ title: "Save failed", description: errText(e), variant: "destructive" });
      throw e;
    } finally { setSaving(false); }
  };
  const onSaveOutput = async (file: File) => {
    const r = await dm.create(loc, parentOf(rel), file.name, new Uint8Array(await file.arrayBuffer()), "Split pages into");
    toast({ title: "PDF made", description: `${r.name} was saved next to the original.` });
  };

  if (err) return (
    <div className="flex h-[100dvh] items-center justify-center bg-muted/20 p-6">
      <div className="max-w-md rounded-lg border bg-card p-6 text-center shadow-sm">
        <h1 className="text-lg font-semibold">This PDF can't be opened</h1>
        <p className="mt-2 text-sm text-muted-foreground">{err}</p>
        <Button className="mt-5" onClick={() => void leave()}>{standalone ? "Close" : "Back"}</Button>
      </div>
    </div>
  );
  if (!info || !mode) return <div className="flex h-[100dvh] items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  return (
    <div className="flex h-[100dvh] flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b bg-card px-3 shadow-sm">
        <Button variant="ghost" size="sm" onClick={() => editorRef.current ? editorRef.current.requestClose() : void leave()}>{standalone ? <><X className="mr-1.5 h-4 w-4" />Close</> : <><ArrowLeft className="mr-1.5 h-4 w-4" />Back</>}</Button>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{name}</div>
          <div className="truncate text-xs text-muted-foreground">{loc === "scan" ? "Scan inbox" : cfg.rootName}{parentOf(rel) ? " › " + parentOf(rel).split("/").join(" › ") : ""}</div>
        </div>
        {mode === "edit"
          ? <span className="flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800"><ShieldCheck className="h-3.5 w-3.5" />You're editing. Others see it as busy.</span>
          : <span className="flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-800"><Lock className="h-3.5 w-3.5" />{lockedBy} has this open. Read only.</span>}
        <Button variant="ghost" size="sm" title="Open in another PDF program" onClick={() => dm.openExternal(loc, rel).catch(e => toast({ title: "Couldn't open it", description: errText(e), variant: "destructive" }))}><ExternalLink className="h-4 w-4" /></Button>
      </header>
      <div className="min-h-0 flex-1">
        <PdfEditor ref={editorRef}
          fileId={`${loc}:${rel}`} fileName={name} revision={info.rev} recoveryScope={cfg.name}
          sourceUrl={fileUrl(loc, rel, info.rev)} mode={mode} lockedBy={lockedBy} isSaving={saving}
          onSave={onSave} onSaveOutput={onSaveOutput} onDiscardAndClose={leave} />
      </div>
    </div>
  );
}
