# Query Fixer

Find the index that makes a slow PostgreSQL query faster.

Paste a schema and a slow query. Query Fixer draws the query's plan, suggests indexes, creates each one on
generated data and measures the query with and without it. If no index helps, it says so.

Nothing you paste leaves your computer. PostgreSQL itself runs inside the page, compiled to WebAssembly
([PGlite](https://pglite.dev)), so there is no server and the site is just static files.

**Built with** TypeScript, React, Vite and PGlite. Tested with Vitest and Playwright.

## Try it

You need Node.js 22.18 or newer.

```bash
npm install
npm run dev
```

Open http://localhost:5190 and press **Find an index**. The built-in example looks for the latest refunded
orders from one country, among 200,000 orders.

## What it shows

| Part | What you see |
|---|---|
| Query plan | Each step's own time, the rows PostgreSQL expected and the rows it found |
| Indexes tried | Every single run with and without the index, the medians and the pages read |
| Results | Whether the query still returns exactly the same rows |
| Cost | The index's size, how long it took to build, and how much slower inserts get |
| Generated data | How many rows each of the query's conditions matches |

Every number on the page was measured during your visit, except "rows expected", which is PostgreSQL's own
estimate.

## Tests

```bash
npm test           # condition reader, plan reader, suggestions, data generator and measuring
npm run test:e2e   # the whole page in a real browser; stop `npm run dev` first to test the built site
```

The first run of the browser tests needs `npx playwright install chromium`.

## Put it online

`npm run build` writes the site to `dist`. Any static host works. [public/_headers](public/_headers) asks
for a more precise clock on hosts that read that file, such as Netlify and Cloudflare Pages. Without it the
page still works, but shows very short times as "under 0.1 ms".

## Where things are

| File | Contents |
|---|---|
| `src/engine/run.ts` | The whole experiment, step by step |
| `src/engine/catalog.ts` | Reads the tables back from PostgreSQL |
| `src/engine/generate.ts`, `values.ts` | Generates the rows |
| `src/engine/plan.ts`, `conditions.ts` | Read the plan and the conditions in it |
| `src/engine/uses.ts`, `suggest.ts` | Decide which indexes are worth trying |
| `src/engine/measure.ts` | Compares the query with and without an index |
| `src/app` | The page |

[How it works, and why](docs/design.md)

## Known limits

- The data is generated. If yours is spread very differently, another index may be better.
- Everything is in memory. On a server that reads from disk, reading fewer pages matters even more.
- It tries single B-tree indexes: no combinations, no partial or covering indexes, no GIN.
- Conditions joined by `OR` get no suggestion.
- Partitioned tables and PostgreSQL extensions are not supported.
- The first visit downloads PostgreSQL, about 16 MB before compression.
