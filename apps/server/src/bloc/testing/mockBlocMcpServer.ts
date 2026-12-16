// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- a plain node:http MCP server stands in for Bloc over a real socket
// A stand-in for Bloc's help-center MCP server: the tools the Workspace uses, in memory, behind a
// static X-MCP-Token header like the real one. Tests start it in-process; run it on its own with
//   node apps/server/src/bloc/testing/mockBlocMcpServer.ts --port 4610 --token test-token
// and point an isolated T3 dev server's settings at http://127.0.0.1:4610/mcp.
import * as NodeHttp from "node:http";

type Data = Record<string, unknown>;

interface Ticket {
  ticketId: string;
  subject: string;
  status: "Open" | "Pending" | "Closed";
  fromAddress: string;
  organizationName: string;
  siteId: number;
  message: string;
  replies: Array<{ id: string; message: string; sender: string }>;
}

export interface MockBlocState {
  readonly agents: Array<{ agentId: number; name: string; email: string }>;
  readonly tickets: Array<Ticket>;
  readonly menus: Map<number, Array<Data>>;
}

export interface MockBlocCall {
  readonly tool: string;
  readonly args: Data;
}

export interface MockBlocServer {
  readonly url: string;
  readonly state: MockBlocState;
  /** Every tools/call that reached the server, in order. */
  readonly calls: Array<MockBlocCall>;
  /** Makes the next call to `tool` take this long, to test timeouts and in-flight approvals. */
  readonly delay: Map<string, number>;
  readonly close: () => Promise<void>;
}

const seed = (): MockBlocState => ({
  agents: [{ agentId: 7, name: "Test Agent", email: "agent@example.test" }],
  tickets: [
    {
      ticketId: "T-1",
      subject: "Menyen mangler en side",
      status: "Open",
      fromAddress: "leder@steinskogen.example.test",
      organizationName: "Steinskogen IL (TEST)",
      siteId: 14938,
      message: "Hei! Kontaktsiden er borte fra menyen.",
      replies: [],
    },
    {
      ticketId: "T-2",
      subject: "Faktura",
      status: "Open",
      fromAddress: "kasserer@annen.example.test",
      organizationName: "Annen Klubb (TEST)",
      siteId: 20001,
      message: "Hvor finner jeg fakturaen?",
      replies: [],
    },
  ],
  menus: new Map([
    [
      14938,
      [
        { itemId: 1, parentId: 0, pageId: 10, title: "Hjem" },
        { itemId: 2, parentId: 0, pageId: 11, title: "Om oss" },
      ],
    ],
    [20001, [{ itemId: 5, parentId: 0, pageId: 50, title: "Forside" }]],
  ]),
});

const object = (value: unknown): Data =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Data) : {};

const TOOLS = [
  {
    name: "list_tickets",
    description: "Lists open help-center tickets.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_ticket",
    description: "Reads a ticket and its replies.",
    inputSchema: {
      type: "object",
      properties: { ticketId: { type: "string" } },
      required: ["ticketId"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_agents",
    description: "Lists help-center agents.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "reply_to_ticket",
    description: "Sends a reply to the customer.",
    inputSchema: {
      type: "object",
      properties: {
        agentId: { type: "integer" },
        ticketId: { type: "string" },
        message: { type: "string" },
      },
      required: ["agentId", "ticketId", "message"],
      additionalProperties: false,
    },
  },
  {
    name: "update_ticket_status",
    description: "Sets a ticket's status.",
    inputSchema: {
      type: "object",
      properties: {
        agentId: { type: "integer" },
        ticketId: { type: "string" },
        status: { type: "string", enum: ["Pending", "Closed"] },
      },
      required: ["agentId", "ticketId", "status"],
      additionalProperties: false,
    },
  },
  {
    name: "list_website_menu_items",
    description: "Reads a site's menu.",
    inputSchema: {
      type: "object",
      properties: { siteId: { type: "integer" } },
      required: ["siteId"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "update_website_menu",
    description: "Replaces a site's whole menu.",
    inputSchema: {
      type: "object",
      properties: { siteId: { type: "integer" }, items: { type: "array" } },
      required: ["siteId", "items"],
      additionalProperties: false,
    },
  },
  {
    name: "search_customers",
    description: "Searches customer cards by name, site id or leadId.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_customer_card",
    description: "Reads one customer card.",
    inputSchema: {
      type: "object",
      properties: { leadId: { type: "integer" } },
      required: ["leadId"],
    },
    annotations: { readOnlyHint: true },
  },
];

// Customer cards shaped like Salgsadmin's: the site lives on the card, not in the name.
const CARDS = [
  {
    leadId: 14938,
    name: "Steinskogen IL (TEST)",
    status: "Test",
    orgNumber: "123456785",
    sites: [{ siteId: 14938, domain: "steinskogen.example.test" }],
  },
  {
    leadId: 20001,
    name: "Annen Klubb (TEST)",
    status: "Test",
    sites: [{ siteId: 20001, domain: "annen.example.test" }],
  },
];

const text = (data: unknown, isError = false) => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
  ...(isError ? { isError: true } : {}),
});

const callTool = (state: MockBlocState, tool: string, args: Data) => {
  const ticket = state.tickets.find((entry) => entry.ticketId === args.ticketId);
  switch (tool) {
    case "list_tickets":
      return text({
        tickets: state.tickets.map(({ replies: _replies, message: _message, ...rest }) => rest),
      });
    case "list_agents":
      return text({ agents: state.agents });
    case "get_ticket": {
      if (ticket === undefined) return text({ error: "No such ticket" }, true);
      const { replies, ...rest } = ticket;
      return text({ ticket: rest, replies });
    }
    case "reply_to_ticket": {
      if (ticket === undefined) return text({ error: "No such ticket" }, true);
      const agent = state.agents.find((entry) => entry.agentId === args.agentId);
      if (agent === undefined) return text({ error: "Unknown agent" }, true);
      const reply = {
        id: `R-${ticket.replies.length + 1}`,
        message: String(args.message),
        sender: agent.email,
      };
      ticket.replies.push(reply);
      return text({ reply });
    }
    case "update_ticket_status": {
      if (ticket === undefined) return text({ error: "No such ticket" }, true);
      if (args.status !== "Pending" && args.status !== "Closed") {
        return text({ error: "Invalid status" }, true);
      }
      ticket.status = args.status;
      const { replies: _replies, ...rest } = ticket;
      return text({ ticket: rest });
    }
    case "list_website_menu_items": {
      const items = state.menus.get(Number(args.siteId));
      return items === undefined ? text({ error: "No such site" }, true) : text({ items });
    }
    case "update_website_menu": {
      const siteId = Number(args.siteId);
      if (!state.menus.has(siteId) || !Array.isArray(args.items)) {
        return text({ error: "Invalid menu" }, true);
      }
      state.menus.set(siteId, args.items.map(object));
      return text({ ok: true });
    }
    case "search_customers": {
      const query = String(args.query ?? "").toLowerCase();
      const hits = CARDS.filter(
        (card) =>
          card.name.toLowerCase().includes(query) ||
          String(card.leadId) === query ||
          card.sites.some((site) => String(site.siteId) === query),
      ).map(({ leadId, name, status }) => ({ leadId, name, status }));
      return text({ query, count: hits.length, hits });
    }
    case "get_customer_card": {
      const card = CARDS.find((entry) => entry.leadId === Number(args.leadId));
      return card === undefined ? text({ error: "No such card" }, true) : text(card);
    }
    default:
      return undefined;
  }
};

export function startMockBlocMcpServer(
  options: { readonly token?: string; readonly port?: number } = {},
): Promise<MockBlocServer> {
  const token = options.token ?? "test-token";
  const state = seed();
  const calls: Array<MockBlocCall> = [];
  const delay = new Map<string, number>();
  const sessions = new Set<string>();
  let nextSession = 1;

  const server = NodeHttp.createServer((request, response) => {
    const answer = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (request.headers["x-mcp-token"] !== token) return answer(401, { error: "unauthorized" });
    if (request.method === "DELETE") return answer(200);
    if (request.method !== "POST") return answer(405);
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      let message: Data;
      try {
        message = object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        return answer(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse" } });
      }
      const id = message.id;
      const reply = (result: unknown, headers: Record<string, string> = {}) =>
        answer(200, { jsonrpc: "2.0", id, result }, headers);
      if (message.method === "initialize") {
        const session = `mock-${nextSession++}`;
        sessions.add(session);
        return reply(
          {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "mock-bloc", version: "1" },
          },
          { "mcp-session-id": session },
        );
      }
      const session = request.headers["mcp-session-id"];
      if (typeof session !== "string" || !sessions.has(session)) return answer(404);
      if (id === undefined) return answer(202);
      if (message.method === "tools/list") return reply({ tools: TOOLS });
      if (message.method === "tools/call") {
        const params = object(message.params);
        const tool = String(params.name);
        const args = object(params.arguments);
        calls.push({ tool, args });
        const wait = delay.get(tool) ?? 0;
        delay.delete(tool);
        setTimeout(() => {
          const result = callTool(state, tool, args);
          if (result === undefined) {
            answer(200, { jsonrpc: "2.0", id, error: { code: -32602, message: "Unknown tool" } });
          } else {
            reply(result);
          }
        }, wait);
        return;
      }
      return answer(200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown" } });
    });
  });

  return new Promise((resolve) => {
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/mcp`,
        state,
        calls,
        delay,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

if (
  process.argv[1] !== undefined &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"))
) {
  const flag = (name: string) => {
    const index = process.argv.indexOf(`--${name}`);
    return index === -1 ? undefined : process.argv[index + 1];
  };
  const port = Number(flag("port") ?? "4610");
  const token = flag("token") ?? "test-token";
  void startMockBlocMcpServer({ port, token }).then((mock) => {
    process.stdout.write(`Mock Bloc MCP server on ${mock.url} (header X-MCP-Token: ${token})\n`);
  });
}
