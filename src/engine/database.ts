import { PGlite, type Extension } from "@electric-sql/pglite";

/** The extensions that change what a schema or a query can say. Each is only downloaded when used. */
const EXTENSIONS: Record<string, () => Promise<Extension>> = {
  btree_gin: async () => (await import("@electric-sql/pglite/contrib/btree_gin")).btree_gin,
  btree_gist: async () => (await import("@electric-sql/pglite/contrib/btree_gist")).btree_gist,
  citext: async () => (await import("@electric-sql/pglite/contrib/citext")).citext,
  hstore: async () => (await import("@electric-sql/pglite/contrib/hstore")).hstore,
  ltree: async () => (await import("@electric-sql/pglite/contrib/ltree")).ltree,
  pg_trgm: async () => (await import("@electric-sql/pglite/contrib/pg_trgm")).pg_trgm,
  pgcrypto: async () => (await import("@electric-sql/pglite/contrib/pgcrypto")).pgcrypto,
  unaccent: async () => (await import("@electric-sql/pglite/contrib/unaccent")).unaccent,
  "uuid-ossp": async () => (await import("@electric-sql/pglite/contrib/uuid_ossp")).uuid_ossp,
};

/** Starts an empty database with the extensions the schema asks for. */
export async function openDatabase(schema: string): Promise<PGlite> {
  const extensions: Record<string, Extension> = {};
  for (const [, name] of schema.matchAll(/CREATE\s+EXTENSION\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([\w-]+)"?/gi)) {
    const load = EXTENSIONS[name!.toLowerCase()];
    if (load) extensions[name!.toLowerCase().replaceAll("-", "_")] = await load();
  }
  return PGlite.create({ extensions });
}
