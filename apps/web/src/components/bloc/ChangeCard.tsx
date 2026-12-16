import type { BlocDecideInput, McpChange } from "@t3tools/contracts";
import { T, Var, select, useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CircleDotIcon,
  ListTreeIcon,
  PlusIcon,
  SendIcon,
  ShieldAlertIcon,
  Trash2Icon,
  TypeIcon,
  UserIcon,
  WrenchIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Spinner } from "~/components/ui/spinner";

import { field, isRow, ticket, ticketDetail, type Row } from "./data";
import { MenuTreeDiff } from "./MenuTreeDiff";
import { Stamp } from "./parts";

const RENDERER_ICON = {
  reply: SendIcon,
  status: CircleDotIcon,
  menu: ListTreeIcon,
  text: TypeIcon,
  create: PlusIcon,
  delete: Trash2Icon,
  generic: WrenchIcon,
} as const;

const STATUS_VARIANT = {
  proposed: "warning",
  awaiting: "warning",
  executing: "info",
  completed: "success",
  rejected: "secondary",
  failed: "error",
  stale: "warning",
  unknown: "error",
} as const;

export const isPending = (change: McpChange) =>
  change.status === "awaiting" || change.status === "proposed";
export const isOpen = (change: McpChange) =>
  isPending(change) || change.status === "executing" || change.status === "stale";

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  return field(value, "text", "content", "value", "title", "message");
}

function short(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return String(value);
  const json = JSON.stringify(value) ?? "";
  return json.length > 160 ? `${json.slice(0, 160)}…` : json;
}

function Fields({ row }: { row: Row }) {
  const entries = Object.entries(row);
  if (!entries.length) return null;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      {entries.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="font-mono text-muted-foreground">{key}</dt>
          <dd className="min-w-0 whitespace-pre-wrap break-words">{short(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The help-center agent a reply is sent as: a name when one is known, else its id. */
function senderLabel(change: McpChange, describe?: (agentId: string) => string | undefined) {
  const agentId = field(change.args, "agentId");
  if (!agentId) return "";
  const assigned = ticketDetail(change.before).ticket;
  const assignedName = field(assigned, "agentId") === agentId ? ticket.assignee(assigned) : "";
  return describe?.(agentId) || assignedName || `#${agentId}`;
}

function Body({ change, sender }: { change: McpChange; sender: string }) {
  const args = isRow(change.args) ? change.args : {};
  switch (change.renderer) {
    case "reply": {
      const recipient = ticket.email(ticketDetail(change.before).ticket);
      return (
        <div className="flex flex-col gap-1.5">
          {(recipient || sender) && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {sender && (
                <span className="inline-flex items-center gap-1">
                  <UserIcon className="size-3" />
                  {sender}
                </span>
              )}
              {recipient && <span className="break-all">→ {recipient}</span>}
            </div>
          )}
          <div className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 text-sm">
            {field(args, "message", "text", "body")}
          </div>
          <p className="text-muted-foreground text-xs">
            {change.tool === "reply_to_support_ticket" ? (
              <T>
                Saved as a draft in the help center. Nothing is emailed until someone approves it
                there.
              </T>
            ) : (
              <T>Emails the customer when approved.</T>
            )}
          </p>
        </div>
      );
    }
    case "status":
      return (
        <div className="flex items-center gap-2 text-sm">
          <Badge variant="outline">{field(change.before, "status") || "?"}</Badge>
          <span aria-hidden>→</span>
          <Badge variant="info">{field(args, "status")}</Badge>
        </div>
      );
    case "menu":
      return (
        <div className="flex flex-col gap-2">
          <Alert variant="warning" size="compact">
            <AlertDescription>
              <T>Replaces the whole menu. Items left out of the proposal are removed.</T>
            </AlertDescription>
          </Alert>
          <MenuTreeDiff before={change.before} after={change.after ?? args} />
        </div>
      );
    case "text":
      return (
        <div className="flex flex-col gap-1.5 text-sm">
          {change.before !== undefined && (
            <div className="whitespace-pre-wrap rounded-lg border bg-muted/40 p-2 text-muted-foreground line-through">
              {textOf(change.before)}
            </div>
          )}
          <div className="whitespace-pre-wrap rounded-lg border bg-muted/40 p-2">
            {textOf(change.after ?? args)}
          </div>
        </div>
      );
    case "delete":
      return (
        <div className="flex flex-col gap-2">
          <Alert variant="error" size="compact">
            <AlertDescription>
              <T>Deletes this. It may not be possible to undo.</T>
            </AlertDescription>
          </Alert>
          <Fields row={isRow(change.before) ? change.before : args} />
        </div>
      );
    default:
      return <Fields row={args} />;
  }
}

export function ChangeCard({
  change,
  canDecide,
  onDecide,
  onEdit,
  onOpenThread,
  describeSender,
  collapsible = false,
  children,
}: {
  change: McpChange;
  /** Resolves a help-center agent id to a name, when the agent list is known. */
  describeSender?: ((agentId: string) => string | undefined) | undefined;
  /** Shows a settled change as one line that expands, as in the chat. */
  collapsible?: boolean;
  /** Decisions belong to the change's own thread; elsewhere the card only links to it. */
  canDecide: boolean;
  onDecide: (input: BlocDecideInput) => Promise<unknown>;
  onEdit?: (() => void) | undefined;
  onOpenThread?: (() => void) | undefined;
  children?: ReactNode;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const Icon = RENDERER_ICON[change.renderer];
  const held = change.enforcement === "held";
  const decidable = held && isPending(change) && canDecide;
  const needsConfirm = change.lockMismatch !== undefined || change.unverifiedTarget;
  const risky = change.kind === "delete" || change.kind === "financial";

  async function decide(decision: BlocDecideInput["decision"], allowOnce = false) {
    if (busy) return;
    setBusy(true);
    setConfirming(false);
    setError("");
    try {
      await onDecide({
        id: change.id,
        approvalKey: change.approvalKey,
        decision,
        ...(allowOnce ? { allowOnce: true } : {}),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    setBusy(false);
  }

  const target = [
    change.target.customer,
    change.target.siteId !== undefined ? gt`site #${{ siteId: change.target.siteId }}` : "",
    change.target.ticketId ? gt`ticket #${{ ticketId: change.target.ticketId }}` : "",
    change.target.object,
  ].filter(Boolean);
  const title = gt`${select(
    { renderer: change.renderer },
    {
      reply: "Reply to customer",
      status: "Change ticket status",
      menu: "Replace website menu",
      // oxlint-disable-next-line t3code/no-untranslated-copy -- a select branch inside gt; the key is the renderer name
      text: "Change text",
      create: "Create",
      delete: "Delete",
      other: "Run tool",
    },
  )}`;
  const statusLabel = gt`${select(
    { status: change.status },
    {
      proposed: "Proposed",
      awaiting: "Awaiting approval",
      executing: "Running",
      completed: "Completed",
      rejected: "Rejected",
      failed: "Failed",
      stale: "Out of date",
      other: "Outcome unknown",
    },
  )}`;
  const outcome = change.error ?? change.result ?? "";

  if (collapsible && !isOpen(change) && !expanded) {
    return (
      <button
        type="button"
        aria-expanded={false}
        aria-label={gt`Show the change`}
        onClick={() => setExpanded(true)}
        className="flex w-full min-w-0 items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-left text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium">{title}</span>
        <Badge variant={STATUS_VARIANT[change.status]} size="sm">
          {statusLabel}
        </Badge>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {outcome || target.join(" · ")}
        </span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    );
  }

  return (
    <section
      aria-label={gt`Proposed change`}
      className="flex flex-col gap-3 rounded-xl border bg-card p-3 text-card-foreground shadow-xs/5"
    >
      <header className="flex items-start gap-2">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="font-medium text-sm">{title}</h3>
          <p className="truncate font-mono text-muted-foreground text-xs">
            {change.server} · {change.tool}
            {target.length ? ` · ${target.join(" · ")}` : ""}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <Badge variant={STATUS_VARIANT[change.status]}>{statusLabel}</Badge>
          <span className="text-muted-foreground text-xs">
            {change.origin === "agent" ? gt`From the agent` : gt`From you`}
          </span>
          {collapsible && !isOpen(change) && (
            <Button size="xs" variant="ghost-muted" onClick={() => setExpanded(false)}>
              <ChevronUpIcon />
              <T>Collapse</T>
            </Button>
          )}
        </div>
      </header>

      {!held && (
        <Alert variant="info" size="compact">
          <AlertDescription>
            <T>
              T3 saw this call after it ran. It could not be held, because this agent does not reach
              the server through T3.
            </T>
          </AlertDescription>
        </Alert>
      )}
      {change.lockMismatch && (
        <Alert variant="warning" size="compact">
          <ShieldAlertIcon />
          <AlertTitle>
            <T>Another customer than this thread's</T>
          </AlertTitle>
          <AlertDescription>
            <T>
              The thread is locked to <Var>{change.lockMismatch.expected}</Var>, but this change
              targets <Var>{change.lockMismatch.actual}</Var>.
            </T>
          </AlertDescription>
        </Alert>
      )}
      {change.unverifiedTarget && !change.lockMismatch && (
        <Alert variant="warning" size="compact">
          <AlertDescription>
            <T>
              The target could not be tied to this thread's customer. Check that it is the right one
              before approving.
            </T>
          </AlertDescription>
        </Alert>
      )}
      {change.warnings.map((warning) => (
        <Alert key={warning} variant="warning" size="compact">
          <AlertDescription>{warning}</AlertDescription>
        </Alert>
      ))}

      <Body change={change} sender={senderLabel(change, describeSender)} />

      <Collapsible>
        <CollapsibleTrigger className="text-muted-foreground text-xs hover:text-foreground">
          <T>Technical details</T>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-muted/40 p-2 font-mono text-xs">
            {JSON.stringify(
              {
                arguments: change.args,
                before: change.before,
                after: change.after,
                result: change.result,
              },
              null,
              2,
            )}
          </pre>
        </CollapsiblePanel>
      </Collapsible>

      {change.error && (
        <Alert variant="error" size="compact">
          <AlertDescription>{change.error}</AlertDescription>
        </Alert>
      )}
      {change.result && !change.error && (
        <Alert variant={change.status === "completed" ? "success" : "default"} size="compact">
          <AlertDescription>{change.result}</AlertDescription>
        </Alert>
      )}
      {change.status === "unknown" && (
        <Alert variant="error" size="compact">
          <AlertDescription>
            <T>
              T3 lost track of this call while it ran. Check the target system before trying again;
              T3 does not retry.
            </T>
          </AlertDescription>
        </Alert>
      )}
      {change.status === "stale" && (
        <p className="text-muted-foreground text-xs">
          <T>The target changed after this preview. Check it again before deciding.</T>
        </p>
      )}
      {error && (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <footer className="flex flex-wrap items-center gap-2">
        <Stamp at={change.updatedAt} />
        <span className="flex-1" />
        {busy && <Spinner className="size-4" />}
        {canDecide && change.status === "stale" && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("recheck")}
          >
            <T>Check again</T>
          </Button>
        )}
        {decidable && onEdit && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onEdit}>
            <T>Edit</T>
          </Button>
        )}
        {decidable && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void decide("reject")}>
            <T>Reject</T>
          </Button>
        )}
        {decidable && (
          <Button
            size="sm"
            variant={risky ? "destructive" : "default"}
            disabled={busy}
            onClick={() => (needsConfirm ? setConfirming(true) : void decide("approve"))}
          >
            {needsConfirm ? gt`Approve…` : gt`Approve and run`}
          </Button>
        )}
        {held && isPending(change) && !canDecide && onOpenThread && (
          <Button size="sm" variant="outline" onClick={onOpenThread}>
            <T>Open its thread</T>
          </Button>
        )}
        {children}
      </footer>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {change.lockMismatch ? (
                <T>
                  Run this once for <Var>{change.lockMismatch.actual}</Var>?
                </T>
              ) : (
                <T>Run this on an unverified target?</T>
              )}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {change.lockMismatch ? (
                <T>
                  The thread stays locked to <Var>{change.lockMismatch.expected}</Var>. Only this
                  change is let through.
                </T>
              ) : (
                <T>T3 could not tie the target to this thread's customer.</T>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant={risky ? "destructive" : "default"}
              disabled={busy}
              onClick={() => void decide("approve", change.lockMismatch !== undefined)}
            >
              <T>Approve once</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </section>
  );
}
