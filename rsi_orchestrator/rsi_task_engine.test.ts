import * as contextUsageLog from "../precomputed/rsi_state/context_usage_log";
import * as generationRecordModule from "../precomputed/rsi_state/generation_record";
import * as modelRouting from "../precomputed/rsi_state/model_routing";
import * as agentRunner from "./agent_runner";
import {AgentError} from "./agent_runner";
import {
  checkGenerationRecordFreshness,
  DEFAULT_MAX_GENERATION_ATTEMPTS,
  generateTaskCandidate,
  generateWithSelfCritique,
  parseJsonResponse,
  recordTaskGeneration,
  runRegisteredTaskOnce,
  runTaskBatch,
  runTaskContinuously,
  runTaskWithSignalHandling,
  TaskBatchDependencies,
} from "./rsi_task_engine";
import {
  CritiqueOutcome,
  CritiqueVerdict,
  GeneratedOutput,
  RsiTaskDefinition,
  TaskCandidate,
} from "./rsi_task_types";
import {RsiSignalHandler} from "./signal_handler";

interface SampleCandidate extends TaskCandidate {
  sourceText: string;
}

interface SampleOutput {
  summary: string;
}

function makeCandidate(overrides: Partial<SampleCandidate> = {}): SampleCandidate {
  return {
    page: "Berakhot 2a",
    book: "Berakhot",
    section: "2a",
    ref: "Rashi on Berakhot 2a:1:1",
    sourceText: "מקור ראשון",
    ...overrides,
  };
}

function makeGenerated(
  overrides: Partial<GeneratedOutput<SampleOutput>> = {},
): GeneratedOutput<SampleOutput> {
  return {
    output: {summary: "clean output"},
    model: "claude-sonnet-5",
    costUsd: 0.01,
    contextRefsUsed: [],
    ...overrides,
  };
}

function makeOutcome(overrides: Partial<CritiqueOutcome> = {}): CritiqueOutcome {
  return {
    verdict: {valid: true, reason: "looks good"},
    costUsd: 0.002,
    contextRefsUsed: [],
    ...overrides,
  };
}

const validOutcome = makeOutcome();
const invalidVerdict: CritiqueVerdict = {valid: false, reason: "changed a word"};
const invalidOutcome = makeOutcome({verdict: invalidVerdict});

function makeTask(
  overrides: Partial<RsiTaskDefinition<SampleCandidate, SampleOutput>> = {},
): RsiTaskDefinition<SampleCandidate, SampleOutput> {
  return {
    taskType: "sample_task",
    description: "Sample test task",
    promptVersion: "v1",
    managedOutputPaths: ["precomputed/sample_task"],
    listCandidates: () => [makeCandidate()],
    isFresh: () => false,
    getSourceText: candidate => candidate.sourceText,
    buildGenerationPrompt: (candidate, priorFeedback) => ({
      prompt: `Generate for ${candidate.ref}${priorFeedback ? ` | ${priorFeedback}` : ""}`,
    }),
    parseGenerationOutput: rawText => parseJsonResponse<SampleOutput>(rawText),
    saveOutput: jest.fn(),
    ...overrides,
  };
}

function fakeBatchDependencies(
  overrides: Partial<TaskBatchDependencies<SampleCandidate, SampleOutput>> = {},
): TaskBatchDependencies<SampleCandidate, SampleOutput> {
  return {
    listCandidates: () => [],
    isFresh: () => false,
    generate: async () => makeGenerated(),
    saveOutput: () => {},
    recordGeneration: () => {},
    ...overrides,
  };
}

describe("parseJsonResponse", () => {
  test("parses plain JSON", () => {
    expect(parseJsonResponse<{a: number}>('{"a": 1}')).toEqual({a: 1});
  });

  test("strips a surrounding markdown code fence", () => {
    expect(parseJsonResponse<{a: number}>('```json\n{"a": 1}\n```')).toEqual({a: 1});
  });

  test("strips a code fence with no language tag", () => {
    expect(parseJsonResponse<{a: number}>('```\n{"a": 1}\n```')).toEqual({a: 1});
  });

  test("extracts JSON when surrounded by text", () => {
    expect(parseJsonResponse<{valid: boolean}>('Decision:\n{"valid": true}\nDone.')).toEqual({
      valid: true,
    });
  });
});

describe("generateWithSelfCritique", () => {
  test("returns the output when the first critique passes", async () => {
    const generate = jest.fn(async () => makeGenerated());
    const critique = jest.fn(async () => validOutcome);
    const result = await generateWithSelfCritique(makeCandidate(), {generate, critique});
    expect(result).toEqual(makeGenerated({costUsd: 0.012}));
    expect(generate).toHaveBeenCalledTimes(1);
  });

  test("accepts output without critique when critique is omitted", async () => {
    const generate = jest.fn(async () => makeGenerated({
      costUsd: 0.02,
      contextRefsUsed: ["Berakhot 2a:1"],
    }));

    const result = await generateWithSelfCritique(makeCandidate(), {
      generate,
      validate: (_candidate, output) => ({
        valid: output.summary.length > 0,
        reason: "empty summary",
      }),
    });

    expect(result).toEqual(makeGenerated({
      costUsd: 0.02,
      contextRefsUsed: ["Berakhot 2a:1"],
    }));
    expect(generate).toHaveBeenCalledTimes(1);
  });

  test("sums cost across the generate and critique calls", async () => {
    const generate = jest.fn(async () => makeGenerated({costUsd: 0.03}));
    const critique = jest.fn(async () => makeOutcome({costUsd: 0.005}));
    const result = await generateWithSelfCritique(makeCandidate(), {generate, critique});
    expect(result!.costUsd).toBeCloseTo(0.035);
  });

  test("retries once with feedback when the first critique fails, then succeeds", async () => {
    const generate = jest.fn<Promise<GeneratedOutput<SampleOutput>>, [SampleCandidate, string?]>()
      .mockResolvedValueOnce(makeGenerated({output: {summary: "wrong"}, costUsd: 0.01}))
      .mockResolvedValueOnce(makeGenerated({costUsd: 0.01}));
    const critique = jest.fn<Promise<CritiqueOutcome>, [SampleCandidate, SampleOutput]>()
      .mockResolvedValueOnce(makeOutcome({verdict: invalidVerdict, costUsd: 0.002}))
      .mockResolvedValueOnce(makeOutcome({costUsd: 0.002}));

    const result = await generateWithSelfCritique(makeCandidate(), {generate, critique});

    expect(result).toEqual(makeGenerated({costUsd: 0.024}));
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1]).toEqual([makeCandidate(), invalidVerdict.reason]);
  });

  test("unions contextRefsUsed from the accepted generate and critique calls", async () => {
    const generate = jest.fn(async () => makeGenerated({contextRefsUsed: ["Berakhot 2a:1"]}));
    const critique = jest.fn(async () => makeOutcome({
      contextRefsUsed: ["Berakhot 2a:1", "Rashi on Berakhot 2a:1:2"],
    }));
    const result = await generateWithSelfCritique(makeCandidate(), {generate, critique});
    expect(result!.contextRefsUsed.sort()).toEqual(["Berakhot 2a:1", "Rashi on Berakhot 2a:1:2"]);
  });

  test("only counts the final accepted attempt's contextRefsUsed, not rejected attempts", async () => {
    const generate = jest.fn<Promise<GeneratedOutput<SampleOutput>>, [SampleCandidate, string?]>()
      .mockResolvedValueOnce(makeGenerated({
        output: {summary: "wrong"},
        contextRefsUsed: ["Berakhot 2a:99"],
      }))
      .mockResolvedValueOnce(makeGenerated({contextRefsUsed: ["Berakhot 2a:1"]}));
    const critique = jest.fn<Promise<CritiqueOutcome>, [SampleCandidate, SampleOutput]>()
      .mockResolvedValueOnce(makeOutcome({verdict: invalidVerdict, contextRefsUsed: []}))
      .mockResolvedValueOnce(makeOutcome({contextRefsUsed: []}));

    const result = await generateWithSelfCritique(makeCandidate(), {generate, critique});
    expect(result!.contextRefsUsed).toEqual(["Berakhot 2a:1"]);
  });

  test("retries on deterministic validate failure before invoking critique", async () => {
    const generate = jest.fn<Promise<GeneratedOutput<SampleOutput>>, [SampleCandidate, string?]>()
      .mockResolvedValueOnce(makeGenerated({output: {summary: ""}, costUsd: 0.01}))
      .mockResolvedValueOnce(makeGenerated({
        output: {summary: "valid"},
        costUsd: 0.01,
        contextRefsUsed: ["Berakhot 2a:2"],
      }));
    const critique = jest.fn(async () => makeOutcome({
      costUsd: 0.005,
      contextRefsUsed: ["Berakhot 2a:3"],
    }));

    const result = await generateWithSelfCritique(makeCandidate(), {
      generate,
      validate: (_candidate, output) => (
        output.summary.trim()
          ? {valid: true}
          : {valid: false, reason: "summary must be non-empty"}
      ),
      critique,
    });

    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][1]).toBe("summary must be non-empty");
    expect(critique).toHaveBeenCalledTimes(1);
    expect(result?.costUsd).toBeCloseTo(0.025);
    expect(result?.contextRefsUsed).toEqual(["Berakhot 2a:2", "Berakhot 2a:3"]);
  });

  test(`retries up to ${DEFAULT_MAX_GENERATION_ATTEMPTS} times, then invokes onExhaustedAttempts`, async () => {
    const generate = jest.fn(async () => makeGenerated({output: {summary: "wrong"}}));
    const critique = jest.fn(async () => invalidOutcome);
    const onExhaustedAttempts = jest.fn();

    const result = await generateWithSelfCritique(makeCandidate(), {
      generate,
      critique,
      onExhaustedAttempts,
      logger: {log: () => {}, error: () => {}},
    });

    expect(result).toBeUndefined();
    expect(generate).toHaveBeenCalledTimes(DEFAULT_MAX_GENERATION_ATTEMPTS);
    expect(critique).toHaveBeenCalledTimes(DEFAULT_MAX_GENERATION_ATTEMPTS);
    expect(onExhaustedAttempts).toHaveBeenCalledTimes(1);
    const [failure] = onExhaustedAttempts.mock.calls[0];
    expect(failure.reason).toBe("changed a word");
    expect(failure.attempts).toBe(DEFAULT_MAX_GENERATION_ATTEMPTS);
    expect(failure.costUsd).toBeCloseTo(DEFAULT_MAX_GENERATION_ATTEMPTS * 0.012);
    expect(failure.model).toBe("claude-sonnet-5");
  });

  test("does not invoke onExhaustedAttempts when stopped early by shouldStop", async () => {
    const generate = jest.fn(async () => makeGenerated());
    const critique = jest.fn(async () => validOutcome);
    const onExhaustedAttempts = jest.fn();

    const result = await generateWithSelfCritique(makeCandidate(), {
      generate,
      critique,
      shouldStop: () => true,
      onExhaustedAttempts,
    });

    expect(result).toBeUndefined();
    expect(onExhaustedAttempts).not.toHaveBeenCalled();
  });

  test("propagates rate-limit and cancellation errors immediately without retrying", async () => {
    const rateLimitError = new AgentError("You've hit your limit", 429, "claude");
    const rateLimitedGenerate = jest.fn(async () => { throw rateLimitError; });
    const onExhaustedAttempts = jest.fn();

    await expect(generateWithSelfCritique(makeCandidate(), {
      generate: rateLimitedGenerate,
      critique: jest.fn(async () => validOutcome),
      onExhaustedAttempts,
    })).rejects.toBe(rateLimitError);
    expect(rateLimitedGenerate).toHaveBeenCalledTimes(1);
    expect(onExhaustedAttempts).not.toHaveBeenCalled();

    const cancelledError = new AgentError("Execution cancelled", undefined, "agy", true);
    const cancelledGenerate = jest.fn(async () => { throw cancelledError; });
    await expect(generateWithSelfCritique(makeCandidate(), {
      generate: cancelledGenerate,
      critique: jest.fn(async () => validOutcome),
    })).rejects.toBe(cancelledError);
    expect(cancelledGenerate).toHaveBeenCalledTimes(1);
  });

  test("retries with feedback when generate throws a malformed response error", async () => {
    const generate = jest.fn<Promise<GeneratedOutput<SampleOutput>>, [SampleCandidate, string?]>()
      .mockRejectedValueOnce(new SyntaxError("Unexpected token"))
      .mockResolvedValueOnce(makeGenerated());
    const critique = jest.fn(async () => validOutcome);

    const result = await generateWithSelfCritique(makeCandidate(), {generate, critique});

    expect(result).not.toBeUndefined();
    expect(generate).toHaveBeenCalledTimes(2);
    expect(critique).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[1][1]).toContain("Unexpected token");
  });

  test("accepts terse verdicts and uses fallback rejection reason when omitted", async () => {
    const generate = jest.fn<Promise<GeneratedOutput<SampleOutput>>, [SampleCandidate, string?]>()
      .mockResolvedValueOnce(makeGenerated({output: {summary: "wrong"}}))
      .mockResolvedValueOnce(makeGenerated());
    const critique = jest.fn<Promise<CritiqueOutcome>, [SampleCandidate, SampleOutput]>()
      .mockResolvedValueOnce(makeOutcome({verdict: {valid: false}}))
      .mockResolvedValueOnce(makeOutcome({verdict: {valid: true}}));

    const result = await generateWithSelfCritique(makeCandidate(), {generate, critique});

    expect(result).not.toBeUndefined();
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][1]).toBe("Critique rejected the edit");
  });
});

describe("runTaskBatch", () => {
  test("does nothing when there are no candidates and skips fresh candidates", async () => {
    const saveOutput = jest.fn();
    await runTaskBatch(fakeBatchDependencies({listCandidates: () => [], saveOutput}));
    expect(saveOutput).not.toHaveBeenCalled();

    const generate = jest.fn();
    await runTaskBatch(fakeBatchDependencies({
      listCandidates: () => [makeCandidate()],
      isFresh: () => true,
      generate,
    }));
    expect(generate).not.toHaveBeenCalled();
  });

  test("saves and records generated outputs for non-fresh candidates", async () => {
    const saveOutput = jest.fn();
    const recordGeneration = jest.fn();
    const generated = makeGenerated();
    await runTaskBatch(fakeBatchDependencies({
      listCandidates: () => [makeCandidate()],
      generate: async () => generated,
      saveOutput,
      recordGeneration,
    }));
    expect(saveOutput).toHaveBeenCalledWith(makeCandidate(), generated);
    expect(recordGeneration).toHaveBeenCalledWith(makeCandidate(), generated);
  });

  test("skips saving when generate gives up and skips candidate on non-rate-limit errors", async () => {
    const savedRefs: string[] = [];
    const result = await runTaskBatch(fakeBatchDependencies({
      listCandidates: () => [
        makeCandidate({ref: "a"}),
        makeCandidate({ref: "b"}),
        makeCandidate({ref: "c"}),
      ],
      generate: async current => {
        if (current.ref === "a") return undefined;
        if (current.ref === "b") throw new Error("transient CLI failure");
        return makeGenerated();
      },
      saveOutput: current => savedRefs.push(current.ref),
      logger: {log: () => {}, error: () => {}},
    }));
    expect(savedRefs).toEqual(["c"]);
    expect(result).toEqual({rateLimited: false, candidatesProcessed: 1});
  });

  test("stops whole batch on rate limit, cancellation, or shouldStop", async () => {
    const rateLimitError = new AgentError("Resource exhausted", 429, "claude");
    const rateLimitResult = await runTaskBatch(fakeBatchDependencies({
      listCandidates: () => [makeCandidate({ref: "a"}), makeCandidate({ref: "b"})],
      generate: async () => { throw rateLimitError; },
      logger: {log: () => {}, error: () => {}},
    }));
    expect(rateLimitResult).toEqual({
      rateLimited: true,
      rateLimitError,
      rateLimitedRef: "a",
      candidatesProcessed: 0,
    });

    const cancelledError = new AgentError("Process cancelled", undefined, "claude", true);
    const cancelResult = await runTaskBatch(fakeBatchDependencies({
      listCandidates: () => [makeCandidate({ref: "a"}), makeCandidate({ref: "b"})],
      generate: async () => { throw cancelledError; },
      logger: {log: () => {}, error: () => {}},
    }));
    expect(cancelResult).toEqual({
      rateLimited: false,
      candidatesProcessed: 0,
      stoppedDueToDeadline: true,
      stoppedDueToSignal: true,
    });

    const savedRefs: string[] = [];
    let count = 0;
    const stopResult = await runTaskBatch(fakeBatchDependencies({
      listCandidates: () => [makeCandidate({ref: "a"}), makeCandidate({ref: "b"})],
      generate: async () => {
        count += 1;
        return makeGenerated();
      },
      saveOutput: current => savedRefs.push(current.ref),
      shouldStop: () => count >= 1,
    }));
    expect(savedRefs).toEqual(["a"]);
    expect(stopResult).toEqual({
      rateLimited: false,
      candidatesProcessed: 1,
      stoppedDueToDeadline: true,
    });
  });
});

describe("runTaskContinuously", () => {
  test("processes all candidates and exits with all_completed", async () => {
    const freshSet = new Set<string>();
    const savedRefs: string[] = [];
    const candidates = [makeCandidate({ref: "a"}), makeCandidate({ref: "b"})];
    let currentTime = 1000;

    const summary = await runTaskContinuously({
      listCandidates: () => candidates,
      isFresh: current => freshSet.has(current.ref),
      generate: async () => makeGenerated(),
      saveOutput: current => {
        savedRefs.push(current.ref);
        freshSet.add(current.ref);
      },
      recordGeneration: () => {},
      durationMilliseconds: 24 * 60 * 60 * 1000,
      now: () => currentTime,
      sleep: async milliseconds => { currentTime += milliseconds; },
      logger: {log: () => {}, error: () => {}},
    });

    expect(savedRefs).toEqual(["a", "b"]);
    expect(summary).toEqual({
      totalProcessed: 2,
      totalPauses: 0,
      stoppedReason: "all_completed",
    });
  });

  test("pauses on quota exhaustion and resumes directly from the rate-limited ref", async () => {
    const freshSet = new Set<string>();
    const candidates = [
      makeCandidate({ref: "a"}),
      makeCandidate({ref: "b"}),
      makeCandidate({ref: "c"}),
      makeCandidate({ref: "d"}),
    ];
    let currentTime = 0;
    const checkIntervalMilliseconds = 60 * 60 * 1000;
    const sleepCalls: number[] = [];
    const attemptedOrder: string[] = [];
    let quotaRestored = false;

    const summary = await runTaskContinuously({
      listCandidates: () => candidates,
      isFresh: current => freshSet.has(current.ref),
      generate: async current => {
        attemptedOrder.push(current.ref);
        if (current.ref === "a") {
          freshSet.add("a");
          return undefined;
        }
        if (current.ref === "c" && !quotaRestored) {
          throw new AgentError("You've hit your limit · resets 5pm", undefined, "claude");
        }
        return makeGenerated();
      },
      saveOutput: current => freshSet.add(current.ref),
      recordGeneration: () => {},
      durationMilliseconds: 24 * 60 * 60 * 1000,
      checkIntervalMilliseconds,
      now: () => currentTime,
      sleep: async milliseconds => {
        sleepCalls.push(milliseconds);
        currentTime += milliseconds;
        quotaRestored = true;
      },
      logger: {log: () => {}, error: () => {}},
    });

    expect(summary).toEqual({
      totalProcessed: 3,
      totalPauses: 1,
      stoppedReason: "all_completed",
    });
    expect(sleepCalls).toEqual([checkIntervalMilliseconds]);
    expect(attemptedOrder).toEqual(["a", "b", "c", "c", "d"]);
  });

  test("stops with duration_elapsed when duration expires while paused for quota", async () => {
    let currentTime = 0;
    const sleepCalls: number[] = [];
    const summary = await runTaskContinuously({
      listCandidates: () => [makeCandidate({ref: "a"})],
      isFresh: () => false,
      generate: async () => { throw new AgentError("quota exceeded", 429, "claude"); },
      saveOutput: () => {},
      recordGeneration: () => {},
      durationMilliseconds: 2 * 60 * 60 * 1000,
      checkIntervalMilliseconds: 60 * 60 * 1000,
      now: () => currentTime,
      sleep: async milliseconds => {
        sleepCalls.push(milliseconds);
        currentTime += milliseconds;
      },
      logger: {log: () => {}, error: () => {}},
    });
    expect(summary).toEqual({
      totalProcessed: 0,
      totalPauses: 2,
      stoppedReason: "duration_elapsed",
    });
    expect(sleepCalls).toEqual([3600000, 3600000]);
  });

  test("default sleep wakes immediately when abort signal fires", async () => {
    const controller = new AbortController();
    setTimeout(() => { controller.abort(); }, 15);
    const startTime = Date.now();
    const summary = await runTaskContinuously({
      listCandidates: () => [makeCandidate({ref: "a"})],
      isFresh: () => false,
      generate: async () => { throw new AgentError("quota exceeded", 429, "claude"); },
      saveOutput: () => {},
      recordGeneration: () => {},
      durationMilliseconds: 24 * 60 * 60 * 1000,
      checkIntervalMilliseconds: 60 * 60 * 1000,
      signal: controller.signal,
      logger: {log: () => {}, error: () => {}},
    });
    expect(Date.now() - startTime).toBeLessThan(2000);
    expect(summary.stoppedReason).toBe("stopped_by_signal");
  });
});

describe("runTaskWithSignalHandling and parallel mode", () => {
  test("first SIGINT finishes active candidate before committing and exiting 0", async () => {
    const savedRefs: string[] = [];
    const recordedRefs: string[] = [];
    const startedRefs: string[] = [];
    const exitCalls: number[] = [];
    const stopAgents = jest.fn(() => 0);
    const commitAndPush = jest.fn(async () => {});

    let signalHandler!: RsiSignalHandler;
    let firstAttemptResolve!: () => void;
    const firstAttemptGate = new Promise<void>(resolve => {
      firstAttemptResolve = resolve;
    });
    let attemptCount = 0;

    const runPromise = runTaskWithSignalHandling<SampleCandidate, SampleOutput>({
      isContinuous: false,
      listCandidates: () => [makeCandidate({ref: "comment-1"}), makeCandidate({ref: "comment-2"})],
      isFresh: () => false,
      generate: (currentCandidate, executionControl) => {
        startedRefs.push(currentCandidate.ref);
        return generateWithSelfCritique(currentCandidate, {
          shouldStop: executionControl.shouldStop,
          generate: async () => {
            attemptCount += 1;
            if (attemptCount === 1) {
              await firstAttemptGate;
            }
            expect(executionControl.signal.aborted).toBe(false);
            expect(executionControl.shouldStop()).toBe(false);
            return makeGenerated();
          },
          critique: async () => (attemptCount === 1 ? invalidOutcome : validOutcome),
        });
      },
      saveOutput: currentCandidate => { savedRefs.push(currentCandidate.ref); },
      recordGeneration: currentCandidate => { recordedRefs.push(currentCandidate.ref); },
      commitAndPush,
      signalOptions: {
        signals: [],
        stopAgents,
        logger: {log: () => {}, error: () => {}},
        exit: code => { exitCalls.push(code); },
      },
      onSignalHandlerReady: handler => { signalHandler = handler; },
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(startedRefs).toEqual(["comment-1"]);

    const sigintPromise = signalHandler.handleSignal("SIGINT");
    expect(stopAgents).not.toHaveBeenCalled();
    expect(commitAndPush).not.toHaveBeenCalled();

    firstAttemptResolve();
    await Promise.all([runPromise, sigintPromise]);

    expect(attemptCount).toBe(2);
    expect(startedRefs).toEqual(["comment-1"]);
    expect(savedRefs).toEqual(["comment-1"]);
    expect(recordedRefs).toEqual(["comment-1"]);
    expect(commitAndPush).toHaveBeenCalledTimes(1);
    expect(exitCalls).toEqual([0]);
  });

  test("second SIGINT cancels active work immediately and exits 130 without committing", async () => {
    const savedRefs: string[] = [];
    const exitCalls: number[] = [];
    const stopAgents = jest.fn(() => 1);
    const commitAndPush = jest.fn(async () => {});
    let signalHandler!: RsiSignalHandler;

    const runPromise = runTaskWithSignalHandling<SampleCandidate, SampleOutput>({
      isContinuous: false,
      listCandidates: () => [makeCandidate({ref: "comment-1"})],
      isFresh: () => false,
      generate: (_currentCandidate, executionControl) => new Promise((_resolve, reject) => {
        executionControl.signal.addEventListener("abort", () => {
          reject(new AgentError("Agent execution was cancelled", undefined, "claude", true));
        }, {once: true});
      }),
      saveOutput: currentCandidate => { savedRefs.push(currentCandidate.ref); },
      recordGeneration: () => {},
      commitAndPush,
      signalOptions: {
        signals: [],
        stopAgents,
        logger: {log: () => {}, error: () => {}},
        exit: code => { exitCalls.push(code); },
      },
      onSignalHandlerReady: handler => { signalHandler = handler; },
    });

    await Promise.resolve();
    await Promise.resolve();

    const firstSigint = signalHandler.handleSignal("SIGINT");
    await signalHandler.handleSignal("SIGINT");
    await Promise.all([runPromise, firstSigint]);

    expect(stopAgents).toHaveBeenCalledTimes(1);
    expect(savedRefs).toEqual([]);
    expect(commitAndPush).not.toHaveBeenCalled();
    expect(exitCalls).toEqual([130]);
  });

  test("runs parallel conversations with isolated logs and watchdog alerts", async () => {
    const warnings: string[] = [];
    let releaseConversation!: () => void;
    const gate = new Promise<void>(resolve => {
      releaseConversation = resolve;
    });
    const loggedBlocks: string[] = [];

    const result = await runTaskBatch<SampleCandidate, SampleOutput>({
      listCandidates: () => [
        makeCandidate({ref: "stuck-comment"}),
        makeCandidate({ref: "fast-comment"}),
      ],
      isFresh: () => false,
      concurrency: 2,
      logger: {
        log: message => loggedBlocks.push(message),
        error: () => {},
      },
      watchdogConfig: {
        inactivityThresholdMilliseconds: 25,
        longRunningThresholdMilliseconds: 10_000,
        checkIntervalMilliseconds: 15,
      },
      onConversationWarning: warning => {
        warnings.push(warning.message);
        releaseConversation();
      },
      generate: async (currentCandidate, context) => {
        context?.logger.log(`[Candidate] ${currentCandidate.ref}`);
        if (currentCandidate.ref === "stuck-comment") {
          await gate;
        }
        return makeGenerated();
      },
      saveOutput: () => {},
      recordGeneration: () => {},
    });

    expect(result.candidatesProcessed).toBe(2);
    expect(warnings.length).toBeGreaterThanOrEqual(1);
    expect(warnings[0]).toContain("stuck-comment");
    expect(loggedBlocks).toHaveLength(2);
  });
});

describe("generateTaskCandidate and runRegisteredTaskOnce", () => {
  test("executes a task without a critique step using agent runner and records usage", async () => {
    const saveOutput = jest.fn();
    const task = makeTask({saveOutput});
    const mockRunner = jest.fn(async () => ({
      text: '{"summary": "done"}',
      model: "gemini-4-hydrogen-medium",
      costUsd: 0.03,
      toolUses: [],
    }));

    const routingSpy = jest.spyOn(modelRouting, "getTaskModelConfig").mockReturnValue({
      backend: "agy",
      generateModel: "gemini-4-hydrogen-medium",
      critiqueModel: "gemini-4-hydrogen-medium",
    });
    const runnerSpy = jest.spyOn(agentRunner, "getAgentRunner").mockReturnValue(mockRunner);
    const usageSpy = jest.spyOn(contextUsageLog, "recordContextUsage").mockImplementation(() => {});
    const upsertSpy = jest.spyOn(generationRecordModule, "upsertGenerationRecord")
      .mockImplementation(() => {});

    try {
      const result = await runRegisteredTaskOnce(task, {backend: "agy"});
      expect(result).toEqual({rateLimited: false, candidatesProcessed: 1});
      expect(mockRunner).toHaveBeenCalledTimes(1);
      expect(saveOutput).toHaveBeenCalledTimes(1);
      expect(saveOutput.mock.calls[0][1].output).toEqual({summary: "done"});
      expect(usageSpy).toHaveBeenCalledWith(expect.objectContaining({
        taskType: "sample_task",
        callKind: "generate",
      }), "Berakhot 2a");
      expect(upsertSpy).toHaveBeenCalledWith(
        "sample_task",
        "Berakhot 2a",
        "Rashi on Berakhot 2a:1:1",
        expect.objectContaining({
          promptVersion: "v1",
          sourceText: "מקור ראשון",
        }),
      );
    } finally {
      routingSpy.mockRestore();
      runnerSpy.mockRestore();
      usageSpy.mockRestore();
      upsertSpy.mockRestore();
    }
  });

  test("records needsHumanAttention automatically when all attempts fail", async () => {
    const task = makeTask({
      maxAttempts: 2,
      validateOutput: () => ({valid: false, reason: "bad format"}),
    });
    const mockRunner = jest.fn(async () => ({
      text: '{"summary": "still bad"}',
      model: "gemini-4-hydrogen-medium",
      costUsd: 0.01,
      toolUses: [],
    }));

    const routingSpy = jest.spyOn(modelRouting, "getTaskModelConfig").mockReturnValue({
      backend: "agy",
      generateModel: "gemini-4-hydrogen-medium",
      critiqueModel: "gemini-4-hydrogen-medium",
    });
    const runnerSpy = jest.spyOn(agentRunner, "getAgentRunner").mockReturnValue(mockRunner);
    const usageSpy = jest.spyOn(contextUsageLog, "recordContextUsage").mockImplementation(() => {});
    const upsertSpy = jest.spyOn(generationRecordModule, "upsertGenerationRecord")
      .mockImplementation(() => {});

    try {
      const output = await generateTaskCandidate(task, makeCandidate(), {
        backend: "agy",
        logger: {log: () => {}, error: () => {}},
      });
      expect(output).toBeUndefined();
      expect(mockRunner).toHaveBeenCalledTimes(2);
      expect(upsertSpy).toHaveBeenCalledWith(
        "sample_task",
        "Berakhot 2a",
        "Rashi on Berakhot 2a:1:1",
        expect.objectContaining({
          needsHumanAttention: true,
          failureReason: "bad format",
        }),
      );
    } finally {
      routingSpy.mockRestore();
      runnerSpy.mockRestore();
      usageSpy.mockRestore();
      upsertSpy.mockRestore();
    }
  });

  test("checkGenerationRecordFreshness respects staleness, needsHumanAttention, and artifact check", () => {
    const readSpy = jest.spyOn(generationRecordModule, "readGenerationRecord");
    try {
      readSpy.mockReturnValueOnce(undefined);
      expect(checkGenerationRecordFreshness(
        "sample_task", "Berakhot 2a", "ref-1", "מקור", () => true)).toBe(false);

      readSpy.mockReturnValueOnce({
        sourceRefs: ["ref-1"],
        sourceText: "מקור",
        model: "m1",
        promptVersion: "v1",
        generatedAt: "2026-12-01T00:00:00.000Z",
        dependsOn: [],
        needsHumanAttention: true,
      });
      expect(checkGenerationRecordFreshness(
        "sample_task", "Berakhot 2a", "ref-1", "מקור", () => false)).toBe(true);

      readSpy.mockReturnValueOnce({
        sourceRefs: ["ref-1"],
        sourceText: "מקור",
        model: "m1",
        promptVersion: "v1",
        generatedAt: "2026-12-01T00:00:00.000Z",
        dependsOn: [],
      });
      expect(checkGenerationRecordFreshness(
        "sample_task", "Berakhot 2a", "ref-1", "מקור", () => false)).toBe(false);

      readSpy.mockReturnValueOnce({
        sourceRefs: ["ref-1"],
        sourceText: "מקור",
        model: "m1",
        promptVersion: "v1",
        generatedAt: "2026-12-01T00:00:00.000Z",
        dependsOn: [],
      });
      expect(checkGenerationRecordFreshness(
        "sample_task", "Berakhot 2a", "ref-1", "מקור", () => true)).toBe(true);
    } finally {
      readSpy.mockRestore();
    }
  });

  test("recordTaskGeneration uses custom getSourceRefs when supplied", () => {
    const upsertSpy = jest.spyOn(generationRecordModule, "upsertGenerationRecord")
      .mockImplementation(() => {});
    try {
      const task = makeTask({
        getSourceRefs: candidate => [candidate.ref, "extra-ref"],
      });
      recordTaskGeneration(task, makeCandidate(), {
        output: {summary: "ok"},
        model: "m1",
        costUsd: 0.01,
        contextRefsUsed: ["Berakhot 2a:1"],
      });
      expect(upsertSpy).toHaveBeenCalledWith(
        "sample_task",
        "Berakhot 2a",
        "Rashi on Berakhot 2a:1:1",
        expect.objectContaining({
          sourceRefs: ["Rashi on Berakhot 2a:1:1", "extra-ref"],
          dependsOn: ["Berakhot 2a:1"],
        }),
      );
    } finally {
      upsertSpy.mockRestore();
    }
  });
});
