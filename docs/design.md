# How it works, and why

```
page (React)                      Web Worker
schema + query  ─────────────>    PostgreSQL (PGlite)
plan, indexes, timings  <─────    create tables → generate rows → run → suggest → try each index
```

The page sends one message and receives a list of events. [run.ts](../src/engine/run.ts) contains the whole
experiment in order.

## Why PostgreSQL runs in the visitor's browser

The app has to run SQL written by strangers. On a server that needs isolation, time limits and protection
against people using it as free computing power. In the browser, the only person they can bother is
themselves.

It runs in a Web Worker, a separate thread, for two reasons. The page stays usable while a query runs. And a
stuck query can be stopped by ending the worker: PostgreSQL has no other thread here that could cancel it.
Each search starts a new worker with an empty database, so nothing is left over from the last one.

"Nothing is sent anywhere" is not only a promise. The site's Content-Security-Policy allows connections to the
site itself and nothing else, so the browser would block a leak even if there were a bug. The browser tests
run with the same policy and check it.

Whether PostgreSQL is fast enough in a browser was tested before anything else was built, on 200,000 rows:
loading took 1.7 s, creating an index 0.3 s, and `EXPLAIN (ANALYZE, BUFFERS)` gave complete plans.

## PostgreSQL does the parsing

SQL is hard to parse, and nothing here tries to.

- **Schema:** the statements are run, then the tables, keys and limits are read from PostgreSQL's own
  catalog.
- **Query:** `EXPLAIN` prints the conditions of each step, always in the same style and with every column's
  table. [conditions.ts](../src/engine/conditions.ts) only has to read that style.
- **CHECK constraints** are printed in the same style, so the same code reads those too.
- **Queries that change data** are refused by a read-only transaction, not by looking for words.

## Generating rows

Rows are made in TypeScript and loaded with `COPY`, with every constraint switched on. If the generator
broke a rule, PostgreSQL would refuse the data.

- **Fixed seed.** Each column has its own random sequence, derived from the seed and the column's name. The
  same seed always gives the same rows, and adding a column does not change the others.
- **Uneven values.** In real tables a few customers place most orders and one status is far more common than
  the rest. This matters, because an index on a value that half the rows share is useless.
- **Foreign keys.** Parent tables are filled first. A child picks an existing parent, and low numbers are
  picked more often. A fixed shuffle hides which parents are the popular ones.
- **Values from the query.** If the query asks for `country = 'BR'`, some rows need that country or there is
  nothing to find. The query is planned once on the empty tables, only to read which values it looks for.

How many rows get such a value depends on the column: 3% for one with few values, like a status or country,
and 0.2% for one with many, like a name or a customer. That is an assumption about someone's data, so the page
shows how many rows each condition matches.

## Choosing which indexes to try

A B-tree index is sorted by its first column, then its second, like a phone book sorted by surname, then
first name. That gives the order:

1. **Columns compared with `=` first.** All matches are then next to each other.
2. **One range or sort column last.** After a range, the columns behind it are no longer in order. If the
   last column is the sort order, PostgreSQL reads the rows already sorted, and `LIMIT 20` can stop after 20.

Join columns are tried in front of the `=` columns, because a join can look up one value at a time. Shorter
versions are tried as well, since they are smaller and sometimes just as good. Indexes that already exist are
skipped. The slowest table comes first, and at most six are tried.

Some queries need every row, such as an average for each status. Then no filter can be sped up, but an index
with only the needed columns may be smaller to read than the table. One is tried, with the `GROUP BY` columns
first. It helps when the table has long rows, and in the built-in example it does not.

These are only suggestions. The measurement decides.

### Two variations of the winner

Once the best columns are known, two more versions of that index are tried:

- **Partial**, such as `(created_at) WHERE status = 'refunded'`. It leaves out every row the query never needs,
  so it is smaller, and inserting other orders does not touch it. Other queries can rarely use it. It is only
  tried for columns with at most 20 different values, because nobody wants an index for a single customer.
- **Covering**, such as `(status, created_at) INCLUDE (id, total)`. It holds every column the query needs, so
  PostgreSQL can answer without reading the table. It is larger. It is skipped above four extra columns.

They come second to keep the number of trials small: trying every version of every index would take minutes.

See [uses.ts](../src/engine/uses.ts) and [suggest.ts](../src/engine/suggest.ts).

## Measuring fairly

**With and without take turns.** If the computer gets busy halfway, both sides suffer. Which side goes first
also alternates.

**Taking turns is cheap.** To run without the index, it is dropped inside a transaction that is then rolled
back. The index returns untouched in about a millisecond, instead of being built again for every round.

**No clock on every step.** `EXPLAIN ANALYZE` normally times each row in each step, which made a test query
take 40 ms instead of 18. The comparison uses `TIMING OFF`. The plan needs the times per step, so it comes
from a separate run, and the page says that those times are only for comparing steps.

**Medians, not averages.** One slow run would pull an average up. A median ignores it.

**Is the difference real?** An index counts as faster if the median drops by at least 10% and it wins so many
rounds that luck is unlikely. If it made no difference, each round would be a coin toss. Winning 12 of 15
tosses happens 1.8% of the time, and the limit is 5%. This is called a sign test.

**Which one wins?** The one that saves the most time, compared with the runs it alternated with. But if a
smaller index saves at least 95% as much, the smaller one is recommended: every index costs space and slows
down inserts, and nobody notices the last fraction of a millisecond.

**The clock has limits.** Browsers round their clocks on purpose. The step size is measured, no time is shown
more precisely than that, and anything shorter is "under 0.1 ms". When the faster time is only a few steps
long, the speedup is given as a minimum, such as "over 600×".

**Pages read** is the steadiest number. It counts the 8 kB blocks the query touched, which depends on the plan
and the data but not on the computer. Times change from one run to the next.

**Same results.** The full output with and without the index is compared as text. An index never makes an
answer wrong, but some queries allow several, such as `LIMIT 20` when rows tie for 20th place. The page then
says so and does not recommend the index.

**Cost.** The same 2,000 new rows are inserted with and without the index, and undone each time. This comes
last, because undone rows leave gaps in the table that would change the other timings.

See [measure.ts](../src/engine/measure.ts).

## How we know it is right

The generator's tests load a schema full of awkward cases into a real PostgreSQL: keys over two columns,
tables that refer to themselves, one-to-one links and names with spaces. It found that `CHECK (price > 0)`
was being rounded down to 0.

The browser tests run the built site from start to finish. They found that pressing Stop started a new search.
React had turned the Stop button into the submit button before the browser finished handling the click.