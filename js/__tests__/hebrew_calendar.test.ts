import {JewishCalendar} from "kosher-zmanim";
import {DateTime} from "luxon";
import {
  anaBechoachNightOfWeek,
  getBedtimeHebrewNight,
  ignoredAvinuMalkenuRefs,
  minchaTehilimSection,
  omitTachanun,
  omitTachanunAtMincha,
  omitViduiAtBedtime,
} from "../hebrew_calendar";

function hebrewDate(
  year: number,
  month: number,
  day: number,
  inIsrael = true,
): JewishCalendar {
  const date = new JewishCalendar(year, month, day, inIsrael);
  date.setUseModernHolidays(true);
  return date;
}

describe("omitTachanun", () => {
  test("returns false on an ordinary weekday", () => {
    // Tuesday, 11 Cheshvan 5786
    expect(omitTachanun(hebrewDate(5786, JewishCalendar.CHESHVAN, 11))).toBe(false);
  });

  test("returns true on Shabbat and Yom Tov", () => {
    // Shabbat, 17 Cheshvan 5786
    const shabbat = hebrewDate(5786, JewishCalendar.CHESHVAN, 17);
    expect(shabbat.getDayOfWeek()).toBe(7);
    expect(omitTachanun(shabbat)).toBe(true);
    // 1 Tishrei 5786 (Rosh Hashanah)
    expect(omitTachanun(hebrewDate(5786, JewishCalendar.TISHREI, 1))).toBe(true);
  });

  test("returns true on Rosh Chodesh, Chanukah, Nissan, and modern holidays", () => {
    expect(omitTachanun(hebrewDate(5786, JewishCalendar.SHEVAT, 1))).toBe(true);
    expect(omitTachanun(hebrewDate(5786, JewishCalendar.KISLEV, 25))).toBe(true);
    expect(omitTachanun(hebrewDate(5786, JewishCalendar.NISSAN, 10))).toBe(true);
    // Yom HaAtzmaut (5 Iyar 5786 = Wednesday)
    expect(omitTachanun(hebrewDate(5786, JewishCalendar.IYAR, 5))).toBe(true);
    // Yom Yerushalayim (28 Iyar 5786)
    expect(omitTachanun(hebrewDate(5786, JewishCalendar.IYAR, 28))).toBe(true);
  });
});

describe("omitTachanunAtMincha", () => {
  test("returns false on an ordinary weekday", () => {
    // Tuesday, 11 Cheshvan 5786
    expect(omitTachanunAtMincha(hebrewDate(5786, JewishCalendar.CHESHVAN, 11))).toBe(false);
  });

  test("returns true on Friday (Erev Shabbat), including Asarah B'Tevet on Friday", () => {
    // Friday, 16 Cheshvan 5786
    const friday = hebrewDate(5786, JewishCalendar.CHESHVAN, 16);
    expect(friday.getDayOfWeek()).toBe(6);
    expect(omitTachanunAtMincha(friday)).toBe(true);
    // Friday, 10 Tevet 5785 (Asarah B'Tevet on Friday)
    const fastOnFriday = hebrewDate(5785, JewishCalendar.TEVES, 10);
    expect(fastOnFriday.getDayOfWeek()).toBe(6);
    expect(fastOnFriday.isTaanis()).toBe(true);
    expect(omitTachanun(fastOnFriday)).toBe(false);
    expect(omitTachanunAtMincha(fastOnFriday)).toBe(true);
  });

  test("returns false on Asarah B'Tevet on a non-Friday", () => {
    // Tuesday, 10 Tevet 5786
    const fastOnTuesday = hebrewDate(5786, JewishCalendar.TEVES, 10);
    expect(fastOnTuesday.isTaanis()).toBe(true);
    expect(omitTachanunAtMincha(fastOnTuesday)).toBe(false);
  });

  test("omits Tachanun at Mincha on Ta'anit Esther (13 Adar), but says it when moved early", () => {
    // Thursday, 13 Adar 5785 (day before Purim)
    const erevPurimFast = hebrewDate(5785, JewishCalendar.ADAR, 13);
    expect(erevPurimFast.isTaanis()).toBe(true);
    expect(omitTachanun(erevPurimFast)).toBe(false);
    expect(omitTachanunAtMincha(erevPurimFast)).toBe(true);

    // Thursday, 11 Adar II 5784 (Ta'anit Esther moved early because 13 Adar II is Shabbat)
    const earlyFast = hebrewDate(5784, JewishCalendar.ADAR_II, 11);
    expect(earlyFast.isTaanis()).toBe(true);
    expect(omitTachanunAtMincha(earlyFast)).toBe(false);
  });

  test("says Tachanun at Mincha on 28 Elul and 8 Tishrei despite no Tachanun the next morning", () => {
    // Sunday, 28 Elul 5785 (day before Erev Rosh Hashanah)
    const dayBeforeErevRoshHashanah = hebrewDate(5785, JewishCalendar.ELUL, 28);
    expect(omitTachanunAtMincha(dayBeforeErevRoshHashanah)).toBe(false);
    // Monday, 29 Elul 5785 (Erev Rosh Hashanah)
    expect(omitTachanunAtMincha(hebrewDate(5785, JewishCalendar.ELUL, 29))).toBe(true);

    // Thursday, 8 Tishrei 5785 (day before Erev Yom Kippur)
    const dayBeforeErevYomKippur = hebrewDate(5785, JewishCalendar.TISHREI, 8);
    expect(omitTachanunAtMincha(dayBeforeErevYomKippur)).toBe(false);
    // Friday, 9 Tishrei 5785 (Erev Yom Kippur)
    expect(omitTachanunAtMincha(hebrewDate(5785, JewishCalendar.TISHREI, 9))).toBe(true);
  });

  test("omits Tachanun at Mincha on erev of Rosh Chodesh, Chanukah, Tisha B'Av, and minor holidays", () => {
    // Erev Rosh Chodesh Shevat (Sunday, 29 Tevet 5786)
    expect(omitTachanunAtMincha(hebrewDate(5786, JewishCalendar.TEVES, 29))).toBe(true);
    // Erev Chanukah (Sunday, 24 Kislev 5786)
    expect(omitTachanunAtMincha(hebrewDate(5786, JewishCalendar.KISLEV, 24))).toBe(true);
    // Erev Tu B'Shvat (Sunday, 14 Shevat 5786)
    expect(omitTachanunAtMincha(hebrewDate(5786, JewishCalendar.SHEVAT, 14))).toBe(true);
    // Erev Purim Katan (Thursday, 13 Adar I 5784)
    expect(omitTachanunAtMincha(hebrewDate(5784, JewishCalendar.ADAR, 13))).toBe(true);
    // Erev Lag BaOmer (Monday, 17 Iyar 5786)
    expect(omitTachanunAtMincha(hebrewDate(5786, JewishCalendar.IYAR, 17))).toBe(true);
    // Erev Tisha B'Av (Wednesday, 8 Av 5786)
    expect(omitTachanunAtMincha(hebrewDate(5786, JewishCalendar.AV, 8))).toBe(true);
    // Erev Tu B'Av (Tuesday, 14 Av 5786)
    expect(omitTachanunAtMincha(hebrewDate(5786, JewishCalendar.AV, 14))).toBe(true);
    // Yom HaZikaron / Erev Yom HaAtzmaut (Tuesday, 4 Iyar 5786)
    expect(omitTachanunAtMincha(hebrewDate(5786, JewishCalendar.IYAR, 4))).toBe(true);
  });
});

describe("ignoredAvinuMalkenuRefs", () => {
  const prefix = "Siddur Ashkenaz, Weekday, Shacharit, Post Amidah, Avinu Malkenu ";

  test("uses Aseret Yimei Teshuva version during Aseret Yimei Teshuva, including Tzom Gedaliah", () => {
    const tzomGedaliah = hebrewDate(5786, JewishCalendar.TISHREI, 3);
    expect(tzomGedaliah.isTaanis()).toBe(true);
    expect(tzomGedaliah.isAseresYemeiTeshuva()).toBe(true);

    const ignored = ignoredAvinuMalkenuRefs(tzomGedaliah);
    expect(ignored).toContain(`${prefix}6`);
    expect(ignored).toContain(`${prefix}28`);
    expect(ignored).toContain(`${prefix}33`);
    expect(ignored).not.toContain(`${prefix}5`);
    expect(ignored).not.toContain(`${prefix}22`);
  });

  test("uses fast-day version on fast days", () => {
    const ignored = ignoredAvinuMalkenuRefs(hebrewDate(5786, JewishCalendar.TEVES, 10));
    expect(ignored).toContain(`${prefix}5`);
    expect(ignored).toContain(`${prefix}22`);
    expect(ignored).toContain(`${prefix}27`);
    expect(ignored).not.toContain(`${prefix}6`);
    expect(ignored).not.toContain(`${prefix}28`);
  });

  test("omits all Avinu Malkenu refs on an ordinary weekday", () => {
    const ignored = ignoredAvinuMalkenuRefs(hebrewDate(5786, JewishCalendar.CHESHVAN, 11));
    expect(ignored).toHaveLength(53);
    expect(ignored).toContain(`${prefix}1`);
    expect(ignored).toContain(`${prefix}53`);
  });
});

describe("minchaTehilimSection", () => {
  test("returns Psalm_67 on an ordinary weekday", () => {
    expect(minchaTehilimSection(hebrewDate(5786, JewishCalendar.CHESHVAN, 11))).toBe("Psalm_67");
  });

  test("returns Psalm_93 on Friday", () => {
    const friday = hebrewDate(5786, JewishCalendar.CHESHVAN, 16);
    expect(friday.getDayOfWeek()).toBe(6);
    expect(minchaTehilimSection(friday)).toBe("Psalm_93");
  });

  test("returns Psalm_102 on non-Friday fast days", () => {
    expect(minchaTehilimSection(hebrewDate(5786, JewishCalendar.TEVES, 10))).toBe("Psalm_102");
    expect(minchaTehilimSection(hebrewDate(5786, JewishCalendar.AV, 9))).toBe("Psalm_102");
  });

  test("prefers Psalm_93 over Psalm_102 when Asarah B'Tevet falls on Friday", () => {
    const fastOnFriday = hebrewDate(5785, JewishCalendar.TEVES, 10);
    expect(fastOnFriday.isTaanis()).toBe(true);
    expect(minchaTehilimSection(fastOnFriday)).toBe("Psalm_93");
  });
});

describe("getBedtimeHebrewNight, omitViduiAtBedtime, and anaBechoachNightOfWeek", () => {
  function localTime(year: number, month: number, day: number, hour: number, minute = 0): DateTime {
    return DateTime.fromObject({year, month, day, hour, minute}, {zone: "Asia/Jerusalem"});
  }

  test("resolves evening before midnight to the upcoming Hebrew day", () => {
    // Sunday evening 2026-01-18 (29 Tevet) -> night of Monday, 1 Shevat (Rosh Chodesh)
    const night = getBedtimeHebrewNight(localTime(2026, 1, 18, 22, 30), true);
    expect(night.beforeMidnight).toBe(true);
    expect(night.nightDate.getJewishMonth()).toBe(JewishCalendar.SHEVAT);
    expect(night.nightDate.getJewishDayOfMonth()).toBe(1);
    expect(night.precedingDayDate.getJewishMonth()).toBe(JewishCalendar.TEVES);
    expect(night.precedingDayDate.getJewishDayOfMonth()).toBe(29);
    expect(anaBechoachNightOfWeek(night)).toBe(2);
    expect(omitViduiAtBedtime(night)).toBe(true);
  });

  test("resolves early morning after midnight to the current Hebrew day", () => {
    // Monday early morning 2026-01-19 01:00 -> still night of Monday, 1 Shevat (Rosh Chodesh)
    const night = getBedtimeHebrewNight(localTime(2026, 1, 19, 1, 0), true);
    expect(night.beforeMidnight).toBe(false);
    expect(night.nightDate.getJewishMonth()).toBe(JewishCalendar.SHEVAT);
    expect(night.nightDate.getJewishDayOfMonth()).toBe(1);
    expect(anaBechoachNightOfWeek(night)).toBe(2);
    expect(omitViduiAtBedtime(night)).toBe(true);
  });

  test("omits Vidui on Motzaei Shabbat before midnight, but says it after midnight", () => {
    // Saturday 2026-01-17 22:30 -> Motzaei Shabbat (Sunday night = night 1), before midnight
    const beforeMidnight = getBedtimeHebrewNight(localTime(2026, 1, 17, 22, 30), true);
    expect(anaBechoachNightOfWeek(beforeMidnight)).toBe(1);
    expect(omitViduiAtBedtime(beforeMidnight)).toBe(true);

    // Sunday 2026-01-18 00:30 -> Motzaei Shabbat (Sunday night = night 1), after midnight
    const afterMidnight = getBedtimeHebrewNight(localTime(2026, 1, 18, 0, 30), true);
    expect(anaBechoachNightOfWeek(afterMidnight)).toBe(1);
    expect(omitViduiAtBedtime(afterMidnight)).toBe(false);
  });

  test("omits Vidui on Motzaei Rosh Chodesh before midnight, but says it after midnight", () => {
    // Monday 2026-01-19 (1 Shevat) 22:30 -> night of Tuesday 2 Shevat, before midnight
    const beforeMidnight = getBedtimeHebrewNight(localTime(2026, 1, 19, 22, 30), true);
    expect(anaBechoachNightOfWeek(beforeMidnight)).toBe(3);
    expect(omitViduiAtBedtime(beforeMidnight)).toBe(true);

    // Tuesday 2026-01-20 (2 Shevat) 00:30 -> after midnight
    const afterMidnight = getBedtimeHebrewNight(localTime(2026, 1, 20, 0, 30), true);
    expect(anaBechoachNightOfWeek(afterMidnight)).toBe(3);
    expect(omitViduiAtBedtime(afterMidnight)).toBe(false);
  });

  test("includes Vidui on ordinary weekday nights and maps nights of week", () => {
    // Tuesday 2026-01-20 (2 Shevat) 22:30 -> Wednesday night (night 4)
    const tuesdayEvening = getBedtimeHebrewNight(localTime(2026, 1, 20, 22, 30), true);
    expect(anaBechoachNightOfWeek(tuesdayEvening)).toBe(4);
    expect(omitViduiAtBedtime(tuesdayEvening)).toBe(false);

    // Thursday 2026-01-22 (4 Shevat) 22:30 -> Friday night / Leil Shishi (night 6)
    const thursdayEvening = getBedtimeHebrewNight(localTime(2026, 1, 22, 22, 30), true);
    expect(anaBechoachNightOfWeek(thursdayEvening)).toBe(6);
    expect(omitViduiAtBedtime(thursdayEvening)).toBe(false);
  });

  test("omits Vidui on Chanukah, Purim, Chol HaMoed, and Tisha B'Av nights", () => {
    // Erev Chanukah evening (24 Kislev 5786 = 1st night of Chanukah)
    const firstNightChanukah = getBedtimeHebrewNight(
      hebrewDate(5786, JewishCalendar.KISLEV, 24).getDate().set({hour: 22}), true);
    expect(omitViduiAtBedtime(firstNightChanukah)).toBe(true);

    // Ta'anit Esther evening (13 Adar 5785 = Purim night)
    const purimNight = getBedtimeHebrewNight(
      hebrewDate(5785, JewishCalendar.ADAR, 13).getDate().set({hour: 22}), true);
    expect(omitViduiAtBedtime(purimNight)).toBe(true);

    // Chol HaMoed Pesach night (16 Nissan 5786 evening -> 17 Nissan)
    const cholHamoedNight = getBedtimeHebrewNight(
      hebrewDate(5786, JewishCalendar.NISSAN, 16).getDate().set({hour: 22}), true);
    expect(omitViduiAtBedtime(cholHamoedNight)).toBe(true);

    // Tisha B'Av night (8 Av 5786 evening -> 9 Av)
    const tishaBavNight = getBedtimeHebrewNight(
      hebrewDate(5786, JewishCalendar.AV, 8).getDate().set({hour: 22}), true);
    expect(omitViduiAtBedtime(tishaBavNight)).toBe(true);
  });
});
