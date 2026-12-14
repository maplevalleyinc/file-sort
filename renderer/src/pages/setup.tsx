import { useEffect, useState } from "react";
import { FileText, FolderOpen, ScanLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { dm, errText } from "@/lib/dm";

// First run on each computer: who you are, which folder to show, and (optionally) where ScanSnap saves
export function FolderSettings({ initial, submitLabel, onDone }: { initial?: { name: string; root: string | null; scanFolder: string | null }; submitLabel: string; onDone: () => void | Promise<void> }) {
  const [name, setName] = useState(initial?.name || "");
  const [root, setRoot] = useState<string | null>(initial?.root || null);
  const [scan, setScan] = useState<string | null>(initial?.scanFolder || null);
  const [dropbox, setDropbox] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { dm.defaults().then(d => { setDropbox(d.dropbox); if (!initial) setName(n => n || d.name); }).catch(() => {}); }, [initial]);
  const save = async () => {
    setErr(""); setBusy(true);
    try { await dm.saveCfg({ name, root: root || "", scanFolder: scan }); await onDone(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <div className="grid gap-5">
      <section className="grid gap-2 rounded-xl border bg-card p-5 shadow-sm">
        <Label htmlFor="nm" className="text-base font-semibold">Your name</Label>
        <Input id="nm" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Sam" />
        <p className="text-sm text-muted-foreground">Shown to the other person when you have a file open, and in the activity list.</p>
      </section>
      <section className="grid gap-2 rounded-xl border bg-card p-5 shadow-sm">
        <div className="flex items-center gap-2 text-base font-semibold"><FolderOpen className="h-5 w-5 text-primary" />Documents folder</div>
        <p className="text-sm text-muted-foreground">The folder this program shows, usually a folder in your Dropbox. Everything in it and its subfolders shows up here.</p>
        <div className="break-all rounded-md bg-muted/60 px-3 py-2 text-sm">{root || "Not chosen yet"}</div>
        <div><Button variant="outline" onClick={async () => { const p = await dm.pickFolder("Choose the documents folder", root || dropbox); if (p) setRoot(p); }}>Choose folder…</Button></div>
      </section>
      <section className="grid gap-2 rounded-xl border bg-card p-5 shadow-sm">
        <div className="flex items-center gap-2 text-base font-semibold"><ScanLine className="h-5 w-5 text-primary" />ScanSnap folder <span className="text-sm font-normal text-muted-foreground">(optional)</span></div>
        <p className="text-sm text-muted-foreground">The folder ScanSnap saves new scans into. New scans show up in the Scan inbox, ready to name and file.</p>
        <div className="break-all rounded-md bg-muted/60 px-3 py-2 text-sm">{scan || "Not set"}</div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={async () => { const p = await dm.pickFolder("Choose the folder ScanSnap saves into", scan || root || dropbox); if (p) setScan(p); }}>Choose folder…</Button>
          {scan && <Button variant="ghost" onClick={() => setScan(null)}>Don't use a scanner folder</Button>}
        </div>
      </section>
      <div className="flex items-center gap-3">
        <Button size="lg" onClick={save} disabled={busy}>{submitLabel}</Button>
        {err && <span className="text-sm font-medium text-destructive">{err}</span>}
      </div>
    </div>
  );
}

export default function SetupPage({ onDone }: { onDone: () => Promise<void> }) {
  return (
    <div className="h-[100dvh] overflow-auto bg-background">
      <div className="mx-auto max-w-2xl px-6 py-10">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary text-primary-foreground"><FileText className="h-6 w-6" /></div>
          <div><h1 className="text-2xl font-bold">Set up FileSort</h1><p className="text-sm text-muted-foreground">This is saved on this computer only. You can change it later in Settings.</p></div>
        </div>
        <FolderSettings submitLabel="Open my documents" onDone={onDone} />
      </div>
    </div>
  );
}
