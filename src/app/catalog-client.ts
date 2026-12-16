// Promise wrapper around the catalog worker.

import type { BookCard, BookDetail, SearchMode, Section } from "../lib/types";
import type { WorkerRequest, WorkerResponse } from "./protocol";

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

  async search(q: string, mode: SearchMode, offset: number, limit: number) {
    const res = await this.ask({ type: "search", q, mode, offset, limit });
    return res.type === "search" ? { total: res.total, items: res.items } : { total: 0, items: [] as BookCard[] };
  }

  async book(id: string): Promise<BookDetail | null> {
    const res = await this.ask({ type: "book", id });
    return res.type === "book" ? res.book : null;
  }
}
