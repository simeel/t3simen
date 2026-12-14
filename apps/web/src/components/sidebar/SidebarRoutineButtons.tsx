import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { AuthOrchestrationOperateScope, type ScheduledTask } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { LoaderCircleIcon, PlayIcon } from "lucide-react";
import { memo, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";

export const SidebarRoutineButtons = memo(function SidebarRoutineButtons() {
  const pinnedIds = useClientSettings((settings) => settings.sidebarRoutineTaskIds);
  const environmentId = usePrimaryEnvironmentId();
  const tasksQuery = useEnvironmentQuery(
    environmentId !== null && pinnedIds.length > 0
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
  );
  const canRun = useAtomValue(serverEnvironment.runScheduledTaskNow.permissionAtom(environmentId));
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "sidebar routine run now",
  });
  const navigate = useNavigate();
  const gt = useGT();
  const m = useMessages();
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const tasks = (tasksQuery.data?.tasks ?? []).filter(
    (task) => pinnedIds.includes(task.id) && task.schedule.type !== "webhook",
  );
  if (environmentId === null || tasks.length === 0) return null;

  const run = async (task: ScheduledTask) => {
    if (busyTaskId !== null || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    setBusyTaskId(task.id);
    const result = await runNow({ environmentId, input: { id: task.id } });
    setBusyTaskId(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not run ${{ title: task.title }}`,
          description: thrownErrorMessage(error, m) ?? String(error),
        }),
      );
      return;
    }
    const threadId = result.value.task.threadId;
    if (threadId !== null) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
      });
    } else {
      toastManager.add({ type: "success", title: gt`Started ${{ title: task.title }}` });
    }
  };

  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={gt`Routines`}>
      {tasks.map((task) => (
        <Button
          key={task.id}
          type="button"
          size="xs"
          variant="outline"
          className="max-w-full"
          disabled={!canRun || busyTaskId !== null}
          onClick={() => void run(task)}
        >
          {busyTaskId === task.id ? <LoaderCircleIcon className="animate-spin" /> : <PlayIcon />}
          <span className="truncate">{task.title}</span>
        </Button>
      ))}
    </div>
  );
});
