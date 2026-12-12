import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { attachSidebarTree } from "../../lib/sidebarTree";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { ScrollArea } from "../ui/scroll-area";

export function SidebarShelfDock(props: { host: HTMLElement; children: ReactNode }) {
  return createPortal(
    <div
      ref={attachSidebarTree}
      data-testid="shelf-dock"
      className="dropdown-glass isolate flex min-h-0 flex-col overflow-hidden rounded-2xl p-1"
    >
      <ScrollArea scrollFade className="min-h-0">
        {props.children}
      </ScrollArea>
    </div>,
    props.host,
  );
}

export function SidebarShelfDockSection(props: {
  shelf: "working" | "pull-request" | "snoozed" | "settled";
  label: string;
  count: number;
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
        accessory={<span className="font-normal tabular-nums">{props.count}</span>}
      >
        {props.label}
      </CollapsibleSectionHeader>
      {props.expanded ? <ul className="flex flex-col gap-px pb-1">{props.children}</ul> : null}
    </section>
  );
}
