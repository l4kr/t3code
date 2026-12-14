import Constants from "expo-constants";
import { Observe } from "expo-observe";

const appVariant: unknown = Constants.expoConfig?.extra?.appVariant;

Observe.configure({
  dispatchingEnabled: false,
  ...(typeof appVariant === "string" ? { environment: appVariant } : {}),
});
