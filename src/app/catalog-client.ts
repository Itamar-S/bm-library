// Promise wrapper around the catalog worker.

import type { BookDetail, Section } from "../lib/types";
import type { SearchResult, WorkerRequest, WorkerResponse } from "./protocol";

type Pending = (msg: WorkerResponse) => void;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export class CatalogClient {
  private worker = new Worker(new URL("./catalog.worker.ts", import.meta.url), { type: "module" });
  private seq = 0;
  private pending = new Map<number, Pending>();

  constructor(
    onReady: (total: number, sections: Section[], fresh: boolean) => void,
    onSections: (sections: Section[]) => void,
    onError: (message: string, fatal?: boolean) => void,
    onMarks: () => void,
  ) {
    this.worker.onerror = (event) => {
      const message = event.message || "Catalog worker failed";
      onError(message, true);
      for (const resolve of this.pending.values()) resolve({ type: "error", message });
      this.pending.clear();
    };
    this.worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      if (data.type === "ready") onReady(data.total, data.sections, data.fresh);
      else if (data.type === "sections") onSections(data.sections);
      else if (data.type === "error") onError(data.message);
      else if (data.type === "marks") onMarks();
      else {
        this.pending.get(data.seq)?.(data);
        this.pending.delete(data.seq);
      }
    };
  }

  private ask(req: DistributiveOmit<WorkerRequest, "seq">): Promise<WorkerResponse> {
    const seq = ++this.seq;
    return new Promise((resolve) => {
      this.pending.set(seq, resolve);
      this.worker.postMessage({ ...req, seq } as WorkerRequest);
    });
  }

  async search(req: Omit<Extract<WorkerRequest, { type: "search" }>, "type" | "seq">): Promise<SearchResult> {
    const res = await this.ask({ type: "search", ...req });
    return res.type === "search"
      ? res
      : { total: 0, items: [], all: 0, counts: [], byNumber: false, also: [], hints: [] };
  }

  /** Asks for changes again; they arrive through onReady. */
  refresh() {
    this.worker.postMessage({ type: "refresh", seq: 0 } satisfies WorkerRequest);
  }

  async book(id: string): Promise<BookDetail | null> {
    const res = await this.ask({ type: "book", id });
    return res.type === "book" ? res.book : null;
  }
}
