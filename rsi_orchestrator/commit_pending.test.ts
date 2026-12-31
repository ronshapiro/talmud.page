import {
  buildManagedPathsForTask,
  commitAndPushPendingCandidates,
  CommitPendingDeps,
  extractPagesFromPaths,
  FileEditStat,
  formatDiffStatsTable,
  formatPrTitle,
  makeRealCommitPendingDeps,
  mergeFileContent,
  parseDiffStats,
  parseStatusPaths,
  realCommitPendingDeps,
} from "./commit_pending";

describe("parseStatusPaths", () => {
  test("parses plain paths with no special characters", () => {
    expect(parseStatusPaths(" M precomputed/ai_additions/Zevachim.json")).toEqual(
      ["precomputed/ai_additions/Zevachim.json"]);
  });

  // git quotes any path containing a space (verified against a real repo) — every ai_additions
  // path does, since pages are named e.g. "Menachot 87a.json". Missing this parses the quotes
  // themselves as part of the path, which then fails to match any real file.
  test("un-quotes paths git quotes for containing a space", () => {
    expect(parseStatusPaths(' M "precomputed/ai_additions/Menachot 87a.json"')).toEqual(
      ["precomputed/ai_additions/Menachot 87a.json"]);
  });

  test("parses multiple lines, ignoring blank ones", () => {
    const statusOut = [
      ' M "precomputed/ai_additions/Menachot 87a.json"',
      '?? "precomputed/ai_additions/Menachot 87b.json"',
      "",
    ].join("\n");
    expect(parseStatusPaths(statusOut)).toEqual([
      "precomputed/ai_additions/Menachot 87a.json",
      "precomputed/ai_additions/Menachot 87b.json",
    ]);
  });
});

describe("mergeFileContent", () => {
  test("JSON files merge by key union, local winning on a duplicate ref", () => {
    const remote = JSON.stringify({"ref-a": {english: "remote a"}, "ref-b": {english: "b"}});
    const local = JSON.stringify({"ref-a": {english: "local a"}, "ref-c": {english: "c"}});

    const merged = JSON.parse(mergeFileContent("precomputed/ai_additions/Foo.json", remote, local));

    expect(merged).toEqual({
      "ref-a": {english: "local a"},
      "ref-b": {english: "b"},
      "ref-c": {english: "c"},
    });
  });

  test("JSON files with no remote content yet just take the local content", () => {
    const local = JSON.stringify({"ref-a": {english: "a"}});

    const merged = JSON.parse(
      mergeFileContent("precomputed/ai_additions/Foo.json", undefined, local));

    expect(merged).toEqual({"ref-a": {english: "a"}});
  });

  test("jsonl files merge by line union, keeping remote's lines first", () => {
    const remote = '{"ref":"a"}\n{"ref":"b"}\n';
    const local = '{"ref":"b"}\n{"ref":"c"}\n';

    const merged = mergeFileContent("precomputed/rsi_state/context_usage_log.jsonl", remote, local);

    expect(merged).toEqual('{"ref":"a"}\n{"ref":"b"}\n{"ref":"c"}\n');
  });

  test("jsonl files with no remote content yet just take the local lines", () => {
    const local = '{"ref":"a"}\n{"ref":"b"}\n';

    const merged = mergeFileContent(
      "precomputed/rsi_state/context_usage_log.jsonl", undefined, local);

    expect(merged).toEqual('{"ref":"a"}\n{"ref":"b"}\n');
  });
});

describe("extractPagesFromPaths", () => {
  test("extracts unique pages from ai_additions, task output dirs, generation_records, and context_usage_log", () => {
    const paths = [
      "precomputed/ai_additions/Menachot/90a.json",
      "precomputed/ai_additions/Rosh Hashanah/10a.json",
      "precomputed/rashi_tosafot_modern_hebrew/Zevachim/3a.json",
      "precomputed/rsi_state/generation_records/rashi_tosafot_translation/Berakhot/2a.json",
      "precomputed/rsi_state/context_usage_log/rashi_tosafot_translation/Chullin 2b.jsonl",
      "precomputed/rsi_state/context_usage_log.jsonl",
      "precomputed/ai_additions/UnknownBook/1a.json",
      "precomputed/ai_additions/Menachot 90a.json",
      "precomputed/rsi_state/generation_records/rashi_tosafot_translation/Menachot 90a.json",
    ];
    expect(extractPagesFromPaths(paths)).toEqual([
      "Menachot 90a",
      "Rosh Hashanah 10a",
      "Zevachim 3a",
      "Berakhot 2a",
      "Chullin 2b",
    ]);
  });
});

describe("formatPrTitle", () => {
  test("formats title with task, backend, and pages without RSI prefix", () => {
    expect(formatPrTitle("rashi_tosafot_translation", "claude", ["Menachot 90a"]))
      .toBe("rashi_tosafot_translation | claude: Menachot 90a");
  });

  test("merges adjacent pages in title", () => {
    expect(formatPrTitle("rashi_tosafot_translation", "agy", ["Menachot 90a", "Menachot 90b"]))
      .toBe("rashi_tosafot_translation | agy: Menachot 90a-90b");
  });

  test("formats title with multiple tractates", () => {
    expect(formatPrTitle("rashi_tosafot_translation", "claude", ["Menachot 90a", "Menachot 90b", "Chullin 2a"]))
      .toBe("rashi_tosafot_translation | claude: Chullin 2a, Menachot 90a-90b");
  });

  test("handles empty pages", () => {
    expect(formatPrTitle("rashi_tosafot_translation", "claude", []))
      .toBe("rashi_tosafot_translation | claude");
  });

  test("breaks non-contiguous Talmud page ranges in title", () => {
    expect(formatPrTitle("rashi_tosafot_translation", "agy", [
      "Bava Kamma 2a",
      "Bava Kamma 9a",
      "Bava Kamma 9b",
      "Bava Kamma 10a",
      "Bava Kamma 10b",
    ])).toBe("rashi_tosafot_translation | agy: Bava Kamma 2a, 9a-10b");
  });

  test("breaks across gaps in PR 114 pages where 3a and 8a were absent", () => {
    expect(formatPrTitle("rashi_tosafot_translation", "agy", [
      "Bava Kamma 10a",
      "Bava Kamma 2a",
      "Bava Kamma 2b",
      "Bava Kamma 3b",
      "Bava Kamma 4a",
      "Bava Kamma 4b",
      "Bava Kamma 5a",
      "Bava Kamma 5b",
      "Bava Kamma 6a",
      "Bava Kamma 6b",
      "Bava Kamma 7a",
      "Bava Kamma 7b",
      "Bava Kamma 8b",
      "Bava Kamma 9a",
      "Bava Kamma 9b",
    ])).toBe("rashi_tosafot_translation | agy: Bava Kamma 2a-2b, 3b-7b, 8b-10a");
  });

  test("formats contiguous ranges without breaks", () => {
    expect(formatPrTitle("rashi_tosafot_translation", "agy", [
      "Bava Kamma 2a",
      "Bava Kamma 2b",
      "Bava Kamma 3a",
    ])).toBe("rashi_tosafot_translation | agy: Bava Kamma 2a-3a");
  });

  test("truncates gracefully if page list is long", () => {
    const pages = [
      "Menachot 90a", "Chullin 2a", "Shabbat 15a", "Berakhot 2a", "Pesachim 10a",
      "Yoma 20a", "Sukkah 30a",
    ];
    const title = formatPrTitle("rashi_tosafot_translation", "claude", pages);
    expect(title.startsWith("rashi_tosafot_translation | claude: ")).toBe(true);
    expect(title.startsWith("RSI")).toBe(false);
  });
});

describe("parseDiffStats", () => {
  test("parses edit mode (add, delete, modify) and added/deleted lines from numstat fallback", () => {
    const numstat = [
      "15\t2\tprecomputed/ai_additions/Menachot 90a.json",
      "30\t0\t\"precomputed/ai_additions/Chullin 2b.json\"",
      "0\t10\tprecomputed/ai_additions/Deleted.json",
      "",
    ].join("\n");
    const nameStatus = [
      "M\tprecomputed/ai_additions/Menachot 90a.json",
      "A\t\"precomputed/ai_additions/Chullin 2b.json\"",
      "D\tprecomputed/ai_additions/Deleted.json",
      "",
    ].join("\n");

    const stats = parseDiffStats(numstat, nameStatus);
    expect(stats).toEqual([
      {
        path: "precomputed/ai_additions/Chullin 2b.json",
        mode: "add",
        addedLines: 30,
        modifiedLines: 0,
        deletedLines: 0,
      },
      {
        path: "precomputed/ai_additions/Deleted.json",
        mode: "delete",
        addedLines: 0,
        modifiedLines: 0,
        deletedLines: 10,
      },
      {
        path: "precomputed/ai_additions/Menachot 90a.json",
        mode: "modify",
        addedLines: 15,
        modifiedLines: 0,
        deletedLines: 2,
      },
    ]);
  });

  test("parses unified diff -U0 and accurately extracts added, modified, and deleted lines", () => {
    const diff = [
      "diff --git a/precomputed/ai_additions/Menachot 90a.json b/precomputed/ai_additions/Menachot 90a.json",
      "--- a/precomputed/ai_additions/Menachot 90a.json",
      "+++ b/precomputed/ai_additions/Menachot 90a.json",
      // 2 lines replaced with 5 lines -> 2 modified, 3 added, 0 deleted
      "@@ -10,2 +10,5 @@",
      "-old1",
      "-old2",
      "+new1",
      "+new2",
      "+new3",
      "+new4",
      "+new5",
      // 4 lines replaced with 1 line -> 1 modified, 0 added, 3 deleted
      "@@ -30,4 +33 @@",
      "-del1",
      "-del2",
      "-del3",
      "-del4",
      "+rep1",
      // 1 line replaced with 1 line (single line format) -> 1 modified, 0 added, 0 deleted
      "@@ -50 +49 @@",
      "-single_old",
      "+single_new",
      // 2 lines purely deleted -> 0 modified, 0 added, 2 deleted
      "@@ -70,2 +69,0 @@",
      "-gone1",
      "-gone2",
      "diff --git a/precomputed/ai_additions/Chullin 2b.json b/precomputed/ai_additions/Chullin 2b.json",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/precomputed/ai_additions/Chullin 2b.json",
      // Pure addition in new file -> 30 added, 0 modified, 0 deleted
      "@@ -0,0 +1,30 @@",
      "+line",
      "diff --git a/precomputed/ai_additions/Deleted.json b/precomputed/ai_additions/Deleted.json",
      "deleted file mode 100644",
      "--- a/precomputed/ai_additions/Deleted.json",
      "+++ /dev/null",
      // Pure deletion in deleted file -> 0 added, 0 modified, 10 deleted
      "@@ -1,10 +0,0 @@",
      "-line",
      "",
    ].join("\n");

    const nameStatus = [
      "M\tprecomputed/ai_additions/Menachot 90a.json",
      "A\tprecomputed/ai_additions/Chullin 2b.json",
      "D\tprecomputed/ai_additions/Deleted.json",
      "",
    ].join("\n");

    const stats = parseDiffStats(diff, nameStatus);
    expect(stats).toEqual([
      {
        path: "precomputed/ai_additions/Chullin 2b.json",
        mode: "add",
        addedLines: 30,
        modifiedLines: 0,
        deletedLines: 0,
      },
      {
        path: "precomputed/ai_additions/Deleted.json",
        mode: "delete",
        addedLines: 0,
        modifiedLines: 0,
        deletedLines: 10,
      },
      {
        path: "precomputed/ai_additions/Menachot 90a.json",
        mode: "modify",
        // Menachot 90a:
        // Hunk 1: 2 mod, 3 add, 0 del
        // Hunk 2: 1 mod, 0 add, 3 del
        // Hunk 3: 1 mod, 0 add, 0 del
        // Hunk 4: 0 mod, 0 add, 2 del
        // Total: addedLines = 3, modifiedLines = 4, deletedLines = 5
        addedLines: 3,
        modifiedLines: 4,
        deletedLines: 5,
      },
    ]);
  });

  test("handles quoted file paths with special characters and files with no line changes", () => {
    const diff = [
      "diff --git \"a/precomputed/ai_additions/Special\\\"Page.json\" \"b/precomputed/ai_additions/Special\\\"Page.json\"",
      "--- \"a/precomputed/ai_additions/Special\\\"Page.json\"",
      "+++ \"b/precomputed/ai_additions/Special\\\"Page.json\"",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "",
    ].join("\n");

    const nameStatus = [
      "M\t\"precomputed/ai_additions/Special\\\"Page.json\"",
      "M\tprecomputed/ai_additions/Unchanged.json",
      "",
    ].join("\n");

    const stats = parseDiffStats(diff, nameStatus);
    expect(stats).toEqual([
      {
        path: "precomputed/ai_additions/Special\"Page.json",
        mode: "modify",
        addedLines: 0,
        modifiedLines: 1,
        deletedLines: 0,
      },
      {
        path: "precomputed/ai_additions/Unchanged.json",
        mode: "modify",
        addedLines: 0,
        modifiedLines: 0,
        deletedLines: 0,
      },
    ]);
  });
});

describe("formatDiffStatsTable", () => {
  test("generates rich markdown table with headers, modes, line counts including modified, and totals", () => {
    const stats: FileEditStat[] = [
      {
        path: "precomputed/ai_additions/Menachot 90a.json",
        mode: "modify",
        addedLines: 15,
        modifiedLines: 3,
        deletedLines: 2,
      },
      {
        path: "precomputed/ai_additions/Chullin 2b.json",
        mode: "add",
        addedLines: 30,
        modifiedLines: 0,
        deletedLines: 0,
      },
    ];

    const table = formatDiffStatsTable(stats);
    expect(table).toContain("### File Changes");
    expect(table).not.toContain("RSI");
    expect(table).toContain("| File | Mode | Added Lines | Modified Lines | Deleted Lines |");
    expect(table).toContain("| `precomputed/ai_additions/Menachot 90a.json` | modify | +15 | ~3 | -2 |");
    expect(table).toContain("| `precomputed/ai_additions/Chullin 2b.json` | add | +30 | ~0 | -0 |");
    expect(table).toContain("| **Total** | | **+45** | **~3** | **-2** |");
  });
});

function fakeDeps(overrides: Partial<CommitPendingDeps> = {}): CommitPendingDeps {
  return {
    gitStatusPorcelain: async () => " M precomputed/ai_additions/Zevachim/16a.json",
    currentBranch: async () => "rsi-feature-branch",
    findOpenPr: async () => undefined,
    commitPendingState: async (_message: string) => true,
    push: async () => {},
    openPr: async () => {},
    ...overrides,
  };
}

describe("commitAndPushPendingCandidates", () => {
  test("no-ops when nothing changed under the managed paths", async () => {
    const commitPendingState = jest.fn();
    await commitAndPushPendingCandidates("msg", fakeDeps({
      gitStatusPorcelain: async () => "",
      commitPendingState,
    }));

    expect(commitPendingState).not.toHaveBeenCalled();
  });

  test("throws error if run on base branch", async () => {
    await expect(commitAndPushPendingCandidates("msg", fakeDeps({
      currentBranch: async () => "base",
    }))).rejects.toThrow('Cannot commit pending candidates directly to "base"');
  });

  test("throws error if run on detached HEAD", async () => {
    await expect(commitAndPushPendingCandidates("msg", fakeDeps({
      currentBranch: async () => "HEAD",
    }))).rejects.toThrow('Cannot commit pending candidates directly to "HEAD"');
  });

  test("commits, pushes, and opens PR with task, backend, and pages in title", async () => {
    const commitPendingState = jest.fn(async (_message: string) => true);
    const push = jest.fn();
    const openPr = jest.fn(async (_branch: string, _title: string, _body: string) => 123);
    const getCurrentHeadSha = jest.fn()
      .mockResolvedValueOnce("sha1")
      .mockResolvedValueOnce("sha2");
    const getDiffStats = jest.fn(async () => ({
      diff: [
        "diff --git a/precomputed/ai_additions/Zevachim/16a.json b/precomputed/ai_additions/Zevachim/16a.json",
        "--- a/precomputed/ai_additions/Zevachim/16a.json",
        "+++ b/precomputed/ai_additions/Zevachim/16a.json",
        "@@ -1,2 +1,10 @@",
        "-old1",
        "-old2",
        "+new1",
        "+new2",
        "+new3",
        "+new4",
        "+new5",
        "+new6",
        "+new7",
        "+new8",
        "+new9",
        "+new10",
      ].join("\n"),
      nameStatus: "M\tprecomputed/ai_additions/Zevachim/16a.json\n",
    }));
    const addPrComment = jest.fn();

    await commitAndPushPendingCandidates({
      task: "rashi_tosafot_translation",
      backend: "claude",
      message: "Translate Zevachim 16a",
    }, fakeDeps({
      currentBranch: async () => "rsi-zevachim",
      findOpenPr: async () => undefined,
      commitPendingState,
      push,
      openPr,
      getCurrentHeadSha,
      getDiffStats,
      addPrComment,
    }));

    expect(commitPendingState).toHaveBeenCalledWith("Translate Zevachim 16a");
    expect(push).toHaveBeenCalled();
    expect(openPr).toHaveBeenCalledWith(
      "rsi-zevachim",
      "rashi_tosafot_translation | claude: Zevachim 16a",
      "",
    );
    expect(addPrComment).toHaveBeenCalledWith(
      123,
      expect.stringContaining("| `precomputed/ai_additions/Zevachim/16a.json` | modify | +8 | ~2 | -0 |"),
    );
  });

  test("updates PR title and adds comment when PR is already open", async () => {
    const commitPendingState = jest.fn(async (_message: string) => true);
    const push = jest.fn();
    const openPr = jest.fn();
    const updatePrTitle = jest.fn();
    const getCurrentHeadSha = jest.fn()
      .mockResolvedValueOnce("sha1")
      .mockResolvedValueOnce("sha2");
    const getDiffStats = jest.fn(async () => ({
      numstat: "5\t1\tprecomputed/ai_additions/Zevachim/16a.json\n",
      nameStatus: "M\tprecomputed/ai_additions/Zevachim/16a.json\n",
    }));
    const addPrComment = jest.fn();

    await commitAndPushPendingCandidates({
      task: "rashi_tosafot_translation",
      backend: "claude",
      message: "More candidates",
    }, fakeDeps({
      currentBranch: async () => "rsi-zevachim",
      findOpenPr: async () => ({number: 42, title: "old title"}),
      commitPendingState,
      push,
      openPr,
      updatePrTitle,
      getCurrentHeadSha,
      getDiffStats,
      addPrComment,
    }));

    expect(openPr).not.toHaveBeenCalled();
    expect(updatePrTitle).toHaveBeenCalledWith(
      42,
      "rashi_tosafot_translation | claude: Zevachim 16a",
    );
    expect(addPrComment).toHaveBeenCalledWith(
      42,
      expect.stringContaining("| `precomputed/ai_additions/Zevachim/16a.json` | modify | +5 | ~0 | -1 |"),
    );
  });

  test("formats commit message like PR title when message is omitted", async () => {
    const commitPendingState = jest.fn(async (_message: string) => true);
    const openPr = jest.fn(async (_branch: string, _title: string, _body: string) => 123);

    await commitAndPushPendingCandidates({
      task: "rashi_tosafot_translation",
      backend: "agy",
    }, fakeDeps({
      gitStatusPorcelain: async () => [
        " M precomputed/ai_additions/Pesachim/3b.json",
        " M precomputed/ai_additions/Pesachim/4a.json",
      ].join("\n"),
      currentBranch: async () => "rsi-pesachim",
      commitPendingState,
      openPr,
    }));

    expect(commitPendingState).toHaveBeenCalledWith(
      "rashi_tosafot_translation | agy: Pesachim 3b-4a",
    );
    expect(openPr).toHaveBeenCalledWith(
      "rsi-pesachim",
      "rashi_tosafot_translation | agy: Pesachim 3b-4a",
      "",
    );
  });

  test("uses only current run pages in commit message while PR title uses branch pages", async () => {
    const commitPendingState = jest.fn(async (_message: string) => true);
    const updatePrTitle = jest.fn();

    await commitAndPushPendingCandidates({
      task: "rashi_tosafot_translation",
      backend: "agy",
    }, fakeDeps({
      gitStatusPorcelain: async () => " M precomputed/ai_additions/Zevachim/16b.json",
      currentBranch: async () => "rsi-zevachim",
      findOpenPr: async () => ({number: 42, title: "rashi_tosafot_translation | agy: Zevachim 16a"}),
      commitPendingState,
      updatePrTitle,
      getBranchChangedPaths: async () => [
        "precomputed/ai_additions/Zevachim/16a.json",
        "precomputed/ai_additions/Zevachim/16b.json",
      ],
    }));

    expect(commitPendingState).toHaveBeenCalledWith(
      "rashi_tosafot_translation | agy: Zevachim 16b",
    );
    expect(updatePrTitle).toHaveBeenCalledWith(
      42,
      "rashi_tosafot_translation | agy: Zevachim 16a-16b",
    );
  });

  test("falls back to task and backend in commit message when no pages match", async () => {
    const commitPendingState = jest.fn(async (_message: string) => true);

    await commitAndPushPendingCandidates({
      task: "rashi_tosafot_translation",
      backend: "claude",
    }, fakeDeps({
      gitStatusPorcelain: async () => " M precomputed/rsi_state/context_usage_log.jsonl",
      commitPendingState,
    }));

    expect(commitPendingState).toHaveBeenCalledWith("rashi_tosafot_translation | claude");
  });

  test("does not push or open PR if worktree has nothing to commit", async () => {
    const push = jest.fn();
    const openPr = jest.fn();
    await commitAndPushPendingCandidates("No changes", fakeDeps({
      commitPendingState: async () => false,
      push,
      openPr,
    }));

    expect(push).not.toHaveBeenCalled();
    expect(openPr).not.toHaveBeenCalled();
  });

  test("includes task PR highlights loudly in PR title, body, and batch comment", async () => {
    const commitPendingState = jest.fn(async (_message: string) => true);
    const openPr = jest.fn(async (_branch: string, _title: string, _body: string) => 77);
    const addPrComment = jest.fn();
    const getCurrentHeadSha = jest.fn()
      .mockResolvedValueOnce("sha1")
      .mockResolvedValueOnce("sha2");
    const getDiffStats = jest.fn(async () => ({
      numstat: "10\t2\tprecomputed/rashi_tosafot_modern_hebrew/Berakhot/2a.json\n",
      nameStatus: "M\tprecomputed/rashi_tosafot_modern_hebrew/Berakhot/2a.json\n",
    }));

    await commitAndPushPendingCandidates({
      task: "rashi_tosafot_modern_hebrew",
      backend: "agy",
      prBodyDescription: "Modern Hebrew batch",
      formatPrHighlights: () => ({
        titleSuffix: "[⚠️ 1 English change]",
        markdown: "> [!WARNING]\n> English changed on Rashi on Berakhot 2a:1:1",
      }),
    }, fakeDeps({
      gitStatusPorcelain: async () => " M precomputed/rashi_tosafot_modern_hebrew/Berakhot/2a.json",
      commitPendingState,
      openPr,
      addPrComment,
      getCurrentHeadSha,
      getDiffStats,
    }));

    expect(commitPendingState).toHaveBeenCalledWith(
      "rashi_tosafot_modern_hebrew | agy: Berakhot 2a [⚠️ 1 English change]",
    );
    expect(openPr).toHaveBeenCalledWith(
      "rsi-feature-branch",
      "rashi_tosafot_modern_hebrew | agy: Berakhot 2a [⚠️ 1 English change]",
      expect.stringContaining("> [!WARNING]\n> English changed on Rashi on Berakhot 2a:1:1"),
    );
    expect(addPrComment).toHaveBeenCalledWith(
      77,
      expect.stringContaining("> [!WARNING]\n> English changed on Rashi on Berakhot 2a:1:1"),
    );
    expect(addPrComment).toHaveBeenCalledWith(
      77,
      expect.stringContaining("### File Changes"),
    );
  });

  test("updates existing PR body when branch highlights change", async () => {
    const updatePrTitle = jest.fn();
    const updatePrBody = jest.fn();
    const addPrComment = jest.fn();

    await commitAndPushPendingCandidates({
      task: "rashi_tosafot_modern_hebrew",
      backend: "agy",
      prBodyDescription: "Modern Hebrew batch",
      formatPrHighlights: () => ({
        titleSuffix: "[⚠️ 2 English changes]",
        markdown: "> [!WARNING]\n> 2 English translations modified",
      }),
    }, fakeDeps({
      gitStatusPorcelain: async () => " M precomputed/rashi_tosafot_modern_hebrew/Berakhot/2b.json",
      findOpenPr: async () => ({
        number: 88,
        title: "rashi_tosafot_modern_hebrew | agy: Berakhot 2a",
        body: "Modern Hebrew batch",
      }),
      getBranchChangedPaths: async () => [
        "precomputed/rashi_tosafot_modern_hebrew/Berakhot/2a.json",
        "precomputed/rashi_tosafot_modern_hebrew/Berakhot/2b.json",
      ],
      updatePrTitle,
      updatePrBody,
      addPrComment,
    }));

    expect(updatePrTitle).toHaveBeenCalledWith(
      88,
      "rashi_tosafot_modern_hebrew | agy: Berakhot 2a-2b [⚠️ 2 English changes]",
    );
    expect(updatePrBody).toHaveBeenCalledWith(
      88,
      expect.stringContaining("> [!WARNING]\n> 2 English translations modified"),
    );
    expect(addPrComment).toHaveBeenCalledWith(
      88,
      "> [!WARNING]\n> 2 English translations modified",
    );
  });

  test("omits separator when PR highlights are present without a base description", async () => {
    const openPr = jest.fn(async (_branch: string, _title: string, _body: string) => 99);

    await commitAndPushPendingCandidates({
      task: "rashi_tosafot_modern_hebrew",
      backend: "agy",
      formatPrHighlights: () => ({
        titleSuffix: "[⚠️ 1 English change]",
        markdown: "> [!WARNING]\n> English changed",
      }),
    }, fakeDeps({
      gitStatusPorcelain: async () => " M precomputed/rashi_tosafot_modern_hebrew/Berakhot/2a.json",
      openPr,
    }));

    expect(openPr).toHaveBeenCalledWith(
      "rsi-feature-branch",
      "rashi_tosafot_modern_hebrew | agy: Berakhot 2a [⚠️ 1 English change]",
      "> [!WARNING]\n> English changed",
    );
  });
});

describe("buildManagedPathsForTask", () => {
  test("namespaces generation_records and context_usage_log by taskType", () => {
    expect(buildManagedPathsForTask(
      "rashi_tosafot_modern_hebrew",
      ["precomputed/rashi_tosafot_modern_hebrew"],
      false,
    )).toEqual([
      "precomputed/rashi_tosafot_modern_hebrew",
      "precomputed/rsi_state/generation_records/rashi_tosafot_modern_hebrew",
      "precomputed/rsi_state/context_usage_log/rashi_tosafot_modern_hebrew",
    ]);
  });

  test("includes api_request_handler test data when ai_additions is managed", () => {
    expect(buildManagedPathsForTask(
      "rashi_tosafot_modern_hebrew",
      ["precomputed/rashi_tosafot_modern_hebrew", "precomputed/ai_additions"],
      false,
    )).toEqual([
      "precomputed/rashi_tosafot_modern_hebrew",
      "precomputed/ai_additions",
      "precomputed/rsi_state/generation_records/rashi_tosafot_modern_hebrew",
      "precomputed/rsi_state/context_usage_log/rashi_tosafot_modern_hebrew",
      "test_data/api_request_handler",
    ]);
  });
});

describe("makeRealCommitPendingDeps", () => {
  test("constructs an object satisfying CommitPendingDeps", () => {
    const deps = makeRealCommitPendingDeps({debug: true});
    expect(typeof deps.gitStatusPorcelain).toBe("function");
    expect(typeof deps.currentBranch).toBe("function");
    expect(typeof deps.findOpenPr).toBe("function");
    expect(typeof deps.commitPendingState).toBe("function");
    expect(typeof deps.push).toBe("function");
    expect(typeof deps.openPr).toBe("function");
  });

  test("invokes updateApiRequestHandlerTests when committing pending state", async () => {
    const updateApiRequestHandlerTests = jest.fn(async () => {});
    const commitPendingDependencies = makeRealCommitPendingDeps({
      debug: false,
      managedPaths: ["__nonexistent_test_managed_path__"],
      updateApiRequestHandlerTests,
    });
    const committed = await commitPendingDependencies.commitPendingState("Test commit message");
    expect(committed).toBe(false);
    expect(updateApiRequestHandlerTests).toHaveBeenCalledTimes(1);
  });

  test("realCommitPendingDeps is initialized with default options", () => {
    expect(typeof realCommitPendingDeps.gitStatusPorcelain).toBe("function");
  });
});
