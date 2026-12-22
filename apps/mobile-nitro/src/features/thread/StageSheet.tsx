import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { T3UIKit } from "app-t3uikit";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { ViewController, Text, View, renderRoot } from "nitro-ui-renderer";
import type {
  StageChoice,
  StageProposal,
} from "../../../../mobile/src/features/threads/releaseSelection.ts";
import { useStageFiles } from "../../../../mobile/src/features/threads/useStageFiles.ts";
import { m as now, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";

type Session = { preview: StageProposal; advances: boolean; finish: (choice: StageChoice) => void };
const current = Atom.make<Session | null>(null).pipe(Atom.keepAlive);
let sheet: ViewController | undefined;
let native: T3UIKit | undefined;

export function openStageSheet(preview: StageProposal, advances: boolean): Promise<StageChoice> {
  if (appAtomRegistry.get(current)) return Promise.resolve(null);
  const ui = (native ??= new T3UIKit());
  if (!sheet) {
    sheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <StageSheet />
      </RegistryContext.Provider>,
      sheet,
    );
  }
  const controller = sheet;
  return new Promise<StageChoice>((resolve, reject) => {
    let selected: StageChoice = null;
    let dismissing = false;
    const finish = (choice: StageChoice) => {
      if (dismissing || appAtomRegistry.get(current)?.finish !== finish) return;
      dismissing = true;
      selected = choice;
      ui.dismissSheet();
    };
    appAtomRegistry.set(current, { preview, advances, finish });
    try {
      ui.presentSheet(
        controller,
        now(msg("Stage for release")),
        "",
        () => {},
        () => {
          appAtomRegistry.set(current, null);
          resolve(selected);
        },
      );
    } catch (error) {
      appAtomRegistry.set(current, null);
      reject(error);
    }
  });
}
function StageSheet() {
  const session = useAtomValue(current);
  return session ? <StageFiles {...session} /> : null;
}
function StageFiles({ preview, advances, finish }: Session) {
  const m = useMessages();
  const theme = useTheme();
  const { included, toggle, all, toggleAll } = useStageFiles(preview.files);
  const several = preview.files.length > 1;
  const action = preview.replacing
    ? m(msg("Replace staged change"))
    : advances
      ? m(msg("Stage & next"))
      : m(msg("Stage"));
  return (
    <View
      style={{ background: theme.screen }}
      layout={{ flex: 1, paddingLeft: 16, paddingRight: 16, paddingBottom: 16, gap: 12 }}
    >
      <ScrollPage paddingTop={8} gap={0}>
        {several ? (
          <Button
            compact
            tone="text"
            label={all ? m(msg("Deselect all")) : m(msg("Select all"))}
            onPress={toggleAll}
          />
        ) : null}
        {preview.files.map((file) => {
          const on = included.has(file);
          return (
            <Pressable
              key={file}
              onPress={() => toggle(file)}
              layout={{ flexDirection: "row", alignItems: "center", minHeight: 44, gap: 12 }}
            >
              <View
                layout={{
                  width: 22,
                  height: 22,
                  borderWidth: 2,
                  alignItems: "center",
                  justifyContent: "center",
                }}
                style={{
                  cornerRadius: 11,
                  background: on ? theme.primary : undefined,
                  borderColor: on ? theme.primary : theme.variables["--color-secondary-border"],
                }}
              >
                {on ? <Icon name="checkmark" size={12} color={theme.primaryForeground} /> : null}
              </View>
              <Text fontSize={15} numberOfLines={0} color={theme.foreground} layout={{ flex: 1 }}>
                {file}
              </Text>
            </Pressable>
          );
        })}
      </ScrollPage>
      <Button
        fullWidth
        tone="primary"
        label={several ? `${action} · ${included.size}/${preview.files.length}` : action}
        disabled={included.size === 0}
        onPress={() => finish([...included])}
      />
    </View>
  );
}
