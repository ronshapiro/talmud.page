/* eslint-disable no-console */
import {hideBin} from "yargs/helpers";
import {runTaskCli} from "./task_cli";
import {getRegisteredTask, listRegisteredTasks} from "./task_registry";

/**
 * Universal CLI entrypoint for running any registered RSI task:
 *   npx ts-node rsi_orchestrator/run_task_cli.ts --list-tasks
 *   npx ts-node rsi_orchestrator/run_task_cli.ts <taskType> [<BookName> | all] [flags...]
 */
async function main(): Promise<void> {
  const rawArguments = hideBin(process.argv);
  const firstArgument = rawArguments[0];

  if (!firstArgument || firstArgument === "--list-tasks" || firstArgument === "-h" || firstArgument === "--help") {
    console.log("Available RSI tasks:");
    for (const task of listRegisteredTasks()) {
      console.log(`  - ${task.taskType}: ${task.description}`);
    }
    console.log("\nUsage: npx ts-node rsi_orchestrator/run_task_cli.ts <taskType> [<BookName> | all] [flags...]");
    if (!firstArgument) {
      process.exitCode = 1;
    }
    return;
  }

  const task = getRegisteredTask(firstArgument);
  if (!task) {
    const availableNames = listRegisteredTasks().map(registered => registered.taskType).join(", ");
    console.error(`Unknown task "${firstArgument}". Available tasks: ${availableNames}`);
    process.exitCode = 1;
    return;
  }

  await runTaskCli(task, {
    argv: rawArguments.slice(1),
    commandName: `ts-node rsi_orchestrator/run_task_cli.ts ${task.taskType}`,
  });
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
