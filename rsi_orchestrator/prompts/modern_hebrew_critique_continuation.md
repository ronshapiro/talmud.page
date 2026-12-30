<!--
Follow-up turn in a long-thread critique session for modern Hebrew translation
(rashi_tosafot_modern_hebrew.ts): modern_hebrew_critique.md was already sent earlier in the same
thread.
Params: commentRef, originalHebrew, existingEnglish, proposedModernHebrew, proposedUpdatedEnglish,
proposedEnglishChangeReason, imageNote (optional).
-->
## Target comment to check

Comment ref: {{commentRef}}
Original Hebrew: {{originalHebrew}}
Existing English: {{existingEnglish}}
Proposed Modern Hebrew: {{proposedModernHebrew}}
Proposed updated English: {{proposedUpdatedEnglish}}
English change reason: {{proposedEnglishChangeReason}}
{{imageNote}}

Evaluate whether this proposed modern Hebrew translation (and any proposed English correction) is valid according to the criteria established above:
- Source words preserved in order inside `<strong class="dibur-hamatchil">` / `<b>...</b>` with ראשי תיבות expanded inline (no `<abbr>` or `<span class="explanation">`).
- Every source word accurately vocalized; expansions/explanations outside bold tags unvocalized except ambiguous homographs or very obscure words from the text.
- Accurate modern Hebrew staying close to the existing English translation.
- If `Proposed updated English` is provided, the existing English must be genuinely wrong (not a stylistic tweak), `English change reason` must clearly explain why, and `Proposed updated English` must be accurate and properly formatted.

No lookups or arbitrary scripts/tools are permitted. Output ONLY a concise JSON decision with no preamble or commentary:
- If valid: {"valid": true}
- If invalid: {"valid": false, "reason": "<brief one-sentence reason>"} so generation can retry.
