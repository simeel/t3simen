import type { BlocArea, BlocCapabilities } from "@t3tools/contracts";

import { toolAvailable } from "./api";

/** Bloc tools return loosely shaped JSON; the Workspace reads it through these helpers only. */
export type Row = Record<string, unknown>;

export const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function rows(value: unknown, ...keys: ReadonlyArray<string>): Row[] {
  if (Array.isArray(value)) return value.filter(isRow);
  if (!isRow(value)) return [];
  for (const key of keys) {
    const list = value[key];
    if (Array.isArray(list)) return list.filter(isRow);
  }
  return [];
}

export function field(row: unknown, ...keys: ReadonlyArray<string>): string {
  if (!isRow(row)) return "";
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" || typeof value === "number") return String(value);
  }
  return "";
}

export function safeLink(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export const ticket = {
  id: (row: unknown) => field(row, "ticketId", "id"),
  subject: (row: unknown) => field(row, "subject", "title"),
  status: (row: unknown) => field(row, "status"),
  email: (row: unknown) => field(row, "fromAddress", "from", "customerEmail", "email"),
  organization: (row: unknown) => field(row, "organizationName", "organization", "customerName"),
  assignee: (row: unknown) => field(row, "agentName", "assignedToName", "assignedTo", "assignee"),
  activity: (row: unknown) =>
    field(row, "updatedAt", "lastActivityAt", "lastActivity", "receivedAt", "insertedAt"),
  preview: (row: unknown) => field(row, "snippet", "preview", "excerpt"),
  body: (row: unknown) => field(row, "message", "body", "text"),
  siteId: (row: unknown) => Number(field(row, "siteId")) || undefined,
};

const MESSAGE_KEYS = ["replies", "messages", "thread", "conversation"] as const;

/** get_ticket and get_support_ticket shapes: a ticket, maybe nested, and its messages. */
export function ticketDetail(data: unknown): { ticket: Row; messages: Row[] } {
  const root = isRow(data) ? data : {};
  const inner = isRow(root.ticket) ? root.ticket : root;
  const messages = rows(root, ...MESSAGE_KEYS);
  return { ticket: inner, messages: messages.length ? messages : rows(inner, ...MESSAGE_KEYS) };
}

export type SupportTools = {
  /** bloc-tickets saves help-center drafts; the older tools email the customer. */
  draftsOnly: boolean;
  list: string;
  get: string;
  search: string | null;
  byEmail: string | null;
  reply: string | null;
  status: string | null;
  /** Lists help-center agents, to name the sender on reply previews. */
  agents: string | null;
  statuses: ReadonlyArray<string>;
  /** The older tools send as a help-center agent chosen in Settings. */
  needsSender: boolean;
  searchArgs: (query: string) => Row;
  emailArgs: (email: string) => Row;
  replyArgs: (input: {
    ticketId: string;
    message: string;
    agentId: number | null;
    workNotes: string;
  }) => Row;
  statusArgs: (input: { ticketId: string; status: string; agentId: number | null }) => Row;
};

/** Picks the support tool family the configured server offers, preferring draft-only replies. */
export function supportTools(capabilities: BlocCapabilities | null): SupportTools | null {
  const has = (tool: string) => toolAvailable(capabilities, "support", tool);
  const pick = (tool: string) => (has(tool) ? tool : null);
  if (has("list_support_tickets") && has("get_support_ticket")) {
    return {
      draftsOnly: true,
      list: "list_support_tickets",
      get: "get_support_ticket",
      search: pick("search_support_tickets"),
      byEmail: pick("search_support_tickets"),
      reply: pick("reply_to_support_ticket"),
      status: pick("set_support_ticket_status"),
      agents: null,
      statuses: ["Open", "Pending", "Closed"],
      needsSender: false,
      searchArgs: (query) => ({ query }),
      emailArgs: (email) => ({ customerEmail: email }),
      replyArgs: ({ ticketId, message, workNotes }) => ({
        ticketId,
        message,
        ...(workNotes.trim() ? { workNotes } : {}),
      }),
      statusArgs: ({ ticketId, status }) => ({ ticketId, status }),
    };
  }
  if (has("list_tickets") && has("get_ticket")) {
    return {
      draftsOnly: false,
      list: "list_tickets",
      get: "get_ticket",
      search: pick("search_tickets"),
      byEmail: pick("list_tickets_by_email"),
      reply: pick("reply_to_ticket"),
      status: pick("update_ticket_status"),
      agents: pick("list_agents"),
      statuses: ["Pending", "Closed"],
      needsSender: true,
      searchArgs: (query) => ({ query }),
      emailArgs: (email) => ({ email }),
      replyArgs: ({ ticketId, message, agentId }) => ({ ticketId, agentId, message }),
      statusArgs: ({ ticketId, status, agentId }) => ({ ticketId, agentId, status }),
    };
  }
  return null;
}

export type AreaState =
  | { kind: "ready"; server: string }
  | { kind: "unset" }
  | { kind: "down"; server: string; status: string; error: string };

export function areaState(capabilities: BlocCapabilities | null, area: BlocArea): AreaState {
  const server = capabilities?.settings.areas[area];
  if (!server) return { kind: "unset" };
  const status = capabilities?.servers.find((entry) => entry.name === server);
  if (status?.status === "ready") return { kind: "ready", server };
  return {
    kind: "down",
    server,
    status: status?.status ?? "unreachable",
    error: status?.error ?? "",
  };
}

export type MenuItem = { id: string; parentId: string; title: string; url: string; raw: Row };

export function menuItems(value: unknown): MenuItem[] {
  return rows(value, "items", "menuItems", "menu").map((raw) => ({
    id: field(raw, "itemId", "id"),
    parentId: field(raw, "parentId"),
    title: field(raw, "title", "name"),
    url: field(raw, "url"),
    raw,
  }));
}

/** Items in tree order with their depth; children follow their parent, orphans stay at the root. */
export function menuTree(items: ReadonlyArray<MenuItem>): Array<MenuItem & { depth: number }> {
  const ids = new Set(items.map((item) => item.id));
  const out: Array<MenuItem & { depth: number }> = [];
  const seen = new Set<MenuItem>();
  const visit = (parent: string, depth: number) => {
    for (const item of items) {
      const root = !item.parentId || item.parentId === "0" || !ids.has(item.parentId);
      if (seen.has(item) || (parent ? item.parentId !== parent : !root)) continue;
      seen.add(item);
      out.push({ ...item, depth });
      if (item.id && depth < 8) visit(item.id, depth + 1);
    }
  };
  visit("", 0);
  for (const item of items) if (!seen.has(item)) out.push({ ...item, depth: 0 });
  return out;
}
