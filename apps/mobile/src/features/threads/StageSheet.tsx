import { useGT } from "gt-react-native";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useStageFiles } from "./useStageFiles";
import type { StageChoice, StageProposal } from "./releaseSelection";

export function StageSheet({
  preview,
  finish,
}: {
  preview: StageProposal;
  finish: (choice: StageChoice) => void;
}) {
  const gt = useGT();
  const { included, toggle, all, toggleAll } = useStageFiles(preview.files);
  const several = preview.files.length > 1;
  const action = preview.replacing ? gt`Replace staged change` : gt`Stage & next`;
  return (
    <Modal transparent animationType="fade" onRequestClose={() => finish(null)}>
      <View className="flex-1 items-center justify-center bg-black/50 px-4 py-8">
        <View
          className="w-full max-w-xl gap-3 rounded-3xl bg-screen p-4"
          style={{ maxHeight: "90%" }}
          accessibilityViewIsModal
        >
          <AppText className="font-t3-bold text-lg text-foreground">{gt`Stage for release`}</AppText>
          <ScrollView style={{ flexShrink: 1 }} keyboardShouldPersistTaps="handled">
            {several ? (
              <Button
                size="compact"
                tone="secondary"
                label={all ? gt`Deselect all` : gt`Select all`}
                onPress={toggleAll}
              />
            ) : null}
            {preview.files.map((file) => (
              <Pressable
                key={file}
                accessibilityRole="checkbox"
                accessibilityLabel={file}
                accessibilityState={{ checked: included.has(file) }}
                className="min-h-12 flex-row items-center gap-3 py-2"
                onPress={() => toggle(file)}
              >
                <SymbolView
                  name={included.has(file) ? "checkmark.circle.fill" : "circle"}
                  size={22}
                  tintColorClassName={
                    included.has(file) ? "accent-primary-text" : "accent-icon-muted"
                  }
                  type="monochrome"
                />
                <AppText className="flex-1 font-mono text-sm text-foreground">{file}</AppText>
              </Pressable>
            ))}
          </ScrollView>
          <Button
            fullWidth
            tone="primary"
            label={several ? `${action} · ${included.size}/${preview.files.length}` : action}
            disabled={included.size === 0}
            onPress={() => finish([...included])}
          />
          <Button fullWidth tone="text" label={gt`Cancel`} onPress={() => finish(null)} />
        </View>
      </View>
    </Modal>
  );
}
