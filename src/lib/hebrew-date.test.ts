import { describe, expect, test } from "vitest";
import { gematria, hebrewDate, sunset } from "./hebrew-date";

const local = (iso: string) => new Date(iso);

describe("Hebrew dates", () => {
  test("numbers as letters", () => {
    expect([1, 10, 15, 16, 20, 30, 787, 800].map(gematria)).toEqual([
      "א׳",
      "י׳",
      "ט״ו",
      "ט״ז",
      "כ׳",
      "ל׳",
      "תשפ״ז",
      "ת״ת",
    ]);
  });

  test("sunset in Jerusalem through the year", () => {
    const minutes = (d: Date) => d.getUTCHours() * 60 + d.getUTCMinutes();
    expect(Math.abs(minutes(sunset(2026, 6, 21)) - (16 * 60 + 47))).toBeLessThan(4); // 19:47 summer time
    expect(Math.abs(minutes(sunset(2026, 12, 21)) - (14 * 60 + 39))).toBeLessThan(4); // 16:39
  });

  test("known days", () => {
    expect(hebrewDate(local("2026-09-12T10:00:00+03:00"))).toBe("א׳ בתשרי תשפ״ז");
    expect(hebrewDate(local("2024-03-24T10:00:00+02:00"))).toBe("י״ד באדר ב׳ תשפ״ד");
    expect(hebrewDate(local("2026-04-02T10:00:00+03:00"))).toBe("ט״ו בניסן תשפ״ו");
  });

  test("the day changes at sunset, not at midnight", () => {
    const before = hebrewDate(local("2026-09-11T18:00:00+03:00"));
    const after = hebrewDate(local("2026-09-11T19:30:00+03:00"));
    expect(before).toBe("כ״ט באלול תשפ״ו");
    expect(after).toBe("א׳ בתשרי תשפ״ז");
    expect(hebrewDate(local("2026-09-12T00:30:00+03:00"))).toBe(after);
  });
});
