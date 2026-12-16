// T3's own MCP client for the HTTP servers in settings, independent of any provider session: the
// Bloc Workspace reads through it and runs the writes a person approved. Credentials stay on the
// server: a T3 sign-in's token, else the server's configured headers, as the agent would send them.
import type { ResolvedMcpServer } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { mcpServerVariableRecord } from "@t3tools/contracts";

import { readLoginShellVariables } from "../os-jank.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import {
  environmentReferenceNames,
  expandEnvironmentReferences,
} from "./mcpEnvironmentReferences.ts";
import { parseCredentialDestination } from "./mcpUpstreamDestination.ts";
import { resolveAgentTools } from "./resolveAgentTools.ts";

const PROTOCOL_VERSION = "2025-06-18";
const SESSION_HEADER = "mcp-session-id";
const REQUEST_TIMEOUT = Duration.seconds(30);
const TOOLS_TTL_MS = 60_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export class McpDirectError extends Schema.TaggedError<McpDirectError>()("McpDirectError", {
  server: Schema.String,
  reason: Schema.Literals([
    "not-configured",
    "local-only",
    "unreachable",
    "sign-in-required",
    "protocol",
    /** The request may have reached the server; its outcome is unknown. */
    "timeout",
  ]),
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

export interface McpDirectTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
  readonly annotations?: unknown;
}

export interface McpDirectToolResult {
  readonly content: ReadonlyArray<unknown>;
  readonly structuredContent?: unknown;
  readonly isError: boolean;
}

export class McpDirectClient extends Context.Service<
  McpDirectClient,
  {
    /** The switched-on servers in settings, references expanded, secrets materialized. */
    readonly server: (name: string) => Effect.Effect<ResolvedMcpServer, McpDirectError>;
    readonly listTools: (
      name: string,
      options?: { readonly refresh?: boolean },
    ) => Effect.Effect<ReadonlyArray<McpDirectTool>, McpDirectError>;
    readonly callTool: (
      name: string,
      tool: string,
      args: Record<string, unknown>,
    ) => Effect.Effect<McpDirectToolResult, McpDirectError>;
  }
>()("t3/mcp/McpDirectClient") {}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** The JSON-RPC message answering `id`, from an SSE body read so far; undefined until it arrives. */
const fromEventStream = (text: string, id: number): unknown => {
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (data === "") continue;
    const message = Option.getOrUndefined(decodeJson(data));
    if (Predicate.isObject(message) && message.id === id) return message;
  }
  return undefined;
};

interface Session {
  readonly fingerprint: string;
  readonly sessionId: string | undefined;
}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const client = yield* HttpClient.HttpClient;
  const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
  const sessions = yield* Ref.make(new Map<string, Session>());
  const toolCache = yield* Ref.make(
    new Map<
      string,
      {
        readonly fingerprint: string;
        readonly at: number;
        readonly tools: ReadonlyArray<McpDirectTool>;
      }
    >(),
  );
  let nextId = 1;

  const fail = (server: string, reason: McpDirectError["reason"], detail: string) =>
    new McpDirectError({ server, reason, detail });

  const expanded = Effect.fn("McpDirectClient.expanded")(function* (server: ResolvedMcpServer) {
    const names = environmentReferenceNames([server]);
    if (names.length === 0) return server;
    const environment = yield* HostProcess.Environment;
    const unset = names.filter((name) => environment[name] === undefined);
    const shell: Partial<Record<string, string>> =
      unset.length === 0 || Option.isNone(spawner)
        ? {}
        : yield* readLoginShellVariables(unset).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner.value),
            Effect.orElseSucceed(() => ({})),
          );
    const result = expandEnvironmentReferences(
      [server],
      (name) => environment[name] ?? shell[name],
    );
    return result.servers[0];
  });

  const server = Effect.fn("McpDirectClient.server")(function* (name: string) {
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(() => fail(name, "not-configured", "T3 Code couldn't read its settings.")),
    );
    const configured = resolveAgentTools(current, null).servers.find(
      (candidate) => candidate.name === name,
    );
    if (configured === undefined) {
      return yield* fail(
        name,
        "not-configured",
        `${name} is not a switched-on MCP server in T3 Code's settings.`,
      );
    }
    if (configured.transport.type !== "http") {
      return yield* fail(
        name,
        "local-only",
        `${name} runs as a local command; the Workspace reaches HTTP servers only.`,
      );
    }
    const resolved = yield* expanded(configured);
    if (resolved === undefined) {
      return yield* fail(
        name,
        "not-configured",
        `${name} names an environment variable that isn't set.`,
      );
    }
    if (
      resolved.transport.type !== "http" ||
      parseCredentialDestination(resolved.transport.url) === undefined
    ) {
      return yield* fail(
        name,
        "not-configured",
        `${name} must use HTTPS, or plain HTTP to this machine only.`,
      );
    }
    return resolved;
  });

  const fingerprintOf = (resolved: ResolvedMcpServer) => JSON.stringify(resolved.transport);

  /** One JSON-RPC exchange; notifications (no id) return undefined. */
  const exchange = Effect.fn("McpDirectClient.exchange")(function* (
    resolved: ResolvedMcpServer,
    sessionId: string | undefined,
    message: { readonly method: string; readonly params?: unknown },
    notification = false,
  ) {
    const name = resolved.name;
    if (resolved.transport.type !== "http") {
      return yield* fail(name, "local-only", `${name} is not an HTTP server.`);
    }
    const id = nextId++;
    const configured = mcpServerVariableRecord(resolved.transport.headers);
    const token = (yield* oauth.holdsToken(resolved))
      ? yield* oauth.accessToken(resolved)
      : undefined;
    const headers: Record<string, string> = {
      ...(token === undefined
        ? configured
        : Object.fromEntries(
            Object.entries(configured).filter(
              ([header]) => header.toLowerCase() !== "authorization",
            ),
          )),
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      ...(sessionId === undefined ? {} : { [SESSION_HEADER]: sessionId }),
    };
    let request = HttpClientRequest.post(resolved.transport.url).pipe(
      HttpClientRequest.setHeaders(headers),
      HttpClientRequest.bodyJsonUnsafe({
        jsonrpc: "2.0",
        ...(notification ? {} : { id }),
        method: message.method,
        ...(message.params === undefined ? {} : { params: message.params }),
      }),
    );
    if (token !== undefined) request = HttpClientRequest.bearerToken(request, token);

    const response = yield* HttpClient.withScope(client)
      .execute(request)
      .pipe(
        // A redirect would carry the credential to an address nobody configured.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        // Span attributes would record the server's URL, which may carry a key.
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.mapError(() => fail(name, "unreachable", `${name} couldn't be reached.`)),
      );
    if (response.status === 401 || response.status === 403) {
      return yield* fail(
        name,
        "sign-in-required",
        `${name} refused T3 Code's credential (${response.status}).`,
      );
    }
    if (response.status === 404 && sessionId !== undefined) {
      return yield* fail(name, "protocol", "session-expired");
    }
    if (response.status >= 300) {
      return yield* fail(name, "unreachable", `${name} answered ${response.status}.`);
    }
    const issued = response.headers[SESSION_HEADER];
    if (notification) return { message: undefined, sessionId: issued };

    const contentType = response.headers["content-type"] ?? "";
    let text = "";
    let found: unknown;
    yield* response.stream.pipe(
      Stream.decodeText(),
      Stream.takeUntil((chunk) => {
        text += chunk;
        if (text.length > MAX_RESPONSE_BYTES) return true;
        if (contentType.includes("text/event-stream")) found = fromEventStream(text, id);
        return found !== undefined;
      }),
      Stream.runDrain,
      Effect.mapError(() => fail(name, "unreachable", `${name} broke off its answer.`)),
    );
    if (!contentType.includes("text/event-stream")) {
      found = Option.getOrUndefined(decodeJson(text));
    }
    if (!Predicate.isObject(found)) {
      return yield* fail(name, "protocol", `${name} sent no answer T3 Code could read.`);
    }
    if (Predicate.isObject(found.error)) {
      const detail = typeof found.error.message === "string" ? found.error.message : "an MCP error";
      return yield* fail(name, "protocol", `${name} answered: ${detail}`);
    }
    return { message: found.result, sessionId: issued };
  }, Effect.scoped);

  /** An initialized session for the server's current configuration, opening one when needed. */
  const session = Effect.fn("McpDirectClient.session")(function* (resolved: ResolvedMcpServer) {
    const fingerprint = fingerprintOf(resolved);
    const known = (yield* Ref.get(sessions)).get(resolved.name);
    if (known !== undefined && known.fingerprint === fingerprint) return known.sessionId;
    const opened = yield* exchange(resolved, undefined, {
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "t3code-bloc-workspace", version: "1" },
      },
    });
    yield* exchange(resolved, opened.sessionId, { method: "notifications/initialized" }, true).pipe(
      Effect.ignore,
    );
    yield* Ref.update(sessions, (current) =>
      new Map(current).set(resolved.name, { fingerprint, sessionId: opened.sessionId }),
    );
    return opened.sessionId;
  });

  /** Sends one request in a session, opening a new one once if the server forgot the old. */
  const request = Effect.fn("McpDirectClient.request")(function* (
    name: string,
    message: { readonly method: string; readonly params?: unknown },
  ) {
    const resolved = yield* server(name);
    const attempt = Effect.gen(function* () {
      const sessionId = yield* session(resolved);
      return (yield* exchange(resolved, sessionId, message)).message;
    });
    return yield* attempt.pipe(
      Effect.catchIf(
        (error) => error.reason === "protocol" && error.detail === "session-expired",
        () =>
          Ref.update(sessions, (current) => {
            const next = new Map(current);
            next.delete(name);
            return next;
          }).pipe(Effect.andThen(attempt)),
      ),
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () => Effect.fail(fail(name, "timeout", `${name} didn't answer in time.`)),
      }),
    );
  });

  const listTools = Effect.fn("McpDirectClient.listTools")(function* (
    name: string,
    options?: { readonly refresh?: boolean },
  ) {
    const resolved = yield* server(name);
    const fingerprint = fingerprintOf(resolved);
    const now = yield* Clock.currentTimeMillis;
    const cached = (yield* Ref.get(toolCache)).get(name);
    if (
      options?.refresh !== true &&
      cached !== undefined &&
      cached.fingerprint === fingerprint &&
      now - cached.at < TOOLS_TTL_MS
    ) {
      return cached.tools;
    }
    const tools: Array<McpDirectTool> = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = yield* request(name, {
        method: "tools/list",
        ...(cursor === undefined ? {} : { params: { cursor } }),
      });
      const entries = Predicate.isObject(result) && Array.isArray(result.tools) ? result.tools : [];
      for (const entry of entries) {
        if (!Predicate.isObject(entry) || typeof entry.name !== "string") continue;
        tools.push({
          name: entry.name,
          ...(typeof entry.description === "string" ? { description: entry.description } : {}),
          ...(entry.inputSchema === undefined ? {} : { inputSchema: entry.inputSchema }),
          ...(entry.annotations === undefined ? {} : { annotations: entry.annotations }),
        });
      }
      cursor =
        Predicate.isObject(result) && typeof result.nextCursor === "string"
          ? result.nextCursor
          : undefined;
      if (cursor === undefined) break;
    }
    yield* Ref.update(toolCache, (current) =>
      new Map(current).set(name, { fingerprint, at: now, tools }),
    );
    return tools;
  });

  const callTool = Effect.fn("McpDirectClient.callTool")(function* (
    name: string,
    tool: string,
    args: Record<string, unknown>,
  ) {
    const result = yield* request(name, {
      method: "tools/call",
      params: { name: tool, arguments: args },
    });
    const value = Predicate.isObject(result) ? result : {};
    return {
      content: Array.isArray(value.content) ? value.content : [],
      ...(value.structuredContent === undefined
        ? {}
        : { structuredContent: value.structuredContent }),
      isError: value.isError === true,
    } satisfies McpDirectToolResult;
  });

  return McpDirectClient.of({ server, listTools, callTool });
});

export const layer = Layer.effect(McpDirectClient, make).pipe(
  // Its own fetch client: the redirect handling above depends on it.
  Layer.provide(FetchHttpClient.layer),
);
