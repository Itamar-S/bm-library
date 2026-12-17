import { expect, test } from "vitest";
import type { Cell } from "./books";
import {
  byGroup,
  compareGroups,
  findPeople,
  groupLabel,
  groupMatches,
  matchPeople,
  parsePeople,
  readPhone,
  sentTo,
  toPeopleSheet,
  yearGroup,
  type Person,
} from "./people";

const HEAD = ["שם משפחה", "שם פרטי", "טלפון", "מחזור", "שיעור"];
const sheet = (...rows: Cell[][]) => parsePeople([HEAD, ...rows]);
const person = (id: number, family: string, first: string, group: string | null, phone = "", shiur = ""): Person => ({
  id,
  family,
  first_name: first,
  group,
  phone: phone || null,
  shiur: shiur || null,
});

test("year groups", () => {
  expect(["נ", 'מ"ט', "מחזור נ'", "טו", "ט״ז", "50", "קא"].map(yearGroup)).toEqual([50, 49, 50, 15, 16, 50, 101]);
  expect(["צוות", "איש צוות", "בוגר", "שכן", "רב", "", null, "אורח"].map(yearGroup)).toEqual(Array(8).fill(null));
  expect(["שכן", "מח", null, "נ", "בוגר", "מט"].sort(compareGroups)).toEqual(["נ", "מט", "מח", "בוגר", "שכן", null]);
  expect(["נ", "מחזור נ", "צוות", null].map(groupLabel)).toEqual(["מחזור נ", "מחזור נ", "צוות", "ללא קבוצה"]);
});

test("phones stay as written, apart from the zero Excel dropped", () => {
  expect([501234567, "050-1234567", "054-45", "+1 212 555 0100", 972501234567, "", null].map(readPhone)).toEqual([
    "0501234567",
    "050-1234567",
    "054-45",
    "+1 212 555 0100",
    "972501234567",
    null,
    null,
  ]);
});

test("reading the file", () => {
  const { rows, repeated, alike, missing, absent } = sheet(
    [" לוי  כץ", "דן", 501234567, "נ", "א"],
    ["לוי-כץ", "דן", "050-1234567", "נ'", "א"],
    ["לוי", "רון", null, "צוות", null],
    ["לוי", "רון", 5, "צוות", null],
    [null, null, null, null, null],
    [null, null, 501234567, "נ", "א"],
  );
  expect(rows[0]).toEqual({ family: "לוי כץ", first_name: "דן", phone: "0501234567", group: "נ", shiur: "א" });
  expect([rows.length, repeated, alike.length, missing, absent]).toEqual([3, 1, 2, [], []]);
  expect(parsePeople([["שם משפחה"], ["לוי"]]).missing).toEqual(["שם פרטי", "מחזור"]);
  expect(parsePeople([["רשימה"], HEAD, ["לוי", "דן", null, "נ", "א"]]).rows).toHaveLength(1);
  expect(parsePeople([]).missing).toHaveLength(3);
});

test("a later file: who is known, who moved, who is new", () => {
  const now = [
    person(1, "לוי", "דן", "נ", "0501234567", "א"),
    person(2, "כהן", "טל", "נ", "0501111111", "א"),
    person(3, "גל", "רון", "מט", "0502222222", "ב"),
    person(4, "גל", "יואב", "מט", "", "ב"),
    person(5, "דור", "אב", "צוות"),
  ];
  const res = matchPeople(
    now,
    ["נ", "מט", "צוות"],
    sheet(
      ["לוי", "דן", null, "מחזור נ", "ב"],
      ["כהן", "טל", 501111111, "נ", "א"],
      ["גל", "רון", "050-2222222", "בוגר", null],
      ["גל", "יואב", 503333333, "נא", "א"],
      ["חדש", "איש", null, "נא", "א"],
    ),
  );
  expect(res.changed).toEqual([{ from: now[0], to: { ...now[0], shiur: "ב" } }]);
  expect(res.same).toBe(1);
  expect(res.moved.map((m) => [m.from.id, m.to.group, m.samePhone])).toEqual([
    [3, "בוגר", true],
    [4, "נא", false],
  ]);
  expect(res.added.map((p) => p.family)).toEqual(["חדש"]);
  expect(res.absent.map((p) => p.id)).toEqual([5]);
});

test("exporting and importing again changes nothing; a missing column neither", () => {
  const now = [
    person(1, "לוי", "דן", "נ", "050-12", "א"),
    person(2, "לוי", "דן", "נ", "051"),
    person(3, "", "רון", null),
  ];
  const again = matchPeople(now, ["נ"], parsePeople(toPeopleSheet(now)));
  expect([again.same, again.added.length, again.changed.length, again.moved.length]).toEqual([3, 0, 0, 0]);
  const short = matchPeople(
    [now[0]!],
    ["נ"],
    parsePeople([
      ["שם משפחה", "שם פרטי", "מחזור"],
      ["לוי", "דן", "נ"],
    ]),
  );
  expect(short.same).toBe(1);
});

test("finding and listing", () => {
  const list = [person(1, "לוי", "דן", "נ"), person(2, "בן-לוי", "דנה", "צוות"), person(3, "כהן", "דן", "נ")];
  expect(findPeople(list, "דן לו").map((p) => p.id)).toEqual([2, 1]);
  expect(findPeople(list, " ")).toEqual([]);
  expect(byGroup(list, ["ריק"]).map((g) => [g.name, g.people.map((p) => p.id)])).toEqual([
    ["נ", [3, 1]],
    ["צוות", [2]],
    ["ריק", []],
  ]);
});

test("how a message reached someone", () => {
  expect(sentTo(true, null)).toBe("הודעה לכולם");
  expect(sentTo(false, null)).toBe("הודעה אישית");
  expect(sentTo(false, 'מחזור מ"ט')).toBe('הודעה לקבוצה: מחזור מ"ט');
  expect(sentTo(false, 'מחזור מ"ט, מאחרים בהחזרה')).toBe('הודעה לקבוצות: מחזור מ"ט, מאחרים בהחזרה');
  expect(sentTo(false, "מאחרים בהחזרה")).toBe("הודעה למאחרים בהחזרה");
  expect(sentTo(false, "מעל הכמות")).toBe("הודעה למי שמעל הכמות");
});

test("finding a group by typing", () => {
  expect(groupMatches('מחזור מ"ט', "מט")).toBe(true);
  expect(groupMatches("מאחרים בהחזרה", "מאח")).toBe(true);
  expect(groupMatches("צוות", "מט")).toBe(false);
  expect(groupMatches("צוות", " ")).toBe(false);
});
