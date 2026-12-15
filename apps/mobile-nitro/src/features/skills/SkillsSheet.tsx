import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  nudgePinnedSkill,
  resolvePinnedSkills,
  searchPickableSkills,
  setPinnedSkillBackground,
  skillLabel,
  togglePinnedSkill,
} from "@t3tools/client-runtime/pinnedSkills";
import type { EnvironmentId, ServerProviderSkill, ThreadId } from "@t3tools/contracts";
import { T3UIKit } from "app-t3uikit";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import type { ReactNode } from "react";
import { renderRoot, Text, View, ViewController } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import { updatePinnedSkills } from "./pinnedSkillsState.ts";
import { SkillIcon } from "./SkillIcon.tsx";

export type SkillsSheetTarget = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
  readonly rescannedAt: string | undefined;
};

const targetAtom = Atom.make<SkillsSheetTarget | null>(null).pipe(Atom.keepAlive);
const queryAtom = Atom.make("").pipe(Atom.keepAlive);

type PinnedAction = "background" | "up" | "down" | "unpin";

function SkillsSheetContent() {
  const target = useAtomValue(targetAtom);
  return target === null ? null : <SkillsList target={target} />;
}

function SectionTitle(props: { readonly text: string }) {
  const theme = useTheme();
  return (
    <Text
      fontSize={13}
      fontWeight="medium"
      color={theme.muted}
      layout={{ paddingTop: 16, paddingBottom: 6 }}
    >
      {props.text}
    </Text>
  );
}

function SkillRowBody(props: {
  readonly skill: ServerProviderSkill;
  readonly leading: ReactNode;
  readonly trailing: ReactNode;
}) {
  const theme = useTheme();
  const description = props.skill.shortDescription ?? props.skill.description;
  return (
    <View
      layout={{
        minHeight: 56,
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingTop: 10,
        paddingBottom: 10,
      }}
    >
      <View layout={{ width: 24, height: 24, alignItems: "center", justifyContent: "center" }}>
        {props.leading}
      </View>
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={16} color={theme.foreground} numberOfLines={1} iosRenderer="label">
          {skillLabel(props.skill)}
        </Text>
        {description ? (
          <Text fontSize={13} color={theme.muted} numberOfLines={2} iosRenderer="label">
            {description}
          </Text>
        ) : null}
      </View>
      {props.trailing}
    </View>
  );
}

function SkillsList(props: { readonly target: SkillsSheetTarget }) {
  const theme = useTheme();
  const m = useMessages();
  const { target } = props;
  const query = useAtomValue(queryAtom);
  const pinned = useAtomValue(preferencesAtom, (preferences) => preferences.pinnedSkills);
  const shown = resolvePinnedSkills(pinned, target.skills);
  const matches = searchPickableSkills(target.skills, query);
  const matchNames = new Set(matches.map((skill) => skill.name));
  const pinnedNames = new Set(shown.map(({ skill }) => skill.name));
  const searching = query.trim() !== "";
  const pinnedRows = searching ? shown.filter(({ skill }) => matchNames.has(skill.name)) : shown;
  const otherRows = matches.filter((skill) => !pinnedNames.has(skill.name));

  const act = (skill: ServerProviderSkill, background: boolean, action: PinnedAction) => {
    updatePinnedSkills((current) => {
      if (action === "background")
        return setPinnedSkillBackground(current, skill.name, !background);
      if (action === "unpin") return togglePinnedSkill(current, skill.name, false);
      return nudgePinnedSkill(current, target.skills, skill.name, action === "up" ? -1 : 1);
    });
  };

  return (
    <ScrollPage paddingHorizontal={20} paddingTop={4} paddingBottom={24} background={theme.sheet}>
      {pinnedRows.length > 0 && otherRows.length > 0 ? (
        <SectionTitle key="pinned-title" text={m(msg({ context: "skills section" })`Pinned`)} />
      ) : null}
      {pinnedRows.map(({ skill, background }) => {
        const index = shown.findIndex((entry) => entry.skill.name === skill.name);
        return (
          <View key={`pinned:${skill.name}`}>
            <SkillRowBody
              skill={skill}
              leading={
                <SkillIcon
                  environmentId={target.environmentId}
                  threadId={target.threadId}
                  skill={skill}
                  rescannedAt={target.rescannedAt}
                  background={background}
                  size={22}
                />
              }
              trailing={<Icon name="ellipsis" size={17} color={theme.muted} />}
            />
            <MenuOverlay
              accessibilityTitle={skillLabel(skill)}
              items={[
                {
                  id: "background",
                  title: m(msg("Start in background")),
                  systemImage: "square.stack.3d.up",
                  on: background,
                  group: "",
                },
                {
                  id: "up",
                  title: m(msg("Move up")),
                  systemImage: "chevron.up",
                  disabled: index <= 0,
                  on: false,
                  group: "",
                },
                {
                  id: "down",
                  title: m(msg("Move down")),
                  systemImage: "chevron.down",
                  disabled: index === -1 || index >= shown.length - 1,
                  on: false,
                  group: "",
                },
                {
                  id: "unpin",
                  title: m(msg("Unpin")),
                  systemImage: "pin.slash",
                  on: false,
                  group: "",
                },
              ]}
              onSelect={(id) => act(skill, background, id as PinnedAction)}
            />
            <View layout={{ height: 1 }} style={{ background: theme.border }} />
          </View>
        );
      })}
      {pinnedRows.length > 0 && otherRows.length > 0 ? (
        <SectionTitle key="other-title" text={m(msg({ context: "skills section" })`Other`)} />
      ) : null}
      {otherRows.map((skill) => (
        <View key={`skill:${skill.name}`}>
          <Pressable
            onPress={() => {
              impactHaptic();
              updatePinnedSkills((current) => togglePinnedSkill(current, skill.name, true));
            }}
          >
            <SkillRowBody
              skill={skill}
              leading={<Icon name="bolt" size={17} color={theme.muted} />}
              trailing={<Icon name="plus.circle" size={20} color={theme.primary} />}
            />
          </Pressable>
          <View layout={{ height: 1 }} style={{ background: theme.border }} />
        </View>
      ))}
      {pinnedRows.length === 0 && otherRows.length === 0 ? (
        <Text
          key="empty"
          fontSize={14}
          color={theme.muted}
          textAlign="center"
          layout={{ paddingTop: 24 }}
        >
          {searching ? m(msg("No skills match")) : m(msg("No skills for this agent"))}
        </Text>
      ) : null}
    </ScrollPage>
  );
}

let native: T3UIKit | undefined;
const uikit = () => (native ??= new T3UIKit());
let sheet: ViewController | undefined;

export function openSkillsSheet(target: SkillsSheetTarget): void {
  appAtomRegistry.set(targetAtom, target);
  appAtomRegistry.set(queryAtom, "");
  if (sheet === undefined) {
    sheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <SkillsSheetContent />
      </RegistryContext.Provider>,
      sheet,
    );
  }
  uikit().presentSheet(
    sheet,
    mNow(msg({ context: "title of the skills sheet" })`Skills`),
    mNow(msg("Search skills")),
    (text) => appAtomRegistry.set(queryAtom, text),
    () => {
      appAtomRegistry.set(targetAtom, null);
      appAtomRegistry.set(queryAtom, "");
    },
  );
}
