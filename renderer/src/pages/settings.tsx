import { useEffect, useState } from "react";
import { FolderOpen, Monitor, Moon, RefreshCw, Search, Sun, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { useCfg } from "@/lib/cfg";
import { dm, errText, type SearchStatus } from "@/lib/dm";
import { getTheme, setTheme, type Theme } from "@/lib/theme";

function Card({ icon: I, title, children, className }: { icon: typeof User; title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("flex flex-col gap-3 rounded-xl border bg-card p-5 shadow-sm", className)}>
      <div className="flex items-center gap-2 font-semibold"><I className="h-4 w-4 text-primary" />{title}</div>
      {children}
    </section>
  );
}

// Everything on one screen: you, your folder, the look, updates and search
export default function SettingsPage({ onSaved }: { onSaved: () => Promise<void> }) {
  const { cfg } = useCfg();
  const { toast } = useToast();
  const [name, setName] = useState(cfg.name);
  const [root, setRoot] = useState(cfg.root);
  const [busy, setBusy] = useState(false);
  const [theme, setThemeState] = useState<Theme>(getTheme());
  const [st, setSt] = useState<SearchStatus | null>(null);
  useEffect(() => { void dm.searchStatus().then(setSt).catch(() => {}); return dm.onSearchStatus(setSt); }, []);
  const changed = name.trim() !== cfg.name || root !== cfg.root;
  const save = async () => {
    setBusy(true);
    try { await dm.saveCfg({ name, root, scanFolder: null }); await onSaved(); toast({ title: "Settings saved" }); }
    catch (e) { toast({ title: "Couldn't save", description: errText(e), variant: "destructive" }); }
    finally { setBusy(false); }
  };
  const searchText = !st || st.state === "off" ? "Starts once a folder is set."
    : st.state === "ready" ? `Ready: ${st.files ?? 0} files and folders known.`
    : st.state === "scanning" ? "Looking through the folders…"
    : `Reading PDFs the first time: ${st.done} of ${st.total}.`;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="mx-auto w-full max-w-4xl px-6 py-6">
        <div className="mb-5 flex items-baseline gap-3">
          <h1 className="text-2xl font-bold">Settings</h1>
          <span className="text-sm text-muted-foreground">For this computer only · FileSort {cfg.version}</span>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <Card icon={User} title="You and your folder" className="md:row-span-2">
            <label className="grid gap-1 text-sm"><span className="text-muted-foreground">Your name (shown to the others)</span>
              <Input value={name} onChange={e => setName(e.target.value)} /></label>
            <div className="grid gap-1 text-sm">
              <span className="text-muted-foreground">Documents folder</span>
              <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2"><FolderOpen className="h-4 w-4 shrink-0 text-amber-500" /><span className="truncate" title={root}>{root}</span></div>
              <div><Button variant="outline" size="sm" onClick={async () => { const p = await dm.pickFolder("Choose the documents folder", root); if (p) setRoot(p); }}>Choose another folder…</Button></div>
            </div>
            <div className="mt-auto flex items-center gap-3 pt-2">
              <Button onClick={save} disabled={busy || !changed || !name.trim()}>Save</Button>
              {!changed && <span className="text-xs text-muted-foreground">Nothing changed</span>}
            </div>
          </Card>
          <Card icon={theme === "dark" ? Moon : theme === "light" ? Sun : Monitor} title="Look">
            <div className="grid grid-cols-3 gap-2">
              {([["light", "Light", Sun], ["dark", "Dark", Moon], ["system", "Like Windows", Monitor]] as const).map(([v, label, I]) => (
                <button key={v} onClick={() => { setTheme(v); setThemeState(v); }}
                  className={cn("flex flex-col items-center gap-1.5 rounded-lg border px-2 py-3 text-sm transition hover:bg-muted", theme === v && "border-primary bg-primary/10 font-semibold text-primary")}>
                  <I className="h-5 w-5" />{label}
                </button>
              ))}
            </div>
          </Card>
          <Card icon={RefreshCw} title="Updates">
            <div className="flex items-center gap-3 text-sm">
              <span className="flex-1 text-muted-foreground">Checks by itself and offers to restart when a new version is ready.</span>
              <Button variant="outline" size="sm" onClick={() => void dm.checkUpdate()}>Check now</Button>
            </div>
          </Card>
          <Card icon={Search} title="Search inside PDFs" className="md:col-span-2">
            <p className="text-sm text-muted-foreground">{searchText} PDF text is read once and kept on this computer. Words in scanned PDFs can only be found if the scan was made searchable (text recognition).</p>
          </Card>
        </div>
      </div>
    </div>
  );
}
