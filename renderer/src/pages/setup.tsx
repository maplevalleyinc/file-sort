import { useEffect, useState } from "react";
import { FolderOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { dm, errText } from "@/lib/dm";
import logo from "@/assets/logo.png";

// First run on each computer: who you are and which folder to show
export function FolderSettings({ initial, submitLabel, onDone }: { initial?: { name: string; root: string | null }; submitLabel: string; onDone: () => void | Promise<void> }) {
  const [name, setName] = useState(initial?.name || "");
  const [root, setRoot] = useState<string | null>(initial?.root || null);
  const [dropbox, setDropbox] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { dm.defaults().then(d => { setDropbox(d.dropbox); if (!initial) setName(n => n || d.name); }).catch(() => {}); }, [initial]);
  const save = async () => {
    setErr(""); setBusy(true);
    try { await dm.saveCfg({ name, root: root || "", scanFolder: null }); await onDone(); }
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
          <img src={logo} alt="" className="h-12 w-12" />
          <div><h1 className="text-2xl font-bold">Set up FileSort</h1><p className="text-sm text-muted-foreground">This is saved on this computer only. You can change it later in Settings.</p></div>
        </div>
        <FolderSettings submitLabel="Open my documents" onDone={onDone} />
      </div>
    </div>
  );
}
