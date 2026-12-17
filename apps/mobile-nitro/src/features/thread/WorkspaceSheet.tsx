import { AgentRequestCard } from "./AgentRequestCards.tsx";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/server.ts";
import { PendingApprovalCard, PendingUserInputCard } from "./RequestCards.tsx";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { T3UIKit } from "app-t3uikit";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { ViewController, Text, TextInput, View, renderRoot } from "nitro-ui-renderer";
import { type ReactNode, useState } from "react";
import {
  evidenceOutput,
  useAskSheet,
  type AskSheet,
  type BriefSheet,
  type CloseSheet,
  type Evidence,
  type WorkspaceSheet,
} from "../../../../mobile/src/features/threads/useWorkspaceSheet.ts";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { environmentThreadShells, environmentThreadDetails } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { copyText } from "../../ui/uikit.ts";

const current = Atom.make<{ sheet: WorkspaceSheet; close: CloseSheet } | null>(null).pipe(
  Atom.keepAlive,
);
let controller: ViewController | undefined;
let native: T3UIKit | undefined;

export function openWorkspaceSheet(sheet: WorkspaceSheet) {
  if (appAtomRegistry.get(current)) return;
  const ui = (native ??= new T3UIKit());
  if (!controller) {
    controller = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <Host />
      </RegistryContext.Provider>,
      controller,
    );
  }
  let dismissing = false;
  let next: (() => void) | undefined;
  const close: CloseSheet = (action) => {
    if (dismissing || appAtomRegistry.get(current)?.close !== close) return;
    dismissing = true;
    next = action;
    ui.dismissSheet();
  };
  appAtomRegistry.set(current, { sheet, close });
  try {
    ui.presentSheet(
      controller,
      sheet.title,
      "",
      () => {},
      () => {
        appAtomRegistry.set(current, null);
        next?.();
      },
    );
  } catch (error) {
    appAtomRegistry.set(current, null);
    throw error;
  }
}

function Host() {
  const session = useAtomValue(current);
  if (!session) return null;
  const { sheet, close } = session;
  return sheet.kind === "ask" ? (
    <Ask sheet={sheet} close={close} />
  ) : (
    <Brief sheet={sheet} close={close} />
  );
}

function Page({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <ScrollPage
      gap={10}
      paddingTop={12}
      paddingBottom={24}
      paddingHorizontal={16}
      background={theme.screen}
    >
      {children}
    </ScrollPage>
  );
}

function Ask({ sheet, close }: { sheet: AskSheet; close: CloseSheet }) {
  const m = useMessages();
  const theme = useTheme();
  const state = useAskSheet(
    sheet,
    useAtomValue(environmentThreadShells.askThreadShellsAtom),
    close,
  );
  const active = state.active;
  if (active)
    return (
      <AskRequest
        key={active.requestId ?? active.userOnlyId}
        row={active}
        back={() => state.respond(null)}
        open={() => state.resume(active.thread)}
      />
    );
  const labels = {
    input: m(msg("Input needed")),
    approval: m(msg("Approval needed")),
    failed: m(msg("Error")),
  };
  return (
    <Page>
      {state.hosts.length ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {state.hosts.map((host) => (
            <Button
              compact
              key={host.environmentId}
              label={host.label}
              tone={state.environmentId === host.environmentId ? "primary" : "secondary"}
              onPress={() => state.switchHost(host.environmentId)}
            />
          ))}
        </View>
      ) : null}
      <TextInput
        key={state.environmentId}
        multiline
        placeholder={m(msg("Ask"))}
        layout={{ minHeight: 96, maxHeight: 180 }}
        defaultValue={state.text}
        onTextChanged={({ text }) => state.edit(text)}
      />
      <Button
        label={m(msg("Ask"))}
        fullWidth
        tone="primary"
        disabled={!state.text.trim()}
        onPress={state.send}
      />
      {state.rows.map((row) => {
        const { thread, status } = row;
        return (
          <Pressable
            layout={{ minHeight: 48, justifyContent: "center", gap: 3 }}
            key={thread.id}
            onPress={() =>
              row.requestId || row.userOnlyId ? state.respond(row) : state.resume(thread)
            }
          >
            {status ? (
              <Text fontSize={13} color={status === "failed" ? theme.danger : theme.primaryText}>
                {labels[status]}
              </Text>
            ) : null}
            <Text numberOfLines={2} fontSize={16} color={theme.foreground}>
              {thread.title}
            </Text>
          </Pressable>
        );
      })}
      {state.more ? <Button label={m(msg("Load more"))} tone="text" onPress={state.more} /> : null}
    </Page>
  );
}

function Brief({ sheet, close }: { sheet: BriefSheet; close: CloseSheet }) {
  const m = useMessages();
  const [chosen, setChosen] = useState<Evidence | null>(null);
  return (
    <Page key={chosen?.row.sourceItemId ?? "summary"}>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {chosen ? <Button compact label={m(msg("Brief"))} onPress={() => setChosen(null)} /> : null}
        {sheet.sources.map((source) => (
          <Button
            compact
            key={source.type}
            label={source.label}
            onPress={() => close(() => sheet.jump(source))}
          />
        ))}
        {sheet.evidence.map((source) => (
          <Button
            compact
            key={source.row.sourceItemId}
            label={source.label}
            tone={chosen === source ? "primary" : "secondary"}
            onPress={() => setChosen(source)}
          />
        ))}
      </View>
      <Body text={chosen?.body ?? sheet.text} />
      {chosen?.fetch ? (
        <Output
          evidence={chosen}
          target={{ environmentId: sheet.environmentId, input: chosen.fetch }}
        />
      ) : null}
    </Page>
  );
}

function Body({ text }: { text: string }) {
  const m = useMessages();
  const theme = useTheme();
  return (
    <View layout={{ gap: 8 }}>
      <Button compact tone="text" label={m(msg("Copy"))} onPress={() => copyText(text)} />
      <Text fontSize={15} lineHeight={21} color={theme.foreground} numberOfLines={0}>
        {text}
      </Text>
    </View>
  );
}

function Output({
  target,
  evidence,
}: {
  target: Parameters<typeof orchestrationEnvironment.turnItem>[0];
  evidence: Evidence;
}) {
  const m = useMessages();
  const result = useAtomValue(orchestrationEnvironment.turnItem(target));
  return (
    <Body
      text={evidenceOutput(evidence, result, {
        failed: m(msg("Couldn't load output.")),
        missing: m(msg("Output is no longer available.")),
        loading: m(msg("Loading output…")),
        empty: m(msg("No output.")),
      })}
    />
  );
}

function AskRequest({
  row,
  back,
  open,
}: {
  row: ReturnType<typeof useAskSheet>["rows"][number];
  back: () => void;
  open: () => void;
}) {
  const { thread, requestId } = row;
  const threadRef = { environmentId: thread.environmentId, threadId: thread.id };
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const pending = useAtomValue(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const error = useAtomValue(environmentThreadDetails.errorAtom(threadRef));
  const card = useAtomValue(environmentThreadDetails.visibleTurnItemsAtom(threadRef), (items) =>
    row.userOnlyId
      ? items.findLast(
          ({ visibility, item }) =>
            visibility === "local" &&
            item.threadId === thread.id &&
            String(item.id) === row.userOnlyId &&
            ((item.type === "secret_request" && item.secretStatus === "pending") ||
              (item.type === "link_request" && item.linkStatus === "pending")),
        )
      : undefined,
  );
  const approval = pending?.approvals.find((item) => item.requestId === requestId);
  const question = pending?.userInputs.find((item) => item.requestId === requestId);

  const m = useMessages();
  const theme = useTheme();
  return (
    <Page>
      <View layout={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        <Button compact label={m(msg("Back"))} onPress={back} />
        <Button compact label={m(msg("Open thread"))} onPress={open} />
      </View>
      <Text fontSize={16} color={theme.foreground}>
        {thread.title}
      </Text>
      {!approval && !question && !card ? (
        <Text fontSize={14} color={theme.muted}>
          {error || pending ? m(msg("Error")) : m(msg("Loading…"))}
        </Text>
      ) : null}
      {card && canOperate ? (
        <AgentRequestCard environmentId={thread.environmentId} projectedItem={card} />
      ) : null}
      {approval ? (
        <PendingApprovalCard approval={approval} canOperate={canOperate} threadRef={threadRef} />
      ) : null}
      {question ? (
        <PendingUserInputCard
          request={question}
          canOperate={canOperate}
          threadRef={threadRef}
          onStop={null}
          composerShowsStop={false}
          standalone
        />
      ) : null}
    </Page>
  );
}
