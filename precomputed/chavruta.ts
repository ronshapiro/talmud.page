import {readAndParseGzippedJsonFile} from "../files";

export interface ChavrutaSegmentData {
  ref: string;
  paragraphs: string[];
  footnotes: Record<string, string>;
  introIdsBefore?: string[];
}

export interface ChavrutaAmudStats {
  sefariaTokens: number;
  boldTokens: number;
  sefariaCoverage: number;
  boldCoverage: number;
  maxUnmatchedRun: number;
  splitParagraphs: number;
  emptySegments: number[];
  sourceFootnotes: number;
  extractedFootnotes: number;
}

export interface ChavrutaAmudData {
  segments: ChavrutaSegmentData[];
  stats: ChavrutaAmudStats;
}

export interface ChavrutaIntro {
  id: string;
  kind: "perek_intro" | "sugya_intro" | "tractate_intro";
  perek: string | null;
  title: string | null;
  beforeRef: string | null;
  paragraphs: string[];
  footnotes: Record<string, string>;
}

export interface ChavrutaTractateIntroSubsection {
  title: string | null;
  paragraphs: string[];
  footnotes: Record<string, string>;
}

export interface ChavrutaTractateIntro {
  id: string;
  title: string;
  paragraphs?: string[];
  footnotes?: Record<string, string>;
  subsections?: ChavrutaTractateIntroSubsection[];
}

export interface ChavrutaTractateData {
  tractate: string;
  source: string;
  tractateIntros: ChavrutaTractateIntro[];
  appendices: ChavrutaTractateIntro[];
  intros: ChavrutaIntro[];
  amudim: Record<string, ChavrutaAmudData>;
}

export interface ChavrutaAmudBundle {
  amud: ChavrutaAmudData;
  introsById: Record<string, ChavrutaIntro>;
  tractateIntros: ChavrutaTractateIntro[];
}

interface CachedTractateEntry {
  data: ChavrutaTractateData;
  introsById: Record<string, ChavrutaIntro>;
}

const CHAVRUTA_CACHE: Record<string, CachedTractateEntry | undefined> = {};

function loadTractate(tractate: string): CachedTractateEntry | undefined {
  if (tractate in CHAVRUTA_CACHE) {
    return CHAVRUTA_CACHE[tractate];
  }

  let data: ChavrutaTractateData;
  try {
    data = readAndParseGzippedJsonFile<ChavrutaTractateData>(
      `precomputed/chavruta/${tractate}.json.gz`,
    );
  } catch {
    CHAVRUTA_CACHE[tractate] = undefined;
    return undefined;
  }

  const introsById: Record<string, ChavrutaIntro> = {};
  for (const intro of data.intros) {
    introsById[intro.id] = intro;
  }

  const entry: CachedTractateEntry = {data, introsById};
  CHAVRUTA_CACHE[tractate] = entry;
  return entry;
}

export function chavrutaForAmud(
  tractate: string,
  page: string,
): ChavrutaAmudBundle | undefined {
  const entry = loadTractate(tractate);
  if (!entry) {
    return undefined;
  }
  const amud = entry.data.amudim[page];
  if (!amud) {
    return undefined;
  }
  return {
    amud,
    introsById: entry.introsById,
    tractateIntros: entry.data.tractateIntros,
  };
}
