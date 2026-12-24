/**
 * Reads the conditions PostgreSQL prints in EXPLAIN and in CHECK constraints, for example
 * `((o.status = 'refunded'::text) AND (o.total > '100'::numeric))`.
 * PostgreSQL always prints them the same way, so this does not have to understand SQL people write.
 */

export type Operand =
  | { kind: "column"; alias?: string; column: string; cast?: string }
  /** A calculation on exactly one column, such as `lower(email)`. `text` has no table prefix. */
  | { kind: "expression"; alias?: string; column: string; text: string }
  | { kind: "constant"; values: string[] }
  | { kind: "unknown" };

export interface Condition {
  text: string;
  left: Operand;
  /** As printed by PostgreSQL, plus "= ANY", "IS NULL", "IS NOT NULL", "IS TRUE", "IS FALSE" and "other". */
  op: string;
  right: Operand;
}

interface Token {
  kind: "open" | "close" | "keyword" | "column" | "function" | "string" | "number" | "op" | "cast" | "other";
  text: string;
  start: number;
  end: number;
}

const NAME = String.raw`(?:[\p{L}_][\p{L}\p{N}_$]*|"(?:[^"]|"")*")`;
const TYPE = String.raw`${NAME}(?:\.${NAME})?(?:\(\d+(?:,\d+)?\))?(?: [a-z]+)*(?:\[\])*`;
const PATTERNS: [Token["kind"] | "space" | "name", RegExp][] = [
  ["space", /\s+/uy],
  ["string", /E?'(?:[^']|'')*'/uy],
  ["cast", new RegExp(`::${TYPE}`, "uy")],
  ["number", /\d+(?:\.\d+)?(?:e[+-]?\d+)?/uy],
  ["name", new RegExp(`${NAME}(?:\\.${NAME})*`, "uy")],
  ["open", /[([]/uy],
  ["close", /[)\]]/uy],
  ["op", /[-+*/<>=~!@#%^&|?]+/uy],
  ["other", /./uy],
];

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (let at = 0; at < text.length; ) {
    for (const [kind, pattern] of PATTERNS) {
      pattern.lastIndex = at;
      const match = pattern.exec(text)?.[0];
      if (match === undefined) continue;
      const end = at + match.length;
      if (kind === "name") tokens.push({ kind: nameKind(match, text[end]), text: match, start: at, end });
      else if (kind !== "space") tokens.push({ kind, text: match, start: at, end });
      at = end;
      break;
    }
  }
  return tokens;
}

/** Names with capitals are printed in quotes, so an unquoted word with capitals is a keyword. */
function nameKind(name: string, next: string | undefined): Token["kind"] {
  if (next === "(") return "function";
  if (name === "true" || name === "false") return "string";
  return /[A-Z]/.test(name.replace(/"(?:[^"]|"")*"/g, "")) ? "keyword" : "column";
}

/** Removes brackets that wrap everything. */
function unwrap(tokens: Token[]): Token[] {
  while (tokens.length > 1 && tokens[0]!.kind === "open" && closing(tokens, 0) === tokens.length - 1) {
    tokens = tokens.slice(1, -1);
  }
  return tokens;
}

function closing(tokens: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i]!.kind === "open") depth++;
    if (tokens[i]!.kind === "close" && --depth === 0) return i;
  }
  return -1;
}

function findOutside(tokens: Token[], test: (token: Token) => boolean, from = 0): number {
  let depth = 0;
  for (let i = from; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind === "close") depth--;
    if (depth === 0 && test(token)) return i;
    if (token.kind === "open") depth++;
  }
  return -1;
}

const keyword = (text: string) => (token: Token) => token.kind === "keyword" && token.text === text;

/** Splits `a AND b AND c` into its parts. */
export function parseConditions(text: string): Condition[] {
  const parts = (tokens: Token[]): Token[][] => {
    tokens = unwrap(tokens);
    const and = findOutside(tokens, keyword("AND"));
    return and < 0 ? [tokens] : [...parts(tokens.slice(0, and)), ...parts(tokens.slice(and + 1))];
  };
  return parts(tokenize(text))
    .filter((tokens) => tokens.length > 0)
    .map((tokens) => parseOne(tokens, text));
}

/** Reads one side of a condition, or a sort key without its direction. */
export function parseOperand(text: string): Operand {
  return operand(tokenize(text), text);
}

/** Every column mentioned anywhere in the text. */
export function columnsIn(text: string): { alias?: string; column: string }[] {
  return tokenize(text).filter((token) => token.kind === "column").map((token) => splitName(token.text));
}

/** Removes the table prefix from every column, as needed inside CREATE INDEX. */
export function withoutAlias(text: string): string {
  let result = "";
  let at = 0;
  for (const token of tokenize(text)) {
    if (token.kind !== "column") continue;
    result += text.slice(at, token.start) + quoteName(splitName(token.text).column);
    at = token.end;
  }
  return result + text.slice(at);
}

/** The condition without type casts and outer brackets, for people to read. */
export function readable(text: string): string {
  const tokens = unwrap(tokenize(text));
  let result = "";
  let at = tokens[0]?.start ?? 0;
  for (const token of tokens) {
    if (token.kind === "cast") {
      result += text.slice(at, token.start);
      at = token.end;
    }
  }
  result += text.slice(at, tokens.at(-1)?.end ?? 0);
  return result.replace(/\((\w+(?:\.\w+)?)\)(?= |$)/g, "$1");
}

const UNKNOWN: Operand = { kind: "unknown" };

function parseOne(tokens: Token[], source: string): Condition {
  const text = source.slice(tokens[0]!.start, tokens.at(-1)!.end);
  const other: Condition = { text, left: UNKNOWN, op: "other", right: UNKNOWN };
  if (findOutside(tokens, keyword("OR")) >= 0) return other;

  if (keyword("NOT")(tokens[0]!)) {
    const left = operand(tokens.slice(1), source);
    return left.kind === "column" ? { text, left, op: "IS FALSE", right: UNKNOWN } : other;
  }
  const is = findOutside(tokens, keyword("IS"));
  if (is > 0) {
    const op = tokens.slice(is).map((token) => token.text).join(" ");
    return { text, left: operand(tokens.slice(0, is), source), op, right: UNKNOWN };
  }
  const at = findOutside(tokens, (token) => token.kind === "op");
  if (at < 0) {
    const left = operand(tokens, source);
    return left.kind === "column" ? { text, left, op: "IS TRUE", right: UNKNOWN } : other;
  }
  const next = tokens[at + 1];
  const many = next?.kind === "keyword" && (next.text === "ANY" || next.text === "ALL");
  const left = operand(tokens.slice(0, at), source);
  const right = operand(tokens.slice(at + (many ? 2 : 1)), source);
  return { text, left, op: many ? `${tokens[at]!.text} ${next.text}` : tokens[at]!.text, right };
}

function operand(tokens: Token[], source: string): Operand {
  tokens = unwrap(tokens);
  let cast: string | undefined;
  while (tokens.length > 1 && tokens.at(-1)!.kind === "cast") {
    const inner = unwrap(tokens.slice(0, -1));
    // `a + b::int` is not a cast of the whole thing.
    if (inner.length > 1 && inner.length === tokens.length - 1 && inner[0]!.kind !== "keyword") break;
    cast = tokens.at(-1)!.text.slice(2);
    tokens = inner;
  }
  const [first] = tokens;
  if (!first) return UNKNOWN;
  if (tokens.length === 1) {
    if (first.kind === "column") return { kind: "column", ...splitName(first.text), cast };
    if (first.kind === "string" && cast?.endsWith("[]")) return { kind: "constant", values: arrayItems(literal(first)) };
    if (first.kind === "string" || first.kind === "number") return { kind: "constant", values: [literal(first)] };
  }
  // The result of a subquery that runs once.
  if (tokens.some(keyword("InitPlan"))) return { kind: "constant", values: [] };
  const columns = new Set(tokens.filter((token) => token.kind === "column").map((token) => token.text));
  if (columns.size === 0) {
    // `ARRAY['a'::text, 'b'::text]` lists its values; anything else, like `now()`, has none we know.
    const list = keyword("ARRAY")(first) ? tokens.filter((t) => t.kind === "string" || t.kind === "number") : [];
    return { kind: "constant", values: list.map(literal) };
  }
  if (columns.size > 1 || tokens.some((token) => token.kind === "keyword")) return UNKNOWN;
  const name = splitName([...columns][0]!);
  const text = withoutAlias(source.slice(first.start, tokens.at(-1)!.end));
  return { kind: "expression", ...name, text: cast ? `(${text})::${cast}` : text };
}

export function splitName(text: string): { alias?: string; column: string } {
  const parts = text.match(new RegExp(NAME, "gu"))!.map((part) =>
    part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part,
  );
  return parts.length > 1 ? { alias: parts.at(-2)!, column: parts.at(-1)! } : { column: parts[0]! };
}

export function quoteName(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name) && !RESERVED.has(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

/** Reserved words people do use as names. */
const RESERVED = new Set(
  "all and any array as asc case check column constraint default desc distinct do else end false for foreign from grant group having in into limit not null offset on or order primary references select some table then to true union unique user using when where window with".split(" "),
);

function literal(token: Token): string {
  if (!token.text.endsWith("'")) return token.text;
  const escaped = token.text.startsWith("E");
  const body = token.text.slice(escaped ? 2 : 1, -1).replaceAll("''", "'");
  return escaped ? body.replaceAll("\\\\", "\\") : body;
}

/** `{a,"b c"}` to its items. */
function arrayItems(text: string): string[] {
  return [...text.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map(
    (match) => match[1]?.replace(/\\(.)/g, "$1") ?? match[2]!,
  );
}
