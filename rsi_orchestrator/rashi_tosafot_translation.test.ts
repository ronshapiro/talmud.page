import * as aiEditsModule from "../precomputed/ai_edits";
import {Edit} from "../precomputed/ai_edits";
import * as contextUsageLog from "../precomputed/rsi_state/context_usage_log";
import * as generationRecordModule from "../precomputed/rsi_state/generation_record";
import * as modelRouting from "../precomputed/rsi_state/model_routing";
import * as pageSkeleton from "../precomputed/rsi_state/page_skeleton";
import * as agentRunner from "./agent_runner";
import {CommentaryCandidate} from "./commentary_candidates";
import {
  continuationCritiquePrompt,
  continuationGenerationPrompt,
  critiquePrompt,
  critiqueViaAgent,
  extractHebrewWordsForVerification,
  generationPrompt,
  generateViaAgent,
  isFreshTranslation,
  rashiTosafotTranslationTask,
  recordGenerationForCandidate,
  recordNeedsHumanForCandidate,
  TASK_TYPE,
  validateTranslationEdit,
  verifyProposedHebrewWording,
} from "./rashi_tosafot_translation";
import {
  DEFAULT_MAX_GENERATION_ATTEMPTS,
  generateWithSelfCritique,
} from "./rsi_task_engine";
import {CritiqueOutcome, GeneratedOutput} from "./rsi_task_types";

function candidate(overrides: Partial<CommentaryCandidate> = {}): CommentaryCandidate {
  return {
    page: "Zevachim 2a",
    book: "Zevachim",
    section: "2a",
    ref: "Rashi on Zevachim 2a:1:1",
    commentator: "Rashi",
    hebrewSource: "מקור",
    ...overrides,
  };
}

function generated(overrides: Partial<GeneratedOutput<Edit>> = {}): GeneratedOutput<Edit> {
  return {
    output: {hebrew: "מקור.", english: "source"},
    model: "claude-sonnet-5",
    costUsd: 0.01,
    contextRefsUsed: [],
    ...overrides,
  };
}

const validOutcome: CritiqueOutcome = {
  verdict: {valid: true, reason: "looks good"},
  costUsd: 0.002,
  contextRefsUsed: [],
};

describe("verifyProposedHebrewWording", () => {
  const sourceHebrew = 'מתני\' כ"א תקיעות מפרש להו בפ\' החליל';

  test("accepts valid punctuation additions with unchanged Hebrew wording", () => {
    const proposedHebrew = '<strong class="dibur-hamatchil">מתני\'</strong> - כ"א תקיעות, מפרש להו בפ\' החליל:';
    expect(verifyProposedHebrewWording(sourceHebrew, proposedHebrew).valid).toBe(true);
  });

  test("accepts valid <abbr title=\"...\"> abbreviation expansions", () => {
    const proposedHebrew = '<strong class="dibur-hamatchil">מתני\'</strong> - '
      + '<abbr title="עשרים ואחת">כ"א</abbr> תקיעות, מפרש להו <abbr title="בפרק">בפ\'</abbr> החליל:';
    expect(verifyProposedHebrewWording(sourceHebrew, proposedHebrew).valid).toBe(true);
  });

  test("accepts valid <span class=\"explanation\">...</span> contextual additions", () => {
    const proposedHebrew = '<strong class="dibur-hamatchil">מתני\'</strong> - '
      + 'כ"א תקיעות, <span class="explanation">הגמרא</span> מפרש להו בפ\' החליל:';
    expect(verifyProposedHebrewWording(sourceHebrew, proposedHebrew).valid).toBe(true);
  });

  test("accepts preserving square brackets that appear in the source Hebrew text", () => {
    const sourceWithBrackets = 'כסותו - ר"ח גריס כסתו כדתנן במסכת [כלים] (פכ"ח מ"ה)';
    const proposedWithBrackets = '<strong class="dibur-hamatchil">כסותו</strong> - '
      + '<abbr title="רבינו חננאל">ר"ח</abbr> גריס כסתו, כדתנן במסכת [כלים] (פכ"ח מ"ה):';
    expect(verifyProposedHebrewWording(sourceWithBrackets, proposedWithBrackets).valid).toBe(true);
  });

  test("accepts valid combination of <abbr> and <span class=\"explanation\">", () => {
    const proposedHebrew = '<strong class="dibur-hamatchil">מתני\'</strong> - '
      + '<abbr title="עשרים ואחת">כ"א</abbr> תקיעות, <span class="explanation">הגמרא</span> '
      + 'מפרש להו <abbr title="בפרק">בפ\'</abbr> החליל:';
    expect(verifyProposedHebrewWording(sourceHebrew, proposedHebrew).valid).toBe(true);
  });

  test("rejects when Hebrew words are modified outside of explanations", () => {
    const proposedHebrew = '<strong class="dibur-hamatchil">מתני\'</strong> - כ"א תקיעות, מפרש להו בפרק החליל:';
    const verification = verifyProposedHebrewWording(sourceHebrew, proposedHebrew);
    expect(verification.valid).toBe(false);
    expect(verification.reason).toContain(
      "Proposed Hebrew modified the source text outside of <span class=\"explanation\">");
  });

  test("includes the first mismatched word snippet", () => {
    const verification = verifyProposedHebrewWording(
      "אחד שניים שלוש ארבע חמש",
      "אחד שניים שבע ארבע חמש",
    );
    expect(verification.valid).toBe(false);
    expect(verification.reason).toContain("First mismatch at word 3");
    expect(verification.reason).toContain('expected "אחד שניים שלוש ארבע חמש"');
    expect(verification.reason).toContain('got "אחד שניים שבע ארבע חמש"');
  });

  test("rejects unclosed <span class=\"explanation\"> tags", () => {
    const proposedHebrew = 'מתני\' כ"א תקיעות <span class="explanation">הגמרא מפרש להו בפ\' החליל:';
    const verification = verifyProposedHebrewWording(sourceHebrew, proposedHebrew);
    expect(verification.valid).toBe(false);
    expect(verification.reason).toContain('Unclosed <span class="explanation"> tag');
  });

  test("rejects mismatched or missing-title <abbr> tags", () => {
    const mismatched = verifyProposedHebrewWording(
      sourceHebrew,
      '<abbr title="מתניתין">מתני\' כ"א תקיעות מפרש להו בפ\' החליל:',
    );
    expect(mismatched.valid).toBe(false);
    expect(mismatched.reason).toContain("Mismatched <abbr> tags");

    const missingTitle = verifyProposedHebrewWording(
      sourceHebrew,
      '<abbr>מתני\'</abbr> כ"א תקיעות מפרש להו בפ\' החליל:',
    );
    expect(missingTitle.valid).toBe(false);
    expect(missingTitle.reason).toContain("Missing title attribute in <abbr> tag");
  });

  test("rejects <abbr> tags around וגו', וכו', כו', הקב\"ה, רש\"י, or חז\"ל", () => {
    for (const badAbbreviation of [
      {source: "מתני' וגו'", proposed: "מתני' <abbr title=\"וגומר\">וגו'</abbr>"},
      {source: "מתני' וכו'", proposed: "מתני' <abbr title=\"וכולי\">וכו'</abbr>"},
      {source: "מתני' כו'", proposed: "מתני' <abbr title=\"כולי\">כו'</abbr>"},
      {source: 'אמר הקב"ה', proposed: 'אמר <abbr title="הקדוש ברוך הוא">הקב"ה</abbr>'},
      {source: 'פירש רש"י', proposed: 'פירש <abbr title="רבי שלמה יצחקי">רש"י</abbr>'},
    ]) {
      const verification = verifyProposedHebrewWording(
        badAbbreviation.source, badAbbreviation.proposed);
      expect(verification.valid).toBe(false);
      expect(verification.reason).toContain("Do not wrap וגו', וכו'");
    }
  });

  test("accepts <abbr> tags around ע\"ה, פ\"ק, and counts", () => {
    expect(verifyProposedHebrewWording(
      'משה רבינו ע"ה אמר',
      'משה רבינו <abbr title="עליו השלום">ע"ה</abbr> אמר:',
    ).valid).toBe(true);
    expect(verifyProposedHebrewWording(
      'דתנן בפ"ק דמגילה',
      'דתנן <abbr title="בפרק קמא">בפ"ק</abbr> דמגילה:',
    ).valid).toBe(true);
    expect(verifyProposedHebrewWording(
      "קודם ז' ימים",
      'קודם <abbr title="שבעת">ז\'</abbr> ימים:',
    ).valid).toBe(true);
  });

  test("rejects bracketed explanations or word-boundary errors", () => {
    expect(verifyProposedHebrewWording(
      sourceHebrew,
      'מתני\' כ"א תקיעות [הגמרא] מפרש להו בפ\' החליל:',
    ).valid).toBe(false);
    expect(verifyProposedHebrewWording(
      sourceHebrew,
      '<strong class="dibur-hamatchil">מתני\'</strong> - כ"אתקיעות, מפרש להו בפ\' החליל:',
    ).valid).toBe(false);
    expect(verifyProposedHebrewWording(
      sourceHebrew,
      '<strong class="dibur-hamatchil">מתני\'</strong> - כ"א תקי עות, מפרש להו בפ\' החליל:',
    ).valid).toBe(false);
  });
});

describe("extractHebrewWordsForVerification", () => {
  test("strips HTML tags and explanations while preserving space-delimited Hebrew words", () => {
    const markup = '<strong class="dibur-hamatchil"><abbr title="מתניתין">מתני\'</abbr></strong> - '
      + 'כ"א תקיעות, <span class="explanation">הגמרא</span> מפרש להו <abbr title="בפרק">בפ\'</abbr> החליל:';
    expect(extractHebrewWordsForVerification(markup)).toBe("מתני כא תקיעות מפרש להו בפ החליל");
  });
});

describe("validateTranslationEdit with generateWithSelfCritique", () => {
  test("skips critique and retries when English is missing or Hebrew wording is modified", async () => {
    const generate = jest.fn<Promise<GeneratedOutput<Edit>>, [CommentaryCandidate, string?]>()
      .mockResolvedValueOnce(generated({output: {hebrew: "מקור:"}, costUsd: 0.01}))
      .mockResolvedValueOnce(generated({output: {hebrew: "מילה אחרת", english: "wrong"}, costUsd: 0.01}))
      .mockResolvedValueOnce(generated({output: {hebrew: "מקור:", english: "Source."}, costUsd: 0.01}));
    const critique = jest.fn(async () => validOutcome);

    const result = await generateWithSelfCritique(candidate({hebrewSource: "מקור"}), {
      generate,
      validate: validateTranslationEdit,
      critique,
    });

    expect(result?.output).toEqual({hebrew: "מקור:", english: "Source."});
    expect(generate).toHaveBeenCalledTimes(3);
    expect(generate.mock.calls[1][1]).toContain('Missing required non-empty "english"');
    expect(generate.mock.calls[2][1]).toContain(
      "Proposed Hebrew modified the source text outside of <span class=\"explanation\">");
    expect(critique).toHaveBeenCalledTimes(1);
  });
});

describe("prompts", () => {
  test("generationPrompt places static instructions and skeleton before target comment", () => {
    const buildPageSkeletonSpy = jest.spyOn(pageSkeleton, "buildPageSkeleton").mockReturnValue({
      page: "Menachot 80a",
      segments: [{ref: "Menachot 80a:1", commentary: {Rashi: 1}}],
    });
    try {
      const testCandidate = candidate({
        book: "Menachot",
        section: "80a",
        page: "Menachot 80a",
        ref: "Rashi on Menachot 80a:1:1",
        hebrewSource: "מקור הבדיקה",
      });
      const prompt = generationPrompt(testCandidate, "previous error message");
      const tasksIndex = prompt.indexOf("## Tasks");
      const rulesIndex = prompt.indexOf("## Rules on tools and external lookups");
      const skeletonIndex = prompt.indexOf("Page index (segment refs");
      const targetIndex = prompt.indexOf("## Target commentary comment to translate");
      const feedbackIndex = prompt.indexOf("Your previous attempt was rejected for this reason");

      expect(tasksIndex).toBeGreaterThan(-1);
      expect(rulesIndex).toBeGreaterThan(tasksIndex);
      expect(skeletonIndex).toBeGreaterThan(rulesIndex);
      expect(targetIndex).toBeGreaterThan(skeletonIndex);
      expect(feedbackIndex).toBeGreaterThan(targetIndex);
      expect(prompt).toContain("not actually a chapter name");
      expect(prompt).toContain("`<span class=\"explanation\">` is for Hebrew only");
    } finally {
      buildPageSkeletonSpy.mockRestore();
    }
  });

  test("critiquePrompt places static rules before dynamic candidate content", () => {
    const prompt = critiquePrompt(candidate(), {hebrew: "מקור:", english: "source."});
    const rulesIndex = prompt.indexOf("Be extremely terse to minimize token usage.");
    const targetIndex = prompt.indexOf("## Target comment to check");
    expect(rulesIndex).toBeGreaterThan(-1);
    expect(targetIndex).toBeGreaterThan(rulesIndex);
    expect(prompt).toContain("Comment ref: Rashi on Zevachim 2a:1:1");
    expect(prompt).toContain('{"valid": true}');
    expect(prompt).toContain("using square brackets `[...]` — not `<span class=\"explanation\">`");
  });

  test("continuationGenerationPrompt and continuationCritiquePrompt render concisely", () => {
    const testCandidate = candidate({
      page: "Menachot 80a",
      book: "Menachot",
      section: "80a",
      ref: "Rashi on Menachot 80a:1:1",
      hebrewSource: "טקסט עברי ראשון",
    });
    const continuationGenerate = continuationGenerationPrompt(testCandidate);
    expect(continuationGenerate).toContain("Next commentary comment to translate and punctuate on this page:");
    expect(continuationGenerate).toContain("Comment ref: Rashi on Menachot 80a:1:1");

    const continuationCritique = continuationCritiquePrompt(testCandidate, {
      hebrew: "טקסט:",
      english: "translated text.",
    });
    expect(continuationCritique).toContain("## Target comment to check");
    expect(continuationCritique).toContain("Comment ref: Rashi on Menachot 80a:1:1");
    expect(continuationCritique).toContain('{"valid": true}');
  });
});

describe("base64 images and agent execution", () => {
  const sampleBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhg"
    + "GAWjR9awAAAABJRU5ErkJggg==";
  const sampleDataUri = `data:image/png;base64,${sampleBase64}`;

  test("generateViaAgent and critiqueViaAgent pass decoded images, restore placeholders, and route logger", async () => {
    const buildPageSkeletonSpy = jest.spyOn(pageSkeleton, "buildPageSkeleton").mockReturnValue({
      page: "Menachot 98a",
      segments: [{ref: "Menachot 98a:1", commentary: {Rashi: 1}}],
    });
    const recordContextUsageSpy = jest
      .spyOn(contextUsageLog, "recordContextUsage")
      .mockImplementation(() => {});
    const loggedLines: string[] = [];
    const customLogger = {
      log: (message: string) => loggedLines.push(message),
      error: (message: string) => loggedLines.push(`ERR:${message}`),
    };
    const onActivity = jest.fn();
    const mockRunner = jest.fn()
      .mockImplementationOnce(async (_prompt, runnerOptions) => {
        expect(runnerOptions?.logger).toBe(customLogger);
        expect(runnerOptions?.onActivity).toBe(onActivity);
        runnerOptions?.onActivity?.();
        return {
          text: JSON.stringify({
            hebrew: '<b>הגה"ה</b> - <img src="IMAGE_PLACEHOLDER_1"> ע"כ:',
            english: '<b>Gloss:</b> <img src="IMAGE_PLACEHOLDER_1">.',
          }),
          model: "claude-sonnet-5",
          costUsd: 0.01,
          toolUses: [],
        };
      })
      .mockImplementationOnce(async (_prompt, runnerOptions) => {
        expect(runnerOptions?.logger).toBe(customLogger);
        expect(runnerOptions?.onActivity).toBe(onActivity);
        runnerOptions?.onActivity?.();
        return {
          text: JSON.stringify({valid: true}),
          model: "claude-sonnet-5",
          costUsd: 0.002,
          toolUses: [],
        };
      });
    const getAgentRunnerSpy = jest.spyOn(agentRunner, "getAgentRunner").mockReturnValue(mockRunner);

    try {
      const imageCandidate = candidate({
        book: "Menachot",
        section: "98a",
        page: "Menachot 98a",
        ref: "Rashi on Menachot 98a:1:1",
        hebrewSource: `הגה"ה <img src="${sampleDataUri}"> ע"כ`,
      });

      const generatedResult = await generateViaAgent(imageCandidate, undefined, {
        backend: "claude",
        debug: true,
        logger: customLogger,
        onActivity,
      });
      expect(mockRunner.mock.calls[0][0]).not.toContain(sampleBase64);
      expect(mockRunner.mock.calls[0][0]).toContain("IMAGE_PLACEHOLDER_1");
      expect(mockRunner.mock.calls[0][1].images).toHaveLength(1);
      expect(generatedResult.output).toEqual({
        hebrew: `<b>הגה"ה</b> - <img src="${sampleDataUri}"> ע"כ:`,
        english: `<b>Gloss:</b> <img src="${sampleDataUri}">.`,
      });

      const critiqueResult = await critiqueViaAgent(imageCandidate, generatedResult.output, {
        backend: "claude",
        debug: true,
        logger: customLogger,
        onActivity,
      });
      expect(critiqueResult.verdict.valid).toBe(true);
      expect(mockRunner.mock.calls[1][0]).not.toContain(sampleBase64);
      expect(mockRunner.mock.calls[1][0]).toContain("IMAGE_PLACEHOLDER_1");
      expect(onActivity).toHaveBeenCalledTimes(2);
      expect(loggedLines.some(line => line.includes("[generate] running claude"))).toBe(true);
      expect(loggedLines.some(line => line.includes("[critique] running claude"))).toBe(true);
    } finally {
      buildPageSkeletonSpy.mockRestore();
      recordContextUsageSpy.mockRestore();
      getAgentRunnerSpy.mockRestore();
    }
  });

  test("generateViaAgent and critiqueViaAgent throw when no backend is configured", async () => {
    const routingSpy = jest.spyOn(modelRouting, "getTaskModelConfig")
      .mockReturnValue({} as modelRouting.TaskModelConfig);
    try {
      await expect(generateViaAgent(candidate()))
        .rejects.toThrow("No backend configured for generation");
      await expect(critiqueViaAgent(candidate(), {hebrew: "מקור"}))
        .rejects.toThrow("No backend configured for critique");
    } finally {
      routingSpy.mockRestore();
    }
  });
});

describe("isFreshTranslation, saveOutput, and task records", () => {
  test("TASK_TYPE is rashi_tosafot_translation", () => {
    expect(TASK_TYPE).toBe("rashi_tosafot_translation");
    expect(rashiTosafotTranslationTask.taskType).toBe("rashi_tosafot_translation");
  });

  test("recognizes freshness only when generation record is fresh and English edit is non-empty", () => {
    const readSpy = jest.spyOn(generationRecordModule, "readGenerationRecord")
      .mockReturnValue({
        sourceRefs: ["Rashi on Zevachim 2a:1:1"],
        sourceText: "מקור",
        model: "claude-sonnet-5",
        promptVersion: "v3",
        generatedAt: "2026-10-22T00:00:00.000Z",
        dependsOn: [],
      });
    const editsSpy = jest.spyOn(aiEditsModule, "aiEditsForPage")
      .mockReturnValue({
        "Rashi on Zevachim 2a:1:1": {hebrew: "מקור:", english: "Source."},
      });

    try {
      expect(isFreshTranslation(candidate({hebrewSource: "מקור"}))).toBe(true);

      editsSpy.mockReturnValue({"Rashi on Zevachim 2a:1:1": {hebrew: "מקור:"}});
      expect(isFreshTranslation(candidate({hebrewSource: "מקור"}))).toBe(false);

      editsSpy.mockReturnValue(undefined);
      expect(isFreshTranslation(candidate({hebrewSource: "מקור"}))).toBe(false);
    } finally {
      readSpy.mockRestore();
      editsSpy.mockRestore();
    }
  });

  test("saveOutput writes pending edit with model metadata via writeAiEdit", () => {
    const writeSpy = jest.spyOn(aiEditsModule, "writeAiEdit").mockImplementation(() => {});
    try {
      rashiTosafotTranslationTask.saveOutput(candidate(), generated());
      expect(writeSpy).toHaveBeenCalledWith(
        "Zevachim 2a",
        "Rashi on Zevachim 2a:1:1",
        {
          hebrew: "מקור.",
          english: "source",
          status: "pending",
          model: "claude-sonnet-5",
        },
      );
    } finally {
      writeSpy.mockRestore();
    }
  });

  test("recordGenerationForCandidate and recordNeedsHumanForCandidate write under TASK_TYPE", () => {
    const storedRecords = new Map<string, generationRecordModule.GenerationRecord>();
    const upsertSpy = jest.spyOn(generationRecordModule, "upsertGenerationRecord")
      .mockImplementation((_taskType, _page, ref, record) => {
        storedRecords.set(ref, record);
      });
    const readSpy = jest.spyOn(generationRecordModule, "readGenerationRecord")
      .mockImplementation((_taskType, _page, ref) => storedRecords.get(ref));

    try {
      const testCandidate = candidate({hebrewSource: "מקור"});
      recordGenerationForCandidate(testCandidate, generated({contextRefsUsed: ["Zevachim 2a:1"]}));
      expect(upsertSpy).toHaveBeenCalledWith(
        "rashi_tosafot_translation",
        "Zevachim 2a",
        "Rashi on Zevachim 2a:1:1",
        expect.objectContaining({
          promptVersion: "v3",
          dependsOn: ["Zevachim 2a:1"],
        }),
      );

      recordNeedsHumanForCandidate(testCandidate, {
        reason: "Critique rejected all attempts",
        attempts: DEFAULT_MAX_GENERATION_ATTEMPTS,
        costUsd: 0.25,
        model: "claude-sonnet-5-5",
      });
      expect(isFreshTranslation(testCandidate)).toBe(true);
      expect(isFreshTranslation({
        ...testCandidate,
        hebrewSource: "טקסט מקור אחר לגמרי לאחר תיקון בספריא",
      })).toBe(false);
    } finally {
      upsertSpy.mockRestore();
      readSpy.mockRestore();
    }
  });
});
