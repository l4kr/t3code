import type { ServerProviderSkill } from "@t3tools/contracts";
import { scoreQueryMatch } from "@t3tools/shared/searchRanking";
import * as Schema from "effect/Schema";

import {
  dedupeProviderSkillsByName,
  isProviderSkillUserInvocable,
  providerSkillSearchText,
} from "./providerSkills.ts";

export const PINNED_SKILLS_STORAGE_KEY = "t3code:fork:pinned-skills:v2";
export const PinnedSkillEntry = Schema.Struct({
  name: Schema.String,
  background: Schema.optional(Schema.Boolean),
});
export const PinnedSkills = Schema.Array(PinnedSkillEntry);
export type PinnedSkill = (typeof PinnedSkills.Type)[number];
export const NO_PINNED_SKILLS: ReadonlyArray<PinnedSkill> = [];

const key = (name: string) => name.trim().toLowerCase();

export function pickableSkills(
  skills: ReadonlyArray<ServerProviderSkill>,
): ReadonlyArray<ServerProviderSkill> {
  return dedupeProviderSkillsByName(skills.filter(isProviderSkillUserInvocable)).sort((a, b) =>
    skillLabel(a).localeCompare(skillLabel(b)),
  );
}

export function resolvePinnedSkills(
  pinned: ReadonlyArray<PinnedSkill>,
  skills: ReadonlyArray<ServerProviderSkill>,
): ReadonlyArray<{ skill: ServerProviderSkill; background: boolean }> {
  const byName = new Map(pickableSkills(skills).map((skill) => [key(skill.name), skill]));
  return pinned.flatMap((entry) => {
    const skill = byName.get(key(entry.name));
    return skill ? [{ skill, background: entry.background === true }] : [];
  });
}

export function togglePinnedSkill(
  pinned: ReadonlyArray<PinnedSkill>,
  name: string,
  pin: boolean,
): ReadonlyArray<PinnedSkill> {
  const rest = pinned.filter((entry) => key(entry.name) !== key(name));
  if (!pin) return rest;
  return rest.length === pinned.length ? [...pinned, { name }] : pinned;
}

export function setPinnedSkillBackground(
  pinned: ReadonlyArray<PinnedSkill>,
  name: string,
  background: boolean,
): ReadonlyArray<PinnedSkill> {
  return pinned.map((entry) => {
    if (key(entry.name) !== key(name)) return entry;
    return background ? { ...entry, background } : { name: entry.name };
  });
}

export function movePinnedSkill(
  pinned: ReadonlyArray<PinnedSkill>,
  fromName: string,
  toName: string,
): ReadonlyArray<PinnedSkill> {
  const fromIndex = pinned.findIndex((entry) => key(entry.name) === key(fromName));
  const toIndex = pinned.findIndex((entry) => key(entry.name) === key(toName));
  if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return pinned;
  const next = [...pinned];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

export function nudgePinnedSkill(
  pinned: ReadonlyArray<PinnedSkill>,
  skills: ReadonlyArray<ServerProviderSkill>,
  name: string,
  direction: -1 | 1,
): ReadonlyArray<PinnedSkill> {
  const shown = resolvePinnedSkills(pinned, skills).map(({ skill }) => skill.name);
  const index = shown.findIndex((shownName) => key(shownName) === key(name));
  const neighbour = index === -1 ? undefined : shown[index + direction];
  return neighbour === undefined ? pinned : movePinnedSkill(pinned, name, neighbour);
}

export function appendSkillMention(text: string, name: string): string {
  const separator = text === "" || /\s$/u.test(text) ? "" : " ";
  return `${text}${separator}$${name} `;
}

export function searchPickableSkills(
  skills: ReadonlyArray<ServerProviderSkill>,
  query: string,
): ReadonlyArray<ServerProviderSkill> {
  const pickable = pickableSkills(skills);
  const needle = providerSkillSearchText(query.trim().replace(/^\p{Sc}+/u, ""));
  if (needle === "") return pickable;
  const score = (skill: ServerProviderSkill) => {
    const scores = [
      scoreQueryMatch({
        value: providerSkillSearchText(skill.name),
        query: needle,
        exactBase: 0,
        prefixBase: 2,
        boundaryBase: 4,
        includesBase: 6,
        boundaryMarkers: ["-", "_", ":", "/"],
      }),
      scoreQueryMatch({
        value: providerSkillSearchText(skillLabel(skill)),
        query: needle,
        exactBase: 1,
        prefixBase: 3,
        boundaryBase: 5,
        includesBase: 7,
      }),
      scoreQueryMatch({
        value: providerSkillSearchText(skill.shortDescription ?? skill.description),
        query: needle,
        exactBase: 20,
        prefixBase: 22,
        boundaryBase: 24,
        includesBase: 26,
      }),
    ].filter((value): value is number => value !== null);
    return scores.length === 0 ? null : Math.min(...scores);
  };
  return pickable
    .flatMap((skill) => {
      const value = score(skill);
      return value === null ? [] : [{ skill, value }];
    })
    .sort((a, b) => a.value - b.value)
    .map(({ skill }) => skill);
}

const UPPERCASE_WORDS = new Set([
  "ai",
  "api",
  "ci",
  "cli",
  "css",
  "html",
  "id",
  "llm",
  "mcp",
  "pdf",
  "pr",
  "sql",
  "ui",
  "url",
  "ux",
]);

export function skillLabel(skill: Pick<ServerProviderSkill, "name" | "displayName">): string {
  const displayName = skill.displayName?.trim();
  if (displayName) return displayName;
  const words = (skill.name.split(":").at(-1) ?? skill.name).split(/[-_\s]+/).filter(Boolean);
  if (words.length === 0) return skill.name;
  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      if (UPPERCASE_WORDS.has(lower)) return lower.toUpperCase();
      return index === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    })
    .join(" ");
}

export function skillIconFilePath(skill: Pick<ServerProviderSkill, "path">): string {
  const end = Math.max(skill.path.lastIndexOf("/"), skill.path.lastIndexOf("\\"));
  const separator = skill.path.charAt(end) || "/";
  return `${skill.path.slice(0, end)}${separator}icon.png`;
}

export const SKILL_ICONS_STORAGE_KEY = "t3code:fork:skill-icons:v1";
export const SkillIcons = Schema.Record(Schema.String, Schema.String);
export type SkillIcons = typeof SkillIcons.Type;
export const NO_SKILL_ICONS: SkillIcons = {};

export function chosenSkillIcon(icons: SkillIcons, name: string): string | null {
  return icons[key(name)] ?? null;
}

export function setSkillIcon(icons: SkillIcons, name: string, dataUrl: string | null): SkillIcons {
  const { [key(name)]: _previous, ...rest } = icons;
  return dataUrl === null ? rest : { ...rest, [key(name)]: dataUrl };
}
