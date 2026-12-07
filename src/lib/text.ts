// Small text helpers shared by every page and the search worker.

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const escapeHtml = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);

/**
 * Lowercase, drop nikud and punctuation, merge doubled ו/י, collapse spaces.
 * Quote marks are removed without a space so acronyms stay one word: רש"י -> רשי, ר' -> ר
 */
export function normalizeText(str: string | undefined | null): string {
  if (!str) return "";
  return String(str)
    .toLowerCase()
    .replace(/[֑-ׇ]/g, "")
    .replace(/['"׳״`]/g, "")
    .replace(/[–—.,:;()[\]/\\-]/g, " ")
    .replace(/וו/g, "ו")
    .replace(/יי/g, "י")
    .replace(/\s+/g, " ")
    .trim();
}

/** "ר' שלמה יצחקי (רש"י)": the author's name, with the nickname in brackets when there is one */
export function authorLine(b: { author?: string; nickname?: string }): string {
  if (b.author && b.nickname) return `${b.author} (${b.nickname})`;
  return b.author || b.nickname || "";
}

/** "104.2" -> "104.20", "100" -> "100.00". Anything that isn't a Dewey code is returned trimmed. */
export function padCode(s: unknown): string {
  const t = String(s ?? "").trim();
  const m = t.match(/^(\d{3})(?:\.(\d*))?$/);
  return m ? `${m[1]}.${(m[2] || "").padEnd(2, "0")}` : t;
}

/** [1,2,3,5,7,8] -> "1–3, 5, 7–8" */
export function compressNumbers(nums: number[]): string {
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++;
    parts.push(i === j ? `${sorted[i]}` : `${sorted[i]}–${sorted[j]}`);
    i = j;
  }
  return parts.join(", ");
}
