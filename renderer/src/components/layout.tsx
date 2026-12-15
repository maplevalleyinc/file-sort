import { ReactNode, useEffect, useState } from "react";
import { Activity, Files, RefreshCw, Settings } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useNav, type Route } from "@/lib/nav";
import { useCfg } from "@/lib/cfg";
import { dm } from "@/lib/dm";
import logo from "@/assets/logo.png";

export function AppLayout({ children }: { children: ReactNode }) {
  const { route, go } = useNav();
  const { cfg } = useCfg();
  // only Documents on the rail; Activity and Settings are in the menu under your initial
  const items: { name: string; page: Route["page"]; icon: typeof Files; badge?: number; to: Route }[] = [
    { name: "Documents", page: "docs", icon: Files, to: { page: "docs", folder: sessionFolder() } },
  ];
  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-background">
      <div className="z-20 flex h-full w-16 shrink-0 flex-col items-center justify-between border-r border-sidebar-border bg-sidebar py-4 text-sidebar-foreground shadow-sm">
        <div className="flex w-full flex-col items-center gap-6">
          <button onClick={() => go({ page: "docs", folder: "" })} className="h-11 w-11" title="FileSort">
            <img src={logo} alt="FileSort" className="h-11 w-11" draggable={false} />
          </button>
          <nav className="mt-4 flex w-full flex-col gap-3 px-2">
            {items.map(it => {
              const active = route.page === it.page;
              return (
                <Tooltip key={it.name} delayDuration={0}>
                  <TooltipTrigger asChild>
                    <button onClick={() => go(it.to)} className={cn("relative flex h-12 w-12 items-center justify-center rounded-xl transition-colors",
                      active ? "bg-[hsl(var(--sidebar-active))] text-[hsl(var(--sidebar-deep))] shadow-md" : "text-sidebar-foreground/75 hover:bg-white/10 hover:text-sidebar-foreground")}>
                      <it.icon className="h-5 w-5" />
                      {!!it.badge && <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-orange-500 px-1 text-center text-[11px] font-bold leading-5 text-white">{it.badge > 99 ? "99+" : it.badge}</span>}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="right" sideOffset={12} className="font-medium">{it.name}{it.badge ? ` (${it.badge} waiting)` : ""}</TooltipContent>
                </Tooltip>
              );
            })}
          </nav>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className={cn("relative flex h-10 w-10 items-center justify-center rounded-full bg-[hsl(var(--brand-accent))] text-sm font-bold text-[hsl(var(--sidebar-deep))] shadow-sm outline-none ring-offset-2 transition hover:ring-2 hover:ring-primary/40 focus-visible:ring-2 focus-visible:ring-primary",
              ["activity", "settings"].includes(route.page) && "ring-2 ring-primary")} title={cfg.name}>
              {(cfg.name || "?").charAt(0).toUpperCase()}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="end" sideOffset={12} className="w-60">
            <DropdownMenuLabel className="font-normal">
              <div className="font-semibold">{cfg.name}</div>
              <div className="truncate text-xs text-muted-foreground">{cfg.rootName}</div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => go({ page: "activity" })}><Activity className="mr-2 h-4 w-4" />Activity</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => go({ page: "settings" })}><Settings className="mr-2 h-4 w-4" />Settings</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void dm.checkUpdate()}><RefreshCw className="mr-2 h-4 w-4" />Check for updates</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">{children}</main>
    </div>
  );
}
function sessionFolder() { try { return sessionStorage.getItem("dm:folder") || ""; } catch { return ""; } }
