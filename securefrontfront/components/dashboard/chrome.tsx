import { BadgeCheck, Plus, Search, ShieldCheck, User, type LucideIcon } from "lucide-react";
import type { TabId } from "./types";
import { PersonAvatar } from "./artwork";

interface NavItem {
  id: TabId;
  label: string;
  icon: LucideIcon;
}

export const NAV_ITEMS: NavItem[] = [
  { id: "Deals", label: "Deals", icon: ShieldCheck },
  { id: "Check", label: "Check a seller", icon: Search },
  { id: "Profile", label: "Profile", icon: User },
];

interface SidebarProps {
  activeTab: TabId;
  dealCount: number;
  profileName: string;
  onNavigate: (tab: TabId) => void;
  onNewDeal: () => void;
}

/** Desktop (>=768px) fixed left sidebar. */
export function DesktopSidebar({ activeTab, dealCount, profileName, onNavigate, onNewDeal }: SidebarProps) {
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-[250px] shrink-0 flex-col border-r border-edge-soft bg-[#141615] px-4 py-6 md:flex">
      <div className="mb-6 flex items-center gap-3 px-2">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-accent/30 bg-accent/15">
          <ShieldCheck className="h-5 w-5 text-accent" strokeWidth={2.2} />
        </div>
        <div>
          <div className="text-[16px] font-bold leading-none tracking-tight text-fg">Secure Ship</div>
          <div className="mt-1 text-[11px] text-fg-faint">Protected Nigerian Escrow</div>
        </div>
      </div>

      <button
        type="button"
        onClick={onNewDeal}
        className="mb-6 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-[14px] font-bold text-accent-ink transition hover:bg-accent-hover active:scale-[0.99]"
      >
        <Plus className="h-4 w-4 stroke-[2.5]" />
        <span>New deal</span>
      </button>

      <nav aria-label="Sidebar navigation" className="flex-1 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => onNavigate(item.id)}
              className={`relative flex w-full cursor-pointer items-center justify-between rounded-xl px-3 py-2.5 text-[14px] font-medium transition active:scale-[0.99] ${
                active
                  ? "bg-edge-soft text-accent"
                  : "text-fg-muted hover:bg-surface hover:text-fg"
              }`}
            >
              {active && (
                <span aria-hidden="true" className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-accent" />
              )}
              <span className="flex items-center gap-3">
                <Icon className={`h-[19px] w-[19px] ${active ? "text-accent" : "text-fg-faint"}`} strokeWidth={2} />
                <span>{item.label}</span>
              </span>
              {item.id === "Deals" && (
                <span
                  className={`rounded-md px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                    active ? "bg-accent/15 text-accent" : "bg-surface-3 text-fg-muted"
                  }`}
                >
                  {dealCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <button
        type="button"
        onClick={() => onNavigate("Profile")}
        aria-label={`Open profile, signed in as ${profileName}`}
        className="flex cursor-pointer items-center gap-3 rounded-2xl border border-edge bg-surface-2 p-3 text-left transition hover:bg-surface-3 active:scale-[0.99]"
      >
        <PersonAvatar person={profileName} size="md" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-bold text-fg">{profileName}</div>
          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-accent">
            <BadgeCheck className="h-3.5 w-3.5 shrink-0" />
            <span>Building trust</span>
          </div>
        </div>
      </button>
    </aside>
  );
}

interface MobileNavProps {
  activeTab: TabId;
  onNavigate: (tab: TabId) => void;
  onNewDeal: () => void;
}

/** Mobile (<768px) floating action button + fixed bottom navigation. */
export function MobileChrome({ activeTab, onNavigate, onNewDeal }: MobileNavProps) {
  return (
    <>
      <button
        type="button"
        onClick={onNewDeal}
        aria-label="Start a new deal"
        className="fixed bottom-[calc(76px+env(safe-area-inset-bottom))] right-5 z-30 flex h-[54px] w-[54px] cursor-pointer items-center justify-center rounded-full bg-accent text-accent-ink shadow-pop transition hover:bg-accent-hover active:scale-95 md:hidden"
      >
        <Plus className="h-[26px] w-[26px] stroke-[2.4]" />
      </button>

      <nav
        aria-label="Mobile bottom navigation"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-edge-soft bg-base/95 backdrop-blur-md md:hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="grid h-16 grid-cols-3 items-center">
          {NAV_ITEMS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onNavigate(tab.id)}
                className="flex h-full cursor-pointer flex-col items-center justify-center gap-1"
              >
                <Icon className={`h-[21px] w-[21px] transition ${active ? "text-accent" : "text-fg-faint"}`} strokeWidth={2} />
                <span className={`text-[11px] font-medium leading-none transition ${active ? "text-accent" : "text-fg-faint"}`}>
                  {tab.id === "Check" ? "Check" : tab.label}
                </span>
                <span aria-hidden="true" className={`mt-[1px] h-1 w-1 rounded-full ${active ? "bg-accent" : "bg-transparent"}`} />
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
}
