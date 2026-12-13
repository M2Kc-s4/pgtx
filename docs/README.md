# Pgtx

[![Tests](https://github.com/M2K-5F/pgtx/actions/workflows/tests.yaml/badge.svg)](https://github.com/M2K-5F/pgtx/actions/workflows/tests.yaml)
[![npm version](https://img.shields.io/npm/v/@m2k-5f/pgtx.svg)](https://www.npmjs.com/package/@m2k-5f/pgtx)

A PostgreSQL driver for Node.js \| Bun. Built for regular applications, not for people who need four different flavors of the same stream implementation or a config object with forty optional fields you'll never touch.

```bash
npm install @m2k-5f/pgtx # npm

bun add @m2k-5f/pgtx # bun
```


## Thirty seconds

```typescript
import { sql, Pool } from "@m2k-5f/pgtx"

const pool = new Pool({
  host: 'localhost',
  port: 5432,
  user: 'postgres',
  password: 'postgres',
  database: 'myapp'
})

const [user] = await pool.query<User>`SELECT * FROM users WHERE id = ${1}`

// returns rows → query, doesn't → execute
await pool.execute`
  INSERT INTO users ${sql.insert<User>({ name: 'Alice', age: 25 }, { name: 'Bob', age: 30 })}
`

await pool.begin(async tx => {
  await tx.execute`UPDATE accounts SET balance = balance - 100 WHERE id = ${1}`
  await tx.execute`UPDATE accounts SET balance = balance + 100 WHERE id = ${2}`
})
```

That's most of what you need to know to use it. The rest of this document is for when you want to know *why* it's fast, or you need one of the sharper tools.

For the full API reference — every method, every config field, every error code — see [API.md](./API.md).


### Config from environment

Every field is optional. Anything you don't pass is taken from `PG*` environment variables, then from defaults — so `new Pool()` and `Connection.connect()` work with no arguments at all:

```typescript
const pool = new Pool()                     // all from env
const pool = new Pool({ port: 5433 })       // override one field
```

Explicit config always wins over env, env wins over defaults. See [`.env.example`](./.env.example) for the full list of variables and their defaults.


## Benchmarks
 
Benchmarks run on GitHub Actions (Ubuntu, 2 vCPUs), reproducible, sources in this repo. Take CI numbers with the usual grain of salt — noisy neighbors and all that — but the gap is wide enough that it holds.

**HTTP throughput against `postgres.js` and Bun's own native `Bun.sql` driver, on Bun.** Three queries of different result sizes, 10s each, `wrk -t2`. Each cell is `req/s / p99`:

| Query | Conn | Pgtx | Postgres.js | Bun.sql |
|---|---:|---:|---:|---:|
| `SELECT 1` | 20 | **65,356 / 0.97ms** | 30,262 / 1.88ms | 34,778 / 1.34ms |
| | 50 | **73,542 / 1.63ms** | 26,019 / 3.66ms | 34,003 / 2.85ms |
| | 200 | **76,635 / 4.59ms** | 17,688 / 17.33ms | 29,695 / 9.34ms |
| | 500 | **68,983 / 10.00ms** | 13,228 / 54.63ms | 28,581 / 22.13ms |
| | 1000 | **62,542 / 19.72ms** | 11,050 / 131.45ms | 27,734 / 49.72ms |
| `SELECT ... LIMIT 10` | 20 | **46,294 / 1.16ms** | 8,671 / 4.19ms | 25,137 / 1.68ms |
| | 50 | **54,280 / 1.92ms** | 8,593 / 10.17ms | 24,888 / 3.78ms |
| | 200 | **55,303 / 5.84ms** | 7,834 / 39.97ms | 21,669 / 13.45ms |
| | 500 | **54,214 / 13.02ms** | 7,467 / 122.87ms | 21,028 / 31.60ms |
| | 1000 | **49,282 / 26.86ms** | 7,149 / 174.46ms | 19,975 / 67.94ms |
| `SELECT ... LIMIT 100` | 20 | **24,553 / 1.74ms** | 4,249 / 7.74ms | 12,521 / 2.65ms |
| | 50 | **24,817 / 3.69ms** | 4,182 / 18.29ms | 12,597 / 6.24ms |
| | 200 | **23,155 / 11.98ms** | 4,420 / 68.11ms | 11,756 / 23.10ms |
| | 500 | **20,314 / 33.21ms** | 4,439 / 193.68ms | 11,656 / 52.17ms |
| | 1000 | **20,260 / 58.27ms** | 4,353 / 314.87ms | 11,343 / 114.17ms |

*`req/s / p99`, 10s per run. Empty cells in the Query column mean “same as above”. Higher req/s and lower p99 are better.*

Bun.sql is Bun's own built-in driver, written in native code and generally treated as the speed baseline in that ecosystem. Pgtx stays ahead of it at every concurrency level and every result size tested — the gap doesn't come from JS-vs-native, it comes from the protocol implementation.


## The parts worth knowing about


### Pipelining, by default

Queries started in the same tick are folded into one pipelined write automatically — no batching API, no config flag:

```typescript
const users = conn.query<User>`SELECT * FROM users`
const posts = conn.query<Post>`SELECT * FROM posts`

const [usersResult, postsResult] = await Promise.all([users, posts])
```

Both queries go out in a single `socket.write()` and come back demuxed, in order. Whether it's 2 queries or 20, the round trip count doesn't change.

Every query returns a `Future<T, PostgresError>` — a `Promise` subclass from [`fluent-future`](https://www.npmjs.com/package/fluent-future) that keeps the error type attached instead of collapsing it to `unknown`. So `Promise.all` works as you'd expect, and so does `fluent-future`'s `Bind`, which gives the same parallelism a shape suited to independent, differently-typed queries:

```typescript
// 5 queries, 2 round-trips
const { user, posts, ...data } = await Bind({
  user: pool.query<User>`...`,
  config: pool.query<Config>`...`,
  announcements: pool.query<Announcement>`...`
}).bind({
  posts: ({ user }) => pool.query<Post>`...`,
  notifications: ({ user }) => pool.query<Notif>`...`
})
```

`user` and `config` fire together, pipeline together, and resolve together — still 2 RTT total, just with the results already assembled into an object instead of an array you have to destructure by position.

---


### Full PostgreSQL type support
 
Pgtx uses PostgreSQL's binary protocol directly, so types aren't passed through as `any` and hoped for — geometric, temporal, and array types decode into real, named shapes:
 
```typescript
import type {
  PgPoint, PgLine, PgLineSegment, PgBox, PgPath, PgPolygon, PgInterval
} from "@m2k-5f/pgtx"
 
const [venue] = await pool.query<{
  id: number
  location: PgPoint
  footprint: PgPolygon
  frontage: PgLineSegment
  openHours: PgInterval
}>`
  SELECT id, location, footprint, frontage, open_hours
  FROM venues
  WHERE id = ${venueId}
`
 
venue.location.x        // number
venue.footprint.points  // PgPoint[]
venue.frontage.a.y      // number
venue.openHours.months  // number
```


For a complete list of supported PostgreSQL types, their JavaScript input/output types, and string formats, see the [PostgreSQL Data Types](./DATATYPES.md) reference.

 
`int8` and `int8[]` follow the same principle at the config level: set `asBigint` on the pool and the values you get back — and the types you write against them — are `bigint` instead of `number`, with no manual casting at the call site:
 
```typescript
const pool = new Pool({ asBigint: true })
 
const [{ total }] = await pool.query<{
  total: bigint
}>`
  SELECT sum(amount) AS total FROM ledger
`
```

Validation happens before anything hits the socket. If a bound value doesn't match the
column's type, you get a `PostgresError` from the driver itself — not a round trip and a
server-side `invalid input syntax`:

```typescript
await pool.query`INSERT INTO users (age) VALUES (${"twenty"})`
// PostgresError: Bind error: Parameter $1 type mismatch.
//   Expected PostgreSQL type "int4" (number (-2147483648..2147483647)), received: "twenty".
//   code: '22000', dataType: 'int4'
//   hint: Pass a value matching number (-2147483648..2147483647) for $1.
```

The check is exact, not coercive — `1` is not a `bool`, `99999` is not an `int2`, and a
malformed UUID string is caught before it's encoded. Nothing is silently cast on your
behalf, so a type error is always your code's bug and never a value quietly changing shape
on the way to the database.


## Connections and lifecycle

A `Connection` is one PostgreSQL session over one socket, and it is deliberately dumb: it is single-use and never reconnects.

```typescript
const conn = await Connection.connect()

const users = await conn.query`SELECT * FROM users`
await conn.close()
```

If the socket drops, in-flight queries reject with `ErrSocketFailed`, new ones with `ErrConnectionClosed`, and the object stays dead. Open a new connection instead. Everything the old session owned (statement cache, open transactions, `LISTEN` subscriptions, `SET`, temp tables, advisory locks) is gone with it.

Reconnect policy lives in the wrappers: `Pool` throws dead connections away and opens fresh ones lazily, `Listener` reconnects and resubscribes.

`close()` stops accepting queries, lets the ones already sent finish, then closes the socket. If a query hangs on the server, `close()` waits for it.

### Events

```typescript
conn.on('error', err => metrics.inc('pg_errors'))
conn.on('notice', notice => logger.warn(notice))
conn.on('close', () => metrics.inc('pg_closed'))
```

| Event | Fires |
|---|---|
| `error` | on SQL errors from the server (syntax, constraint, `57014` timeout, ...); the connection stays alive |
| `fatal` | when the connection dies — unexpected socket drop (`ErrSocketFailed`), write after close (`ErrConnectionClosed`); the connection is unusable afterward |
| `notice` | on server notices |
| `query` | after each query completes |
| `notify` | on `NOTIFY`, with `(channel, payload)` |
| `close` | once, when the connection ends for any reason |

`conn.off(event, handler)` removes a handler. Handlers are dropped when the connection closes. `log` (`'none' | 'error' | 'notice' | 'query' | 'fatal'`) controls the built-in logger independently of them; set it to `'none'` if you only want your own handling.

To put the same handlers on every connection of a pool, pass `defaultHandlers`:

```typescript
const pool = new Pool({
  ...config,
  log: 'none',
  defaultHandlers: {
    error: err => metrics.inc('pg_query_errors'),
    fatal: err => metrics.inc('pg_connection_errors'),
    close: () => metrics.inc('pg_closed'),
  },
})
```

---

### Timeouts

Two independent timeouts, both optional:

- **`statementTimeout`** — server-side. Sent to PostgreSQL as `statement_timeout`, so the server itself cancels queries that run longer than this and the connection stays alive (`57014 query_canceled`). Default: `30s`.
- **`responseTimeout`** — client-side watchdog. If the server sends nothing for this long after the driver last wrote to the socket, the socket is destroyed and everything in flight rejects with `ErrSocketFailed`. Default: `0` (off) — turn it on if you want the driver to give up on a hung server instead of waiting forever.

```typescript
const pool = new Pool({
  statementTimeout: 5_000,   // server cancels after 5s, connection survives
  responseTimeout: 30_000,   // kill the socket if the server goes silent for 30s
})
```

*statementTimeout* covers “this query is taking too long”; *responseTimeout* covers “the server is gone and will never answer”. They don’t overlap, and you usually want both.

---

## Extra bits

### Transactions and nested calls

Transactions in Pgtx are dead simple. 

If your atomic Use Cases call each other, Pgtx handles it automatically under the hood via a recursive transaction counter. 

```typescript
// Use Case 1: Transfer money
await pool.begin(async tx => {
  await tx.execute`UPDATE accounts SET balance = balance - 100 WHERE id = 1`
  
  // Just pass the same db instance into another independent Use Case:
  await createAuditLog(tx, { action: 'transfer' }) 
})

// Use Case 2: Audit logging (can run standalone or inside another transaction)
async function createAuditLog(tx: Connection, data: any) {
  // Pgtx detects that a transaction is already in progress, 
  // transparently drops a SAVEPOINT, and handles isolated rollbacks if this block fails.
  await tx.begin(async nestTx => {
    await nestTx.execute`INSERT INTO audit_logs ${sql.insert(data)}`
  })
}
```

If a block throws an error, Pgtx automatically issues a `ROLLBACK` (or `ROLLBACK TO SAVEPOINT` if nested) and rejects the Future. If it succeeds, it handles `COMMIT` / `RELEASE`. You just write your SQL and focus on your business invariants.

---

### Streaming that doesn't buffer

`pool.stream()` pipes rows straight from the socket into a `ReadableStream`, no intermediate array, no GC spike from holding a million-row export in memory.

```typescript
for await (const log of pool.stream<Log>`SELECT * FROM application_logs WHERE level = ${'error'}`) {
  console.log(log.timestamp, log.data)
}
```

---

### LISTEN / NOTIFY

Sending is just a query:

```typescript
await pool.execute`SELECT pg_notify(${'user_events'}, ${JSON.stringify({ id: 42 })})`
```

Receiving goes through `Listener`, a small wrapper that keeps one connection alive: when it dies, it opens a new one with backoff and re-issues `LISTEN` for every channel.

```typescript
import { Listener } from "@m2k-5f/pgtx"

const listener = new Listener()

const onEvent = (payload: string) => console.log('got:', payload)

await listener.listen('user_events', onEvent)   // several handlers per channel are fine

await listener.unlisten('user_events', onEvent) // just this handler; UNLISTEN once none are left
await listener.unlisten('user_events')          // or drop the channel entirely
await listener.close()
```

Notifications sent while the connection is down are lost; that's how PostgreSQL works. If you can't afford gaps, keep the source of truth in a table and treat `NOTIFY` as a hint to go look.

Don't use `Pool` for `LISTEN`: a subscription lives on one specific connection, and pooled connections are shared and replaced when they die.

---

### Building queries without string-gluing

```typescript
// bulk insert — columns inferred from the object
await pool.execute`INSERT INTO users ${sql.insert(...users)}`

// dynamic SET clause
await pool.execute`UPDATE users SET ${sql.update({ status: 'active', last_login: new Date() })} WHERE id = ${userId}`
```

Rule of thumb: `execute` when you don't need rows back, `query` when you do — same rule as the raw driver, `sql.*` doesn't change it.

```typescript
// composable fragments
const filter = sql.fragment`status = ${'active'} AND age > ${21}`
await pool.query`SELECT * FROM users WHERE ${filter}`

// clean WHERE from an object, undefined keys just drop out
await pool.query`SELECT * FROM users WHERE ${sql.where({ role: 'admin', age: undefined, active: true })}`

// conditional fragments
await pool.query`SELECT * FROM posts ${search ? sql.fragment`WHERE title ILIKE ${search}` : sql.empty}`
```

`undefined` means `DEFAULT` in an insert, means "skip this field" in an update, and throws if you try to hand it to `VALUES` or an array — it's meant to be a decision point, not a silent `NULL`.

#### Not doing this

```typescript
// don't
await pool.query(`SELECT * FROM users WHERE name = '${userInput}'`)

// do
await pool.query`SELECT * FROM users WHERE name = ${userInput}`
await pool.query`SELECT * FROM ${sql.ident(tableName)}`
```

Everything that goes through a tagged template is bound as `$1, $2, ...`. There's no code path where a template value becomes raw SQL text — if you need a dynamic identifier or literal, `sql.ident`/`sql.literal` exist precisely so you're never tempted to interpolate by hand.


## API reference

Every method, every config field, every error code, every `sql.*` helper — in [API.md](./API.md).


## What this isn't

Not an ORM. No migrations, no model layer, no query builder that hides SQL from you. You write SQL, Pgtx gets it to Postgres as fast as it can and gets the rows back to you with as little overhead as possible. If you want an ORM on top, Pgtx is a fine thing to put underneath one.

## License

MIT © [M2K-5F](https://github.com/M2K-5F)

---

**Made with ❤️ and a bit of insanity**

*Manufactured under license by the **Blazing Corporation**. Side effects may include throughput.*
