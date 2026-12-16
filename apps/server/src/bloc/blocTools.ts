// What T3 knows about MCP tools it guards: how a call is classified, what it targets, how to
// read the object it changes before and after. Pure; the guard and the Workspace act on it.
import type {
  BlocCustomerContext,
  McpChangeKind,
  McpChangeRenderer,
  McpChangeTarget,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

export type Args = Record<string, unknown>;

const READ_VERBS = new Set([
  "get",
  "list",
  "search",
  "fetch",
  "find",
  "read",
  "whoami",
  "briefing",
  "capabilities",
  "overview",
  "history",
  "health",
  "timeline",
  "preview",
  "count",
  "check",
  "lookup",
  "describe",
]);
/** Nouns that end a read-only tool's name, as in `bloc_menu_items` or `bloc_site_pages`. */
const READ_NOUNS = new Set([
  "items",
  "pages",
  "events",
  "groups",
  "members",
  "posts",
  "fields",
  "resources",
  "orders",
  "accounts",
  "shifts",
  "log",
  "status",
  "catalog",
  "templates",
  "structure",
  "settings",
  "text",
  "attendees",
  "availability",
  "changes",
  "children",
  "invoices",
  "membercards",
  "memberships",
  "profile",
  "version",
  "cursor",
  "report",
  "reporter",
  "replies",
  "context",
  "card",
  "agreement",
  "unpaid",
  "growth",
  "flow",
  "comments",
  "feed",
  "leaders",
  "series",
  "attendance",
  "types",
  "requests",
]);
const SEND = new Set(["reply", "send", "message", "forward", "publish", "post", "invite", "rsvp"]);
const DELETE = new Set(["delete", "remove", "trash", "discard", "unpublish", "end"]);
const CREATE = new Set(["create", "add", "new", "import", "upload", "duplicate", "copy"]);
const UPDATE = new Set([
  "update",
  "set",
  "edit",
  "move",
  "reorder",
  "assign",
  "unassign",
  "park",
  "unpark",
  "approve",
  "reject",
  "open",
  "close",
  "save",
  "acknowledge",
  "mark",
  "fix",
  "link",
  "complete",
  "undo",
  "clear",
  "write",
  "delegate",
]);
const FINANCIAL = new Set([
  "invoice",
  "payment",
  "refund",
  "charge",
  "price",
  "fee",
  "agreement",
  "subscription",
]);
/** Tools whose name reads like a write but that change no data: session and sign-in helpers. */
const NOT_WRITES = new Set([
  "bloc_use_site",
  "bloc_browser_signin_link",
  "helpdesk_browser_signin_link",
  "bloc_image_upload_link",
  "bloc_group_invite_link",
]);

const tokens = (name: string) =>
  name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * How a call to this tool is treated. The name decides first: a tool that says it writes is a
 * write whatever its annotations claim. A name that says nothing is a read only when the server
 * marks it read-only; otherwise it is unknown, which T3 holds like a write.
 */
export function classifyTool(name: string, annotations?: unknown): McpChangeKind {
  if (NOT_WRITES.has(name)) return "read";
  const words = tokens(name);
  const has = (set: ReadonlySet<string>) => words.some((word) => set.has(word));
  const writes = has(SEND) || has(DELETE) || has(CREATE) || has(UPDATE);
  if (writes) {
    if (words.some((word) => FINANCIAL.has(word) || FINANCIAL.has(word.replace(/s$/, "")))) {
      return "financial";
    }
    if (has(DELETE)) return "delete";
    if (has(SEND)) return "send";
    if (has(CREATE)) return "create";
    return "update";
  }
  const hints = Predicate.isObject(annotations) ? annotations : {};
  if (hints.destructiveHint === true && hints.readOnlyHint !== true) return "delete";
  if (hints.readOnlyHint === true) return "read";
  if (words.some((word) => READ_VERBS.has(word))) return "read";
  if (READ_NOUNS.has(words.at(-1) ?? "")) return "read";
  return "unknown";
}

export function rendererFor(name: string, kind: McpChangeKind): McpChangeRenderer {
  const words = tokens(name);
  if (words.includes("menu")) return "menu";
  if (kind === "send" && (words.includes("reply") || words.includes("message"))) return "reply";
  if (words.includes("status")) return "status";
  if (kind === "create") return "create";
  if (kind === "delete") return "delete";
  if (
    words.some((word) => ["text", "document", "note", "page", "category", "content"].includes(word))
  ) {
    return "text";
  }
  return "generic";
}

const OBJECT_KEYS = [
  "pageId",
  "documentId",
  "categoryId",
  "folderId",
  "memberId",
  "personId",
  "groupId",
  "eventId",
  "formId",
  "widgetId",
  "leadId",
  "reportId",
  "chatId",
] as const;

const asSiteId = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value)
    ? value
    : typeof value === "string" && /^\d+$/.test(value)
      ? Number(value)
      : undefined;
const asId = (value: unknown) =>
  typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : undefined;

/** The objects a call names, from argument names Bloc tools share. */
function targetFromArgs(args: Args): McpChangeTarget {
  const siteId = asSiteId(args.siteId ?? args.expectSiteId);
  const ticketId = asId(args.ticketId);
  const key = OBJECT_KEYS.find((candidate) => asId(args[candidate]) !== undefined);
  return {
    ...(siteId === undefined ? {} : { siteId }),
    ...(ticketId === undefined ? {} : { ticketId }),
    ...(key === undefined ? {} : { object: `${key} ${asId(args[key])}` }),
  };
}

export interface LockCheck {
  readonly target: McpChangeTarget;
  readonly lockMismatch?: { readonly expected: string; readonly actual: string };
  readonly unverifiedTarget: boolean;
  readonly warnings: ReadonlyArray<string>;
}

const describeCustomer = (context: BlocCustomerContext) =>
  [
    context.organizationName,
    context.siteId === undefined ? undefined : `site ${context.siteId}`,
    context.ticketId === undefined ? undefined : `ticket ${context.ticketId}`,
  ]
    .filter(Boolean)
    .join(", ");

/**
 * Compares a call's target with the thread's customer. Only ids decide: a site or ticket id that
 * differs is a mismatch, and a call naming neither is unverified. Never names or e-mail addresses.
 */
export function checkLock(args: Args, context: BlocCustomerContext | null): LockCheck {
  const target = targetFromArgs(args);
  if (context === null) {
    return { target, unverifiedTarget: false, warnings: [] };
  }
  const siteDiffers =
    target.siteId !== undefined && context.siteId !== undefined && target.siteId !== context.siteId;
  const ticketDiffers =
    target.ticketId !== undefined &&
    context.ticketId !== undefined &&
    target.ticketId !== context.ticketId;
  const matches =
    (target.siteId !== undefined && target.siteId === context.siteId) ||
    (target.ticketId !== undefined && target.ticketId === context.ticketId);
  const withCustomer = matches ? { ...target, customer: context.organizationName } : target;
  if (context.locked && (siteDiffers || ticketDiffers)) {
    const actual = [
      siteDiffers ? `site ${target.siteId}` : undefined,
      ticketDiffers ? `ticket ${target.ticketId}` : undefined,
    ]
      .filter(Boolean)
      .join(", ");
    return {
      target: withCustomer,
      lockMismatch: { expected: describeCustomer(context), actual },
      unverifiedTarget: false,
      warnings: [
        `The call targets ${actual}, not the locked customer ${context.organizationName}.`,
      ],
    };
  }
  if (!matches && !siteDiffers && !ticketDiffers) {
    return {
      target: withCustomer,
      unverifiedTarget: true,
      warnings: [`T3 could not tie this call to ${context.organizationName}: check the target.`],
    };
  }
  return { target: withCustomer, unverifiedTarget: false, warnings: [] };
}

const SENSITIVE = /pass(word)?|secret|token|api[-_]?key|authori[sz]ation|cookie|ssn|personnummer/i;

/** Arguments as clients may see them: values under credential-like keys are masked. */
export function maskArgs(value: unknown, key = ""): unknown {
  if (key !== "" && SENSITIVE.test(key) && value !== null && value !== undefined) return "••••";
  if (Array.isArray(value)) return value.map((entry) => maskArgs(entry));
  if (Predicate.isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [name, maskArgs(entry, name)]),
    );
  }
  return value;
}

/** JSON with object keys sorted, so equal data hashes equally whatever order a server used. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (Predicate.isObject(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * Checks arguments against a tool's input schema as far as Bloc tools use it: required keys,
 * no unknown keys when the schema closes them, and primitive types. Returns the problem or undefined.
 */
export function argumentProblem(schema: unknown, args: Args): string | undefined {
  if (!Predicate.isObject(schema)) return undefined;
  const properties = Predicate.isObject(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const key of required) {
    if (typeof key === "string" && (args[key] === undefined || args[key] === null)) {
      return `Missing ${key}.`;
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const property = properties[key];
    if (property === undefined) {
      if (schema.additionalProperties === false) return `Unknown argument ${key}.`;
      continue;
    }
    if (!Predicate.isObject(property) || value === undefined || value === null) continue;
    const types = Array.isArray(property.type) ? property.type : [property.type];
    if (types.every((type) => typeof type !== "string")) continue;
    const fits = types.some(
      (type) =>
        (type === "string" && typeof value === "string") ||
        (type === "integer" && Number.isSafeInteger(value)) ||
        (type === "number" && typeof value === "number" && Number.isFinite(value)) ||
        (type === "boolean" && typeof value === "boolean") ||
        (type === "array" && Array.isArray(value)) ||
        (type === "object" && Predicate.isObject(value)),
    );
    if (!fits) return `${key} must be ${types.join(" or ")}.`;
    if (Array.isArray(property.enum) && !property.enum.includes(value)) {
      return `${key} must be one of ${property.enum.join(", ")}.`;
    }
  }
  return undefined;
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export interface ToolResult {
  readonly content?: ReadonlyArray<unknown>;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

/** A tool result's data: structured content, else its text parsed as JSON, else the text. */
export function resultData(result: ToolResult): unknown {
  if (result.structuredContent !== undefined && result.structuredContent !== null) {
    return result.structuredContent;
  }
  const texts = (result.content ?? []).flatMap((block) =>
    Predicate.isObject(block) && typeof block.text === "string" ? [block.text] : [],
  );
  if (texts.length === 0) return null;
  const text = texts.join("\n");
  return Option.getOrElse(decodeJson(text), () => text);
}

/** A failed tool result's text, for the change's error. */
export function resultText(result: ToolResult): string {
  const data = resultData(result);
  return typeof data === "string" ? data : stableJson(data);
}

const object = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : {};
const list = (value: unknown, key: string): ReadonlyArray<Record<string, unknown>> => {
  const entries = Array.isArray(value) ? value : object(value)[key];
  return Array.isArray(entries) ? entries.map(object) : [];
};

export interface ReadBack {
  /** The read tool that shows the object the write changes. */
  readonly tool: string;
  readonly args: Args;
  /** Whether the object read after the write shows it took effect. */
  readonly verify: (input: {
    readonly before: unknown;
    readonly after: unknown;
    readonly args: Args;
    readonly result: unknown;
  }) => boolean;
}

/** How to read back the object a known write changes; undefined for writes T3 can't verify. */
export function readBackFor(tool: string, args: Args): ReadBack | undefined {
  switch (tool) {
    case "reply_to_ticket":
      return {
        tool: "get_ticket",
        args: { ticketId: args.ticketId },
        verify: ({ before, after, args: sent, result }) => {
          const known = new Set(list(before, "replies").map((reply) => reply.id));
          const created = object(object(result).reply ?? result);
          return list(after, "replies").some(
            (reply) =>
              reply.id !== undefined &&
              !known.has(reply.id) &&
              (created.id === undefined || reply.id === created.id) &&
              reply.message === sent.message,
          );
        },
      };
    case "update_ticket_status":
      return {
        tool: "get_ticket",
        args: { ticketId: args.ticketId },
        verify: ({ after, args: sent }) => object(object(after).ticket).status === sent.status,
      };
    case "update_website_menu":
      return {
        tool: "list_website_menu_items",
        args: { siteId: args.siteId },
        verify: ({ after, args: sent }) => {
          const ids = (entries: ReadonlyArray<Record<string, unknown>>) =>
            entries.map((entry) => `${entry.itemId}:${entry.parentId}:${entry.pageId}`).join("|");
          return ids(list(after, "items")) === ids(list(sent.items, "items"));
        },
      };
    case "reply_to_support_ticket":
      return {
        tool: "list_support_ticket_replies",
        args: { ticketId: args.ticketId },
        verify: ({ before, after }) =>
          list(after, "replies").length > list(before, "replies").length,
      };
    case "set_support_ticket_status":
      return {
        tool: "get_support_ticket",
        args: { ticketId: args.ticketId },
        verify: ({ after, args: sent }) =>
          object(object(after).ticket ?? after).status === sent.status,
      };
    default:
      return undefined;
  }
}

/** Tools that send as a help-center agent take its id; T3 sends only as the confirmed one. */
export const SENDER_ARGUMENT = "agentId";
