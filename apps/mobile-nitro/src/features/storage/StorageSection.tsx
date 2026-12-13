import { primaryVolume, storageTone } from "@t3tools/client-runtime/state/storageMap";
import { DEFAULT_STORAGE_LOW_SPACE_PERCENT, type EnvironmentId } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { msg } from "gt-i18n";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { serverEnvironment } from "../../state/server.ts";
import { storageMapEnvironment, useStorageQuery } from "../../state/storageMap.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";

export function StorageSection(props: { readonly environmentId: EnvironmentId }) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const overview = useStorageQuery(
    storageMapEnvironment.overview({ environmentId: props.environmentId, input: {} }),
  );
  const lowSpacePercent = useAtomValue(
    serverEnvironment.settingsValueAtom(props.environmentId),
    (settings) => settings?.storageCleanup.lowSpacePercent ?? DEFAULT_STORAGE_LOW_SPACE_PERCENT,
  );
  const volume = overview.data === null ? null : primaryVolume(overview.data.volumes);
  const tone = volume === null ? null : storageTone(volume, lowSpacePercent);
  return (
    <GroupedSection>
      <GroupedRow
        icon="internaldrive"
        {...(tone === null
          ? {}
          : { iconColor: tone === "error" ? theme.danger : theme.warningForeground })}
        title={m(msg("Storage"))}
        {...(volume === null
          ? {}
          : { detail: m(msg`${{ free: formatBytes(volume.freeBytes) }} free`) })}
        chevron
        onPress={() =>
          navigation.push("Storage", { environmentId: props.environmentId, path: null })
        }
      />
    </GroupedSection>
  );
}
