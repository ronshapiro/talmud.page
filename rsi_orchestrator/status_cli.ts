import {readContextUsageLog} from "../precomputed/rsi_state/context_usage_log";
import {listNeedsHumanRecords, NeedsHumanRecord} from "../precomputed/rsi_state/generation_record";
import {computeContextReport, formatContextReport} from "./context_usage_report";

/**
 * `npx ts-node rsi_orchestrator/status_cli.ts context [--since YYYY-MM-DD] [--task <taskType>]`
 * prints per-model context_fetch usage (see context_usage_report.ts).
 *
 * `npx ts-node rsi_orchestrator/status_cli.ts needs-human [--task <taskType>]`
 * lists comments skipped after exhausting automated retries so a human can address them.
 */

export function formatNeedsHumanReport(records: NeedsHumanRecord[]): string {
  if (records.length === 0) {
    return "No comments currently marked as needing human attention.";
  }
  const lines = [`${records.length} comment(s) marked as needing human attention:`];
  for (const {ref, record} of records) {
    const reason = record.failureReason ? ` — ${record.failureReason}` : "";
    lines.push(`- ${ref} (${record.model}, ${record.generatedAt})${reason}`);
  }
  return lines.join("\n");
}

function flagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

function main(): void {
  const [subcommand, ...args] = process.argv.slice(2);
  if (subcommand === "context") {
    const since = flagValue(args, "--since");
    console.log(formatContextReport(computeContextReport(readContextUsageLog(), {
      since: since ? new Date(since) : undefined,
      taskType: flagValue(args, "--task"),
    })));
    return;
  }
  if (subcommand === "needs-human") {
    const taskType = flagValue(args, "--task") ?? "rashi_tosafot_translation";
    console.log(formatNeedsHumanReport(listNeedsHumanRecords(taskType)));
    return;
  }
  console.error([
    "Usage:",
    "  npx ts-node rsi_orchestrator/status_cli.ts context "
      + "[--since YYYY-MM-DD] [--task <taskType>]",
    "  npx ts-node rsi_orchestrator/status_cli.ts needs-human [--task <taskType>]",
  ].join("\n"));
  process.exitCode = 1;
}

if (require.main === module) {
  main();
}
