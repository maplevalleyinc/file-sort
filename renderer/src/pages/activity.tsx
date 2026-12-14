import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dm, fmtDate, useFsChanged, type ActivityEntry } from "@/lib/dm";

// Who opened, saved, moved, renamed or deleted what, on both computers
export default function ActivityPage() {
  const [rows, setRows] = useState<ActivityEntry[] | null>(null);
  const [q, setQ] = useState("");
  const load = useCallback(async () => setRows(await dm.activity().catch(() => [])), []);
  useEffect(() => { void load(); }, [load]);
  useFsChanged(m => { if (m.loc === "root" && m.dirs.some(d => d.startsWith(".docmanager"))) void load(); });
  const shown = useMemo(() => { const w = q.toLowerCase().split(/\s+/).filter(Boolean); return (rows || []).filter(r => w.every(x => `${r.who} ${r.action} ${r.file} ${r.detail}`.toLowerCase().includes(x))); }, [rows, q]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b bg-card px-5 py-3">
        <div className="mr-auto"><h1 className="text-lg font-bold">Activity</h1><p className="text-xs text-muted-foreground">What you and the others did in this folder, newest first.</p></div>
        <div className="relative w-72"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" /><Input className="pl-8" placeholder="Filter by name, file or action" value={q} onChange={e => setQ(e.target.value)} /></div>
        <Button size="icon" variant="ghost" onClick={() => void load()}><RefreshCw className="h-4 w-4" /></Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-5">
        {!rows ? <div className="flex justify-center pt-20"><Loader2 className="h-7 w-7 animate-spin text-primary" /></div> : (
          <table className="w-full overflow-hidden rounded-lg border bg-card text-sm">
            <thead className="bg-muted/60 text-left text-xs uppercase tracking-wide text-muted-foreground"><tr><th className="px-4 py-2">When</th><th className="px-4 py-2">Who</th><th className="px-4 py-2">What</th><th className="px-4 py-2">File</th></tr></thead>
            <tbody className="divide-y">
              {shown.map((r, i) => (
                <tr key={i}><td className="whitespace-nowrap px-4 py-2 text-muted-foreground">{fmtDate(r.at)}</td><td className="px-4 py-2 font-medium">{r.who}</td><td className="px-4 py-2">{r.action}</td><td className="px-4 py-2"><span className="break-all">{r.file}</span>{r.detail && <span className="text-muted-foreground"> {r.detail}</span>}</td></tr>
              ))}
              {!shown.length && <tr><td colSpan={4} className="px-4 py-10 text-center text-muted-foreground">{rows.length ? "Nothing matches that filter." : "Nothing yet. Opening, saving, moving and filing documents shows up here."}</td></tr>}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
