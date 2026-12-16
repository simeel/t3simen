import { T, msg, useGT, useMessages } from "gt-react";
import { BotIcon, CopyIcon, LanguagesIcon, SendIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertAction, AlertDescription } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";

import type { AgentAnswer } from "./agent";
import type { SupportTools } from "./data";
import { Hint } from "./parts";
import { saveDraft, useBloc, type Draft } from "./store";

const LANGUAGES = [
  { name: "Norwegian", label: msg("Norwegian") },
  { name: "English", label: msg("English") },
  { name: "Swedish", label: msg("Swedish") },
  { name: "Danish", label: msg("Danish") },
];

export type RewriteRequest = { kind: "reply" | "rewrite"; instruction: string; draft: string };

/** The reply being written for one ticket. Sending only proposes it; nothing runs unapproved. */
export function ReplyComposer({
  draftKey,
  revision,
  tools,
  senderAgentId,
  suggestion,
  agentBusy,
  waiting,
  onAsk,
  onSend,
}: {
  draftKey: string;
  revision: string;
  tools: SupportTools;
  senderAgentId: number | null;
  suggestion: AgentAnswer | undefined;
  agentBusy: boolean;
  /** A reply to this ticket already waits for approval. */
  waiting: boolean;
  onAsk: (request: RewriteRequest) => void;
  onSend: (draft: Draft) => Promise<void>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { drafts, storageFull } = useBloc();
  const draft = drafts[draftKey];
  const text = draft?.text ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const stale = draft !== undefined && text.trim() !== "" && draft.revision !== revision;
  const offer =
    suggestion && suggestion.requestId !== draft?.source && typeof suggestion.value === "string"
      ? suggestion
      : undefined;

  const write = (patch: Partial<Draft>) =>
    saveDraft(draftKey, {
      text: "",
      revision,
      ai: false,
      reviewed: false,
      ...draft,
      ...patch,
      at: Date.now(),
    });

  const reason = !tools.reply
    ? gt`The support server has no reply tool`
    : tools.needsSender && senderAgentId === null
      ? gt`Choose who replies are sent as in Settings`
      : !text.trim()
        ? gt`Write a reply first`
        : stale
          ? gt`Read the new messages first`
          : draft?.ai && !draft.reviewed
            ? gt`Confirm that you checked the AI draft first`
            : waiting
              ? gt`A reply to this ticket is already waiting for approval`
              : "";

  async function send() {
    if (!draft || reason || busy) return;
    setBusy(true);
    setError("");
    await onSend(draft).catch((cause: unknown) =>
      setError(cause instanceof Error ? cause.message : String(cause)),
    );
    setBusy(false);
  }

  const rewrite = (instruction: string) => onAsk({ kind: "rewrite", instruction, draft: text });

  return (
    <footer className="flex shrink-0 flex-col gap-2 border-t bg-background p-3">
      {storageFull && (
        <Alert variant="warning" size="compact">
          <AlertDescription>
            <T>This device's storage is full, so the draft is not saved. Copy it somewhere safe.</T>
          </AlertDescription>
        </Alert>
      )}
      {offer && (
        <Alert variant="info" size="compact">
          <BotIcon />
          <AlertDescription>
            <T>The agent wrote a draft. Using it replaces what is in the box.</T>
          </AlertDescription>
          <AlertAction>
            <Button size="xs" variant="ghost" onClick={() => write({ source: offer.requestId })}>
              <T>Dismiss</T>
            </Button>
            <Button
              size="xs"
              onClick={() =>
                write({
                  text: String(offer.value),
                  ai: true,
                  reviewed: false,
                  revision,
                  source: offer.requestId,
                })
              }
            >
              <T>Use draft</T>
            </Button>
          </AlertAction>
        </Alert>
      )}
      {stale && (
        <Alert variant="warning" size="compact">
          <AlertDescription>
            <T>New messages arrived after you started this reply.</T>
          </AlertDescription>
          <AlertAction>
            <Button size="xs" variant="outline" onClick={() => write({ revision })}>
              <T>I've read them</T>
            </Button>
          </AlertAction>
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-1">
        <Badge variant={draft?.ai ? "info" : "outline"}>
          {draft?.ai ? gt`AI draft, not sent` : gt`Reply, not sent`}
        </Badge>
        {agentBusy && <Spinner className="size-3.5" />}
        <span className="flex-1" />
        {text.trim() ? (
          <>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={agentBusy}
              onClick={() => rewrite("Make it shorter.")}
            >
              {gt({ context: "rewrite the reply" })`Shorter`}
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={agentBusy}
              onClick={() => rewrite("Make it warmer and more personal.")}
            >
              {gt({ context: "rewrite the reply" })`More personal`}
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={agentBusy}
              onClick={() => rewrite("Use simpler words.")}
            >
              {gt({ context: "rewrite the reply" })`Simpler`}
            </Button>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Translate`}
                    disabled={agentBusy}
                  />
                }
              >
                <LanguagesIcon />
              </MenuTrigger>
              <MenuPopup>
                {LANGUAGES.map((language) => (
                  <MenuItem
                    key={language.name}
                    onClick={() => rewrite(`Translate it to ${language.name}.`)}
                  >
                    {m(language.label)}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          </>
        ) : (
          <Button
            size="xs"
            variant="outline"
            disabled={agentBusy}
            onClick={() => onAsk({ kind: "reply", instruction: "Draft a reply.", draft: "" })}
          >
            <BotIcon />
            <T>Draft with the agent</T>
          </Button>
        )}
      </div>

      <Textarea
        aria-label={gt`Reply`}
        placeholder={gt`Write a reply…`}
        rows={4}
        value={text}
        onChange={(event) => write({ text: event.target.value })}
      />

      {draft?.ai && text.trim() && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={draft.reviewed}
            onCheckedChange={(checked) => write({ reviewed: checked })}
          />
          <T>I checked the facts in this draft</T>
        </label>
      )}

      {tools.draftsOnly && (
        <Collapsible>
          <CollapsibleTrigger className="text-muted-foreground text-xs hover:text-foreground">
            <T>Notes for the person who approves (not sent)</T>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <Textarea
              className="mt-1.5"
              size="sm"
              rows={2}
              aria-label={gt`Work notes`}
              placeholder={gt`What you checked, and what they should verify`}
              value={draft?.workNotes ?? ""}
              onChange={(event) => write({ workNotes: event.target.value })}
            />
          </CollapsiblePanel>
        </Collapsible>
      )}

      {error && (
        <Alert variant="error" size="compact">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div className="flex items-center gap-2">
        <span className="truncate text-muted-foreground text-xs">
          {tools.draftsOnly ? (
            <T>Approving saves a draft in the help center.</T>
          ) : (
            <T>Approving emails the customer.</T>
          )}
        </span>
        <span className="flex-1" />
        <Hint label={gt`Copy reply`}>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Copy reply`}
            disabled={!text}
            onClick={() => void navigator.clipboard.writeText(text)}
          >
            <CopyIcon />
          </Button>
        </Hint>
        <Hint label={reason}>
          <Button size="sm" disabled={Boolean(reason) || busy} onClick={() => void send()}>
            {busy ? <Spinner className="size-3.5" /> : <SendIcon />}
            <T>Review and send…</T>
          </Button>
        </Hint>
      </div>
    </footer>
  );
}
