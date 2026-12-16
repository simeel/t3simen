import type { ThreadId } from "@t3tools/contracts";
import { T, Var, part, plural, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  BookOpenIcon,
  BotIcon,
  CopyIcon,
  FileSearchIcon,
  LinkIcon,
  ListIcon,
  PaperclipIcon,
} from "lucide-react";
import { useState } from "react";

import { Alert, AlertAction, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import { field, rows, safeLink, ticket, type Row, type SupportTools } from "./data";
import { Hint, SectionTitle, Stamp } from "./parts";
import type { Summary } from "./store";

export type TicketDetail = { id: string; ticket: Row; messages: Row[]; revision: string };

const QUOTE = /\n(?:>|On .+ wrote:|-- \n|Fra: |Den .+ skrev)/;

function Linkified({ text }: { text: string }) {
  let offset = 0;
  const pieces = text.split(/(https?:\/\/[^\s<>"]+)/).map((part) => {
    const at = offset;
    offset += part.length;
    return { part, at, href: safeLink(part) };
  });
  return pieces.map(({ part, at, href }) =>
    href ? (
      <a
        key={at}
        href={href}
        target="_blank"
        rel="noreferrer"
        className="text-info-foreground underline"
      >
        {part}
      </a>
    ) : (
      part
    ),
  );
}

function Message({ row, customerEmail }: { row: Row; customerEmail: string }) {
  const sender = field(row, "sender", "fromAddress", "from", "author", "agentName");
  const text = field(row, "message", "body", "text", "content");
  const split = text.search(QUOTE);
  const internal = row.internal === true || row.isNote === true || field(row, "type") === "note";
  const fromCustomer =
    !internal &&
    ((customerEmail !== "" && sender.toLowerCase() === customerEmail.toLowerCase()) ||
      ["customer", "inbound"].includes(field(row, "role", "direction").toLowerCase()));
  const attachments = rows(row, "attachments");
  return (
    <article
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border p-3 text-sm",
        internal ? "border-warning/32 bg-warning/4" : fromCustomer ? "bg-card" : "bg-muted/40",
      )}
    >
      <header className="flex min-w-0 items-baseline gap-2">
        <span className="truncate font-medium">{sender || "?"}</span>
        <span className="shrink-0 text-muted-foreground text-xs">
          {internal ? <T>Internal note</T> : fromCustomer ? <T>Customer</T> : <T>Bloc</T>}
        </span>
        <span className="flex-1" />
        <Stamp at={field(row, "insertedAt", "createdAt", "receivedAt", "sentAt", "date")} />
      </header>
      <p className="whitespace-pre-wrap break-words">
        <Linkified text={split < 0 ? text : text.slice(0, split)} />
      </p>
      {split >= 0 && (
        <Collapsible>
          <CollapsibleTrigger className="text-muted-foreground text-xs hover:text-foreground">
            <T>Quoted text</T>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground text-xs">
              {text.slice(split)}
            </p>
          </CollapsiblePanel>
        </Collapsible>
      )}
      {attachments.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {attachments.map((attachment) => {
            const href = safeLink(field(attachment, "url", "href"));
            const name = field(attachment, "name", "fileName", "filename") || href || "?";
            return (
              <li key={href ?? name}>
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs hover:bg-accent"
                >
                  <PaperclipIcon className="size-3" />
                  {name}
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </article>
  );
}

function SummaryCard({
  summary,
  messageCount,
  busy,
  onRun,
}: {
  summary: Summary | undefined;
  messageCount: number;
  busy: boolean;
  onRun: () => void;
}) {
  const gt = useGT();
  const newer = summary ? messageCount - summary.count : 0;
  const parts = summary
    ? [
        [gt({ context: "summary field: what the customer needs" })`Needs`, summary.needs],
        [gt({ context: "summary field: what has been tried" })`Tried`, summary.tried],
        [gt({ context: "summary field: what is still open" })`Open`, summary.open],
        [gt({ context: "summary field: the next step" })`Next`, summary.next],
      ]
    : [];
  return (
    <section className="flex flex-col gap-2 rounded-xl border bg-card p-3">
      <div className="flex items-center gap-2">
        <BotIcon className="size-4 text-muted-foreground" />
        <h3 className="font-medium text-sm">
          <T>Summary</T>
        </h3>
        {busy && <Spinner className="size-3.5" />}
        <span className="flex-1" />
        <Button size="xs" variant="ghost-muted" disabled={busy} onClick={onRun}>
          {summary ? gt`Update` : gt`Summarize`}
        </Button>
      </div>
      {summary ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
          {parts.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground text-xs leading-5">{label}</dt>
              <dd className="min-w-0 whitespace-pre-wrap">{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-muted-foreground text-xs">
          <T>The agent in this thread reads the ticket and sums it up. It runs as a chat turn.</T>
        </p>
      )}
      {newer > 0 && (
        <p className="text-warning-foreground text-xs">
          {gt`${plural(
            { count: newer },
            {
              one: "One new message since this summary",
              other: part`${{ count: newer }} new messages since this summary`,
            },
          )}`}
        </p>
      )}
    </section>
  );
}

export function TicketView({
  detail,
  tools,
  helpCenter,
  summary,
  busyKinds,
  attached,
  otherThreads,
  readSupport,
  readHelpCenter,
  onAttach,
  onNewThread,
  onProposeStatus,
  onAsk,
  onInsertLink,
  onOpenCustomer,
  onOpenTicket,
  onOpenThread,
}: {
  detail: TicketDetail;
  tools: SupportTools;
  helpCenter: { search: boolean; fetch: boolean };
  summary: Summary | undefined;
  busyKinds: ReadonlySet<string>;
  attached: boolean;
  otherThreads: ReadonlyArray<ThreadId>;
  readSupport: (tool: string, args: Row) => Promise<unknown>;
  readHelpCenter: (tool: string, args: Row) => Promise<unknown>;
  onAttach: () => void;
  onNewThread: () => void;
  onProposeStatus: (status: string) => Promise<void>;
  onAsk: (kind: "summary" | "investigate", instruction: string) => void;
  onInsertLink: (url: string) => void;
  onOpenCustomer: () => void;
  onOpenTicket: (row: Row) => void;
  onOpenThread: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const row = detail.ticket;
  const email = ticket.email(row);
  const firstBody = ticket.body(row);
  const messageCount = detail.messages.length + (firstBody ? 1 : 0);
  const [query, setQuery] = useState(ticket.subject(row));
  const [articles, setArticles] = useState<Row[] | null>(null);
  const [article, setArticle] = useState<{ id: string; text: string } | null>(null);
  const [related, setRelated] = useState<Row[] | null>(null);
  const [loading, setLoading] = useState("");
  const [error, setError] = useState("");
  const [statusBusy, setStatusBusy] = useState(false);

  async function run<A>(key: string, work: () => Promise<A>, done: (value: A) => void) {
    setLoading(key);
    setError("");
    await work()
      .then(done)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
    setLoading("");
  }

  const searchArticles = () =>
    run(
      "articles",
      () => readHelpCenter("search", { query }),
      (data) => setArticles(rows(data, "results", "items", "articles")),
    );
  const loadRelated = () =>
    tools.byEmail &&
    run(
      "related",
      () => readSupport(tools.byEmail ?? "", tools.emailArgs(email)),
      (data) =>
        setRelated(
          rows(data, "tickets", "items", "results").filter((item) => ticket.id(item) !== detail.id),
        ),
    );

  async function proposeStatus(status: string) {
    setStatusBusy(true);
    setError("");
    await onProposeStatus(status).catch((cause: unknown) =>
      setError(cause instanceof Error ? cause.message : String(cause)),
    );
    setStatusBusy(false);
  }

  const sorted = detail.messages.toSorted((a, b) =>
    field(a, "insertedAt", "createdAt", "receivedAt", "sentAt", "date").localeCompare(
      field(b, "insertedAt", "createdAt", "receivedAt", "sentAt", "date"),
    ),
  );

  return (
    <div className="flex flex-col gap-4 p-3">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Hint label={gt`Copy ticket number`}>
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => void navigator.clipboard.writeText(detail.id)}
            >
              <span className="font-mono">#{detail.id}</span>
              <CopyIcon />
            </Button>
          </Hint>
          {ticket.status(row) && <Badge variant="outline">{ticket.status(row)}</Badge>}
          <span className="truncate text-muted-foreground text-xs">{ticket.assignee(row)}</span>
          <span className="flex-1" />
          <Stamp at={ticket.activity(row)} />
        </div>
        <h2 className="font-semibold text-base leading-snug">
          {ticket.subject(row) || gt`No subject`}
        </h2>
        <Button
          size="xs"
          variant="ghost-muted"
          className="min-w-0 max-w-full self-start"
          onClick={onOpenCustomer}
        >
          <span className="truncate">
            {[ticket.organization(row), email].filter(Boolean).join(" · ") || gt`Unknown sender`}
          </span>
        </Button>
        <div className="flex flex-wrap gap-1.5">
          {!attached && (
            <Button size="xs" variant="outline" onClick={onAttach}>
              <LinkIcon />
              <T>Use in this thread</T>
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={onNewThread}>
            <ArrowUpRightIcon />
            <T>New thread for this ticket</T>
          </Button>
          {tools.status &&
            tools.statuses
              .filter((status) => status.toLowerCase() !== ticket.status(row).toLowerCase())
              .map((status) => (
                <Button
                  key={status}
                  size="xs"
                  variant="ghost-muted"
                  disabled={statusBusy}
                  onClick={() => void proposeStatus(status)}
                >
                  <T>
                    Set to <Var>{status}</Var>…
                  </T>
                </Button>
              ))}
        </div>
        {otherThreads.length > 0 && (
          <Alert variant="info" size="compact">
            <AlertDescription>
              <T>Another thread already works on this ticket.</T>
            </AlertDescription>
            <AlertAction>
              <Button
                size="xs"
                variant="outline"
                onClick={() => otherThreads[0] && onOpenThread(otherThreads[0])}
              >
                <T>Open it</T>
              </Button>
            </AlertAction>
          </Alert>
        )}
      </header>

      {error && (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <SummaryCard
        summary={summary}
        messageCount={messageCount}
        busy={busyKinds.has("summary")}
        onRun={() => onAsk("summary", "Summarize this support ticket.")}
      />

      <div className="flex flex-wrap gap-1.5">
        <Button
          size="xs"
          variant="outline"
          disabled={busyKinds.has("investigate")}
          onClick={() =>
            onAsk(
              "investigate",
              "Investigate this support ticket: find the cause with read-only tools and suggest how to help.",
            )
          }
        >
          <FileSearchIcon />
          <T>Investigate</T>
        </Button>
        <Hint label={helpCenter.search ? "" : gt`The help-center server has no search tool`}>
          <Button
            size="xs"
            variant="outline"
            disabled={!helpCenter.search || loading === "articles"}
            onClick={() => void searchArticles()}
          >
            <BookOpenIcon />
            <T>Find help articles</T>
          </Button>
        </Hint>
        <Hint label={tools.byEmail && email ? "" : gt`Needs the sender's email and a search tool`}>
          <Button
            size="xs"
            variant="outline"
            disabled={!tools.byEmail || !email || loading === "related"}
            onClick={() => void loadRelated()}
          >
            <ListIcon />
            <T>Related tickets</T>
          </Button>
        </Hint>
      </div>

      {related !== null && (
        <section className="flex flex-col gap-1.5">
          <SectionTitle
            action={
              <Button size="xs" variant="ghost-muted" onClick={() => setRelated(null)}>
                <T>Hide</T>
              </Button>
            }
          >
            <T>From the same sender</T>
          </SectionTitle>
          {related.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              <T>No other tickets.</T>
            </p>
          ) : (
            related.map((item) => (
              <Button
                key={ticket.id(item)}
                size="xs"
                variant="ghost"
                className="justify-start"
                onClick={() => onOpenTicket(item)}
              >
                <span className="font-mono text-muted-foreground">#{ticket.id(item)}</span>
                <span className="truncate">{ticket.subject(item)}</span>
              </Button>
            ))
          )}
        </section>
      )}

      <section className="flex flex-col gap-2">
        <SectionTitle>
          <T>
            Conversation · <Var>{messageCount}</Var>
          </T>
        </SectionTitle>
        {firstBody && <Message row={row} customerEmail={email} />}
        {sorted.map((message, index) => (
          <Message
            key={field(message, "id", "replyId") || `${index}`}
            row={message}
            customerEmail={email}
          />
        ))}
        {messageCount === 0 && (
          <p className="text-muted-foreground text-xs">
            <T>The server returned no message text for this ticket.</T>
          </p>
        )}
      </section>

      {articles !== null && (
        <section className="flex flex-col gap-2">
          <SectionTitle>
            <T>Help articles</T>
          </SectionTitle>
          <div className="flex gap-2">
            <Input
              size="sm"
              className="flex-1"
              aria-label={gt`Search help articles`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void searchArticles();
              }}
            />
            <Button size="sm" variant="outline" onClick={() => void searchArticles()}>
              {loading === "articles" ? <Spinner className="size-3.5" /> : <T>Search</T>}
            </Button>
          </div>
          {articles.length === 0 && (
            <p className="text-muted-foreground text-xs">
              <T>No articles found.</T>
            </p>
          )}
          {articles.map((item) => {
            const id = field(item, "id");
            const url = safeLink(field(item, "url"));
            return (
              <article key={id || url} className="flex flex-col gap-1 rounded-lg border p-2.5">
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-sm hover:underline"
                >
                  {field(item, "title") || url}
                </a>
                {field(item, "summary", "description", "snippet") && (
                  <p className="line-clamp-2 text-muted-foreground text-xs">
                    {field(item, "summary", "description", "snippet")}
                  </p>
                )}
                <div className="flex gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!url}
                    onClick={() => url && onInsertLink(url)}
                  >
                    <T>Add link to reply</T>
                  </Button>
                  {helpCenter.fetch && id && (
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() =>
                        void run(
                          `article:${id}`,
                          () => readHelpCenter("fetch", { id }),
                          (data) => setArticle({ id, text: field(data, "text", "content") }),
                        )
                      }
                    >
                      <T>Read</T>
                    </Button>
                  )}
                </div>
                {article?.id === id && (
                  <p className="max-h-64 overflow-y-auto whitespace-pre-wrap text-xs">
                    {article.text}
                  </p>
                )}
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
