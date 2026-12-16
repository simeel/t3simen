import { T, Var, useGT } from "gt-react";
import { ArrowDownUpIcon, SearchIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";

import { ticket, type Row, type SupportTools } from "./data";
import { Hint, Stamp } from "./parts";

const ALL = "__all";

export function Inbox({
  tickets,
  tools,
  selectedId,
  attachedId,
  onOpen,
  onSearch,
}: {
  tickets: ReadonlyArray<Row> | null;
  tools: SupportTools;
  selectedId: string | null;
  attachedId: string | null;
  onOpen: (row: Row) => void;
  onSearch: (query: string) => Promise<Row[]>;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState(ALL);
  const [newestFirst, setNewestFirst] = useState(true);
  const [remote, setRemote] = useState<{ query: string; rows: Row[] } | null>(null);
  const [searching, setSearching] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const needle = query.trim().toLowerCase().replace(/^#/, "");
  const local = (tickets ?? []).filter((row) =>
    [ticket.id(row), ticket.subject(row), ticket.organization(row), ticket.email(row)].some(
      (value) => value.toLowerCase().includes(needle),
    ),
  );
  const extra = remote && remote.query === query.trim() ? remote.rows : [];
  const merged = [...new Map([...local, ...extra].map((row) => [ticket.id(row), row])).values()];
  const items = merged
    .filter((row) => status === ALL || ticket.status(row).toLowerCase() === status.toLowerCase())
    .toSorted(
      (a, b) =>
        (newestFirst ? -1 : 1) * ticket.activity(a).localeCompare(ticket.activity(b)) ||
        ticket.id(b).localeCompare(ticket.id(a)),
    );
  const statuses = [
    ...new Set([...(tickets ?? []).map(ticket.status).filter(Boolean), ...tools.statuses]),
  ];

  async function searchAll() {
    const text = query.trim();
    if (!text || !tools.search || searching) return;
    setSearching(true);
    const found = await onSearch(text).catch(() => []);
    setRemote({ query: text, rows: found });
    setSearching(false);
  }

  function move(step: number) {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-ticket-row]") ?? [])];
    const index = rows.indexOf(list.current?.ownerDocument.activeElement as HTMLElement);
    rows[Math.max(0, Math.min(rows.length - 1, index + step))]?.focus();
  }

  return (
    <div
      className="flex flex-col gap-2 p-3"
      onKeyDown={(event) => {
        const target = event.target as HTMLElement;
        if (target.closest("input,textarea,[contenteditable=true]")) return;
        if (event.key === "/") {
          event.preventDefault();
          search.current?.focus();
        } else if (event.key === "ArrowDown" || event.key === "j") {
          event.preventDefault();
          move(1);
        } else if (event.key === "ArrowUp" || event.key === "k") {
          event.preventDefault();
          move(-1);
        }
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          ref={search}
          type="search"
          size="sm"
          className="flex-1"
          aria-label={gt`Search tickets`}
          placeholder={gt`Search tickets, senders or #ID`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void searchAll();
            if (event.key === "ArrowDown") {
              event.preventDefault();
              move(1);
            }
          }}
        />
        <Hint
          label={
            tools.search
              ? gt`Search every ticket on the server, not only the loaded ones`
              : gt`The support server has no ticket search`
          }
        >
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={gt`Search all tickets`}
            disabled={!tools.search || !query.trim() || searching}
            onClick={() => void searchAll()}
          >
            <SearchIcon />
          </Button>
        </Hint>
      </div>
      <div className="flex items-center gap-2">
        <Select value={status} onValueChange={(value) => setStatus(value ?? ALL)}>
          <SelectTrigger size="sm" className="w-40" aria-label={gt`Status`}>
            <SelectValue>{status === ALL ? gt`All statuses` : status}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={ALL} label={gt`All statuses`}>
              <T>All statuses</T>
            </SelectItem>
            {statuses.map((value) => (
              <SelectItem key={value} value={value} label={value}>
                {value}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <span className="flex-1" />
        <Button size="xs" variant="ghost-muted" onClick={() => setNewestFirst(!newestFirst)}>
          <ArrowDownUpIcon />
          {newestFirst ? gt`Newest first` : gt`Oldest first`}
        </Button>
      </div>

      {tickets === null ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2, 3].map((key) => (
            <Skeleton key={key} className="h-16" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>{query ? <T>No matching tickets</T> : <T>No tickets</T>}</EmptyTitle>
            {query && tools.search && (
              <EmptyDescription>
                <T>Press Enter to search every ticket on the server.</T>
              </EmptyDescription>
            )}
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <p className="text-muted-foreground text-xs">
            <T>
              <Var>{items.length}</Var> tickets
            </T>
          </p>
          <ul ref={list} aria-label={gt`Tickets`} className="flex flex-col gap-1">
            {items.map((row) => {
              const id = ticket.id(row);
              return (
                <li key={id}>
                  <button
                    type="button"
                    data-ticket-row
                    aria-current={selectedId === id ? "true" : undefined}
                    onClick={() => onOpen(row)}
                    className={cn(
                      "flex w-full flex-col gap-1 rounded-lg border border-transparent px-2.5 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      selectedId === id && "border-border bg-accent",
                    )}
                  >
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="shrink-0 font-mono text-muted-foreground text-xs">
                        #{id}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium text-sm">
                        {ticket.subject(row) || gt`No subject`}
                      </span>
                      <Stamp at={ticket.activity(row)} />
                    </span>
                    <span className="truncate text-muted-foreground text-xs">
                      {[ticket.organization(row), ticket.email(row)].filter(Boolean).join(" · ")}
                    </span>
                    {ticket.preview(row) && (
                      <span className="line-clamp-2 text-muted-foreground text-xs">
                        {ticket.preview(row)}
                      </span>
                    )}
                    <span className="flex items-center gap-1.5">
                      {ticket.status(row) && (
                        <Badge variant="outline" size="sm">
                          {ticket.status(row)}
                        </Badge>
                      )}
                      {attachedId === id && (
                        <Badge variant="info" size="sm">
                          <T>This thread</T>
                        </Badge>
                      )}
                      <span className="truncate text-muted-foreground text-xs">
                        {ticket.assignee(row)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
