import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useGT } from "gt-react";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { ScrollArea } from "../ui/scroll-area";

export function SidebarWorkingDock(props: {
  host: HTMLElement;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  return createPortal(
    <section
      aria-label={gt({ context: "sidebar section" })`Working`}
      data-testid="working-dock"
      className="dropdown-glass isolate flex min-h-0 flex-col overflow-hidden rounded-2xl p-1"
    >
      {props.expanded ? (
        <ScrollArea scrollFade className="min-h-0">
          <ul className="flex flex-col gap-px pb-1">{props.children}</ul>
        </ScrollArea>
      ) : null}
      <CollapsibleSectionHeader
        expanded={props.expanded}
        onClick={props.onToggle}
        data-testid="sidebar-working-shelf-toggle"
        accessory={<span className="font-normal tabular-nums">{props.count}</span>}
      >
        {gt({ context: "sidebar section" })`Working`}
      </CollapsibleSectionHeader>
    </section>,
    props.host,
  );
}
