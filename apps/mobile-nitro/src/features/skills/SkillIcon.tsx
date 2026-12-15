import { useAtomValue } from "@effect/atom-react";
import { skillIconFilePath } from "@t3tools/client-runtime/pinnedSkills";
import type { EnvironmentId, ServerProviderSkill, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { Image, View } from "nitro-ui-renderer";
import { ImageLoader } from "nitro-ui-renderer/hybrids";

import { refreshAssetUrl } from "../../state/assets.ts";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";

type IconKey = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly path: string;
  readonly rescannedAt: string;
};

const RETRY = "retry";
const loads = new Map<string, Promise<ImageLoader | null | typeof RETRY>>();

async function fetchIcon(key: IconKey): Promise<ImageLoader | null | typeof RETRY> {
  const url = await refreshAssetUrl(key.environmentId, {
    _tag: "media-file",
    threadId: key.threadId,
    path: key.path,
  });
  if (url === null) return RETRY;
  const response = await fetch(url);
  if (!response.ok) return null;
  const bytes = await response.arrayBuffer();
  return bytes.byteLength === 0 ? null : new ImageLoader(async () => bytes, { allowCaching: true });
}

async function loadIcon(key: IconKey): Promise<ImageLoader | null> {
  const icon = `${key.environmentId}\u0000${key.path}\u0000`;
  const id = `${icon}${key.rescannedAt}`;
  let load = loads.get(id);
  if (load === undefined) {
    for (const stale of loads.keys()) if (stale.startsWith(icon)) loads.delete(stale);
    load = fetchIcon(key).catch(() => RETRY);
    loads.set(id, load);
  }
  const result = await load;
  if (result !== RETRY) return result;
  if (loads.get(id) === load) loads.delete(id);
  return null;
}

const skillIconAtom = Atom.family((key: IconKey) =>
  Atom.make(Effect.promise(() => loadIcon(key))).pipe(
    Atom.setIdleTTL(60 * 60_000),
    Atom.withLabel("skill-icon"),
  ),
);

export function SkillIcon(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly skill: ServerProviderSkill;
  readonly rescannedAt: string | undefined;
  readonly background: boolean;
  readonly size: number;
}) {
  const theme = useTheme();
  const result = useAtomValue(
    skillIconAtom({
      environmentId: props.environmentId,
      threadId: props.threadId,
      path: skillIconFilePath(props.skill),
      rescannedAt: props.rescannedAt ?? "",
    }),
  );
  const loader = AsyncResult.isSuccess(result) ? result.value : null;
  if (loader === null) {
    return (
      <Icon
        name={props.background ? "square.stack.3d.up" : "bolt"}
        size={props.size * 0.85}
        color={theme.muted}
      />
    );
  }
  const badge = Math.round(props.size * 0.6);
  return (
    <View layout={{ width: props.size, height: props.size }}>
      <Image
        image={loader}
        resizeMode="contain"
        layout={{ width: props.size, height: props.size }}
        style={{ cornerRadius: props.size * 0.2 }}
      />
      {props.background ? (
        <View
          layout={{
            position: "absolute",
            right: -badge / 3,
            bottom: -badge / 3,
            width: badge,
            height: badge,
            alignItems: "center",
            justifyContent: "center",
          }}
          style={{ background: theme.sheet, cornerRadius: badge / 2 }}
        >
          <Icon name="square.stack.3d.up" size={badge * 0.7} color={theme.muted} />
        </View>
      ) : null}
    </View>
  );
}
