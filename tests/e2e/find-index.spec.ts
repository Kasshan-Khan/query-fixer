import { expect, test, type Page } from "@playwright/test";

const find = (page: Page) => page.getByRole("button", { name: "Find an index" }).click();
const finished = { timeout: 90_000 };

test("measures the example from start to finish", async ({ page }) => {
  await page.goto("/");
  await find(page);

  await expect(page.getByRole("heading", { name: /× faster with one index/ })).toBeVisible(finished);
  await expect(page.locator(".verdict code")).toHaveText("CREATE INDEX orders_status_created_at_idx ON orders (status, created_at);");

  // The plan is a tree of steps, and switches to the plan with the index.
  const plan = page.getByRole("region", { name: "Query plan" });
  await expect(plan.getByRole("row", { name: /Seq Scan on orders o/ })).toContainText("thrown away");
  await plan.getByLabel("Show").selectOption("orders_status_created_at_idx");
  await expect(plan.getByRole("row", { name: /using orders_status_created_at_idx/ })).toBeVisible();

  const winner = page.getByRole("article", { name: "orders_status_created_at_idx" });
  await expect(winner).toContainText("Resultsidentical");
  await expect(winner).toContainText(/Index size\d+\.\d MB/);
  await expect(winner).toContainText(/Inserting 2,000 rows\d/);
  await expect(winner.getByRole("img", { name: /With the index: \d+ runs, median/ })).toBeVisible();
  const [before, after] = (await winner.getByText(/^[\d,]+ → [\d,]+$/).innerText()).split(" → ").map((n) => Number(n.replace(",", "")));
  expect(after).toBeLessThan(before!);

  await expect(page.getByRole("region", { name: "Generated data" }).getByRole("row", { name: /^orders/ })).toContainText("200,000");
});

test("says so when no index helps a pasted query", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Schema").fill("CREATE TABLE visits (id serial PRIMARY KEY, page text NOT NULL, seconds int NOT NULL);");
  await page.getByLabel("Slow query").fill("SELECT page, avg(seconds) FROM visits GROUP BY page");
  await page.getByLabel("Rows in the largest table").selectOption("20000");
  await find(page);
  await expect(page.getByRole("heading", { name: "No index helps this query" })).toBeVisible(finished);
});

test("shows a mistake next to the box it is in", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Slow query").fill("SELECT nope FROM orders");
  await find(page);
  await expect(page.getByLabel("Slow query")).toHaveAttribute("aria-invalid", "true", finished);
  await expect(page.getByRole("alert")).toContainText('column "nope" does not exist');
});

test("stops a query that would run for hours, and can start again", async ({ page }) => {
  await page.goto("/");
  const example = await page.getByLabel("Slow query").inputValue();
  await page.getByLabel("Slow query").fill("SELECT count(*) FROM orders a, orders b, orders c WHERE a.total < b.total");
  await page.getByLabel("Rows in the largest table").selectOption("20000");
  await find(page);
  await expect(page.getByRole("status")).toContainText("Running the query", finished);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("status")).toHaveText("Stopped.");

  await page.getByLabel("Slow query").fill(example);
  await find(page);
  await expect(page.getByRole("heading", { name: /faster with one index|No index helps/ })).toBeVisible(finished);
});
