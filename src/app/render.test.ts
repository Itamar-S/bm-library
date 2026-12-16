import { describe, expect, test } from "vitest";
import type { BookCard } from "../lib/types";
import { cardHtml } from "./render";

const card = (titles: string[], matches: string[] = []): BookCard => ({
  id: "1",
  code: "100.01",
  title: "ספר",
  author: "",
  hasNotes: false,
  rare: false,
  subs: titles.map((title) => ({ id: `s${title}`, title, author: "", match: matches.includes(title) })),
});
/** Titles in order, the hidden ones in brackets. */
const listed = (html: string) =>
  [...html.matchAll(/<li( hidden)?>.*?<span>(?:<mark>)?([^<]+)/gs)].map((m) => (m[1] ? `(${m[2]})` : m[2]));

describe("works bound in a volume", () => {
  test("four fit, more than that show three", () => {
    expect(listed(cardHtml(card(["א", "ב", "ג", "ד"]), 0))).toEqual(["א", "ב", "ג", "ד"]);
    expect(cardHtml(card(["א", "ב", "ג", "ד"]), 0)).not.toContain("data-more");
    const long = cardHtml(card(["א", "ב", "ג", "ד", "ה"]), 0);
    expect(listed(long)).toEqual(["א", "ב", "ג", "(ד)", "(ה)"]);
    expect(long).toContain("data-more");
  });

  test("what the search found comes first, still only three", () => {
    expect(listed(cardHtml(card(["א", "ב", "ג", "ד", "ה"], ["ה"]), 0))).toEqual(["ה", "א", "ב", "(ג)", "(ד)"]);
    const many = card(["א", "ב", "ג", "ד", "ה", "ו"], ["ב", "ג", "ד", "ה"]);
    expect(listed(cardHtml(many, 0))).toEqual(["ב", "ג", "ד", "(ה)", "(א)", "(ו)"]);
  });

  test("a book without any has no list", () => {
    expect(cardHtml(card([]), 0)).not.toContain("bound");
  });
});
