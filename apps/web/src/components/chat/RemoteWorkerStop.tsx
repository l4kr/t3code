import type { remoteWorkerInterrupt } from "@t3tools/client-runtime/state/thread-subagents";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { SendHorizontalIcon, SquareIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

export function RemoteWorkerStop({
  target,
  label,
  title,
}: {
  target: NonNullable<ReturnType<typeof remoteWorkerInterrupt>>;
  label: string;
  title: string;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope);
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn);
  const [busy, setBusy] = useState(false);
  const m = useMessages();
  const steer = useAtomCommand(threadEnvironment.steerWorker, { reportFailure: false });
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  if (!canOperate) return null;
  const stop = async () => {
    setBusy(true);
    const result = await interrupt(target);
    setBusy(false);
    if (result._tag === "Failure")
      toastManager.add({ type: "error", title: gt`Could not interrupt worker on ${{ label }}` });
  };
  const send = async () => {
    if (busy || !draft.trim()) return;
    setBusy(true);
    const result = await steer({
      environmentId: target.environmentId,
      input: { ...target.input, text: draft },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Failed to send message.`,
        description: errorDisplayMessage(squashAtomCommandFailure(result), m) ?? title,
      });
      return;
    }
    setOpen(false);
    setDraft("");
    toastManager.add({
      type: "success",
      title: gt`Steer · waiting to be read`,
      description: title,
    });
  };
  return (
    <div className="flex items-center gap-0.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              data-subagent-action=""
              variant="ghost"
              size="icon-micro"
              aria-label={gt`Steer message` + " · " + title}
              title={gt`Steer message`}
              disabled={busy}
            />
          }
        >
          <SendHorizontalIcon aria-hidden />
        </PopoverTrigger>
        <PopoverPopup side="left" width="md" padding="compact">
          <div className="flex flex-col gap-2">
            <div className="truncate text-sm font-medium">
              {title} · {label}
            </div>
            <Textarea
              rows={3}
              size="sm"
              aria-label={gt`Steer message`}
              value={draft}
              disabled={busy}
              onChange={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            <div className="flex justify-end gap-1">
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{gt`Cancel`}</Button>
              <Button
                size="sm"
                disabled={busy || !draft.trim()}
                onClick={() => void send()}
              >{gt`Send message`}</Button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
      <Button
        data-subagent-action=""
        variant="ghost"
        size="icon-micro"
        aria-label={gt`Interrupt worker on ${{ label }}`}
        disabled={busy}
        onClick={(event) => {
          event.stopPropagation();
          void stop();
        }}
      >
        <SquareIcon aria-hidden />
      </Button>
    </div>
  );
}
