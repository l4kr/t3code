import { createFileRoute } from "@tanstack/react-router";

import { StoragePage, storageSearchFromUrl } from "../components/storage/StoragePage";

export const Route = createFileRoute("/_chat/storage")({
  validateSearch: storageSearchFromUrl,
  component: StoragePage,
});
