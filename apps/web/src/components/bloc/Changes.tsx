import type { BlocCapabilities, BlocDecideInput, McpChange, ThreadId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";

import { ChangeCard, isOpen } from "./ChangeCard";
import { SectionTitle } from "./parts";

type Scope = "thread" | "customer" | "all";

const byRecent = (a: McpChange, b: McpChange) =>
  Number(isOpen(b)) - Number(isOpen(a)) || b.updatedAt.localeCompare(a.updatedAt);

export function ChangesTab({
  changes,
  threadId,
  customer,
  capabilities,
  onDecide,
  onEdit,
  onOpenThread,
  followUp,
  describeSender,
}: {
  changes: ReadonlyArray<McpChange>;
  threadId: ThreadId;
  customer: string | null;
  capabilities: BlocCapabilities | null;
  onDecide: (input: BlocDecideInput) => Promise<unknown>;
  onEdit: (change: McpChange) => (() => void) | undefined;
  onOpenThread: (threadId: ThreadId) => void;
  followUp: (change: McpChange) => ReactNode;
  describeSender: (agentId: string) => string | undefined;
}) {
  const gt = useGT();
  const [scope, setScope] = useState<Scope>("thread");
  const shown = changes
    .filter((change) =>
      scope === "thread"
        ? change.threadId === threadId
        : scope === "customer"
          ? customer !== null && change.target.customer === customer
          : true,
    )
    .toSorted(byRecent);
  const servers = capabilities?.servers ?? [];

  return (
    <div className="flex flex-col gap-3 p-3">
      <ToggleGroup
        aria-label={gt`Which changes to show`}
        value={[scope]}
        onValueChange={(next) => {
          const value = next[0];
          if (value === "thread" || value === "customer" || value === "all") setScope(value);
        }}
      >
        <ToggleGroupItem value="thread">
          <T>This thread</T>
        </ToggleGroupItem>
        <ToggleGroupItem value="customer" disabled={customer === null}>
          <T>This customer</T>
        </ToggleGroupItem>
        <ToggleGroupItem value="all">
          <T>All</T>
        </ToggleGroupItem>
      </ToggleGroup>

      {shown.length === 0 ? (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>
              <T>No changes yet</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>
                Writes from the Workspace, and agent writes T3 can hold, show up here before they
                run.
              </T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        shown.map((change) => (
          <ChangeCard
            key={change.id}
            change={change}
            canDecide={change.threadId === threadId || change.threadId === null}
            onDecide={onDecide}
            onEdit={onEdit(change)}
            describeSender={describeSender}
            onOpenThread={
              change.threadId && change.threadId !== threadId
                ? () => change.threadId && onOpenThread(change.threadId)
                : undefined
            }
          >
            {followUp(change)}
          </ChangeCard>
        ))
      )}

      {servers.length > 0 && (
        <section className="mt-2 flex flex-col gap-2 border-t pt-3">
          <SectionTitle>
            <T>Protection</T>
          </SectionTitle>
          <ul className="flex flex-col gap-1.5">
            {servers.map((server) => (
              <li key={server.name} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{server.name}</span>
                {!server.guarded ? (
                  <Badge variant="outline">
                    <T>Not guarded</T>
                  </Badge>
                ) : server.agentWritesHeld ? (
                  <Badge variant="success">
                    <T>Holds agent writes</T>
                  </Badge>
                ) : (
                  <Badge variant="warning">
                    <T>Workspace only</T>
                  </Badge>
                )}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-xs">
            {servers.some((server) => server.agentWritesHeld) ? (
              <T>
                Agent writes are held for approval on servers marked Holds agent writes. Writes from
                the Workspace are held on every guarded server.
              </T>
            ) : (
              <T>
                No server holds agent writes, so T3 can only report them after they run. Writes from
                the Workspace are still held on guarded servers.
              </T>
            )}
          </p>
        </section>
      )}
    </div>
  );
}
