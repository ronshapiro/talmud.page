import {postWithRetry, PostWithRetryOptions} from "../post";
import {
  AUTO_DISMISS_DELAY_MILLISECONDS,
  flushPendingOfflineRsiDecisions,
  getPendingOfflineRsiDecisions,
  initializeOfflineRsiRetries,
  OFFLINE_RSI_DECISIONS_STORAGE_KEY,
  resetOfflineRsiRetriesForTesting,
  submitRsiDecision,
} from "../offlineRsiEdits";
import {rsiReviewKeyPreference, rsiReviewPrNumberPreference} from "../settings";
import {snackbars} from "../snackbar";
import {flushAsync} from "./testing/dom";

jest.mock("../post", () => ({
  ...jest.requireActual<Record<string, unknown>>("../post"),
  postWithRetry: jest.fn(),
}));

beforeEach(() => {
  localStorage.clear();
  resetOfflineRsiRetriesForTesting();
  (postWithRetry as jest.Mock).mockReset();
});

afterEach(() => {
  resetOfflineRsiRetriesForTesting();
});

describe("offlineRsiEdits", () => {
  test("handles corrupted localStorage gracefully", () => {
    const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    localStorage.setItem(OFFLINE_RSI_DECISIONS_STORAGE_KEY, "invalid json {");
    expect(getPendingOfflineRsiDecisions()).toEqual([]);
    consoleErrorSpy.mockRestore();
  });

  test("does not persist review key or knownPrNumber per queued item", async () => {
    rsiReviewKeyPreference.set("initialSecretKey");
    rsiReviewPrNumberPreference.set("42");
    const onLineSpy = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    await submitRsiDecision({
      page: "Berakhot 2a",
      ref: "Berakhot 2a:1",
      decision: "approve",
      reviewerIdentity: "reviewer@example.com",
      hebrew: "שלום",
      english: "Hello",
    });

    const storedItems = getPendingOfflineRsiDecisions();
    expect(storedItems.length).toBe(1);
    expect(storedItems[0]).not.toHaveProperty("key");
    expect(storedItems[0]).not.toHaveProperty("knownPrNumber");
    expect(postWithRetry).not.toHaveBeenCalled();

    onLineSpy.mockRestore();
  });

  test("queues multiple offline edits in same tab and flushes sequentially when back online", async () => {
    jest.useFakeTimers();
    rsiReviewKeyPreference.set("reviewKeySecret");
    const onLineSpy = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const hideSpy = jest.spyOn(snackbars.reportedIssueSent, "hide");

    await submitRsiDecision({
      page: "Berakhot 2a",
      ref: "Berakhot 2a:1",
      decision: "approve",
      reviewerIdentity: "reviewer@example.com",
    });
    await submitRsiDecision({
      page: "Berakhot 2a",
      ref: "Berakhot 2a:2",
      decision: "reject",
      reviewerIdentity: "reviewer@example.com",
      reason: "Incorrect translation",
    });

    expect(postWithRetry).not.toHaveBeenCalled();
    expect(getPendingOfflineRsiDecisions().length).toBe(2);

    // Offline confirmation snackbar auto-dismisses after 10s
    jest.advanceTimersByTime(AUTO_DISMISS_DELAY_MILLISECONDS);
    expect(hideSpy).toHaveBeenCalledTimes(1);

    (postWithRetry as jest.Mock)
      .mockResolvedValueOnce({url: "https://example.com/pull/101", prNumber: 101})
      .mockResolvedValueOnce({url: "https://example.com/pull/101", prNumber: 101});

    onLineSpy.mockReturnValue(true);
    await flushAsync(() => {
      window.dispatchEvent(new Event("online"));
    });

    expect(postWithRetry).toHaveBeenCalledTimes(2);
    expect(postWithRetry).toHaveBeenNthCalledWith(
      1,
      "/api/rsi-review-decision",
      {
        page: "Berakhot 2a",
        ref: "Berakhot 2a:1",
        decision: "approve",
        key: "reviewKeySecret",
        knownPrNumber: undefined,
        reviewerIdentity: "reviewer@example.com",
      },
      expect.objectContaining({
        onError: expect.any(Function),
        shouldRetry: expect.any(Function),
      }),
    );
    expect(postWithRetry).toHaveBeenNthCalledWith(
      2,
      "/api/rsi-review-decision",
      {
        page: "Berakhot 2a",
        ref: "Berakhot 2a:2",
        decision: "reject",
        key: "reviewKeySecret",
        knownPrNumber: 101,
        reviewerIdentity: "reviewer@example.com",
        reason: "Incorrect translation",
      },
      expect.objectContaining({
        onError: expect.any(Function),
        shouldRetry: expect.any(Function),
      }),
    );
    expect(rsiReviewPrNumberPreference.get()).toBe("101");
    expect(getPendingOfflineRsiDecisions()).toEqual([]);

    // Replayed success snackbar also auto-dismisses after 10s
    jest.advanceTimersByTime(AUTO_DISMISS_DELAY_MILLISECONDS);
    expect(hideSpy).toHaveBeenCalledTimes(2);

    hideSpy.mockRestore();
    onLineSpy.mockRestore();
    jest.useRealTimers();
  });

  test("serializes concurrent online submissions so second waits for first PR number", async () => {
    rsiReviewKeyPreference.set("reviewKeySecret");
    let resolveFirst: (value: unknown) => void = () => {};
    const firstPromise = new Promise(resolve => { resolveFirst = resolve; });

    (postWithRetry as jest.Mock)
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce({url: "https://example.com/pull/55", prNumber: 55});

    const firstSubmission = submitRsiDecision({
      page: "Berakhot 2a",
      ref: "Berakhot 2a:1",
      decision: "approve",
      reviewerIdentity: "reviewer@example.com",
    });
    const secondSubmission = submitRsiDecision({
      page: "Berakhot 2a",
      ref: "Berakhot 2a:2",
      decision: "approve",
      reviewerIdentity: "reviewer@example.com",
    });

    // Only the first request is sent while it is in flight
    expect(postWithRetry).toHaveBeenCalledTimes(1);
    expect(getPendingOfflineRsiDecisions().length).toBe(2);

    resolveFirst({url: "https://example.com/pull/55", prNumber: 55});
    await firstSubmission;
    await secondSubmission;

    expect(postWithRetry).toHaveBeenCalledTimes(2);
    expect(postWithRetry).toHaveBeenNthCalledWith(
      2,
      "/api/rsi-review-decision",
      expect.objectContaining({ref: "Berakhot 2a:2", knownPrNumber: 55}),
      expect.anything(),
    );
    expect(getPendingOfflineRsiDecisions()).toEqual([]);
  });

  test("marks HTTP 400 and 403 as non-retryable and continues flushing subsequent items", async () => {
    const consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    rsiReviewKeyPreference.set("reviewKeySecret");
    localStorage.setItem(OFFLINE_RSI_DECISIONS_STORAGE_KEY, JSON.stringify([
      {
        id: "bad-request-id",
        page: "Berakhot 2a",
        ref: "Berakhot 2a:1",
        decision: "approve",
        reviewerIdentity: "reviewer@example.com",
      },
      {
        id: "valid-request-id",
        page: "Berakhot 2a",
        ref: "Berakhot 2a:2",
        decision: "approve",
        reviewerIdentity: "reviewer@example.com",
      },
    ]));

    let capturedOptions: PostWithRetryOptions | undefined;
    (postWithRetry as jest.Mock)
      .mockImplementationOnce((_endpoint, _data, options: PostWithRetryOptions) => {
        capturedOptions = options;
        return Promise.reject(Object.assign(new Error("Bad Request"), {status: 400}));
      })
      .mockResolvedValueOnce({url: "https://example.com/pull/88", prNumber: 88});

    await flushPendingOfflineRsiDecisions();

    expect(capturedOptions?.shouldRetry?.({status: 400})).toBe(false);
    expect(capturedOptions?.shouldRetry?.({status: 403})).toBe(false);
    expect(capturedOptions?.shouldRetry?.({status: 500})).toBe(true);
    expect(capturedOptions?.shouldRetry?.({status: 0})).toBe(true);

    expect(postWithRetry).toHaveBeenCalledTimes(2);
    expect(getPendingOfflineRsiDecisions()).toEqual([]);

    consoleErrorSpy.mockRestore();
  });

  test("uses the latest review key from localStorage when flushing queued edits", async () => {
    rsiReviewKeyPreference.set("oldKey");
    const onLineSpy = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    await submitRsiDecision({
      page: "Berakhot 2a",
      ref: "Berakhot 2a:1",
      decision: "approve",
      reviewerIdentity: "reviewer@example.com",
    });

    rsiReviewKeyPreference.set("rotatedNewKey");
    (postWithRetry as jest.Mock).mockResolvedValueOnce({url: "https://example.com/pull/1"});

    onLineSpy.mockReturnValue(true);
    await flushPendingOfflineRsiDecisions();

    expect(postWithRetry).toHaveBeenCalledWith(
      "/api/rsi-review-decision",
      expect.objectContaining({key: "rotatedNewKey"}),
      expect.anything(),
    );

    onLineSpy.mockRestore();
  });

  test("flushes immediately on initialization when already online", async () => {
    rsiReviewKeyPreference.set("reviewKeySecret");
    localStorage.setItem(OFFLINE_RSI_DECISIONS_STORAGE_KEY, JSON.stringify([
      {
        id: "persisted-id",
        page: "Berakhot 2a",
        ref: "Berakhot 2a:1",
        decision: "approve",
        reviewerIdentity: "reviewer@example.com",
      },
    ]));

    (postWithRetry as jest.Mock).mockResolvedValue({url: "https://example.com/pull/1"});

    await flushAsync(() => {
      initializeOfflineRsiRetries();
    });

    expect(postWithRetry).toHaveBeenCalledWith(
      "/api/rsi-review-decision",
      expect.objectContaining({ref: "Berakhot 2a:1"}),
      expect.anything(),
    );
    expect(getPendingOfflineRsiDecisions()).toEqual([]);
  });

  test("resetOfflineRsiRetriesForTesting removes the online listener", async () => {
    rsiReviewKeyPreference.set("reviewKeySecret");
    const onLineSpy = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    initializeOfflineRsiRetries();
    resetOfflineRsiRetriesForTesting();

    localStorage.setItem(OFFLINE_RSI_DECISIONS_STORAGE_KEY, JSON.stringify([
      {
        id: "after-reset-id",
        page: "Berakhot 2a",
        ref: "Berakhot 2a:1",
        decision: "approve",
        reviewerIdentity: "reviewer@example.com",
      },
    ]));

    onLineSpy.mockReturnValue(true);
    await flushAsync(() => {
      window.dispatchEvent(new Event("online"));
    });

    expect(postWithRetry).not.toHaveBeenCalled();

    onLineSpy.mockRestore();
  });

  test("flushes queued edits without a review key and omits key from the request body", async () => {
    const onLineSpy = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    await submitRsiDecision({
      page: "Berakhot 2a",
      ref: "Berakhot 2a:1",
      decision: "approve",
      reviewerIdentity: "community@example.com",
    });

    (postWithRetry as jest.Mock).mockResolvedValueOnce({
      url: "https://example.com/pull/7",
      prNumber: 7,
    });

    onLineSpy.mockReturnValue(true);
    await flushPendingOfflineRsiDecisions();

    expect(postWithRetry).toHaveBeenCalledWith(
      "/api/rsi-review-decision",
      {
        page: "Berakhot 2a",
        ref: "Berakhot 2a:1",
        decision: "approve",
        knownPrNumber: undefined,
        reviewerIdentity: "community@example.com",
      },
      expect.anything(),
    );
    expect(getPendingOfflineRsiDecisions()).toEqual([]);

    onLineSpy.mockRestore();
  });

  test("rejects an invalid reviewer email without enqueueing or posting", async () => {
    await submitRsiDecision({
      page: "Berakhot 2a",
      ref: "Berakhot 2a:1",
      decision: "approve",
      reviewerIdentity: "not-an-email",
    });

    expect(getPendingOfflineRsiDecisions()).toEqual([]);
    expect(postWithRetry).not.toHaveBeenCalled();
  });
});
