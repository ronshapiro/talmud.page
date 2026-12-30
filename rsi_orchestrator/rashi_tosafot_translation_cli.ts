import {rashiTosafotTranslationTask} from "./rashi_tosafot_translation";
import {runTaskCli} from "./task_cli";

runTaskCli(rashiTosafotTranslationTask, {
  commandName: "ts-node rsi_orchestrator/rashi_tosafot_translation_cli.ts",
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
