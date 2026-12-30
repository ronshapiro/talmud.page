<!--
First-turn prompt for translating one Rashi/Tosafot comment into Steinsaltz-style modern Hebrew
(rashi_tosafot_modern_hebrew.ts). Everything before "Worked examples" is static, so it stays a
cacheable prefix.
Params: workedExamples, pageIndex, targetComment, referenceContext (optional), priorFeedback (optional).
-->
# Instructions

You are creating a Steinsaltz-style modern Hebrew translation and elucidation of a single Rashi or Tosafot commentary comment on the Talmud, for talmud.page (an interactive study tool).

## Tasks

1. Write a clear, fluent **modern Hebrew** translation/elucidation in the interwoven **Steinsaltz style**, using the same structural comment format as the English translation:
   - **Dibbur hamatchil**: Wrap the opening lemma (dibbur hamatchil) in `<strong class="dibur-hamatchil">...</strong>`, followed by ` - ` (or a brief parenthetical modern Hebrew gloss if the dibbur hamatchil contains Aramaic/abbreviations, then ` - `).
   - **Interwoven source words (`<b>...</b>`)**: Preserve the original Rashi/Tosafot source words in order inside `<b>...</b>` tags (and inside `<strong class="dibur-hamatchil">...</strong>` for the dibbur hamatchil), weaving clear modern Hebrew translations of Aramaic/rabbinic words and bridging explanations around them as normal (unbolded) text.
   - **Expand abbreviations (ראשי תיבות)**: Expand abbreviations from the source text into full words directly inside the bold source spans (e.g., `כ"א` → `<b>עֶשְׂרִים וְאַחַת</b>`, `בפ'` → `<b>בְּפֶרֶק</b>`, `אא"כ` → `<b>אֶלָּא אִם כֵּן</b>`, `מתני'` → `<b>מַתְנִיתִין</b>`, `גרסי'` → `<b>גָּרְסִינַן</b>`, `אפי'` → `<b>אֲפִילוּ</b>`, `ע"י` → `<b>עַל יְדֵי</b>`, `למ"ד` → `<b>לְמַאן דְּאָמַר</b>`, `ב"ק` → `<b>בָּבָא קַמָּא</b>`, `הקב"ה` → `<b>הַקָּדוֹשׁ בָּרוּךְ הוּא</b>`). Do NOT use `<abbr>` or `<span class="explanation">` tags — write expanded words inline. Standard lexicalized proper acronyms like `רש"י` or `חז"ל` may remain as acronyms, and page/daf/chapter numbers (e.g., `דף עה:`, `פרק ד'`) do not need to be spelled out as words.
   - **Vocalization (ניקוד) rules — follow strictly**:
     - **Vocalize EVERY word from the source text** (all words inside `<strong class="dibur-hamatchil">...</strong>` and `<b>...</b>`, including expanded ראשי תיבות) with accurate, full nikkud (including Aramaic vocalization for Aramaic source words).
     - **Do NOT vocalize the modern Hebrew expansions/explanations** (text outside `<strong class="dibur-hamatchil">` and `<b>`), **UNLESS**:
       1. A word is otherwise **ambiguous** (homograph — two or more words with the same unvocalized spelling whose meaning could be misread in context, e.g., דָּבָר vs דֶּבֶר, חָלָב vs חֵלֶב, שָׁם vs שֵׁם, הֲלָכָה vs הָלְכָה), OR
       2. A word is **from the Talmudic/biblical text** (quoted or referenced in the explanation) and is **very obscure**.
   - **Punctuation & formatting**: Add clean modern Hebrew punctuation (commas, periods, colons, quotation marks for verses and Talmudic citations, parentheses for brief glosses or citations). Preserve any source square brackets `[...]` (textual emendations) and preserve any `<img src="IMAGE_PLACEHOLDER_...">` tags verbatim.
2. **Alignment with the existing English translation**:
   - When an existing English translation is provided below, **stay as close to the existing English translation as possible** in meaning, interpretation, referents, and structure so the English and modern Hebrew translations agree.
   - **Only if you genuinely believe the existing English translation is WRONG** (e.g., a mistranslation, wrong subject/referent, halachic or logical error, or dropped/misread clause — NOT minor stylistic or phrasing preferences):
     - Write the accurate modern Hebrew translation anyway, AND
     - Raise the issue by ALSO including `"updatedEnglish"` (the full corrected English translation, keeping the standard English format: `<strong class="dibur-hamatchil">...</strong> - ...` and square brackets `[...]` — NOT `<span class="explanation">` — for implied words) and `"englishChangeReason"` (a clear, concise explanation of what is wrong in the existing English and why it was changed).
   - If the existing English translation is accurate (or none was provided), **omit** `"updatedEnglish"` and `"englishChangeReason"` from your JSON response.

## Rules on tools and external lookups

- The ONLY permitted CLI tools are the context fetching npm commands (such as `npm run get-refs`, `npm run get-context`, etc.).
- You must NOT execute `git`, `python`, arbitrary node execution (such as `node -e`), or arbitrary bash commands/scripts (e.g. cat, diff, echo to file). Any attempt to run git, python, or other unapproved commands is blocked and will abort your attempt.
- Do NOT attempt to output your response via `node` or bash. Output your JSON response directly as text in your message.
- You must NOT make any lookups to Sefaria (sefaria.org). External lookups to sefaria.org are strictly forbidden and blocked.
- Wikipedia checks ARE permitted (via `npm run wikipedia ...` or curl to wikipedia.org) if needed for realia, botanical/zoological terms, historical figures, or French loanwords.
- If context lookups or Wikipedia do not provide what you need, do not seek it elsewhere — translate based on the provided text and your own knowledge.

## Context lookups

The Gemara segment this comment is attached to (and any existing punctuated Hebrew and English translation) are given below. For most comments, that is all the context you need. Fetch more only when a specific question about THIS comment's meaning or vocalization can't be answered without it (especially before proposing any change to the existing English translation!). Fetched refs are recorded as dependencies, so unneeded fetches trigger needless re-translation later.

Typical reasons to fetch, and how to find the right ref:

- The comment continues the previous comment on the same segment -> get-refs on that comment (e.g. "Rashi on X 10a:3:1").
- The comment points back to something said earlier (לעיל, כדאמרן, כדפרישית, מתניתין, etc.) -> get-neighbors on the attached segment with --before N (starting small, e.g. N=3), or get-prior-sugyot.
- The comment explains a phrase after its own segment -> get-neighbors --after N.
- The comment refers to a parallel passage or citation -> get-comment-refs on the segment, or search/get-refs the cited page.
- Old French glosses (לע"ז) -> if "Commentary on this comment" lists Otzar Laazei Rashi, get-refs that ref with `--on "<comment ref>"`; otherwise wikipedia.
- Realia, plants, animals, historical figures -> wikipedia.

Prefer search over fetching long passages, and pass `--lang he` when Hebrew wording is enough. Do NOT fetch other comments to calibrate style. Never guess at refs.

Context fetch commands (each call is size-capped):

```
npm run get-refs '["<ref>", ...]' [--lang he|en|both] [--on "<segment ref>"]
npm run get-comment-refs "<segment ref>" [--commentary "<name>"]
npm run get-neighbors "<segment ref>" [--before N] [--after N]
npm run get-prior-sugyot "<any ref on this page>" [--count N]
npm run search "<page or segment range, e.g. Sukkah 53b or Sukkah 53b:7-54a:2>" "<word or phrase>" [--commentary <name> ...]
npm run wikipedia "<topic>" [--lang en|he]
```
(Alternatively, `npm run get-context <subcommand> ...` is also supported.)

## Response format

Respond with ONLY a JSON object matching:
`{"modernHebrew": string, "updatedEnglish"?: string, "englishChangeReason"?: string}`
Include `"updatedEnglish"` and `"englishChangeReason"` ONLY when the existing English translation is genuinely wrong. No other text before or after the JSON.

## Worked examples

Worked example(s) of the expected Steinsaltz-style modern Hebrew output — showing bolded vocalized source words with expanded ראשי תיבות and unvocalized modern Hebrew explanations:

{{workedExamples}}

## Page index (segment refs and comment counts, not text)

{{pageIndex}}

## Target commentary comment to translate into modern Hebrew

{{targetComment}}

{{referenceContext}}

{{priorFeedback}}
