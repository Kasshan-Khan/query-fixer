import type { Column } from "./catalog";
import { between, unevenIndex, unevenPicker, type Random } from "./random";

/** What the query compares a column with. Without this, `status = 'refunded'` might match no generated row. */
export interface Hint {
  equal: string[];
  range: string[];
}

export interface ValueContext {
  /** The column has to be different in every row. */
  unique: boolean;
  /** Rows to generate. */
  rows: number;
  /** The newest generated date, in milliseconds. */
  end: number;
  hint?: Hint;
}

/** Makes the value for one row, as PostgreSQL would print it. */
export type ValueMaker = (row: number, random: Random) => string;

const DAY = 86_400_000;
const YEARS = 2 * 365 * DAY;

/** Share of rows that get a value from the query, for a column with a few values (a status) or many (a name). */
const PLANTED_OF_FEW = 0.03;
export const PLANTED_OF_MANY = 0.002;

const LISTS: [RegExp, string[]][] = [
  [/status|state$/, ["completed", "active", "pending", "processing", "cancelled", "failed", "archived"]],
  [/country/, ["US", "IN", "GB", "DE", "FR", "CA", "BR", "JP", "AU", "ES", "NL", "SE"]],
  [/currency/, ["USD", "EUR", "GBP", "INR", "JPY", "CAD"]],
  [/city/, ["London", "Mumbai", "New York", "Berlin", "Paris", "Toronto", "Sao Paulo", "Tokyo", "Sydney", "Madrid"]],
  [/lang|locale/, ["en", "es", "hi", "de", "fr", "pt", "ja"]],
  [/role/, ["member", "editor", "admin", "owner"]],
  [/priority|severity/, ["low", "normal", "high", "urgent"]],
  [/plan|tier/, ["free", "pro", "team", "enterprise"]],
  [/colou?r/, ["black", "white", "blue", "red", "green", "grey"]],
  [/categor|department|genre/, ["home", "electronics", "clothing", "books", "toys", "garden", "sports", "food"]],
  [/type|kind|channel|source|method/, ["standard", "web", "mobile", "import", "partner", "other"]],
];
const FIRST = "Maya Liam Aisha Noah Priya Emma Omar Sofia Arjun Olivia Chen Lucas Fatima Hugo Zara Ivan Elena Kofi Yuki Sara".split(" ");
const LAST = "Patel Smith Khan Garcia Muller Silva Chen Brown Rossi Kim Dubois Ali Novak Santos Jones Sato Berg Okafor Lopez Singh".split(" ");
const WORDS = "order small light quick paper river stone copper window garden signal market letter simple bright silver travel kitchen winter summer".split(" ");

const USUALLY_TRUE = /activ|enabl|publi|verif|confirm|visib|valid|paid|complet/;

const pick = <T>(random: Random, items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
const words = (random: Random, count: number) => Array.from({ length: count }, () => pick(random, WORDS)).join(" ");
const isoTime = (time: number) => new Date(time).toISOString().replace("T", " ");

export function valueMaker(column: Column, context: ValueContext): ValueMaker {
  const make = plainMaker(column, context);
  const planted = context.hint?.equal ?? [];
  if (planted.length === 0) return make;
  if (context.unique) {
    // One row for each value, somewhere in the middle of the table.
    const first = Math.floor(context.rows / 2);
    return (row, random) => planted[row - first] ?? make(row, random);
  }
  const list = column.allowed ?? listFor(column);
  const own = new Set(list);
  const missing = planted.filter((value) => !own.has(value));
  if (missing.length === 0 || column.allowed || column.type === "bool") return make;
  const share = list ? PLANTED_OF_FEW : PLANTED_OF_MANY;
  return (row, random) => (random() < share ? pick(random, missing) : make(row, random));
}

export function canGenerate(column: Column): boolean {
  try {
    plainMaker(column, { unique: false, rows: 1, end: 0 });
    return true;
  } catch {
    return false;
  }
}

function listFor(column: Column): string[] | undefined {
  return isText(column.type) ? LISTS.find(([name]) => name.test(column.name.toLowerCase()))?.[1] : undefined;
}

const isText = (type: string) => type === "text" || type === "varchar" || type === "bpchar" || type === "citext";

function plainMaker(column: Column, context: ValueContext): ValueMaker {
  const { type } = column;
  if (column.allowed?.length) {
    const choose = unevenPicker(column.allowed);
    return (_row, random) => choose(random);
  }
  if (isText(type)) return textMaker(column, context);

  switch (type) {
    case "int2": case "int4": case "int8": return integerMaker(column, context);
    case "numeric": case "float4": case "float8": return decimalMaker(column, context);
    case "money": return (_row, random) => (random() ** 3 * 1000).toFixed(2);
    case "bool": return (_row, random) => (random() < (USUALLY_TRUE.test(column.name) ? 0.9 : 0.1) ? "t" : "f");
    case "timestamptz": case "timestamp": case "date": return dateMaker(column, context);
    case "time": case "timetz": return (_row, random) => isoTime(random() * DAY).slice(11, 19);
    case "interval": return (_row, random) => `${unevenIndex(random, 10_000)} minutes`;
    case "uuid": return (_row, random) => uuid(random);
    case "json": case "jsonb": return (_row, random) => JSON.stringify({ source: pick(random, WORDS), count: unevenIndex(random, 100) });
    case "tsvector": return (_row, random) => words(random, 8);
    case "inet": case "cidr": return (_row, random) => `10.${between(random, 0, 255)}.${between(random, 0, 255)}.${between(random, 1, 254)}`;
    case "bytea": return (_row, random) => `\\x${uuid(random).replaceAll("-", "")}`;
  }
  if (type.startsWith("_")) return () => "{}";
  throw new Error(`Column "${column.name}" has the type ${type}, which the data generator does not know.`);
}

function textMaker(column: Column, { unique, rows }: ValueContext): ValueMaker {
  const name = column.name.toLowerCase();
  const fit = (text: string) => (column.maxLength ? text.slice(0, column.maxLength) : text);
  const person = (random: Random) => [pick(random, FIRST), pick(random, LAST)] as const;

  if (/mail/.test(name)) {
    return (row, random) => {
      const [first, last] = person(random);
      const address = `${first}.${last}${row + 1}@example.com`.toLowerCase();
      return address.length <= (column.maxLength ?? Infinity) ? address : fit(`${(row + 1).toString(36)}@example.com`);
    };
  }
  // The row number goes first, so that cutting to the maximum length keeps values different.
  if (unique) return (row, random) => fit(`${(row + 1).toString(36).padStart(rows.toString(36).length, "0")}-${pick(random, WORDS)}`);

  const list = listFor(column)?.filter((item) => item.length <= (column.maxLength ?? Infinity));
  if (list?.length) {
    const choose = unevenPicker(list);
    return (_row, random) => choose(random);
  }
  if (/first.*name/.test(name)) return (_row, random) => fit(pick(random, FIRST));
  if (/last.*name|surname/.test(name)) return (_row, random) => fit(pick(random, LAST));
  if (/name|author|owner/.test(name)) return (_row, random) => fit(person(random).join(" "));
  if (/phone|mobile/.test(name)) return (_row, random) => fit(`+1${between(random, 2_000_000_000, 9_999_999_999)}`);
  if (/url|link|website/.test(name)) return (row) => fit(`https://example.com/${row + 1}`);
  if (/title|subject/.test(name)) return (_row, random) => fit(words(random, 4));
  if (/desc|body|content|comment|note|bio|text|message|address/.test(name)) return (_row, random) => fit(words(random, between(random, 5, 20)));
  return (_row, random) => fit(`${pick(random, WORDS)} ${unevenIndex(random, 1000)}`);
}

function integerMaker(column: Column, { unique, hint }: ValueContext): ValueMaker {
  if (unique) return (row) => String(row + (column.min ?? 1));
  const name = column.name.toLowerCase();
  const [low, high] =
    /quantity|qty/.test(name) ? [1, 10]
    : /rating|stars/.test(name) ? [1, 5]
    : /^age$|_age$/.test(name) ? [18, 90]
    : /year/.test(name) ? [1990, 2026]
    : /cents/.test(name) ? [100, 50_000]
    : [0, 1000];
  const range = stretch(column, low, high, hint);
  const [from, to] = [Math.ceil(range.low), Math.floor(range.high)];
  return (_row, random) => String(from + unevenIndex(random, to - from + 1));
}

function decimalMaker(column: Column, { unique, hint }: ValueContext): ValueMaker {
  const scale = column.type === "numeric" ? (column.scale ?? 2) : 3;
  if (unique) return (row) => (row + 1).toFixed(scale);
  const largest = column.precision === undefined ? Infinity : 10 ** (column.precision - scale) - 10 ** -scale;
  const range = stretch(column, 0, Math.min(500, largest), hint);
  // Many small amounts and few large ones.
  return (_row, random) => Math.min(range.low + random() ** 3 * (range.high - range.low), largest).toFixed(scale);
}

/** Widens a range so that the numbers in the query fall inside it, then applies the CHECK limits. */
function stretch(column: Column, low: number, high: number, hint?: Hint) {
  const wanted = (hint?.range ?? []).map(Number).filter(Number.isFinite);
  low = column.min ?? Math.min(low, ...wanted.map((value) => value - Math.abs(value) / 2));
  high = column.max ?? Math.max(high, low, ...wanted.map((value) => value + Math.abs(value) / 2));
  return { low, high: Math.max(low, high) };
}

function dateMaker(column: Column, { unique, rows, end, hint }: ValueContext): ValueMaker {
  const print = (time: number) => (column.type === "date" ? isoTime(time).slice(0, 10) : isoTime(time));
  let start = end - YEARS;
  const wanted = (hint?.range ?? []).map(parseTime).filter(Number.isFinite);
  if (wanted.some((time) => time <= start || time >= end)) {
    end = Math.max(...wanted) + 90 * DAY;
    start = Math.min(...wanted) - YEARS;
  }
  const step = (end - start) / rows;
  if (unique) return (row) => print(start + row * (column.type === "date" ? DAY : step));
  if (/birth|dob/.test(column.name)) return (_row, random) => print(end - (18 + random() * 60) * 365.25 * DAY);
  // Rows are usually added in order of time, and there are more recent ones than old ones.
  if (/creat|insert|order|added|joined|sign|_at$|time|date/.test(column.name) && column.notNull) {
    return (row, random) => print(start + Math.sqrt(Math.min((row + random() * rows * 0.01) / (rows * 1.02), 1)) * (end - start));
  }
  return (_row, random) => print(start + Math.sqrt(random()) * (end - start));
}

/** Reads a date the way PostgreSQL prints it in a plan, in UTC. */
function parseTime(text: string): number {
  const [day, time = "00:00:00"] = text.replace(/\+00$/, "").split(" ");
  return Date.parse(`${day}T${time}Z`);
}

function uuid(random: Random): string {
  const hex = Array.from({ length: 4 }, () => Math.floor(random() * 2 ** 32).toString(16).padStart(8, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}
