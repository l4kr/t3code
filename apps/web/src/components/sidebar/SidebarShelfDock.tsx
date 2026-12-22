import { useGT } from "gt-react";
import { LayersIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { attachSidebarTree } from "../../lib/sidebarTree";
import { cn } from "../../lib/utils";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";
import { SidebarShelfCount, type SidebarShelfSplit } from "./SidebarListMarkers";

function ShelfDockCard(props: {
  className: string;
  tabs?: ReactNode;
  tabsAt?: "top" | "bottom";
  children: ReactNode;
}) {
  const tabs = props.tabs ? <div className="shrink-0 p-1">{props.tabs}</div> : null;
  return (
    <div
      ref={attachSidebarTree}
      data-testid="shelf-dock"
      className={cn("flex min-h-0 flex-col overflow-hidden", props.className)}
    >
      {props.tabsAt === "top" ? tabs : null}
      {props.children ? (
        <ScrollArea scrollFade className="max-h-[inherit] min-h-0 flex-1">
          <div className={cn("p-1", tabs && (props.tabsAt === "top" ? "pt-0" : "pb-0"))}>
            {props.children}
          </div>
        </ScrollArea>
      ) : null}
      {props.tabsAt === "top" ? null : tabs}
    </div>
  );
}

export function SidebarShelfDock(props: {
  host: HTMLElement;
  tabs?: ReactNode;
  children: ReactNode;
}) {
  if (props.host.hasAttribute("data-workspace-rail")) {
    return createPortal(
      <div className="order-1 flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          ref={attachSidebarTree}
          data-testid="shelf-dock"
          className="flex max-h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border/60 bg-sidebar p-1"
        >
          {props.children}
        </div>
      </div>,
      props.host,
    );
  }
  return createPortal(
    <ShelfDockCard className="dropdown-glass isolate rounded-2xl" tabs={props.tabs}>
      {props.children}
    </ShelfDockCard>,
    props.host,
  );
}

export function SidebarShelfDockButton(props: {
  host: HTMLElement | null;
  workingCount: number;
  routeThreadKey: string | null;
  tabs?: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const label = gt`Thread sections`;
  const [open, setOpen] = useState(false);
  const [openedAt, setOpenedAt] = useState(props.routeThreadKey);
  if (openedAt !== props.routeThreadKey) {
    setOpenedAt(props.routeThreadKey);
    setOpen(false);
  }
  const content = (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger render={<span className="flex shrink-0" />} label={label} side="bottom">
        <PopoverTrigger
          render={
            <Toggle
              data-shelf-dock-button=""
              className="shrink-0 [-webkit-app-region:no-drag]"
              pressed={open}
              aria-label={label}
              variant="ghost"
              size="sm"
            />
          }
        >
          <LayersIcon className="size-4" />
          {props.workingCount > 0 ? (
            <span data-running-count="" className="ms-1 text-xs tabular-nums">
              {props.workingCount}
            </span>
          ) : null}
        </PopoverTrigger>
      </SharedTooltipTrigger>
      <PopoverPopup
        role="dialog"
        aria-label={label}
        align="end"
        side="bottom"
        padding="none"
        className="w-(--thread-details-panel-width)"
      >
        <ShelfDockCard
          className="max-h-[min(36rem,calc(var(--available-height)-1rem))]"
          tabs={props.tabs}
          tabsAt="top"
        >
          {props.children}
        </ShelfDockCard>
      </PopoverPopup>
    </Popover>
  );
  return props.host ? createPortal(content, props.host) : content;
}

export function SidebarShelfDockSection(props: {
  shelf: "working" | "pull-request" | "snoozed" | "settled";
  label: string;
  count: number;
  split?: SidebarShelfSplit | undefined;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section data-shelf-section={props.shelf} aria-label={props.label}>
      <CollapsibleSectionHeader
        expanded={props.expanded}
        onClick={props.onToggle}
        data-sidebar-row={`shelf:${props.shelf}`}
        data-testid={`sidebar-${props.shelf}-shelf-toggle`}
        accessory={<SidebarShelfCount count={props.count} split={props.split} />}
      >
        {props.label}
      </CollapsibleSectionHeader>
      {props.expanded ? <ul className="flex flex-col gap-px pb-1">{props.children}</ul> : null}
    </section>
  );
}

export type SidebarDockShelf = "working" | "pull-request" | "snoozed" | "settled";

export function SidebarShelfDockTabs(props: {
  shelves: ReadonlyArray<{
    shelf: SidebarDockShelf;
    label: string;
    count: number;
    expanded: boolean;
  }>;
  onToggle: (shelf: SidebarDockShelf) => void;
}) {
  return (
    <div className="flex min-w-0 gap-0.5">
      {props.shelves.map((shelf) => (
        <button
          key={shelf.shelf}
          type="button"
          aria-expanded={shelf.expanded}
          data-sidebar-row={`shelf:${shelf.shelf}`}
          data-testid={`sidebar-${shelf.shelf}-shelf-toggle`}
          onClick={() => props.onToggle(shelf.shelf)}
          className={cn(
            "flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
            shelf.expanded
              ? "bg-sidebar-row-hover text-sidebar-foreground"
              : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
          )}
        >
          <span className="truncate">{shelf.label}</span>
          <span className="font-normal tabular-nums opacity-70">{shelf.count}</span>
        </button>
      ))}
    </div>
  );
}

export function SidebarShelfDockList(props: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={props.label} className="flex flex-col gap-px">
      {props.children}
    </ul>
  );
}
