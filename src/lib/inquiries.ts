// Inquiries: whom they go to, what they can be about, and how whoever wrote one sees it.

import { hebrewDateTime } from "./hebrew-date";
import { escapeHtml as e } from "./text";

export const TOPICS = {
  book: "ספר חסר, פגום או לא במקום",
  loan: "השאלה או החזרה",
  buy: "הצעה לרכישה",
  fault: "תקלה באתר",
  unclear: "משהו לא ברור",
  idea: "הצעה לשיפור",
  other: "משהו אחר",
} as const;
export type Topic = keyof typeof TOPICS;

export type DeskName = "library" | "site";
export const DESKS: Record<DeskName, { about: string; who: string; topics: Topic[] }> = {
  library: { about: "ספרים והספרייה", who: "הספרן", topics: ["book", "loan", "buy", "other"] },
  site: { about: "האתר", who: "מפעיל האתר", topics: ["fault", "unclear", "idea", "other"] },
};
/** Who answers: "הספרן", "מפעיל האתר" */
export const whoIn = (site: boolean) => DESKS[site ? "site" : "library"].who;

/** Whom a message is from, for whoever gets it: "מאת הספרן", "מאת נועם, מפעיל האתר" */
export const sentBy = (site: boolean, signature?: string | null) =>
  `מאת ${signature?.trim() ? `${signature.trim()}, ` : ""}${whoIn(site)}`;

export interface Answer {
  id: number;
  body: string;
  site: boolean;
  at: string;
  edited_at: string | null;
  read_at: string | null;
}

export interface MyInquiry {
  id: number;
  topic: Topic;
  site: boolean;
  body: string;
  info: string;
  sent_at: string;
  state: "waiting" | "answered" | "done" | "removed";
  /** why it was deleted, when the librarian wrote it */
  note: string | null;
  /** deleted by the librarian, and not seen here yet */
  news: boolean;
  answers: Answer[];
}

const when = (iso: string) => e(hebrewDateTime(new Date(iso)));

/** What became of it, in words */
export function stateText(q: Pick<MyInquiry, "state" | "site">): string {
  if (q.state === "removed") return `נמחקה על ידי ${whoIn(q.site)}`;
  return { waiting: "ממתינה", answered: "נענתה", done: "טופלה" }[q.state];
}

export const answerHtml = (a: Answer) =>
  `<p>${e(a.body)}</p><small><b>${whoIn(a.site)}</b> · ${when(a.at)}${a.edited_at ? ` · נערכה ${when(a.edited_at)}` : ""}</small>`;

/** One of a person's own inquiries: what was asked, once, with every answer under it. */
export function inquiryRow(q: MyInquiry): string {
  const waits = q.state === "waiting";
  const fresh = q.news || q.answers.some((a) => !a.read_at);
  return `<li${fresh ? ` class="is-new"` : ""}><span class="state" data-state-of="${q.state}">${stateText(q)}</span>
    ${fresh ? `<i class="badge new">חדש</i>` : ""}
    <p>${e(q.body)}</p><small>אל ${whoIn(q.site)} · ${e(TOPICS[q.topic])} · ${when(q.sent_at)}</small>
    ${q.info ? `<small class="device">${e(q.info)}</small>` : ""}
    ${q.note ? `<p class="reason"><b>הסיבה:</b> ${e(q.note)}</p>` : ""}
    ${q.answers.length ? `<ul class="replies">${q.answers.map((a) => `<li${a.read_at ? "" : ` class="is-new"`}>${answerHtml(a)}</li>`).join("")}</ul>` : ""}
    <button type="button" class="tidy" data-drop-inquiry="${q.id}"${waits ? " data-waits" : ""}>${waits ? "ביטול הפנייה" : "מחיקה"}</button></li>`;
}

/** "טלפון, Android, Chrome 159, מסך 375×780, עמוד ?book=2": sent with an inquiry about the site, and shown before. */
export function describeDevice(ua: string, width: number, height: number, page: string, kiosk = false): string {
  const phone = /Mobi|Android|iPhone/i.test(ua) && !/iPad|Tablet/i.test(ua);
  const kind = kiosk ? "מחשב הספרייה" : phone ? "טלפון" : /iPad|Tablet/i.test(ua) ? "טאבלט" : "מחשב";
  const system = (
    [
      [/iPhone|iPad/, "iOS"],
      [/Android/, "Android"],
      [/Windows/, "Windows"],
      [/Mac OS X/, "macOS"],
      [/Linux|X11/, "Linux"],
    ] as [RegExp, string][]
  ).find(([re]) => re.test(ua))?.[1];
  const browser = (
    [
      [/Edg\w*\/(\d+)/, "Edge"],
      [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
      [/(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
      [/(?:Chrome|CriOS)\/(\d+)/, "Chrome"],
      [/Version\/(\d+)[\d.]* (?:Mobile\/\w+ )?Safari/, "Safari"],
    ] as [RegExp, string][]
  )
    .map(([re, name]) => [re.exec(ua)?.[1], name])
    .find(([version]) => version);
  const parts = [
    kind,
    system,
    browser && `${browser[1]} ${browser[0]}`,
    `מסך ${width}×${height}`,
    `עמוד ${page || "ראשי"}`,
  ];
  return parts.filter(Boolean).join(", ").slice(0, 400);
}
