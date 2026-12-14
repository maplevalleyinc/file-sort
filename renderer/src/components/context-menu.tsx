import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export type MenuItem = { label: string; icon?: ReactNode; onClick: () => void; danger?: boolean; disabled?: boolean } | "sep";
type MenuState = { x: number; y: number; items: MenuItem[] } | null;

// Right-click menu for files and folders
export function useContextMenu() {
  const [menu, setMenu] = useState<MenuState>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("mousedown", close); window.addEventListener("keydown", key); window.addEventListener("blur", close); window.addEventListener("resize", close);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", key); window.removeEventListener("blur", close); window.removeEventListener("resize", close); };
  }, [menu]);
  const open = (e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault(); e.stopPropagation();
    const h = items.length * 34 + 12, w = 230;
    setMenu({ x: Math.min(e.clientX, window.innerWidth - w - 8), y: Math.min(e.clientY, window.innerHeight - h - 8), items });
  };
  const element = menu && (
    <div className="fixed z-50 min-w-[220px] rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg" style={{ left: menu.x, top: menu.y }} onMouseDown={e => e.stopPropagation()}>
      {menu.items.map((it, i) => it === "sep" ? <div key={i} className="my-1 h-px bg-border" /> : (
        <button key={i} disabled={it.disabled} onClick={() => { setMenu(null); it.onClick(); }}
          className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-40", it.danger && "text-destructive")}>
          <span className="flex w-4 justify-center">{it.icon}</span>{it.label}
        </button>
      ))}
    </div>
  );
  return { open, element };
}
