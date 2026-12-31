import {JewishCalendar} from "kosher-zmanim";
import {DateTime} from "luxon";
import {range} from "underscore";

export const IS_NATIONAL_TRAGEDY = false;

const FRIDAY_DAY_OF_WEEK = 6;
const NOON_HOUR = 12;
const AVINU_MALKENU_PREFIX = "Siddur Ashkenaz, Weekday, Shacharit, Post Amidah, Avinu Malkenu ";

function refRange(prefix: string, startIndex: number, endIndex: number): string[] {
  return range(startIndex, endIndex + 1).map(index => prefix + index);
}

function isIsraelTimeZone(): boolean {
  return Intl.DateTimeFormat().resolvedOptions().timeZone === "Asia/Jerusalem";
}

function createHebrewDate(civilDate: DateTime, inIsrael: boolean): JewishCalendar {
  const date = new JewishCalendar(civilDate);
  date.setInIsrael(inIsrael);
  date.setUseModernHolidays(true);
  return date;
}

export function getHebrewDate(): JewishCalendar {
  const date = new JewishCalendar();
  date.setInIsrael(isIsraelTimeZone());
  date.setUseModernHolidays(true);
  return date;
}

export function isMaybePurim(): boolean {
  return [JewishCalendar.PURIM, JewishCalendar.SHUSHAN_PURIM].includes(
    getHebrewDate().getYomTovIndex());
}

const NO_TACHANUN_DAYS = new Set<number | undefined>([
  JewishCalendar.PESACH_SHENI,
  JewishCalendar.PURIM,
  JewishCalendar.SHUSHAN_PURIM,
  JewishCalendar.YOM_HAATZMAUT,
  JewishCalendar.YOM_YERUSHALAYIM,
  JewishCalendar.LAG_BAOMER,
  JewishCalendar.TISHA_BEAV,
  JewishCalendar.TU_BEAV,
  JewishCalendar.TU_BESHVAT,
  JewishCalendar.EREV_ROSH_HASHANA,
]);

if (NO_TACHANUN_DAYS.has(undefined)) {
  throw new Error("undefined in NO_TACHANUN_DAYS");
}

const OMIT_TACHANUN_AT_PRECEDING_MINCHA_EXCEPTIONS = new Set<number>([
  JewishCalendar.EREV_ROSH_HASHANA,
  JewishCalendar.EREV_YOM_KIPPUR,
]);

function getNextHebrewDate(date: JewishCalendar): JewishCalendar {
  const nextDate = new JewishCalendar(date.getDate().plus({days: 1}));
  nextDate.setInIsrael(date.getInIsrael());
  nextDate.setUseModernHolidays(date.isUseModernHolidays());
  return nextDate;
}

export function omitTachanun(today: JewishCalendar = getHebrewDate()): boolean {
  return today.isAssurBemelacha()
    || today.isRoshChodesh()
    || today.getJewishMonth() === 1
    || (today.getJewishMonth() === 3 && today.getJewishDayOfMonth() <= 12)
    || (today.getJewishMonth() === 7 && today.getJewishDayOfMonth() >= 9)
    || today.isChanukah()
    || (today.getJewishMonth() === JewishCalendar.ADAR && ( // Adar Aleph
      today.getJewishDayOfMonth() === 14 || today.getJewishDayOfMonth() === 15))
    || NO_TACHANUN_DAYS.has(today.getYomTovIndex());
}

export function omitTachanunAtMincha(today: JewishCalendar = getHebrewDate()): boolean {
  if (omitTachanun(today) || today.isTomorrowShabbosOrYomTov()) {
    return true;
  }
  const tomorrow = getNextHebrewDate(today);
  if (OMIT_TACHANUN_AT_PRECEDING_MINCHA_EXCEPTIONS.has(tomorrow.getYomTovIndex())) {
    return false;
  }
  return omitTachanun(tomorrow);
}

export function ignoredAvinuMalkenuRefs(today: JewishCalendar = getHebrewDate()): string[] {
  // Always prefer Aseret Yimei Teshuva, because if it's Tzom Gedalia, Aseret Yimei Teshuva
  // version is still said
  if (today.isAseresYemeiTeshuva()) {
    return [...refRange(AVINU_MALKENU_PREFIX, 28, 33), AVINU_MALKENU_PREFIX + 6];
  } else if (today.isTaanis() || IS_NATIONAL_TRAGEDY) {
    return [...refRange(AVINU_MALKENU_PREFIX, 22, 27), AVINU_MALKENU_PREFIX + 5];
  } else {
    return refRange(AVINU_MALKENU_PREFIX, 1, 53);
  }
}

export type MinchaTehilimSection = "Psalm_67" | "Psalm_93" | "Psalm_102";

export function minchaTehilimSection(
  today: JewishCalendar = getHebrewDate(),
): MinchaTehilimSection {
  if (today.getDayOfWeek() === FRIDAY_DAY_OF_WEEK) {
    return "Psalm_93";
  }
  if (today.isTaanis()) {
    return "Psalm_102";
  }
  return "Psalm_67";
}

export interface BedtimeHebrewNight {
  nightDate: JewishCalendar;
  precedingDayDate: JewishCalendar;
  beforeMidnight: boolean;
}

export function getBedtimeHebrewNight(
  now: DateTime = DateTime.local(),
  inIsrael: boolean = isIsraelTimeZone(),
): BedtimeHebrewNight {
  const beforeMidnight = now.hour >= NOON_HOUR;
  if (beforeMidnight) {
    return {
      nightDate: createHebrewDate(now.plus({days: 1}), inIsrael),
      precedingDayDate: createHebrewDate(now, inIsrael),
      beforeMidnight: true,
    };
  }
  return {
    nightDate: createHebrewDate(now, inIsrael),
    precedingDayDate: createHebrewDate(now.minus({days: 1}), inIsrael),
    beforeMidnight: false,
  };
}

export function omitViduiAtBedtime(
  night: BedtimeHebrewNight = getBedtimeHebrewNight(),
): boolean {
  return omitTachanun(night.nightDate)
    || (night.beforeMidnight && omitTachanun(night.precedingDayDate));
}

export function anaBechoachNightOfWeek(
  night: BedtimeHebrewNight = getBedtimeHebrewNight(),
): number {
  return night.nightDate.getDayOfWeek();
}
