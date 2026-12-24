import { expect, test, type Page } from "@playwright/test";

const find = (page: Page) => page.getByRole("button", { name: "Find an index" }).click();
const finished = { timeout: 90_000 };

test("measures the example from start to finish", async ({ page }) => {
  await page.goto("/");
  await find(page);

  await expect(page.getByRole("heading", { name: /× faster with one index/ })).toBeVisible(finished);
  // The plain index or one of its variations, whichever was best in this run.
  await expect(page.locator(".verdict .sql code")).toHaveText(/^CREATE INDEX \w+ ON orders \((status, )?created_at\)/);

  // The plan is a tree of steps, and switches to the plan with the index.
  const plan = page.getByRole("region", { name: "Query plan" });
  await expect(plan.getByRole("row", { name: /Seq Scan on orders o/ })).toContainText("thrown away");
  await plan.getByLabel("Show").selectOption("orders_status_created_at_idx");
  await expect(plan.getByRole("row", { name: /using orders_status_created_at_idx/ })).toBeVisible();

  const winner = page.getByRole("article", { name: "orders_status_created_at_idx", exact: true });
  await expect(winner).toContainText("Resultsidentical");
  await expect(winner).toContainText(/Index size\d+\.\d MB/);
  await expect(winner).toContainText(/Inserting 2,000 rows\d/);
  await expect(winner.getByRole("img", { name: /With the index: \d+ runs, median/ })).toBeVisible();
  const [before, after] = (await winner.getByText(/^[\d,]+ → [\d,]+$/).innerText()).split(" → ").map((n) => Number(n.replace(",", "")));
  expect(after).toBeLessThan(before!);

  const partial = page.getByRole("article", { name: "orders_created_at_where_status_idx" });
  await expect(partial).toContainText("orders (created_at) WHERE status = 'refunded'");
  await expect(partial).toContainText("Resultsidentical");

  await expect(page.getByRole("region", { name: "Generated data" }).getByRole("row", { name: /^orders/ })).toContainText("200,000");
});

test("runs another example without contacting any other site", async ({ page, baseURL }) => {
  const outside: string[] = [];
  const problems: string[] = [];
  page.on("request", (request) => {
    if (!request.url().startsWith(`${baseURL}/`) && !request.url().startsWith("data:")) outside.push(request.url());
    if (request.method() !== "GET") outside.push(`${request.method()} ${request.url()}`);
  });
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));

  await page.goto("/");
  await page.getByLabel("Example").selectOption("A customer by email, ignoring capitals");
  await page.getByLabel("Rows in the largest table").selectOption("20000");
  await find(page);
  await expect(page.locator(".verdict .sql code")).toHaveText("CREATE INDEX customers_email_idx ON customers ((lower(email)));", finished);
  expect(outside).toEqual([]);
  expect(problems).toEqual([]);
  // The browser itself blocks anything else.
  expect(await page.evaluate(() => fetch("https://example.com").then(() => "sent", () => "blocked"))).toBe("blocked");
});

test("fits on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 700 });
  await page.goto("/");
  await page.getByLabel("Rows in the largest table").selectOption("20000");
  await find(page);
  await expect(page.locator(".verdict")).toBeVisible(finished);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

test("says so when no index helps, after trying", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Example").selectOption("Average order for each status");
  await find(page);
  await expect(page.getByRole("heading", { name: "No index helps this query" })).toBeVisible(finished);
  await expect(page.getByRole("article", { name: "orders_status_total_idx" })).toContainText("Not used by PostgreSQL");
});

test("says so when there is nothing to try for a pasted query", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Schema").fill("CREATE TABLE visits (id serial PRIMARY KEY, page text NOT NULL, seconds int NOT NULL);");
  await page.getByLabel("Slow query").fill("SELECT * FROM visits");
  await page.getByLabel("Rows in the largest table").selectOption("20000");
  await find(page);
  await expect(page.getByRole("heading", { name: "No new index to try" })).toBeVisible(finished);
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
