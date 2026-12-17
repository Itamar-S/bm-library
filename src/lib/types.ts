// One book as the site shows it (the database function catalog()).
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
  /** kept in the rare books cabinet, not on the mapped shelves */
  rare?: boolean;
  /** stands with the books in English, at columns that are not mapped */
  english?: boolean;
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
  /** this book, or the volume it is bound in, is in the rare books cabinet */
  rare: boolean;
  subs: { id: string; title: string; author: string; match: boolean }[];
}

export interface BookDetail extends BookCard {
  notes?: string;
  city?: string;
  host?: { id: string; title: string; code: string; vols?: number };
  /** the volume on the shelf was marked as a book in English */
  english: boolean;
  /** where to look on the shelves: the host volume for a bound work */
  shelfCode: string;
  /** section, sub-section and part names */
  place: string[];
  shelfVols: number;
}

/** A section, sub-section or part, as browsed. */
export interface Section {
  key: string;
  label: string;
  count: number;
  /** what to search for to list its books; none for a mere grouping */
  range?: string;
  children?: Section[];
}
