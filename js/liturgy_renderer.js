import {getCommentaryTypes} from "./commentaryTypes.ts";
import {Renderer} from "./Renderer.tsx";
import {HEBREW_SECTION_NAMES} from "./siddur.ts";

export class LiturgyRenderer extends Renderer {
  constructor() {
    super(
      getCommentaryTypes("siddur"),
      {
        disableNavigation: true,
        previous: () => undefined,
        next: () => undefined,
        hasPrevious: () => false,
        hasNext: () => false,
      },
      {
        expandTranslationOnMergedSectionExpansion: true,
        translationOverride: "both",
      },
    );
  }

  newPageTitle(section) {
    return section.replace(/_/g, " ");
  }

  newPageTitleHebrew(section) {
    const normalizedSection = this.newPageTitle(section);
    return HEBREW_SECTION_NAMES[normalizedSection] || normalizedSection;
  }

  rendererType() { return "Liturgy"; }
}
