import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createMcpAppEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** Bloc Workspace: servers, tools and settings, read without a provider session. */
    blocCapabilities: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:bloc:capabilities",
      tag: WS_METHODS.blocCapabilities,
      staleTimeMs: 60_000,
    }),
    blocCapabilitiesRefresh: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bloc:capabilities",
      tag: WS_METHODS.blocCapabilities,
    }),
    /** Read-only tool calls; the server refuses anything it does not classify as a read. */
    blocRead: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bloc:read",
      tag: WS_METHODS.blocRead,
    }),
    blocPropose: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bloc:propose",
      tag: WS_METHODS.blocPropose,
    }),
    blocDecide: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bloc:decide",
      tag: WS_METHODS.blocDecide,
    }),
    blocChanges: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bloc:changes",
      tag: WS_METHODS.blocChanges,
    }),
    /** Pending and recent changes, pushed again after every update. */
    blocChangesStream: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:bloc:changes",
      tag: WS_METHODS.blocSubscribeChanges,
    }),
    blocContexts: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:bloc:contexts",
      tag: WS_METHODS.blocContexts,
    }),
    blocSetContext: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bloc:set-context",
      tag: WS_METHODS.blocSetContext,
    }),
    callTool: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-apps:call-tool",
      tag: WS_METHODS.mcpAppsCallTool,
    }),
    toolInfo: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-apps:tool-info",
      tag: WS_METHODS.mcpAppsToolInfo,
    }),
    /** The tool definition an app reads from its host context. */
    toolInfoQuery: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:mcp-apps:tool-info",
      tag: WS_METHODS.mcpAppsToolInfo,
    }),
    readResource: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-apps:read-resource",
      tag: WS_METHODS.mcpAppsReadResource,
    }),
    updateModelContext: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:mcp-apps:update-model-context",
      tag: WS_METHODS.mcpAppsUpdateModelContext,
    }),
  };
}
