import {rashiTosafotTranslationTask} from "./rashi_tosafot_translation";
import {RsiTaskDefinition} from "./rsi_task_types";

export type AnyRsiTaskDefinition = RsiTaskDefinition<any, any>;

const REGISTERED_TASKS: AnyRsiTaskDefinition[] = [
  rashiTosafotTranslationTask,
];

export const TASK_REGISTRY: Record<string, AnyRsiTaskDefinition> = Object.fromEntries(
  REGISTERED_TASKS.map(task => [task.taskType, task]),
);

export function listRegisteredTasks(): AnyRsiTaskDefinition[] {
  return [...REGISTERED_TASKS];
}

export function getRegisteredTask(taskType: string): AnyRsiTaskDefinition | undefined {
  return TASK_REGISTRY[taskType];
}
