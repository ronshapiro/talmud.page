import {BudgetConfig} from "../precomputed/rsi_state/budget";
import {runScheduledTick, ScheduledTickDeps, TASK_RUNNERS, TaskRunner} from "./schedule_runner";

function config(overrides: Partial<BudgetConfig> = {}): BudgetConfig {
  return {
    taskTypes: {
      task_a: {enabled: true, maxCallsPerRun: 5, maxCallsPerDay: 20, priority: 1},
    },
    ...overrides,
  };
}

function deps(overrides: Partial<ScheduledTickDeps> = {}): ScheduledTickDeps {
  return {
    config: config(),
    callsToday: () => 0,
    runners: {task_a: jest.fn(async () => {})},
    ...overrides,
  };
}

test("registers both translation and modern Hebrew tasks automatically", () => {
  expect(typeof TASK_RUNNERS.rashi_tosafot_translation).toBe("function");
  expect(typeof TASK_RUNNERS.rashi_tosafot_modern_hebrew).toBe("function");
});

test("does nothing when globally paused", async () => {
  const runner: TaskRunner = jest.fn(async () => {});
  const summary = await runScheduledTick(deps({
    config: config({pausedUntil: new Date(Date.now() + 60_000).toISOString()}),
    runners: {task_a: runner},
  }));
  expect(runner).not.toHaveBeenCalled();
  expect(summary).toEqual({executedTasks: [], rateLimited: false});
});

test("runs an enabled, under-cap task type", async () => {
  const runner: TaskRunner = jest.fn(async () => {});
  const summary = await runScheduledTick(deps({runners: {task_a: runner}}));
  expect(runner).toHaveBeenCalledWith(5);
  expect(summary).toEqual({executedTasks: ["task_a"], rateLimited: false});
});

test("caps maxCalls at the remaining daily budget, not just maxCallsPerRun", async () => {
  const runner: TaskRunner = jest.fn(async () => {});
  await runScheduledTick(deps({
    callsToday: () => 18,
    runners: {task_a: runner},
  }));
  expect(runner).toHaveBeenCalledWith(2);
});

test("skips a task type that's already at its daily cap", async () => {
  const runner: TaskRunner = jest.fn(async () => {});
  await runScheduledTick(deps({callsToday: () => 20, runners: {task_a: runner}}));
  expect(runner).not.toHaveBeenCalled();
});

test("skips a disabled task type", async () => {
  const runner: TaskRunner = jest.fn(async () => {});
  const disabled = config({
    taskTypes: {task_a: {enabled: false, maxCallsPerRun: 5, maxCallsPerDay: 20, priority: 1}},
  });
  await runScheduledTick(deps({config: disabled, runners: {task_a: runner}}));
  expect(runner).not.toHaveBeenCalled();
});

test("skips a task type with no registered runner, without throwing", async () => {
  const unregistered = config({
    taskTypes: {
      no_runner_task: {enabled: true, maxCallsPerRun: 5, maxCallsPerDay: 20, priority: 1},
    },
  });
  const summary = await runScheduledTick(deps({config: unregistered, runners: {}}));
  expect(summary).toEqual({executedTasks: [], rateLimited: false});
});

test("runs multiple task types in priority order", async () => {
  const order: string[] = [];
  const multi = config({
    taskTypes: {
      low: {enabled: true, maxCallsPerRun: 1, maxCallsPerDay: 1, priority: 5},
      high: {enabled: true, maxCallsPerRun: 1, maxCallsPerDay: 1, priority: 1},
    },
  });
  const summary = await runScheduledTick(deps({
    config: multi,
    runners: {
      low: async () => { order.push("low"); },
      high: async () => { order.push("high"); },
    },
  }));
  expect(order).toEqual(["high", "low"]);
  expect(summary).toEqual({executedTasks: ["high", "low"], rateLimited: false});
});

test("stops the whole scheduled tick immediately when a task hits a rate limit", async () => {
  const secondRunner = jest.fn(async () => {});
  const multi = config({
    taskTypes: {
      first: {enabled: true, maxCallsPerRun: 5, maxCallsPerDay: 10, priority: 1},
      second: {enabled: true, maxCallsPerRun: 5, maxCallsPerDay: 10, priority: 2},
    },
  });
  const summary = await runScheduledTick(deps({
    config: multi,
    runners: {
      first: async () => ({rateLimited: true, candidatesProcessed: 2}),
      second: secondRunner,
    },
  }));
  expect(secondRunner).not.toHaveBeenCalled();
  expect(summary).toEqual({executedTasks: ["first"], rateLimited: true});
});
