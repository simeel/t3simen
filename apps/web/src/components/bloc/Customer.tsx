import type { BlocCustomerContext } from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import { BotIcon, LockIcon, PinIcon, SearchIcon, UnlinkIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import type { AgentAnswer } from "./agent";
import { field, isRow, rows, ticket, type Row, type SupportTools } from "./data";
import { MenuTree, MenuTreeDiff } from "./MenuTreeDiff";
import { Hint, SectionTitle, Stamp } from "./parts";

type Form = {
  organizationName: string;
  siteId: string;
  domain: string;
  orgNumber: string;
  contactEmail: string;
  notes: string;
};

const formOf = (context: BlocCustomerContext): Form => ({
  organizationName: context.organizationName,
  siteId: context.siteId === undefined ? "" : String(context.siteId),
  domain: context.domain ?? "",
  orgNumber: context.orgNumber ?? "",
  contactEmail: context.contactEmail ?? "",
  notes: context.notes ?? "",
});

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

function primitives(row: Row): Array<[string, string]> {
  return Object.entries(row)
    .filter(([, value]) => ["string", "number", "boolean"].includes(typeof value))
    .slice(0, 10)
    .map(([key, value]) => [key, String(value)]);
}

export type MenuRequest = { siteId: number; items: unknown; instruction: string };

export function CustomerTab({
  context,
  ticketAvailable,
  tools,
  website,
  customers,
  menuAnswer,
  agentBusy,
  onAttachTicket,
  onSave,
  onLinkCard,
  readSupport,
  readWebsite,
  readCustomers,
  onOpenTicket,
  onAskMenu,
  onProposeMenu,
}: {
  context: BlocCustomerContext | null;
  ticketAvailable: boolean;
  tools: SupportTools | null;
  website: { list: boolean; update: boolean };
  customers: { search: boolean; card: boolean };
  menuAnswer: AgentAnswer | undefined;
  agentBusy: boolean;
  onAttachTicket: () => void;
  onSave: (context: BlocCustomerContext | null) => Promise<void>;
  /** Saves a context built from a Salgsadmin card and files the thread under that customer. */
  onLinkCard: (context: BlocCustomerContext, leadId: number) => Promise<void>;
  readSupport: (tool: string, args: Row) => Promise<unknown>;
  readWebsite: (tool: string, args: Row) => Promise<unknown>;
  readCustomers: (tool: string, args: Row) => Promise<unknown>;
  onOpenTicket: (row: Row) => void;
  onAskMenu: (request: MenuRequest) => void;
  onProposeMenu: (siteId: number, items: unknown) => Promise<void>;
}) {
  const gt = useGT();
  const [form, setForm] = useState<Form | null>(context ? formOf(context) : null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [related, setRelated] = useState<Row[] | null>(null);
  const [card, setCard] = useState<Row | null>(null);
  const [menu, setMenu] = useState<{ items: unknown; json: string } | null>(null);
  const [instruction, setInstruction] = useState("");

  async function run(key: string, work: () => Promise<void>) {
    setBusy(key);
    setError("");
    await work().catch((cause: unknown) => setError(message(cause)));
    setBusy("");
  }

  if (!context || !form) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyTitle>
            <T>No customer on this thread</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              Find the customer's card or use an open ticket, so the agent knows who it works for
              and T3 can stop writes to anyone else.
            </T>
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          {ticketAvailable && (
            <Button size="sm" onClick={onAttachTicket}>
              <T>Use the open ticket's customer</T>
            </Button>
          )}
          {customers.search && (
            <CustomerCardSearch
              context={null}
              canReadCard={customers.card}
              readCustomers={readCustomers}
              onLink={onLinkCard}
            />
          )}
        </EmptyContent>
      </Empty>
    );
  }

  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(context));
  const siteId = context.siteId;
  const set = (key: keyof Form) => (event: { target: { value: string } }) =>
    setForm({ ...form, [key]: event.target.value });

  const saveForm = () =>
    run("save", async () => {
      const name = form.organizationName.trim();
      if (!name) throw new Error(gt`The customer needs a name.`);
      const site = Number(form.siteId);
      const typed = (value: string) => (value.trim() ? value.trim() : undefined);
      const {
        siteId: _site,
        domain: _d,
        orgNumber: _o,
        contactEmail: _c,
        notes: _n,
        verifiedAt: _v,
        ...rest
      } = context;
      const identityChanged =
        name !== context.organizationName ||
        form.siteId !== formOf(context).siteId ||
        form.domain !== formOf(context).domain ||
        form.orgNumber !== formOf(context).orgNumber ||
        form.contactEmail !== formOf(context).contactEmail;
      const next: BlocCustomerContext = {
        ...rest,
        organizationName: name,
        source: identityChanged ? "manual" : context.source,
        ...(Number.isInteger(site) && site > 0 ? { siteId: site } : {}),
        ...(typed(form.domain) ? { domain: typed(form.domain) ?? "" } : {}),
        ...(typed(form.orgNumber) ? { orgNumber: typed(form.orgNumber) ?? "" } : {}),
        ...(typed(form.contactEmail) ? { contactEmail: typed(form.contactEmail) ?? "" } : {}),
        ...(form.notes.trim() ? { notes: form.notes } : {}),
        ...(!identityChanged && context.verifiedAt ? { verifiedAt: context.verifiedAt } : {}),
      };
      await onSave(next);
    });

  const fieldInput = (key: keyof Form, label: string, type = "text") => (
    <div className="flex flex-col gap-1">
      <Label htmlFor={`bloc-${key}`}>{label}</Label>
      <Input id={`bloc-${key}`} size="sm" type={type} value={form[key]} onChange={set(key)} />
    </div>
  );

  return (
    <div className="flex flex-col gap-4 p-3">
      <header className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate font-semibold text-base">
            {context.organizationName}
          </h2>
          {context.source === "mcp" ? (
            <Badge variant="success">
              <T>From Bloc</T>
            </Badge>
          ) : (
            <Badge variant="warning">
              <T>Typed by hand</T>
            </Badge>
          )}
        </div>
        <p className="text-muted-foreground text-xs">
          {context.source === "mcp" ? (
            <T>These values came from a Bloc tool.</T>
          ) : (
            <T>Typed values are not verified. Writes they point to need an extra confirmation.</T>
          )}{" "}
          {context.verifiedAt && <Stamp at={context.verifiedAt} />}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={context.locked}
              disabled={busy !== ""}
              onCheckedChange={(locked) => void run("lock", () => onSave({ ...context, locked }))}
            />
            <LockIcon className="size-3.5 text-muted-foreground" />
            {context.locked ? <T>Locked to this customer</T> : <T>Not locked</T>}
          </label>
          <span className="flex-1" />
          <Hint label={context.pinned ? gt`Unpin` : gt`Pin to the top of the sidebar`}>
            <Button
              size="icon-sm"
              variant={context.pinned ? "secondary" : "ghost"}
              aria-label={context.pinned ? gt`Unpin` : gt`Pin`}
              disabled={busy !== ""}
              onClick={() => void run("pin", () => onSave({ ...context, pinned: !context.pinned }))}
            >
              <PinIcon />
            </Button>
          </Hint>
          <Button
            size="sm"
            variant="ghost-destructive"
            disabled={busy !== ""}
            onClick={() => void run("detach", () => onSave(null))}
          >
            <UnlinkIcon />
            <T>Detach</T>
          </Button>
        </div>
        {!context.locked && (
          <Alert variant="warning" size="compact">
            <AlertDescription>
              <T>Writes to other customers are not stopped while the thread is unlocked.</T>
            </AlertDescription>
          </Alert>
        )}
      </header>

      {error && (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <section className="flex flex-col gap-2">
        <SectionTitle>
          <T>Details</T>
        </SectionTitle>
        <div className="grid grid-cols-2 gap-2">
          {fieldInput("organizationName", gt`Customer`)}
          {fieldInput("siteId", gt`Site ID`, "number")}
          {fieldInput("domain", gt`Website`)}
          {fieldInput("orgNumber", gt`Org. number`)}
        </div>
        {fieldInput("contactEmail", gt`Contact email`, "email")}
        {context.ticketId && (
          <p className="text-muted-foreground text-xs">
            <T>
              Ticket <Var>{`#${context.ticketId}`}</Var> · <Var>{context.ticketSubject ?? ""}</Var>
            </T>
          </p>
        )}
        <div className="flex flex-col gap-1">
          <Label htmlFor="bloc-notes">
            <T>Notes for the agent</T>
          </Label>
          <Textarea id="bloc-notes" size="sm" rows={2} value={form.notes} onChange={set("notes")} />
        </div>
        {dirty && (
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setForm(formOf(context))}>
              <T>Undo</T>
            </Button>
            <Button size="sm" disabled={busy === "save"} onClick={() => void saveForm()}>
              <T>Save</T>
            </Button>
          </div>
        )}
      </section>

      {tools?.byEmail && context.contactEmail && (
        <section className="flex flex-col gap-1.5">
          <SectionTitle
            action={
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy === "related"}
                onClick={() =>
                  void run("related", async () => {
                    const data = await readSupport(
                      tools.byEmail ?? "",
                      tools.emailArgs(context.contactEmail ?? ""),
                    );
                    setRelated(rows(data, "tickets", "items", "results"));
                  })
                }
              >
                {related ? gt`Refresh` : gt`Load`}
              </Button>
            }
          >
            <T>Tickets from this contact</T>
          </SectionTitle>
          {related?.length === 0 && (
            <p className="text-muted-foreground text-xs">
              <T>No tickets.</T>
            </p>
          )}
          {related?.map((item) => (
            <Button
              key={ticket.id(item)}
              size="xs"
              variant="ghost"
              className="justify-start"
              onClick={() => onOpenTicket(item)}
            >
              <span className="font-mono text-muted-foreground">#{ticket.id(item)}</span>
              <span className="truncate">{ticket.subject(item)}</span>
              <span className="flex-1" />
              <span className="text-muted-foreground">{ticket.status(item)}</span>
            </Button>
          ))}
        </section>
      )}

      {customers.search && (
        <section className="flex flex-col gap-1.5">
          <SectionTitle>
            <T>Customer card</T>
          </SectionTitle>
          {context.customerCardId ? (
            <div className="flex items-center gap-2 text-sm">
              <span className="font-mono text-xs">#{context.customerCardId}</span>
              <span className="flex-1" />
              {customers.card && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy === "card"}
                  onClick={() =>
                    void run("card", async () => {
                      const data = await readCustomers("get_customer_card", {
                        leadId: Number(context.customerCardId),
                      });
                      setCard(isRow(data) ? (isRow(data.card) ? data.card : data) : null);
                    })
                  }
                >
                  <T>Show</T>
                </Button>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">
              <T>Not linked to a customer card.</T>
            </p>
          )}
          {card && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border p-2 text-xs">
              {primitives(card).map(([key, value]) => (
                <div key={key} className="contents">
                  <dt className="font-mono text-muted-foreground">{key}</dt>
                  <dd className="min-w-0 truncate">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          <CustomerCardSearch
            context={context}
            canReadCard={customers.card}
            readCustomers={readCustomers}
            onLink={onLinkCard}
          />
        </section>
      )}

      {website.list && (
        <section className="flex flex-col gap-2">
          <SectionTitle
            action={
              <Hint label={siteId ? "" : gt`Add the site ID first`}>
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={!siteId || busy === "menu"}
                  onClick={() =>
                    void run("menu", async () => {
                      const data = await readWebsite("list_website_menu_items", { siteId });
                      setMenu({
                        items: data,
                        json: JSON.stringify(rows(data, "items", "menuItems", "menu"), null, 2),
                      });
                    })
                  }
                >
                  {busy === "menu" ? (
                    <Spinner className="size-3.5" />
                  ) : menu ? (
                    gt`Reload`
                  ) : (
                    gt`Load`
                  )}
                </Button>
              </Hint>
            }
          >
            <T>Website menu</T>
          </SectionTitle>
          {context.source === "manual" && siteId !== undefined && (
            <Alert variant="warning" size="compact">
              <AlertDescription>
                <T>The site ID was typed by hand. Check that the site belongs to this customer.</T>
              </AlertDescription>
            </Alert>
          )}
          {menu && (
            <>
              <MenuTree items={menu.items} />
              {website.update && siteId !== undefined && (
                <>
                  <div className="flex gap-2">
                    <Input
                      size="sm"
                      className="flex-1"
                      aria-label={gt`What should change in the menu`}
                      placeholder={gt`What should change, e.g. move Contact under About`}
                      value={instruction}
                      onChange={(event) => setInstruction(event.target.value)}
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!instruction.trim() || agentBusy}
                      onClick={() => onAskMenu({ siteId, items: menu.items, instruction })}
                    >
                      {agentBusy ? <Spinner className="size-3.5" /> : <BotIcon />}
                      <T>Ask the agent</T>
                    </Button>
                  </div>
                  {menuAnswer && (
                    <div className="flex flex-col gap-2 rounded-xl border p-3">
                      <h4 className="font-medium text-sm">
                        <T>The agent's proposal</T>
                      </h4>
                      <MenuTreeDiff before={menu.items} after={menuAnswer.value} />
                      <Button
                        size="sm"
                        className="self-end"
                        disabled={busy === "propose"}
                        onClick={() =>
                          void run("propose", () => onProposeMenu(siteId, menuAnswer.value))
                        }
                      >
                        <T>Review and apply…</T>
                      </Button>
                    </div>
                  )}
                  <Collapsible>
                    <CollapsibleTrigger className="text-muted-foreground text-xs hover:text-foreground">
                      <T>Edit as JSON</T>
                    </CollapsibleTrigger>
                    <CollapsiblePanel>
                      <div className="mt-1.5 flex flex-col gap-2">
                        <Textarea
                          size="sm"
                          rows={8}
                          aria-label={gt`Menu items as JSON`}
                          value={menu.json}
                          onChange={(event) => setMenu({ ...menu, json: event.target.value })}
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          className="self-end"
                          disabled={busy === "propose"}
                          onClick={() =>
                            void run("propose", async () => {
                              let items: unknown;
                              try {
                                items = JSON.parse(menu.json);
                              } catch {
                                throw new Error(gt`The menu is not valid JSON.`);
                              }
                              if (!Array.isArray(items))
                                throw new Error(gt`The menu must be a list of items.`);
                              await onProposeMenu(siteId, items);
                            })
                          }
                        >
                          <T>Review and apply…</T>
                        </Button>
                      </div>
                    </CollapsiblePanel>
                  </Collapsible>
                </>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

type CardSite = { siteId: number; domain: string };

function cardSites(card: Row): CardSite[] {
  return rows(card, "sites").flatMap((site) => {
    const siteId = Number(field(site, "siteId", "id"));
    return Number.isInteger(siteId) && siteId > 0
      ? [{ siteId, domain: field(site, "domain") }]
      : [];
  });
}

/**
 * Finds a Salgsadmin card and builds the thread's context from it. A site already on the thread
 * must be one of the card's sites: a name match alone never ties a thread to a customer.
 */
export function cardContext(
  card: Row,
  leadId: number,
  current: BlocCustomerContext | null,
  verifiedAt: string,
): { context: BlocCustomerContext } | { conflict: number } {
  const sites = cardSites(card);
  const site =
    current?.siteId === undefined
      ? sites.length === 1
        ? sites[0]
        : undefined
      : sites.find((entry) => entry.siteId === current.siteId);
  if (current?.siteId !== undefined && site === undefined) return { conflict: current.siteId };
  const name = field(card, "name", "customerName") || current?.organizationName || `#${leadId}`;
  const orgNumber = field(card, "orgNumber");
  const {
    siteId: _site,
    domain: _domain,
    orgNumber: _org,
    verifiedAt: _verified,
    ...kept
  } = current ?? { organizationName: name, locked: true, source: "mcp" as const };
  return {
    context: {
      ...kept,
      organizationName: name,
      customerCardId: String(leadId),
      source: "mcp",
      verifiedAt,
      ...(site ? { siteId: site.siteId } : {}),
      ...(site?.domain
        ? { domain: site.domain }
        : current?.domain
          ? { domain: current.domain }
          : {}),
      ...(orgNumber ? { orgNumber } : current?.orgNumber ? { orgNumber: current.orgNumber } : {}),
    },
  };
}

function CustomerCardSearch({
  context,
  canReadCard,
  readCustomers,
  onLink,
}: {
  context: BlocCustomerContext | null;
  canReadCard: boolean;
  readCustomers: (tool: string, args: Row) => Promise<unknown>;
  onLink: (context: BlocCustomerContext, leadId: number) => Promise<void>;
}) {
  const gt = useGT();
  const [query, setQuery] = useState(context?.organizationName ?? "");
  const [hits, setHits] = useState<Row[] | null>(null);
  const [unlinked, setUnlinked] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  async function run(key: string, work: () => Promise<void>) {
    setBusy(key);
    setError("");
    await work().catch((cause: unknown) => setError(message(cause)));
    setBusy("");
  }

  const search = () =>
    run("search", async () => {
      const text = query.trim();
      if (!text) return;
      const data = await readCustomers("search_customers", { query: text });
      setHits(rows(data, "hits", "results", "customers", "leads"));
      setUnlinked(isRow(data) ? rows(data, "unlinkedSites").length : 0);
    });

  const link = (leadId: number, hit: Row) =>
    run(`link:${leadId}`, async () => {
      const data = canReadCard ? await readCustomers("get_customer_card", { leadId }) : hit;
      const card = isRow(data) ? (isRow(data.card) ? data.card : data) : hit;
      const built = cardContext(card, leadId, context, new Date().toISOString());
      if ("conflict" in built) {
        throw new Error(
          gt`This card does not list site #${{ site: built.conflict }}. Pick the card that owns the site, or remove the site ID first.`,
        );
      }
      await onLink(built.context, leadId);
      setHits(null);
    });

  return (
    <div className="flex w-full flex-col gap-1.5 text-left">
      <form
        className="flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        <Input
          size="sm"
          className="min-w-0 flex-1"
          aria-label={gt`Search Salgsadmin`}
          placeholder={gt`Name, org number, domain or ID`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Button
          size="sm"
          variant="outline"
          type="submit"
          disabled={busy === "search" || !query.trim()}
        >
          {busy === "search" ? <Spinner /> : <SearchIcon />}
          <T>Find card</T>
        </Button>
      </form>
      {error && (
        <Alert variant="error">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {hits?.length === 0 && (
        <p className="text-muted-foreground text-xs">
          {unlinked > 0 ? (
            <T>The site has no customer card yet. Link it in Salgsadmin first.</T>
          ) : (
            <T>No customer cards matched.</T>
          )}
        </p>
      )}
      {hits?.map((hit) => {
        const leadId = Number(field(hit, "leadId", "id"));
        if (!Number.isInteger(leadId) || leadId <= 0) return null;
        const linked = String(leadId) === context?.customerCardId;
        return (
          <div key={leadId} className="flex min-w-0 items-center gap-2 text-sm">
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{field(hit, "name", "customerName", "title")}</span>
              <span className="truncate text-muted-foreground text-xs">
                <span className="font-mono">#{leadId}</span>
                {field(hit, "status") ? ` · ${field(hit, "status")}` : ""}
              </span>
            </div>
            <Button
              size="xs"
              variant={linked ? "ghost" : "outline"}
              className="shrink-0"
              disabled={linked || busy !== ""}
              onClick={() => void link(leadId, hit)}
            >
              {busy === `link:${leadId}` ? <Spinner /> : null}
              {linked ? <T>Linked</T> : <T>Link</T>}
            </Button>
          </div>
        );
      })}
    </div>
  );
}
