import type {
  BlocArea,
  BlocServerStatus,
  BlocWorkspaceSettings,
  BlocWorkspaceSettingsPatch,
  EnvironmentId,
  ServerSettings,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatShortTimestamp } from "../../timestampFormat";
import { useBlocActions, useBlocCapabilities } from "../bloc/api";
import { useBlocSidebarPrefs } from "../bloc/Controls";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const AREAS: ReadonlyArray<{ area: BlocArea; title: Msg | string; description: Msg | string }> = [
  {
    area: "support",
    title: msg("Tickets and inbox"),
    description: msg("Reads the support queue and tickets, and holds replies for approval."),
  },
  {
    area: "helpCenter",
    title: msg("Help center"),
    description: msg("Help articles and categories."),
  },
  {
    area: "customers",
    title: msg("Customers"),
    description: msg("Customer cards and customer context."),
  },
  {
    area: "website",
    title: msg("Website"),
    description: msg("Pages and menus on customer sites."),
  },
  { area: "members", title: msg("Members"), description: msg("Members, groups and fees.") },
  {
    area: "feedback",
    title: msg("Developer cases"),
    description: msg("Feedback reports sent on to developers."),
  },
];

const REFRESH_OPTIONS = [0, 30, 60, 120, 300] as const;
const HISTORY_OPTIONS = [7, 30, 90] as const;
const NONE = "__none__";

/**
 * Settings → Tools → Bloc Workspace. Everything here except the sidebar grouping is stored on the
 * environment's server, which enforces it; the page only edits it.
 */
export function BlocSettingsSection({
  environmentId,
  settings,
  editable,
  disabledReason,
}: {
  environmentId: EnvironmentId;
  settings: ServerSettings | null;
  editable: boolean;
  disabledReason: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [prefs, setPrefs] = useBlocSidebarPrefs();
  const bloc = settings?.blocWorkspace ?? null;
  const save = async (patch: typeof BlocWorkspaceSettingsPatch.Type) => {
    const result = await update({ environmentId, input: { patch: { blocWorkspace: patch } } });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Bloc setting not saved`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    }
  };
  const disabled = !editable || bloc === null;
  return (
    <SettingsSection
      id="bloc"
      title={gt`Bloc Workspace`}
      description={gt`Support inbox, customer context and change previews for Bloc's MCP servers.`}
    >
      <SettingsRow
        serverScoped
        settingKeys={["blocWorkspace"]}
        title={gt`Enable Bloc Workspace`}
        description={
          disabledReason ??
          gt`Adds the Bloc button to the chat toolbar and customers to the sidebar.`
        }
        control={
          <Switch
            checked={bloc?.enabled === true}
            disabled={disabled}
            onCheckedChange={(checked) => void save({ enabled: Boolean(checked) })}
            aria-label={gt`Enable Bloc Workspace`}
          />
        }
      />
      {bloc?.enabled === true ? (
        <BlocEnabledRows
          environmentId={environmentId}
          bloc={bloc}
          servers={Object.keys(settings?.mcpServers ?? {}).toSorted()}
          disabled={disabled}
          save={save}
          sidebarShown={prefs.shown}
          onSidebarShownChange={(shown) => setPrefs((previous) => ({ ...previous, shown }))}
        />
      ) : null}
    </SettingsSection>
  );
}

function BlocEnabledRows({
  environmentId,
  bloc,
  servers,
  disabled,
  save,
  sidebarShown,
  onSidebarShownChange,
}: {
  environmentId: EnvironmentId;
  bloc: BlocWorkspaceSettings;
  servers: ReadonlyArray<string>;
  disabled: boolean;
  save: (patch: typeof BlocWorkspaceSettingsPatch.Type) => Promise<void>;
  sidebarShown: boolean;
  onSidebarShownChange: (shown: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const capabilities = useBlocCapabilities(environmentId);
  const actions = useBlocActions(environmentId);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [senderDraft, setSenderDraft] = useState<string | null>(null);
  const statusOf = (name: string | undefined) =>
    name === undefined
      ? undefined
      : capabilities.data?.servers.find((server) => server.name === name);
  const mapped = [
    ...new Set(
      Object.values(bloc.areas).filter((name): name is string => typeof name === "string"),
    ),
  ].toSorted();
  const test = async () => {
    setTesting(true);
    setTestError(null);
    await actions.refreshCapabilities().catch((error: unknown) => {
      setTestError(error instanceof Error ? error.message : String(error));
    });
    setTesting(false);
  };
  const senderValue =
    senderDraft ?? (bloc.senderAgentId === null ? "" : String(bloc.senderAgentId));
  const commitSender = () => {
    if (senderDraft === null) return;
    const trimmed = senderDraft.trim();
    setSenderDraft(null);
    if (trimmed === "") return void save({ senderAgentId: null });
    if (!/^\d+$/.test(trimmed)) {
      toastManager.add({ type: "warning", title: gt`An agent ID is a whole number.` });
      return;
    }
    void save({ senderAgentId: Number(trimmed) });
  };

  return (
    <>
      <SettingsRow
        title={gt`Connection`}
        description={
          testError ??
          capabilities.error ??
          (capabilities.data
            ? capabilities.data.servers.some((server) => server.agentWritesHeld)
              ? gt`Checked ${{ time: formatShortTimestamp(capabilities.data.checkedAt, timestampFormat) }}. Agents reach guarded servers through T3's MCP gateway.`
              : gt`Checked ${{ time: formatShortTimestamp(capabilities.data.checkedAt, timestampFormat) }}. No server is guarded, so T3 cannot hold agents' own writes.`
            : gt`Checking the servers…`)
        }
        control={
          <Button size="sm" variant="outline" disabled={testing} onClick={() => void test()}>
            {testing ? <Spinner /> : <RefreshCwIcon />}
            <T>Test connection</T>
          </Button>
        }
      />
      {servers.length === 0 ? (
        <SettingsRow
          title={gt`No MCP servers in T3 yet`}
          description={gt`The Workspace uses T3's own MCP servers. Add the Bloc servers under MCP servers below, or add the ones your agents already use, then choose them here.`}
        />
      ) : null}
      {AREAS.map(({ area, title, description }) => {
        const current = bloc.areas[area];
        const status = statusOf(current);
        return (
          <SettingsRow
            key={area}
            title={m(title)}
            description={m(description)}
            status={current === undefined ? null : <ServerStatusBadge status={status} />}
            control={
              <Select
                value={current ?? NONE}
                disabled={disabled}
                onValueChange={(value) => {
                  if (value === null) return;
                  const areas: Partial<Record<BlocArea, string>> = { ...bloc.areas };
                  if (value === NONE) delete areas[area];
                  else areas[area] = value;
                  void save({ areas });
                }}
              >
                <SelectTrigger size="sm" className="min-w-44" aria-label={m(title)}>
                  <SelectValue>
                    {current === undefined ? <T>Not used</T> : <Var>{current}</Var>}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={NONE}>
                    <T>Not used</T>
                  </SelectItem>
                  {[...new Set([...servers, ...(current === undefined ? [] : [current])])].map(
                    (name) => (
                      <SelectItem key={name} value={name}>
                        {name}
                      </SelectItem>
                    ),
                  )}
                </SelectPopup>
              </Select>
            }
          />
        );
      })}
      <SettingsRow
        title={gt`Reply as agent`}
        description={gt`The help-center agent ID replies are sent as. Look it up with list_agents; T3 never guesses it, and replies stay disabled until it is set.`}
        control={
          <Input
            nativeInput
            size="sm"
            inputMode="numeric"
            className="w-28"
            disabled={disabled}
            value={senderValue}
            placeholder={gt`Agent ID`}
            aria-label={gt`Reply as agent`}
            onChange={(event) => setSenderDraft(event.target.value)}
            onBlur={commitSender}
            onKeyDown={(event) => {
              if (event.key === "Enter") commitSender();
            }}
          />
        }
      />

      <SettingsRow
        title={gt`Change preview`}
        description={gt`Writes to a guarded server wait for your approval in the chat. T3 can hold an agent's write only when the agent reaches the server through T3's MCP gateway; a server that is also in the agent's own config (such as ~/.claude.json or ~/.codex/config.toml) bypasses T3, so turn that copy off.`}
      >
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
          <Link to="/settings/labs" className="underline underline-offset-2 hover:text-foreground">
            <T>MCP gateway in Labs</T>
          </Link>
        </div>
      </SettingsRow>
      {mapped.map((name) => {
        const status = statusOf(name);
        const guarded = bloc.guardedServers.includes(name);
        return (
          <SettingsRow
            key={name}
            title={name}
            description={enforcementText(gt, guarded, status)}
            control={
              <Switch
                checked={guarded}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  void save({
                    guardedServers: checked
                      ? [...bloc.guardedServers, name]
                      : bloc.guardedServers.filter((server) => server !== name),
                  })
                }
                aria-label={gt`Hold writes to ${{ server: name }} for approval`}
              />
            }
          />
        );
      })}

      <SettingsRow
        title={gt`Lock customer by default`}
        description={gt`New customer contexts start locked: calls that name another customer stop before they run.`}
        control={
          <Switch
            checked={bloc.defaultLock}
            disabled={disabled}
            onCheckedChange={(checked) => void save({ defaultLock: Boolean(checked) })}
            aria-label={gt`Lock customer by default`}
          />
        }
      />
      <SettingsRow
        title={gt`Refresh inbox`}
        description={gt`Only while the panel is open.`}
        control={
          <Select
            value={String(bloc.autoRefreshSeconds)}
            disabled={disabled}
            onValueChange={(value) => {
              if (value !== null) void save({ autoRefreshSeconds: Number(value) });
            }}
          >
            <SelectTrigger size="sm" className="min-w-36" aria-label={gt`Refresh inbox`}>
              <SelectValue>{refreshLabel(gt, bloc.autoRefreshSeconds)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {REFRESH_OPTIONS.map((seconds) => (
                <SelectItem key={seconds} value={String(seconds)}>
                  {refreshLabel(gt, seconds)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        devicePreference
        title={gt`Customers in the sidebar`}
        description={gt`Lists threads with a Bloc customer above your projects, with changes waiting for approval. Saved on this device.`}
        control={
          <Switch
            checked={sidebarShown}
            onCheckedChange={(checked) => onSidebarShownChange(Boolean(checked))}
            aria-label={gt`Customers in the sidebar`}
          />
        }
      />
      <SettingsRow
        title={gt`Keyboard shortcut`}
        description={gt`None by default: Ctrl+Alt+B already toggles the right panel. Open the Workspace from the toolbar button or the command palette.`}
      />
      <SettingsRow
        title={gt`Keep history`}
        description={gt`How long the server keeps change history and customer contexts. Secrets are masked before they are stored.`}
        control={
          <Select
            value={String(bloc.historyDays)}
            disabled={disabled}
            onValueChange={(value) => {
              if (value !== null) void save({ historyDays: Number(value) });
            }}
          >
            <SelectTrigger size="sm" className="min-w-28" aria-label={gt`Keep history`}>
              <SelectValue>{daysLabel(gt, bloc.historyDays)}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {HISTORY_OPTIONS.map((days) => (
                <SelectItem key={days} value={String(days)}>
                  {daysLabel(gt, days)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </>
  );
}

type Gt = ReturnType<typeof useGT>;

function refreshLabel(gt: Gt, seconds: number) {
  return seconds === 0 ? gt`Manually` : gt`Every ${{ seconds }} seconds`;
}

function daysLabel(gt: Gt, days: number) {
  return gt`${{ days }} days`;
}

function enforcementText(gt: Gt, guarded: boolean, status: BlocServerStatus | undefined) {
  if (!guarded)
    return gt`Workspace actions require approval. Independent agent writes are not held on this server.`;
  if (status === undefined) return gt`Guarded. Test the connection to see what T3 can hold.`;
  return status.agentWritesHeld
    ? gt`Guarded. Workspace writes and agents' writes through the gateway wait for approval.`
    : gt`Guarded for Workspace writes. Agents' own writes are only observed: route them through the MCP gateway to hold them.`;
}

function ServerStatusBadge({ status }: { status: BlocServerStatus | undefined }) {
  const gt = useGT();
  if (status === undefined) return null;
  switch (status.status) {
    case "ready":
      return (
        <Badge variant="success">
          {gt`Ready · ${plural(
            { count: status.tools.length },
            {
              one: part`${{ count: status.tools.length }} tool`,
              other: part`${{ count: status.tools.length }} tools`,
            },
          )}`}
        </Badge>
      );
    case "sign-in-required":
      return <Badge variant="warning">{gt`Sign-in required`}</Badge>;
    case "local-only":
      return <Badge variant="warning">{gt`Local only`}</Badge>;
    case "unreachable":
      return <Badge variant="error">{gt`Unreachable`}</Badge>;
  }
}
