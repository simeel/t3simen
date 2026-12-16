import type {
  BlocArea,
  BlocCapabilities,
  BlocCustomerContext,
  BlocDecideInput,
  EnvironmentId,
  McpChange,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, Var, useGT } from "gt-react";
import { BlocksIcon, RefreshCwIcon, Settings2Icon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "~/components/ui/empty";
import { Spinner } from "~/components/ui/spinner";
import { useStableCallback } from "~/hooks/useStableCallback";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import {
  latestAnswer,
  newNonce,
  readAgentLog,
  requestPrompt,
  type AskKind,
  type ThreadMessage,
} from "./agent";
import {
  toolAvailable,
  useBlocActions,
  useBlocCapabilities,
  useBlocChanges,
  useBlocContexts,
} from "./api";
import { ChangeCard, isOpen, isPending } from "./ChangeCard";
import { ChangesTab } from "./Changes";
import { CustomerTab, type MenuRequest } from "./Customer";
import {
  areaState,
  field,
  isRow,
  rows,
  supportTools,
  ticket,
  ticketDetail,
  type AreaState,
  type Row,
} from "./data";
import { Inbox } from "./Inbox";
import { Hint } from "./parts";
import { ReplyComposer, type RewriteRequest } from "./ReplyComposer";
import {
  current,
  save,
  saveDraft,
  saveSummary,
  scope,
  show,
  tabs,
  useBloc,
  type Draft,
  type Tab,
} from "./store";
import { TicketView, type TicketDetail } from "./Ticket";

type Props = {
  /** The slot above the composer, where this thread's held changes are decided. */
  host: HTMLElement | null;
  env: EnvironmentId;
  id: ThreadId;
  model: string;
  messages: ReadonlyArray<ThreadMessage>;
  send: (text: string) => Promise<void>;
  create: () => Promise<ThreadId | undefined>;
};

const MIN_WIDTH = 340;
const describe = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function BlocHost(props: Props) {
  const capabilities = useBlocCapabilities(props.env);
  if (!capabilities.data?.settings.enabled) return null;
  return (
    <Workspace
      key={JSON.stringify([props.env, props.id, capabilities.data.settings.areas])}
      {...props}
      capabilities={capabilities.data}
      reloadCapabilities={capabilities.refresh}
    />
  );
}

function AreaNotice({ state, onRetry }: { state: AreaState; onRetry: () => void }) {
  const navigate = useNavigate();
  if (state.kind === "ready") return null;
  if (state.kind === "unset") {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyTitle>
            <T>No support server chosen</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>Add the Bloc MCP server in Settings, then choose it for Support.</T>
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void navigate({ to: "/settings/tools" })}
          >
            <T>Open settings</T>
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <div className="p-3">
      <Alert variant="warning" size="compact">
        <AlertTitle>
          {state.status === "sign-in-required" ? (
            <T>
              Sign in to <Var>{state.server}</Var>
            </T>
          ) : (
            <T>
              <Var>{state.server}</Var> is not reachable
            </T>
          )}
        </AlertTitle>
        {state.error && <AlertDescription>{state.error}</AlertDescription>}
        <AlertAction>
          <Button size="xs" variant="outline" onClick={onRetry}>
            <T>Try again</T>
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}

function Workspace({
  host,
  env,
  id,
  model,
  messages,
  send,
  create,
  capabilities,
  reloadCapabilities,
}: Props & { capabilities: BlocCapabilities; reloadCapabilities: () => void }) {
  const gt = useGT();
  const navigate = useNavigate();
  const ui = useBloc();
  const actions = useBlocActions(env);
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, { reportFailure: false });
  const header = useRef<HTMLElement | null>(null);
  const titlebarInset = useTitlebarInset(header);
  const changes = useBlocChanges(env);
  const contexts = useBlocContexts(env);
  const context = contexts.data?.find((entry) => entry.threadId === id)?.context ?? null;
  const settings = capabilities.settings;
  const offered = supportTools(capabilities);
  // Tools that send as a help-center agent are refused by the server until one is confirmed.
  const tools =
    offered?.needsSender && settings.senderAgentId === null
      ? { ...offered, status: null }
      : offered;
  const support = areaState(capabilities, "support");
  const supportServer = support.kind === "unset" ? "" : support.server;
  const has = (area: BlocArea, tool: string) => toolAvailable(capabilities, area, tool);

  const [picked, setPicked] = useState<string | null>(null);
  const [inbox, setInbox] = useState<Row[] | null>(null);
  const [agents, setAgents] = useState<Row[] | null>(null);
  const [details, setDetails] = useState<Record<string, TicketDetail>>({});
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [dragWidth, setDragWidth] = useState<number | null>(null);

  const ticketId = picked ?? context?.ticketId ?? null;
  const active = ticketId ? (details[ticketId] ?? null) : null;
  const draftKey = ticketId ? scope(env, supportServer, ticketId) : "";
  const log = readAgentLog(messages);
  const busyKinds = new Set<string>(
    log.pending.filter((request) => request.ticketId === ticketId).map((request) => request.kind),
  );
  const working = log.pending.at(-1);
  const unanswered = log.latest !== undefined && log.unparsed.includes(log.latest);
  const threadChanges = changes.filter((change) => change.threadId === id);
  const byCreated = (a: McpChange, b: McpChange) => a.createdAt.localeCompare(b.createdAt);
  const openHere = threadChanges.filter(isOpen).toSorted(byCreated);
  const settledHere = threadChanges
    .filter((change) => !isOpen(change))
    .toSorted(byCreated)
    .slice(-3);
  const olderHere = threadChanges.length - openHere.length - settledHere.length;
  const pendingCount = threadChanges.filter(isPending).length;

  const summaryAnswer = ticketId ? latestAnswer(log, ticketId, ["summary"]) : undefined;
  const storedSummary = draftKey ? ui.summaries[draftKey] : undefined;
  const summary =
    summaryAnswer && isRow(summaryAnswer.value)
      ? {
          needs: field(summaryAnswer.value, "needs"),
          tried: field(summaryAnswer.value, "tried"),
          open: field(summaryAnswer.value, "open"),
          next: field(summaryAnswer.value, "next"),
          requestId: summaryAnswer.requestId,
          count: summaryAnswer.count,
        }
      : storedSummary;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- copies the agent's newest summary from the thread into this device's storage, so other threads see it
  useEffect(() => {
    if (draftKey && summary && storedSummary?.requestId !== summary.requestId)
      saveSummary(draftKey, summary);
  }, [draftKey, summary, storedSummary?.requestId]);

  const loadDetail = useStableCallback(async (wanted: string, signal: AbortSignal) => {
    if (!tools) return;
    const result = await actions
      .read("support", tools.get, { ticketId: wanted }, signal)
      .catch((cause: unknown) => {
        if (!signal.aborted) setError(describe(cause));
        return null;
      });
    if (!result || signal.aborted) return;
    const parsed = ticketDetail(result.data);
    const returned = ticket.id(parsed.ticket);
    if (returned && returned !== wanted) {
      setError(gt`The server returned another ticket than the one asked for.`);
      return;
    }
    setDetails((previous) => ({
      ...previous,
      [wanted]: { id: wanted, ...parsed, revision: result.revision },
    }));
  });
  function refreshOpenTicket() {
    if (ticketId) void loadDetail(ticketId, new AbortController().signal);
  }
  const loadInbox = useStableCallback(async () => {
    if (!tools) return;
    const result = await actions.read("support", tools.list, {}).catch((cause: unknown) => {
      setError(describe(cause));
      return null;
    });
    if (!result) return;
    setInbox(rows(result.data, "tickets", "items", "results"));
    if (tools.agents && agents === null) {
      const listed = await actions.read("support", tools.agents, {}).catch(() => null);
      if (listed) setAgents(rows(listed.data, "agents", "items", "results"));
    }
    refreshOpenTicket();
  });

  const listTool = tools?.list ?? null;
  const getTool = tools?.get ?? null;
  const refreshSeconds = settings.autoRefreshSeconds;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the support server for new tickets while the panel is open
  useEffect(() => {
    if (!ui.open || !listTool) return;
    void loadInbox();
    if (refreshSeconds <= 0) return;
    const timer = setInterval(() => {
      if (!document.hidden) void loadInbox();
    }, refreshSeconds * 1000);
    return () => clearInterval(timer);
  }, [ui.open, listTool, refreshSeconds, loadInbox]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the open ticket from the support server when it changes
  useEffect(() => {
    if (!ui.open || !ticketId || !getTool) return;
    const controller = new AbortController();
    void loadDetail(ticketId, controller.signal);
    return () => controller.abort();
  }, [ui.open, ticketId, getTool, loadDetail]);

  async function refresh() {
    setRefreshing(true);
    setError("");
    await actions.refreshCapabilities().catch((cause: unknown) => setError(describe(cause)));
    reloadCapabilities();
    await loadInbox();
    setRefreshing(false);
  }

  async function saveContext(next: BlocCustomerContext | null, threadId: ThreadId = id) {
    await actions.setContext(threadId, next);
    contexts.refresh();
  }

  async function linkCard(next: BlocCustomerContext, leadId: number) {
    await saveContext(next);
    // The customer's group, as threads about one customer are filed by hand: kunde-<leadId>.
    const grouped = await setGroup({
      environmentId: env,
      input: {
        threadId: id,
        group: { id: `kunde-${leadId}`, name: next.organizationName.slice(0, 80) },
      },
    });
    if (grouped._tag === "Failure") {
      throw new Error(gt`Linked the card, but the thread could not join the customer's group.`);
    }
  }

  function contextFor(source: TicketDetail): BlocCustomerContext {
    const row = source.ticket;
    const siteId = ticket.siteId(row);
    const subject = ticket.subject(row);
    const email = ticket.email(row);
    return {
      organizationName: ticket.organization(row) || email || `#${source.id}`,
      ticketId: source.id,
      locked: context?.locked ?? settings.defaultLock,
      source: "mcp",
      verifiedAt: new Date().toISOString(),
      ...(siteId ? { siteId } : {}),
      ...(subject ? { ticketSubject: subject } : {}),
      ...(email ? { contactEmail: email } : {}),
      ...(context?.pinned ? { pinned: true } : {}),
      ...(context?.notes ? { notes: context.notes } : {}),
      ...(context?.customerCardId ? { customerCardId: context.customerCardId } : {}),
    };
  }

  const guard = (work: () => Promise<unknown>) =>
    void work().catch((cause: unknown) => setError(describe(cause)));

  function openTicket(row: Row) {
    setPicked(ticket.id(row));
    setError("");
    show("Ticket");
  }

  function openThread(threadId: ThreadId) {
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId: env, threadId } });
  }

  async function ask(
    kind: AskKind,
    key: string,
    count: number,
    instruction: string,
    data: unknown,
  ) {
    await send(requestPrompt({ nonce: newNonce(), kind, ticketId: key, count, instruction, data }));
  }

  function askTicket(kind: AskKind, instruction: string, draft = "") {
    if (!active) return;
    guard(() =>
      ask(
        kind,
        active.id,
        active.messages.length + (ticket.body(active.ticket) ? 1 : 0),
        instruction,
        {
          ticket: active.ticket,
          messages: active.messages,
          ...(draft ? { draft } : {}),
        },
      ),
    );
  }

  async function sendReply(draft: Draft) {
    if (!active || !tools?.reply) return;
    const latest = await actions.read("support", tools.get, { ticketId: active.id });
    if (latest.server !== supportServer || latest.revision !== draft.revision) {
      refreshOpenTicket();
      throw new Error(gt`The ticket changed. Read the latest messages and review the draft again.`);
    }
    if (!context) await saveContext(contextFor(active));
    await actions.propose(
      id,
      "support",
      tools.reply,
      tools.replyArgs({
        ticketId: active.id,
        message: draft.text,
        agentId: settings.senderAgentId,
        workNotes: draft.workNotes ?? "",
      }),
    );
  }

  async function proposeStatus(ticketKey: string, status: string) {
    if (!tools?.status) return;
    await actions.propose(
      id,
      "support",
      tools.status,
      tools.statusArgs({ ticketId: ticketKey, status, agentId: settings.senderAgentId }),
    );
  }

  const changeTicket = (change: McpChange) =>
    change.target.ticketId ?? field(change.args, "ticketId");

  async function decide(input: BlocDecideInput) {
    const result = await actions.decide(input);
    if (result.status === "completed" && result.renderer === "reply") {
      const key = scope(env, result.server, changeTicket(result));
      if (current().drafts[key]?.text === field(result.args, "message")) saveDraft(key, null);
    }
    if (result.status === "completed") await loadInbox();
    return result;
  }

  function editHandler(change: McpChange) {
    if (
      change.server !== supportServer ||
      change.renderer !== "reply" ||
      change.origin !== "workspace" ||
      !isPending(change)
    )
      return undefined;
    return () =>
      guard(async () => {
        const target = changeTicket(change);
        await actions.decide({
          id: change.id,
          approvalKey: change.approvalKey,
          decision: "reject",
        });
        const key = scope(env, supportServer, target);
        const previous = current().drafts[key];
        saveDraft(key, {
          text: field(change.args, "message"),
          at: Date.now(),
          revision: previous?.revision ?? "",
          ai: previous?.ai ?? false,
          reviewed: false,
          ...(previous?.source ? { source: previous.source } : {}),
          ...(previous?.workNotes ? { workNotes: previous.workNotes } : {}),
        });
        setPicked(target);
        show("Ticket");
      });
  }

  function followUp(change: McpChange) {
    if (
      change.renderer !== "reply" ||
      change.status !== "completed" ||
      change.threadId !== id ||
      change.server !== supportServer ||
      !tools?.status ||
      !tools.statuses.includes("Closed")
    )
      return null;
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={() => guard(() => proposeStatus(changeTicket(change), "Closed"))}
      >
        <T>Close the ticket…</T>
      </Button>
    );
  }

  function describeSender(agentId: string) {
    const agent = agents?.find((entry) => field(entry, "agentId", "id") === agentId);
    const name = field(agent, "name");
    const email = field(agent, "email");
    return name && email ? `${name} (${email})` : name || email || undefined;
  }

  const card = (change: McpChange) => (
    <ChangeCard
      key={change.id}
      change={change}
      canDecide
      onDecide={decide}
      onEdit={editHandler(change)}
      describeSender={describeSender}
      collapsible
    >
      {followUp(change)}
    </ChangeCard>
  );

  const menuKey = context?.siteId === undefined ? "" : `site:${context.siteId}`;
  const menuAnswer = menuKey ? latestAnswer(log, menuKey, ["menu"]) : undefined;
  function askMenu(request: MenuRequest) {
    guard(() =>
      ask(
        "menu",
        `site:${request.siteId}`,
        0,
        `Propose a new website menu for site ${request.siteId}. Requested change: ${request.instruction}`,
        {
          siteId: request.siteId,
          currentMenu: request.items,
        },
      ),
    );
  }

  const otherThreads = (contexts.data ?? [])
    .filter((entry) => entry.threadId !== id && ticketId && entry.context.ticketId === ticketId)
    .map((entry) => entry.threadId);

  const width = dragWidth ?? ui.width;
  const tabLabel = (tab: Tab) =>
    tab === "Inbox"
      ? gt({ context: "Bloc Workspace tab: support tickets" })`Inbox`
      : tab === "Ticket"
        ? gt({ context: "Bloc Workspace tab: the open support ticket" })`Ticket`
        : tab === "Customer"
          ? gt({ context: "Bloc Workspace tab" })`Customer`
          : gt({ context: "Bloc Workspace tab: proposed writes" })`Changes`;
  const tabCount = (tab: Tab) =>
    tab === "Inbox" ? (inbox?.length ?? 0) : tab === "Changes" ? pendingCount : 0;

  return (
    <>
      {host &&
        threadChanges.length > 0 &&
        createPortal(
          <div className="mx-auto mb-2 flex w-full max-w-208 flex-col gap-1.5">
            {olderHere > 0 && (
              <Button
                size="xs"
                variant="ghost-muted"
                className="self-start"
                onClick={() => show("Changes")}
              >
                <T>
                  <Var>{olderHere}</Var> earlier changes in Changes
                </T>
              </Button>
            )}
            {settledHere.map(card)}
            {openHere.map(card)}
          </div>,
          host,
        )}
      {ui.open && (
        <aside
          aria-label={gt`Bloc Workspace`}
          className="relative flex h-full min-h-0 shrink-0 flex-col border-l bg-background"
          style={{ width }}
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={gt`Resize Bloc Workspace`}
            className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-ring/20"
            onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
            onPointerMove={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
              const right = event.currentTarget.parentElement?.getBoundingClientRect().right ?? 0;
              const max = event.currentTarget.ownerDocument.defaultView?.innerWidth ?? 1200;
              setDragWidth(
                Math.round(Math.max(MIN_WIDTH, Math.min(max * 0.6, right - event.clientX))),
              );
            }}
            onPointerUp={() => {
              if (dragWidth !== null) save({ width: dragWidth });
              setDragWidth(null);
            }}
          />
          <header
            ref={header}
            className="flex h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1.5 border-b px-3"
            style={titlebarInset > 0 ? { paddingRight: titlebarInset } : undefined}
          >
            <BlocksIcon className="size-4 shrink-0 text-muted-foreground" />
            <h2 className="min-w-0 truncate font-medium text-sm">
              <T>Bloc Workspace</T>
            </h2>
            <span className="flex-1" />
            <Hint label={gt`Refresh`}>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Refresh`}
                disabled={refreshing}
                onClick={() => void refresh()}
              >
                {refreshing ? <Spinner className="size-4" /> : <RefreshCwIcon />}
              </Button>
            </Hint>
            <Hint label={gt`Bloc settings`}>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Bloc settings`}
                onClick={() => void navigate({ to: "/settings/tools" })}
              >
                <Settings2Icon />
              </Button>
            </Hint>
            <Hint label={gt`Close`}>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Close`}
                onClick={() => save({ open: false })}
              >
                <XIcon />
              </Button>
            </Hint>
          </header>
          <div
            role="tablist"
            aria-label={gt`Bloc Workspace sections`}
            className="flex shrink-0 gap-1 border-b px-2"
          >
            {tabs.map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={ui.tab === tab}
                onClick={() => show(tab)}
                className={cn(
                  "-mb-px flex items-center gap-1.5 border-b-2 border-transparent px-2 py-2 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  ui.tab === tab && "border-foreground text-foreground",
                )}
              >
                {tabLabel(tab)}
                {tabCount(tab) > 0 && (
                  <span
                    className={cn(
                      "rounded-full px-1.5 text-xs tabular-nums",
                      tab === "Changes" ? "bg-warning/16 text-warning-foreground" : "bg-muted",
                    )}
                  >
                    {tabCount(tab)}
                  </span>
                )}
              </button>
            ))}
          </div>
          {error && (
            <div className="shrink-0 px-3 pt-3">
              <Alert variant="error" size="compact">
                <AlertDescription>{error}</AlertDescription>
                <AlertAction>
                  <Button size="xs" variant="ghost" onClick={() => setError("")}>
                    <T>Dismiss</T>
                  </Button>
                </AlertAction>
              </Alert>
            </div>
          )}

          <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto">
            {ui.tab === "Inbox" &&
              (support.kind !== "ready" ? (
                <AreaNotice state={support} onRetry={() => void refresh()} />
              ) : !tools ? (
                <div className="p-3">
                  <Alert variant="warning" size="compact">
                    <AlertDescription>
                      <T>
                        <Var>{support.server}</Var> has no ticket tools T3 knows. It needs
                        list_support_tickets and get_support_ticket, or list_tickets and get_ticket.
                      </T>
                    </AlertDescription>
                  </Alert>
                </div>
              ) : (
                <Inbox
                  tickets={inbox}
                  tools={tools}
                  selectedId={ticketId}
                  attachedId={context?.ticketId ?? null}
                  onOpen={openTicket}
                  onSearch={async (query) =>
                    rows(
                      (await actions.read("support", tools.search ?? "", tools.searchArgs(query)))
                        .data,
                      "tickets",
                      "items",
                      "results",
                    )
                  }
                />
              ))}

            {ui.tab === "Ticket" &&
              (!tools || !ticketId ? (
                <Empty size="compact">
                  <EmptyHeader>
                    <EmptyTitle>
                      <T>No ticket open</T>
                    </EmptyTitle>
                    <EmptyDescription>
                      <T>Choose a ticket in the inbox.</T>
                    </EmptyDescription>
                  </EmptyHeader>
                  <EmptyContent>
                    <Button size="sm" variant="outline" onClick={() => show("Inbox")}>
                      <T>Open the inbox</T>
                    </Button>
                  </EmptyContent>
                </Empty>
              ) : !active ? (
                <div className="flex justify-center p-10">
                  <Spinner className="size-5" />
                </div>
              ) : (
                <TicketView
                  key={active.id}
                  detail={active}
                  tools={tools}
                  helpCenter={{
                    search: has("helpCenter", "search"),
                    fetch: has("helpCenter", "fetch"),
                  }}
                  summary={summary}
                  busyKinds={busyKinds}
                  attached={context?.ticketId === active.id}
                  otherThreads={otherThreads}
                  readSupport={async (tool, args) =>
                    (await actions.read("support", tool, args)).data
                  }
                  readHelpCenter={async (tool, args) =>
                    (await actions.read("helpCenter", tool, args)).data
                  }
                  onAttach={() => guard(() => saveContext(contextFor(active)))}
                  onNewThread={() =>
                    guard(async () => {
                      const threadId = await create();
                      if (threadId) await saveContext(contextFor(active), threadId);
                    })
                  }
                  onProposeStatus={(status) => proposeStatus(active.id, status)}
                  onAsk={(kind, instruction) => askTicket(kind, instruction)}
                  onInsertLink={(url) => {
                    const previous = current().drafts[draftKey];
                    saveDraft(draftKey, {
                      text: previous?.text ? `${previous.text}\n${url}` : url,
                      at: Date.now(),
                      revision: previous?.revision ?? active.revision,
                      ai: previous?.ai ?? false,
                      reviewed: previous?.reviewed ?? false,
                      ...(previous?.source ? { source: previous.source } : {}),
                      ...(previous?.workNotes ? { workNotes: previous.workNotes } : {}),
                    });
                  }}
                  onOpenCustomer={() => show("Customer")}
                  onOpenTicket={openTicket}
                  onOpenThread={openThread}
                />
              ))}

            {ui.tab === "Customer" && (
              <CustomerTab
                key={JSON.stringify(context)}
                context={context}
                ticketAvailable={active !== null}
                tools={tools}
                website={{
                  list: has("website", "list_website_menu_items"),
                  update: has("website", "update_website_menu"),
                }}
                customers={{
                  search: has("customers", "search_customers"),
                  card: has("customers", "get_customer_card"),
                }}
                menuAnswer={menuAnswer}
                agentBusy={log.pending.some((request) => request.kind === "menu")}
                onAttachTicket={() => active && guard(() => saveContext(contextFor(active)))}
                onSave={(next) => saveContext(next)}
                onLinkCard={linkCard}
                readSupport={async (tool, args) => (await actions.read("support", tool, args)).data}
                readWebsite={async (tool, args) => (await actions.read("website", tool, args)).data}
                readCustomers={async (tool, args) =>
                  (await actions.read("customers", tool, args)).data
                }
                onOpenTicket={openTicket}
                onAskMenu={askMenu}
                onProposeMenu={async (siteId, items) => {
                  await actions.propose(id, "website", "update_website_menu", { siteId, items });
                }}
              />
            )}

            {ui.tab === "Changes" && (
              <ChangesTab
                changes={changes}
                threadId={id}
                customer={context?.organizationName ?? null}
                capabilities={capabilities}
                onDecide={decide}
                onEdit={editHandler}
                describeSender={describeSender}
                onOpenThread={openThread}
                followUp={followUp}
              />
            )}
          </div>

          {ui.tab === "Ticket" && active && tools && (
            <ReplyComposer
              key={draftKey}
              draftKey={draftKey}
              revision={active.revision}
              tools={tools}
              senderAgentId={settings.senderAgentId}
              suggestion={latestAnswer(log, active.id, ["reply", "rewrite"])}
              agentBusy={busyKinds.has("reply") || busyKinds.has("rewrite")}
              waiting={threadChanges.some(
                (change) =>
                  change.renderer === "reply" &&
                  isPending(change) &&
                  changeTicket(change) === active.id,
              )}
              onAsk={(request: RewriteRequest) =>
                askTicket(request.kind, request.instruction, request.draft)
              }
              onSend={sendReply}
            />
          )}
          {working ? (
            <p className="flex shrink-0 items-center gap-2 border-t px-3 py-1.5 text-muted-foreground text-xs">
              <Spinner className="size-3" />
              {model ? (
                <T>
                  <Var>{model}</Var> is working on it in the chat.
                </T>
              ) : (
                <T>The agent is working on it in the chat.</T>
              )}
            </p>
          ) : (
            unanswered && (
              <p className="shrink-0 border-t px-3 py-1.5 text-muted-foreground text-xs">
                <T>The agent answered in the chat without a draft the Workspace can use.</T>
              </p>
            )
          )}
        </aside>
      )}
    </>
  );
}

/**
 * T3's panel and terminal toggles float fixed over the window's top-right corner, where this
 * panel's header sits. Returns the room the header must leave so its own buttons stay clickable.
 */
function useTitlebarInset(ref: { readonly current: HTMLElement | null }): number {
  const [inset, setInset] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures T3's fixed titlebar controls, which live outside React's tree for this panel and move with window and panel sizes.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const view = element.ownerDocument.defaultView;
    const measure = () => {
      const box = element.getBoundingClientRect();
      let left = Number.POSITIVE_INFINITY;
      for (const controls of element.ownerDocument.querySelectorAll(
        "[data-workspace-titlebar-controls]",
      )) {
        for (const child of controls.querySelectorAll("button")) {
          const rect = child.getBoundingClientRect();
          const covers =
            rect.width > 0 &&
            rect.left < box.right &&
            rect.right > box.left &&
            rect.top < box.bottom &&
            rect.bottom > box.top;
          if (covers) left = Math.min(left, rect.left);
        }
      }
      setInset(Number.isFinite(left) ? Math.ceil(box.right - left) + 8 : 0);
    };
    measure();
    const stop = observeResize(
      [element, ...element.ownerDocument.querySelectorAll("[data-workspace-titlebar-controls]")],
      measure,
    );
    view?.addEventListener("resize", measure);
    return () => {
      stop();
      view?.removeEventListener("resize", measure);
    };
  }, [ref]);
  return inset;
}
