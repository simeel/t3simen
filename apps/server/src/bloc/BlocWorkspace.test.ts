import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  ThreadId,
  type BlocCustomerContext,
  type ResolvedMcpServer,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { FetchHttpClient } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as McpChangeGuard from "../mcp/McpChangeGuard.ts";
import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as McpDirectClient from "../mcp/McpDirectClient.ts";
import * as McpGateway from "../mcp/McpGateway.ts";
import { agentTools } from "../mcp/resolveAgentTools.ts";
import { runMigrations } from "../persistence/Migrations.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BlocWorkspace from "./BlocWorkspace.ts";
import { classifyTool } from "./blocTools.ts";
import { startMockBlocMcpServer, type MockBlocServer } from "./testing/mockBlocMcpServer.ts";

class Mock extends Context.Service<Mock, MockBlocServer>()("t3/bloc/BlocWorkspace.test/Mock") {}

const mockLayer = Layer.effect(
  Mock,
  Effect.acquireRelease(
    Effect.promise(() => startMockBlocMcpServer({ token: "test-token" })),
    (mock) => Effect.promise(mock.close),
  ),
);

const server = (url: string, name: string): ResolvedMcpServer => ({
  name,
  transport: {
    type: "http",
    url,
    headers: [{ name: "X-MCP-Token", value: "test-token", sensitive: true }],
  },
});

const settingsLayer = Layer.unwrap(
  Effect.gen(function* () {
    const mock = yield* Mock;
    return ServerSettings.layerTest({
      mcpServers: {
        "bloc-mock": { enabled: true, transport: server(mock.url, "bloc-mock").transport },
        "open-mock": { enabled: true, transport: server(mock.url, "open-mock").transport },
      },
      blocWorkspace: {
        enabled: true,
        areas: { support: "bloc-mock", website: "bloc-mock", helpCenter: "open-mock" },
        guardedServers: ["bloc-mock"],
        senderAgentId: 7,
      },
    });
  }),
);

const database = NodeSqliteClient.layer({ filename: ":memory:" });
// T3 holds no sign-in here, so servers are reached on their configured headers.
const oauth = McpClientOAuth.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-bloc-workspace-test-" })),
);
const base = Layer.mergeAll(database, settingsLayer, McpGateway.layer).pipe(
  Layer.provideMerge(oauth),
  Layer.provideMerge(mockLayer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
);
const guardLayer = McpChangeGuard.layer.pipe(
  Layer.provideMerge(McpDirectClient.layer),
  Layer.provide(McpAppModelContext.layer),
);

const layer = it.layer(
  BlocWorkspace.layer.pipe(
    Layer.provideMerge(guardLayer),
    Layer.provideMerge(McpAppModelContext.layer),
    Layer.provideMerge(
      Layer.effectDiscard(runMigrations().pipe(Effect.orDie)).pipe(Layer.provideMerge(base)),
    ),
  ),
);

const thread = ThreadId.make("thread-bloc");
const lockedTo: BlocCustomerContext = {
  organizationName: "Steinskogen IL (TEST)",
  siteId: 14938,
  ticketId: "T-1",
  locked: true,
  source: "mcp",
};

const failureReason = <A, E extends { readonly reason: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.reason),
  );

layer("BlocWorkspace", (it) => {
  it.effect("classifies tools by name first, unknown as a write", () =>
    Effect.sync(() => {
      assert.strictEqual(classifyTool("get_ticket"), "read");
      assert.strictEqual(classifyTool("reply_to_ticket"), "send");
      assert.strictEqual(classifyTool("update_website_menu"), "update");
      assert.strictEqual(classifyTool("end_site_subscription"), "financial");
      assert.strictEqual(classifyTool("bloc_menu_items"), "read");
      assert.strictEqual(classifyTool("bloc_form_product_price"), "unknown");
      // A tool whose name writes stays a write whatever its annotations claim.
      assert.strictEqual(classifyTool("delete_page", { readOnlyHint: true }), "delete");
    }),
  );

  it.effect("reports servers and their tools without a provider session", () =>
    Effect.gen(function* () {
      const workspace = yield* BlocWorkspace.BlocWorkspace;
      const capabilities = yield* workspace.capabilities({ refresh: true });
      const guarded = capabilities.servers.find((entry) => entry.name === "bloc-mock");
      assert.strictEqual(guarded?.status, "ready");
      assert.isTrue(guarded?.guarded);
      assert.isTrue(guarded?.agentWritesHeld);
      assert.strictEqual(
        guarded?.tools.find((tool) => tool.name === "reply_to_ticket")?.kind,
        "send",
      );
      assert.isFalse(capabilities.servers.find((entry) => entry.name === "open-mock")?.guarded);
    }),
  );

  it.effect("reads only read tools, with checked arguments", () =>
    Effect.gen(function* () {
      const workspace = yield* BlocWorkspace.BlocWorkspace;
      const ticket = yield* workspace.read({
        area: "support",
        tool: "get_ticket",
        args: { ticketId: "T-1" },
      });
      assert.strictEqual(ticket.server, "bloc-mock");
      assert.match(ticket.revision, /^[0-9a-f]{64}$/);
      assert.strictEqual(
        yield* failureReason(
          workspace.read({ area: "support", tool: "reply_to_ticket", args: {} }),
        ),
        "not-read-only",
      );
      assert.strictEqual(
        yield* failureReason(workspace.read({ area: "support", tool: "get_ticket", args: {} })),
        "invalid-arguments",
      );
      assert.strictEqual(
        yield* failureReason(workspace.read({ area: "members", tool: "get_ticket", args: {} })),
        "no-server",
      );
    }),
  );

  it.effect("holds a reply until approved, runs it once, and verifies it", () =>
    Effect.gen(function* () {
      const workspace = yield* BlocWorkspace.BlocWorkspace;
      const mock = yield* Mock;
      const args = { agentId: 7, ticketId: "T-1", message: "Kontaktsiden er tilbake i menyen." };
      assert.strictEqual(
        yield* failureReason(
          workspace.propose({
            threadId: thread,
            area: "support",
            tool: "reply_to_ticket",
            args: { ...args, agentId: 8 },
          }),
        ),
        "invalid-arguments",
      );
      const change = yield* workspace.propose({
        threadId: thread,
        area: "support",
        tool: "reply_to_ticket",
        args,
      });
      assert.strictEqual(change.status, "awaiting");
      assert.strictEqual(change.renderer, "reply");
      assert.isFalse(mock.calls.some((call) => call.tool === "reply_to_ticket"));

      assert.strictEqual(
        yield* failureReason(
          workspace.decide({ id: change.id, approvalKey: "wrong", decision: "approve" }),
        ),
        "stale",
      );
      const done = yield* workspace.decide({
        id: change.id,
        approvalKey: change.approvalKey,
        decision: "approve",
      });
      assert.strictEqual(done.status, "completed");
      assert.strictEqual(done.approvalKey, "");
      const again = yield* workspace.decide({
        id: change.id,
        approvalKey: change.approvalKey,
        decision: "approve",
      });
      assert.strictEqual(again.status, "completed");
      assert.strictEqual(mock.calls.filter((call) => call.tool === "reply_to_ticket").length, 1);
      assert.strictEqual(mock.state.tickets[0]?.replies.length, 1);
    }),
  );

  it.effect("marks a change stale when Bloc changed, and rechecks it", () =>
    Effect.gen(function* () {
      const workspace = yield* BlocWorkspace.BlocWorkspace;
      const mock = yield* Mock;
      const change = yield* workspace.propose({
        threadId: null,
        area: "support",
        tool: "update_ticket_status",
        args: { agentId: 7, ticketId: "T-2", status: "Pending" },
      });
      mock.state.tickets[1]!.subject = "Endret av en kollega";
      const stale = yield* workspace.decide({
        id: change.id,
        approvalKey: change.approvalKey,
        decision: "approve",
      });
      assert.strictEqual(stale.status, "stale");
      assert.isFalse(mock.calls.some((call) => call.tool === "update_ticket_status"));
      const rechecked = yield* workspace.decide({
        id: change.id,
        approvalKey: change.approvalKey,
        decision: "recheck",
      });
      assert.strictEqual(rechecked.status, "awaiting");
      assert.notStrictEqual(rechecked.approvalKey, change.approvalKey);
      const done = yield* workspace.decide({
        id: change.id,
        approvalKey: rechecked.approvalKey,
        decision: "approve",
      });
      assert.strictEqual(done.status, "completed");
      assert.strictEqual(mock.state.tickets[1]?.status, "Pending");
    }),
  );

  it.effect("enforces the customer lock on the server", () =>
    Effect.gen(function* () {
      const workspace = yield* BlocWorkspace.BlocWorkspace;
      const mock = yield* Mock;
      yield* workspace.setContext({ threadId: thread, context: lockedTo });
      const items = [{ itemId: 5, parentId: 0, pageId: 51, title: "Ny forside" }];
      const change = yield* workspace.propose({
        threadId: thread,
        area: "website",
        tool: "update_website_menu",
        args: { siteId: 20001, items },
      });
      assert.strictEqual(change.renderer, "menu");
      assert.isDefined(change.lockMismatch);
      assert.strictEqual(
        yield* failureReason(
          workspace.decide({ id: change.id, approvalKey: change.approvalKey, decision: "approve" }),
        ),
        "customer-lock",
      );
      assert.isFalse(mock.calls.some((call) => call.tool === "update_website_menu"));
      const done = yield* workspace.decide({
        id: change.id,
        approvalKey: change.approvalKey,
        decision: "approve",
        allowOnce: true,
      });
      assert.strictEqual(done.status, "completed");
      assert.deepStrictEqual(mock.state.menus.get(20001), items);

      const notes = yield* (yield* McpAppModelContext.McpAppModelContext).forThread(thread);
      assert.isTrue(notes.some((note) => note.text.includes("Steinskogen IL (TEST)")));
      yield* workspace.setContext({ threadId: thread, context: null });
      assert.strictEqual((yield* workspace.contexts).length, 0);
    }),
  );

  it.effect("holds an agent's write to a guarded server and lets reads pass", () =>
    Effect.gen(function* () {
      const guard = yield* McpChangeGuard.McpChangeGuard;
      const mock = yield* Mock;
      const body = (method: string, name: string, args: object) =>
        new TextEncoder().encode(
          JSON.stringify({ jsonrpc: "2.0", id: 9, method, params: { name, arguments: args } }),
        );
      const write = body("tools/call", "reply_to_ticket", {
        agentId: 7,
        ticketId: "T-2",
        message: "Fra agenten",
      });
      const held = yield* guard.interceptAgentCall({
        threadId: thread,
        server: "bloc-mock",
        body: write,
      });
      assert.isTrue(Option.isSome(held));
      const answer = Option.getOrThrow(held) as {
        readonly id: number;
        readonly result: {
          readonly structuredContent: { readonly t3HeldChange: { readonly id: string } };
        };
      };
      assert.strictEqual(answer.id, 9);
      assert.isFalse(mock.calls.some((call) => call.args.message === "Fra agenten"));
      // A retry finds the change it already has.
      const retried = yield* guard.interceptAgentCall({
        threadId: thread,
        server: "bloc-mock",
        body: write,
      });
      const retriedAnswer = Option.getOrThrow(retried) as typeof answer;
      assert.strictEqual(
        retriedAnswer.result.structuredContent.t3HeldChange.id,
        answer.result.structuredContent.t3HeldChange.id,
      );
      const change = (yield* guard.list({ threadId: thread })).find(
        (entry) => entry.id === answer.result.structuredContent.t3HeldChange.id,
      );
      assert.strictEqual(change?.origin, "agent");
      assert.strictEqual(change?.enforcement, "held");

      const read = yield* guard.interceptAgentCall({
        threadId: thread,
        server: "bloc-mock",
        body: body("tools/call", "get_ticket", { ticketId: "T-2" }),
      });
      assert.isTrue(Option.isNone(read));
      const unguarded = yield* guard.interceptAgentCall({
        threadId: thread,
        server: "open-mock",
        body: write,
      });
      assert.isTrue(Option.isNone(unguarded));

      const rejected = yield* guard.decide({
        id: change!.id,
        approvalKey: change!.approvalKey,
        decision: "reject",
      });
      assert.strictEqual(rejected.status, "rejected");
      assert.isFalse(mock.calls.some((call) => call.args.message === "Fra agenten"));
    }),
  );

  it.effect("routes guarded servers through the gateway even with Labs off", () =>
    Effect.gen(function* () {
      const gateway = yield* McpGateway.McpGateway;
      const mock = yield* Mock;
      const routed = yield* gateway.route({
        enabled: false,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        threadId: thread,
        credentialId: "credential-bloc",
        endpoint: "http://127.0.0.1:3773/mcp",
        authorizationHeader: "Bearer session-bloc",
        tools: agentTools([server(mock.url, "bloc-mock"), server(mock.url, "open-mock")], []),
      });
      const guarded = routed.servers.find((entry) => entry.name === "bloc-mock");
      const open = routed.servers.find((entry) => entry.name === "open-mock");
      assert.strictEqual(
        guarded?.transport.type === "http" ? guarded.transport.url : undefined,
        "http://127.0.0.1:3773/mcp/up/bloc-mock",
      );
      assert.deepStrictEqual(open, server(mock.url, "open-mock"));
      assert.isTrue(yield* gateway.routes(thread, "bloc-mock"));
    }),
  );

  it.effect("records a write cut short by a restart as unknown, never rerun", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO fork_bloc_changes (
          id, thread_id, server, tool, kind, renderer, status, origin, enforcement, args_json,
          target_json, unverified_target, warnings_json, approval_key, created_at, updated_at
        ) VALUES (
          'interrupted', NULL, 'bloc-mock', 'reply_to_ticket', 'send', 'reply', 'executing',
          'workspace', 'held', '{}', '{}', 0, '[]', '', '2026-12-14T00:00:00.000Z',
          '2026-12-14T00:00:00.000Z'
        )
      `;
      const restarted = yield* McpChangeGuard.McpChangeGuard.pipe(
        Effect.provide(guardLayer.pipe(Layer.fresh)),
      );
      const changes = yield* restarted.list({});
      const interrupted = changes.find((change) => change.id === "interrupted");
      assert.strictEqual(interrupted?.status, "unknown");
      assert.strictEqual(interrupted?.approvalKey, "");
    }),
  );
});
