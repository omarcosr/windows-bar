import { createRequire } from "node:module";

export interface ReadonlyDatabase {
  all<T extends object = Record<string, unknown>>(sql: string): T[];
  close(): void;
}

export async function openReadonly(path: string): Promise<ReadonlyDatabase> {
  const { Database } = createRequire(import.meta.url)("bun:sqlite") as typeof import("bun:sqlite");
  const db = new Database(path, { readonly: true });
  return { all: <T extends object>(sql: string) => db.query<T, []>(sql).all(), close: () => db.close() };
}
