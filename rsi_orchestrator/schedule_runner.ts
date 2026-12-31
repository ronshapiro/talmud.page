/* eslint-disable no-console */
import {
  BudgetConfig,
  isPaused,
  isTaskRunnable,
  readBudgetConfig,
  runnableTaskTypesByPriority,
} from "../precomputed/rsi_state/budget";
import {readContextUsageLog} from "../precomputed/rsi_state/context_usage_log";
import {getTaskModelConfig} from "../precomputed/rsi_state/model_routing";
import {
  buildManagedPathsForTask,
  commitAndPushPendingCandidates,
  makeRealCommitPendingDeps,
  UpdateApiTestsMode,
} from "./commit_pending";
import {runRegisteredTaskOnce} from "./rsi_task_engine";
import {TaskRunResult} from "./rsi_task_types";
import {getRegisteredTask, listRegisteredTasks} from "./task_registry";

/**
 * `npx ts-node rsi_orchestrator/schedule_runner.ts` — the cron/launchd entrypoint (see README.md's
 * "Scheduling" section for the launchd plist template; not installed by default). Each tick reads
 * budget_config.json, runs one bounded batch per enabled/under-cap/unpaused task type, then stops —
 * deliberately never an open-ended run, so a `pausedUntil` edit takes effect within one tick and a
 * rate-limit hit stops the rest of the tick instead of burning subsequent tasks against the same
 * wall.
 */

export type TaskRunner = (maxCalls: number) => Promise<TaskRunResult | void>;

export const TASK_RUNNERS: Record<string, TaskRunner> = Object.fromEntries(
  listRegisteredTasks().map(task => [
    task.taskType,
    (maxCalls: number) => runRegisteredTaskOnce(task, {limit: maxCalls}),
  ]),
);

export interface ScheduledTickDeps {
  config: BudgetConfig;
  callsToday: (taskType: string) => number;
  runners: Record<string, TaskRunner>;
  now?: Date;
}

export interface ScheduledTickSummary {
  executedTasks: string[];
  rateLimited: boolean;
}

export async function runScheduledTick(deps: ScheduledTickDeps): Promise<ScheduledTickSummary> {
  if (isPaused(deps.config, deps.now)) {
    console.log(`Paused until ${deps.config.pausedUntil ?? ""} — nothing to do this tick.`);
    return {executedTasks: [], rateLimited: false};
  }
  const executedTasks: string[] = [];
  for (const taskType of runnableTaskTypesByPriority(deps.config)) {
    const taskConfig = deps.config.taskTypes[taskType];
    const callsToday = deps.callsToday(taskType);
    if (!isTaskRunnable(deps.config, taskType, callsToday)) continue;
    const runner = deps.runners[taskType];
    if (!runner) {
      console.error(`No runner registered for task type "${taskType}" — skipping.`);
      continue;
    }
    const maxCalls = Math.min(taskConfig.maxCallsPerRun, taskConfig.maxCallsPerDay - callsToday);
    if (maxCalls <= 0) continue;
    console.log(`Running ${taskType}: up to ${maxCalls} call(s) this tick.`);
    executedTasks.push(taskType);
    // Deliberately sequential — avoids contending over the same subscription's rate limits.
    // eslint-disable-next-line no-await-in-loop
    const result = await runner(maxCalls);
    if (result?.rateLimited) {
      console.error(
        `Task "${taskType}" hit a rate limit — stopping the rest of this scheduled tick.`,
      );
      return {executedTasks, rateLimited: true};
    }
  }
  return {executedTasks, rateLimited: false};
}

function callsTodayFromLog(taskType: string): number {
  const today = new Date().toISOString().slice(0, 10);
  // Counts "generate" calls specifically — each candidate attempted costs exactly one, regardless
  // of whether self-critique also ran a "critique" call or a retry, so this is the right proxy for
  // "how many candidates were attempted today" against maxCallsPerDay.
  return readContextUsageLog()
    .filter(entry => entry.taskType === taskType && entry.callKind === "generate"
      && entry.timestamp.slice(0, 10) === today)
    .length;
}

async function main(): Promise<void> {
  const summary = await runScheduledTick({
    config: readBudgetConfig(),
    callsToday: callsTodayFromLog,
    runners: TASK_RUNNERS,
  });

  for (const taskType of summary.executedTasks) {
    const task = getRegisteredTask(taskType);
    if (!task) continue;
    const {backend} = getTaskModelConfig(taskType);
    const managedPaths = buildManagedPathsForTask(
      task.taskType,
      task.managedOutputPaths,
      task.updatesApiRequestHandlerTests !== false,
    );
    const updateApiTestsMode: UpdateApiTestsMode = task.updatesApiRequestHandlerTests === undefined
      ? "if-ai-additions-changed"
      : task.updatesApiRequestHandlerTests;
    // eslint-disable-next-line no-await-in-loop
    await commitAndPushPendingCandidates({
      task: task.taskType,
      backend,
      prBodyDescription: task.prBodyDescription,
      formatPrHighlights: task.formatPrHighlights,
    }, makeRealCommitPendingDeps({
      managedPaths,
      updateApiTestsMode,
    }));
  }
}

if (require.main === module) {
  main().catch(e => {
    console.error(e);
    process.exitCode = 1;
  });
}
