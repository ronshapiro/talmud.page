import {rashiTosafotModernHebrewTask} from "./rashi_tosafot_modern_hebrew";
import {runTaskCli} from "./task_cli";

runTaskCli(rashiTosafotModernHebrewTask, {
  commandName: "ts-node rsi_orchestrator/rashi_tosafot_modern_hebrew_cli.ts",
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
