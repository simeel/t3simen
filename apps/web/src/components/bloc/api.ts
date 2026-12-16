import type {
  BlocArea,
  BlocCustomerContext,
  BlocDecideInput,
  EnvironmentId,
  McpChange,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";

import { useEnvironmentQuery } from "~/state/query";
import { mcpAppEnvironment } from "~/state/mcpApps";
import { useAtomCommand } from "~/state/use-atom-command";

/**
 * The Workspace's only way to Bloc: every call goes to this environment's server, which reaches
 * the configured MCP servers itself. Nothing here holds a token or decides what may be written.
 */
export type Row = Record<string, unknown>;

/** Throws the server's own explanation, such as a missing tool or a customer lock. */
const unwrap = <A, E>(result: AtomCommandResult<A, E>): A => {
  if (result._tag === "Success") return result.value;
  const error = Cause.squash(result.cause);
  throw error instanceof Error ? error : new Error(String(error));
};

export function useBlocCapabilities(environmentId: EnvironmentId) {
  return useEnvironmentQuery(mcpAppEnvironment.blocCapabilities({ environmentId, input: {} }));
}

/** Pending and recent changes for the environment, live. */
export function useBlocChanges(environmentId: EnvironmentId): ReadonlyArray<McpChange> {
  return (
    useEnvironmentQuery(mcpAppEnvironment.blocChangesStream({ environmentId, input: {} })).data ??
    []
  );
}

export function useBlocContexts(environmentId: EnvironmentId) {
  return useEnvironmentQuery(mcpAppEnvironment.blocContexts({ environmentId, input: {} }));
}

export function useBlocActions(environmentId: EnvironmentId) {
  const read = useAtomCommand(mcpAppEnvironment.blocRead, { reportFailure: false });
  const propose = useAtomCommand(mcpAppEnvironment.blocPropose, { reportFailure: false });
  const decide = useAtomCommand(mcpAppEnvironment.blocDecide, { reportFailure: false });
  const setContext = useAtomCommand(mcpAppEnvironment.blocSetContext, { reportFailure: false });
  const refresh = useAtomCommand(mcpAppEnvironment.blocCapabilitiesRefresh, {
    reportFailure: false,
  });
  return {
    read: async (area: BlocArea, tool: string, args: Row = {}, signal?: AbortSignal) =>
      unwrap(
        await read(
          { environmentId, input: { area, tool, args } },
          signal === undefined ? undefined : { signal },
        ),
      ),
    propose: async (threadId: ThreadId | null, area: BlocArea, tool: string, args: Row) =>
      unwrap(await propose({ environmentId, input: { threadId, area, tool, args } })),
    decide: async (input: BlocDecideInput) => unwrap(await decide({ environmentId, input })),
    setContext: async (threadId: ThreadId, context: BlocCustomerContext | null) =>
      unwrap(await setContext({ environmentId, input: { threadId, context } })),
    refreshCapabilities: async () =>
      unwrap(await refresh({ environmentId, input: { refresh: true } })),
  };
}

/** Whether an area has a server and the tool it needs, for disabling actions with a reason. */
export function toolAvailable(
  capabilities: {
    settings: { areas: Partial<Record<BlocArea, string>> };
    servers: ReadonlyArray<{
      name: string;
      status: string;
      tools: ReadonlyArray<{ name: string }>;
    }>;
  } | null,
  area: BlocArea,
  tool: string,
): boolean {
  const server = capabilities?.settings.areas[area];
  const status = capabilities?.servers.find((entry) => entry.name === server);
  return status?.status === "ready" && status.tools.some((entry) => entry.name === tool);
}
