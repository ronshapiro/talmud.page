import * as aiEditsModule from "../precomputed/ai_edits";
import * as modernHebrewEditsModule from "../precomputed/modern_hebrew_edits";
import * as contextUsageLog from "../precomputed/rsi_state/context_usage_log";
import * as generationRecordModule from "../precomputed/rsi_state/generation_record";
import * as pageSkeleton from "../precomputed/rsi_state/page_skeleton";
import * as agentRunner from "./agent_runner";
import {CommentaryCandidate} from "./commentary_candidates";
import {
  collectEnglishChangesFromPaths,
  formatEnglishChangePrHighlights,
} from "./modern_hebrew_pr_highlights";
import {
  ModernHebrewGenerationOutput,
  rashiTosafotModernHebrewTask,
  saveModernHebrewOutput,
  TASK_TYPE,
  validateModernHebrewOutput,
} from "./rashi_tosafot_modern_hebrew";
import {runCritiqueAgentCall, runGenerateAgentCall} from "./rsi_task_engine";

function makeCandidate(overrides: Partial<CommentaryCandidate> = {}): CommentaryCandidate {
  return {
    page: "Berakhot 2a",
    book: "Berakhot",
    section: "2a",
    ref: "Rashi on Berakhot 2a:1:1",
    commentator: "Rashi",
    hebrewSource: "מתני' כ\"א תקיעות מפרש להו בפ' החליל",
    ...overrides,
  };
}

const VALID_MODERN_HEBREW = (
  '<strong class="dibur-hamatchil">מַתְנִיתִין</strong> (המשנה) - '
  + "<b>עֶשְׂרִים וְאַחַת תְּקִיעוֹת</b>, הגמרא <b>מְפָרֵשׁ לְהוּ</b> (מפרשת אותן) "
  + "<b>בְּפֶרֶק הֶחָלִיל</b>:"
);

describe("validateModernHebrewOutput", () => {
  test("accepts Steinsaltz-style modern Hebrew with vocalized source words and unvocalized expansions", () => {
    const result = validateModernHebrewOutput(
      makeCandidate(),
      {modernHebrew: VALID_MODERN_HEBREW},
      "Existing English.",
    );
    expect(result).toEqual({valid: true});
  });

  test("allows vocalizing occasional ambiguous or obscure words inside explanations", () => {
    const withOneAmbiguousWord = (
      '<strong class="dibur-hamatchil">חֲלָבִים</strong> - '
      + "כלומר חֵלֶב של כל הקרבנות ולא חָלָב רגיל, והדבר ברור לגמרי מתוך ההקשר של הסוגיה:"
    );
    const result = validateModernHebrewOutput(
      makeCandidate(),
      {modernHebrew: withOneAmbiguousWord},
      "Existing English.",
    );
    expect(result).toEqual({valid: true});
  });

  test("rejects missing or non-Hebrew modernHebrew field", () => {
    expect(validateModernHebrewOutput(makeCandidate(), {modernHebrew: ""}, "").valid).toBe(false);
    expect(validateModernHebrewOutput(
      makeCandidate(), {modernHebrew: "<b>English only</b>"}, "").valid,
    ).toBe(false);
  });

  test("rejects <abbr> and <span class=\"explanation\"> tags", () => {
    const withAbbr = validateModernHebrewOutput(
      makeCandidate(),
      {modernHebrew: '<strong class="dibur-hamatchil">מַתְנִיתִין</strong> - <abbr title="בפרק">בפ\'</abbr>:'},
      "",
    );
    expect(withAbbr.valid).toBe(false);
    expect(withAbbr.reason).toContain("Do not use <abbr>");

    const withExplanationSpan = validateModernHebrewOutput(
      makeCandidate(),
      {modernHebrew: '<strong class="dibur-hamatchil">מַתְנִיתִין</strong> - <span class="explanation">הגמרא</span>:'},
      "",
    );
    expect(withExplanationSpan.valid).toBe(false);
    expect(withExplanationSpan.reason).toContain('Do not use <span class="explanation">');
  });

  test("rejects unclosed <b> or <strong> tags and missing bold source spans", () => {
    expect(validateModernHebrewOutput(
      makeCandidate(),
      {modernHebrew: "<b>מַתְנִיתִין - תְּקִיעוֹת"},
      "",
    ).valid).toBe(false);

    expect(validateModernHebrewOutput(
      makeCandidate(),
      {modernHebrew: "מַתְנִיתִין - עֶשְׂרִים וְאַחַת תְּקִיעוֹת"},
      "",
    ).valid).toBe(false);
  });

  test("rejects unvocalized source words inside <b> or <strong class=\"dibur-hamatchil\">", () => {
    const unvocalizedSource = (
      '<strong class="dibur-hamatchil">מַתְנִיתִין</strong> - <b>עשרים ואחת תְּקִיעוֹת</b>, הגמרא מפרשת:'
    );
    const result = validateModernHebrewOutput(
      makeCandidate(),
      {modernHebrew: unvocalizedSource},
      "",
    );
    expect(result.valid).toBe(false);
    expect(result.reason).toContain("Unvocalized source word(s): עשרים, ואחת");
  });

  test("rejects wholesale-vocalized explanation text outside source spans", () => {
    const overVocalizedExplanation = (
      '<strong class="dibur-hamatchil">מַתְנִיתִין</strong> - '
      + "הַגְּמָרָא מְפָרֶשֶׁת אֶת הַדְּבָרִים הָאֵלֶּה בְּאוֹפֶן בָּרוּר:"
    );
    const result = validateModernHebrewOutput(
      makeCandidate(),
      {modernHebrew: overVocalizedExplanation},
      "",
    );
    expect(result.valid).toBe(false);
    expect(result.reason).toContain("Too many explanation/expansion words outside bold source tags are vocalized");
  });

  test("validates paired updatedEnglish and englishChangeReason fields", () => {
    const missingReason = validateModernHebrewOutput(
      makeCandidate(),
      {modernHebrew: VALID_MODERN_HEBREW, updatedEnglish: "Corrected English."},
      "Existing English.",
    );
    expect(missingReason.valid).toBe(false);
    expect(missingReason.reason).toContain("englishChangeReason");

    const missingEnglish = validateModernHebrewOutput(
      makeCandidate(),
      {modernHebrew: VALID_MODERN_HEBREW, englishChangeReason: "Old English was wrong."},
      "Existing English.",
    );
    expect(missingEnglish.valid).toBe(false);
    expect(missingEnglish.reason).toContain("updatedEnglish");

    const unchangedEnglish = validateModernHebrewOutput(
      makeCandidate(),
      {
        modernHebrew: VALID_MODERN_HEBREW,
        updatedEnglish: "Existing English.",
        englishChangeReason: "No actual diff",
      },
      "Existing English.",
    );
    expect(unchangedEnglish.valid).toBe(false);
    expect(unchangedEnglish.reason).toContain("identical to the existing English");

    const validCorrection = validateModernHebrewOutput(
      makeCandidate(),
      {
        modernHebrew: VALID_MODERN_HEBREW,
        updatedEnglish: '<strong class="dibur-hamatchil">The Mishnah</strong> - Corrected [meaning].',
        englishChangeReason: "Existing English inverted the subject and object.",
      },
      "Existing English.",
    );
    expect(validCorrection).toEqual({valid: true});
  });
});

describe("modern Hebrew prompts and reference context", () => {
  test("includes existing punctuated Hebrew and English reference context and static prefix ordering", () => {
    const skeletonSpy = jest.spyOn(pageSkeleton, "buildPageSkeleton").mockReturnValue({
      page: "Berakhot 2a",
      segments: [{ref: "Berakhot 2a:1", commentary: {Rashi: 1}}],
    });
    const aiEditsSpy = jest.spyOn(aiEditsModule, "aiEditsForPage").mockReturnValue({
      "Rashi on Berakhot 2a:1:1": {
        hebrew: '<strong class="dibur-hamatchil">מתני\'</strong> - כ"א תקיעות:',
        english: '<strong class="dibur-hamatchil">Mishnah</strong> - Twenty-one blasts.',
      },
    });
    const listPagesSpy = jest.spyOn(generationRecordModule, "listPagesWithGenerationRecords")
      .mockReturnValue([]);

    try {
      const {prompt} = rashiTosafotModernHebrewTask.buildGenerationPrompt(
        makeCandidate(),
        "Fix vocalization",
      );
      const tasksIndex = prompt.indexOf("## Tasks");
      const examplesIndex = prompt.indexOf("## Worked examples");
      const targetIndex = prompt.indexOf("## Target commentary comment to translate into modern Hebrew");
      const feedbackIndex = prompt.indexOf("Your previous attempt was rejected for this reason");

      expect(tasksIndex).toBeGreaterThan(-1);
      expect(examplesIndex).toBeGreaterThan(tasksIndex);
      expect(targetIndex).toBeGreaterThan(examplesIndex);
      expect(feedbackIndex).toBeGreaterThan(targetIndex);
      expect(prompt).toContain("Steinsaltz");
      expect(prompt).toContain("stay as close to this as possible");
      expect(prompt).toContain('Existing punctuated Hebrew (reference): <strong class="dibur-hamatchil">מתני\'</strong>');
      expect(prompt).toContain("Twenty-one blasts.");

      const continuation = rashiTosafotModernHebrewTask.buildContinuationGenerationPrompt!(
        makeCandidate(),
      );
      expect(continuation.prompt).toContain("Twenty-one blasts.");
    } finally {
      skeletonSpy.mockRestore();
      aiEditsSpy.mockRestore();
      listPagesSpy.mockRestore();
    }
  });

  test("critique prompts check vocalization, abbreviation expansion, and English corrections", () => {
    const aiEditsSpy = jest.spyOn(aiEditsModule, "aiEditsForPage").mockReturnValue({
      "Rashi on Berakhot 2a:1:1": {
        english: "Old English.",
      },
    });
    try {
      const output: ModernHebrewGenerationOutput = {
        modernHebrew: VALID_MODERN_HEBREW,
        updatedEnglish: "New English.",
        englishChangeReason: "Fixed mistranslation of דוכתא.",
      };
      const {prompt} = rashiTosafotModernHebrewTask.buildCritiquePrompt!(makeCandidate(), output);
      expect(prompt).toContain("Existing English: Old English.");
      expect(prompt).toContain("Proposed updated English: New English.");
      expect(prompt).toContain("English change reason: Fixed mistranslation of דוכתא.");

      const continuation = rashiTosafotModernHebrewTask.buildContinuationCritiquePrompt!(
        makeCandidate(),
        output,
      );
      expect(continuation.prompt).toContain("Proposed updated English: New English.");
    } finally {
      aiEditsSpy.mockRestore();
    }
  });
});

describe("saveModernHebrewOutput and English correction PR highlights", () => {
  test("writes only modern Hebrew store when English is unchanged", () => {
    const writeModernHebrewSpy = jest.spyOn(modernHebrewEditsModule, "writeModernHebrewEdit")
      .mockImplementation(() => {});
    const writeAiEditSpy = jest.spyOn(aiEditsModule, "writeAiEdit")
      .mockImplementation(() => {});
    const aiEditsSpy = jest.spyOn(aiEditsModule, "aiEditsForPage").mockReturnValue({
      "Rashi on Berakhot 2a:1:1": {
        hebrew: "מקור:",
        english: "Existing English.",
        approved: "ron@talmud.page",
      },
    });

    try {
      saveModernHebrewOutput(makeCandidate(), {
        output: {modernHebrew: VALID_MODERN_HEBREW},
        model: "gemini-helium-medium",
        costUsd: 0.01,
        contextRefsUsed: [],
      });

      expect(writeModernHebrewSpy).toHaveBeenCalledWith(
        "Berakhot 2a",
        "Rashi on Berakhot 2a:1:1",
        {
          modernHebrew: VALID_MODERN_HEBREW,
          status: "pending",
          model: "gemini-helium-medium",
        },
      );
      expect(writeAiEditSpy).not.toHaveBeenCalled();
    } finally {
      writeModernHebrewSpy.mockRestore();
      writeAiEditSpy.mockRestore();
      aiEditsSpy.mockRestore();
    }
  });

  test("records englishCorrection and updates ai_additions while preserving Hebrew when English changes", () => {
    const writeModernHebrewSpy = jest.spyOn(modernHebrewEditsModule, "writeModernHebrewEdit")
      .mockImplementation(() => {});
    const writeAiEditSpy = jest.spyOn(aiEditsModule, "writeAiEdit")
      .mockImplementation(() => {});
    const aiEditsSpy = jest.spyOn(aiEditsModule, "aiEditsForPage").mockReturnValue({
      "Rashi on Berakhot 2a:1:1": {
        hebrew: "מקור מפוסק:",
        english: "Wrong English.",
        approved: "ron@talmud.page",
        model: "old-model",
      },
    });

    try {
      saveModernHebrewOutput(makeCandidate(), {
        output: {
          modernHebrew: VALID_MODERN_HEBREW,
          updatedEnglish: "Fixed English.",
          englishChangeReason: "Old translation missed negation.",
        },
        model: "gemini-helium-medium",
        costUsd: 0.02,
        contextRefsUsed: [],
      });

      expect(writeModernHebrewSpy).toHaveBeenCalledWith(
        "Berakhot 2a",
        "Rashi on Berakhot 2a:1:1",
        {
          modernHebrew: VALID_MODERN_HEBREW,
          status: "pending",
          model: "gemini-helium-medium",
          englishCorrection: {
            previousEnglish: "Wrong English.",
            updatedEnglish: "Fixed English.",
            reason: "Old translation missed negation.",
          },
        },
      );
      expect(writeAiEditSpy).toHaveBeenCalledWith(
        "Berakhot 2a",
        "Rashi on Berakhot 2a:1:1",
        {
          hebrew: "מקור מפוסק:",
          english: "Fixed English.",
          status: "pending",
          model: "gemini-helium-medium",
        },
      );
    } finally {
      writeModernHebrewSpy.mockRestore();
      writeAiEditSpy.mockRestore();
      aiEditsSpy.mockRestore();
    }
  });

  test("formatEnglishChangePrHighlights returns undefined when no English was changed", () => {
    const highlights = formatEnglishChangePrHighlights(
      ["precomputed/rashi_tosafot_modern_hebrew/Berakhot/2a.json"],
      () => ({
        "Rashi on Berakhot 2a:1:1": {
          modernHebrew: VALID_MODERN_HEBREW,
          status: "pending",
        },
      }),
    );
    expect(highlights).toBeUndefined();
  });

  test("formatEnglishChangePrHighlights produces a loud warning block and title suffix for English changes", () => {
    const changedPaths = [
      "precomputed/rashi_tosafot_modern_hebrew/Berakhot/2a.json",
      "precomputed/ai_additions/Berakhot/2a.json",
    ];
    const readPage = () => ({
      "Rashi on Berakhot 2a:1:1": {
        modernHebrew: VALID_MODERN_HEBREW,
        status: "pending" as const,
        englishCorrection: {
          previousEnglish: "Wrong old English.",
          updatedEnglish: "Accurate new English.",
          reason: "The previous English mistranslated the Aramaic verb.",
        },
      },
      "Rashi on Berakhot 2a:1:2": {
        modernHebrew: VALID_MODERN_HEBREW,
        status: "pending" as const,
      },
    });

    const collected = collectEnglishChangesFromPaths(changedPaths, readPage);
    expect(collected.changes).toHaveLength(1);
    expect(collected.unattributedAiAdditionPaths).toEqual([]);

    const highlights = formatEnglishChangePrHighlights(changedPaths, readPage);
    expect(highlights?.titleSuffix).toBe("[⚠️ 1 English change]");
    expect(highlights?.markdown).toContain("> [!WARNING]");
    expect(highlights?.markdown).toContain("EXISTING ENGLISH TRANSLATIONS WERE MODIFIED (1 English change)");
    expect(highlights?.markdown).toContain("`Rashi on Berakhot 2a:1:1` (`Berakhot 2a`)");
    expect(highlights?.markdown).toContain("The previous English mistranslated the Aramaic verb.");
    expect(highlights?.markdown).toContain("> Wrong old English.");
    expect(highlights?.markdown).toContain("> Accurate new English.");
  });
});

describe("modern Hebrew agent flow and freshness", () => {
  test("TASK_TYPE is rashi_tosafot_modern_hebrew and checks modern Hebrew store for freshness", () => {
    expect(TASK_TYPE).toBe("rashi_tosafot_modern_hebrew");
    expect(rashiTosafotModernHebrewTask.taskType).toBe("rashi_tosafot_modern_hebrew");

    const readRecordSpy = jest.spyOn(generationRecordModule, "readGenerationRecord")
      .mockReturnValue({
        sourceRefs: ["Rashi on Berakhot 2a:1:1"],
        sourceText: makeCandidate().hebrewSource,
        model: "gemini-helium-medium",
        promptVersion: "v1",
        generatedAt: "2026-12-30T00:00:00.000Z",
        dependsOn: [],
      });
    const readModernSpy = jest.spyOn(modernHebrewEditsModule, "modernHebrewEditsForPage")
      .mockReturnValue({
        "Rashi on Berakhot 2a:1:1": {modernHebrew: VALID_MODERN_HEBREW},
      });

    try {
      expect(rashiTosafotModernHebrewTask.isFresh(makeCandidate())).toBe(true);
      readModernSpy.mockReturnValue(undefined);
      expect(rashiTosafotModernHebrewTask.isFresh(makeCandidate())).toBe(false);
    } finally {
      readRecordSpy.mockRestore();
      readModernSpy.mockRestore();
    }
  });

  test("runGenerateAgentCall and runCritiqueAgentCall restore base64 images", async () => {
    const sampleBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhg"
      + "GAWjR9awAAAABJRU5ErkJggg==";
    const sampleDataUri = `data:image/png;base64,${sampleBase64}`;

    const skeletonSpy = jest.spyOn(pageSkeleton, "buildPageSkeleton").mockReturnValue({
      page: "Berakhot 2a",
      segments: [{ref: "Berakhot 2a:1", commentary: {Rashi: 1}}],
    });
    const listPagesSpy = jest.spyOn(generationRecordModule, "listPagesWithGenerationRecords")
      .mockReturnValue([]);
    const usageSpy = jest.spyOn(contextUsageLog, "recordContextUsage").mockImplementation(() => {});
    const mockRunner = jest.fn()
      .mockResolvedValueOnce({
        text: JSON.stringify({
          modernHebrew: '<strong class="dibur-hamatchil">הַגָּהָה</strong> - <img src="IMAGE_PLACEHOLDER_1"> <b>עַד כָּאן</b>:',
        }),
        model: "gemini-helium-medium",
        costUsd: 0.01,
        toolUses: [],
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({valid: true}),
        model: "gemini-helium-medium",
        costUsd: 0.002,
        toolUses: [],
      });
    const runnerSpy = jest.spyOn(agentRunner, "getAgentRunner").mockReturnValue(mockRunner);

    try {
      const imageCandidate = makeCandidate({
        hebrewSource: `הגה"ה <img src="${sampleDataUri}"> ע"כ`,
      });
      const generated = await runGenerateAgentCall(
        rashiTosafotModernHebrewTask,
        imageCandidate,
        undefined,
        {backend: "agy"},
      );
      expect(mockRunner.mock.calls[0][0]).not.toContain(sampleBase64);
      expect(generated.output.modernHebrew).toContain(sampleDataUri);

      const critique = await runCritiqueAgentCall(
        rashiTosafotModernHebrewTask,
        imageCandidate,
        generated.output,
        {backend: "agy"},
      );
      expect(critique.verdict.valid).toBe(true);
      expect(mockRunner.mock.calls[1][0]).not.toContain(sampleBase64);
    } finally {
      skeletonSpy.mockRestore();
      listPagesSpy.mockRestore();
      usageSpy.mockRestore();
      runnerSpy.mockRestore();
    }
  });
});
