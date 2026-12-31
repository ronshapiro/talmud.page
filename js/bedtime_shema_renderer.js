import {LiturgyRenderer} from "./liturgy_renderer.js";
import {
  anaBechoachNightOfWeek,
  getBedtimeHebrewNight,
  omitViduiAtBedtime,
} from "./hebrew_calendar.ts";

export class BedtimeShemaRenderer extends LiturgyRenderer {
  constructor(getNight = getBedtimeHebrewNight) {
    super();
    this.getNight = getNight;
  }

  sortedAmudim() {
    const night = this.getNight();
    let keys = Object.keys(this.allAmudim);

    if (omitViduiAtBedtime(night)) {
      keys = keys.filter(key => key !== "Vidui");
    }

    return keys.map(key => this.allAmudim[key]);
  }

  anaBechoachNightOfWeek() {
    return anaBechoachNightOfWeek(this.getNight());
  }
}
