// Reading and writing Excel files. The libraries load only when they are used.

import type { Cell } from "../lib/books";

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());

export interface Sheet {
  sheet: string;
  /** headings first */
  rows: (string | number | null)[][];
  widths: number[];
}

export async function saveExcel(name: string, sheets: Sheet[]) {
  const { default: write } = await import("write-excel-file/browser");
  await write(
    sheets.map(({ sheet, rows: [head, ...rows], widths }) => ({
      sheet,
      data: [head!.map((value) => ({ value: String(value), fontWeight: "bold" as const })), ...rows],
      columns: widths.map((width) => ({ width })),
      stickyRowsCount: 1,
      rightToLeft: true,
    })),
  ).toFile(`${name} ${today()}.xlsx`);
}

export async function readExcel(file: File): Promise<{ sheet: string; rows: Cell[][] }[]> {
  const { default: read } = await import("read-excel-file/browser");
  return (await read(file)).map((s) => ({ sheet: s.sheet, rows: s.data as Cell[][] }));
}
