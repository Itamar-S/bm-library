// The formatting of "About": a small part of Markdown. Everything is escaped first, so the text can never
// bring code into the page; only what is written here becomes HTML.
//   ## heading   **bold**   - item   1. item   ---   [text](address)   and phone numbers, which dial

import { escapeHtml as e } from "./text";

/** Parts of the site a link can open: [הספרים שלי](הספרים שלי). They are windows, not addresses. */
export const PLACES = {
  התחברות: "signin",
  "הספרים שלי": "loans",
  הודעות: "messages",
  פנייה: "inquiry",
  "הפניות שלי": "inquiries",
} as const;
export type PlaceName = (typeof PLACES)[keyof typeof PLACES];

const INLINE = /\[([^\]\n]+)\]\(([^()\n]+)\)|\*\*(.+?)\*\*|(?<![\d-])(0\d{1,2}-?\d{3}-?\d{4})(?![\d-])/g;

function link(text: string, to: string): string | null {
  const target = to.trim();
  if (Object.hasOwn(PLACES, target))
    return `<button type="button" class="link" data-place="${PLACES[target as keyof typeof PLACES]}">${e(text)}</button>`;
  if (target === "מיפוי") return `<a class="link" href="mapping.html">${e(text)}</a>`;
  if (/^https?:\/\/[^\s]+$/i.test(target))
    return `<a class="link" href="${e(target)}" target="_blank" rel="noopener noreferrer">${e(text)}</a>`;
  if (/^(mailto|tel):[^\s]+$/i.test(target)) return `<a class="link" href="${e(target)}">${e(text)}</a>`;
  return null;
}

function inline(text: string): string {
  let out = "";
  let from = 0;
  for (const m of text.matchAll(INLINE)) {
    const [all, label, to, bold, phone] = m;
    out += e(text.slice(from, m.index));
    if (label !== undefined) out += link(label, to!) ?? e(all);
    else if (bold !== undefined) out += `<b>${inline(bold)}</b>`;
    else out += `<a class="link" href="tel:${phone!.replaceAll("-", "")}"><bdi dir="ltr">${phone}</bdi></a>`;
    from = m.index + all.length;
  }
  return out + e(text.slice(from));
}

type Kind = "p" | "ul" | "ol";

export function markup(text: string): string {
  const out: string[] = [];
  let kind: Kind | null = null;
  let lines: string[] = [];
  const close = () => {
    if (kind === "p") out.push(`<p>${lines.join("<br>")}</p>`);
    else if (kind) out.push(`<${kind}>${lines.map((l) => `<li>${l}</li>`).join("")}</${kind}>`);
    kind = null;
    lines = [];
  };
  const add = (to: Kind, line: string) => {
    if (kind !== to) close();
    kind = to;
    lines.push(inline(line));
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = /^#{1,4}\s+(.+)$/.exec(line);
    const item = /^[-*•]\s+(.+)$/.exec(line);
    const numbered = /^\d{1,2}[.)]\s+(.+)$/.exec(line);
    if (!line) close();
    else if (heading) {
      close();
      out.push(`<h3>${inline(heading[1]!)}</h3>`);
    } else if (/^-{3,}$/.test(line)) {
      close();
      out.push("<hr>");
    } else if (item) add("ul", item[1]!);
    else if (numbered) add("ol", numbered[1]!);
    else add("p", line);
  }
  close();
  return out.join("");
}
