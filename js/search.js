// Ranked search over catalog groups.
//
// Ranking inside a field (title or author), best first:
//   100 the whole field equals the query
//    85 the field starts with the query
//    70 the query appears at the start of a word ("תורה" in "פירוש על התורה" doesn't count, in "פירוש תורה" it does)
//    55 every query word is the start of some word in the field
//    45 same, allowing one attached Hebrew prefix letter (ו/ה/ב/ל/מ/ש/כ): "תורה" matches "בתורה"
//    35 the query appears anywhere in the field
//    25 every query word appears somewhere in the field
// Modes: "all" (free text), "title", "author", "code".

import { normalizeText } from "./common.js";

const PREFIX_LETTER = /^[והבלמשכ]/;

function fieldScore(field, q, tokens) {
  if (!field || !q) return 0;
  if (field === q) return 100;
  if (field.startsWith(q)) return 85;
  if ((" " + field).includes(" " + q)) return 70;
  const words = field.split(" ");
  if (tokens.every((t) => words.some((w) => w.startsWith(t)))) return 55;
  if (tokens.every((t) => words.some((w) => w.startsWith(t) || (w.length > t.length && PREFIX_LETTER.test(w) && w.slice(1).startsWith(t))))) return 45;
  if (field.includes(q)) return 35;
  if (tokens.every((t) => field.includes(t))) return 25;
  return 0;
}

function codeScore(code, raw) {
  if (!raw) return 0;
  if (code === raw) return 100;
  if (code.startsWith(raw)) return 80;
  return 0;
}

export function isCodeQuery(raw) {
  return /^\d{1,3}(\.\d*)?$/.test(raw.trim());
}

// A work bound inside a book matches only on its own title, author or other names
// (not on its notes or the "בתוך ספר" text, which usually just repeat the book's name).
function scoreSub(e, q, tokens, mode) {
  if (mode === "author") return fieldScore(e._author, q, tokens);
  const title = Math.max(fieldScore(e._title, q, tokens), 0.9 * fieldScore(e._aliases, q, tokens));
  if (mode === "title") return title;
  return Math.max(title, 0.95 * fieldScore(e._author, q, tokens));
}

// Score one entry (a host or a sub-book). 0 = no match.
function scoreEntry(e, raw, q, tokens, mode) {
  if (mode === "code" || (mode === "all" && isCodeQuery(raw))) return codeScore(e.code, raw.trim());

  if (mode === "title") {
    return Math.max(fieldScore(e._title, q, tokens), 0.9 * fieldScore(e._aliases, q, tokens));
  }
  if (mode === "author") return fieldScore(e._author, q, tokens);

  // Free text: every word must appear somewhere; title and author matches rank higher.
  const all = `${e.code} ${e._title} ${e._aliases} ${e._author} ${e._other}`;
  if (!tokens.every((t) => all.includes(t))) return 0;
  return Math.max(
    10,
    fieldScore(e._title, q, tokens),
    0.9 * fieldScore(e._aliases, q, tokens),
    0.95 * fieldScore(e._author, q, tokens)
  );
}

// Returns [{ group, score, matched: Set<entry> }] sorted best first.
// A group matches if its host or any sub-book matches; matched sub-books are reported so the card can mark them.
export function searchGroups(groups, rawQuery, mode = "all") {
  const raw = rawQuery.trim();
  const q = normalizeText(raw);
  if (!q && !(mode === "code" && raw)) return groups.map((group) => ({ group, score: 0, matched: new Set() }));
  const tokens = q.split(" ").filter(Boolean);

  // Bound works share their book's code, so a code search matches the book itself, not each work in it
  const byCode = mode === "code" || (mode === "all" && isCodeQuery(raw));

  const results = [];
  for (const group of groups) {
    let best = scoreEntry(group, raw, q, tokens, mode);
    const matched = new Set();
    for (const sub of byCode ? [] : group.subs) {
      const s = scoreSub(sub, q, tokens, mode);
      if (s > 0) {
        matched.add(sub);
        best = Math.max(best, s);
      }
    }
    if (best > 0) results.push({ group, score: best, matched });
  }
  results.sort((a, b) => b.score - a.score || a.group.code.localeCompare(b.group.code) || a.group._i - b.group._i);
  return results;
}
