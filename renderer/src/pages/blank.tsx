import { useEffect, useRef, useState } from "react";
import { PDFDocument } from "pdf-lib";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PdfEditor } from "@/components/pdf-editor/PdfEditor";
import type { PdfEditorHandle } from "@/components/pdf-editor/types";
import { PickFolderDialog } from "@/components/files";
import { useToast } from "@/hooks/use-toast";
import { useNav, type Route } from "@/lib/nav";
import { useCfg } from "@/lib/cfg";
import { dm, errText } from "@/lib/dm";

type Pending = { file: File; resolve: () => void; reject: (e: unknown) => void };

// A new blank Letter page to write on, saved as a new PDF in a folder you pick
export default function BlankPage({ folder, back }: { folder: string; back: Route }) {
  const { go } = useNav();
  const { cfg } = useCfg();
  const { toast } = useToast();
  const editorRef = useRef<PdfEditorHandle>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [name, setName] = useState("");
  const [id] = useState(() => "blank:" + Date.now());

  useEffect(() => {
    let u: string | null = null;
    (async () => {
      const doc = await PDFDocument.create();
      doc.addPage([612, 792]);
      u = URL.createObjectURL(new Blob([await doc.save() as BlobPart], { type: "application/pdf" }));
      setUrl(u);
    })();
    return () => { if (u) URL.revokeObjectURL(u); };
  }, []);

  const requestSave = (file: File) => new Promise<void>((resolve, reject) => { setName(""); setPending({ file, resolve, reject }); });
  const cancel = () => { pending?.reject(new DOMException("Save canceled", "AbortError")); setPending(null); };

  if (!url) return <div className="flex h-[100dvh] items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  return (
    <div className="flex h-[100dvh] flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b bg-card px-3 shadow-sm">
        <Button variant="ghost" size="sm" onClick={() => editorRef.current?.requestClose()}><ArrowLeft className="mr-1.5 h-4 w-4" />Back</Button>
        <div className="font-semibold">Blank page</div>
        <div className="text-sm text-muted-foreground">Write on it, then Save to pick a name and folder.</div>
      </header>
      <div className="min-h-0 flex-1">
        <PdfEditor ref={editorRef} fileId={id} fileName="Untitled.pdf" revision="new" recoveryScope={cfg.name} sourceUrl={url}
          mode="edit" isSaving={!!pending} onSave={file => requestSave(file)} onSaveOutput={file => requestSave(file)} onDiscardAndClose={() => go(back)} />
      </div>
      <PickFolderDialog open={!!pending} title="Save the new PDF" okLabel="Save" initial={folder}
        extra={<div className="grid gap-2"><Label htmlFor="bn">File name</Label><Input id="bn" autoFocus value={name} placeholder="e.g. Order 1042 Smith" onChange={e => setName(e.target.value)} /></div>}
        onClose={cancel}
        onOk={async dest => {
          if (!pending) return;
          const n = (name.trim() || "Untitled").replace(/\.pdf$/i, "") + ".pdf";
          try {
            await dm.create("root", dest, n, new Uint8Array(await pending.file.arrayBuffer()), "Made a new PDF");
            toast({ title: "Saved", description: `${n} is in ${dest ? dest.split("/").pop() : cfg.rootName}.` });
            pending.resolve(); setPending(null);
            go({ page: "docs", folder: dest });
          } catch (e) { toast({ title: "Couldn't save it", description: errText(e), variant: "destructive" }); }
        }} />
    </div>
  );
}
