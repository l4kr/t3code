import type { LucideIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import type { PressureTone } from "./machineActivity.logic";

const TONE_TEXT = { error: "text-destructive", warning: "text-warning" } as const;

export function MachineMeter(props: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly percent: number;
  readonly value: string;
  readonly tone: PressureTone;
}) {
  const percent = Math.max(0, Math.min(100, Math.round(props.percent)));
  const Icon = props.icon;
  return (
    <span
      role="meter"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={props.value}
      data-tone={props.tone ?? undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 tabular-nums",
        props.tone !== null && TONE_TEXT[props.tone],
      )}
    >
      <Icon aria-hidden className="size-3" />
      {percent}%
    </span>
  );
}
