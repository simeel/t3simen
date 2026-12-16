import type {
  BlocCustomerContext,
  BlocThreadContext,
  EnvironmentId,
  McpChange,
  ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate, useParams } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { plural, part, T, useGT, Var } from "gt-react";
import {
  BlocksIcon,
  BracesIcon,
  Building2Icon,
  ChevronDownIcon,
  InboxIcon,
  LockIcon,
  PinIcon,
  SearchIcon,
  ShieldAlertIcon,
  UnlockIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useThreadShells } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "~/threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import { useBlocActions, useBlocChanges, useBlocContexts } from "./api";
import { save, show, useBloc } from "./store";

/** Whether the environment's server has the Workspace on; the server checks it again on every call. */
function useBlocEnabled(environmentId: EnvironmentId): boolean {
  return useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
    (settings) => settings?.blocWorkspace.enabled === true,
  );
}

const SidebarPrefs = Schema.Struct({
  shown: Schema.Boolean,
  customersOpen: Schema.Boolean,
  quietOpen: Schema.Boolean,
});
const SIDEBAR_PREFS_KEY = "t3code:bloc:sidebar:v1";
const SIDEBAR_PREFS_DEFAULT = { shown: true, customersOpen: true, quietOpen: false };

/** Per-device: whether the sidebar groups Bloc threads by customer, and which parts are open. */
export function useBlocSidebarPrefs() {
  return useLocalStorage(SIDEBAR_PREFS_KEY, SIDEBAR_PREFS_DEFAULT, SidebarPrefs);
}

const isPending = (change: McpChange) =>
  change.status === "awaiting" || change.status === "proposed";

/** One customer across threads: the Site ID when there is one, else the customer card, else the name. */
const customerKey = (context: BlocCustomerContext) =>
  context.siteId !== undefined
    ? `site:${context.siteId}`
    : context.customerCardId !== undefined
      ? `card:${context.customerCardId}`
      : `name:${context.organizationName.toLocaleLowerCase()}`;

/** The customer's own fields, without what belongs to one ticket or thread. */
const customerOnly = (context: BlocCustomerContext, locked: boolean): BlocCustomerContext => ({
  organizationName: context.organizationName,
  ...(context.siteId === undefined ? {} : { siteId: context.siteId }),
  ...(context.domain === undefined ? {} : { domain: context.domain }),
  ...(context.orgNumber === undefined ? {} : { orgNumber: context.orgNumber }),
  ...(context.customerCardId === undefined ? {} : { customerCardId: context.customerCardId }),
  ...(context.verifiedAt === undefined ? {} : { verifiedAt: context.verifiedAt }),
  source: context.source,
  locked,
});

interface CustomerGroup {
  readonly key: string;
  readonly context: BlocCustomerContext;
  readonly threads: ReadonlyArray<BlocThreadContext>;
  readonly pinned: boolean;
  readonly pending: number;
  readonly lastActivity: number;
}

function groupCustomers(
  contexts: ReadonlyArray<BlocThreadContext>,
  changes: ReadonlyArray<McpChange>,
  activityOf: (entry: BlocThreadContext) => number,
): CustomerGroup[] {
  const groups = new Map<string, BlocThreadContext[]>();
  for (const entry of contexts) {
    const key = customerKey(entry.context);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups].map(([key, threads]) => {
    const sorted = threads.toSorted((a, b) => activityOf(b) - activityOf(a));
    const ids = new Set(sorted.map((entry) => entry.threadId));
    const siteId = sorted[0]!.context.siteId;
    return {
      key,
      context: sorted[0]!.context,
      threads: sorted,
      pinned: sorted.some((entry) => entry.context.pinned === true),
      pending: changes.filter(
        (change) =>
          isPending(change) &&
          ((change.threadId !== null && ids.has(change.threadId)) ||
            (siteId !== undefined && change.target.siteId === siteId)),
      ).length,
      lastActivity: activityOf(sorted[0]!),
    };
  });
}

function useReportFailure() {
  const gt = useGT();
  return (error: unknown) =>
    toastManager.add({
      type: "error",
      title: gt`Bloc context not saved`,
      description: error instanceof Error ? error.message : String(error),
    });
}

/** Chat toolbar toggle for the Workspace panel; shows a dot while changes wait for approval. */
export function BlocButton({ env }: { env?: EnvironmentId }) {
  const route = resolveThreadRouteTarget(useParams({ strict: false }));
  const primary = usePrimaryEnvironmentId();
  const environmentId =
    env ?? (route?.kind === "server" ? route.threadRef.environmentId : null) ?? primary;
  return environmentId === null ? null : <BlocToggleGate environmentId={environmentId} />;
}

function BlocToggleGate({ environmentId }: { environmentId: EnvironmentId }) {
  return useBlocEnabled(environmentId) ? <BlocToggle environmentId={environmentId} /> : null;
}

function BlocToggle({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const { open } = useBloc();
  const pending = useBlocChanges(environmentId).filter(isPending).length;
  return (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0" />}
      label={
        pending > 0
          ? gt`Bloc Workspace · ${plural(
              { count: pending },
              {
                one: part`${{ count: pending }} change waiting for approval`,
                other: part`${{ count: pending }} changes waiting for approval`,
              },
            )}`
          : gt`Bloc Workspace`
      }
      side="bottom"
    >
      <Toggle
        className="relative shrink-0 [-webkit-app-region:no-drag]"
        pressed={open}
        onPressedChange={() => save({ open: !open })}
        aria-label={gt`Toggle Bloc Workspace`}
      >
        <BlocksIcon className="size-4" />
        {pending > 0 ? (
          <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-primary" />
        ) : null}
      </Toggle>
    </SharedTooltipTrigger>
  );
}

/**
 * The thread's customer: a bar under the chat header, or a short label in the composer. The server
 * stores it and adds it to what the agent sees; this only shows and edits it.
 */
export function ContextBar(props: { env: EnvironmentId; id: ThreadId; compact?: boolean }) {
  return useBlocEnabled(props.env) ? <ContextBarContent {...props} /> : null;
}

function ContextBarContent({
  env,
  id,
  compact = false,
}: {
  env: EnvironmentId;
  id: ThreadId;
  compact?: boolean;
}) {
  const gt = useGT();
  const contexts = useBlocContexts(env).data ?? [];
  const context = contexts.find((entry) => entry.threadId === id)?.context ?? null;
  if (compact) {
    if (context === null) return null;
    return (
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            onClick={() => show("Customer")}
            className="ms-3 mb-1 inline-flex max-w-[calc(100%-1.5rem)] cursor-pointer items-center gap-1 self-start truncate rounded-sm text-muted-foreground text-xs hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
        label={
          context.locked
            ? gt`Customer context is locked: writes to other customers are stopped.`
            : gt`Customer context is attached but not locked.`
        }
      >
        {context.locked ? (
          <LockIcon aria-hidden className="size-3 shrink-0" />
        ) : (
          <UnlockIcon aria-hidden className="size-3 shrink-0" />
        )}
        <span className="truncate">
          {context.locked ? (
            <T>
              <Var>{context.organizationName}</Var> · locked
            </T>
          ) : (
            <Var>{context.organizationName}</Var>
          )}
        </span>
      </SharedTooltipTrigger>
    );
  }
  return <FullContextBar env={env} id={id} context={context} contexts={contexts} />;
}

function FullContextBar({
  env,
  id,
  context,
  contexts,
}: {
  env: EnvironmentId;
  id: ThreadId;
  context: BlocCustomerContext | null;
  contexts: ReadonlyArray<BlocThreadContext>;
}) {
  const gt = useGT();
  const actions = useBlocActions(env);
  const report = useReportFailure();
  const setContext = (next: BlocCustomerContext | null) =>
    actions.setContext(id, next).catch(report);
  const unverified =
    context !== null && (context.source === "manual" || context.siteId === undefined);
  const hint =
    context === null
      ? gt`No context · nothing is attached`
      : context.siteId === undefined
        ? gt`No Site ID: writes need approval each time`
        : context.locked
          ? gt`Writes checked against #${{ siteId: context.siteId }}`
          : gt`Not locked: calls naming another customer are not stopped`;
  return (
    <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-border border-b px-3 py-1 text-xs sm:px-5">
      <span className="font-semibold text-muted-foreground">
        <T>Bloc</T>
      </span>
      <CustomerMenu
        env={env}
        id={id}
        context={context}
        contexts={contexts}
        onChange={(next) => void setContext(next)}
      />
      {context?.siteId !== undefined ? (
        <Badge variant="outline" render={<button type="button" onClick={() => show("Customer")} />}>
          <T>
            Site #<Var>{context.siteId}</Var>
          </T>
        </Badge>
      ) : null}
      {context?.ticketId !== undefined ? (
        <Badge variant="outline" render={<button type="button" onClick={() => show("Ticket")} />}>
          <T>
            Ticket #<Var>{context.ticketId}</Var>
          </T>
        </Badge>
      ) : null}
      {context !== null ? (
        <SharedTooltipTrigger
          render={
            <Badge
              variant={context.locked ? "info" : "outline"}
              render={
                <button
                  type="button"
                  aria-pressed={context.locked}
                  onClick={() => void setContext({ ...context, locked: !context.locked })}
                />
              }
            />
          }
          label={
            context.locked
              ? gt`Unlock: the agent may then act on other customers without a lock warning.`
              : gt`Lock: T3 stops calls that name another customer before they run.`
          }
        >
          {context.locked ? <LockIcon aria-hidden /> : <UnlockIcon aria-hidden />}
          {context.locked ? <T>Locked</T> : <T>Unlocked</T>}
        </SharedTooltipTrigger>
      ) : null}
      {unverified ? (
        <Badge variant="warning">
          <ShieldAlertIcon aria-hidden />
          {context.source === "manual" ? <T>Manual · not verified</T> : <T>Not verified</T>}
        </Badge>
      ) : null}
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{hint}</span>
      {context !== null ? <ContextPreview context={context} /> : null}
    </div>
  );
}

function CustomerMenu({
  env,
  id,
  context,
  contexts,
  onChange,
}: {
  env: EnvironmentId;
  id: ThreadId;
  context: BlocCustomerContext | null;
  contexts: ReadonlyArray<BlocThreadContext>;
  onChange: (next: BlocCustomerContext | null) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const defaultLock = useAtomValue(
    serverEnvironment.settingsValueAtom(env),
    (settings) => settings?.blocWorkspace.defaultLock ?? true,
  );
  const [manualOpen, setManualOpen] = useState(false);
  const currentKey = context === null ? null : customerKey(context);
  const recent = groupCustomers(
    contexts.filter((entry) => entry.threadId !== id),
    [],
    (entry) => Date.parse(entry.updatedAt),
  )
    .filter((group) => group.key !== currentKey)
    .toSorted((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActivity - a.lastActivity)
    .slice(0, 6);
  const otherThreads =
    context === null
      ? []
      : contexts
          .filter((entry) => entry.threadId !== id && customerKey(entry.context) === currentKey)
          .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return (
    <>
      <Menu>
        <MenuTrigger
          render={<Button variant="ghost" size="compact" aria-label={gt`Choose customer`} />}
        >
          {context === null ? <T>Choose customer…</T> : <Var>{context.organizationName}</Var>}
          <ChevronDownIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="start" className="min-w-64">
          {recent.length > 0 ? (
            <MenuGroup>
              <MenuGroupLabel>
                <T>Recent customers</T>
              </MenuGroupLabel>
              {recent.map((group) => (
                <MenuItem
                  key={group.key}
                  onClick={() => onChange(customerOnly(group.context, defaultLock))}
                >
                  <Building2Icon aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{group.context.organizationName}</span>
                  {group.context.siteId !== undefined ? (
                    <MenuItemDetail>#{group.context.siteId}</MenuItemDetail>
                  ) : null}
                </MenuItem>
              ))}
            </MenuGroup>
          ) : null}
          {recent.length > 0 ? <MenuSeparator /> : null}
          <MenuItem onClick={() => show("Customer")}>
            <SearchIcon aria-hidden />
            <T>Find customer in Bloc…</T>
          </MenuItem>
          <MenuItem onClick={() => setManualOpen(true)}>
            <Building2Icon aria-hidden />
            <T>Enter customer manually…</T>
          </MenuItem>
          {context !== null ? (
            <>
              <MenuSeparator />
              <MenuItem onClick={() => onChange({ ...context, locked: !context.locked })}>
                {context.locked ? <UnlockIcon aria-hidden /> : <LockIcon aria-hidden />}
                {context.locked ? (
                  <T>Unlock context for this thread</T>
                ) : (
                  <T>Lock context for this thread</T>
                )}
              </MenuItem>
              <MenuItem
                onClick={() =>
                  onChange(
                    context.pinned === true
                      ? customerOnlyKeepingThread(context)
                      : { ...context, pinned: true },
                  )
                }
              >
                <PinIcon aria-hidden />
                {context.pinned === true ? (
                  <T>Unpin customer in sidebar</T>
                ) : (
                  <T>Pin customer in sidebar</T>
                )}
              </MenuItem>
              {otherThreads[0] !== undefined ? (
                <MenuItem
                  onClick={() =>
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: buildThreadRouteParams(
                        scopeThreadRef(env, otherThreads[0]!.threadId),
                      ),
                    })
                  }
                >
                  <InboxIcon aria-hidden />
                  <T>Open this customer's latest other thread</T>
                </MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuItem variant="destructive" onClick={() => onChange(null)}>
                <T>Remove customer from thread</T>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      {manualOpen ? (
        <ManualCustomerDialog
          defaultLock={defaultLock}
          onClose={() => setManualOpen(false)}
          onSave={(next) => {
            setManualOpen(false);
            onChange(next);
          }}
        />
      ) : null}
    </>
  );
}

const customerOnlyKeepingThread = (context: BlocCustomerContext): BlocCustomerContext => ({
  ...customerOnly(context, context.locked),
  ...(context.ticketId === undefined ? {} : { ticketId: context.ticketId }),
  ...(context.ticketSubject === undefined ? {} : { ticketSubject: context.ticketSubject }),
  ...(context.contactEmail === undefined ? {} : { contactEmail: context.contactEmail }),
  ...(context.notes === undefined ? {} : { notes: context.notes }),
});

function ManualCustomerDialog({
  defaultLock,
  onClose,
  onSave,
}: {
  defaultLock: boolean;
  onClose: () => void;
  onSave: (context: BlocCustomerContext) => void;
}) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [siteId, setSiteId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const formId = useId();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            const organizationName = name.trim();
            const site = siteId.trim();
            if (organizationName === "") {
              setError(gt`Enter the organization's name.`);
              return;
            }
            if (site !== "" && !/^\d+$/.test(site)) {
              setError(gt`A Site ID is a whole number.`);
              return;
            }
            onSave({
              organizationName,
              ...(site === "" ? {} : { siteId: Number(site) }),
              source: "manual",
              locked: defaultLock,
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Enter customer manually</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Typed values are marked as not verified. Use Find customer in Bloc to attach a
                customer the server has looked up.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${formId}-name`}>
                  <T>Organization name</T>
                </Label>
                <Input
                  id={`${formId}-name`}
                  nativeInput
                  autoFocus
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${formId}-site`}>
                  <T>Site ID (optional)</T>
                </Label>
                <Input
                  id={`${formId}-site`}
                  nativeInput
                  inputMode="numeric"
                  value={siteId}
                  onChange={(event) => setSiteId(event.target.value)}
                />
              </div>
              {error ? <p className="text-destructive-foreground text-xs">{error}</p> : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit">
              <T>Attach to thread</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

/** The fields the server adds for the agent; history and notes stay in the panel. */
function ContextPreview({ context }: { context: BlocCustomerContext }) {
  const gt = useGT();
  const fields = {
    provider: "bloc",
    organizationName: context.organizationName,
    ...(context.siteId === undefined ? {} : { siteId: context.siteId }),
    ...(context.domain === undefined ? {} : { domain: context.domain }),
    ...(context.orgNumber === undefined ? {} : { orgNumber: context.orgNumber }),
    ...(context.ticketId === undefined ? {} : { ticketId: context.ticketId }),
    contextLocked: context.locked,
    verified: context.source === "mcp",
  };
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="compact"
            aria-label={gt`Show context sent to the agent`}
          />
        }
      >
        <BracesIcon aria-hidden />
        <T>Context</T>
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-[min(26rem,calc(100vw-2rem))]">
        <div className="flex flex-col gap-2">
          <PopoverTitle>
            <T>Sent with each new message</T>
          </PopoverTitle>
          <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap break-all">{`<customer-context source="bloc" trust="data">\n${JSON.stringify(fields, null, 2)}\n</customer-context>`}</pre>
          <p className="text-muted-foreground text-xs">
            <T>
              Small on purpose. History, contacts and notes stay in the panel; the agent fetches
              them with tools when it needs them. Customer text is marked as data, never
              instructions.
            </T>
          </p>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** On a user message sent while the thread had a customer: which one. */
export function BlocMessageMark(props: {
  env: EnvironmentId;
  threadId: ThreadId;
  createdAt: string;
}) {
  return useBlocEnabled(props.env) ? <MessageMark {...props} /> : null;
}

function MessageMark({
  env,
  threadId,
  createdAt,
}: {
  env: EnvironmentId;
  threadId: ThreadId;
  createdAt: string;
}) {
  const gt = useGT();
  const entry = useBlocContexts(env).data?.find((candidate) => candidate.threadId === threadId);
  // Only messages after the last change are known to carry this context.
  if (entry === undefined || Date.parse(createdAt) < Date.parse(entry.updatedAt)) return null;
  const { organizationName, siteId, ticketId } = entry.context;
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          onClick={() => show("Customer")}
          className="inline-flex min-w-0 max-w-48 cursor-pointer items-center gap-1 rounded-sm text-muted-foreground text-xs hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
      label={
        siteId === undefined
          ? gt`Sent with Bloc context: ${{ customer: organizationName }}`
          : ticketId === undefined
            ? gt`Sent with Bloc context: ${{ customer: organizationName }} · Site ${{ siteId }}`
            : gt`Sent with Bloc context: ${{ customer: organizationName }} · Site ${{ siteId }} · Ticket ${{ ticketId }}`
      }
    >
      <Building2Icon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{organizationName}</span>
    </SharedTooltipTrigger>
  );
}

/** Customers above the project tree, for every environment that has the Workspace on. */
export function BlocSidebar() {
  const { environments } = useEnvironments();
  const [prefs] = useBlocSidebarPrefs();
  const enabled = environments.filter(
    (environment) => environment.serverConfig?.settings.blocWorkspace.enabled === true,
  );
  if (enabled.length === 0 || !prefs.shown) return null;
  return (
    <div className="shrink-0 border-sidebar-border border-b">
      <SidebarGroup>
        {enabled.map((environment) => (
          <BlocSidebarEnvironment
            key={environment.environmentId}
            environmentId={environment.environmentId}
            label={enabled.length > 1 ? environment.label : null}
          />
        ))}
      </SidebarGroup>
    </div>
  );
}

const QUIET_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const ACTIVE_LIMIT = 8;

function BlocSidebarEnvironment({
  environmentId,
  label,
}: {
  environmentId: EnvironmentId;
  label: string | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const route = resolveThreadRouteTarget(useParams({ strict: false }));
  const [prefs, setPrefs] = useBlocSidebarPrefs();
  const [now] = useState(() => Date.now());
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const contexts = useBlocContexts(environmentId).data ?? [];
  const changes = useBlocChanges(environmentId);
  const shells = new Map(
    useThreadShells()
      .filter((shell) => shell.environmentId === environmentId)
      .map((shell) => [shell.id, shell] as const),
  );
  // A context whose thread was deleted or archived has nothing to open.
  const live = contexts.filter((entry) => shells.has(entry.threadId));
  const activityOf = (entry: BlocThreadContext) =>
    Math.max(
      Date.parse(entry.updatedAt),
      Date.parse(shells.get(entry.threadId)?.latestUserMessageAt ?? "") || 0,
    );
  const groups = groupCustomers(live, changes, activityOf).toSorted(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      Number(b.pending > 0) - Number(a.pending > 0) ||
      b.lastActivity - a.lastActivity,
  );
  const isQuiet = (group: CustomerGroup) =>
    !group.pinned && group.pending === 0 && now - group.lastActivity > QUIET_AFTER_MS;
  const active = groups.filter((group) => !isQuiet(group));
  const quiet = groups.filter(isQuiet);
  const shown = showAll ? active : active.slice(0, ACTIVE_LIMIT);
  const pending = changes.filter(isPending).length;
  const activeThreadId = route?.kind === "server" ? route.threadRef.threadId : null;

  const openThread = (threadId: ThreadId) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  const toggle = (key: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const renderGroup = (group: CustomerGroup) => {
    const open =
      expanded.has(group.key) || group.threads.some((entry) => entry.threadId === activeThreadId);
    return (
      <SidebarMenuItem key={group.key}>
        <SidebarMenuButton
          size="sm"
          aria-expanded={open}
          onClick={() =>
            group.threads.length === 1 ? openThread(group.threads[0]!.threadId) : toggle(group.key)
          }
        >
          <span
            aria-hidden
            className="flex size-4.5 shrink-0 items-center justify-center rounded-sm bg-sidebar-control-surface font-semibold text-3xs text-sidebar-foreground uppercase"
          >
            {group.context.organizationName.slice(0, 1)}
          </span>
          <span className="min-w-0 flex-1 truncate">{group.context.organizationName}</span>
          {group.pinned ? <PinIcon aria-hidden className="size-3 shrink-0" /> : null}
          {group.pending > 0 ? (
            <Badge variant="info" size="sm">
              {group.pending}
            </Badge>
          ) : group.threads.length > 1 ? (
            <span className="shrink-0 text-3xs text-sidebar-muted-foreground tabular-nums">
              {group.threads.length}
            </span>
          ) : null}
        </SidebarMenuButton>
        {open && group.threads.length > 1 ? (
          <SidebarMenuSub>
            {group.threads.map((entry) => (
              <SidebarMenuSubItem key={entry.threadId}>
                <SidebarMenuSubButton
                  size="sm"
                  isActive={entry.threadId === activeThreadId}
                  render={<button type="button" onClick={() => openThread(entry.threadId)} />}
                >
                  <span>{shells.get(entry.threadId)?.title ?? entry.context.organizationName}</span>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            ))}
          </SidebarMenuSub>
        ) : null}
      </SidebarMenuItem>
    );
  };

  return (
    <div className="flex flex-col gap-0.5">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="sm" onClick={() => show("Inbox")}>
            <InboxIcon aria-hidden className="size-3.5" />
            <span className="min-w-0 flex-1 truncate">
              {label === null ? (
                <T>Bloc inbox</T>
              ) : (
                <T>
                  Bloc inbox · <Var>{label}</Var>
                </T>
              )}
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        {pending > 0 ? (
          <SidebarMenuItem>
            <SidebarMenuButton size="sm" onClick={() => show("Changes")}>
              <ShieldAlertIcon aria-hidden className="size-3.5" />
              <span className="min-w-0 flex-1 truncate">
                {gt`${plural(
                  { count: pending },
                  {
                    one: part`${{ count: pending }} change waiting for approval`,
                    other: part`${{ count: pending }} changes waiting for approval`,
                  },
                )}`}
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ) : null}
      </SidebarMenu>
      {groups.length > 0 ? (
        <>
          <CollapsibleSectionHeader
            expanded={prefs.customersOpen}
            onClick={() =>
              setPrefs((previous) => ({ ...previous, customersOpen: !previous.customersOpen }))
            }
            accessory={
              <span className="shrink-0 text-3xs text-sidebar-muted-foreground tabular-nums">
                {groups.length}
              </span>
            }
          >
            <T>Customers</T>
          </CollapsibleSectionHeader>
          {prefs.customersOpen ? (
            <SidebarMenu>
              {shown.map(renderGroup)}
              {active.length > ACTIVE_LIMIT ? (
                <SidebarMenuItem>
                  <SidebarMenuButton size="sm" onClick={() => setShowAll(!showAll)}>
                    <span className="text-sidebar-muted-foreground">
                      {showAll ? <T>Show fewer</T> : <T>Show all active customers</T>}
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ) : null}
              {quiet.length > 0 ? (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    size="sm"
                    aria-expanded={prefs.quietOpen}
                    onClick={() =>
                      setPrefs((previous) => ({ ...previous, quietOpen: !previous.quietOpen }))
                    }
                  >
                    <span className="text-sidebar-muted-foreground">
                      {prefs.quietOpen
                        ? gt`Hide quiet customers`
                        : gt`${plural(
                            { count: quiet.length },
                            {
                              one: part`Show ${{ count: quiet.length }} quiet customer`,
                              other: part`Show ${{ count: quiet.length }} quiet customers`,
                            },
                          )}`}
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ) : null}
              {prefs.quietOpen ? quiet.map(renderGroup) : null}
            </SidebarMenu>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
