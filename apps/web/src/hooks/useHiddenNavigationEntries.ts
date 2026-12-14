import {
  DEFAULT_HIDDEN_NAVIGATION_ENTRIES,
  OPTIONAL_NAVIGATION_ENTRIES,
} from "@t3tools/client-runtime/navigation-entries";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "./useLocalStorage";

const HiddenNavigationEntries = Schema.Array(Schema.Literals(OPTIONAL_NAVIGATION_ENTRIES));

export function useHiddenNavigationEntries() {
  return useLocalStorage(
    "t3code.hiddenNavigationEntries",
    DEFAULT_HIDDEN_NAVIGATION_ENTRIES,
    HiddenNavigationEntries,
  );
}
