// Choosing one Hebrew day or a range of them: two fields that open a calendar, and ready ranges. Used where a
// person searches their own books, and in the librarian's log. The day begins at sunset.

import { dayName, dayOf, dayStarts, gematria, hebrewOf, monthAround, schoolYearStart, weekday } from "./hebrew-date";

const WEEKDAYS = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];
const today = () => dayOf(new Date());

export class DateRange {
  /** One day instead of a range */
  one = false;
  /** Days as numbers, see dayOf */
  from: number | null = null;
  to: number | null = null;
  /** Which date the calendar is choosing now, and which month it shows */
  private picking: "from" | "to" | null = null;
  private month = 0;

  clear() {
    this.one = false;
    this.from = this.to = this.picking = null;
  }

  get empty() {
    return this.from === null && this.to === null;
  }

  /** From this moment, and before that one */
  get start(): number | null {
    return this.from === null ? null : dayStarts(this.from);
  }
  get end(): number | null {
    return this.to === null ? null : dayStarts(this.to + 1);
  }

  /** The dates as a short line: "ט״ו בשבט", or "א׳ בטבת – י״ב בטבת" */
  line(): string {
    const { from, to } = this;
    const short = (d: number) => dayName(d, hebrewOf(d).year !== hebrewOf(today()).year);
    if (from === null && to === null) return "";
    if (this.one || from === to) return short((from ?? to)!);
    return `${from === null ? "…" : short(from)} – ${to === null ? "…" : short(to)}`;
  }

  /** The month that is open in the calendar, with today and the chosen days marked */
  private calendar(): string {
    const now = today();
    const m = monthAround(this.month);
    const { from, to } = this;
    const days: string[] = [];
    for (let i = 0; i < weekday(m.first); i++) days.push("<span></span>");
    for (let d = m.first; d <= m.last; d++) {
      const chosen = d === from || d === to;
      const between = from !== null && to !== null && d > from && d < to;
      const cls = [chosen ? "is-chosen" : "", between ? "is-between" : "", d === now ? "is-today" : ""].filter(Boolean);
      days.push(
        `<button type="button" data-day="${d}"${cls.length ? ` class="${cls.join(" ")}"` : ""}${d > now ? " disabled" : ""}
        aria-label="${dayName(d)}"${chosen ? ' aria-pressed="true"' : ""}>${gematria(hebrewOf(d).day)}</button>`,
      );
    }
    return `<div class="hcal" role="group" aria-label="${this.picking === "to" ? "עד תאריך" : this.one ? "תאריך" : "מתאריך"}">
      <div class="hcal-head">
        <button type="button" class="tidy" data-cal="-1" aria-label="החודש הקודם">›</button>
        <b>${m.name}</b>
        <button type="button" class="tidy" data-cal="1" aria-label="החודש הבא"${m.last < now ? "" : " disabled"}>‹</button>
      </div>
      <div class="hcal-grid">${WEEKDAYS.map((w) => `<small>${w}</small>`).join("")}${days.join("")}</div>
    </div>`;
  }

  html(): string {
    const field = (which: "from" | "to", label: string) => {
      const d = this[which];
      const open = this.picking === which;
      return `<button type="button" class="date-field${open ? " is-open" : ""}" data-pick="${which}"
        aria-expanded="${open}"><small>${label}</small><b>${d === null ? "בחירה" : dayName(d)}</b></button>`;
    };
    return `<div class="modes" role="radiogroup" aria-label="אילו תאריכים">
        <button type="button" role="radio" data-date-mode="range" aria-checked="${!this.one}">טווח</button>
        <button type="button" role="radio" data-date-mode="one" aria-checked="${this.one}">יום אחד</button>
      </div>
      <div class="date-fields">${this.one ? field("from", "תאריך") : field("from", "מתאריך") + field("to", "עד תאריך")}</div>
      ${this.picking ? this.calendar() : ""}
      <div class="date-quick">
        <button type="button" class="tidy" data-quick="month">החודש</button>
        <button type="button" class="tidy" data-quick="last">החודש הקודם</button>
        <button type="button" class="tidy" data-quick="year">שנת הלימודים</button>
        <button type="button" class="tidy" data-quick="lastYear">שנת הלימודים הקודמת</button>
        ${this.empty ? "" : `<button type="button" class="tidy" data-quick="clear">ניקוי התאריכים</button>`}
      </div>`;
  }

  /** A ready range; the school year begins on 1 Elul, a month before the new year */
  quick(name: string, now = today()) {
    const month = monthAround(now).first;
    const year = schoolYearStart(now);
    const ranges: Record<string, [number | null, number | null]> = {
      month: [month, now],
      last: [monthAround(month - 1).first, month - 1],
      year: [year, now],
      lastYear: [schoolYearStart(year - 1), year - 1],
      clear: [null, null],
    };
    [this.from, this.to] = ranges[name]!;
    this.one = false;
    this.picking = null;
  }

  private choose(d: number) {
    if (this.one) {
      this.from = this.to = d;
      this.picking = null;
    } else if (this.picking === "from") {
      this.from = d;
      if (this.to !== null && this.to < d) this.to = null;
      this.picking = this.to === null ? "to" : null; // the end comes next
    } else {
      if (this.from !== null && d < this.from) [this.from, this.to] = [d, this.from];
      else this.to = d;
      this.picking = null;
    }
  }

  /**
   * A tap inside `box`: the kind, a ready range, a field to choose, a month or a day. `draw` shows html() again.
   * False when the tap was on something else.
   */
  tap(ev: Event, box: HTMLElement, draw: () => void): boolean {
    const target = (ev.target as HTMLElement).closest<HTMLElement>(
      ":is([data-date-mode], [data-quick], [data-pick], [data-cal], [data-day])",
    );
    if (!target || !box.contains(target)) return false;
    const { dateMode, quick, pick, cal, day } = target.dataset;
    if (dateMode) {
      this.one = dateMode === "one";
      if (this.one) this.to = this.from;
      this.picking = null;
    } else if (quick) this.quick(quick);
    else if (pick) {
      const which = pick as "from" | "to";
      this.picking = this.picking === which ? null : which;
      this.month = this[which] ?? (which === "to" ? this.from : null) ?? today();
    } else if (cal) {
      const m = monthAround(this.month);
      this.month = cal === "-1" ? m.first - 1 : m.last + 1;
    } else if (day) this.choose(Number(day));
    draw();
    if (pick && this.picking) box.querySelector(".hcal")?.scrollIntoView({ block: "nearest" });
    // The keyboard stays where it was
    const again = day
      ? `[data-day="${day}"]`
      : pick
        ? `[data-pick="${pick}"]`
        : cal
          ? `[data-cal="${cal}"]`
          : quick
            ? `[data-quick="${quick}"]`
            : `[data-date-mode="${dateMode}"]`;
    (box.querySelector<HTMLElement>(again) ?? box.querySelector<HTMLElement>(".date-fields button"))?.focus({
      preventScroll: true,
    });
    return true;
  }
}
