// Messages between the page and the catalog worker.

import type { Also } from "../lib/referrals";
import type { BookCard, BookDetail, SearchMode, Section } from "../lib/types";

export interface SearchResult {
  total: number;
  items: BookCard[];
  /** results in the whole library, when `total` is for a part of it */
  all: number;
  /** for each range in `among` */
  counts: number[];
  /** the query was searched as a catalog number, so in the whole library */
  byNumber: boolean;
  /** referrals this search followed: their results are in it too */
  also: Also[];
  /** names that start with what was typed */
  hints: Also[];
  /** when it was one number and not a range */
  number?: {
    code: string;
    full: boolean;
    /** names of the section and sub-section */
    place: string[];
    /** for a full number: the books around it */
    near: BookCard[];
    /** "230.5" was typed, and there is a 230.05 */
    maybe?: string;
  };
}

export type WorkerRequest =
  | {
      type: "search";
      seq: number;
      /** empty: every book in `scope`, in shelf order */
      q: string;
      mode: SearchMode;
      /** numbers to search in, as in Section.range. A query that is a number itself ignores it */
      scope: string | null;
      /** ranges to count the results in */
      among: string[];
      offset: number;
      limit: number;
    }
  | { type: "book"; seq: number; id: string }
  /** something changed on this device: ask the database again */
  | { type: "refresh"; seq: number };

export type WorkerResponse =
  | { type: "ready"; total: number; sections: Section[]; fresh: boolean }
  | { type: "sections"; sections: Section[] }
  | { type: "error"; message: string }
  /** the database knows referrals, and with them books in English */
  | { type: "marks" }
  | ({ type: "search"; seq: number } & SearchResult)
  | { type: "book"; seq: number; book: BookDetail | null };
