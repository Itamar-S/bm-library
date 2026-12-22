// The database refuses an update or delete without a condition when it comes from the site
// ("DELETE requires a WHERE clause"), and the local test database does not, so the functions are checked here.

import { expect, test } from "vitest";

const FILES = import.meta.glob<string>("../../supabase/migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Statements in function bodies that change every row of a table */
function withoutCondition(sql: string): string[] {
  const found: string[] = [];
  for (const [, body] of sql.matchAll(/\$\$([\s\S]*?)\$\$/g))
    for (const statement of body!.split(";")) {
      const flat = statement.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
      if (/\b(update\s+[\w.]+(\s+as\s+\w+)?\s+set|delete\s+from)\b/i.test(flat) && !/\bwhere\b/i.test(flat))
        found.push(flat.slice(0, 120));
    }
  return found;
}

test("finds a change without a condition", () => {
  expect(withoutCondition("as $$ begin delete from app.x; end $$")).toHaveLength(1);
  expect(withoutCondition("as $$ begin update app.s set a = 1 where id; end $$")).toHaveLength(0);
});

test("every function says which rows it changes", () => {
  expect(Object.keys(FILES).length).toBeGreaterThan(10);
  const found = Object.entries(FILES).flatMap(([file, sql]) => withoutCondition(sql).map((s) => `${file}: ${s}`));
  expect(found).toEqual([]);
});
