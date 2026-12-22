import * as Schema from "effect/Schema";

import { EnvironmentId } from "./baseSchemas.ts";

export const AgentFileId = Schema.String.check(
  Schema.isPattern(/^(?:instructions\/[a-z]+|skills\/[a-z]+\/[^/\\]+)$/),
);
export type AgentFileId = typeof AgentFileId.Type;

export const AgentFileProblem = Schema.Literals(["unreadable", "too_large", "unsupported_name"]);
export type AgentFileProblem = typeof AgentFileProblem.Type;

export const AgentFileEntry = Schema.Struct({
  id: AgentFileId,
  kind: Schema.Literals(["instructions", "skill"]),
  agent: Schema.String,
  name: Schema.String,
  path: Schema.String,
  exists: Schema.Boolean,
  hasPrevious: Schema.Boolean,
  problem: Schema.NullOr(AgentFileProblem),
});
export type AgentFileEntry = typeof AgentFileEntry.Type;

export const AgentFileSyncPeer = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  status: Schema.Literals([
    "waiting",
    "synced",
    "incomplete",
    "off_there",
    "needs_full_access",
    "needs_update",
    "unreachable",
  ]),
  syncedAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type AgentFileSyncPeer = typeof AgentFileSyncPeer.Type;

export const AgentFilesListResult = Schema.Struct({
  entries: Schema.Array(AgentFileEntry),
  enabled: Schema.Boolean,
  peers: Schema.Array(AgentFileSyncPeer),
});
export type AgentFilesListResult = typeof AgentFilesListResult.Type;

export const AgentFileInput = Schema.Struct({ id: AgentFileId });
export type AgentFileInput = typeof AgentFileInput.Type;

export const AgentFileContents = Schema.Struct({
  contents: Schema.String,
  revision: Schema.NullOr(Schema.String),
});
export type AgentFileContents = typeof AgentFileContents.Type;

export const AgentFileWriteInput = Schema.Struct({
  id: AgentFileId,
  contents: Schema.String,
  revision: Schema.NullOr(Schema.String),
});
export type AgentFileWriteInput = typeof AgentFileWriteInput.Type;

export const AgentFileWriteResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("saved"), revision: Schema.NullOr(Schema.String) }),
  Schema.Struct({ status: Schema.Literal("changed") }),
]);
export type AgentFileWriteResult = typeof AgentFileWriteResult.Type;

const AGENT_FILE_ERROR_MESSAGES = {
  not_found: "This file no longer exists.",
  unreadable: "This file could not be read.",
  too_large: "This file is too large.",
  unsupported_name: "This name does not work on every machine.",
  write_failed: "This file could not be saved.",
} as const;

export class AgentFileError extends Schema.TaggedError<AgentFileError>()("AgentFileError", {
  reason: Schema.Literals(
    Object.keys(AGENT_FILE_ERROR_MESSAGES) as Array<keyof typeof AGENT_FILE_ERROR_MESSAGES>,
  ),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return AGENT_FILE_ERROR_MESSAGES[this.reason];
  }
}

export const PEER_LINK_AGENT_FILES_ROUTE = "/api/links/agent-files";
export const PEER_LINK_AGENT_FILE_ROUTE = `${PEER_LINK_AGENT_FILES_ROUTE}/item`;

export const AgentFileVersion = Schema.Struct({
  id: AgentFileId,
  hash: Schema.NullOr(Schema.String),
  at: Schema.Number,
});
export type AgentFileVersion = typeof AgentFileVersion.Type;

export const AgentFileManifest = Schema.Struct({
  digest: Schema.String,
  versions: Schema.optionalKey(Schema.Array(AgentFileVersion)),
});
export type AgentFileManifest = typeof AgentFileManifest.Type;

export const AgentFileBundle = Schema.Struct({
  ...AgentFileVersion.fields,
  files: Schema.Array(Schema.Struct({ path: Schema.String, data: Schema.String })),
});
export type AgentFileBundle = typeof AgentFileBundle.Type;

export const AgentFileOfferResult = Schema.Struct({ accepted: Schema.Boolean });
export type AgentFileOfferResult = typeof AgentFileOfferResult.Type;
