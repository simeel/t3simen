import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** What a Bloc Workspace feature needs a server for; each maps to one configured MCP server. */
export const BlocArea = Schema.Literals([
  "support",
  "helpCenter",
  "website",
  "members",
  "feedback",
  "customers",
]);
export type BlocArea = typeof BlocArea.Type;

const BlocAreaServers = Schema.Struct({
  support: Schema.optionalKey(Schema.String),
  helpCenter: Schema.optionalKey(Schema.String),
  website: Schema.optionalKey(Schema.String),
  members: Schema.optionalKey(Schema.String),
  feedback: Schema.optionalKey(Schema.String),
  customers: Schema.optionalKey(Schema.String),
});

export const BlocWorkspaceSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Configured MCP server name per area; an area without one is unavailable. */
  areas: BlocAreaServers.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Servers whose writes T3 holds for approval, from the Workspace and from agents via the gateway. */
  guardedServers: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** The help-center agent replies are sent as; confirmed by the user, never guessed. */
  senderAgentId: Schema.NullOr(Schema.Int).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  defaultLock: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  autoRefreshSeconds: Schema.Int.pipe(Schema.withDecodingDefault(Effect.succeed(60))),
  historyDays: Schema.Int.pipe(Schema.withDecodingDefault(Effect.succeed(30))),
});
export type BlocWorkspaceSettings = typeof BlocWorkspaceSettings.Type;

export const BlocWorkspaceSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  areas: Schema.optionalKey(BlocAreaServers),
  guardedServers: Schema.optionalKey(Schema.Array(Schema.String)),
  senderAgentId: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  defaultLock: Schema.optionalKey(Schema.Boolean),
  autoRefreshSeconds: Schema.optionalKey(Schema.Int),
  historyDays: Schema.optionalKey(Schema.Int),
});

/** How T3 classifies a tool call. Unknown is treated as a write. */
export const McpChangeKind = Schema.Literals([
  "read",
  "create",
  "update",
  "delete",
  "send",
  "financial",
  "unknown",
]);
export type McpChangeKind = typeof McpChangeKind.Type;

export const McpChangeStatus = Schema.Literals([
  "proposed",
  "awaiting",
  "executing",
  "completed",
  "rejected",
  "failed",
  "stale",
  "unknown",
]);
export type McpChangeStatus = typeof McpChangeStatus.Type;

export const McpChangeRenderer = Schema.Literals([
  "menu",
  "reply",
  "status",
  "text",
  "create",
  "delete",
  "generic",
]);
export type McpChangeRenderer = typeof McpChangeRenderer.Type;

export const McpChangeTarget = Schema.Struct({
  customer: Schema.optionalKey(Schema.String),
  siteId: Schema.optionalKey(Schema.Number),
  ticketId: Schema.optionalKey(Schema.String),
  object: Schema.optionalKey(Schema.String),
});
export type McpChangeTarget = typeof McpChangeTarget.Type;

export const McpChange = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: Schema.NullOr(ThreadId),
  server: Schema.String,
  tool: Schema.String,
  kind: McpChangeKind,
  renderer: McpChangeRenderer,
  status: McpChangeStatus,
  /** Who asked: an agent through the gateway, or the person in the Workspace. */
  origin: Schema.Literals(["agent", "workspace"]),
  /** "held": nothing ran before the decision. "observed": T3 only saw it afterwards. */
  enforcement: Schema.Literals(["held", "observed"]),
  /** Arguments as they will be sent, sensitive values masked. */
  args: Schema.Unknown,
  before: Schema.optionalKey(Schema.Unknown),
  after: Schema.optionalKey(Schema.Unknown),
  target: McpChangeTarget,
  /** The thread's locked customer when the call names another one. */
  lockMismatch: Schema.optionalKey(
    Schema.Struct({ expected: Schema.String, actual: Schema.String }),
  ),
  /** The target could not be tied to the thread's customer. */
  unverifiedTarget: Schema.Boolean,
  warnings: Schema.Array(Schema.String),
  /** Must accompany a decision; binds it to this exact preview. */
  approvalKey: Schema.String,
  result: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  supersedes: Schema.optionalKey(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type McpChange = typeof McpChange.Type;

export const BlocCustomerContext = Schema.Struct({
  organizationName: TrimmedNonEmptyString,
  siteId: Schema.optionalKey(Schema.Int),
  domain: Schema.optionalKey(Schema.String),
  orgNumber: Schema.optionalKey(Schema.String),
  customerCardId: Schema.optionalKey(Schema.String),
  ticketId: Schema.optionalKey(Schema.String),
  ticketSubject: Schema.optionalKey(Schema.String),
  contactEmail: Schema.optionalKey(Schema.String),
  locked: Schema.Boolean,
  pinned: Schema.optionalKey(Schema.Boolean),
  /** "mcp" only when a Bloc tool returned these values; anything typed is "manual". */
  source: Schema.Literals(["mcp", "manual"]),
  verifiedAt: Schema.optionalKey(IsoDateTime),
  notes: Schema.optionalKey(Schema.String),
});
export type BlocCustomerContext = typeof BlocCustomerContext.Type;

export const BlocThreadContext = Schema.Struct({
  threadId: ThreadId,
  context: BlocCustomerContext,
  updatedAt: IsoDateTime,
});
export type BlocThreadContext = typeof BlocThreadContext.Type;

export const BlocToolInfo = Schema.Struct({
  name: Schema.String,
  kind: McpChangeKind,
  description: Schema.optionalKey(Schema.String),
  inputSchema: Schema.optionalKey(Schema.Unknown),
});
export type BlocToolInfo = typeof BlocToolInfo.Type;

export const BlocServerStatus = Schema.Struct({
  name: Schema.String,
  status: Schema.Literals(["ready", "unreachable", "sign-in-required", "local-only"]),
  error: Schema.optionalKey(Schema.String),
  tools: Schema.Array(BlocToolInfo),
  guarded: Schema.Boolean,
  /** Agents reach it through T3's gateway, so their writes can be held. */
  agentWritesHeld: Schema.Boolean,
});
export type BlocServerStatus = typeof BlocServerStatus.Type;

export const BlocCapabilities = Schema.Struct({
  settings: BlocWorkspaceSettings,
  servers: Schema.Array(BlocServerStatus),
  gatewayEnabled: Schema.Boolean,
  checkedAt: IsoDateTime,
});
export type BlocCapabilities = typeof BlocCapabilities.Type;

export const BlocReadInput = Schema.Struct({
  area: BlocArea,
  tool: TrimmedNonEmptyString,
  args: Schema.Record(Schema.String, Schema.Unknown),
});
export type BlocReadInput = typeof BlocReadInput.Type;

export const BlocReadResult = Schema.Struct({
  server: Schema.String,
  data: Schema.Unknown,
  revision: Schema.String,
});
export type BlocReadResult = typeof BlocReadResult.Type;

export const BlocProposeInput = Schema.Struct({
  threadId: Schema.NullOr(ThreadId),
  area: BlocArea,
  tool: TrimmedNonEmptyString,
  args: Schema.Record(Schema.String, Schema.Unknown),
  supersedes: Schema.optionalKey(Schema.String),
});
export type BlocProposeInput = typeof BlocProposeInput.Type;

export const BlocDecideInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  approvalKey: Schema.String,
  decision: Schema.Literals(["approve", "reject", "recheck"]),
  /** Approves a change whose target is another customer than the locked one, this once. */
  allowOnce: Schema.optionalKey(Schema.Boolean),
});
export type BlocDecideInput = typeof BlocDecideInput.Type;

export const BlocChangesInput = Schema.Struct({
  threadId: Schema.optionalKey(ThreadId),
  customer: Schema.optionalKey(Schema.String),
});
export type BlocChangesInput = typeof BlocChangesInput.Type;

export const BlocContextSetInput = Schema.Struct({
  threadId: ThreadId,
  context: Schema.NullOr(BlocCustomerContext),
});
export type BlocContextSetInput = typeof BlocContextSetInput.Type;

export class BlocRequestError extends Schema.TaggedError<BlocRequestError>()("BlocRequestError", {
  reason: Schema.Literals([
    "disabled",
    "no-server",
    "missing-tool",
    "not-read-only",
    "invalid-arguments",
    "unreachable",
    "sign-in-required",
    "tool-error",
    "not-found",
    "stale",
    "customer-lock",
    "busy",
  ]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}
