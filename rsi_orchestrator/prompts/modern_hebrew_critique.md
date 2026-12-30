<!--
First-turn prompt for checking a proposed modern Hebrew Rashi/Tosafot translation
(rashi_tosafot_modern_hebrew.ts). Everything before "Target comment to check" is static, so it stays
a cacheable prefix.
Params: commentRef, originalHebrew, existingEnglish, proposedModernHebrew, proposedUpdatedEnglish,
proposedEnglishChangeReason, imageNote (optional).
-->
# Instructions

You proposed a Steinsaltz-style modern Hebrew translation of a Talmud commentary comment. Check it before it ships.

Evaluate ALL of these criteria:
1. **Steinsaltz-style source fidelity & abbreviation expansion**: Are the original Rashi/Tosafot source words preserved in order inside `<strong class="dibur-hamatchil">...</strong>` and `<b>...</b>` tags, with abbreviations (ראשי תיבות) expanded inline into full words (not wrapped in `<abbr>` or `<span class="explanation">`)?
2. **Vocalization (ניקוד)**: Is EVERY source word inside `<strong class="dibur-hamatchil">...</strong>` and `<b>...</b>` accurately vocalized (including Aramaic words and expanded ראשי תיבות)? Are the modern Hebrew expansions/explanations outside those bold tags left **unvocalized**, EXCEPT when a word is genuinely ambiguous (homograph) or is a very obscure word from the text?
3. **Modern Hebrew clarity & alignment with existing English**: Is the modern Hebrew translation/explanation accurate, natural, and as close as possible in meaning to the existing English translation?
4. **Proposed English correction (if any)**: If `Proposed updated English` is present (not `(unchanged)`):
   - Is the existing English translation genuinely wrong (a real mistranslation, wrong referent, or halachic/factual error — NOT a mere stylistic preference)? Reject unnecessary stylistic edits to English!
   - Is `English change reason` clear and accurate?
   - Does `Proposed updated English` fix the error accurately while following the English format (`<strong class="dibur-hamatchil">`, square brackets `[...]` — NOT `<span class="explanation">` — for implied words)?

No lookups to sefaria.org or arbitrary bash/scripts (e.g. no python, no node, no cat/diff/file creation) are permitted. All text comparison must be performed directly in your own reasoning. Wikipedia lookups are permitted if needed.

Be extremely terse to minimize token usage. Output ONLY a concise JSON decision with no preamble or commentary:
- If valid: {"valid": true}
- If invalid: {"valid": false, "reason": "<brief one-sentence reason>"} so generation can retry.

Keep any rejection reason to a single brief sentence. Do not include verbose commentary, apologies, or full rewrites.

## Target comment to check

Comment ref: {{commentRef}}
Original Hebrew: {{originalHebrew}}
Existing English: {{existingEnglish}}
Proposed Modern Hebrew: {{proposedModernHebrew}}
Proposed updated English: {{proposedUpdatedEnglish}}
English change reason: {{proposedEnglishChangeReason}}
{{imageNote}}
