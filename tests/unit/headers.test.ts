import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import vercel from "../../vercel.json";

it("sends the same headers on every host", () => {
  const lines = readFileSync("public/_headers", "utf8").matchAll(/^\s+([\w-]+): (.+)$/gm);
  const expected = Array.from(lines, ([, key, value]) => ({ key, value }));
  expect(expected).toHaveLength(3);
  expect(vercel.headers).toEqual([{ source: "/(.*)", headers: expected }]);
});
