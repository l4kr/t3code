import { StackActions, useNavigation } from "@react-navigation/native";
import { primaryVolume, storageTone } from "@t3tools/client-runtime/state/storageMap";
import type { EnvironmentId } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { useGT } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListRow } from "../../components/ui/ListRow";
import { useEnvironmentQuery } from "../../state/query";
import { storageMapEnvironment } from "../../state/storageMap";

const TONE_TEXT = { error: "text-danger-foreground", warning: "text-warning-foreground" } as const;

export function StorageEnvironmentRow(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigation = useNavigation();
  const overview = useEnvironmentQuery(
    storageMapEnvironment.overview({ environmentId: props.environmentId, input: {} }),
  ).data;
  const volume = overview === null ? null : primaryVolume(overview.volumes);
  const tone =
    overview === null || volume === null ? null : storageTone(volume, overview.lowSpacePercent);
  return (
    <ListRow
      icon="internaldrive"
      label={gt`Storage`}
      meta={
        volume === null ? undefined : (
          <Text
            textRole="footnote"
            className={tone === null ? "text-foreground-muted" : TONE_TEXT[tone]}
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {gt`${{ free: formatBytes(volume.freeBytes) }} free`}
          </Text>
        )
      }
      onPress={() =>
        navigation.dispatch(
          StackActions.push("SettingsStorage", { environmentId: props.environmentId, path: null }),
        )
      }
    />
  );
}
