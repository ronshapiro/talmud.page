import {LiturgyRenderer} from "./liturgy_renderer.js";
import {
  getHebrewDate,
  ignoredAvinuMalkenuRefs,
  minchaTehilimSection,
  omitTachanunAtMincha,
} from "./hebrew_calendar.ts";

const ALL_MINCHA_TEHILIM_SECTIONS = new Set(["Psalm_67", "Psalm_93", "Psalm_102"]);

export class MinchaShortRenderer extends LiturgyRenderer {
  constructor(getDate = getHebrewDate) {
    super();
    this.getDate = getDate;
  }

  sortedAmudim() {
    const today = this.getDate();
    const activeTehilimSection = minchaTehilimSection(today);
    let keys = Object.keys(this.allAmudim);

    if (omitTachanunAtMincha(today)) {
      keys = keys.filter(key => key !== "Tachanun");
    }
    keys = keys.filter(
      key => !ALL_MINCHA_TEHILIM_SECTIONS.has(key) || key === activeTehilimSection);

    return keys.map(key => this.allAmudim[key]);
  }

  ignoredSectionRefs(_pageId) {
    return ignoredAvinuMalkenuRefs(this.getDate());
  }
}
