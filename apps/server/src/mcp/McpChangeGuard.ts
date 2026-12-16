// Holds writes to guarded MCP servers until a person decides, then runs each approved one once.
// Agents' calls arrive through the gateway (McpGatewayHttp) and are held before anything reaches
// the server; the Workspace proposes its own. Either way the decision and the execution are here.
import {
  BlocRequestError,
  ThreadId,
  TurnItemId,
  type BlocChangesInput,
  type BlocContextSetInput,
  type BlocCustomerContext,
  type BlocDecideInput,
  type BlocThreadContext,
  type McpChange,
  type McpChangeKind,
  type McpChangeStatus,
} from "@t3tools/contracts";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import {
  checkLock,
  classifyTool,
  maskArgs,
  readBackFor,
  rendererFor,
  resultData,
  resultText,
  SENDER_ARGUMENT,
  stableJson,
  type Args,
} from "../bloc/blocTools.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpDirectClient from "./McpDirectClient.ts";
import * as McpGateway from "./McpGateway.ts";

const MAX_AWAITING = 200;
const MAX_LISTED = 200;
const MAX_RESULT_CHARS = 4000;
const CHANGES_NOTE_ITEM = `${McpAppModelContext.SERVER_NOTE_PREFIX}bloc-changes`;
const CUSTOMER_NOTE_ITEM = `${McpAppModelContext.SERVER_NOTE_PREFIX}bloc-customer`;

export interface HoldInput {
  readonly threadId: ThreadId | null;
  readonly server: string;
  readonly tool: string;
  readonly args: Args;
  readonly origin: McpChange["origin"];
  readonly supersedes?: string | undefined;
}

export class McpChangeGuard extends Context.Service<
  McpChangeGuard,
  {
    /** Whether T3 holds writes to this server: Workspace on and the server listed as guarded. */
    readonly guarded: (server: string) => Effect.Effect<boolean>;
    readonly kindOf: (server: string, tool: string) => Effect.Effect<McpChangeKind>;
    readonly hold: (input: HoldInput) => Effect.Effect<McpChange, BlocRequestError>;
    readonly decide: (input: BlocDecideInput) => Effect.Effect<McpChange, BlocRequestError>;
    readonly list: (
      filter: BlocChangesInput,
    ) => Effect.Effect<ReadonlyArray<McpChange>, BlocRequestError>;
    /** The current list, then again after every change. */
    readonly changes: Stream.Stream<ReadonlyArray<McpChange>, BlocRequestError>;
    readonly contexts: Effect.Effect<ReadonlyArray<BlocThreadContext>, BlocRequestError>;
    readonly setContext: (
      input: BlocContextSetInput,
    ) => Effect.Effect<ReadonlyArray<BlocThreadContext>, BlocRequestError>;
    /**
     * For a JSON-RPC body an agent sent a guarded server: the answer T3 gives instead of
     * forwarding it, or none when it may pass. Fails closed: a call T3 can't hold is refused.
     */
    readonly interceptAgentCall: (input: {
      readonly threadId: ThreadId;
      readonly server: string;
      readonly body: Uint8Array;
    }) => Effect.Effect<Option.Option<unknown>>;
  }
>()("t3/mcp/McpChangeGuard") {}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const parse = (text: unknown): unknown =>
  typeof text === "string" ? Option.getOrUndefined(decodeJson(text)) : undefined;

interface ChangeRow {
  readonly id: string;
  readonly thread_id: string | null;
  readonly server: string;
  readonly tool: string;
  readonly kind: McpChangeKind;
  readonly renderer: McpChange["renderer"];
  readonly status: McpChangeStatus;
  readonly origin: McpChange["origin"];
  readonly enforcement: McpChange["enforcement"];
  readonly args_json: string;
  readonly before_json: string | null;
  readonly before_revision: string | null;
  readonly after_json: string | null;
  readonly target_json: string;
  readonly lock_mismatch_json: string | null;
  readonly unverified_target: number;
  readonly warnings_json: string;
  readonly approval_key: string;
  readonly context_revision: string | null;
  readonly result: string | null;
  readonly error: string | null;
  readonly supersedes: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const toChange = (row: ChangeRow): McpChange => {
  const before = parse(row.before_json);
  const after = parse(row.after_json);
  const lockMismatch = parse(row.lock_mismatch_json);
  const warnings = parse(row.warnings_json);
  return {
    id: row.id,
    threadId: row.thread_id === null ? null : ThreadId.make(row.thread_id),
    server: row.server,
    tool: row.tool,
    kind: row.kind,
    renderer: row.renderer,
    status: row.status,
    origin: row.origin,
    enforcement: row.enforcement,
    args: maskArgs(parse(row.args_json) ?? {}),
    ...(before === undefined ? {} : { before: maskArgs(before) }),
    ...(after === undefined ? {} : { after: maskArgs(after) }),
    target: (parse(row.target_json) as McpChange["target"] | undefined) ?? {},
    ...(Predicate.isObject(lockMismatch) &&
    typeof lockMismatch.expected === "string" &&
    typeof lockMismatch.actual === "string"
      ? { lockMismatch: { expected: lockMismatch.expected, actual: lockMismatch.actual } }
      : {}),
    unverifiedTarget: row.unverified_target === 1,
    warnings: Array.isArray(warnings)
      ? warnings.filter((entry): entry is string => typeof entry === "string")
      : [],
    // Only an awaiting change can be decided; others carry no key a client could replay.
    approvalKey: row.status === "awaiting" ? row.approval_key : "",
    ...(row.result === null ? {} : { result: row.result }),
    ...(row.error === null ? {} : { error: row.error }),
    ...(row.supersedes === null ? {} : { supersedes: row.supersedes }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
};

const failure = (reason: BlocRequestError["reason"], detail: string) =>
  new BlocRequestError({ reason, detail });

const truncate = (text: string) =>
  text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}…` : text;

const STATUS_WORDS: Partial<Record<McpChangeStatus, string>> = {
  completed: "approved by the user and completed",
  rejected: "rejected by the user; do not retry unless they ask",
  failed: "approved, but the server refused it",
  unknown: "approved, but T3 couldn't confirm the outcome; check before trying again",
  stale: "out of date: the target changed in Bloc after the preview",
  awaiting: "waiting for the user's decision in T3 Code",
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  const direct = yield* McpDirectClient.McpDirectClient;
  const modelContext = yield* McpAppModelContext.McpAppModelContext;
  const gateway = yield* McpGateway.McpGateway;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const ticks = yield* PubSub.sliding<void>(1);

  const storage = (cause: unknown) =>
    Effect.logWarning("bloc.storage-failed", { cause }).pipe(
      Effect.andThen(Effect.fail(failure("unreachable", "T3 Code couldn't store the change."))),
    );

  // A fork table outside the numbered migrations, so updating from upstream never collides.
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_bloc_changes (
      id TEXT PRIMARY KEY,
      thread_id TEXT,
      server TEXT NOT NULL,
      tool TEXT NOT NULL,
      kind TEXT NOT NULL,
      renderer TEXT NOT NULL,
      status TEXT NOT NULL,
      origin TEXT NOT NULL,
      enforcement TEXT NOT NULL,
      args_json TEXT NOT NULL,
      before_json TEXT,
      before_revision TEXT,
      after_json TEXT,
      target_json TEXT NOT NULL,
      lock_mismatch_json TEXT,
      unverified_target INTEGER NOT NULL,
      warnings_json TEXT NOT NULL,
      approval_key TEXT NOT NULL,
      context_revision TEXT,
      result TEXT,
      error TEXT,
      supersedes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS fork_bloc_changes_updated_idx ON fork_bloc_changes (updated_at)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_bloc_contexts (
      thread_id TEXT PRIMARY KEY,
      context_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const workspaceSettings = settings.getSettings.pipe(
    Effect.map((current) => current.blocWorkspace),
    Effect.orElseSucceed(() => undefined),
  );

  // A restart cut these short: whether they reached the server is unknown, and they never rerun.
  yield* sql`
    UPDATE fork_bloc_changes
    SET status = 'unknown', approval_key = '', updated_at = ${yield* now},
      error = 'T3 Code restarted while this ran. Check the result in Bloc before trying again.'
    WHERE status = 'executing'
  `;
  const historyDays = (yield* workspaceSettings)?.historyDays ?? 30;
  const cutoff = DateTime.formatIso(
    DateTime.subtract(yield* DateTime.now, { days: Math.max(1, historyDays) }),
  );
  yield* sql`
    DELETE FROM fork_bloc_changes
    WHERE updated_at < ${cutoff} AND status NOT IN ('awaiting', 'executing')
  `;

  const revision = (data: unknown) =>
    digest.digestHex(Digest.sha256, new TextEncoder().encode(stableJson(data)));
  const newKey = random.randomBytes(18).pipe(Effect.map(Base64Url.encode));

  const guarded = Effect.fn("McpChangeGuard.guarded")(function* (server: string) {
    const current = yield* workspaceSettings;
    return current !== undefined && current.enabled && current.guardedServers.includes(server);
  });

  const kindOf = Effect.fn("McpChangeGuard.kindOf")(function* (server: string, tool: string) {
    const tools = yield* direct.listTools(server).pipe(Effect.orElseSucceed(() => []));
    return classifyTool(tool, tools.find((entry) => entry.name === tool)?.annotations);
  });

  const row = Effect.fn("McpChangeGuard.row")(function* (id: string) {
    const rows = yield* sql<ChangeRow>`SELECT * FROM fork_bloc_changes WHERE id = ${id}`.pipe(
      Effect.catch(storage),
    );
    const found = rows[0];
    if (found === undefined) return yield* failure("not-found", "No such change.");
    return found;
  });

  const contextFor = Effect.fn("McpChangeGuard.contextFor")(function* (threadId: ThreadId | null) {
    if (threadId === null) return null;
    const rows = yield* sql<{ readonly context_json: string }>`
      SELECT context_json FROM fork_bloc_contexts WHERE thread_id = ${threadId}
    `.pipe(Effect.catch(storage));
    const context = parse(rows[0]?.context_json);
    return Predicate.isObject(context) && typeof context.organizationName === "string"
      ? (context as BlocCustomerContext)
      : null;
  });

  /** The object a write changes, read now, with its revision; undefined when T3 can't read it. */
  const readCurrent = Effect.fn("McpChangeGuard.readCurrent")(function* (
    server: string,
    tool: string,
    args: Args,
  ) {
    const readBack = readBackFor(tool, args);
    if (readBack === undefined) return undefined;
    const result = yield* direct.callTool(server, readBack.tool, readBack.args).pipe(Effect.option);
    if (Option.isNone(result) || result.value.isError) return null;
    const data = resultData(result.value);
    return { data, revision: yield* revision(data) };
  });

  const publish = PubSub.publish(ticks, undefined);

  /** One note per thread listing its recent decided changes, so the agent learns outcomes. */
  const noteOutcomes = Effect.fn("McpChangeGuard.noteOutcomes")(
    function* (threadId: ThreadId | null) {
      if (threadId === null) return;
      const rows = yield* sql<ChangeRow>`
        SELECT * FROM fork_bloc_changes
        WHERE thread_id = ${threadId}
        ORDER BY updated_at DESC
        LIMIT 5
      `;
      const lines = rows.map(
        (entry) =>
          `- change ${entry.id}: ${entry.tool} on ${entry.server} was ${STATUS_WORDS[entry.status] ?? entry.status}.`,
      );
      yield* modelContext.set({
        threadId,
        itemId: TurnItemId.make(CHANGES_NOTE_ITEM),
        server: "t3-bloc-workspace",
        tool: "changes",
        text:
          lines.length === 0
            ? ""
            : `Writes to guarded Bloc MCP servers are held by T3 Code until the user decides.\n${lines.join("\n")}`,
      });
    },
    (effect) => effect.pipe(Effect.ignore),
  );

  const hold = Effect.fn("McpChangeGuard.hold")(function* (input: HoldInput) {
    const kind = yield* kindOf(input.server, input.tool);
    if (kind === "read") {
      return yield* failure("invalid-arguments", `${input.tool} only reads; read it instead.`);
    }
    const argsJson = stableJson(input.args);
    if (input.origin === "agent") {
      // An agent retrying the same held call gets the change it already has.
      const same = yield* sql<ChangeRow>`
        SELECT * FROM fork_bloc_changes
        WHERE status = 'awaiting' AND server = ${input.server} AND tool = ${input.tool}
          AND args_json = ${argsJson} AND thread_id IS ${input.threadId}
        LIMIT 1
      `.pipe(Effect.catch(storage));
      if (same[0] !== undefined) return toChange(same[0]);
    }
    const awaiting = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM fork_bloc_changes WHERE status = 'awaiting'
    `.pipe(Effect.catch(storage));
    if ((awaiting[0]?.count ?? 0) >= MAX_AWAITING) {
      return yield* failure("busy", "Too many changes wait for a decision; decide some first.");
    }
    const context = yield* contextFor(input.threadId);
    const lock = checkLock(input.args, context);
    const current = yield* readCurrent(input.server, input.tool, input.args);
    const sender = (yield* workspaceSettings)?.senderAgentId ?? null;
    const warnings = [
      ...lock.warnings,
      ...(current === null ? ["T3 couldn't read the current state to compare with."] : []),
      ...(input.args[SENDER_ARGUMENT] !== undefined && input.args[SENDER_ARGUMENT] !== sender
        ? [
            `Sends as help-center agent ${String(input.args[SENDER_ARGUMENT])}, not the sender confirmed in Settings.`,
          ]
        : []),
    ];
    const id = yield* random.uuidV4();
    const approvalKey = yield* newKey;
    const createdAt = yield* now;
    const contextRevision = context === null ? null : yield* revision(context);
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (input.supersedes !== undefined) {
            yield* sql`
              UPDATE fork_bloc_changes
              SET status = 'rejected', approval_key = '', error = 'Replaced by a newer preview.',
                updated_at = ${createdAt}
              WHERE id = ${input.supersedes} AND status = 'awaiting'
            `;
          }
          yield* sql`
            INSERT INTO fork_bloc_changes (
              id, thread_id, server, tool, kind, renderer, status, origin, enforcement, args_json,
              before_json, before_revision, target_json, lock_mismatch_json, unverified_target,
              warnings_json, approval_key, context_revision, supersedes, created_at, updated_at
            ) VALUES (
              ${id}, ${input.threadId}, ${input.server}, ${input.tool}, ${kind},
              ${rendererFor(input.tool, kind)}, 'awaiting', ${input.origin}, 'held', ${argsJson},
              ${current ? stableJson(current.data) : null}, ${current ? current.revision : null},
              ${stableJson(lock.target)},
              ${lock.lockMismatch === undefined ? null : stableJson(lock.lockMismatch)},
              ${lock.unverifiedTarget ? 1 : 0}, ${stableJson(warnings)}, ${approvalKey},
              ${contextRevision}, ${input.supersedes ?? null}, ${createdAt}, ${createdAt}
            )
          `;
        }),
      )
      .pipe(Effect.catch(storage));
    yield* publish;
    yield* noteOutcomes(input.threadId);
    return toChange(yield* row(id));
  });

  const settle = Effect.fn("McpChangeGuard.settle")(function* (
    id: string,
    fields: {
      readonly status: McpChangeStatus;
      readonly after?: unknown;
      readonly result?: string;
      readonly error?: string;
      readonly warnings?: ReadonlyArray<string>;
    },
  ) {
    const updatedAt = yield* now;
    yield* sql`
      UPDATE fork_bloc_changes
      SET status = ${fields.status}, approval_key = '', updated_at = ${updatedAt},
        after_json = COALESCE(${fields.after === undefined ? null : stableJson(fields.after)}, after_json),
        result = ${fields.result ?? null}, error = ${fields.error ?? null},
        warnings_json = COALESCE(${fields.warnings === undefined ? null : stableJson(fields.warnings)}, warnings_json)
      WHERE id = ${id}
    `.pipe(Effect.catch(storage));
  });

  /** Runs a claimed change once and records what happened; never retried. */
  const execute = Effect.fn("McpChangeGuard.execute")(function* (claimed: ChangeRow) {
    const args = (parse(claimed.args_json) ?? {}) as Args;
    const before = parse(claimed.before_json);
    const warnings = (parse(claimed.warnings_json) as ReadonlyArray<string> | undefined) ?? [];
    const outcome = yield* direct.callTool(claimed.server, claimed.tool, args).pipe(Effect.result);
    if (outcome._tag === "Failure") {
      const error = outcome.failure;
      const notSent = ["not-configured", "local-only", "sign-in-required"].includes(error.reason);
      yield* settle(claimed.id, {
        status: notSent ? "failed" : "unknown",
        error: notSent
          ? error.detail
          : `${error.detail} The change may have reached Bloc: check there before trying again.`,
      });
      return;
    }
    if (outcome.success.isError) {
      yield* settle(claimed.id, {
        status: "failed",
        error: truncate(resultText(outcome.success)),
      });
      return;
    }
    const data = resultData(outcome.success);
    const readBack = readBackFor(claimed.tool, args);
    if (readBack === undefined) {
      yield* settle(claimed.id, {
        status: "completed",
        result: `${claimed.server} accepted the change. It has no tool to read it back, so T3 could not check it.`,
      });
      return;
    }
    const after = yield* readCurrent(claimed.server, claimed.tool, args);
    const verified =
      after !== undefined &&
      after !== null &&
      readBack.verify({ before, after: after.data, args, result: data });
    yield* settle(claimed.id, {
      status: verified ? "completed" : "unknown",
      ...(verified
        ? { result: `Read back from ${claimed.server} with ${readBack.tool}: the change is there.` }
        : {}),
      ...(after ? { after: after.data } : {}),
      ...(verified
        ? {}
        : {
            error: "Bloc accepted the call, but reading it back didn't show the change.",
            warnings: [...warnings, "Check the result in Bloc before trying again."],
          }),
    });
  });

  const decide = Effect.fn("McpChangeGuard.decide")(function* (input: BlocDecideInput) {
    const found = yield* row(input.id);
    if (found.status !== "awaiting" && found.status !== "stale") return toChange(found);
    if (found.approval_key === "" || found.approval_key !== input.approvalKey) {
      return yield* failure("stale", "This preview changed since you saw it. Review it again.");
    }
    const updatedAt = yield* now;
    if (input.decision === "reject") {
      yield* sql`
        UPDATE fork_bloc_changes
        SET status = 'rejected', approval_key = '', updated_at = ${updatedAt}
        WHERE id = ${found.id} AND approval_key = ${input.approvalKey}
      `.pipe(Effect.catch(storage));
    } else if (input.decision === "recheck" || found.status === "stale") {
      if (input.decision === "approve") {
        return yield* failure("stale", "Bloc changed since this preview. Check it again first.");
      }
      const args = (parse(found.args_json) ?? {}) as Args;
      const context = yield* contextFor(
        found.thread_id === null ? null : ThreadId.make(found.thread_id),
      );
      const lock = checkLock(args, context);
      const current = yield* readCurrent(found.server, found.tool, args);
      const warnings = [
        ...lock.warnings,
        ...(current === null ? ["T3 couldn't read the current state to compare with."] : []),
      ];
      yield* sql`
        UPDATE fork_bloc_changes
        SET status = 'awaiting', approval_key = ${yield* newKey}, updated_at = ${updatedAt},
          before_json = ${current ? stableJson(current.data) : null},
          before_revision = ${current ? current.revision : null},
          target_json = ${stableJson(lock.target)},
          lock_mismatch_json = ${lock.lockMismatch === undefined ? null : stableJson(lock.lockMismatch)},
          unverified_target = ${lock.unverifiedTarget ? 1 : 0},
          warnings_json = ${stableJson(warnings)},
          context_revision = ${context === null ? null : yield* revision(context)}
        WHERE id = ${found.id} AND approval_key = ${input.approvalKey}
      `.pipe(Effect.catch(storage));
    } else {
      if (found.lock_mismatch_json !== null && input.allowOnce !== true) {
        return yield* failure(
          "customer-lock",
          "This change targets another customer than the thread's locked one.",
        );
      }
      const threadId = found.thread_id === null ? null : ThreadId.make(found.thread_id);
      const context = yield* contextFor(threadId);
      const contextNow = context === null ? null : yield* revision(context);
      const args = (parse(found.args_json) ?? {}) as Args;
      const current = yield* readCurrent(found.server, found.tool, args);
      const changedTarget =
        found.before_revision !== null &&
        (current === undefined || current === null || current.revision !== found.before_revision);
      if (contextNow !== found.context_revision || changedTarget) {
        yield* sql`
          UPDATE fork_bloc_changes
          SET status = 'stale', updated_at = ${updatedAt},
            error = ${changedTarget ? "Bloc changed since this preview." : "The thread's customer changed since this preview."}
          WHERE id = ${found.id} AND status = 'awaiting' AND approval_key = ${input.approvalKey}
        `.pipe(Effect.catch(storage));
      } else {
        // The one transition into executing: a second approval finds no awaiting row.
        const claimed = yield* sql<ChangeRow>`
          UPDATE fork_bloc_changes
          SET status = 'executing', approval_key = '', updated_at = ${updatedAt}
          WHERE id = ${found.id} AND status = 'awaiting' AND approval_key = ${input.approvalKey}
          RETURNING *
        `.pipe(Effect.catch(storage));
        const mine = claimed[0];
        if (mine === undefined) {
          return yield* failure("stale", "This change was already decided.");
        }
        yield* publish;
        // A client that hangs up must not leave the change half-recorded.
        yield* Effect.uninterruptible(execute(mine));
      }
    }
    yield* publish;
    yield* noteOutcomes(found.thread_id === null ? null : ThreadId.make(found.thread_id));
    return toChange(yield* row(found.id));
  });

  const list = Effect.fn("McpChangeGuard.list")(function* (filter: BlocChangesInput) {
    const days = (yield* workspaceSettings)?.historyDays ?? 30;
    const since = DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { days: Math.max(1, days) }),
    );
    const rows = yield* sql<ChangeRow>`
      SELECT * FROM fork_bloc_changes
      WHERE (updated_at >= ${since} OR status IN ('awaiting', 'executing'))
        AND (${filter.threadId ?? null} IS NULL OR thread_id = ${filter.threadId ?? null})
      ORDER BY updated_at DESC
      LIMIT ${MAX_LISTED}
    `.pipe(Effect.catch(storage));
    const changes = rows.map(toChange);
    return filter.customer === undefined
      ? changes
      : changes.filter((change) => change.target.customer === filter.customer);
  });

  const changes = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(ticks);
      return Stream.concat(
        Stream.fromEffect(list({})),
        Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list({}))),
      );
    }),
  );

  const contexts = Effect.fn("McpChangeGuard.contexts")(function* () {
    const rows = yield* sql<{
      readonly thread_id: string;
      readonly context_json: string;
      readonly updated_at: string;
    }>`SELECT * FROM fork_bloc_contexts ORDER BY updated_at DESC`.pipe(Effect.catch(storage));
    return rows.flatMap((entry): ReadonlyArray<BlocThreadContext> => {
      const context = parse(entry.context_json);
      return Predicate.isObject(context) && typeof context.organizationName === "string"
        ? [
            {
              threadId: ThreadId.make(entry.thread_id),
              context: context as BlocCustomerContext,
              updatedAt: entry.updated_at,
            },
          ]
        : [];
    });
  });

  const describeContext = (context: BlocCustomerContext) =>
    [
      `This thread is about the Bloc customer ${context.organizationName}`,
      [
        context.siteId === undefined ? undefined : `siteId ${context.siteId}`,
        context.ticketId === undefined ? undefined : `ticket ${context.ticketId}`,
        context.domain === undefined ? undefined : `domain ${context.domain}`,
      ]
        .filter(Boolean)
        .join(", "),
    ]
      .filter((part) => part !== "")
      .join(": ") +
    (context.locked
      ? ". The customer is locked: T3 Code holds any write that targets another site or ticket until the user allows it."
      : ".");

  const setContext = Effect.fn("McpChangeGuard.setContext")(function* (input: BlocContextSetInput) {
    const updatedAt = yield* now;
    if (input.context === null) {
      yield* sql`DELETE FROM fork_bloc_contexts WHERE thread_id = ${input.threadId}`.pipe(
        Effect.catch(storage),
      );
    } else {
      yield* sql`
        INSERT INTO fork_bloc_contexts (thread_id, context_json, updated_at)
        VALUES (${input.threadId}, ${stableJson(input.context)}, ${updatedAt})
        ON CONFLICT(thread_id) DO UPDATE SET
          context_json = excluded.context_json, updated_at = excluded.updated_at
      `.pipe(Effect.catch(storage));
    }
    yield* modelContext
      .set({
        threadId: input.threadId,
        itemId: TurnItemId.make(CUSTOMER_NOTE_ITEM),
        server: "t3-bloc-workspace",
        tool: "customer",
        text: input.context === null ? "" : describeContext(input.context),
      })
      .pipe(Effect.ignore);
    return yield* contexts();
  });

  const heldAnswer = (id: unknown, change: McpChange) => ({
    jsonrpc: "2.0",
    id,
    result: {
      content: [
        {
          type: "text",
          text:
            change.status === "awaiting"
              ? `T3 Code held this call for the user's approval (change ${change.id}). Nothing was sent to the server. Don't call it again: the user decides in T3 Code, and you'll be told the outcome.`
              : `This call matches change ${change.id}, which is ${STATUS_WORDS[change.status] ?? change.status}.`,
        },
      ],
      structuredContent: { t3HeldChange: { id: change.id, status: change.status } },
      isError: false,
    },
  });
  const refusal = (id: unknown, message: string) => ({
    jsonrpc: "2.0",
    id,
    error: { code: -32001, message },
  });

  const interceptAgentCall = Effect.fn("McpChangeGuard.interceptAgentCall")(function* (input: {
    readonly threadId: ThreadId;
    readonly server: string;
    readonly body: Uint8Array;
  }) {
    if (!(yield* guarded(input.server))) return Option.none();
    const message = parse(new TextDecoder().decode(input.body));
    const isWrite = (entry: unknown) =>
      Predicate.isObject(entry) &&
      entry.method === "tools/call" &&
      Predicate.isObject(entry.params) &&
      typeof entry.params.name === "string"
        ? kindOf(input.server, entry.params.name).pipe(Effect.map((kind) => kind !== "read"))
        : Effect.succeed(false);
    if (Array.isArray(message)) {
      const writes = yield* Effect.forEach(message, isWrite);
      if (!writes.some(Boolean)) return Option.none();
      return Option.some(
        message.flatMap((entry) =>
          Predicate.isObject(entry) && entry.id !== undefined
            ? [refusal(entry.id, "T3 Code holds writes one call at a time; send them separately.")]
            : [],
        ),
      );
    }
    if (!(yield* isWrite(message)) || !Predicate.isObject(message)) return Option.none();
    const params = message.params as { readonly name: string; readonly arguments?: unknown };
    const args = Predicate.isObject(params.arguments) ? params.arguments : {};
    return yield* hold({
      threadId: input.threadId,
      server: input.server,
      tool: params.name,
      args,
      origin: "agent",
    }).pipe(
      Effect.map((change) => Option.some<unknown>(heldAnswer(message.id, change))),
      Effect.catch((error) =>
        Effect.succeedSome<unknown>(
          refusal(
            message.id,
            `T3 Code couldn't hold this call, so it wasn't sent: ${error.detail}`,
          ),
        ),
      ),
    );
  });

  const syncGateway = Effect.gen(function* () {
    const current = yield* workspaceSettings;
    yield* gateway.setGuarded(new Set(current?.enabled === true ? current.guardedServers : []));
  });
  yield* syncGateway;
  yield* settings.streamChanges.pipe(
    Stream.runForEach(() => syncGateway),
    Effect.forkScoped,
  );

  return McpChangeGuard.of({
    guarded,
    kindOf,
    hold,
    decide,
    list,
    changes,
    contexts: contexts(),
    setContext,
    interceptAgentCall,
  });
});

export const layer = Layer.effect(McpChangeGuard, make);
