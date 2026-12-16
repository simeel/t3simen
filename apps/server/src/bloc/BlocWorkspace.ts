// The Bloc Workspace's server side: reads through T3's own MCP client, and proposes, decides and
// lists writes through the change guard. Every check that matters happens here, not in the UI.
import {
  BlocRequestError,
  type BlocArea,
  type BlocCapabilities,
  type BlocChangesInput,
  type BlocContextSetInput,
  type BlocDecideInput,
  type BlocProposeInput,
  type BlocReadInput,
  type BlocServerStatus,
  type BlocThreadContext,
  type BlocWorkspaceSettings,
  type McpChange,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

import * as McpChangeGuard from "../mcp/McpChangeGuard.ts";
import * as McpDirectClient from "../mcp/McpDirectClient.ts";
import { parseCredentialDestination } from "../mcp/mcpUpstreamDestination.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  SENDER_ARGUMENT,
  argumentProblem,
  classifyTool,
  resultData,
  resultText,
  stableJson,
} from "./blocTools.ts";

export class BlocWorkspace extends Context.Service<
  BlocWorkspace,
  {
    readonly capabilities: (input: {
      readonly refresh?: boolean;
    }) => Effect.Effect<BlocCapabilities, BlocRequestError>;
    readonly read: (
      input: BlocReadInput,
    ) => Effect.Effect<
      { readonly server: string; readonly data: unknown; readonly revision: string },
      BlocRequestError
    >;
    readonly propose: (input: BlocProposeInput) => Effect.Effect<McpChange, BlocRequestError>;
    readonly decide: (input: BlocDecideInput) => Effect.Effect<McpChange, BlocRequestError>;
    readonly changes: (
      input: BlocChangesInput,
    ) => Effect.Effect<ReadonlyArray<McpChange>, BlocRequestError>;
    readonly subscribeChanges: Stream.Stream<ReadonlyArray<McpChange>, BlocRequestError>;
    readonly contexts: Effect.Effect<ReadonlyArray<BlocThreadContext>, BlocRequestError>;
    readonly setContext: (
      input: BlocContextSetInput,
    ) => Effect.Effect<ReadonlyArray<BlocThreadContext>, BlocRequestError>;
  }
>()("t3/bloc/BlocWorkspace") {}

const failure = (reason: BlocRequestError["reason"], detail: string) =>
  new BlocRequestError({ reason, detail });

const fromDirect = (error: McpDirectClient.McpDirectError) =>
  failure(
    error.reason === "sign-in-required"
      ? "sign-in-required"
      : error.reason === "not-configured" || error.reason === "local-only"
        ? "no-server"
        : "unreachable",
    error.detail,
  );

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const direct = yield* McpDirectClient.McpDirectClient;
  const guard = yield* McpChangeGuard.McpChangeGuard;
  const digest = yield* Digest.Digest;

  const current = settings.getSettings.pipe(
    Effect.mapError(() => failure("unreachable", "T3 Code couldn't read its settings.")),
  );

  const enabledWorkspace = Effect.fn("BlocWorkspace.enabledWorkspace")(function* () {
    const workspace = (yield* current).blocWorkspace;
    if (!workspace.enabled) {
      return yield* failure("disabled", "Turn on the Bloc Workspace in Settings first.");
    }
    return workspace;
  });

  const serverFor = (workspace: BlocWorkspaceSettings, area: BlocArea) => {
    const name = workspace.areas[area];
    return name === undefined || name === ""
      ? Effect.fail(failure("no-server", `Choose an MCP server for ${area} in Settings.`))
      : Effect.succeed(name);
  };

  const toolFor = Effect.fn("BlocWorkspace.toolFor")(function* (server: string, tool: string) {
    const tools = yield* direct.listTools(server).pipe(Effect.mapError(fromDirect));
    const found = tools.find((entry) => entry.name === tool);
    if (found === undefined) {
      return yield* failure("missing-tool", `${server} has no tool named ${tool}.`);
    }
    return found;
  });

  const status = Effect.fn("BlocWorkspace.status")(function* (
    name: string,
    workspace: BlocWorkspaceSettings,
    refresh: boolean,
  ) {
    const guarded = workspace.guardedServers.includes(name);
    const routable = yield* direct.server(name).pipe(
      Effect.map(
        (server) =>
          server.transport.type === "http" &&
          parseCredentialDestination(server.transport.url) !== undefined,
      ),
      Effect.orElseSucceed(() => false),
    );
    const base = { name, guarded, agentWritesHeld: guarded && routable };
    return yield* direct.listTools(name, { refresh }).pipe(
      Effect.map((tools): BlocServerStatus => ({
        ...base,
        status: "ready",
        tools: tools.map((tool) => ({
          name: tool.name,
          kind: classifyTool(tool.name, tool.annotations),
          ...(tool.description === undefined ? {} : { description: tool.description }),
          ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
        })),
      })),
      Effect.catch((error) =>
        Effect.succeed<BlocServerStatus>({
          ...base,
          status:
            error.reason === "sign-in-required"
              ? "sign-in-required"
              : error.reason === "local-only"
                ? "local-only"
                : "unreachable",
          error: error.detail,
          tools: [],
        }),
      ),
    );
  });

  const capabilities = Effect.fn("BlocWorkspace.capabilities")(function* (input: {
    readonly refresh?: boolean;
  }) {
    const all = yield* current;
    const workspace = all.blocWorkspace;
    const names = workspace.enabled
      ? [
          ...new Set([
            ...Object.values(workspace.areas).filter(
              (name): name is string => typeof name === "string" && name !== "",
            ),
            ...workspace.guardedServers,
          ]),
        ]
      : [];
    const servers = yield* Effect.forEach(
      names,
      (name) => status(name, workspace, input.refresh === true),
      { concurrency: 4 },
    );
    return {
      settings: workspace,
      servers,
      gatewayEnabled: all.mcpGatewayEnabled,
      checkedAt: DateTime.formatIso(yield* DateTime.now),
    } satisfies BlocCapabilities;
  });

  const read = Effect.fn("BlocWorkspace.read")(function* (input: BlocReadInput) {
    const workspace = yield* enabledWorkspace();
    const server = yield* serverFor(workspace, input.area);
    const tool = yield* toolFor(server, input.tool);
    if (classifyTool(tool.name, tool.annotations) !== "read") {
      return yield* failure(
        "not-read-only",
        `${input.tool} can change data, so it needs a preview and approval.`,
      );
    }
    const problem = argumentProblem(tool.inputSchema, input.args);
    if (problem !== undefined) return yield* failure("invalid-arguments", problem);
    const result = yield* direct
      .callTool(server, input.tool, input.args)
      .pipe(Effect.mapError(fromDirect));
    if (result.isError) return yield* failure("tool-error", resultText(result));
    const data = resultData(result);
    const revision = yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(stableJson(data)),
    );
    return { server, data, revision };
  });

  const propose = Effect.fn("BlocWorkspace.propose")(function* (input: BlocProposeInput) {
    const workspace = yield* enabledWorkspace();
    const server = yield* serverFor(workspace, input.area);
    const tool = yield* toolFor(server, input.tool);
    const problem = argumentProblem(tool.inputSchema, input.args);
    if (problem !== undefined) return yield* failure("invalid-arguments", problem);
    const takesSender =
      SENDER_ARGUMENT in input.args ||
      (Predicate.isObject(tool.inputSchema) &&
        Predicate.isObject(tool.inputSchema.properties) &&
        SENDER_ARGUMENT in tool.inputSchema.properties);
    if (takesSender) {
      if (workspace.senderAgentId === null) {
        return yield* failure(
          "invalid-arguments",
          "Confirm which help-center agent replies are sent as, in Settings.",
        );
      }
      if (input.args[SENDER_ARGUMENT] !== workspace.senderAgentId) {
        return yield* failure(
          "invalid-arguments",
          "The Workspace sends only as the help-center agent confirmed in Settings.",
        );
      }
    }
    return yield* guard.hold({
      threadId: input.threadId,
      server,
      tool: input.tool,
      args: input.args,
      origin: "workspace",
      supersedes: input.supersedes,
    });
  });

  return BlocWorkspace.of({
    capabilities,
    read,
    propose,
    decide: guard.decide,
    changes: guard.list,
    subscribeChanges: guard.changes,
    contexts: guard.contexts,
    setContext: guard.setContext,
  });
});

export const layer = Layer.effect(BlocWorkspace, make);
