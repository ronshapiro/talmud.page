import * as generationRecordModule from "../precomputed/rsi_state/generation_record";
import * as pageSkeleton from "../precomputed/rsi_state/page_skeleton";
import {CommentaryCandidate} from "./commentary_candidates";
import {
  checkBalancedHtmlTag,
  createCommentaryTask,
  findCommentaryWorkedExamples,
  formatWorkedExamples,
} from "./commentary_task";

function makeCandidate(overrides: Partial<CommentaryCandidate> = {}): CommentaryCandidate {
  return {
    page: "Berakhot 2a",
    book: "Berakhot",
    section: "2a",
    ref: "Rashi on Berakhot 2a:1:1",
    commentator: "Rashi",
    hebrewSource: "מתני' כ\"א תקיעות",
    ...overrides,
  };
}

describe("checkBalancedHtmlTag", () => {
  test("passes when opening and closing tags match and fails with counts when mismatched", () => {
    expect(checkBalancedHtmlTag("<b>א</b> ו<b>ב</b>", "b", "output")).toEqual({valid: true});
    const mismatched = checkBalancedHtmlTag("<b>א</b> ו<b>ב", "b", "output");
    expect(mismatched).toEqual({
      valid: false,
      reason: "Mismatched <b> tags in output (2 opening, 1 closing).",
    });
  });
});

describe("findCommentaryWorkedExamples and formatWorkedExamples", () => {
  test("skips needsHumanAttention, excluded refs, and other commentators", () => {
    const listPagesSpy = jest.spyOn(generationRecordModule, "listPagesWithGenerationRecords")
      .mockReturnValue(["Berakhot 2a"]);
    const readRecordsSpy = jest.spyOn(generationRecordModule, "readGenerationRecordsForPage")
      .mockReturnValue({
        "Rashi on Berakhot 2a:1:1": {
          sourceRefs: ["Rashi on Berakhot 2a:1:1"],
          sourceText: "excluded",
          model: "m",
          promptVersion: "v1",
          generatedAt: "2026-01-01T00:00:00.000Z",
          dependsOn: [],
        },
        "Rashi on Berakhot 2a:1:2": {
          sourceRefs: ["Rashi on Berakhot 2a:1:2"],
          sourceText: "needs human",
          model: "m",
          promptVersion: "v1",
          generatedAt: "2026-01-01T00:00:00.000Z",
          dependsOn: [],
          needsHumanAttention: true,
        },
        "Tosafot on Berakhot 2a:1:1": {
          sourceRefs: ["Tosafot on Berakhot 2a:1:1"],
          sourceText: "wrong commentator",
          model: "m",
          promptVersion: "v1",
          generatedAt: "2026-01-01T00:00:00.000Z",
          dependsOn: [],
        },
        "Rashi on Berakhot 2a:1:3": {
          sourceRefs: ["Rashi on Berakhot 2a:1:3"],
          sourceText: "מקור תקין",
          model: "m",
          promptVersion: "v1",
          generatedAt: "2026-01-01T00:00:00.000Z",
          dependsOn: [],
        },
      });

    try {
      const examples = findCommentaryWorkedExamples<Record<string, string>>(
        "test_task",
        "Rashi",
        "Rashi on Berakhot 2a:1:1",
        () => ({"Rashi on Berakhot 2a:1:3": "פלט תקין"}),
        (pageData, ref, sourceText) => (pageData[ref]
          ? [
            {label: "Source Hebrew", value: sourceText},
            {label: "Output", value: pageData[ref]},
            {label: "Optional", value: undefined},
          ]
          : undefined),
      );

      expect(examples).toHaveLength(1);
      expect(formatWorkedExamples(examples)).toBe(
        "Example 1:\n  Source Hebrew: מקור תקין\n  Output: פלט תקין",
      );
    } finally {
      listPagesSpy.mockRestore();
      readRecordsSpy.mockRestore();
    }
  });
});

describe("createCommentaryTask", () => {
  test("wires prompts, image restoration, parse error feedback, and freshness", () => {
    const sampleBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhg"
      + "GAWjR9awAAAABJRU5ErkJggg==";
    const sampleDataUri = `data:image/png;base64,${sampleBase64}`;

    const task = createCommentaryTask<{english: string; hebrew?: string}, Record<string, string>>({
      taskType: "sample_commentary_task",
      description: "Sample task",
      promptVersion: "v1",
      managedOutputPaths: ["precomputed/sample"],
      expectedJsonDescription: 'a JSON object with "english"',
      outputImageFields: ["english", "hebrew"],
      prompts: {
        generation: "translation_generation.md",
        continuationGeneration: "translation_continuation.md",
        critique: "translation_critique.md",
        continuationCritique: "critique_continuation.md",
      },
      hasExistingOutput: () => true,
      loadWorkedExamplePageData: () => undefined,
      buildWorkedExample: () => undefined,
      fallbackWorkedExamples: {
        Rashi: [{label: "Source Hebrew", value: "דוגמה"}],
        Tosafot: [{label: "Source Hebrew", value: "דוגמה"}],
      },
      critiqueImageFields: (_candidate, output) => ({
        proposedHebrew: output.hebrew,
        proposedEnglish: output.english,
      }),
      critiquePromptParams: (_candidate, _output, texts) => ({
        proposedHebrew: texts.proposedHebrew ?? "(unchanged)",
        proposedEnglish: texts.proposedEnglish ?? "(none)",
      }),
      saveOutput: () => {},
    });

    const skeletonSpy = jest.spyOn(pageSkeleton, "buildPageSkeleton").mockReturnValue({
      page: "Berakhot 2a",
      segments: [{ref: "Berakhot 2a:1", commentary: {Rashi: 1}}],
    });
    const listPagesSpy = jest.spyOn(generationRecordModule, "listPagesWithGenerationRecords")
      .mockReturnValue([]);

    try {
      const candidate = makeCandidate({hebrewSource: `הגה"ה <img src="${sampleDataUri}">`});
      const prepared = task.buildGenerationPrompt(candidate, "Fix grammar");
      expect(prepared.images).toHaveLength(1);
      expect(prepared.prompt).not.toContain(sampleBase64);
      expect(prepared.prompt).toContain("IMAGE_PLACEHOLDER_1");
      expect(prepared.prompt).toContain("Fix grammar");

      const parsed = task.parseGenerationOutput(
        JSON.stringify({english: 'Gloss <img src="IMAGE_PLACEHOLDER_1">'}),
        candidate,
        prepared.images ?? [],
      );
      expect(parsed.english).toContain(sampleDataUri);

      const normalized = task.normalizeOutput!(candidate, {
        english: 'Gloss <img src="IMAGE_PLACEHOLDER_1">',
      });
      expect(normalized.english).toContain(sampleDataUri);

      expect(task.formatParseErrorFeedback!("bad json")).toContain('a JSON object with "english"');
    } finally {
      skeletonSpy.mockRestore();
      listPagesSpy.mockRestore();
    }
  });
});
