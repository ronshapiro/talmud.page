import {
  AsyncLock,
  ConversationFinishStatus,
  ConversationHealthWarning,
  ConversationWatchdogConfig,
  ParallelLogCoordinator,
  TaskLogger,
} from "./parallel_logger";

export interface QueuedWorkItem<TItem> {
  readonly index: number;
  readonly item: TItem;
}

/**
 * FIFO queue of work items that tasks enqueue into and a QueueWorkerStrategy pulls from.
 */
export class WorkQueue<TItem> {
  private readonly items: TItem[] = [];
  private nextIndex = 0;

  constructor(initialItems: Iterable<TItem> = []) {
    this.enqueueAll(initialItems);
  }

  public enqueue(item: TItem): void {
    this.items.push(item);
  }

  public enqueueAll(items: Iterable<TItem>): void {
    for (const item of items) {
      this.items.push(item);
    }
  }

  public pull(): QueuedWorkItem<TItem> | undefined {
    if (this.nextIndex >= this.items.length) {
      return undefined;
    }
    const index = this.nextIndex;
    this.nextIndex += 1;
    return {index, item: this.items[index]};
  }

  public getTotalCount(): number {
    return this.items.length;
  }

  public getRemainingCount(): number {
    return Math.max(0, this.items.length - this.nextIndex);
  }
}

export interface WorkExecutionContext {
  readonly workerId: number;
  readonly isParallel: boolean;
  readonly logger: TaskLogger;
  readonly onActivity?: (detail?: string) => void;
  readonly onSubcommand?: (command: string) => void;
  /**
   * Executes a critical section exclusively across all active workers (e.g. persisting shared
   * output files). Runs directly without locking overhead in sequential mode.
   */
  readonly runExclusive: <TResult>(callback: () => TResult | Promise<TResult>) => Promise<TResult>;
}

export interface QueueWorkerControl {
  /** Stops all workers from pulling any additional items from the queue. */
  stop: () => void;
  /** Logs a run-level message (serialized under the output lock in parallel mode). */
  logRunMessage: (message: string) => Promise<void>;
  /** Logs a run-level error (serialized under the output lock in parallel mode). */
  logRunError: (message: string) => Promise<void>;
}

export interface QueueDrainHandler<TItem> {
  /** Human-readable item identifier used in temp log names, headers, and watchdog alerts. */
  getItemLabel: (item: TItem) => string;
  /** Checked before pulling each item; returning true stops draining cleanly. */
  shouldStop?: () => boolean;
  /** Returning true skips an item without invoking processItem or opening a conversation log. */
  shouldSkip?: (item: TItem) => boolean;
  /** Processes one pulled item and returns its terminal status for log framing. */
  processItem: (
    queuedItem: QueuedWorkItem<TItem>,
    context: WorkExecutionContext,
    control: QueueWorkerControl,
  ) => Promise<ConversationFinishStatus>;
}

export interface QueueDrainResult {
  stoppedByShouldStop: boolean;
}

export interface QueueWorkerStrategy<TItem> {
  readonly isParallel: boolean;
  drain: (queue: WorkQueue<TItem>, handler: QueueDrainHandler<TItem>) => Promise<QueueDrainResult>;
}

export interface SequentialQueueWorkerOptions {
  logger?: TaskLogger;
}

/**
 * Pulls and processes items from a WorkQueue one at a time, streaming logs directly to the
 * configured logger.
 */
export class SequentialQueueWorker<TItem> implements QueueWorkerStrategy<TItem> {
  public readonly isParallel = false;
  private readonly outputLogger: TaskLogger;

  constructor(options: SequentialQueueWorkerOptions = {}) {
    this.outputLogger = options.logger ?? console;
  }

  public async drain(
    queue: WorkQueue<TItem>,
    handler: QueueDrainHandler<TItem>,
  ): Promise<QueueDrainResult> {
    let stopRequested = false;
    let stoppedByShouldStop = false;

    const context: WorkExecutionContext = {
      workerId: 1,
      isParallel: false,
      logger: this.outputLogger,
      runExclusive: async <TResult>(callback: () => TResult | Promise<TResult>) => callback(),
    };

    const control: QueueWorkerControl = {
      stop: () => {
        stopRequested = true;
      },
      logRunMessage: async message => {
        this.outputLogger.log(message);
      },
      logRunError: async message => {
        this.outputLogger.error(message);
      },
    };

    while (!stopRequested && queue.getRemainingCount() > 0) {
      if (handler.shouldStop?.()) {
        stoppedByShouldStop = true;
        break;
      }
      const queuedItem = queue.pull();
      if (!queuedItem) {
        break;
      }
      if (handler.shouldSkip?.(queuedItem.item)) {
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      await handler.processItem(queuedItem, context, control);
    }

    return {stoppedByShouldStop};
  }
}

export interface ParallelQueueWorkerOptions {
  concurrency: number;
  logger?: TaskLogger;
  watchdogConfig?: ConversationWatchdogConfig;
  enableWatchdogTimer?: boolean;
  onConversationWarning?: (warning: ConversationHealthWarning) => void;
  now?: () => number;
  debug?: boolean;
}

/**
 * Pulls items concurrently from a WorkQueue across up to `concurrency` workers.
 * Each active item buffers its logs into an isolated temp file, flushes the full log atomically
 * under a lock upon completion, serializes shared writes via `context.runExclusive`, and is
 * monitored by a watchdog for signs of being stuck or running too long.
 */
export class ParallelQueueWorker<TItem> implements QueueWorkerStrategy<TItem> {
  public readonly isParallel = true;
  private readonly concurrency: number;
  private readonly options: ParallelQueueWorkerOptions;

  constructor(options: ParallelQueueWorkerOptions) {
    this.concurrency = Math.max(1, Math.floor(options.concurrency));
    this.options = options;
  }

  public async drain(
    queue: WorkQueue<TItem>,
    handler: QueueDrainHandler<TItem>,
  ): Promise<QueueDrainResult> {
    if (queue.getRemainingCount() === 0) {
      return {stoppedByShouldStop: false};
    }
    if (handler.shouldStop?.()) {
      return {stoppedByShouldStop: true};
    }

    const outputLogger = this.options.logger ?? console;
    const writeLock = new AsyncLock();
    const workerCount = Math.min(this.concurrency, queue.getRemainingCount());

    let coordinator: ParallelLogCoordinator | undefined;
    let skippedCount = 0;
    let completedCount = 0;
    let stopRequested = false;
    let stoppedByShouldStop = false;
    let loggedStartupBanner = false;

    const getOrCreateCoordinator = (): ParallelLogCoordinator => {
      if (!coordinator) {
        coordinator = new ParallelLogCoordinator({
          outputLogger,
          watchdog: this.options.watchdogConfig,
          now: this.options.now,
          enableWatchdogTimer: this.options.enableWatchdogTimer,
          onWarning: this.options.onConversationWarning,
        });
      }
      return coordinator;
    };

    const control: QueueWorkerControl = {
      stop: () => {
        stopRequested = true;
      },
      logRunMessage: async message => {
        if (coordinator) {
          await coordinator.logLocked(message);
        } else {
          outputLogger.log(message);
        }
      },
      logRunError: async message => {
        if (coordinator) {
          await coordinator.errorLocked(message);
        } else {
          outputLogger.error(message);
        }
      },
    };

    const runWorker = async (workerId: number): Promise<void> => {
      while (!stopRequested) {
        if (handler.shouldStop?.()) {
          if (queue.getRemainingCount() > 0) {
            stoppedByShouldStop = true;
          }
          stopRequested = true;
          break;
        }
        const queuedItem = queue.pull();
        if (!queuedItem) {
          break;
        }

        if (handler.shouldSkip?.(queuedItem.item)) {
          skippedCount += 1;
          continue;
        }

        const activeCoordinator = getOrCreateCoordinator();
        if (this.options.debug && !loggedStartupBanner) {
          loggedStartupBanner = true;
          // eslint-disable-next-line no-await-in-loop
          await activeCoordinator.logLocked(
            `[Parallel] Running up to ${workerCount} parallel conversation(s) `
            + `(temp logs: ${activeCoordinator.tempDirectory}).`,
          );
        }

        const itemLabel = handler.getItemLabel(queuedItem.item);
        const conversation = activeCoordinator.startConversation(itemLabel, workerId);
        const context: WorkExecutionContext = {
          workerId,
          isParallel: true,
          logger: conversation.logger,
          onActivity: conversation.recordActivity,
          onSubcommand: conversation.recordSubcommand,
          runExclusive: callback => writeLock.runExclusive(callback),
        };

        let status: ConversationFinishStatus = "error";
        let uncaughtError: unknown;
        let threwUncaughtError = false;
        try {
          // eslint-disable-next-line no-await-in-loop
          status = await handler.processItem(queuedItem, context, control);
        } catch (error) {
          threwUncaughtError = true;
          uncaughtError = error;
          conversation.logger.error(`Unexpected error processing ${itemLabel}: ${error}`);
        }

        completedCount += 1;
        const totalActive = Math.max(completedCount, queue.getTotalCount() - skippedCount);
        // eslint-disable-next-line no-await-in-loop
        await conversation.finish(status, {
          completed: completedCount,
          total: totalActive,
        });

        if (threwUncaughtError) {
          throw uncaughtError;
        }
      }
    };

    try {
      const workerPromises: Promise<void>[] = [];
      for (let workerNumber = 1; workerNumber <= workerCount; workerNumber++) {
        workerPromises.push(runWorker(workerNumber));
      }
      await Promise.all(workerPromises);
    } finally {
      coordinator?.dispose();
    }

    return {stoppedByShouldStop};
  }
}

export interface CreateQueueWorkerOptions {
  concurrency?: number;
  logger?: TaskLogger;
  watchdogConfig?: ConversationWatchdogConfig;
  enableWatchdogTimer?: boolean;
  onConversationWarning?: (warning: ConversationHealthWarning) => void;
  now?: () => number;
  debug?: boolean;
}

/**
 * Returns a ParallelQueueWorker when concurrency > 1, or a SequentialQueueWorker otherwise.
 */
export function createQueueWorker<TItem>(
  options: CreateQueueWorkerOptions = {},
): QueueWorkerStrategy<TItem> {
  const effectiveConcurrency = Math.max(1, Math.floor(options.concurrency ?? 1));
  if (effectiveConcurrency > 1) {
    return new ParallelQueueWorker<TItem>({
      ...options,
      concurrency: effectiveConcurrency,
    });
  }
  return new SequentialQueueWorker<TItem>({
    logger: options.logger,
  });
}
