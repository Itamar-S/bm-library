// Messages between the page and the catalog worker.

import type { BookCard, BookDetail, SearchMode, Section } from "../lib/types";

export type WorkerRequest =
  | { type: "search"; seq: number; q: string; mode: SearchMode; offset: number; limit: number }
  | { type: "book"; seq: number; id: string };

export type WorkerResponse =
  | { type: "ready"; total: number; sections: Section[]; fresh: boolean }
  | { type: "sections"; sections: Section[] }
  | { type: "error"; message: string }
  | { type: "search"; seq: number; total: number; items: BookCard[] }
  | { type: "book"; seq: number; book: BookDetail | null };
