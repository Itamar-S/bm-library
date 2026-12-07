// One row of books_catalog.json (built by scripts/build_catalog.py).
export interface RawBook {
  id: string;
  code: string;
  title?: string;
  author?: string;
  nickname?: string;
  contributors?: string;
  donors?: string;
  in_book?: string;
  publisher?: string;
  city?: string;
  year?: string;
  notes?: string;
  vols?: number;
  copies?: number;
  /** id of the book this one is printed inside ("בתוך ספר") */
  parent?: string;
  /** another name for the parent, not a separate work */
  alias?: boolean;
}

export interface Book extends RawBook {
  index: number;
  host: Book | null;
  subs: Book[];
  aliases: Book[];
  // normalized search fields
  nTitle: string;
  nAuthor: string;
  nOther: string;
  nAliases: string;
}

export type SearchMode = "all" | "title" | "author" | "code";

/** What the results list needs for one card. Small, so it crosses the worker boundary cheaply. */
export interface BookCard {
  id: string;
  code: string;
  title: string;
  author: string;
  inBook?: string;
  contributors?: string;
  meta?: string;
  vols?: number;
  copies?: number;
  hasNotes: boolean;
  subs: { id: string; title: string; author: string; match: boolean }[];
}

export interface BookDetail extends BookCard {
  notes?: string;
  city?: string;
  host?: { id: string; title: string; code: string; vols?: number };
  /** where to look on the shelves: the host volume for a bound work */
  shelfCode: string;
  shelfVols: number;
}

export interface Section {
  key: string;
  label: string;
  count: number;
  children?: Section[];
}
