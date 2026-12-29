import {openReviewDecisionPr} from "./rsi_review_pr";
import {aiEditsPath} from "./precomputed/ai_edits";

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

interface FakePr {
  number: number;
  head: {ref: string};
  body: string;
  state: "open" | "closed";
}

interface FakeComment {
  issueNumber: number;
  body: string;
}

/**
 * A minimal in-memory stand-in for the slice of the GitHub REST API rsi_review_pr.ts calls —
 * tracks per-branch file content/shas, PRs, and PR comments, so multi-call tests (batching into
 * one PR) can assert on state that persists across calls the way the real API would.
 */
class FakeGitHub {
  calls: Array<{url: string; init?: RequestInit}> = [];
  private branches: Record<string, Record<string, string>> = {base: {}};
  private shas: Record<string, Record<string, string>> = {base: {}};
  private prs: FakePr[] = [];
  private comments: FakeComment[] = [];
  private nextPr = 1;

  constructor(basePages: Record<string, Record<string, unknown>> = {}) {
    for (const [page, edits] of Object.entries(basePages)) {
      const path = aiEditsPath(page);
      this.branches.base[path] = Buffer.from(JSON.stringify(edits)).toString("base64");
      this.shas.base[path] = "base-file-sha";
    }
  }

  /** Lets a test seed a PR as if a previous call had created it — open by default. */
  seedPr(headRef: string, body = "", state: "open" | "closed" = "open"): number {
    const number = this.nextPr++;
    this.prs.push({number, head: {ref: headRef}, body, state});
    this.branches[headRef] = {};
    this.shas[headRef] = {};
    return number;
  }

  closePr(number: number): void {
    this.prs.find(pr => pr.number === number)!.state = "closed";
  }

  contentOf(branch: string, page: string): Record<string, unknown> {
    const path = aiEditsPath(page);
    const encoded = this.branches[branch]?.[path] ?? this.branches.base[path];
    return JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  }

  rawContentOf(branch: string, page: string): string {
    const path = aiEditsPath(page);
    const encoded = this.branches[branch]?.[path] ?? this.branches.base[path];
    return Buffer.from(encoded, "base64").toString("utf8");
  }

  allPrs(): FakePr[] {
    return this.prs;
  }

  allComments(): FakeComment[] {
    return this.comments;
  }

  commentsForPr(pullRequestNumber: number): string[] {
    return this.comments
      .filter(comment => comment.issueNumber === pullRequestNumber)
      .map(comment => comment.body);
  }

  fetchImpl: typeof fetch = (async (url: string, init?: RequestInit) => {
    this.calls.push({url, init});
    const method = init?.method ?? "GET";

    const singlePrMatch = url.match(/\/pulls\/(\d+)$/);
    if (singlePrMatch && method === "GET") {
      const pr = this.prs.find(p => p.number === Number(singlePrMatch[1]));
      if (!pr) return {ok: false, status: 404, text: async () => "not found"} as Response;
      return jsonResponse(pr);
    }
    if (singlePrMatch && method === "PATCH") {
      const pr = this.prs.find(p => p.number === Number(singlePrMatch[1]))!;
      pr.body = (JSON.parse(init!.body as string) as {body: string}).body;
      return jsonResponse({});
    }
    const commentMatch = url.match(/\/issues\/(\d+)\/comments$/);
    if (commentMatch && method === "POST") {
      const issueNumber = Number(commentMatch[1]);
      const {body} = JSON.parse(init!.body as string) as {body: string};
      this.comments.push({issueNumber, body});
      return jsonResponse({id: this.comments.length, body});
    }
    if (url.includes("/contents/") && method === "GET") {
      const [, query] = url.split("?ref=");
      const branch = query ? decodeURIComponent(query) : "base";
      const path = decodeURIComponent(url.split("/contents/")[1].split("?")[0]);
      const content = this.branches[branch]?.[path] ?? this.branches.base[path];
      const sha = this.shas[branch]?.[path] ?? this.shas.base[path];
      if (!content) return {ok: false, status: 404, text: async () => "not found"} as Response;
      return jsonResponse({content, sha});
    }
    if (url.includes("/git/ref/heads/base")) {
      return jsonResponse({object: {sha: "base-commit-sha"}});
    }
    if (url.includes("/git/refs") && method === "POST") {
      const body = JSON.parse(init!.body as string) as {ref: string};
      const branch = body.ref.replace("refs/heads/", "");
      this.branches[branch] = {};
      this.shas[branch] = {};
      return jsonResponse({});
    }
    if (url.includes("/contents/") && method === "PUT") {
      const path = decodeURIComponent(url.split("/contents/")[1]);
      const body = JSON.parse(init!.body as string) as {branch: string; content: string};
      this.branches[body.branch] ??= {};
      this.shas[body.branch] ??= {};
      this.branches[body.branch][path] = body.content;
      this.shas[body.branch][path] = `sha-${Object.keys(this.shas[body.branch]).length}`;
      return jsonResponse({});
    }
    if (url.endsWith("/pulls") && method === "POST") {
      const body = JSON.parse(init!.body as string) as {head: string; body?: string};
      const number = this.nextPr++;
      this.prs.push({number, head: {ref: body.head}, body: body.body ?? "", state: "open"});
      return jsonResponse({
        html_url: `https://github.com/ronshapiro/talmud.page/pull/${number}`,
        number,
      });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  }) as unknown as typeof fetch;
}

describe("openReviewDecisionPr", () => {
  test("approve replaces pending status with approved username and keeps the AI-proposed text", async () => {
    const github = new FakeGitHub({
      "Zevachim 2a": {"Zevachim 2a:1": {hebrew: "א", english: "a", status: "pending"}},
    });
    const result = await openReviewDecisionPr(
      {
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "approve",
        reviewerIdentity: "ron",
        recognizedReviewer: true,
      },
      "token",
      github.fetchImpl);

    expect(result.prNumber).toEqual(1);
    const branch = github.allPrs()[0].head.ref;
    expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"])
      .toEqual({hebrew: "א", english: "a", approved: "ron"});
  });

  test("terminates the saved JSON file with a trailing newline", async () => {
    const github = new FakeGitHub({
      "Zevachim 2a": {"Zevachim 2a:1": {hebrew: "א", english: "a", status: "pending"}},
    });
    await openReviewDecisionPr(
      {
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "approve",
        recognizedReviewer: true,
      }, "token",
      github.fetchImpl);

    const branch = github.allPrs()[0].head.ref;
    expect(github.rawContentOf(branch, "Zevachim 2a").endsWith("\n")).toBe(true);
  });

  test("approve with edited text overwrites hebrew/english and sets approved", async () => {
    const github = new FakeGitHub({
      "Zevachim 2a": {"Zevachim 2a:1": {hebrew: "א", english: "a", status: "pending"}},
    });
    const result = await openReviewDecisionPr({
      page: "Zevachim 2a",
      ref: "Zevachim 2a:1",
      decision: "approve",
      hebrew: "ב",
      english: "b",
      username: "ronsh",
      recognizedReviewer: true,
    }, "token", github.fetchImpl);

    const branch = github.allPrs()[0].head.ref;
    expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"])
      .toEqual({hebrew: "ב", english: "b", approved: "ronsh"});
    expect(result.prNumber).toEqual(1);
  });

  test("approve preserves model field when present on the pending edit", async () => {
    const github = new FakeGitHub({
      "Zevachim 2a": {
        "Zevachim 2a:1": {
          hebrew: "א",
          english: "a",
          status: "pending",
          model: "claude-sonnet-5",
        },
      },
    });
    await openReviewDecisionPr({
      page: "Zevachim 2a",
      ref: "Zevachim 2a:1",
      decision: "approve",
      hebrew: "ב",
      english: "b",
      reviewerIdentity: "ron",
      recognizedReviewer: true,
    }, "token", github.fetchImpl);

    const branch = github.allPrs()[0].head.ref;
    expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"])
      .toEqual({hebrew: "ב", english: "b", approved: "ron", model: "claude-sonnet-5"});
  });

  test("approve defaults approved to unknown when no reviewer identity is given", async () => {
    const github = new FakeGitHub({
      "Zevachim 2a": {"Zevachim 2a:1": {hebrew: "א", english: "a", status: "pending"}},
    });
    await openReviewDecisionPr(
      {
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "approve",
        recognizedReviewer: true,
      }, "token",
      github.fetchImpl);

    const branch = github.allPrs()[0].head.ref;
    expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"])
      .toEqual({hebrew: "א", english: "a", approved: "unknown"});
  });

  test("accepting an edit leaves preceding lines and trailing commas unchanged in JSON", async () => {
    const originalEdits = {
      "Zevachim 2a:1": {
        hebrew: "א",
        english: "a",
        status: "pending" as const,
      },
    };
    const github = new FakeGitHub({
      "Zevachim 2a": originalEdits,
    });
    await openReviewDecisionPr({
      page: "Zevachim 2a",
      ref: "Zevachim 2a:1",
      decision: "approve",
      reviewerIdentity: "reviewer_username",
      recognizedReviewer: true,
    }, "token", github.fetchImpl);

    const branch = github.allPrs()[0].head.ref;
    const updatedEdits = github.contentOf(branch, "Zevachim 2a");
    const originalLines = JSON.stringify(originalEdits, undefined, 2).split("\n");
    const updatedLines = JSON.stringify(updatedEdits, undefined, 2).split("\n");

    expect(originalLines.length).toEqual(updatedLines.length);
    for (let index = 0; index < originalLines.length; index++) {
      if (originalLines[index].includes('"status": "pending"')) {
        expect(updatedLines[index]).toBe('    "approved": "reviewer_username"');
      } else {
        expect(updatedLines[index]).toBe(originalLines[index]);
      }
    }
  });

  test("reject deletes the ref's entry and records the reason in a PR comment", async () => {
    const github = new FakeGitHub({
      "Zevachim 2a": {
        "Zevachim 2a:1": {hebrew: "א", english: "a", status: "pending"},
        "Zevachim 2a:2": {hebrew: "ג", english: "c"},
      },
    });
    await openReviewDecisionPr({
      page: "Zevachim 2a",
      ref: "Zevachim 2a:1",
      decision: "reject",
      reason: "mistranslated",
      recognizedReviewer: true,
    }, "token", github.fetchImpl);

    const branch = github.allPrs()[0].head.ref;
    expect(github.contentOf(branch, "Zevachim 2a")).toEqual({
      "Zevachim 2a:2": {hebrew: "ג", english: "c"},
    });
    expect(github.commentsForPr(1)).toEqual([
      "Reject — RSI translation for `Zevachim 2a:1`: mistranslated",
    ]);
  });

  test("records the reviewer's self-reported identity in a PR comment", async () => {
    const github = new FakeGitHub({
      "Zevachim 2a": {"Zevachim 2a:1": {hebrew: "א", english: "a", status: "pending"}},
    });
    await openReviewDecisionPr({
      page: "Zevachim 2a",
      ref: "Zevachim 2a:1",
      decision: "approve",
      reviewerIdentity: "ron@example.com",
      recognizedReviewer: true,
    }, "token", github.fetchImpl);

    expect(github.commentsForPr(1)).toEqual([
      "Approve — RSI translation for `Zevachim 2a:1` by ron@example.com",
    ]);
  });

  test("formats the PR comment as expected when approving with identity", async () => {
    const github = new FakeGitHub({
      "Berakhot 2a": {"Rashi on Berakhot 2a:5:1": {hebrew: "א", english: "a", status: "pending"}},
    });
    await openReviewDecisionPr({
      page: "Berakhot 2a",
      ref: "Rashi on Berakhot 2a:5:1",
      decision: "approve",
      reviewerIdentity: "test@gmail.com",
      recognizedReviewer: true,
    }, "token", github.fetchImpl);

    expect(github.commentsForPr(1)).toEqual([
      "Approve — RSI translation for `Rashi on Berakhot 2a:5:1` by test@gmail.com",
    ]);
  });

  test("throws when the ref has no ai_edits.ts entry", async () => {
    const github = new FakeGitHub({"Zevachim 2a": {}});
    await expect(openReviewDecisionPr(
      {page: "Zevachim 2a", ref: "Zevachim 2a:1", decision: "approve"}, "token",
      github.fetchImpl,
    )).rejects.toThrow("No ai_edits.ts entry");
  });

  test("approve falls back to base if the entry was deleted on the review PR branch", async () => {
    const github = new FakeGitHub({
      "Zevachim 2a": {"Zevachim 2a:1": {hebrew: "א", english: "a", status: "pending"}},
    });
    const rejectResult = await openReviewDecisionPr(
      {
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "reject",
        recognizedReviewer: true,
      }, "token",
      github.fetchImpl);

    const branch = github.allPrs()[0].head.ref;
    expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"]).toBeUndefined();

    const approveResult = await openReviewDecisionPr({
      page: "Zevachim 2a",
      ref: "Zevachim 2a:1",
      decision: "approve",
      knownPrNumber: rejectResult.prNumber,
      recognizedReviewer: true,
    }, "token", github.fetchImpl);

    expect(approveResult.prNumber).toEqual(rejectResult.prNumber);
    expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"])
      .toEqual({hebrew: "א", english: "a", approved: "unknown"});
    expect(github.commentsForPr(approveResult.prNumber)).toEqual([
      "Reject — RSI translation for `Zevachim 2a:1`",
      "Approve — RSI translation for `Zevachim 2a:1`",
    ]);
  });

  test("approve with edited text falls back to base if the entry was deleted on branch", async () => {
    const github = new FakeGitHub({
      "Zevachim 2a": {"Zevachim 2a:1": {hebrew: "א", english: "a", status: "pending"}},
    });
    const rejectResult = await openReviewDecisionPr(
      {
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "reject",
        recognizedReviewer: true,
      }, "token",
      github.fetchImpl);

    const approveResult = await openReviewDecisionPr({
      page: "Zevachim 2a",
      ref: "Zevachim 2a:1",
      decision: "approve",
      hebrew: "ב",
      english: "b",
      knownPrNumber: rejectResult.prNumber,
      recognizedReviewer: true,
    }, "token", github.fetchImpl);

    expect(approveResult.prNumber).toEqual(rejectResult.prNumber);
    const branch = github.allPrs()[0].head.ref;
    expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"])
      .toEqual({hebrew: "ב", english: "b", approved: "unknown"});
  });

  test("approve falls back to browser payload if entry is missing on both branch and base", async () => {
    const github = new FakeGitHub({"Zevachim 2a": {}});
    const result = await openReviewDecisionPr({
      page: "Zevachim 2a",
      ref: "Zevachim 2a:1",
      decision: "approve",
      fallbackHebrew: "היברו",
      fallbackEnglish: "english",
      recognizedReviewer: true,
    }, "token", github.fetchImpl);

    expect(result.prNumber).toEqual(1);
    const branch = github.allPrs()[0].head.ref;
    expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"])
      .toEqual({hebrew: "היברו", english: "english", approved: "unknown"});
  });

  describe("batching via knownPrNumber", () => {
    test("passing the PR number returned by an earlier call reuses that PR", async () => {
      const github = new FakeGitHub({
        "Zevachim 2a": {
          "Zevachim 2a:1": {hebrew: "א", english: "a", status: "pending"},
          "Zevachim 2a:2": {hebrew: "ד", english: "d", status: "pending"},
        },
      });

      const first = await openReviewDecisionPr(
        {
          page: "Zevachim 2a",
          ref: "Zevachim 2a:1",
          decision: "approve",
          reviewerIdentity: "ron",
          recognizedReviewer: true,
        },
        "token",
        github.fetchImpl);
      const second = await openReviewDecisionPr(
        {
          page: "Zevachim 2a",
          ref: "Zevachim 2a:2",
          decision: "approve",
          knownPrNumber: first.prNumber,
          reviewerIdentity: "ron",
          recognizedReviewer: true,
        },
        "token",
        github.fetchImpl);

      expect(second.prNumber).toEqual(first.prNumber);
      expect(github.allPrs().length).toBe(1);
      expect(github.calls.some(c => c.url.includes("/git/refs") && c.init?.method === "POST"))
        .toBe(true); // only the first call creates a branch

      const branch = github.allPrs()[0].head.ref;
      const content = github.contentOf(branch, "Zevachim 2a");
      expect(content["Zevachim 2a:1"]).toEqual({hebrew: "א", english: "a", approved: "ron"});
      expect(content["Zevachim 2a:2"]).toEqual({hebrew: "ד", english: "d", approved: "ron"});
      expect(github.commentsForPr(first.prNumber)).toEqual([
        "Approve — RSI translation for `Zevachim 2a:1` by ron",
        "Approve — RSI translation for `Zevachim 2a:2` by ron",
      ]);
    });

    test("without a knownPrNumber, a new PR opens even while another is open", async () => {
      const github = new FakeGitHub({
        "Zevachim 2a": {"Zevachim 2a:1": {hebrew: "א", english: "a", status: "pending"}},
      });
      github.seedPr("rsi-review/someone-elses-batch", "Someone else's batch");

      const result = await openReviewDecisionPr(
        {page: "Zevachim 2a", ref: "Zevachim 2a:1", decision: "approve"}, "token",
        github.fetchImpl);

      expect(github.allPrs().length).toBe(2);
      expect(result.prNumber).not.toEqual(1);
    });

    test("a knownPrNumber that's no longer open starts a fresh PR", async () => {
      const github = new FakeGitHub({
        "Zevachim 2a": {"Zevachim 2a:1": {hebrew: "א", english: "a", status: "pending"}},
      });
      const staleNumber = github.seedPr("rsi-review/1700000000000", "Merged already");
      github.closePr(staleNumber);

      const result = await openReviewDecisionPr(
        {
          page: "Zevachim 2a",
          ref: "Zevachim 2a:1",
          decision: "approve",
          knownPrNumber: staleNumber,
        }, "token", github.fetchImpl);

      expect(result.prNumber).not.toEqual(staleNumber);
      expect(github.allPrs().find(pr => pr.number === result.prNumber)!.state).toEqual("open");
    });
  });

  describe("unrecognized reviewer 3-vote flow", () => {
    test("requires 3 distinct approvals to formally approve, deduplicating repeat approvers", async () => {
      const github = new FakeGitHub({
        "Zevachim 2a": {
          "Zevachim 2a:1": {
            hebrew: "א",
            english: "a",
            status: "pending",
            model: "claude-sonnet-5",
          },
        },
      });

      const first = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "approve",
        reviewerIdentity: "alice@example.com",
      }, "token", github.fetchImpl);

      expect(first.voteCount).toBe(1);
      expect(first.requiredVotes).toBe(3);
      const branch = github.allPrs()[0].head.ref;
      expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"]).toEqual({
        hebrew: "א",
        english: "a",
        status: "pending",
        pendingApprovals: ["alice@example.com"],
        model: "claude-sonnet-5",
      });
      expect(github.commentsForPr(first.prNumber)).toEqual([
        "Approve (1/3) — RSI translation for `Zevachim 2a:1` by alice@example.com",
      ]);

      // Duplicate approval by the same reviewer (case-insensitive) does not advance the count
      const duplicate = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "approve",
        reviewerIdentity: " Alice@example.com ",
        knownPrNumber: first.prNumber,
      }, "token", github.fetchImpl);

      expect(duplicate.voteCount).toBe(1);
      expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"]).toEqual({
        hebrew: "א",
        english: "a",
        status: "pending",
        pendingApprovals: ["alice@example.com"],
        model: "claude-sonnet-5",
      });

      // Second distinct unrecognized reviewer
      const second = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "approve",
        reviewerIdentity: "bob@example.com",
        knownPrNumber: first.prNumber,
      }, "token", github.fetchImpl);

      expect(second.voteCount).toBe(2);
      expect(second.requiredVotes).toBe(3);
      expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"]).toEqual({
        hebrew: "א",
        english: "a",
        status: "pending",
        pendingApprovals: ["alice@example.com", "bob@example.com"],
        model: "claude-sonnet-5",
      });

      // Third distinct unrecognized reviewer formally approves
      const third = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "approve",
        reviewerIdentity: "charlie@example.com",
        knownPrNumber: first.prNumber,
      }, "token", github.fetchImpl);

      expect(third.voteCount).toBe(3);
      expect(third.requiredVotes).toBe(3);
      expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"]).toEqual({
        hebrew: "א",
        english: "a",
        approved: ["alice@example.com", "bob@example.com", "charlie@example.com"],
        model: "claude-sonnet-5",
      });
      expect(github.commentsForPr(first.prNumber)[3]).toEqual(
        "Approve (3/3) — RSI translation for `Zevachim 2a:1` by charlie@example.com",
      );
    });

    test("requires 3 distinct rejections to delete the entry, deduplicating repeat rejecters", async () => {
      const github = new FakeGitHub({
        "Zevachim 2a": {
          "Zevachim 2a:1": {
            hebrew: "א",
            english: "a",
            status: "pending",
            model: "claude-sonnet-5",
          },
          "Zevachim 2a:2": {hebrew: "ג", english: "c"},
        },
      });

      const first = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "reject",
        reviewerIdentity: "alice@example.com",
        reason: "wrong meaning",
      }, "token", github.fetchImpl);

      expect(first.voteCount).toBe(1);
      expect(first.requiredVotes).toBe(3);
      const branch = github.allPrs()[0].head.ref;
      expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"]).toEqual({
        hebrew: "א",
        english: "a",
        status: "pending",
        pendingRejections: ["alice@example.com"],
        model: "claude-sonnet-5",
      });
      expect(github.commentsForPr(first.prNumber)).toEqual([
        "Reject (1/3) — RSI translation for `Zevachim 2a:1` by alice@example.com: wrong meaning",
      ]);

      // Duplicate rejection does not advance the count
      const duplicate = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "reject",
        reviewerIdentity: "ALICE@EXAMPLE.COM",
        knownPrNumber: first.prNumber,
      }, "token", github.fetchImpl);

      expect(duplicate.voteCount).toBe(1);

      // Second distinct rejection keeps the entry pending
      const second = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "reject",
        reviewerIdentity: "bob@example.com",
        knownPrNumber: first.prNumber,
      }, "token", github.fetchImpl);

      expect(second.voteCount).toBe(2);
      expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"]).toEqual({
        hebrew: "א",
        english: "a",
        status: "pending",
        pendingRejections: ["alice@example.com", "bob@example.com"],
        model: "claude-sonnet-5",
      });

      // Third distinct rejection deletes the entry
      const third = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "reject",
        reviewerIdentity: "charlie@example.com",
        reason: "agreed",
        knownPrNumber: first.prNumber,
      }, "token", github.fetchImpl);

      expect(third.voteCount).toBe(3);
      expect(third.requiredVotes).toBe(3);
      expect(github.contentOf(branch, "Zevachim 2a")).toEqual({
        "Zevachim 2a:2": {hebrew: "ג", english: "c"},
      });
      expect(github.commentsForPr(first.prNumber)[3]).toEqual(
        "Reject (3/3) — RSI translation for `Zevachim 2a:1` by charlie@example.com: agreed",
      );
    });

    test("switching a vote moves the reviewer between pendingApprovals and pendingRejections", async () => {
      const github = new FakeGitHub({
        "Zevachim 2a": {
          "Zevachim 2a:1": {
            hebrew: "א",
            english: "a",
            status: "pending",
            pendingApprovals: ["alice@example.com", "bob@example.com"],
          },
        },
      });

      const rejected = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "reject",
        reviewerIdentity: "alice@example.com",
      }, "token", github.fetchImpl);

      const branch = github.allPrs()[0].head.ref;
      expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"]).toEqual({
        hebrew: "א",
        english: "a",
        status: "pending",
        pendingApprovals: ["bob@example.com"],
        pendingRejections: ["alice@example.com"],
      });

      await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "approve",
        reviewerIdentity: "alice@example.com",
        knownPrNumber: rejected.prNumber,
      }, "token", github.fetchImpl);

      expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"]).toEqual({
        hebrew: "א",
        english: "a",
        status: "pending",
        pendingApprovals: ["bob@example.com", "alice@example.com"],
      });
    });

    test("editing text as an unrecognized reviewer resets prior pendingApprovals and pendingRejections", async () => {
      const github = new FakeGitHub({
        "Zevachim 2a": {
          "Zevachim 2a:1": {
            hebrew: "א",
            english: "a",
            status: "pending",
            pendingApprovals: ["alice@example.com", "bob@example.com"],
            pendingRejections: ["dave@example.com"],
          },
        },
      });

      const result = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "approve",
        hebrew: "א",
        english: "edited translation",
        reviewerIdentity: "charlie@example.com",
      }, "token", github.fetchImpl);

      expect(result.voteCount).toBe(1);
      expect(result.requiredVotes).toBe(3);
      const branch = github.allPrs()[0].head.ref;
      expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"]).toEqual({
        hebrew: "א",
        english: "edited translation",
        status: "pending",
        pendingApprovals: ["charlie@example.com"],
      });
    });

    test("recognized reviewer immediately approves or rejects without needing 3 votes", async () => {
      const github = new FakeGitHub({
        "Zevachim 2a": {
          "Zevachim 2a:1": {
            hebrew: "א",
            english: "a",
            status: "pending",
            pendingApprovals: ["alice@example.com"],
            pendingRejections: ["bob@example.com"],
          },
          "Zevachim 2a:2": {
            hebrew: "ב",
            english: "b",
            status: "pending",
            pendingApprovals: ["alice@example.com"],
          },
        },
      });

      const approveResult = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:1",
        decision: "approve",
        reviewerIdentity: "ron@talmud.page",
        recognizedReviewer: true,
      }, "token", github.fetchImpl);

      expect(approveResult.voteCount).toBeUndefined();
      expect(approveResult.requiredVotes).toBeUndefined();
      const branch = github.allPrs()[0].head.ref;
      expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:1"]).toEqual({
        hebrew: "א",
        english: "a",
        approved: "ron@talmud.page",
      });

      const rejectResult = await openReviewDecisionPr({
        page: "Zevachim 2a",
        ref: "Zevachim 2a:2",
        decision: "reject",
        reviewerIdentity: "ron@talmud.page",
        recognizedReviewer: true,
        knownPrNumber: approveResult.prNumber,
      }, "token", github.fetchImpl);

      expect(rejectResult.voteCount).toBeUndefined();
      expect(rejectResult.requiredVotes).toBeUndefined();
      expect(github.contentOf(branch, "Zevachim 2a")["Zevachim 2a:2"]).toBeUndefined();
    });
  });
});
