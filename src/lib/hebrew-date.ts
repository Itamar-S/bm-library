// Hebrew dates for people: the day changes at sunset in Jerusalem. Times are stored as ordinary
// timestamps and only turned into Hebrew dates when shown.

const ZONE = "Asia/Jerusalem";
const LAT = 31.778,
  LON = 35.235;
const RAD = Math.PI / 180;

/** Sunset in Jerusalem on a Gregorian date (NOAA's solar equations), good to about a minute. */
export function sunset(year: number, month: number, day: number): Date {
  const noon = Date.UTC(year, month - 1, day, 12);
  let at = noon;
  for (let i = 0; i < 2; i++) {
    const t = (at / 86400000 + 2440587.5 - 2451545) / 36525;
    const l = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360;
    const m = (357.52911 + t * (35999.05029 - 0.0001537 * t)) * RAD;
    const e = 0.016708634 - t * 0.000042037;
    const c =
      Math.sin(m) * (1.914602 - t * 0.004817) +
      Math.sin(2 * m) * (0.019993 - 0.000101 * t) +
      Math.sin(3 * m) * 0.000289;
    const omega = (125.04 - 1934.136 * t) * RAD;
    const lambda = (l + c - 0.00569 - 0.00478 * Math.sin(omega)) * RAD;
    const tilt = (23.439291 - 0.0130042 * t + 0.00256 * Math.cos(omega)) * RAD;
    const decl = Math.asin(Math.sin(tilt) * Math.sin(lambda));
    const y = Math.tan(tilt / 2) ** 2;
    const l0 = l * RAD;
    const equation =
      (4 / RAD) *
      (y * Math.sin(2 * l0) -
        2 * e * Math.sin(m) +
        4 * e * y * Math.sin(m) * Math.cos(2 * l0) -
        0.5 * y * y * Math.sin(4 * l0) -
        1.25 * e * e * Math.sin(2 * m));
    const hour =
      Math.acos(
        Math.cos(90.833 * RAD) / (Math.cos(LAT * RAD) * Math.cos(decl)) - Math.tan(LAT * RAD) * Math.tan(decl),
      ) / RAD;
    at = Date.UTC(year, month - 1, day) + (720 - 4 * (LON - hour) - equation) * 60000;
  }
  return new Date(at);
}

const civil = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "numeric", day: "numeric" });
// Always given noon UTC of the wanted day, so the zone cannot move it
const hebrew = new Intl.DateTimeFormat("he-u-ca-hebrew-nu-latn", {
  timeZone: "UTC",
  year: "numeric",
  month: "long",
  day: "numeric",
});
const clock = new Intl.DateTimeFormat("he", { timeZone: ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const part = (parts: Intl.DateTimeFormatPart[], type: string) => parts.find((p) => p.type === type)?.value ?? "";

/** 15 -> ט״ו, 787 -> תשפ״ז, 5 -> ה׳ */
export function gematria(n: number): string {
  let rest = n % 1000;
  let out = "";
  for (const [value, letter] of [
    [400, "ת"],
    [300, "ש"],
    [200, "ר"],
    [100, "ק"],
  ] as const)
    while (rest >= value) {
      out += letter;
      rest -= value;
    }
  if (rest === 15 || rest === 16) out += rest === 15 ? "טו" : "טז";
  else out += (["", ..."יכלמנסעפצ"][Math.floor(rest / 10)] ?? "") + (["", ..."אבגדהוזחט"][rest % 10] ?? "");
  return out.length > 1 ? `${out.slice(0, -1)}״${out.slice(-1)}` : `${out}׳`;
}

const civilDay = (at: Date) => {
  const parts = civil.formatToParts(at);
  return ["year", "month", "day"].map((t) => Number(part(parts, t))) as [number, number, number];
};

function hebrewParts(at: Date) {
  const [y, m, d] = civilDay(at);
  const next = at >= sunset(y, m, d) ? 1 : 0;
  const day = hebrew.formatToParts(new Date(Date.UTC(y, m - 1, d + next, 12)));
  const month = part(day, "month").replace(/^ב(?=תשרי|חשוון|כסלו|טבת|שבט|אדר|ניסן|אייר|סיוון|תמוז|אב|אלול)/, "");
  return { day: gematria(Number(part(day, "day"))), month, year: gematria(Number(part(day, "year"))) };
}

/** "ה׳ בטבת תשפ״ז". After sunset it is already the next day. */
export function hebrewDate(at: Date): string {
  const { day, month, year } = hebrewParts(at);
  return `${day} ב${month} ${year}`;
}

/** "טבת תשפ״ז" */
export function hebrewMonth(at: Date): string {
  const { month, year } = hebrewParts(at);
  return `${month} ${year}`;
}

/** The sunset that ends the Hebrew day this moment is in. */
export function endOfHebrewDay(at: Date): Date {
  const [y, m, d] = civilDay(at);
  const today = sunset(y, m, d);
  if (at < today) return today;
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return sunset(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

export const hebrewDateTime = (at: Date) => `${hebrewDate(at)}, ${clock.format(at)}`;

// ------------------------------------------------------------------ a calendar of Hebrew days
// A day here is a whole number: days since 1 January 1970, standing for the Hebrew day whose daylight
// falls on that Gregorian date. It begins at the sunset before and ends at that day's sunset.

const DAY_MS = 86_400_000;
const civilOf = (d: number) => {
  const at = new Date(d * DAY_MS);
  return [at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate()] as const;
};

/** The Hebrew day a moment is in: after sunset it is already the next one. */
export function dayOf(at: Date): number {
  const [y, m, d] = civilDay(at);
  return Date.UTC(y, m - 1, d) / DAY_MS + (at >= sunset(y, m, d) ? 1 : 0);
}

/** When a Hebrew day begins: the sunset before it */
export const dayStarts = (d: number) => sunset(...civilOf(d - 1)).getTime();

export interface HebrewDay {
  day: number;
  /** "טבת", "אדר ב׳" */
  month: string;
  year: number;
}

const memo = new Map<number, HebrewDay>();
export function hebrewOf(d: number): HebrewDay {
  let h = memo.get(d);
  if (!h) {
    const parts = hebrew.formatToParts(new Date(d * DAY_MS + DAY_MS / 2));
    const month = part(parts, "month").replace(/^ב(?=תשרי|חשוון|כסלו|טבת|שבט|אדר|ניסן|אייר|סיוון|תמוז|אב|אלול)/, "");
    h = { day: Number(part(parts, "day")), month, year: Number(part(parts, "year")) };
    memo.set(d, h);
  }
  return h;
}

/** "ט״ו בשבט", or with the year: "ט״ו בשבט תשפ״ז" */
export const dayName = (d: number, withYear = true) => {
  const h = hebrewOf(d);
  return `${gematria(h.day)} ב${h.month}${withYear ? ` ${gematria(h.year)}` : ""}`;
};

/** The Hebrew month a day is in: its first and last days, and "טבת תשפ״ז" */
export function monthAround(d: number): { first: number; last: number; name: string } {
  const h = hebrewOf(d);
  const first = d - h.day + 1;
  let last = first + 28;
  while (hebrewOf(last + 1).day !== 1) last++;
  return { first, last, name: `${h.month} ${gematria(h.year)}` };
}

/** The first day of the school year a day is in: the last 1 Elul until that day, itself included */
export function schoolYearStart(d: number): number {
  let first = monthAround(d).first;
  while (hebrewOf(first).month !== "אלול") first = monthAround(first - 1).first;
  return first;
}

/** 0 for Sunday … 6 for Shabbat */
export const weekday = (d: number) => new Date(d * DAY_MS).getUTCDay();
