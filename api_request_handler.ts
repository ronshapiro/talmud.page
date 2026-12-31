/* eslint-disable @typescript-eslint/no-use-before-define */
import {JewishCalendar} from "kosher-zmanim";
import * as _ from "underscore";
import {Converter as MarkdownConverter} from 'showdown';
import {
  ApiResponse,
  CommentaryMap,
  Section,
  ApiComment,
  Row,
} from "./apiTypes";
import {surroundingContext} from "./arrays";
import {Book, books, internalLinkableRef} from "./books";
import {ALL_COMMENTARIES, CommentaryType} from "./commentaries";
import {readUtf8} from "./files";
import {hadranSegments, isHadran} from "./precomputed/hadran";
import {chavrutaForAmud, ChavrutaIntro, ChavrutaTractateIntro} from "./precomputed/chavruta";
import {
  stripHebrewNonletters,
  stripHebrewNonlettersOrVowels,
  intToHebrewNumeral,
  mishnehTorahHebrewTitleName,
  penineiHalachaHebrewTitleName,
  ALEPH,
  TAV,
} from "./hebrew";
import {Logger, consoleLogger} from "./logger";
import {mergeRefs} from "./ref_merging";
import {filterNonEnglishOverflow, reportMismatch} from "./translation_mismatch";
import {refSorter} from "./js/google_drive/ref_sorter";
import {ListMultimap} from "./multimap";
import {
  getSugyaSpanningRef,
  mishnaReferencesForPage,
  shulchanArukhChapterTitle,
  segmentCount,
} from "./precomputed";
import {aiEditsForPage} from "./precomputed/ai_edits";
import {
  segmentationOverridesForPage,
  SegmentationMergeOverride,
  SegmentationSplitOverride,
  SplitPiece,
} from "./precomputed/segmentation_overrides";
import {dedupeEnglishRabbiNames, dedupeHebrewRabbiNames, topicJson} from "./precomputed/topics";
import {llmGeneratedTopic, LlmGeneratedTopic} from "./precomputed/tanakh_context_cache";
import {getTanakhPassage} from "./precomputed/tanakh_passages";
import {expandRef} from "./ref_expander";
import {splitOnBookName} from "./refs";
import {RequestMaker} from "./request_makers";
import {
  equalJaggedArrays,
  firstOrOnlyElement,
  flatten,
  sefariaTextTypeTransformation,
  toFlatArray,
} from "./sefariaTextType";
import {HEBREW_SECTION_NAMES} from "./js/siddur";
import {
  BIGIFY_REFS,
  BOLDIFY_REFS,
  DONT_MAKE_INTO_EXPLANATIONS,
  ENGLISH_TEXT_REPLACEMENTS,
  HARDCODED_TEXT,
  HEBREW_TEXT_REPLACEMENTS,
  KEEP_TROPE_REFS,
  REALLY_BIG_TEXT_REFS,
  SEGMENT_SEPERATOR_REF,
  SIDDUR_DEFAULT_MERGE_WITH_NEXT,
  SIDDUR_IGNORED_COMMENTARIES,
  SIDDUR_IGNORED_FOOTNOTES,
  SIDDUR_IGNORED_REFS,
  SIDDUR_IGNORED_SOURCE_REFS,
  SIDDUR_IGNORED_TARGET_REFS,
  SIDDUR_MERGE_PAIRS,
  SIDDUR_REFS_ASHKENAZ,
  SIDDUR_REFS_SEFARD,
  SMALLIFY_REFS,
  SYNTHETIC_REFS,
  UNSMALL_REFS,
  BIRKAT_HAMAZON_REFS,
  BEDTIME_SHEMA_REFS_ASHKENAZ,
  BEDTIME_SHEMA_REFS_EDOT_HAMIZRACH,
  BEDTIME_SHEMA_REFS_SEFARD,
  MINCHA_SHORT_REFS_ASHKENAZ,
  MINCHA_SHORT_REFS_EDOT_HAMIZRACH,
  MINCHA_SHORT_REFS_SEFARD,
  MergeWithNext,
  MergeRefsByDefault,
  RefPiece,
  getRef,
} from "./siddur";
import {CommentaryParenthesesTransformer} from "./source_formatting/commentary_parentheses";
import {CommentaryPrefixStripper} from "./source_formatting/commentary_prefixes";
import {boldDibureiHamatchil} from "./source_formatting/dibur_hamatchil";
import {FootnotesExtractor} from "./source_formatting/footnotes";
import {HebrewSmallToEmphasisTagTranslator} from "./source_formatting/hebrew_small_to_emphasis";
import {highlightRashiQuotations} from "./source_formatting/rashi_quoting";
import {HtmlNormalizer} from "./source_formatting/html_normalizer";
import {sanitizeHtml} from "./source_formatting/html_sanitization_node";
import {ImageNumberingFormatter} from "./source_formatting/image_numbering";
import {JastrowReformatter} from "./source_formatting/jastrow";
import {parseOtzarLaazeiRashi} from "./source_formatting/otzar_laazei_rashi";
import {DataOverlayRemover} from "./source_formatting/data_overlay_remover";
import {SectionSymbolRemover} from "./source_formatting/section_symbol";
import {SefariaLinkSanitizer} from "./source_formatting/sefaria_link_sanitizer";
import {SefariaTopicCollector} from "./source_formatting/sefaria_topic_collector";
import {ShulchanArukhHeaderRemover} from "./source_formatting/shulchan_arukh_remove_header";
import {isPehSectionEnding, transformTanakhSpacing} from "./source_formatting/tanakh_spacing";
import {
  makeSteinsaltzCommentPairings,
  getSteinsaltzCommentRows,
} from "./steinsaltz";
import {formatDafInHebrew, makeAmudSmall} from "./talmud";
import {hasMatchingProperty, sortedEntries} from "./util/objects";
import {checkNotUndefined} from "./js/undefined";
import {getWeekdayReading} from "./weekday_parshiot";
import {ASERET_YIMEI_TESHUVA_REFS} from "./js/aseret_yimei_teshuva";
import {AI_EDIT_COMMENT_NAME} from "./js/commentary_constants";

const LOG_TRAVERSAL = false;
const markdown = new MarkdownConverter();

const standardHebrewTransformations = sefariaTextTypeTransformation(
  hebrew => (
    HtmlNormalizer.process(
      DataOverlayRemover.process(SefariaLinkSanitizer.process(hebrew)))
  ));

const standardEnglishTransformations = sefariaTextTypeTransformation(
  english => (
    HtmlNormalizer.process(
      SectionSymbolRemover.process(
        SefariaLinkSanitizer.process(english)))
  ));

function stripRefSegmentNumber(ref: string): string {
  const index = ref.indexOf(":");
  return index === -1 ? ref : ref.substring(0, index);
}

function fullChapterRefsForMishna(expandedRefs: string[]): {
  chapterRef: string;
  expandedChapterRefs: string[];
} | undefined {
  if (expandedRefs.length === 0) {
    return undefined;
  }
  const firstChapterRef = stripRefSegmentNumber(expandedRefs[0]);
  const lastChapterRef = stripRefSegmentNumber(expandedRefs.at(-1)!);
  const lastChapterCount = segmentCount(lastChapterRef);
  if (!lastChapterCount) {
    return undefined;
  }
  if (firstChapterRef === lastChapterRef) {
    const expandedChapterRefs = _.range(1, lastChapterCount + 1).map(
      segmentIndex => `${firstChapterRef}:${segmentIndex}`);
    return {chapterRef: firstChapterRef, expandedChapterRefs};
  }
  const rangeRef = (
    `${firstChapterRef}:1-${splitOnBookName(lastChapterRef)[1]}:${lastChapterCount}`);
  const expandedChapterRefs = expandRef(rangeRef);
  if (!expandedChapterRefs) {
    return undefined;
  }
  return {chapterRef: rangeRef, expandedChapterRefs};
}

function stripRefQuotationMarks(ref: string): string {
  const parts = ref.split(" ");
  const lastPart = parts.pop() ?? "";
  if (!lastPart.includes(":")) {
    return ref;
  }
  parts.push(lastPart.replace(/׳/g, "").replace(/״/g, ""));
  return parts.join(" ");
}

function stripPossiblePrefix(text: string, prefix: string): string {
  if (text.startsWith(prefix)) {
    return text.slice(prefix.length);
  }
  return text;
}

type SplitType = [string, string][];

function llmGeneratedTopicForLink(link: sefaria.TextLink): LlmGeneratedTopic | undefined {
  return llmGeneratedTopic(link.ref) ?? llmGeneratedTopic(link.sourceRef);
}

function normalizeHebrewForVersionUniqueness(text: string): string {
  const withoutExplanations = text.replace(/<span\s+class=["']explanation["']>[\S\s]*?<\/span>/gi, "");
  return stripHebrewNonletters(sanitizeHtml(withoutExplanations))
    .replace(/[-—–"'״׳,.:;?!]/g, "") // eslint-disable-line unicorn/better-regex
    .replace(/\s\s+/g, " ");
}

function isUniqueHebrew(source: sefaria.TextType, derived: sefaria.TextType): boolean {
  return toFlatArray(derived).length > 0
    && !equalJaggedArrays(
      derived,
      source,
      (a, b) => {
        return (normalizeHebrewForVersionUniqueness(a)
          === normalizeHebrewForVersionUniqueness(b));
      });
}

function isUniqueEnglish(source: sefaria.TextType, derived: sefaria.TextType): boolean {
  return toFlatArray(derived).length > 0 && !equalJaggedArrays(derived, source);
}

/** A single comment on a text. */
export class Comment {
  duplicateRefs: string[] = [];
  isUnique: boolean | undefined;
  canReplaceParent: boolean | undefined;
  rows: Row[] = [];
  recentlySplit?: true;
  pendingReview?: string;

  constructor(
    readonly englishName: string,
    readonly hebrew: sefaria.TextType,
    readonly english: sefaria.TextType,
    readonly ref: string,
    readonly sourceRef: string,
    private sourceHeRef: string,
    private talmudPageLink?: string,
    private readonly originalRefsBeforeRewriting?: string[],
    private readonly expandedRefsAfterRewriting?: string[],
    private readonly expandedContextRef?: string,
  ) {}

  static create(
    link: sefaria.TextLink,
    sefariaComment: sefaria.TextResponse,
    englishName: string,
    logger: Logger,
  ): Comment {
    const {ref} = sefariaComment;
    let {he: hebrew, text: english} = sefariaComment;
    let {sourceRef, sourceHeRef} = link;
    if (equalJaggedArrays(hebrew, english)) {
      // Fix an issue where sometimes Sefaria returns the exact same text. For now, safe to
      // assume that the equivalent text is Hebrew.
      logger.log(`${ref} has identical hebrew and english`);
      english = "";
    }

    if (englishName === "Otzar Laazei Rashi") {
      [hebrew, english] = parseOtzarLaazeiRashi(hebrew as string);
    }

    hebrew = standardHebrewTransformations(hebrew);
    hebrew = boldDibureiHamatchil(hebrew, englishName);
    hebrew = highlightRashiQuotations(hebrew);
    for (const processor of (
      [
        HebrewSmallToEmphasisTagTranslator,
        CommentaryPrefixStripper,
        CommentaryParenthesesTransformer,
        ImageNumberingFormatter,
      ])) {
      hebrew = processor.process(hebrew, englishName);
    }

    english = standardEnglishTransformations(english);
    english = JastrowReformatter.process(english, englishName);

    const _internalLinkableRef = internalLinkableRef(sourceRef);
    if (englishName === "Mesorat Hashas" && _internalLinkableRef) {
      sourceRef = stripRefSegmentNumber(sourceRef);
      sourceHeRef = stripRefSegmentNumber(sourceHeRef);
    } else {
      sourceHeRef = stripRefQuotationMarks(sourceHeRef);
    }

    const talmudPageLink = _internalLinkableRef?.toUrlPathname();

    [sourceRef, sourceHeRef] = Comment.maybeRewriteRefNames(englishName, sourceRef, sourceHeRef);
    if (englishName === "Shulchan Arukh") {
      const subtitle = shulchanArukhChapterTitle(ref);
      if (subtitle) {
        sourceHeRef = `${sourceHeRef} - ${subtitle}`;
        if (ref.endsWith(":1")) {
          hebrew = ShulchanArukhHeaderRemover.process(hebrew, englishName);
        }
      }
    }

    if (englishName === "Verses") {
      const llmResult = llmGeneratedTopicForLink(link);
      if (llmResult === undefined) {
        // TODO: this happens for spanned refs!
        logger.error("No result for", ref);
      } else if (typeof llmResult === "string") {
        logger.error("Error result for", ref, llmResult);
      } else {
        sourceRef += " - " + llmResult.english;
        sourceHeRef += " - " + llmResult.hebrew;
      }
    }

    const includeRewritingMetadata = englishName !== "Footnotes";
    return new Comment(
      englishName,
      hebrew,
      english,
      ref,
      sourceRef,
      sourceHeRef,
      talmudPageLink,
      includeRewritingMetadata ? link.originalRefsBeforeRewriting : undefined,
      includeRewritingMetadata ? link.expandedRefsAfterRewriting : undefined,
      includeRewritingMetadata ? link.expandedContextRef : undefined,
    );
  }

  static maybeRewriteRefNames(
    englishName: string, sourceRef: string, sourceHeRef: string,
  ): [string, string] {
    if (englishName === "Shulchan Arukh") {
      sourceRef = stripPossiblePrefix(sourceRef, "Shulchan Arukh, ");
      sourceHeRef = stripPossiblePrefix(sourceHeRef, "שולחן ערוך, ");
    } else if (englishName === "Mishneh Torah") {
      sourceRef = stripPossiblePrefix(sourceRef, "Mishneh Torah, ");
      sourceHeRef = stripPossiblePrefix(sourceHeRef, "משנה תורה, ");
    } else if (englishName === "Peninei Halakhah") {
      sourceRef = stripPossiblePrefix(sourceRef, "Peninei Halakhah, ");
      sourceHeRef = stripPossiblePrefix(sourceHeRef, "פניני הלכה, ");
    } else if (englishName === "Jastrow") {
      sourceHeRef = stripPossiblePrefix(sourceHeRef, "מילון יסטרוב, ");
      const match = sourceHeRef.match(/^(.*)( [א-ת]['׳])$/);
      if (match) {
        sourceHeRef = match[1]; // eslint-disable-line prefer-destructuring
      }
      sourceHeRef = stripHebrewNonletters(sourceHeRef);
    }
    return [sourceRef, sourceHeRef];
  }

  static merge(comments: Comment[]): Comment {
    const {englishName} = comments[0];
    if (comments.some(comment => comment.englishName !== englishName)) {
      throw new Error(
        `Cannot merge comments with different englishName: ${comments.map(c => c.englishName)}`);
    }
    const hebrews: string[] = [];
    const englishes: string[] = [];
    const refs: string[] = [];
    const rows: Row[] = [];
    for (const comment of comments) {
      // he/en can be a nested sefaria.TextType, not just a plain string — flatten() collapses it
      // the same way the rest of this file already does (e.g. Comment.toJson()), rather than
      // rejecting anything that isn't already flat.
      hebrews.push(flatten(comment.hebrew) ?? "");
      englishes.push(flatten(comment.english) ?? "");
      refs.push(comment.ref);
      rows.push(...comment.rows);
    }
    const mergedRefs = Array.from(mergeRefs(refs).keys());
    if (mergedRefs.length !== 1) {
      throw new Error(mergedRefs.join(" :: "));
    }
    const merged = new Comment(
      englishName,
      hebrews.join(" "),
      englishes.join(" "),
      mergedRefs[0],
      comments[0].sourceRef,
      comments[0].sourceHeRef,
      comments[0].talmudPageLink,
    );
    merged.rows = rows;
    return merged;
  }

  /**
   * Splits one comment into N pieces — the Comment-level analog of InternalSegment.split. Each
   * SplitPiece's hebrew/english is authored replacement content for that piece, not something
   * derived from the original — so if the original comment was built from rows (e.g. Steinsaltz
   * In-Depth), each new piece keeps that shape too, as a single-entry rows array, rather than
   * losing the row-based rendering it needs. Any image rows in the original
   * (getSteinsaltzCommentRows can attach one or more before the text row) aren't split-able
   * either — they move as a unit to whichever piece is flagged attachExistingCommentary (default:
   * the first), same as nested commentary attachment in applyCommentSplit.
   */
  static split(comment: Comment, pieces: SplitPiece[]): Comment[] {
    const isRowBased = comment.rows.length > 0;
    const imageRows = comment.rows.filter(row => row.image);
    const attachIndex = attachIndexForSplit(pieces);
    return pieces.map((piece, i) => {
      const newComment = new Comment(
        comment.englishName,
        isRowBased ? "" : piece.hebrew,
        isRowBased ? "" : piece.english,
        piece.ref,
        comment.sourceRef,
        comment.sourceHeRef,
        comment.talmudPageLink,
      );
      if (isRowBased) {
        const textRow: Row = {hebrew: piece.hebrew, english: piece.english};
        newComment.rows = i === attachIndex ? [...imageRows, textRow] : [textRow];
      }
      if (i === 0) {
        newComment.recentlySplit = true;
      }
      return newComment;
    });
  }

  toJson(): ApiComment {
    const result: ApiComment = {
      he: this.hebrew,
      en: this.english,
      ref: this.ref,
      sourceRef: this.sourceRef,
      sourceHeRef: this.sourceHeRef,
      isUnique: this.isUnique,
      canReplaceParent: this.canReplaceParent,
    };
    if (this.talmudPageLink) {
      result.link = this.talmudPageLink;
    }

    if (this.duplicateRefs.length > 0) {
      result.duplicateRefs = this.duplicateRefs;
    }

    if (this.expandedRefsAfterRewriting) {
      result.expandedRefsAfterRewriting = this.expandedRefsAfterRewriting;
    }
    if (this.rows.length > 0) {
      result.rows = this.rows;
    }
    if (this.recentlySplit) {
      result.recentlySplit = this.recentlySplit;
    }
    if (this.pendingReview) {
      result.pendingReview = this.pendingReview;
    }

    if (!this.originalRefsBeforeRewriting) {
      return result;
    }
    if (this.englishName === "Expanded Context") {
      result.originalRefsBeforeRewriting = this.originalRefsBeforeRewriting;
      return result;
    }

    const flatHebrew = toFlatArray(this.hebrew);
    const flatEnglish = toFlatArray(this.english);
    const newHebrew = [];
    const newEnglish = [];
    for (let i = 0; i < this.expandedRefsAfterRewriting!.length; i++) {
      if (this.originalRefsBeforeRewriting.includes(this.expandedRefsAfterRewriting![i])) {
        newHebrew.push(flatHebrew[i] as string);
        newEnglish.push(flatEnglish[i] as string);
      }
    }

    const newResult: ApiComment = {
      ...result,
      he: newHebrew,
      en: newEnglish,
      ...(this.expandedContextRef
        ? {expandedRefsAfterRewriting: this.originalRefsBeforeRewriting}
        : {}),
    };
    const nestedComment: ApiComment = {
      ref: this.expandedContextRef ?? this.ref,
      he: result.he,
      en: result.en,
      sourceRef: result.sourceRef,
      sourceHeRef: result.sourceHeRef,
      originalRefsBeforeRewriting: this.originalRefsBeforeRewriting,
      expandedRefsAfterRewriting: this.expandedRefsAfterRewriting,
      link: result.link,
    };
    newResult.commentary = {"Expanded Context": {comments: [nestedComment]}};
    return newResult;
  }

  static fakeTextLink = {
    sourceRef: "fake",
    sourceHeRef: "fake",
    ref: "fake",
    anchorRef: "fake",
    anchorRefExpanded: ["fake"],
    versionTitle: "fake",
  };
}

/** Maintains the state of all comments on a particular segment or (nested) commentary. */
class InternalCommentary {
  private refs = new Set<string>();
  comments: Comment[] = [];
  nestedCommentaries: Record<string, InternalCommentary> = {};

  addComment(comment: Comment) {
    if (this.refs.has(comment.ref) && comment.englishName !== "Versions") {
      return;
    }
    this.refs.add(comment.ref);
    this.comments.push(comment);

    for (const topicComment of extractTopicComments(
      flatten(comment.hebrew) ?? "", flatten(comment.english) ?? "")) {
      this.nestedCommentary(comment.ref).addComment(topicComment);
    }
  }

  nestedCommentary(parentRef: string) {
    if (!(parentRef in this.nestedCommentaries)) {
      this.nestedCommentaries[parentRef] = new InternalCommentary();
    }
    return this.nestedCommentaries[parentRef];
  }

  removeComment(comment: Comment) {
    const {ref} = comment;
    this.refs.delete(ref);
    this.comments = this.comments.filter(x => x.ref !== ref);
  }

  removeCommentWithRef(ref: string) {
    for (const comment of this.comments) {
      if (ref === comment.ref) {
        this.removeComment(comment);
        break;
      }
    }
  }

  toJson(): CommentaryMap {
    const result: CommentaryMap = {};
    for (const comment of this.comments) {
      if (!(comment.englishName in result)) {
        result[comment.englishName] = {comments: []};
      }
      const apiComment = comment.toJson();
      for (const [ref, nestedCommentary] of Object.entries(this.nestedCommentaries)) {
        if (comment.ref !== ref) continue;
        const nestedCommentaryValue = nestedCommentary.toJson();
        if (Object.keys(nestedCommentaryValue).length === 0) continue;
        if (apiComment.commentary === undefined) {
          apiComment.commentary = {};
        }
        Object.assign(apiComment.commentary, nestedCommentaryValue);
      }

      result[comment.englishName].comments.push(apiComment);
    }

    /*
    for (const [englishName, nestedCommentary] of Object.entries(this.nestedCommentaries)) {
      const nestedCommentaryValue = nestedCommentary.toJson();
      if (Object.keys(nestedCommentaryValue).length > 0) {
        if (!result[englishName]) {
          // This case can arise when a duplicated nested commentary is removed. The parent still
          // has a reference to the nested commentary, but there is no parent comment to attach it
          // to.
          continue;
        }
        result[englishName].commentary = nestedCommentaryValue;
      }
    }
    */

    return result;
  }

  addAll(other: InternalCommentary) {
    for (const ref of other.refs) {
      this.refs.add(ref);
    }
    this.comments.push(...other.comments);
    for (const [key, nested] of Object.entries(other.nestedCommentaries)) {
      if (!(key in this.nestedCommentaries)) {
        this.nestedCommentaries[key] = new InternalCommentary();
      }
      this.nestedCommentaries[key].addAll(nested);
    }
  }
}

interface InternalSegmentConstructorParams {
  hebrew: sefaria.TextType,
  english: sefaria.TextType,
  ref: string,
}

export class InternalSegment {
  hebrew: sefaria.TextType;
  english: sefaria.TextType;
  readonly ref: string;
  commentary = new InternalCommentary();
  hadran?: true;
  // eslint-disable-next-line camelcase
  startOfSection?: true;
  lastSegmentOfSection?: true;
  defaultMergeWithNext?: true;
  recentlySplit?: true;

  constructor({hebrew, english, ref}: InternalSegmentConstructorParams) {
    this.hebrew = hebrew;
    this.english = english;
    this.ref = ref;
  }

  static merge(segments: InternalSegment[]): InternalSegment {
    const hebrews = [];
    const englishes = [];
    const refs = [];
    for (const segment of segments) {
      if (typeof segment.hebrew !== "string") {
        throw new TypeError("segment.hebrew is not a string! " + segment.hebrew);
      } else if (typeof segment.english !== "string") {
        throw new TypeError("segment.english is not a string! " + segment.english);
      }
      hebrews.push(segment.hebrew);
      englishes.push(segment.english);
      refs.push(segment.ref);
    }
    const mergedRefs = Array.from(mergeRefs(refs).keys());
    if (mergedRefs.length !== 1) {
      throw new Error(mergedRefs.join(" :: "));
    }
    const newSegment = new InternalSegment({
      hebrew: hebrews.join(" "),
      english: englishes.join(" "),
      ref: mergedRefs[0],
    });
    for (const segment of segments) {
      newSegment.commentary.addAll(segment.commentary);
      if (segment.hadran) {
        newSegment.hadran = true;
      }
      if (segment.startOfSection) {
        newSegment.startOfSection = true;
      }
      if (segment.defaultMergeWithNext) {
        newSegment.defaultMergeWithNext = true;
      }
    }
    return newSegment;
  }

  /**
   * Splits one segment into N pieces. startOfSection goes to the first piece only;
   * lastSegmentOfSection/defaultMergeWithNext go to the last piece only — mirroring how .merge
   * already unions these flags, just in reverse. Commentary is not attached here: the caller
   * (applySegmentationOverrides) does that, since it needs the override's
   * attachExistingCommentary flag to decide which piece gets it. hadran isn't supported — hadran
   * text is synthetically assembled later in per-subclass post-processing, and splitting it has
   * no sensible semantics.
   */
  static split(segment: InternalSegment, pieces: SplitPiece[]): InternalSegment[] {
    if (segment.hadran) {
      throw new Error(`Cannot split ${segment.ref}: hadran segments aren't supported`);
    }
    return pieces.map((piece, i) => {
      const newSegment = new InternalSegment(
        {hebrew: piece.hebrew, english: piece.english, ref: piece.ref});
      if (i === 0) {
        newSegment.startOfSection = segment.startOfSection;
        newSegment.recentlySplit = true;
      }
      if (i === pieces.length - 1) {
        newSegment.lastSegmentOfSection = segment.lastSegmentOfSection;
        newSegment.defaultMergeWithNext = segment.defaultMergeWithNext;
      }
      return newSegment;
    });
  }

  toJson(): Section {
    const json: Section = {
      he: this.hebrew,
      en: this.english,
      ref: this.ref,
      commentary: this.commentary.toJson(),
    };
    if (this.hadran) {
      json.hadran = this.hadran;
    }
    if (this.startOfSection) {
      json.startOfSection = this.startOfSection;
      json.steinsaltz_start_of_sugya = this.startOfSection;
    }
    if (this.lastSegmentOfSection) {
      json.lastSegmentOfSection = true;
    }
    if (this.defaultMergeWithNext) {
      json.defaultMergeWithNext = this.defaultMergeWithNext;
    }
    if (this.recentlySplit) {
      json.recentlySplit = this.recentlySplit;
    }
    return json;
  }
}

function attachIndexForSplit(pieces: SplitPiece[]): number {
  const flaggedIndices = pieces
    .map((piece, i) => (piece.attachExistingCommentary ? i : -1))
    .filter(i => i !== -1);
  if (flaggedIndices.length > 1) {
    throw new Error("More than one split piece flagged attachExistingCommentary");
  }
  return flaggedIndices.length === 1 ? flaggedIndices[0] : 0;
}

/** The index in `refs` where the contiguous run `target` starts, or -1 if `target` doesn't
 * appear as a contiguous run anywhere in `refs`. */
function findContiguousIndex(refs: string[], target: string[]): number {
  const lastPossibleStart = refs.length - target.length;
  for (let start = 0; start <= lastPossibleStart; start++) {
    const isMatchAtStart = target.every((ref, offset) => refs[start + offset] === ref);
    if (isMatchAtStart) return start;
  }
  return -1;
}

/** Recurses into nestedCommentaries — the same recursion convention already used by
 * TalmudApiRequestHandler.resolveDuplicatedNestedCommentaries and
 * promote_replaceable_ai_comments.ts's walk into comment.commentary. */
function findOwningCommentaryRecursive(
  commentary: InternalCommentary, ref: string,
): InternalCommentary | undefined {
  if (commentary.comments.some(comment => comment.ref === ref)) return commentary;
  for (const nested of Object.values(commentary.nestedCommentaries)) {
    const found = findOwningCommentaryRecursive(nested, ref);
    if (found) return found;
  }
  return undefined;
}

function findOwningCommentaryOnPage(
  segments: InternalSegment[], ref: string,
): InternalCommentary | undefined {
  for (const segment of segments) {
    const found = findOwningCommentaryRecursive(segment.commentary, ref);
    if (found) return found;
  }
  return undefined;
}

function applySegmentSplit(segments: InternalSegment[], override: SegmentationSplitOverride): void {
  const index = segments.findIndex(segment => segment.ref === override.originalRef);
  if (index === -1) {
    throw new Error(`Segment ${override.originalRef} not found on this page`);
  }
  const original = segments[index];
  const pieces = InternalSegment.split(original, override.pieces);
  pieces[attachIndexForSplit(override.pieces)].commentary.addAll(original.commentary);
  segments.splice(index, 1, ...pieces);
}

function applySegmentMerge(segments: InternalSegment[], override: SegmentationMergeOverride): void {
  const index = findContiguousIndex(segments.map(segment => segment.ref), override.refs);
  if (index === -1) {
    throw new Error(`Segments ${override.refs.join(", ")} not found contiguously on this page`);
  }
  const matched = segments.slice(index, index + override.refs.length);
  segments.splice(index, override.refs.length, InternalSegment.merge(matched));
}

function applyCommentSplit(segments: InternalSegment[], override: SegmentationSplitOverride): void {
  const owning = findOwningCommentaryOnPage(segments, override.originalRef);
  if (!owning) {
    throw new Error(`Comment ${override.originalRef} not found on this page`);
  }
  const original = owning.comments.find(comment => comment.ref === override.originalRef)!;
  const pieces = Comment.split(original, override.pieces);
  const attachIndex = attachIndexForSplit(override.pieces);
  owning.removeCommentWithRef(override.originalRef);
  for (const piece of pieces) owning.addComment(piece);
  const nested = owning.nestedCommentaries[override.originalRef];
  if (nested) {
    delete owning.nestedCommentaries[override.originalRef];
    owning.nestedCommentary(pieces[attachIndex].ref).addAll(nested);
  }
}

function applyCommentMerge(segments: InternalSegment[], override: SegmentationMergeOverride): void {
  const owning = findOwningCommentaryOnPage(segments, override.refs[0]);
  if (!owning) {
    throw new Error(`Comment ${override.refs[0]} not found on this page`);
  }
  const commentary = owning;
  const matched = override.refs.map(ref => {
    const comment = commentary.comments.find(c => c.ref === ref);
    if (!comment) {
      throw new Error(`Comment ${ref} isn't a sibling of ${override.refs[0]}`);
    }
    return comment;
  });
  const merged = Comment.merge(matched);
  for (const ref of override.refs) commentary.removeCommentWithRef(ref);
  commentary.addComment(merged);
  for (const ref of override.refs) {
    const nested = commentary.nestedCommentaries[ref];
    if (nested) {
      delete commentary.nestedCommentaries[ref];
      commentary.nestedCommentary(merged.ref).addAll(nested);
    }
  }
}

class LinkGraph {
  graph: Record<string, Set<string>> = {};
  links: Record<string, Record<string, sefaria.TextLink>> = {}
  textResponses: Record<string, sefaria.TextResponse> = {};
  referencedMishnaRefs = new Set<string>();
  // TODO(typescript): don't cache the result if the link graph is incomlete
  complete = true;

  hasLink(sourceRef: string, targetRef: string): boolean {
    return this.getGraph(sourceRef).has(targetRef);
  }

  getGraph(sourceRef: string): Set<string> {
    if (!(sourceRef in this.graph)) {
      this.graph[sourceRef] = new Set<string>();
    }
    return this.graph[sourceRef];
  }

  addLink(sourceRef: string, link: sefaria.TextLink): void {
    this.getGraph(sourceRef).add(link.ref);
    if (this.links[sourceRef] === undefined) {
      this.links[sourceRef] = {};
    }
    this.links[sourceRef][link.ref] = link;
  }
}

function textRequestEndpoint(ref: string): string {
  const params = [
    ["wrapLinks", "0"],
    ["commentary", "0"],
    ["context", "0"],
    ["wrapNamedEntities", "1"],
  ].map(pair => pair.join("=")).join("&");
  return `/texts/${ref}?${params}`;
}

export class ApiException extends Error {
  static SEFARIA_HTTP_ERROR = 1;
  static UNEQAUL_HEBREW_ENGLISH_LENGTH = 2;

  constructor(
    message: string,
    readonly httpStatus: number,
    readonly internalCode: number,
  ) {
    super(message);
  }
}

type Alternate =
  "" | "Koren Tanakh" | "Vilna Shas" | "William Davidson" | "Unvocalized"
  | typeof AI_EDIT_COMMENT_NAME;
const ALTERNATE_DEFAULT: Alternate = "";
interface AlternateMetadata {
  hebrewName: string;
  commonLanguage?: "hebrew" | "english";
}
const ALTERNATES: Record<Alternate, AlternateMetadata> = {
  /* eslint-disable quote-props */
  "": {
    hebrewName: "",
  },
  "Koren Tanakh": {
    hebrewName: "קורן",
    commonLanguage: "english",
  },
  "Vilna Shas": {
    hebrewName: 'ש"ס וילנא',
    commonLanguage: "hebrew",
  },
  "William Davidson": {
    hebrewName: "קורן - שטיינזלץ",
  },
  "AI Edit": {
    hebrewName: "AI",
  },
  "Unvocalized": {
    hebrewName: 'תנ"ך ללא ניקוד',
    commonLanguage: "english",
  },
  /* eslint-enable quote-props */
};

const YERUSHALMI_BOOK_REF_NAMES = new Set(
  Array.from(books.allBooks)
    .filter(book => book.isYerushalmi())
    .map(book => book.bookNameForRef()),
);

class BulkTextGroup {
  constructor(
    readonly key: string,
    readonly refs: string[],
    readonly urlExtension: string,
    readonly alternateKind: Alternate,
  ) {}
}

function isSefariaError(response: any): response is sefaria.ErrorResponse {
  return "error" in response;
}

const LOTS_OF_NON_BREAKING_SPACES = new RegExp(String.fromCharCode(160) + "{4,}", 'g');

export abstract class AbstractApiRequestHandler {
  private applicableCommentaries: CommentaryType[];

  constructor(
    protected readonly bookName: string,
    protected readonly page: string,
    protected readonly requestMaker: RequestMaker,
    protected readonly logger: Logger,
  ) {
    this.applicableCommentaries = this.getApplicableCommentaries();
  }

  protected abstract makeId(): string;

  protected makeSubRef(mainRef: string, index: number): string {
    if (mainRef.includes("-")) {
      const lastColon = mainRef.lastIndexOf(":");
      const range = mainRef.substring(lastColon + 1);
      const start = parseInt(range.split("-")[0]);
      return `${mainRef.substring(0, lastColon)}:${start + index}`;
    } else {
      return `${mainRef}:${index + 1}`;
    }
  }

  protected makeTitle(): string {
    return `${this.book().canonicalName} ${this.page}`;
  }

  protected abstract makeTitleHebrew(): string;

  private replaceLotsOfNonBreakingSpacesWithNewlines(text: string): string {
    return text.replace(LOTS_OF_NON_BREAKING_SPACES, "<br>");
  }

  // eslint-disable-next-line  @typescript-eslint/no-unused-vars
  protected translateHebrewText(text: sefaria.TextType, ref: string): sefaria.TextType {
    return standardHebrewTransformations(
      sefariaTextTypeTransformation(this.replaceLotsOfNonBreakingSpacesWithNewlines)(text));
  }

  // eslint-disable-next-line  @typescript-eslint/no-unused-vars
  protected translateEnglishText(text: sefaria.TextType, ref: string): sefaria.TextType {
    return standardEnglishTransformations(text);
  }

  protected maybeSplit(ref: string, hebrew: string, english: string): SplitType {
    return [[hebrew, english]];
  }

  private dedupeTopicComments(segments: InternalSegment[]) {
    const currentSugyaTopics = new Set<string>();
    for (const segment of segments) {
      if (segment.startOfSection) {
        currentSugyaTopics.clear();
      }
      for (const comment of segment.commentary.comments) {
        if (comment.englishName !== "Topics") continue;
        if (currentSugyaTopics.has(comment.ref)) {
          segment.commentary.removeComment(comment);
        } else {
          currentSugyaTopics.add(comment.ref);
        }
      }
    }
  }

  private detectDupes(segments: InternalSegment[]) {
    const comments: Comment[] = [];
    for (const segment of segments) {
      for (const comment of segment.commentary.comments) {
        if (typeof comment.hebrew !== "string" || comment.hebrew.length === 0) continue;
        if (comment.englishName === "Verses") continue; // some verses have identical text!
        comments.push(comment);
      }
    }

    const key = (comment: Comment) => `${comment.englishName} // ${comment.hebrew}`;
    const dupedRefs = new ListMultimap<string, string>();
    for (const comment of comments) {
      dupedRefs.put(key(comment), comment.ref);
    }

    for (const comment of comments) {
      const dupes = dupedRefs.get(key(comment));
      if (dupes.length > 1) {
        comment.duplicateRefs = dupes.filter(x => x !== comment.ref);
      }
    }
  }

  /** Applies human-approved local segment/comment boundary corrections. */
  private applySegmentationOverrides(
    segments: InternalSegment[],
  ): {segments: InternalSegment[]; replacedRefs: string[]} {
    const overridesFile = segmentationOverridesForPage(this.pageRef());
    if (!overridesFile) return {segments, replacedRefs: []};

    const replacedRefs: string[] = [];
    for (const override of overridesFile.overrides) {
      try {
        if (override.kind === "split") {
          if (override.level === "segment") {
            applySegmentSplit(segments, override);
          } else {
            applyCommentSplit(segments, override);
          }
          replacedRefs.push(override.originalRef);
        } else if (override.kind === "merge") {
          if (override.level === "segment") {
            applySegmentMerge(segments, override);
          } else {
            applyCommentMerge(segments, override);
          }
          replacedRefs.push(...override.refs);
        } else {
          throw new Error(`Unknown segmentation override kind: ${JSON.stringify(override)}`);
        }
      } catch (e) {
        this.logger.error(`Skipping segmentation override for ${this.pageRef()}: ${e}`);
      }
    }
    return {segments, replacedRefs};
  }

  private addAiAdditions(segments: InternalSegment[]) {
    const additions = aiEditsForPage(this.pageRef());
    if (!additions) return;

    const maybeNewComment = (
      ref: string,
      maybeOriginalHebrew: sefaria.TextType | undefined,
    ) => {
      let hebrewAddition = additions[ref].hebrew;
      let canReplaceParent = false;
      if (maybeOriginalHebrew && hebrewAddition) {
        if (equalJaggedArrays(maybeOriginalHebrew, hebrewAddition)) {
          hebrewAddition = undefined;
          if (!additions[ref].english) {
            return undefined;
          }
        } else {
          // If the text is the same modulo punctuation, prefer the AI
          canReplaceParent = !isUniqueHebrew(maybeOriginalHebrew, hebrewAddition);
        }
      }
      const comment = new Comment(
        "Versions",
        hebrewAddition ?? "",
        additions[ref].english ?? "",
        ref,
        AI_EDIT_COMMENT_NAME,
        "AI",
      );
      if (canReplaceParent) {
        comment.canReplaceParent = canReplaceParent;
      }
      if (additions[ref].status === "pending") {
        comment.pendingReview = this.pageRef();
      }

      return comment;
    };

    const maybeModelComment = (ref: string) => {
      if (additions[ref].status !== "pending") return undefined;
      const model = additions[ref].model ?? "AI";
      return new Comment(
        "Model",
        model,
        model,
        `${ref}-model`,
        "Model",
        "מודל",
      );
    };

    for (const segment of segments) {
      if (additions[segment.ref]) {
        const newComment = maybeNewComment(segment.ref, segment.hebrew);
        if (newComment) {
          segment.commentary.addComment(newComment);
          const modelComment = maybeModelComment(segment.ref);
          if (modelComment) {
            segment.commentary.nestedCommentary(newComment.ref).addComment(modelComment);
          }
        }
      }

      // TODO: go to nested comments
      for (const comment of segment.commentary.comments) {
        if (additions[comment.ref]) {
          const newComment = maybeNewComment(comment.ref, comment.hebrew);
          if (newComment) {
            const nested = segment.commentary.nestedCommentary(comment.ref);
            nested.addComment(newComment);
            const modelComment = maybeModelComment(comment.ref);
            if (modelComment) {
              nested.nestedCommentary(newComment.ref).addComment(modelComment);
            }
          }
        }
      }
    }
  }

  /** Called before postProcessAllSegments(). */
  protected postProcessSegment(segment: InternalSegment): InternalSegment {
    return segment;
  }

  protected postProcessAllSegments(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    segments: InternalSegment[], ...extraValues: any[]
  ): InternalSegment[] {
    return segments;
  }

  protected injectSegmentSeperators(segments: InternalSegment[]): InternalSegment[] {
    const newSegments = [];
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (segment.ref === SEGMENT_SEPERATOR_REF) {
        segments[i + 1].startOfSection = true;
      } else {
        newSegments.push(segment);
      }
    }
    return newSegments;
  }

  protected extraSegments(): Section[] {
    return [];
  }

  protected linkDepth(): number {
    return 2;
  }

  protected pageRef(): string {
    const book = this.book();
    return `${book.bookNameForRef()} ${book.rewriteSectionRef(this.page)}`;
  }

  handleRequest(): Promise<ApiResponse> {
    const ref = this.pageRef();
    const underlyingRefs = this.expandRef(ref);

    const textRequest = this.makeTextRequest(ref, underlyingRefs);
    const linksTraversalTimer = this.logger.newTimer();
    const linkGraphRequest = this.linksTraversal(
      this.startingLinkGraph(), ListMultimap.identity(underlyingRefs), this.linkDepth(), true)
      .finally(() => linksTraversalTimer.finish("links traversal"));
    return Promise.all([
      textRequest,
      linkGraphRequest.then(linkGraph => {
        const textRequestRefs = new Set<string>();
        const addTextRequestRef = (requestRef: string) => {
          if (!(requestRef in linkGraph.textResponses)
            && !underlyingRefs.some(underlyingRef => requestRef.startsWith(underlyingRef))) {
            textRequestRefs.add(requestRef);
          }
        };
        for (const [key, graph] of Object.entries(linkGraph.graph)) {
          addTextRequestRef(key);
          for (const targetRef of graph) {
            const link = linkGraph.links[key]?.[targetRef];
            addTextRequestRef(link?.expandedContextRef ?? targetRef);
          }
        }

        return this.fetchData(Array.from(textRequestRefs), ref)
          .then(fetched => {
            for (const [fetchedRef, textResponse] of Object.entries(fetched[ALTERNATE_DEFAULT])) {
              linkGraph.textResponses[fetchedRef] = textResponse;
            }
            for (const [alternateKey, fetchedAlternates] of Object.entries(fetched)) {
              if (alternateKey !== ALTERNATE_DEFAULT) {
                for (const [fetchedRef, textResponse] of Object.entries(fetchedAlternates)) {
                  const originalTextResponse = linkGraph.textResponses[fetchedRef];
                  if (!originalTextResponse) {
                    if (!linkGraph.complete) this.logger.error(`No alternate for ${fetchedRef}`);
                    continue;
                  }
                  if (!originalTextResponse.alternates) {
                    originalTextResponse.alternates = {};
                  }
                  originalTextResponse.alternates![alternateKey] = textResponse;
                }
              }
            }
          })
          .then(() => linkGraph);
      }),
      ...this.extraPromises(),
    ]).then(args => this.transformData(...args));
  }

  protected extraPromises(): Promise<any>[] {
    return [];
  }

  protected expandRef(ref: string): string[] {
    return [ref];
  }

  private makeTextRequest(ref: string, underlyingRefs: string[]): Promise<sefaria.TextResponse> {
    if (underlyingRefs.length === 1 && ref === underlyingRefs[0]) {
      const bulkTextGroups = this.groupRefsByCustomParameters([ref]);
      const main = this.requestMaker.makeRequest<sefaria.TextResponse>(textRequestEndpoint(ref));
      const others = [];
      for (const bulkTextGroup of bulkTextGroups.slice(1)) {
        others.push(
          this.requestMaker.makeRequest<sefaria.TextResponse>(
            textRequestEndpoint(ref) + bulkTextGroup.urlExtension + `&tp=${bulkTextGroup.key}`)
            .then(x => [bulkTextGroup.alternateKind, x]));
      }
      return Promise.all([main, Promise.all(others)])
        .then(promises => {
          const [mainResponse, alternates] = promises;
          mainResponse.alternates = {};
          for (const [alternateKind, alternate] of alternates) {
            mainResponse.alternates[alternateKind as string] = alternate as sefaria.TextResponse;
          }
          return mainResponse;
        });
    }
    return this.fetchData(underlyingRefs, ref + "_bulk_root")
      .then(fetchedData => {
        const response: sefaria.TextResponse = {
          he: [],
          text: [],
          ref,
          refsPerSubText: [],
          alternates: {},
        };

        for (const [alternateKey, fetchedAlternates] of Object.entries(fetchedData)) {
          if (alternateKey !== ALTERNATE_DEFAULT) {
            response.alternates![alternateKey] = fetchedAlternates[ref];
          }
        }

        for (const underlyingRef of underlyingRefs) {
          const underlyingRefData = fetchedData[ALTERNATE_DEFAULT][underlyingRef];
          let {he, text} = underlyingRefData;
          const addSegment = (
            hebrew: sefaria.TextType,
            english: sefaria.TextType,
            segmentRef: string,
          ) => {
            (response.he as string[]).push(hebrew as string);
            (response.text as string[]).push(english as string);
            response.refsPerSubText!.push(segmentRef);
          };
          if (typeof he === "string") {
            addSegment(he, text, underlyingRef);
          } else {
            he = he.flat();
            text = (text as any).flat();
            const addSegmentRange = (
              prefixRef: string, segmentIndices: number[], suffixIndices: number[]) => {
              for (let i = 0; i < segmentIndices.length; i++) {
                addSegment(
                  he[segmentIndices[i]],
                  text[segmentIndices[i]],
                  // The -1 here is a hack, since makeSubRef typically expects zero-indexed offsets.
                  this.makeSubRef(prefixRef, suffixIndices[i] - 1));
              }
            };

            if (Number.isNaN(parseInt(underlyingRef.slice(-1))) || !underlyingRef.includes("-")) {
              addSegmentRange(underlyingRef, _.range(he.length), _.range(1, he.length + 1));
              continue;
            }

            const [baseRef, refRange] = splitOnBookName(underlyingRef);
            const [start, end] = refRange.split("-");

            const chapterAndVerse = (combined: string): [string, number] => {
              const [chapter, verse] = combined.split(":");
              return [chapter, parseInt(verse)];
            };

            if (start.includes(":") && end.includes(":")) {
              const [startChapter, startVerse] = chapterAndVerse(start);
              const [endChapter, endVerse] = chapterAndVerse(end);
              addSegmentRange(
                `${baseRef} ${startChapter}`,
                _.range(he.length - endVerse),
                _.range(startVerse, startVerse + he.length - endVerse));
              addSegmentRange(
                `${baseRef} ${endChapter}`,
                _.range(he.length - endVerse, he.length),
                _.range(endVerse));
              continue;
            }

            if (start.includes(":")) {
              const [startChapter, startVerse] = chapterAndVerse(start);
              addSegmentRange(
                `${baseRef} ${startChapter}`,
                _.range(he.length),
                _.range(startVerse, startVerse + he.length));
            } else {
              addSegmentRange(
                baseRef,
                _.range(he.length),
                _.range(parseInt(start), parseInt(start) + he.length));
            }
          }
        }
        return response;
      });
  }

  private linksRequestUrl(ref: string) {
    return `/links/${ref}?with_text=0`;
  }

  private linksTraversal(
    linkGraph: LinkGraph,
    refsInRound: ListMultimap<string, string>,
    remainingDepth: number,
    isRoot: boolean,
  ): Promise<LinkGraph> {
    if (remainingDepth === 0) {
      return Promise.resolve(linkGraph);
    }

    const nextRefs: string[] = [];
    if (isRoot) {
      for (const targetRefs of Object.values(linkGraph.graph)) {
        nextRefs.push(...targetRefs);
      }
    }

    const allLinksRequests = Promise.allSettled(
      Array.from(refsInRound.keys()).map(ref => {
        if (SYNTHETIC_REFS.has(ref)) {
          return Promise.resolve<sefaria.TextLink[]>([]);
        }
        this.logger.debug(`Traversal: [${remainingDepth}]: ${ref}`);
        const url = this.linksRequestUrl(ref);
        return this.requestMaker.makeRequest<sefaria.TextLink[] | sefaria.ErrorResponse>(url).then(
          x => {
            if (LOG_TRAVERSAL) {
              this.logger.debug(`Traversal: [${remainingDepth}]: ${ref}: finished`);
            }
            return x;
          });
      }));

    return allLinksRequests.then(allLinksResponses => {
      const refsInRoundKeys = Array.from(refsInRound.keys());

      for (let i = 0; i < allLinksResponses.length; i++) {
        const linksResponse = allLinksResponses[i];
        if (linksResponse.status === "rejected" || isSefariaError(linksResponse.value)) {
          this.logger.error("Links request error", linksResponse);
          linkGraph.complete = false;
          continue;
        }

        const ref = refsInRoundKeys[i];
        const mergedRefs = refsInRound.get(ref);
        for (const link of linksResponse.value) {
          const commentaryType = this.matchingCommentaryType(link);
          if (!commentaryType) continue;

          this.maybeRewriteLinkRef(commentaryType, link);

          const targetRef = link.ref;
          if (this.ignoreLink(mergedRefs, targetRef)) {
            continue;
          }
          if (targetRef in linkGraph.graph) {
            continue;
          }
          let sourceRefIndex = Math.min(
            ...mergedRefs.map(x => link.anchorRefExpanded.indexOf(x)).filter(x => x !== -1));
          if (sourceRefIndex === Infinity) {
            sourceRefIndex = 0;
          }
          if (targetRef.startsWith("Introductions to the Babylonian Talmud")
            && targetRef.includes("Summary of Perek")) {
            sourceRefIndex = link.anchorRefExpanded.length - 1;
          }
          const sourceRef = linkGraph.referencedMishnaRefs.has(ref)
            ? ref
            : link.anchorRefExpanded[sourceRefIndex];
          if (linkGraph.hasLink(sourceRef, targetRef)
            || (!isRoot && commentaryType.ignoreIfNotTypeLevel)) {
            continue;
          }
          linkGraph.addLink(sourceRef, link);

          if (remainingDepth !== 0 && this.shouldTraverseNestedRef(commentaryType, link)) {
            nextRefs.push(targetRef);
          }
        }
      }
      return this.linksTraversal(linkGraph, mergeRefs(nextRefs), remainingDepth - 1, false);
    });
  }

  // Allows for creating synthetic links from what's known statically.
  protected startingLinkGraph(): LinkGraph {
    return new LinkGraph();
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected ignoreLink(mergedSourceRefs: string[], targetRef: string): boolean {
    return false;
  }

  protected maybeRewriteLinkRef(commentaryType: CommentaryType, link: sefaria.TextLink): void {
    const book = books.byCanonicalName[link.collectiveTitle?.en ?? ""];
    if (book?.isBibleBook()) {
      if (link.ref.includes(":")) {
        const expandedRefs = expandRef(link.ref)!;
        const passage = getTanakhPassage(expandedRefs[0]);
        if (passage) {
          link.originalRefsBeforeRewriting = expandedRefs;
          const context = surroundingContext(passage, expandedRefs[0], 10);
          link.expandedRefsAfterRewriting = context;
          link.ref = `${context[0]}-${splitOnBookName(context.at(-1)!)[1]}`;
        }
      } else {
        link.expandedRefsAfterRewriting = (
          _.range(1, segmentCount(link.ref)!).map(x => `${link.ref}:${x}`));
      }
    } else if (book?.isMishna()) {
      if (link.ref.includes(":")) {
        const expandedRefs = expandRef(link.ref) ?? [];
        const chapterContext = fullChapterRefsForMishna(expandedRefs);
        if (chapterContext) {
          const isAlreadyFullChapter = chapterContext.expandedChapterRefs.every(
            chapterSegmentRef => expandedRefs.includes(chapterSegmentRef));
          if (isAlreadyFullChapter) {
            link.expandedRefsAfterRewriting = expandedRefs;
          } else {
            link.originalRefsBeforeRewriting = expandedRefs;
            link.expandedRefsAfterRewriting = chapterContext.expandedChapterRefs;
            link.expandedContextRef = chapterContext.chapterRef;
          }
        }
      } else {
        const chapterSegmentCount = segmentCount(link.ref);
        if (chapterSegmentCount) {
          link.expandedRefsAfterRewriting = (
            _.range(1, chapterSegmentCount + 1).map(
              segmentIndex => `${link.ref}:${segmentIndex}`));
        }
      }
    }
    if (this.isMesoratHashasTalmudRef(commentaryType, link)) {
      const newRef = getSugyaSpanningRef(link.collectiveTitle?.en ?? "", link.ref);
      if (!newRef) return;
      link.originalRefsBeforeRewriting = expandRef(link.ref);
      link.ref = newRef;
      link.expandedRefsAfterRewriting = expandRef(newRef);
    }
  }

  private isMesoratHashasTalmudRef(
    commentaryType: CommentaryType, link: sefaria.TextLink,
  ): boolean {
    return commentaryType.englishName === "Mesorat Hashas" && link.category === "Talmud";
  }

  private shouldTraverseNestedRef(commentaryType: CommentaryType, link: sefaria.TextLink): boolean {
    return (commentaryType.allowNestedTraversals
      || this.isMesoratHashasTalmudRef(commentaryType, link));
  }

  private fetchData(
    refs: string[],
    requestId: string,
  ): Promise<Record<string, Record<string, sefaria.TextResponse>>> {
    if (refs.length === 0) {
      const result: any = {};
      result[ALTERNATE_DEFAULT] = {};
      return Promise.resolve(result);
    }

    const timer = this.logger.newTimer();
    const fetched: Record<string, Record<string, sefaria.TextResponse>> = {};
    const nestedPromises: Promise<unknown>[] = [];

    // 40 seems to be a sweet spot for speed. Perhaps it's because it limits the number of requests
    // without making any of those requests heavyweight.
    const shardSize = 40;

    const setFetchResult = (
      alternate: Alternate, ref: string, textResponse: sefaria.TextResponse,
    ) => {
      if (!(alternate in fetched)) fetched[alternate] = {};
      fetched[alternate][ref] = textResponse;
    };

    // Sorting helps maintain expected outputs for tests, and also for debugging queries that may go
    // awry. There isn't much need to use mergeRefs(), and in fact it may cause problems with the
    // maintaining a stable shard size.
    refs = Array.from(refs);
    refs.sort(refSorter);
    for (const syntheticRef of SYNTHETIC_REFS) {
      if (refs.includes(syntheticRef)) {
        setFetchResult("", syntheticRef, {ref: syntheticRef, he: "", text: ""});
        const [first, last] = [
          refs.indexOf(syntheticRef), refs.lastIndexOf(syntheticRef)];
        refs.splice(first, last - first + 1);
      }
    }

    for (const bulkTextGroup of this.groupRefsByCustomParameters(refs)) {
      for (let i = 0; i < bulkTextGroup.refs.length; i += shardSize) {
        const delimitedRefs = bulkTextGroup.refs.slice(i, i + shardSize).join("|");
        let url = `/bulktext/${delimitedRefs}?useTextFamily=1`;
        // The tp parameter is helpful for debugging and maintaining stability of recorded test data
        url += `&tp=${requestId}@${bulkTextGroup.key}_${i}`;
        url += bulkTextGroup.urlExtension;
        nestedPromises.push(
          this.requestMaker.makeRequest<sefaria.BulkTextResponse>(url).then(allTexts => {
            for (const ref of Object.keys(allTexts)) {
              const response = allTexts[ref];
              setFetchResult(bulkTextGroup.alternateKind, ref, {
                he: response.he,
                text: response.en,
                ref,
              });
            }
          }));
      }
    }

    return Promise.allSettled(nestedPromises)
      .then(() => fetched)
      .finally(() => timer.finish("fetching secondary texts"));
  }

  protected includeUnvocalizedTanakh(): boolean {
    return true;
  }

  private groupRefsByCustomParameters(refs: string[]): BulkTextGroup[] {
    const indexed = new ListMultimap<string, string>();
    const kinds: Record<string, [string, Alternate]> = {
      /* eslint-disable quote-props */
      "Tanakh": ["&ven=Tanakh: The Holy Scriptures, published by JPS", ALTERNATE_DEFAULT],
      "TanakhKoren": ["&ven=The Koren Jerusalem Bible", "Koren Tanakh"],
      "Vilna Shas": ["&vhe=Wikisource Talmud Bavli", "Vilna Shas"],
      "William Davidson": [
        "&vhe=William Davidson Edition - Hebrew&ven=William Davidson Edition - English",
        "William Davidson",
      ],
      "Unvocalized": ["&vhe=Tanach with Text Only", "Unvocalized"],
      // "Vilna Shas": ["&vhe=William Davidson Edition - Aramaic", "Vilna Shas"],
      "Standard": ["", ALTERNATE_DEFAULT],
      /* eslint-enable quote-props */
    };
    for (const ref of refs) {
      const title = ref.slice(0, ref.lastIndexOf(" "));
      const book = books.byCanonicalName[title];
      if (book?.isBibleBook()) {
        indexed.put("Tanakh", ref);
        indexed.put("TanakhKoren", ref);
        if (this.includeUnvocalizedTanakh()) {
          indexed.put("Unvocalized", ref);
        }
      } else if (book?.isTalmud()) {
        indexed.put("Standard", ref);
        indexed.put("Vilna Shas", ref);
      } else if (YERUSHALMI_BOOK_REF_NAMES.has(title)) {
        indexed.put("Standard", ref);
        indexed.put("William Davidson", ref);
      } else {
        indexed.put("Standard", ref);
      }
    }
    const result = [];
    for (const [key, groupedRefs] of indexed.asMap().entries()) {
      const [extension, alternateKind] = kinds[key]!;
      result.push(new BulkTextGroup(key, groupedRefs, extension, alternateKind));
    }
    return result;
  }

  private preformatSegments(
    hebrew: string[], english: string[], lax = false, ref = "",
  ): [string[], string[]] {
    if (typeof hebrew === "string") {
      hebrew = [hebrew];
    }
    if (typeof english === "string") {
      english = [english];
    }
    if (Array.isArray(hebrew.concat(english)[0])) {
      const newHebrew: string[][] = [];
      const newEnglish: string[][] = [];
      for (let i = 0; i < hebrew.length; i++) {
        const [currentHebrew, currentEnglish] = this.preformatSegments(
          // @ts-ignore
          hebrew[i], english[i], lax, ref);
        // Flattening is relevant for refs which are rewritten (like Yerushalmi pages) that span
        // multiple sections (i.e. multiple halachot/chapters).
        newHebrew.push(currentHebrew);
        newEnglish.push(currentEnglish);
      }
      return [newHebrew.flat(), newEnglish.flat()];
    }

    // https://github.com/Sefaria/Sefaria-Project/issues/543
    if (hebrew.length - 1 === english.length && isHadran(hebrew.slice(-1))) {
      english.push("");
    }

    if (!this.allowUnequalEnglishLength() && !lax && english.length > hebrew.length) {
      const filtered = filterNonEnglishOverflow(hebrew, english);
      if (filtered.removed.length > 0) {
        this.logger.error("Removing non-English overflow translation segments: ", filtered.removed);
        reportMismatch({
          kind: "otherLanguageOverflow",
          ref,
          hebrewLength: hebrew.length,
          englishLength: english.length,
          extra: filtered.removed,
          resolved: filtered.english.length === hebrew.length,
        });
        english = filtered.english;
      }
    }

    if (this.allowUnequalEnglishLength() || lax) {
      while (hebrew.length < english.length) {
        hebrew.push("");
      }
      while (english.length < hebrew.length) {
        english.push("");
      }
    } else if (hebrew.length !== english.length) {
      const extra = hebrew.slice(english.length).concat(english.slice(hebrew.length));
      this.logger.error("Unmatched text/translation: ", extra);
      reportMismatch({
        kind: "genericMismatch",
        ref,
        hebrewLength: hebrew.length,
        englishLength: english.length,
        extra,
        resolved: false,
      });
      throw new ApiException(
        `Hebrew length (${hebrew.length} != English length (${english.length})`,
        500,
        ApiException.UNEQAUL_HEBREW_ENGLISH_LENGTH);
    }

    return [hebrew, english];
  }

  protected allowUnequalEnglishLength(): boolean {
    return false;
  }

  private transformData(
    textResponse: sefaria.TextResponse,
    linkGraph: LinkGraph,
    ...extraValues: any[]
  ): ApiResponse {
    const timer = this.logger.newTimer();
    const mainRef = textResponse.ref;

    // TODO: There is dangling English text here. It's been reported to Sefaria but there's a war
    // right now..., so let's keep this fix here for now.
    if (this.bookName === "Numbers" && this.page === "25" && textResponse.text.length === 19) {
      (textResponse.text as string[]).pop();
    }

    const [hebrew, english] = this.preformatSegments(
      textResponse.he as string[],
      textResponse.text as string[],
      false,
      mainRef);

    const preformatedAlternates: Record<string, {hebrew: string[], english: string[]}> = {};
    for (const [alternateKind, alternate] of Object.entries(textResponse.alternates ?? {})) {
      if (alternate === undefined) {
        // TODO: explore why this is happening
        this.logger.error("Undefined alternate", alternateKind, textResponse.ref);
        continue;
      }
      const preformated = this.preformatSegments(
        alternate.he as string[],
        alternate.text as string[],
        true,
        textResponse.ref);
      preformatedAlternates[alternateKind] = {hebrew: preformated[0], english: preformated[1]};
    }

    let segments: InternalSegment[] = [];
    for (let i = 0; i < hebrew.length; i++) {
      const ref = (() => {
        if (textResponse.refsPerSubText) {
          return textResponse.refsPerSubText[i];
        } else if (textResponse.isSpanning) {
          return this.getSpanningRef(textResponse, i);
        }
        return this.makeSubRef(mainRef, i);
      })();
      for (const [currentHebrew, currentEnglish] of this.maybeSplit(ref, hebrew[i], english[i])) {
        const footnotesResult = FootnotesExtractor.extract(
          {he: currentHebrew, text: currentEnglish, ref});
        const segment = new InternalSegment({
          ref,
          hebrew: this.translateHebrewText(footnotesResult.comment.he, ref),
          english: this.translateEnglishText(footnotesResult.comment.text, ref),
        });
        this.addComments(ref, ref, segment.commentary, linkGraph, {count: 0});
        for (const footnote of footnotesResult.footnotes) {
          segment.commentary.addComment(
            Comment.create(Comment.fakeTextLink, footnote, "Footnotes", this.logger));
        }
        for (const topicComment of extractTopicComments(currentHebrew, currentEnglish)) {
          segment.commentary.addComment(topicComment);
        }

        for (const [alternateKind, alternate] of (
          sortedEntries(preformatedAlternates, Object.keys(ALTERNATES)))) {
          const alternateMetadata = ALTERNATES[alternateKind as Alternate];
          const comment = new Comment(
            "Versions",
            this.translateHebrewText(alternate.hebrew[i], ref),
            this.translateEnglishText(alternate.english[i], ref),
            segment.ref,
            alternateKind,
            alternateMetadata?.hebrewName ?? alternateKind,
          );
          if (alternateMetadata?.commonLanguage === "hebrew") {
            comment.isUnique = isUniqueHebrew(segment.hebrew, comment.hebrew);
          } else if (alternateMetadata?.commonLanguage === "english") {
            comment.isUnique = isUniqueEnglish(segment.english, comment.english);
          }
          segment.commentary.addComment(comment);
        }

        segments.push(segment);
      }
    }

    segments = this.injectSegmentSeperators(segments);
    this.dedupeTopicComments(segments);
    this.detectDupes(segments);
    segments = segments.map(x => this.postProcessSegment(x));
    segments = this.postProcessAllSegments(segments, ...extraValues);
    // Runs after postProcessAllSegments, not before: TalmudApiRequestHandler's Steinsaltz In-Depth
    // injection (addSteinsaltzData, called from postProcessAllSegments) zips segments
    // *positionally* against a separate Steinsaltz notes array — it has no idea a segmentation
    // override exists. Running the override after that step means Steinsaltz In-Depth is already
    // correctly attached to each *original* segment by the time this runs, so it gets carried
    // along correctly by the same commentary.addAll()/attachExistingCommentary logic that already
    // carries every other commentary type — instead of the zip silently misaligning against
    // whatever new segment shape the override produced.
    const {segments: overriddenSegments, replacedRefs} = this.applySegmentationOverrides(segments);
    segments = overriddenSegments;
    this.addAiAdditions(segments);

    if (segments.length === 0) {
      this.logger.log(`No segments for ${mainRef}`);
    }

    timer.finish("transformData");

    return {
      id: checkNotUndefined(this.makeId(), "makeId"),
      title: checkNotUndefined(this.makeTitle(), "title"),
      titleHebrew: checkNotUndefined(this.makeTitleHebrew(), "titleHebrew"),
      sections: segments.map(x => x.toJson()).concat(this.extraSegments()),
      ...(replacedRefs.length > 0 ? {replacedRefs} : {}),
    };
  }

  private addComments(
    rootRef: string,
    ref: string,
    commentary: InternalCommentary,
    linkGraph: LinkGraph,
    countObject: {count: number},
    cycleChecker: Set<string> = new Set(),
  ) {
    for (const linkRef of linkGraph.graph[ref] ?? []) {
      // This is heuristic to attempt to short-circuit comment traversals that never seem to end.
      // Unfortunately we don't want a simple "visited" set since we do want to revisit nodes,
      // but perhaps something that checks to not revisit them unless they reoccur at lower depths
      // would be useful.
      countObject.count++;
      if (countObject.count > 4000) {
        this.logger.error(`Halting comment traversal for ${rootRef} at ${countObject.count}`);
        return;
      }

      if (cycleChecker.has(linkRef)) continue;
      const link = linkGraph.links[ref][linkRef];
      const responseRef = link.expandedContextRef ?? linkRef;
      const linkResponse = linkGraph.textResponses[responseRef];
      if (!linkResponse || isSefariaError(linkResponse)) continue; // Don't process failed requests
      if (!linkResponse.he && !linkResponse.text) continue;
      if (linkResponse.he.length === 0 && linkResponse.text.length === 0) continue;

      const commentaryType = this.matchingCommentaryType(link)!;

      if (this.isCommunityTranslation(link)) {
        const translationRef = "Translation on " + linkResponse.ref;
        linkGraph.textResponses[translationRef] = {
          he: "", text: linkResponse.text, ref: translationRef};
        linkResponse.text = "";
        linkGraph.addLink(linkRef, {
          ...Comment.fakeTextLink,
          collectiveTitle: {en: "Community Translation", he: ""},
          ref: translationRef,
        });
      }

      const nestedCommentary = commentary.nestedCommentary(linkRef);

      // When text was fetched at the chapter level (expandedContextRef), restore link.ref so the
      // comment, its footnotes, and its nestedCommentary lookup keep the specific mishna ref
      // (avoiding collisions when multiple mishnayot from the same chapter appear on one segment).
      const {comment, footnotes} = FootnotesExtractor.extract(
        link.expandedContextRef ? {...linkResponse, ref: link.ref} : linkResponse);
      commentary.addComment(Comment.create(link, comment, commentaryType.englishName, this.logger));
      if (commentaryType.englishName === "Verses") {
        const context = llmGeneratedTopicForLink(link)?.surroundingContext;
        if (context) {
          nestedCommentary.addComment(new Comment(
            "Context",
            context.hebrew,
            context.english,
            `llm-context: ${ref}`,
            "", ""));
        }
      } else if (commentaryType.englishName === "Referenced Mishna") {
        this.addReferencedMishnaExpandedContext(linkRef, nestedCommentary, linkGraph);
      }

      for (const footnote of footnotes) {
        nestedCommentary.addComment(Comment.create(link, footnote, "Footnotes", this.logger));
      }

      for (const [alternateKind, alternate] of (
        sortedEntries(linkResponse.alternates ?? {}, Object.keys(ALTERNATES)))) {
        if (isSefariaError(alternate)) continue;
        nestedCommentary.addComment(new Comment(
          "Versions",
          alternate.he,
          alternate.text,
          alternate.ref,
          alternateKind,
          ALTERNATES[alternateKind as Alternate]?.hebrewName ?? alternateKind,
          internalLinkableRef(alternate.ref)?.toUrlPathname(),
          link.originalRefsBeforeRewriting,
          link.expandedRefsAfterRewriting,
        ));
      }

      cycleChecker.add(ref);
      this.addComments(
        rootRef,
        linkRef,
        nestedCommentary,
        linkGraph,
        countObject,
        cycleChecker);
      cycleChecker.delete(ref);
    }
  }

  private addReferencedMishnaExpandedContext(
    referencedMishnaRef: string,
    nestedCommentary: InternalCommentary,
    linkGraph: LinkGraph,
  ): void {
    const mishnaLinksByChapter = new ListMultimap<string, sefaria.TextLink>();
    for (const nestedLinkRef of linkGraph.graph[referencedMishnaRef] ?? []) {
      const nestedLink = linkGraph.links[referencedMishnaRef]?.[nestedLinkRef];
      if (!nestedLink || nestedLink.type !== "mishnah in talmud") continue;
      if (this.matchingCommentaryType(nestedLink)?.englishName !== "Mishnah") continue;
      const chapterRef = nestedLink.expandedContextRef ?? nestedLink.ref;
      mishnaLinksByChapter.put(chapterRef, nestedLink);
    }

    for (const [chapterRef, mishnaLinks] of mishnaLinksByChapter.asMap().entries()) {
      const chapterResponse = linkGraph.textResponses[chapterRef];
      if (!chapterResponse || isSefariaError(chapterResponse)) continue;
      if (!chapterResponse.he && !chapterResponse.text) continue;
      if (chapterResponse.he.length === 0 && chapterResponse.text.length === 0) continue;

      const firstLink = mishnaLinks[0];
      const originalRefs = Array.from(new Set(mishnaLinks.flatMap(
        mishnaLink => (
          mishnaLink.originalRefsBeforeRewriting
          ?? mishnaLink.expandedRefsAfterRewriting
          ?? [mishnaLink.ref]
        ))));
      const syntheticLink: sefaria.TextLink = {
        ...firstLink,
        ref: chapterRef,
        originalRefsBeforeRewriting: originalRefs,
        expandedRefsAfterRewriting: firstLink.expandedRefsAfterRewriting,
      };
      const {comment: chapterComment} = FootnotesExtractor.extract(chapterResponse);
      nestedCommentary.addComment(
        Comment.create(syntheticLink, chapterComment, "Expanded Context", this.logger));
    }
  }

  private isCommunityTranslation(link: sefaria.TextLink): boolean {
    const {sourceRef} = link;
    return sourceRef.startsWith("Tosafot") || sourceRef.startsWith("Rashi");
    return link.versionTitle === "Sefaria Community Translation"
      || link.versionTitle === "Tosafot, Translated by Jan Buckler";
  }

  private getApplicableCommentaries(): CommentaryType[] {
    const applicableCommentaryNames = new Set(this.applicableCommentaryNames());
    if (applicableCommentaryNames.size === 0) {
      return ALL_COMMENTARIES;
    }
    for (const defaultName of ["Translation", "Community Translation", "Footnotes"]) {
      applicableCommentaryNames.add(defaultName);
    }
    return ALL_COMMENTARIES.filter(x => applicableCommentaryNames.has(x.englishName));
  }

  protected applicableCommentaryNames(): string[] {
    return [];
  }

  private matchingCommentaryType(link: sefaria.TextLink): CommentaryType | undefined {
    if (!link.collectiveTitle) {
      this.logger.error("No comment title for", link);
      return undefined;
    }
    const name = link.collectiveTitle.en;
    for (const kind of this.applicableCommentaries) {
      if (kind.shouldHaveIndexedBook && !(name in books.byCanonicalName)) {
        continue;
      }
      if (name === kind.englishName
        || hasMatchingProperty(link, kind, "category")
        || hasMatchingProperty(link, kind, "type")
        || (kind.englishNamePattern && kind.englishNamePattern.test(name))
        || (kind.refPattern && kind.refPattern.test(link.ref))) {
        return kind;
      }
    }
    return undefined;
  }

  private leafStringArrays(nested: unknown): string[][] {
    if (!Array.isArray(nested) || nested.length === 0) {
      return [];
    }
    if (typeof nested[0] === "string") {
      return [nested as string[]];
    }
    const result: string[][] = [];
    for (const child of nested) {
      result.push(...this.leafStringArrays(child));
    }
    return result;
  }

  private getSpanningRef(textResponse: sefaria.TextResponse, i: number): string {
    let count = 0;
    let spanningRefIndex = 0;
    // Sefaria spanning responses can be nested beyond 2D (e.g. [chapter][halakhah][segment] for
    // cross-chapter Yerushalmi refs), while spanningRefs lists one ref per leaf segment array.
    for (const innerList of this.leafStringArrays(textResponse.he)) {
      for (let currentCount = 0; currentCount < innerList.length; (currentCount++, count++)) {
        if (count === i) {
          const spanningRef = textResponse.spanningRefs![spanningRefIndex];
          if (spanningRef === undefined) {
            this.logger.error(textResponse, i, count, spanningRefIndex);
          }
          return this.makeSubRef(spanningRef, currentCount);
        }
      }
      spanningRefIndex++;
    }
    throw new Error(`Can't find index ${i} in ${textResponse.spanningRefs}`);
  }

  protected book(): Book {
    return books.byCanonicalName[this.bookName];
  }
}

function extractTopicComments(hebrew: string, english: string): Comment[] {
  const topicCollector = new SefariaTopicCollector();
  topicCollector.processSingle(hebrew);
  topicCollector.processSingle(english);

  const result = [];
  for (const topic of Array.from(topicCollector.entities).map(topicJson)) {
    const description = (lang: "he" | "en") => {
      let otherTitles = topic.titles.filter(x => x.lang === lang).map(x => x.text);
      const deduper = lang === "he" ? dedupeHebrewRabbiNames : dedupeEnglishRabbiNames;
      otherTitles = deduper(otherTitles);
      otherTitles = otherTitles.filter(x => deduper([x, topic.primaryTitle[lang]]).length === 2);

      let desc = markdown.makeHtml(
        topic.description?.[lang] ?? "").replace(/^<p>/, "").replace(/<\/p>$/, "");
      if (otherTitles.length > 0) {
        if (desc.length > 0) desc += "<br />";
        const aka = lang === "en" ? "a.k.a." : "גם נקרא";
        desc += `${aka}: ${otherTitles.join(", ")}`;
      }
      return desc;
    };
    result.push(
      new Comment(
        "Topics",
        description("he"),
        description("en"),
        `topics/${topic.slug}`,
        topic.primaryTitle.en,
        topic.primaryTitle.he));
  }
  return result;
}

enum RemovalStrategy {
  REMOVE_TOP_LEVEL,
  REMOVE_NESTED,
}

const STEINSALTZ_SUGYA_START = new RegExp(`^<big>[${ALEPH}-${TAV}].*`);
const IGNORE_STEINSALTZ = "<ignore steinsaltz>";

class TalmudApiRequestHandler extends AbstractApiRequestHandler {
  protected makeId(): string {
    return this.page;
  }

  protected makeSubRef(mainRef: string, index: number): string {
    if (this.book().isYerushalmi() && !mainRef.includes("-")) {
      const sectionRef = splitOnBookName(mainRef)[1];
      if (sectionRef.split(":").length === 3) {
        return mainRef;
      }
    }
    return super.makeSubRef(mainRef, index);
  }

  protected makeTitleHebrew(): string {
    return makeAmudSmall(formatDafInHebrew(this.book().hebrewName, this.page));
  }

  protected extraPromises(): Promise<any>[] {
    // TODO(ShekalimApiShortcuts.md): Skip Steinsaltz In-Depth for Yerushalmi because the
    // Steinsaltz API segmentation does not match Sefaria's Guggenheimer segmentation for Shekalim.
    if (this.book().isYerushalmi()) {
      return [Promise.resolve(IGNORE_STEINSALTZ)];
    }
    return [
      this.requestMaker.makeSteinsaltzRequest(this.bookName, this.page.slice(0, -1))
        .catch(() => IGNORE_STEINSALTZ),
    ];
  }

  protected postProcessSegment(segment: InternalSegment): InternalSegment {
    this.resolveDuplicatedNestedCommentaries(segment.commentary);

    for (const comment of segment.commentary.comments) {
      if (comment.englishName === "Steinsaltz"
        && STEINSALTZ_SUGYA_START.test(firstOrOnlyElement(comment.hebrew))) {
        segment.startOfSection = true;
      }
    }

    if (typeof segment.hebrew === "string" && isHadran(segment.hebrew)) {
      segment.hebrew = segment.hebrew.replace(/<br>/g, "");
      segment.english = "";
      const oldCommentary = segment.commentary;
      segment.commentary = new InternalCommentary();
      for (const comment of oldCommentary.comments) {
        if (comment.ref.includes("Summary of Perek")) {
          segment.commentary.addComment(comment);
        }
      }
      segment.hadran = true;
    }

    return segment;
  }

  private resolveDuplicatedNestedCommentaries(commentary: InternalCommentary) {
    const topLevelCommentsByRef = Object.fromEntries(commentary.comments.map(x => [x.ref, x]));
    for (const nestedCommentary of Object.values(commentary.nestedCommentaries)) {
      // It's important that this happens first, so that a comment is repeated at depths 0, 1, and 2
      // is only retained at 0
      this.resolveDuplicatedNestedCommentaries(nestedCommentary);

      for (const nestedComment of nestedCommentary.comments) {
        if (nestedComment.englishName === "Versions"
          || nestedComment.englishName === "Expanded Context") continue;
        const topLevelComment = topLevelCommentsByRef[nestedComment.ref];
        if (!topLevelComment) continue;
        const removalStrategy = this.removalStrategy(topLevelComment, nestedComment);
        if (removalStrategy === RemovalStrategy.REMOVE_TOP_LEVEL) {
          commentary.removeComment(topLevelComment);
        } else if (removalStrategy === RemovalStrategy.REMOVE_NESTED) {
          nestedCommentary.removeComment(nestedComment);
        }
      }
    }
  }

  static REMOVE_TOP_LEVEL_KINDS = new Set([
    "Gilyon HaShas",
    "Maharsha",
    "Maharshal",
    "Meir Lublin",
    "Otzar Laazei Rashi",
  ]);

  private removalStrategy(
    topLevelComment: Comment,
    nestedComment: Comment,
  ): RemovalStrategy | undefined {
    if (TalmudApiRequestHandler.REMOVE_TOP_LEVEL_KINDS.has(nestedComment.englishName)) {
      return RemovalStrategy.REMOVE_TOP_LEVEL;
    }
    return RemovalStrategy.REMOVE_NESTED;
  }

  protected postProcessAllSegments(
    segments: InternalSegment[],
    steinsaltzResult: any,
  ): InternalSegment[] {
    if (this.bookName === "Nazir" && this.page === "33b") {
      return [new InternalSegment({
        hebrew: "אין גמרא לנזיר ל״ג ע״א, רק תוספות (שהם קשורים לדפים אחרים)",
        english: "Nazir 33b has no Gemara, just Tosafot (which are linked to other pages).",
        ref: "synthetic",
      })];
    }
    if (steinsaltzResult !== IGNORE_STEINSALTZ) {
      try {
        this.addSteinsaltzData(steinsaltzResult, this.page, segments);
      } catch (e) {
        this.logger.error(e);
      }
    }
    try {
      this.addChavrutaData(segments);
    } catch (e) {
      this.logger.error(e);
    }

    return segments;
  }

  private addChavrutaFootnotes(
    commentary: InternalCommentary,
    parentRef: string,
    footnotes: Record<string, string>,
  ) {
    const orderedFootnoteEntries = Object.entries(footnotes).sort(
      ([firstKey], [secondKey]) => Number(firstKey) - Number(secondKey),
    );
    if (orderedFootnoteEntries.length === 0) {
      return;
    }
    const nestedCommentary = commentary.nestedCommentary(parentRef);
    for (const [footnoteNumber, footnoteHtml] of orderedFootnoteEntries) {
      nestedCommentary.addComment(new Comment(
        "Footnotes",
        `<sup>${footnoteNumber}</sup> ${footnoteHtml}`,
        "",
        `Footnote ${footnoteNumber} on ${parentRef}`,
        `Footnote ${footnoteNumber}`,
        `הערה ${footnoteNumber}`,
      ));
    }
  }

  private formatChavrutaIntroTitle(intro: ChavrutaIntro): string {
    if (intro.title && intro.perek && intro.title === "הקדמה") {
      return `${intro.title} - ${intro.perek}`;
    }
    return intro.title ?? intro.perek ?? "הקדמת חברותא";
  }

  private addChavrutaTractateIntro(
    segment: InternalSegment,
    tractateIntro: ChavrutaTractateIntro,
  ) {
    const paragraphs: string[] = [];
    const footnotes: Record<string, string> = {};
    if (tractateIntro.subsections) {
      for (const subsection of tractateIntro.subsections) {
        if (subsection.title) {
          paragraphs.push(`<strong class="section-header">${subsection.title}</strong>`);
        }
        paragraphs.push(...subsection.paragraphs);
        Object.assign(footnotes, subsection.footnotes);
      }
    } else {
      paragraphs.push(...(tractateIntro.paragraphs ?? []));
      Object.assign(footnotes, tractateIntro.footnotes ?? {});
    }
    if (paragraphs.length === 0) {
      return;
    }
    const introRef = `Chavruta Intro ${tractateIntro.id}`;
    segment.commentary.addComment(new Comment(
      "Chavruta Intro",
      paragraphs,
      "",
      introRef,
      tractateIntro.title,
      tractateIntro.title,
    ));
    this.addChavrutaFootnotes(segment.commentary, introRef, footnotes);
  }

  private addChavrutaData(segments: InternalSegment[]) {
    const chavrutaData = chavrutaForAmud(this.bookName, this.page);
    if (!chavrutaData) {
      return;
    }

    const segmentsByRef = new Map(
      chavrutaData.amud.segments.map(segmentData => [segmentData.ref, segmentData]),
    );

    if (this.page === this.book().start && segments.length > 0) {
      for (const tractateIntro of chavrutaData.tractateIntros) {
        this.addChavrutaTractateIntro(segments[0], tractateIntro);
      }
    }

    for (const segment of segments) {
      if (segment.hadran) {
        continue;
      }
      const segmentData = segmentsByRef.get(segment.ref);
      if (!segmentData) {
        continue;
      }

      for (const introId of segmentData.introIdsBefore ?? []) {
        const intro = chavrutaData.introsById[introId];
        if (!intro || intro.paragraphs.length === 0) {
          continue;
        }
        const introRef = `Chavruta Intro ${intro.id}`;
        const introTitle = this.formatChavrutaIntroTitle(intro);
        segment.commentary.addComment(new Comment(
          "Chavruta Intro",
          intro.paragraphs,
          "",
          introRef,
          introTitle,
          introTitle,
        ));
        this.addChavrutaFootnotes(segment.commentary, introRef, intro.footnotes);
      }

      if (segmentData.paragraphs.length > 0) {
        const chavrutaRef = `Chavruta on ${segment.ref}`;
        segment.commentary.addComment(new Comment(
          "Chavruta",
          segmentData.paragraphs,
          "",
          chavrutaRef,
          chavrutaRef,
          "חברותא",
        ));
        this.addChavrutaFootnotes(segment.commentary, chavrutaRef, segmentData.footnotes);
      }
    }
  }

  private addSteinsaltzData(steinsaltzResult: any, amud: string, segments: InternalSegment[]) {
    const steinsaltzAmud = amud.endsWith("a") ? 0 : 1;
    const steinsaltzSegments = steinsaltzResult.contents[0].content.filter(
      (s: any) => s.amud === steinsaltzAmud);

    const lengthDifferential = segments.length - steinsaltzSegments.length;
    const hadranSegment = segments.findIndex(segment => segment.hadran);
    if (lengthDifferential === 1 && hadranSegment !== -1) {
      steinsaltzSegments.splice(hadranSegment, 0, {notesHeb: [], notesEng: []});
    } else if (lengthDifferential !== 0) {
      this.logger.error("Unequal segment length", segments.length, steinsaltzSegments.length);
      return;
    }

    for (const [segment, steinsaltz] of _.zip(segments, steinsaltzSegments)) {
      let i = 0;
      for (const [hebrew, english] of makeSteinsaltzCommentPairings(
        steinsaltz.notesHeb, steinsaltz.notesEng)) {
        i += 1;
        const titles = {
          english: english ? english.titleEng : "",
          // the hebrew note only supplies the "title" field, and it's not vocalized.
          hebrew: english ? english.titleHeb : hebrew!.title,
        };
        if (!hebrew) {
          titles.english += ` (${titles.hebrew})`;
          titles.hebrew = "";
        }

        const steinsaltzRef = `Steinsaltz comment #${i} on ` + segment.ref;
        const comment = new Comment(
          "Steinsaltz In-Depth",
          "",
          "",
          steinsaltzRef,
          titles.english,
          titles.hebrew,
        );
        comment.rows = getSteinsaltzCommentRows(hebrew, english, steinsaltzRef, this.logger);
        segment.commentary.addComment(comment);
      }
    }
  }

  protected extraSegments(): Section[] {
    if (this.book().end === this.page) {
      return hadranSegments(this.bookName);
    }
    return [];
  }

  protected startingLinkGraph(): LinkGraph {
    const linkGraph = new LinkGraph();
    for (const [sourceRef, targetRef] of Object.entries(
      mishnaReferencesForPage(this.book(), this.page))) {
      linkGraph.referencedMishnaRefs.add(targetRef);
      linkGraph.addLink(sourceRef, {
        sourceRef: targetRef,
        sourceHeRef: "unused",
        ref: targetRef,
        anchorRef: "unused",
        anchorRefExpanded: ["unused"],
        versionTitle: "unused",
        collectiveTitle: {
          en: "Referenced Mishna",
          he: "unused",
        },
        expandedRefsAfterRewriting: expandRef(targetRef),
      });
    }
    return linkGraph;
  }
}

class TanakhApiRequestHandler extends AbstractApiRequestHandler {
  protected makeId(): string {
    return this.page;
  }

  protected makeTitleHebrew(): string {
    const {hebrewName} = this.book();
    const chapter = intToHebrewNumeral(parseInt(this.page));
    return `${hebrewName} ${chapter}`;
  }

  protected translateHebrewText(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    text: sefaria.TextType, ref: string): sefaria.TextType {
    return sefariaTextTypeTransformation(transformTanakhSpacing)(text);
  }

  protected postProcessSegment(segment: InternalSegment): InternalSegment {
    if (typeof segment.hebrew === "string" && isPehSectionEnding(segment.hebrew)) {
      segment.lastSegmentOfSection = true;
    }
    return segment;
  }
}

export class MishnaApiRequestHandler extends AbstractApiRequestHandler {
  protected makeId(): string {
    return this.page;
  }

  protected makeTitleHebrew(): string {
    const {hebrewName} = this.book();
    const chapter = intToHebrewNumeral(parseInt(this.page));
    return `${hebrewName} ${chapter}`;
  }
}

export class MishnehTorahApiRequestHandler extends AbstractApiRequestHandler {
  protected makeId(): string {
    return this.page;
  }

  protected makeTitleHebrew(): string {
    return mishnehTorahHebrewTitleName(this.book().hebrewName, this.page);
  }
}

export class ShulchanArukhApiRequestHandler extends AbstractApiRequestHandler {
  protected makeId(): string {
    return this.page;
  }

  protected makeTitleHebrew(): string {
    const precomputedChapterTitle = shulchanArukhChapterTitle(
      `${this.book().canonicalName} ${this.page}`);
    const siman = `סימן ${intToHebrewNumeral(parseInt(this.page))}`;
    if (precomputedChapterTitle) return `${siman}: ${precomputedChapterTitle}`;
    return `${this.book().hebrewName}, ${siman}`;
  }

  protected allowUnequalEnglishLength(): boolean {
    return true;
  }
}

export class PenineiHalachaApiRequestHandler extends AbstractApiRequestHandler {
  protected makeId(): string {
    return this.page;
  }

  protected makeTitleHebrew(): string {
    return penineiHalachaHebrewTitleName(this.book().hebrewName, this.page);
  }

  protected allowUnequalEnglishLength(): boolean {
    return true;
  }
}

class WeekdayTorahPortionHandler extends AbstractApiRequestHandler {
  protected makeId(): string {
    return this.page.replace(/\//g, "_");
  }

  protected makeTitleHebrew(): string {
    return "unused";
  }

  protected expandRef(ref: string): string[] {
    const [year, month, day, inIsrael, aliyahNumber] = ref.replace("WeekdayTorah ", "").split("/");
    const date = new JewishCalendar(
      parseInt(year), parseInt(month), parseInt(day), inIsrael === "true");
    return [getWeekdayReading(date)![parseInt(aliyahNumber)]];
  }

  protected includeUnvocalizedTanakh(): boolean {
    return false;
  }

  protected postProcessAllSegments(segments: InternalSegment[]): InternalSegment[] {
    for (const segment of segments.slice(0, -1)) {
      segment.defaultMergeWithNext = true;
    }
    return segments;
  }
}

const ANNENU_PARENT_REFS = new Set([
  "Siddur Ashkenaz, Weekday, Shacharit, Amidah, Redemption 1",
  "Siddur Sefard, Weekday Shacharit, Amidah 47",
]);

function aseretYimeiTeshuvaStyle(text: string): string {
  return `<span class="aseret-yimei-teshuva">${text}</span>`;
}

function unsmall(text: string): string {
  return text.replace(/<small>/g, "").replace(/<\/small>/g, "");
}

function createAnnenuSegment() {
  const segment = new InternalSegment({
    hebrew: readUtf8("siddur/annenu.txt"),
    english: "",
    ref: "tp::Annenu",
  });
  segment.commentary.addComment(Comment.create(
    {
      sourceRef: "Isaiah 65:24",
      sourceHeRef: "ישעיהו סה:כב",
      ref: "Isaiah 65:24",
      anchorRef: "Isaiah 65:24",
      anchorRefExpanded: ["Isaiah 65:24"],
      versionTitle: "::injected::",
    }, {
      ref: "Isaiah 65:24",
      he: "וְהָיָ֥ה טֶֽרֶם־יִקְרָ֖אוּ וַאֲנִ֣י אֶעֱנֶ֑ה ע֛וֹד הֵ֥ם מְדַבְּרִ֖ים וַאֲנִ֥י אֶשְׁמָֽע׃",
      text: "Before they pray, I will answer; While they are still speaking, I will respond.",
    },
    "Verses",
    consoleLogger));
  segment.startOfSection = true;
  return segment;
}

abstract class LiturgicalApiRequestHandler extends AbstractApiRequestHandler {
  abstract refRewritingMap(): Record<string, RefPiece[]>;
  abstract book(): Book;

  protected expandRef(ref: string): string[] {
    const suffix = ref.replace(this.book().bookNameForRef() + " ", "");
    if (suffix in this.refRewritingMap()) {
      return this.refRewritingMap()[suffix].map(getRef);
    }
    return super.expandRef(ref);
  }

  protected makeId(): string {
    return this.page.replace(/ /g, "_");
  }

  protected makeSubRef(mainRef: string, index: number): string {
    if (
      mainRef.includes("Ashkenaz")
      || mainRef.includes("Sefard")
      || mainRef.includes("Edot HaMizrach")
      || mainRef.includes("Birkat")
    ) {
      return `${mainRef} ${index + 1}`;
    }
    return `${mainRef}:${index + 1}`;
  }

  protected makeTitle(): string {
    return this.page;
  }

  protected makeTitleHebrew(): string {
    return HEBREW_SECTION_NAMES[this.page];
  }

  stripWeirdHebrew(hebrew: string): string {
    return hebrew
      .replace(/\s?<span class="mam-spi-pe">{פ}<\/span>(<br ?\/?>)?/g, "")
      .replace(/\s?<span class="mam-spi-samekh">{ס}<\/span>\s*/g, "");
  }

  protected translateHebrewText(text: sefaria.TextType, ref: string): sefaria.TextType {
    const transformations = [
      (t: sefaria.TextType) => super.translateHebrewText(t, ref),
      sefariaTextTypeTransformation(this.stripWeirdHebrew),
    ];
    if (!KEEP_TROPE_REFS.has(ref)) {
      transformations.push(sefariaTextTypeTransformation(stripHebrewNonlettersOrVowels));
    }

    for (const transformation of transformations) {
      text = transformation(text);
    }
    return text;
  }

  protected applicableCommentaryNames(): string[] {
    return [
      "Rashi",
      "Shulchan Arukh",
      "Peninei Halakhah",
      "Torah Temima",
      "Verses",
    ];
  }

  protected includeUnvocalizedTanakh(): boolean {
    return false;
  }

  protected postProcessSegment(segment: InternalSegment): InternalSegment {
    if (BIGIFY_REFS.has(segment.ref)) {
      segment.hebrew = `<big>${segment.hebrew}</big>`;
    }
    if (BOLDIFY_REFS.has(segment.ref)) {
      segment.hebrew = `<b>${segment.hebrew}</b>`;
    }
    if (segment.ref === "Siddur Sefard, Weekday Shacharit, Amidah 60") {
      // TODO: check is this fix has been applied
      segment.hebrew = (segment.hebrew as string).replace("הַשָׁנִים בָּרוּךְ", "הַשָׁנִים. בָּרוּךְ");
    } else if (segment.ref === "Siddur Sefard, Weekday Shacharit, The Shema 16") {
      const start = "רַחֵם עָלֵֽינוּ";
      const pieces = start.split(" ");
      const replacement = [pieces[0], "נָא", pieces[1]].join(" ");
      segment.hebrew = (segment.hebrew as string).replace(start, replacement);
    }

    if (SMALLIFY_REFS.has(segment.ref)) {
      segment.hebrew = `<small no-hachana>${segment.hebrew}</small>`;
    }

    if (ASERET_YIMEI_TESHUVA_REFS.has(segment.ref)
      // Explanation
      && segment.ref !== "Siddur Ashkenaz, Weekday, Shacharit, Amidah, Patriarchs 5"
      // Psalms 130:8 is part of daily Edot HaMizrach Tachanun, not Aseret Yimei Teshuva
      && !(this.page === "Tachanun" && segment.ref === "Psalms 130:8")) {
      segment.hebrew = aseretYimeiTeshuvaStyle(segment.hebrew as string);
      segment.english = aseretYimeiTeshuvaStyle(segment.english as string);
    }

    if (segment.ref in SIDDUR_IGNORED_FOOTNOTES) {
      const footnotesValue = SIDDUR_IGNORED_FOOTNOTES[segment.ref];
      const footnotes = Array.isArray(footnotesValue) ? footnotesValue : [footnotesValue];
      for (const footnote of footnotes) {
        const footnoteTag = `<sup>${footnote}</sup>`;
        segment.english = (segment.english as string).replace(footnoteTag, "");
        segment.english = (segment.english as string).replace(`<sup>-${footnote}</sup>`, "");
        for (const comment of segment.commentary.comments) {
          if (typeof comment.hebrew === "string" && typeof comment.english === "string"
            && (comment.hebrew.startsWith(footnoteTag)
              || comment.english.startsWith(footnoteTag))) {
            segment.commentary.removeComment(comment);
          }
        }
      }
    }

    for (const ref of SIDDUR_IGNORED_COMMENTARIES[segment.ref] ?? []) {
      segment.commentary.removeCommentWithRef(ref);
    }

    if (segment.ref in ENGLISH_TEXT_REPLACEMENTS) {
      for (const [before, after] of ENGLISH_TEXT_REPLACEMENTS[segment.ref]) {
        segment.english = (segment.english as string).replace(before, after);
      }
    }
    if (segment.ref in HEBREW_TEXT_REPLACEMENTS) {
      for (const [before, after] of HEBREW_TEXT_REPLACEMENTS[segment.ref]) {
        segment.hebrew = (segment.hebrew as string).replace(before, after);
      }
    }

    if (UNSMALL_REFS.has(segment.ref)) {
      segment.hebrew = unsmall(segment.hebrew as string);
      segment.english = unsmall(segment.english as string);
    }
    if (REALLY_BIG_TEXT_REFS.has(segment.ref)) {
      segment.hebrew = `<span class="really-big-text">${segment.hebrew}</span>`;
    }

    for (const comment of segment.commentary.comments) {
      if (comment.englishName === "Peninei Halakhah"
        && !comment.sourceRef.startsWith("Peninei Halakhah, Prayer")) {
        segment.commentary.removeComment(comment);
      }
    }

    return segment;
  }

  protected postProcessAllSegments(segments: InternalSegment[]): InternalSegment[] {
    const mergeWithNext = new Set(SIDDUR_DEFAULT_MERGE_WITH_NEXT);
    if (this.refRewritingMap()[this.page] === undefined) {
      throw new Error(this.page);
    }
    for (const refPiece of this.refRewritingMap()[this.page]) {
      if (refPiece instanceof MergeWithNext) {
        mergeWithNext.add(refPiece.ref);
      } else if (refPiece instanceof MergeRefsByDefault) {
        for (const mergedRef of refPiece.mergedRefs) {
          mergeWithNext.add(mergedRef);
        }
      }
    }

    for (const segment of segments) {
      if (mergeWithNext.has(segment.ref)) {
        segment.defaultMergeWithNext = true;
      }
    }

    segments = this.removeIgnoredRefsAndMergeMergedRefs(segments);
    segments = this.makeExplanationsIntoComments(segments);
    segments = segments.flatMap(segment => {
      const result = [segment];
      if (ANNENU_PARENT_REFS.has(segment.ref)) {
        result.push(createAnnenuSegment());
      }
      return result;
    });

    for (const [first, second] of _.zip(segments.slice(0, -1), segments.slice(1))) {
      if (first.ref === second.ref && first.hebrew === second.hebrew) {
        first.commentary = new InternalCommentary();
      }
    }

    if (this.page === "Tachanun") {
      for (let i = 0; i < segments.length - 1; i++) {
        const [first, next] = segments.slice(i, i + 2);
        if (first.ref === "Siddur Ashkenaz, Weekday, Shacharit, Post Amidah, Vidui and 13 Middot 3"
          && first.ref === next.ref) {
          first.defaultMergeWithNext = true;
        }
        if (first.ref === "Siddur Ashkenaz, Weekday, Shacharit, Post Amidah, Vidui and 13 Middot 9"
          && first.ref === next.ref) {
          next.commentary = new InternalCommentary();
        }
      }
    }
    if (this.page === "Psalm 150") {
      segments.at(-2)!.commentary.removeCommentWithRef("Shulchan Arukh, Orach Chayim 51:7");
    }
    if (this.page === "Korbanot") {
      for (const segment of segments) {
        if (segment.ref === "Exodus 30:7") {
          segment.hebrew = `וְנֶאֱמַר: ${segment.hebrew}`;
          segment.english = `As it is said: ${segment.english}`;
        }
      }
    }
    if (this.page === "Hodu") {
      let i = 0;
      for (const segment of segments) {
        if (segment.ref === "Siddur Sefard, Weekday Shacharit, Hodu 9") {
          if (i === 2) {
            segment.commentary.removeCommentWithRef("Exodus 15:18");
          } else {
            segment.commentary.removeCommentWithRef("Zechariah 14:9");
          }
          i += 1;
        }
      }
    }
    if (this.page === "Sovereignty of Heaven") {
      let i = 0;
      for (const segment of segments) {
        if ([
          "Siddur Ashkenaz, Weekday, Shacharit, Preparatory Prayers, Sovereignty of Heaven 10",
          "Siddur Sefard, Weekday Shacharit, Morning Prayer 14",
        ].includes(segment.ref)) {
          if (i === 0) {
            if (segment.ref.includes("Sefard")) {
              segment.hebrew = (segment.hebrew as string) + ":";
              segment.english = (segment.english as string) + ".";
            }
            segment.commentary.removeCommentWithRef("Zephaniah 3:20");
          } else {
            segment.commentary.removeCommentWithRef("Isaiah 44:6");
            segment.commentary.removeCommentWithRef("Isaiah 11:12");
            segment.commentary.removeCommentWithRef("Isaiah 37:16");
            segment.commentary.removeCommentWithRef("II Kings 19:15");
          }
          segment.commentary.removeCommentWithRef("II Samuel 9:7");
          i += 1;
        }
      }
    }
    return segments;
  }

  private removeIgnoredRefsAndMergeMergedRefs(segments: InternalSegment[]): InternalSegment[] {
    const newSegments = [];
    for (let i = 0; i < segments.length; i++) {
      if (SIDDUR_IGNORED_REFS.has(segments[i].ref)) {
        continue;
      }
      if (segments[i].ref in SIDDUR_MERGE_PAIRS) {
        const mergedSegments = [];
        const endRef = SIDDUR_MERGE_PAIRS[segments[i].ref];
        while (true) { // eslint-disable-line no-constant-condition
          mergedSegments.push(segments[i]);
          if (segments[i].ref === endRef) {
            break;
          }
          i++;
        }
        newSegments.push(InternalSegment.merge(mergedSegments));
      } else {
        newSegments.push(segments[i]);
      }
    }
    return newSegments;
  }

  private makeExplanationsIntoComments(segments: InternalSegment[]): InternalSegment[] {
    const newSegments = [];
    for (let i = 0; i < segments.length - 1; i++) {
      const firstSegment = segments[i];
      const firstSegmentHebrew = firstSegment.hebrew as string;
      if (!firstSegmentHebrew.startsWith("<small>")
        || !firstSegmentHebrew.endsWith("</small>")
        || DONT_MAKE_INTO_EXPLANATIONS.has(firstSegment.ref)) {
        newSegments.push(firstSegment);
        continue;
      }

      const secondSegment = segments[i + 1];
      secondSegment.startOfSection = firstSegment.startOfSection;
      for (const comment of firstSegment.commentary.comments) {
        secondSegment.commentary.addComment(comment);
      }
      secondSegment.commentary.addComment(
        Comment.create({
          sourceRef: firstSegment.ref,
          sourceHeRef: firstSegment.ref,
          ref: firstSegment.ref,
          anchorRef: secondSegment.ref,
          anchorRefExpanded: [secondSegment.ref],
          versionTitle: "",
        }, {
          he: firstSegmentHebrew.replace(/^<small>/, "").replace(/<\/small>$/, ""),
          text: firstSegment.english,
          ref: firstSegment.ref,
        }, "Explanation", this.logger));
    }
    newSegments.push(segments[segments.length - 1]);
    return newSegments;
  }

  protected ignoreLink(mergedSourceRefs: string[], targetRef: string): boolean {
    if (SIDDUR_IGNORED_TARGET_REFS.has(targetRef)) {
      return true;
    }

    if (mergedSourceRefs.includes(
      "Siddur Ashkenaz, Weekday, Shacharit, Pesukei Dezimra, Introductory Psalm 1")) {
      return targetRef.startsWith("Psalms 30:");
    } else if (mergedSourceRefs.includes(
      "Siddur Ashkenaz, Weekday, Shacharit, Pesukei Dezimra, Barukh She'amar 1")) {
      return targetRef === "Shulchan Arukh, Orach Chayim 51:1";
    } else if (mergedSourceRefs.includes("Siddur Edot HaMizrach, Bedtime Shema 3")) {
      return targetRef === "Shulchan Arukh, Yoreh De'ah 110";
    } else if (targetRef.startsWith("Psalms 105:")
      && mergedSourceRefs.includes("I Chronicles 16:8-26")) {
      return true;
    } else if (targetRef.startsWith("Psalms 100")
      && mergedSourceRefs.filter(x => x.includes("Mizmor Letoda")).length > 0) {
      return true;
    }

    if (mergedSourceRefs
      .filter(sourceRef => SIDDUR_IGNORED_SOURCE_REFS.has(sourceRef))
      .length > 0) {
      return true;
    }
    return super.ignoreLink(mergedSourceRefs, targetRef);
  }
}

function splitAfter(text: string, endText: string): string[] {
  if (!text.includes(endText)) {
    // TODO: this is surely the wrong place to do this. Normalization should probably happen on
    // all inputs..., but that requires some thought.
    text = text.normalize("NFD");
    endText = endText.normalize("NFD");
  }
  if (!text.includes(endText)) {
    throw new Error(`Missing split text: ${text} on ${endText}`);
  }
  const index = text.indexOf(endText) + endText.length;
  return [text.slice(0, index), text.slice(index)];
}

function splitSegmentAfter(
  hebrew: string, english: string, hebrewSplit: string, englishSplit: string): SplitType {
  const hebrewBreaks = splitAfter(hebrew, hebrewSplit);
  const englishBreaks = splitAfter(english, englishSplit);
  return _.zip(hebrewBreaks, englishBreaks) as SplitType;
}

function splitRetain(text: string, splitter: RegExp): string[] {
  const pieces = [];
  while (text.length > 0) {
    const match = text.match(splitter);
    if (!match) {
      pieces.push(text);
      return pieces;
    }
    const splitIndex = match.index! + match[0]!.length;
    pieces.push(text.slice(0, splitIndex));
    text = text.slice(splitIndex);
  }
  return pieces;
}

function splitAshamnu(hebrew: string, english: string): SplitType {
  english = english.replace(
    "; we have joined with evil individuals or groups",
    ", we have joined with evil individuals or groups");
  const [firstHebrew, restHebrew] = splitRetain(hebrew, /<\/b> /);
  const hebrewBreaks = [firstHebrew].concat(splitRetain(restHebrew, /\./));
  return _.zip(hebrewBreaks, splitRetain(english, /[.;] /)) as SplitType;
}

function siddurSplit(ref: string, hebrew: string, english: string): SplitType {
  if (ref in HARDCODED_TEXT) {
    const path = HARDCODED_TEXT[ref];
    if (!path.includes("{lang}")) {
      throw new Error(`${path} does not include "{lang}"`);
    }
    hebrew = readUtf8(path.replace("{lang}", "hebrew"));
    english = readUtf8(path.replace("{lang}", "english"));
  }

  if (ref === "Siddur Ashkenaz, Weekday, Shacharit, Pesukei Dezimra, Barukh She'amar 2") {
    return splitSegmentAfter(hebrew, english, "בָּרוּךְ שְׁמוֹ. ", "blessed is His Name. ");
  } else if (ref === "Siddur Sefard, Weekday Shacharit, Hodu 13") {
    return splitSegmentAfter(hebrew, english, "בָּרוּךְ שְׁמוֹ: ", "blessed is His Name. ");
  } else if (ref === "Siddur Ashkenaz, Weekday, Shacharit, Post Amidah, Vidui and 13 Middot 3") {
    return splitAshamnu(hebrew, english);
  } else if (ref === "Siddur Ashkenaz, Weekday, Shacharit, Post Amidah, Vidui and 13 Middot 9") {
    return _.zip(splitRetain(hebrew, /[.:]/), splitRetain(english, /(sinned,|\.)/)) as SplitType;
  } else if (ref === "Siddur Sefard, Weekday Shacharit, Amidah 123") {
    const [first, second] = splitSegmentAfter(
      hebrew, english, "וְקַלְקֵל מַחֲשַׁבְתָּם:", "frustrate their intention.");
    const [newSecond, third] = splitSegmentAfter(second[0], second[1], ")", ")");
    return [first, newSecond, third];
  } else if (ref === "Siddur Sefard, Weekday Shacharit, Hodu 9") {
    const [first, second] = splitSegmentAfter(hebrew, english, ": ", ". ");
    first[0] = first[0].trim();
    first[1] = first[1].trim();
    first[0] += "</b>";
    const [newSecond, third] = splitSegmentAfter(second[0], second[1], ":</b>", ".");
    newSecond[0] = "<b>" + newSecond[0];
    return [first, newSecond, third];
  } else if (ref === "Siddur Sefard, Weekday Shacharit, Morning Prayer 14") {
    return splitSegmentAfter(hebrew, english, "ומַה תִּפְעָל", "and what are you making");
  } else if (
    ref === "Siddur Ashkenaz, Weekday, Shacharit, Preparatory Prayers, Sovereignty of Heaven 10") {
    return splitSegmentAfter(hebrew, english, "מַה תַּעֲשֶׂה.", "“What are You doing?”");
  }

  return [[hebrew, english]];
}

class SiddurAshkenazApiRequestHandler extends LiturgicalApiRequestHandler {
  refRewritingMap(): Record<string, RefPiece[]> {
    return SIDDUR_REFS_ASHKENAZ;
  }

  book(): Book {
    return books.byCanonicalName.SiddurAshkenaz;
  }

  protected maybeSplit(ref: string, hebrew: string, english: string): SplitType {
    return siddurSplit(ref, hebrew, english);
  }

  protected postProcessSegment(segment: InternalSegment): InternalSegment {
    segment = super.postProcessSegment(segment);
    if (segment.ref === "Siddur Ashkenaz, Weekday, Shacharit, Amidah, Keduasha 14") {
      segment.hebrew = (segment.hebrew as string).replace(
        "<small>",
        '<small class="aseret-yimei-teshuva">');
    }
    return segment;
  }
}

class SiddurSefardApiRequestHandler extends LiturgicalApiRequestHandler {
  refRewritingMap(): Record<string, RefPiece[]> {
    return SIDDUR_REFS_SEFARD;
  }

  book(): Book {
    return books.byCanonicalName.SiddurSefard;
  }

  protected maybeSplit(ref: string, hebrew: string, english: string): SplitType {
    return siddurSplit(ref, hebrew, english);
  }
}

class BirkatHamazonApiRequestHandler extends LiturgicalApiRequestHandler {
  refRewritingMap(): Record<string, RefPiece[]> {
    return BIRKAT_HAMAZON_REFS;
  }

  book(): Book {
    return books.byCanonicalName.BirkatHamazon;
  }
}

abstract class MinchaShortApiRequestHandler extends LiturgicalApiRequestHandler {
  protected postProcessSegment(segment: InternalSegment): InternalSegment {
    segment = super.postProcessSegment(segment);
    if (segment.ref === "Siddur Ashkenaz, Weekday, Shacharit, Amidah, Thanksgiving 4") {
      segment.hebrew = unsmall(segment.hebrew as string);
      segment.english = unsmall(segment.english as string);
    }
    return segment;
  }
}

class MinchaShortAshkenazApiRequestHandler extends MinchaShortApiRequestHandler {
  refRewritingMap(): Record<string, RefPiece[]> {
    return MINCHA_SHORT_REFS_ASHKENAZ;
  }

  book(): Book {
    return books.byCanonicalName.MinchaShortAshkenaz;
  }
}

class MinchaShortSefardApiRequestHandler extends MinchaShortApiRequestHandler {
  refRewritingMap(): Record<string, RefPiece[]> {
    return MINCHA_SHORT_REFS_SEFARD;
  }

  book(): Book {
    return books.byCanonicalName.MinchaShortSefard;
  }

  protected maybeSplit(ref: string, hebrew: string, english: string): SplitType {
    return siddurSplit(ref, hebrew, english);
  }
}

class MinchaShortEdotHaMizrachApiRequestHandler extends MinchaShortApiRequestHandler {
  refRewritingMap(): Record<string, RefPiece[]> {
    return MINCHA_SHORT_REFS_EDOT_HAMIZRACH;
  }

  book(): Book {
    return books.byCanonicalName.MinchaShortEdotHaMizrach;
  }
}

class BedtimeShemaAshkenazApiRequestHandler extends LiturgicalApiRequestHandler {
  refRewritingMap(): Record<string, RefPiece[]> {
    return BEDTIME_SHEMA_REFS_ASHKENAZ;
  }

  book(): Book {
    return books.byCanonicalName.BedtimeShemaAshkenaz;
  }
}

class BedtimeShemaSefardApiRequestHandler extends LiturgicalApiRequestHandler {
  refRewritingMap(): Record<string, RefPiece[]> {
    return BEDTIME_SHEMA_REFS_SEFARD;
  }

  book(): Book {
    return books.byCanonicalName.BedtimeShemaSefard;
  }
}

const EDOT_HAMIZRACH_ANA_BECHOACH_REF_REGEX = /^Siddur Edot HaMizrach, Bedtime Shema (2[2-8])$/;

class BedtimeShemaEdotHaMizrachApiRequestHandler extends LiturgicalApiRequestHandler {
  refRewritingMap(): Record<string, RefPiece[]> {
    return BEDTIME_SHEMA_REFS_EDOT_HAMIZRACH;
  }

  book(): Book {
    return books.byCanonicalName.BedtimeShemaEdotHaMizrach;
  }

  protected postProcessSegment(segment: InternalSegment): InternalSegment {
    segment = super.postProcessSegment(segment);
    if (typeof segment.hebrew === "string") {
      segment.hebrew = segment.hebrew.trim();
    }
    if (typeof segment.english === "string") {
      segment.english = segment.english.trim();
    }
    if (segment.ref === "Song of Songs 3:8") {
      segment.hebrew = `${segment.hebrew} <small>(ג׳ פעמים)</small>`;
      segment.english = `${(segment.english as string).replace(/<br\s*\/?>\s*$/, "")} <small>(3 times)</small>`;
    } else if (segment.ref === "Psalms 91:9") {
      segment.hebrew = (segment.hebrew as string).replace(/(מַחְסִי)[\S\s]*/, "$1׃");
      segment.english = (segment.english as string)
        .replace(/<br\s*\/?>[\S\s]*/, "")
        .replace(/,\s*(<\/span>)?$/, ".$1");
      segment.commentary.removeCommentWithRef("Rashi on Psalms 91:9:2");
    } else {
      const anaBechoachMatch = segment.ref.match(EDOT_HAMIZRACH_ANA_BECHOACH_REF_REGEX);
      if (anaBechoachMatch) {
        const nightNumber = parseInt(anaBechoachMatch[1]) - 21;
        const repeatHintClass = (
          `ana-bechoach-repeat-hint ana-bechoach-repeat-night-${nightNumber}`);
        segment.hebrew = (
          `<span class="ana-bechoach-night-${nightNumber}">${segment.hebrew}`
          + `<span class="${repeatHintClass}"> (ג׳ פעמים)</span></span>`);
        segment.english = (
          `<span class="ana-bechoach-night-${nightNumber}">${segment.english}`
          + `<span class="${repeatHintClass}"> (3×)</span></span>`);
      }
    }
    return segment;
  }
}

export class ApiRequestHandler {
  constructor(
    private requestMaker: RequestMaker,
    private logger: Logger = consoleLogger,
  ) {}

  handleRequest(bookName: string, page: string): Promise<ApiResponse> {
    const [handlerClass, isLiturgical] = (() => {
      if (bookName === "SiddurAshkenaz") {
        return [SiddurAshkenazApiRequestHandler, true];
      } else if (bookName === "SiddurSefard") {
        return [SiddurSefardApiRequestHandler, true];
      } else if (bookName === "WeekdayTorah") {
        return [WeekdayTorahPortionHandler, false];
      } else if (bookName === "BirkatHamazon") {
        return [BirkatHamazonApiRequestHandler, true];
      } else if (bookName === "MinchaShortAshkenaz") {
        return [MinchaShortAshkenazApiRequestHandler, true];
      } else if (bookName === "MinchaShortSefard") {
        return [MinchaShortSefardApiRequestHandler, true];
      } else if (bookName === "MinchaShortEdotHaMizrach") {
        return [MinchaShortEdotHaMizrachApiRequestHandler, true];
      } else if (bookName === "BedtimeShemaAshkenaz") {
        return [BedtimeShemaAshkenazApiRequestHandler, true];
      } else if (bookName === "BedtimeShemaSefard") {
        return [BedtimeShemaSefardApiRequestHandler, true];
      } else if (bookName === "BedtimeShemaEdotHaMizrach") {
        return [BedtimeShemaEdotHaMizrachApiRequestHandler, true];
      }
      const book = books.byCanonicalName[bookName];
      if (book.isMishna()) return [MishnaApiRequestHandler, false];
      if (book.isMishnehTorah()) return [MishnehTorahApiRequestHandler, false];
      if (book.isShulchanArukh()) return [ShulchanArukhApiRequestHandler, false];
      if (book.isPenineiHalacha()) return [PenineiHalachaApiRequestHandler, false];

      const clazz = book.isTalmud()
        ? TalmudApiRequestHandler
        : TanakhApiRequestHandler;
      return [clazz, false];
    })();

    // This is a small hack around old behavior with the abstract Liturgical base class that rewrote
    // the page value. This doesn't play nicely in Typescript:
    // https://gist.github.com/ronshapiro/c8bb0a34517fbb90f6dddc8972677d65
    if (isLiturgical) {
      page = page.replace(/_/g, " ");
    }

    return new handlerClass(bookName, page, this.requestMaker, this.logger).handleRequest();
  }
}
