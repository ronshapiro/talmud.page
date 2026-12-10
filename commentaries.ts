export interface CommentaryType {
  englishName: string;
  englishNamePattern?: RegExp;
  hebrewName: string;
  className: string;
  showTitle?: boolean;
  cssCategory?: string;
  category?: string;
  type?: string;
  refPattern?: RegExp;
  allowNestedTraversals?: true;
  ignoreIfNotTypeLevel?: true;
  nestedRefSpacer?: string;
  renderCommentsAsNestedCommentaries?: true;
  shouldHaveIndexedBook?: true;
  ignoreInHebrew?: true;
}

export const ALL_COMMENTARIES: CommentaryType[] = [
  {
    englishName: "Translation",
    hebrewName: "Translation",
    className: "translation",
  },
  {
    englishName: "Community Translation",
    hebrewName: "תרגום קהילתי",
    className: "community-translation",
    ignoreInHebrew: true,
  },
  {
    englishName: "Explanation",
    hebrewName: "הכנות",
    className: "explanation",
  },
  {
    englishName: "SyntheticExplanation",
    hebrewName: "הסבר",
    className: "synthetic-explanation",
  },
  {
    englishName: "Footnotes",
    hebrewName: "הערות",
    className: "tp-footnote",
  },
  {
    englishName: "Verses",
    category: "Tanakh",
    hebrewName: 'תנ"ך',
    className: "psukim",
    showTitle: true,
    shouldHaveIndexedBook: true,
  },
  {
    englishName: "Referenced Mishna",
    hebrewName: "משנה המלאה",
    className: "mishna-reference",
    allowNestedTraversals: true,
  },
  {
    englishName: "Mishnah",
    category: "Mishnah",
    hebrewName: "משנה",
    className: "mishna",
    showTitle: true,
    shouldHaveIndexedBook: true,
  },
  {
    englishName: "Tosefta",
    englishNamePattern: /^Tosefta .*/,
    hebrewName: "תוספתא",
    className: "tosefta",
    showTitle: true,
  },
  {
    englishName: "Rashi",
    hebrewName: 'רש"י',
    className: "rashi",
    allowNestedTraversals: true,
  },
  {
    englishName: "Otzar Laazei Rashi",
    englishNamePattern: /^Otzar La'?azei Rashi.*/,
    hebrewName: 'אוצר לעזי רש"י',
    className: "otzar-laazei-rashi",
  },
  {
    englishName: "Tosafot",
    hebrewName: "תוספות",
    className: "tosafot",
    allowNestedTraversals: true,
  },
  {
    englishName: "Korban HaEdah",
    hebrewName: "קרבן העדה",
    className: "korban-haedah",
    allowNestedTraversals: true,
  },
  {
    englishName: "Penei Moshe",
    hebrewName: "פני משה",
    className: "penei-moshe",
    allowNestedTraversals: true,
  },
  {
    englishName: "Rabbeinu Chananel",
    englishNamePattern: /^Rabbeinu Chananel on .*/,
    hebrewName: 'ר"ח',
    className: "rabbeinu-chananel",
  },
  {
    englishName: "Ramban",
    hebrewName: 'רמב"ן',
    className: "ramban",
  },
  {
    englishName: "Rashba",
    hebrewName: 'רשב"א',
    className: "rashba",
  },
  {
    englishName: "Rashbam",
    hebrewName: 'רשב"ם',
    className: "rashbam",
  },
  {
    englishName: "Ran",
    hebrewName: 'ר"ן',
    className: "ran",
  },
  {
    englishName: "Maharsha",
    englishNamePattern: /(Chidushei Halachot|Chidushei Agadot)/,
    hebrewName: 'מהרש"א',
    className: "maharsha",
  },
  {
    englishName: "Maharshal",
    englishNamePattern: /(Chokhmat Shlomo on .*|Chokhmat Shlomo)/,
    hebrewName: 'מהרש"ל',
    className: "maharshal",
  },
  {
    englishName: "Meir Lublin",
    englishNamePattern: /^Maharam$/,
    hebrewName: 'מהר"ם לובלין',
    className: "meir-lublin",
  },
  {
    englishName: "Rosh",
    englishNamePattern: /^Rosh on /,
    hebrewName: 'רא"ש',
    className: "rosh",
  },
  {
    englishName: "Ritva",
    hebrewName: 'ריטב"א',
    className: "ritva",
  },
  {
    englishName: "Rav Nissim Gaon",
    englishNamePattern: /^Rav Nissim Gaon on /,
    hebrewName: "רבנו נסים",
    className: "rav-nissim-gaon",
  },
  {
    englishName: "Gilyon HaShas",
    hebrewName: 'גליון הש"ס',
    className: "gilyon-hashas",
  },
  {
    englishName: "Bartenura",
    hebrewName: "ברטנורא",
    className: "bartenura",
  },
  {
    englishName: "Rambam",
    hebrewName: 'רמב"ם',
    className: "rambam",
  },
  {
    englishName: "Shulchan Arukh",
    englishNamePattern: /^Shulchan Arukh, /,
    hebrewName: "שולחן ערוך",
    className: "shulchan-arukh",
    cssCategory: "ein-mishpat",
    showTitle: true,
    allowNestedTraversals: true,
  },
  {
    englishName: "Mishnah Berurah",
    hebrewName: "משנה ברורה",
    className: "mishnah-berura",
    cssCategory: "ein-mishpat",
  },
  {
    englishName: "Mishneh Torah",
    englishNamePattern: /^Mishneh Torah, /,
    hebrewName: "משנה תורה",
    className: "mishneh-torah",
    cssCategory: "ein-mishpat",
    showTitle: true,
  },
  {
    englishName: "Hasagot HaRa'avad",
    englishNamePattern: /^Hasagot HaRa'avad on /,
    hebrewName: 'ראב"ד',
    className: "raavad",
  },
  {
    englishName: "Kessef Mishneh",
    englishNamePattern: /^Kessef Mishneh on /,
    hebrewName: "כסף משנה",
    className: "kessef-mishneh",
  },
  {
    englishName: "Lechem Mishneh",
    englishNamePattern: /^Lechem Mishneh on /,
    hebrewName: "לחם משנה",
    className: "lechem-mishneh",
  },
  {
    englishName: "Peninei Halakhah",
    englishNamePattern: /^Peninei Halakhah, .*/,
    hebrewName: "פניני הלכה",
    className: "peninei-halacha",
    cssCategory: "ein-mishpat",
    showTitle: true,
  },
  {
    englishName: "Mesorat Hashas",
    type: "mesorat hashas",
    hebrewName: 'מסורת הש"ס',
    className: "mesorat-hashas",
    showTitle: true,
    renderCommentsAsNestedCommentaries: true,
  },
  {
    englishName: "Sefer HeArukh",
    hebrewName: "הערוך",
    className: "arukh-dictionary",
  },
  {
    englishName: "Jastrow",
    hebrewName: "Jastrow",
    className: "jastrow",
    renderCommentsAsNestedCommentaries: true,
    ignoreInHebrew: true,
  },
  {
    englishName: "Abarbanel",
    englishNamePattern: /^Abarbanel on/,
    hebrewName: "אברבנאל",
    className: "abarbanel",
  },
  {
    englishName: "Guide for the Perplexed",
    hebrewName: "מורה נבוכים",
    className: "guide-perplexed",
  },
  {
    englishName: "Haamek Davar",
    englishNamePattern: /^Haamek Davar on/,
    hebrewName: "העמק דבר",
    className: "haamek-davar",
  },
  {
    englishName: "Ibn Ezra",
    englishNamePattern: /^Ibn Ezra on /,
    hebrewName: "אבן עזרא",
    className: "ibn-ezra",
  },
  {
    englishName: "JPS 1985 Footnotes",
    hebrewName: "JPS Footnotes",
    className: "jps-1985",
  },
  {
    englishName: "Kedushat Levi",
    englishNamePattern: /^Kedushat Levi, /,
    hebrewName: "קדושת לוי",
    className: "kedushat-levi",
  },
  {
    englishName: "Kli Yakar",
    englishNamePattern: /^Kli Yakar on /,
    hebrewName: "כלי יקר",
    className: "kli-yakar",
  },
  {
    englishName: "Malbim",
    englishNamePattern: /^Malbim on /,
    hebrewName: 'מלבי"ם',
    className: "malbim",
  },
  {
    englishName: "Mei HaShiloach",
    hebrewName: "מי השלוח",
    className: "mei-hashiloach",
  },
  {
    englishName: "Meshech Hochma",
    hebrewName: "משך חכמה",
    className: "meshech-hochma",
  },
  {
    englishName: "Radak",
    englishNamePattern: /^Radak on /,
    hebrewName: 'רד"ק',
    className: "radak",
  },
  {
    englishName: "Sefer HaChinukh",
    hebrewName: "ספר החינוך",
    className: "sefer-hachinukh",
  },
  {
    englishName: "Sforno",
    englishNamePattern: /^Sforno on /,
    hebrewName: "ספורנו",
    className: "sforno",
  },
  {
    englishName: "Torah Temima",
    englishNamePattern: /^Torah Temimah on /,
    hebrewName: "תורה תמימה",
    className: "torah-temima",
  },
  {
    // Commentary of the Koren Sacks Siddur (Rabbi Jonathan Sacks). Not available from Sefaria; its
    // content is entered per segment in the print siddur editor (print/README.md).
    englishName: "Koren Sacks Commentary",
    hebrewName: "פירוש הרב זקס",
    className: "koren-sacks",
    showTitle: true,
  },
  {
    englishName: "Steinsaltz Masechet Intro",
    refPattern: /^Introductions to the Babylonian Talmud, (.*), Introduction to \1( .*)?/,
    hebrewName: "הקדמה למסכת",
    className: "steinsaltz-masechet-intro",
    ignoreIfNotTypeLevel: true,
    nestedRefSpacer: " ",
  },
  {
    englishName: "Steinsaltz Perek Intro",
    refPattern: /^Introductions to the Babylonian Talmud, .*, Introduction to Perek .*/,
    hebrewName: "הקדמה לפרק",
    className: "steinsaltz-perek-intro",
    ignoreIfNotTypeLevel: true,
    nestedRefSpacer: " ",
  },
  {
    englishName: "Steinsaltz Perek Summary",
    refPattern: /^Introductions to the Babylonian Talmud, .*, Summary of Perek .*/,
    hebrewName: "סיכום לפרק",
    className: "steinsaltz-perek-summary",
    ignoreIfNotTypeLevel: true,
    nestedRefSpacer: " ",
  },
  {
    englishName: "Steinsaltz In-Depth",
    hebrewName: "הערות שטיינזלץ",
    className: "steinsaltz-comments",
    showTitle: true,
  },
  {
    englishName: "Steinsaltz",
    hebrewName: "שטיינזלץ",
    className: "translation",
  },
  {
    englishName: "Chavruta Intro",
    hebrewName: "הקדמת חברותא",
    className: "chavruta-intro",
    showTitle: true,
  },
  {
    englishName: "Chavruta",
    hebrewName: "חברותא",
    className: "chavruta",
  },
  {
    englishName: "Topics",
    hebrewName: "נושאים",
    className: "topics",
    renderCommentsAsNestedCommentaries: true,
  },
  {
    englishName: "Expanded Context",
    hebrewName: "כל הפסקה",
    className: "expandedContext",
  },
  {
    englishName: "Context",
    hebrewName: "הקשר",
    className: "comment-context",
  },
  {
    englishName: "Model",
    hebrewName: "מודל",
    className: "model",
  },
  {
    englishName: "Versions",
    hebrewName: "גרסאות",
    className: "comment-alternatives",
    showTitle: true,
    renderCommentsAsNestedCommentaries: true,
  },
];
