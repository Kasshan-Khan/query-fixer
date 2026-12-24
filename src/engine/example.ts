const SCHEMA = `CREATE TABLE customers (
  id          integer PRIMARY KEY,
  email       text NOT NULL UNIQUE,
  name        text NOT NULL,
  country     text NOT NULL,
  created_at  timestamptz NOT NULL
);

CREATE TABLE orders (
  id           integer PRIMARY KEY,
  customer_id  integer NOT NULL REFERENCES customers (id),
  status       text NOT NULL CHECK (status IN
                 ('delivered', 'shipped', 'pending', 'cancelled', 'refunded')),
  total        numeric(10, 2) NOT NULL CHECK (total >= 0),
  note         text,
  created_at   timestamptz NOT NULL
);`;

export interface Example {
  name: string;
  schema: string;
  query: string;
}

export const EXAMPLES: [Example, ...Example[]] = [
  {
    name: "Latest refunded orders from one country",
    schema: SCHEMA,
    query: `SELECT o.id, c.name, o.total, o.created_at
FROM orders o
JOIN customers c ON c.id = o.customer_id
WHERE o.status = 'refunded'
  AND o.created_at >= '2025-07-01'
  AND c.country = 'BR'
ORDER BY o.created_at DESC
LIMIT 20;`,
  },
  {
    name: "A customer by email, ignoring capitals",
    schema: SCHEMA,
    query: `SELECT id, name, country
FROM customers
WHERE lower(email) = 'maya.patel@example.com';`,
  },
  {
    name: "Average order for each status",
    schema: SCHEMA,
    query: `SELECT status, count(*), round(avg(total), 2) AS average
FROM orders
GROUP BY status
ORDER BY count(*) DESC;`,
  },
];
