import { SecretRequestCard } from "./SecretRequestCard";
import { LinkRequestCard } from "./LinkRequestCard";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useEnvironmentScope } from "../../state/session";
import { PendingApprovalCard } from "./PendingApprovalCard";
import { useThreadRequestResponses } from "../../state/use-selected-thread-requests";
import { isPendingUserInputOptionSelected } from "@t3tools/client-runtime/state/pending-user-input";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { appAtomRegistry } from "../../state/atom-registry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentThreadShells, environmentThreadDetails } from "../../state/threads";
import {
  evidenceOutput,
  useAskSheet,
  type AskSheet,
  type BriefSheet,
  type CloseSheet,
  type Evidence,
  type WorkspaceSheet,
} from "./useWorkspaceSheet";

const current = Atom.make<WorkspaceSheet | null>(null).pipe(Atom.keepAlive);

export function openWorkspaceSheet(sheet: WorkspaceSheet) {
  if (!appAtomRegistry.get(current)) appAtomRegistry.set(current, sheet);
}

export function WorkspaceSheetHost() {
  const sheet = useAtomValue(current);
  const gt = useGT();
  if (!sheet) return null;
  const close: CloseSheet = (next) => {
    if (appAtomRegistry.get(current) !== sheet) return;
    appAtomRegistry.set(current, null);
    next?.();
  };
  return (
    <Modal transparent animationType="fade" onRequestClose={() => close()}>
      <KeyboardAvoidingView
        className="flex-1 items-center justify-center bg-black/50 px-4 py-8"
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <View
          className="w-full max-w-xl gap-3 rounded-3xl bg-screen p-4"
          style={{ maxHeight: "90%" }}
          accessibilityViewIsModal
        >
          <View className="flex-row items-center gap-2">
            <Text numberOfLines={2} className="flex-1 font-t3-bold text-lg text-foreground">
              {sheet.title}
            </Text>
            <Chip label={gt`Close`} onPress={() => close()} />
          </View>
          {sheet.kind === "ask" ? (
            <Ask sheet={sheet} close={close} />
          ) : (
            <Brief sheet={sheet} close={close} />
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Ask({ sheet, close }: { sheet: AskSheet; close: CloseSheet }) {
  const gt = useGT();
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
  const labels = { input: gt`Input needed`, approval: gt`Approval needed`, failed: gt`Error` };
  return (
    <>
      {state.hosts.length ? (
        <View className="flex-row flex-wrap gap-2">
          {state.hosts.map((host) => (
            <Chip
              key={host.environmentId}
              label={host.label}
              selected={state.environmentId === host.environmentId}
              onPress={() => state.switchHost(host.environmentId)}
            />
          ))}
        </View>
      ) : null}
      <AppTextInput
        key={state.environmentId}
        multiline
        placeholder={gt`Ask`}
        accessibilityLabel={gt`Ask`}
        className="min-h-20 max-h-40 rounded-xl border border-border p-3 text-foreground"
        textAlignVertical="top"
        value={state.text}
        onChangeText={state.edit}
      />
      <Button
        label={gt`Ask`}
        fullWidth
        tone="primary"
        disabled={!state.text.trim()}
        onPress={state.send}
      />
      <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled">
        {state.rows.map((row) => {
          const { thread, status } = row;
          return (
            <Pressable
              accessibilityRole="button"
              className="min-h-12 justify-center border-b border-border py-2"
              key={thread.id}
              onPress={() =>
                row.requestId || row.userOnlyId ? state.respond(row) : state.resume(thread)
              }
            >
              {status ? (
                <Text className="font-t3-bold text-xs text-primary-text">{labels[status]}</Text>
              ) : null}
              <Text numberOfLines={2} className="text-foreground">
                {thread.title}
              </Text>
            </Pressable>
          );
        })}
        {state.more ? <Button label={gt`Load more`} tone="text" onPress={state.more} /> : null}
      </ScrollView>
    </>
  );
}

function Brief({ sheet, close }: { sheet: BriefSheet; close: CloseSheet }) {
  const gt = useGT();
  const [chosen, setChosen] = useState<Evidence | null>(null);
  return (
    <>
      <View className="flex-row flex-wrap gap-2">
        {chosen ? <Chip label={gt`Brief`} onPress={() => setChosen(null)} /> : null}
        {sheet.sources.map((source) => (
          <Chip
            key={source.type}
            label={source.label}
            onPress={() => close(() => sheet.jump(source))}
          />
        ))}
        {sheet.evidence.map((source) => (
          <Chip
            key={source.row.sourceItemId}
            label={source.label}
            selected={chosen === source}
            onPress={() => setChosen(source)}
          />
        ))}
      </View>
      <ScrollView key={chosen?.row.sourceItemId ?? "summary"} style={{ flexShrink: 1 }}>
        <Text
          selectable
          className={chosen ? "font-mono text-sm text-foreground" : "text-foreground"}
        >
          {chosen?.body ?? sheet.text}
        </Text>
        {chosen?.fetch ? (
          <Output
            evidence={chosen}
            target={{ environmentId: sheet.environmentId, input: chosen.fetch }}
          />
        ) : null}
      </ScrollView>
    </>
  );
}

function Output({
  target,
  evidence,
}: {
  target: Parameters<typeof orchestrationEnvironment.turnItem>[0];
  evidence: Evidence;
}) {
  const gt = useGT();
  const result = useAtomValue(orchestrationEnvironment.turnItem(target));
  return (
    <Text selectable className="pt-3 font-mono text-sm text-foreground">
      {evidenceOutput(evidence, result, {
        failed: gt`Couldn't load output.`,
        missing: gt`Output is no longer available.`,
        loading: gt`Loading output…`,
        empty: gt`No output.`,
      })}
    </Text>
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

  const gt = useGT();
  const state = useThreadRequestResponses(thread, {
    approvals: approval ? [approval] : [],
    userInputs: question ? [question] : [],
  });
  const disabled =
    !canOperate ||
    state.respondingUserInputId !== null ||
    Object.values(state.activePendingUserInputDrafts).some(
      (draft) => draft.attachmentCount > 0 || draft.attachmentsBlocked,
    ) ||
    question?.responseCapability === "not_resumable";
  return (
    <>
      <View className="flex-row gap-2">
        <Chip label={gt`Back`} onPress={back} />
        <Chip label={gt`Open thread`} onPress={open} />
      </View>
      <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled">
        <Text className="font-t3-bold text-foreground">{thread.title}</Text>
        {!approval && !question && !card ? (
          <Text className="text-foreground-secondary">
            {error || pending ? gt`Error` : gt`Loading…`}
          </Text>
        ) : null}
        {card?.item.type === "secret_request" && canOperate ? (
          <SecretRequestCard environmentId={thread.environmentId} projectedItem={card} />
        ) : null}
        {card?.item.type === "link_request" && canOperate ? (
          <LinkRequestCard environmentId={thread.environmentId} projectedItem={card} />
        ) : null}
        {approval ? (
          <PendingApprovalCard
            approval={approval}
            canOperateThread={canOperate}
            environmentId={thread.environmentId}
            respondingApprovalId={state.respondingApprovalId}
            onRespond={state.onRespondToApproval}
          />
        ) : null}
        {question ? (
          <>
            {question.questions.map((item) => {
              const draft = state.activePendingUserInputDrafts[item.id];
              return (
                <View key={item.id} className="gap-2 py-3">
                  <Text selectable className="text-foreground">
                    {item.question}
                  </Text>
                  {item.multiSelect ? (
                    <Text className="text-xs text-foreground-secondary">{gt`Select all that apply`}</Text>
                  ) : null}
                  {item.options.map((option) => {
                    const value = option.value ?? option.label.trim();
                    const checked = isPendingUserInputOptionSelected(item, draft, value);
                    return (
                      <Pressable
                        key={value}
                        accessibilityRole={item.multiSelect ? "checkbox" : "radio"}
                        accessibilityState={{ checked, disabled }}
                        disabled={disabled}
                        onPress={() =>
                          state.onSelectUserInputOption(question.requestId, item, value)
                        }
                        className="min-h-12 justify-center border-b border-border py-2"
                      >
                        <Text
                          className={checked ? "font-t3-bold text-primary-text" : "text-foreground"}
                        >
                          {(checked ? "✓ " : "") + option.label}
                        </Text>
                        {option.description ? (
                          <Text className="text-sm text-foreground-secondary">
                            {option.description}
                          </Text>
                        ) : null}
                        {option.preview ? (
                          <Text className="text-sm text-foreground-secondary">
                            {option.preview}
                          </Text>
                        ) : null}
                      </Pressable>
                    );
                  })}
                  {item.allowCustomAnswer !== false ? (
                    <AppTextInput
                      multiline
                      editable={!disabled}
                      accessibilityLabel={item.question}
                      placeholder={gt`Reply`}
                      value={draft && "customAnswer" in draft ? (draft.customAnswer ?? "") : ""}
                      onChangeText={(value) =>
                        state.onChangeUserInputCustomAnswer(question.requestId, item.id, value)
                      }
                      className="min-h-12 rounded-xl border border-border p-3 text-foreground"
                    />
                  ) : null}
                </View>
              );
            })}
            <Button
              fullWidth
              tone="primary"
              label={gt`Submit answers`}
              disabled={disabled || !state.activePendingUserInputAnswers}
              onPress={() => void state.onSubmitUserInput()}
            />
          </>
        ) : null}
      </ScrollView>
    </>
  );
}
