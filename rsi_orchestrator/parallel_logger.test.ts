import * as fs from "fs";
import {
  AsyncLock,
  ConversationHealthWarning,
  formatDuration,
  ParallelLogCoordinator,
  resolveParallelConcurrency,
} from "./parallel_logger";

describe("resolveParallelConcurrency", () => {
  test("defaults to 1 when neither concurrency nor parallel is provided", () => {
    expect(resolveParallelConcurrency({})).toBe(1);
  });

  test("rejects bare --parallel without a numeric value", () => {
    expect(() => resolveParallelConcurrency({parallel: true})).toThrow(/--parallel requires a positive integer/);
    expect(() => resolveParallelConcurrency({parallel: false})).toThrow(/--parallel requires a positive integer/);
    expect(() => resolveParallelConcurrency({parallel: ""})).toThrow(/--parallel requires a positive integer/);
    expect(() => resolveParallelConcurrency({concurrency: true})).toThrow(/--concurrency requires a positive integer/);
  });

  test("parses numeric --parallel and --concurrency values", () => {
    expect(resolveParallelConcurrency({parallel: 3})).toBe(3);
    expect(resolveParallelConcurrency({parallel: "6"})).toBe(6);
    expect(resolveParallelConcurrency({concurrency: 5})).toBe(5);
    expect(resolveParallelConcurrency({concurrency: 2, parallel: 4})).toBe(2);
  });

  test("rejects non-positive, NaN, or non-integer concurrency values", () => {
    expect(() => resolveParallelConcurrency({concurrency: 0})).toThrow(/--concurrency/);
    expect(() => resolveParallelConcurrency({concurrency: -2})).toThrow(/--concurrency/);
    expect(() => resolveParallelConcurrency({concurrency: 1.5})).toThrow(/--concurrency/);
    expect(() => resolveParallelConcurrency({concurrency: Number.NaN})).toThrow(/--concurrency/);
    expect(() => resolveParallelConcurrency({parallel: "abc"})).toThrow(/--parallel/);
    expect(() => resolveParallelConcurrency({parallel: 0})).toThrow(/--parallel/);
  });
});

describe("formatDuration", () => {
  test("formats sub-minute, minute, and hour durations clearly", () => {
    expect(formatDuration(0)).toBe("0.0s");
    expect(formatDuration(-500)).toBe("0.0s");
    expect(formatDuration(42_340)).toBe("42.3s");
    expect(formatDuration(135_000)).toBe("2m 15s");
    expect(formatDuration(3_785_000)).toBe("1h 3m 5s");
  });
});

describe("AsyncLock", () => {
  test("serializes overlapping async critical sections without interleaving", async () => {
    const lock = new AsyncLock();
    const events: string[] = [];

    const first = lock.runExclusive(async () => {
      events.push("first:start");
      await new Promise(resolve => setTimeout(resolve, 20));
      events.push("first:end");
      return "one";
    });
    const second = lock.runExclusive(async () => {
      events.push("second:start");
      events.push("second:end");
      return "two";
    });

    const results = await Promise.all([first, second]);
    expect(results).toEqual(["one", "two"]);
    expect(events).toEqual(["first:start", "first:end", "second:start", "second:end"]);
  });

  test("releases the lock when a callback throws", async () => {
    const lock = new AsyncLock();

    await expect(lock.runExclusive(async () => {
      throw new Error("boom");
    })).rejects.toThrow("boom");

    const nextResult = await lock.runExclusive(() => "recovered");
    expect(nextResult).toBe("recovered");
  });
});

describe("ParallelLogCoordinator", () => {
  test("buffers each conversation in its own temp log and flushes atomically on finish", async () => {
    const loggedBlocks: string[] = [];
    const errorBlocks: string[] = [];
    let currentTime = 1_000;

    const coordinator = new ParallelLogCoordinator({
      outputLogger: {
        log: message => loggedBlocks.push(message),
        error: message => errorBlocks.push(message),
      },
      now: () => currentTime,
      enableWatchdogTimer: false,
    });

    const {tempDirectory} = coordinator;
    try {
      const firstConversation = coordinator.startConversation("Rashi on Zevachim 2a:1:1", 1);
      const secondConversation = coordinator.startConversation("Rashi on Zevachim 2a:1:2", 2);

      expect(firstConversation.tempLogPath).not.toBe(secondConversation.tempLogPath);
      expect(fs.existsSync(firstConversation.tempLogPath)).toBe(true);
      expect(fs.existsSync(secondConversation.tempLogPath)).toBe(true);

      firstConversation.logger.log("[Candidate] Rashi on Zevachim 2a:1:1");
      secondConversation.logger.log("[Candidate] Rashi on Zevachim 2a:1:2");
      firstConversation.logger.log("  [generate] running agy...");
      secondConversation.logger.log("  [generate] running agy...");
      secondConversation.logger.log("  [critique] accepted");

      // Nothing posted to main output while conversations are still running
      expect(loggedBlocks).toEqual([]);
      expect(errorBlocks).toEqual([]);

      // Temp files contain each conversation's isolated lines live on disk
      expect(fs.readFileSync(firstConversation.tempLogPath, "utf-8")).toContain(
        "[Candidate] Rashi on Zevachim 2a:1:1",
      );
      expect(fs.readFileSync(firstConversation.tempLogPath, "utf-8")).not.toContain(
        "Zevachim 2a:1:2",
      );

      // Second conversation finishes first
      currentTime += 12_500;
      await secondConversation.finish("saved", {completed: 1, total: 2});

      expect(loggedBlocks).toHaveLength(1);
      expect(loggedBlocks[0]).toContain("Worker 2 | 1/2 | 12.5s | saved");
      expect(loggedBlocks[0]).toContain("[Candidate] Rashi on Zevachim 2a:1:2");
      expect(loggedBlocks[0]).toContain("  [critique] accepted");
      expect(loggedBlocks[0]).not.toContain("Zevachim 2a:1:1");
      expect(fs.existsSync(secondConversation.tempLogPath)).toBe(false);

      // First conversation finishes later with an error
      firstConversation.logger.error("Skipping due to parse failure");
      currentTime += 5_000;
      await firstConversation.finish("error", {completed: 2, total: 2});

      expect(loggedBlocks).toHaveLength(2);
      expect(loggedBlocks[1]).toContain("Worker 1 | 2/2 | 17.5s | error");
      expect(loggedBlocks[1]).toContain("[Candidate] Rashi on Zevachim 2a:1:1");
      expect(loggedBlocks[1]).toContain("[ERROR] Skipping due to parse failure");
      expect(fs.existsSync(firstConversation.tempLogPath)).toBe(false);
    } finally {
      coordinator.dispose();
    }

    expect(fs.existsSync(tempDirectory)).toBe(false);
  });

  test("watchdog warns on inactivity and preserves meaningful last activity across heartbeats", async () => {
    const loggedBlocks: string[] = [];
    const errorBlocks: string[] = [];
    const warnings: ConversationHealthWarning[] = [];
    let currentTime = 0;

    const coordinator = new ParallelLogCoordinator({
      outputLogger: {
        log: message => loggedBlocks.push(message),
        error: message => errorBlocks.push(message),
      },
      watchdog: {
        inactivityThresholdMilliseconds: 60_000,
        longRunningThresholdMilliseconds: 180_000,
        warningRepeatIntervalMilliseconds: 120_000,
      },
      now: () => currentTime,
      enableWatchdogTimer: false,
      onWarning: warning => warnings.push(warning),
    });

    try {
      const conversation = coordinator.startConversation("Tosafot on Zevachim 2a:2:1", 1);
      conversation.logger.log("  [generate] running agy...");

      // Heartbeat without detail at 50s keeps it from being flagged as inactive
      currentTime = 50_000;
      conversation.recordActivity();
      expect(await coordinator.checkConversationsHealth()).toEqual([]);

      // Another 50s (total 100s, idle 50s) — still below both thresholds
      currentTime = 100_000;
      expect(await coordinator.checkConversationsHealth()).toEqual([]);

      // Advance to 120s (idle 70s >= 60s inactivity threshold) -> warns once
      currentTime = 120_000;
      const firstWarnings = await coordinator.checkConversationsHealth();
      expect(firstWarnings).toHaveLength(1);
      expect(firstWarnings[0].reasons).toEqual(["no activity for 1m 10s"]);
      expect(firstWarnings[0].lastActivityDetail).toBe("[generate] running agy...");
      expect(firstWarnings[0].message).toContain(conversation.tempLogPath);
      expect(errorBlocks).toHaveLength(1);

      // Re-checking 30s later with same reason is throttled (within 120s repeat window)
      currentTime = 150_000;
      expect(await coordinator.checkConversationsHealth()).toEqual([]);

      // Advancing to 190s adds a NEW reason (long_running >= 180s) -> warns immediately
      currentTime = 190_000;
      const escalatedWarnings = await coordinator.checkConversationsHealth();
      expect(escalatedWarnings).toHaveLength(1);
      expect(escalatedWarnings[0].reasons).toEqual([
        "no activity for 2m 20s",
        "running for 3m 10s",
      ]);
      expect(warnings).toHaveLength(2);

      // Finishing notes that the conversation was previously flagged
      await conversation.finish("saved", {completed: 1, total: 1});
      expect(loggedBlocks[0]).toContain("previously flagged");
      // Finished conversation is no longer monitored
      currentTime = 500_000;
      expect(await coordinator.checkConversationsHealth()).toEqual([]);
    } finally {
      coordinator.dispose();
    }
  });

  test("watchdog warns on repeated subcommands and excessive tool calls", async () => {
    const errorBlocks: string[] = [];
    const warnings: ConversationHealthWarning[] = [];
    const currentTime = 10_000;

    const coordinator = new ParallelLogCoordinator({
      outputLogger: {
        log: () => {},
        error: message => errorBlocks.push(message),
      },
      watchdog: {
        inactivityThresholdMilliseconds: 600_000,
        longRunningThresholdMilliseconds: 600_000,
        repeatedCommandThreshold: 3,
        excessiveToolCallsThreshold: 5,
      },
      now: () => currentTime,
      enableWatchdogTimer: false,
      onWarning: warning => warnings.push(warning),
    });

    try {
      const conversation = coordinator.startConversation("Rashi on Sukkah 2a:1:1", 3);
      conversation.recordSubcommand('npm run get-refs \'["Sukkah 2a:1"]\'');
      conversation.recordSubcommand('npm run get-refs \'["Sukkah 2a:1"]\'');
      expect(warnings).toHaveLength(0);

      // Third identical subcommand triggers immediate warning
      conversation.recordSubcommand('npm run get-refs \'["Sukkah 2a:1"]\'');
      await new Promise(resolve => setImmediate(resolve));
      expect(warnings).toHaveLength(1);
      expect(warnings[0].reasons[0]).toContain("repeated subcommand 3x");

      // Additional calls hitting excessive tool calls threshold escalate with new reason
      conversation.recordSubcommand('npm run get-neighbors "Sukkah 2a:1"');
      conversation.recordSubcommand('npm run get-neighbors "Sukkah 2a:2"');
      await new Promise(resolve => setImmediate(resolve));
      expect(warnings).toHaveLength(2);
      expect(warnings[1].reasons).toEqual(expect.arrayContaining(["5 tool calls"]));
      expect(errorBlocks).toHaveLength(2);

      await conversation.finish("saved");
    } finally {
      coordinator.dispose();
    }
  });
});
