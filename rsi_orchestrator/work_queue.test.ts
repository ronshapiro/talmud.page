import {
  createQueueWorker,
  ParallelQueueWorker,
  SequentialQueueWorker,
  WorkQueue,
} from "./work_queue";

describe("WorkQueue", () => {
  test("enqueues and pulls items in FIFO order with stable indices", () => {
    const queue = new WorkQueue<string>(["first", "second"]);
    queue.enqueue("third");

    expect(queue.getTotalCount()).toBe(3);
    expect(queue.getRemainingCount()).toBe(3);

    expect(queue.pull()).toEqual({index: 0, item: "first"});
    expect(queue.pull()).toEqual({index: 1, item: "second"});
    expect(queue.getRemainingCount()).toBe(1);
    expect(queue.pull()).toEqual({index: 2, item: "third"});
    expect(queue.pull()).toBeUndefined();
    expect(queue.getRemainingCount()).toBe(0);
  });
});

describe("createQueueWorker", () => {
  test("selects SequentialQueueWorker for concurrency <= 1 and ParallelQueueWorker for > 1", () => {
    expect(createQueueWorker()).toBeInstanceOf(SequentialQueueWorker);
    expect(createQueueWorker({concurrency: 1})).toBeInstanceOf(SequentialQueueWorker);
    expect(createQueueWorker({concurrency: 3})).toBeInstanceOf(ParallelQueueWorker);
  });
});

describe("SequentialQueueWorker", () => {
  test("pulls items sequentially, skips filtered items, and honors control.stop()", async () => {
    const queue = new WorkQueue<string>(["a", "b", "c", "d"]);
    const processed: string[] = [];
    const logged: string[] = [];
    const worker = new SequentialQueueWorker<string>({
      logger: {
        log: message => logged.push(message),
        error: message => logged.push(`ERR:${message}`),
      },
    });

    const result = await worker.drain(queue, {
      getItemLabel: item => item,
      shouldSkip: item => item === "b",
      processItem: async ({item}, context, control) => {
        expect(context.isParallel).toBe(false);
        expect(context.workerId).toBe(1);
        processed.push(item);
        context.logger.log(`processed ${item}`);
        if (item === "c") {
          control.stop();
        }
        return "saved";
      },
    });

    expect(result).toEqual({stoppedByShouldStop: false});
    expect(processed).toEqual(["a", "c"]);
    expect(logged).toEqual(["processed a", "processed c"]);
    expect(queue.getRemainingCount()).toBe(1);
  });

  test("stops cleanly and reports stoppedByShouldStop when shouldStop returns true", async () => {
    const queue = new WorkQueue<string>(["a", "b"]);
    const processed: string[] = [];
    let stop = false;
    const worker = new SequentialQueueWorker<string>();

    const result = await worker.drain(queue, {
      getItemLabel: item => item,
      shouldStop: () => stop,
      processItem: async ({item}) => {
        processed.push(item);
        stop = true;
        return "saved";
      },
    });

    expect(result).toEqual({stoppedByShouldStop: true});
    expect(processed).toEqual(["a"]);
  });
});

describe("ParallelQueueWorker", () => {
  test("pulls dynamically enqueued work items and serializes context.runExclusive", async () => {
    const queue = new WorkQueue<string>(["a", "b"]);
    const events: string[] = [];
    const flushedLogs: string[] = [];
    let activeWorkers = 0;
    let peakActiveWorkers = 0;

    const worker = new ParallelQueueWorker<string>({
      concurrency: 2,
      enableWatchdogTimer: false,
      logger: {
        log: message => flushedLogs.push(message),
        error: () => {},
      },
    });

    const result = await worker.drain(queue, {
      getItemLabel: item => item,
      processItem: async ({item}, context) => {
        activeWorkers += 1;
        peakActiveWorkers = Math.max(peakActiveWorkers, activeWorkers);
        context.logger.log(`working on ${item}`);
        if (item === "a") {
          queue.enqueue("c");
        }
        await context.runExclusive(async () => {
          events.push(`${item}:lock-start`);
          await new Promise(resolve => setTimeout(resolve, 10));
          events.push(`${item}:lock-end`);
        });
        activeWorkers -= 1;
        return "saved";
      },
    });

    expect(result).toEqual({stoppedByShouldStop: false});
    expect(peakActiveWorkers).toBe(2);
    expect(flushedLogs).toHaveLength(3);
    // Exclusive lock sections must never overlap
    for (let i = 0; i < events.length; i += 2) {
      const startPrefix = events[i].split(":")[0];
      const endPrefix = events[i + 1].split(":")[0];
      expect(events[i]).toBe(`${startPrefix}:lock-start`);
      expect(events[i + 1]).toBe(`${endPrefix}:lock-end`);
      expect(startPrefix).toBe(endPrefix);
    }
  });

  test("flushes error log and propagates uncaught exceptions from processItem", async () => {
    const queue = new WorkQueue<string>(["failing-item"]);
    const flushedLogs: string[] = [];
    const worker = new ParallelQueueWorker<string>({
      concurrency: 2,
      enableWatchdogTimer: false,
      logger: {
        log: message => flushedLogs.push(message),
        error: () => {},
      },
    });

    await expect(worker.drain(queue, {
      getItemLabel: item => item,
      processItem: async () => {
        throw new Error("unexpected boom");
      },
    })).rejects.toThrow("unexpected boom");

    expect(flushedLogs).toHaveLength(1);
    expect(flushedLogs[0]).toContain("Unexpected error processing failing-item: Error: unexpected boom");
  });
});
