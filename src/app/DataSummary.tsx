import type { TableSummary } from "../engine/run";
import { bytes, count, percent } from "./format";

export function DataSummary({ tables }: { tables: TableSummary[] }) {
  return (
    <section aria-labelledby="data">
      <h2 id="data">Generated data</h2>
      <p className="soft">
        An index only helps when it skips enough rows, so the result depends on how many rows each condition matches.
        If these shares are far from those in your own data, another index may be better.
      </p>
      <div className="scroll">
        <table>
          <thead><tr><th>Table</th><th>Rows</th><th>Size</th><th>Rows matching each condition</th></tr></thead>
          <tbody>
            {tables.map((table) => (
              <tr key={table.name}>
                <td>{table.name}</td>
                <td>{count(table.rows)}</td>
                <td>{bytes(table.bytes)}</td>
                <td>
                  {table.filters.length === 0 && "–"}
                  {table.filters.map(({ text, rows }) => (
                    <div key={text}><code>{text}</code> {count(rows)} ({percent(rows / table.rows)})</div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
