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

function ShelfDockCard(props: { className: string; children: ReactNode }) {
  return (
    <div
      ref={attachSidebarTree}
      data-testid="shelf-dock"
      className={cn("flex min-h-0 flex-col overflow-hidden", props.className)}
    >
      <ScrollArea scrollFade className="max-h-[inherit] min-h-0">
        <div className="p-1">{props.children}</div>
      </ScrollArea>
    </div>
  );
}

export function SidebarShelfDock(props: { host: HTMLElement; children: ReactNode }) {
  return createPortal(
    <ShelfDockCard className="dropdown-glass isolate rounded-2xl">{props.children}</ShelfDockCard>,
    props.host,
  );
}

export function SidebarShelfDockButton(props: {
  host: HTMLElement;
  workingCount: number;
  routeThreadKey: string | null;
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
  return createPortal(
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger render={<span className="flex shrink-0" />} label={label} side="bottom">
        <PopoverTrigger
          render={
            <Toggle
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
            <span className="ms-1 text-xs tabular-nums">{props.workingCount}</span>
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
        <ShelfDockCard className="max-h-[min(36rem,calc(var(--available-height)-1rem))]">
          {props.children}
        </ShelfDockCard>
      </PopoverPopup>
    </Popover>,
    props.host,
  );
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
    <section aria-label={props.label}>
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
