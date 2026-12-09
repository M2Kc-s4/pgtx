# Pgtx API Reference

Complete reference for `Pool`, `Connection`, `sql`, config, and errors.
For the “why” — pipelining, type support, benchmarks — see [README.md](./README.md).
For type mappings — see [DATATYPES.md](./DATATYPES.md).

---

## `Pool`

```typescript
new Pool(config?: PoolPartialConfig)
```

Connection pool and the main entry point. All methods are safe to call concurrently.

### `pool.query<T>(templates, ...params)`

Runs a query, binding template values as `$1, $2, ...`. Returns `Future<T[], PostgresError>`.

```typescript
const users = await pool.query<User>`SELECT * FROM users WHERE id = ${1}`
```

### `pool.execute(templates, ...params)`

Like `query`, but for statements that don't return rows (`INSERT`/`UPDATE`/`DDL`/...). Returns `Future<void, PostgresError>`.

For `INSERT ... RETURNING`, use `query` or `raw` — `execute` skips data rows.

### `pool.raw<T>(text, args?)`

Runs a raw SQL string with `$1, $2, ...` placeholders and returns rows. **The text is used as-is** — no template compilation, no validation. Parameters in `args` are still bound, so passing them separately is safe; concatenating user input into `text` is SQL injection. Prefer `query`.

```typescript
const users = await pool.raw<User>('SELECT * FROM users WHERE id = $1', [1])
```

### `pool.file<T>(path, args?)`

Reads a SQL file synchronously and runs it via `raw`. Same caveats as `raw`. If you call this often, read the file once into a constant and pass it to `raw`.

```typescript
const users = await pool.file<User>('./sql/users-by-id.sql', [1])
```

Rejects with `ErrFileReadFailed` if the file can't be read.

### `pool.stream<T>(templates, ...params)`

Returns `ReadableStream<T>`. Rows are piped straight from the socket — no intermediate array, no buffering.

```typescript
for await (const log of pool.stream<Log>`SELECT * FROM logs`) { ... }
```

### `pool.begin<T>(txCallback)`

Runs `txCallback` inside `BEGIN`/`COMMIT`, rolling back on error. Nested calls use `SAVEPOINT`. The connection is released afterward, even on error.

```typescript
await pool.begin(async tx => {
  await tx.query`UPDATE accounts SET balance = balance - 10 WHERE id = 1`
})
```

### `pool.acquire()` / `pool.release(conn)` / `pool.withAcquire(fn)`

Manual connection management. Prefer `query`/`begin`/`stream` — they release automatically. `withAcquire` runs `fn(conn)` and releases in `finally`.

### `pool.close()`

Closes idle connections and rejects pending `acquire()` calls. Not usable afterward. May reject if a connection fails to close cleanly.

### Getters

| Getter | Returns |
|---|---|
| `pool.size` | number of idle connections |
| `pool.total` | total connections (idle + in use) |
| `pool.isOpened` | `true` while the pool accepts work |
| `pool.isClosed` | `!isOpened` |

---

## `Connection`

```typescript
Connection.connect(config?: ConnectionPartialConfig): Future<Connection, PostgresError>
```

A single PostgreSQL session over one socket. Deliberately dumb: single-use, never reconnects. If the socket drops, in-flight queries reject with `ErrSocketFailed`, new ones with `ErrConnectionClosed`, and the object stays dead. Use `Pool` or `Listener` for reconnects.

```typescript
const conn = await Connection.connect()
const users = await conn.query`SELECT * FROM users`
await conn.close()
```

### Query methods

`conn.query`, `conn.execute`, `conn.raw`, `conn.file`, `conn.stream`, `conn.begin` — same signatures and semantics as on `Pool`, but on a single connection.

### `conn.on(event, handler)` / `conn.off(event, handler)`

| Event | Fires |
|---|---|
| `error` | on SQL errors from the server (syntax, constraint, `57014` timeout, ...); the connection stays alive |
| `fatal` | when the connection dies — unexpected socket drop (`ErrSocketFailed`), write after close (`ErrConnectionClosed`); the connection is unusable afterward |
| `notice` | on server notices |
| `query` | after each query completes, with `(text, args)` |
| `notify` | on `NOTIFY`, with `(channel, payload)` |
| `close` | once, when the connection ends for any reason |

Handlers are dropped when the connection closes. `log` (`'none' | 'fatal' | 'error' | 'notice' | 'query'`) controls the built-in logger independently of them.

### `conn.close()`

Stops accepting queries, lets the ones already sent finish, then closes the socket. If a query hangs on the server, `close()` waits for it. Not usable afterward.

### Getters

| Getter | Returns |
|---|---|
| `conn.isOpened` | `true` while alive and not closing |
| `conn.isClosed` | `true` if the socket is closed or closing |

---

## `Listener`

```typescript
new Listener(config?: ConnectionPartialConfig)
```

A long-lived connection dedicated to `LISTEN`/`NOTIFY`. Keeps one connection alive; when it dies, reconnects with exponential backoff and re-issues `LISTEN` for every subscribed channel. Multiple handlers per channel are fine.

Don't use `Pool` for `LISTEN`: a subscription lives on one specific connection, and pooled connections are shared and replaced when they die. `Listener` is the wrapper that owns that one connection.

```typescript
import { Listener } from "@m2k-5f/pgtx"

const listener = new Listener()
const onEvent = (payload: string) => console.log('got:', payload)

await listener.listen('user_events', onEvent)
await listener.unlisten('user_events', onEvent)
await listener.close()
```

### `listener.listen(channel, handler)`

Subscribes `handler` to `channel`, connecting first if needed. Returns `Future<void, PostgresError>`. Several handlers per channel are supported; each gets every notification.

If the connection is down at the moment, `listen` waits for the reconnect (or triggers one). If `listen` fails, `handler` is removed and the channel is cleaned up if no other handlers are left.

### `listener.unlisten(channel, handler?)`

Removes `handler` from `channel`. If `handler` is omitted, removes **all** handlers for the channel. When no handlers are left, sends `UNLISTEN` so the server stops sending notifications for that channel. Returns `Future<void, PostgresError>` (resolves immediately if the channel isn't subscribed).

### `listener.close()`

Stops reconnecting and closes the connection. Not usable afterward. Pending `listen` calls that haven't completed reject with `ErrConnectionClosed`.

### Getters

| Getter | Returns |
|---|---|
| `listener.isOpened` | `true` while the listener accepts subscriptions |
| `listener.isClosed` | `!isOpened` |

### Reconnect behaviour

If the connection drops, `Listener` reconnects with exponential backoff (1s, 2s, 4s, ..., capped at 30s) and re-issues `LISTEN` for every channel that still has handlers. Notifications sent while the connection is down are lost — that's how PostgreSQL works. If you can't afford gaps, keep the source of truth in a table and treat `NOTIFY` as a hint to go look.

---

## `sql`

Type-safe helpers for building dynamic queries. All fragments compose recursively; `$N` numbering is handled automatically.

### `sql.insert(...objects)`

Creates a `VALUES` clause for `INSERT`. Columns are inferred from the first object.

```typescript
sql.insert({ name: 'Ivan', age: 25 })
// (name, age) VALUES ($1, $2)

sql.insert({ id: 1 }, { id: 2 })
// (id) VALUES ($1), ($2)
```

`undefined` means `DEFAULT`.

### `sql.update(object)`

Generates a `SET` clause from an object.

```typescript
sql.update({ status: 'active', updated_at: new Date() })
// status = $1, updated_at = $2
```

`undefined` means "skip this field".

### `sql.where(object)`

Generates a condition list joined by `AND`.

```typescript
sql.where({ active: true, role: 'admin' })
// active = $1 AND role = $2
```

`undefined` keys drop out.

### `sql.excluded(columns)`

Generates assignments for `ON CONFLICT DO UPDATE` using the `EXCLUDED` table.

```typescript
sql`INSERT INTO users ${sql.insert(data)} ON CONFLICT (id) DO UPDATE SET ${sql.excluded(['name', 'email'])}`
// name = EXCLUDED.name, email = EXCLUDED.email
```

### `sql.fragment\`...\``

Creates a reusable, recursive SQL fragment. Fragments can be nested; argument numbering is handled automatically.

```typescript
const filter = sql.fragment`age > ${18}`
sql`SELECT * FROM users WHERE ${filter} AND status = ${'active'}`
// SELECT * FROM users WHERE age > $1 AND status = $2
```

### `sql.array(values, separator?)`

Formats an array for dynamic lists — `IN` clauses, column lists, joined conditions. Default separator is `, `. Supports fragments and identifiers inside.

```typescript
sql`WHERE id IN (${sql.array([1, 2])})`
// WHERE id IN ($1, $2)

const conds = [sql.fragment`a = 1`, sql.fragment`b = ${2}`]
sql`WHERE ${sql.array(conds, ' AND ')}`
// WHERE a = 1 AND b = $1

sql`SELECT ${sql.array([sql.ident('id'), sql.ident('name')])}`
// SELECT "id", "name"
```

### `sql.ident(name)`

Escapes a SQL identifier (table or column) with double quotes.

```typescript
sql.ident('users')        // "users"
sql.ident('table.column') // "table.column"
```

### `sql.literal(text)`

Injects a raw, unescaped SQL string. **Use with caution** — this bypasses binding and is a direct path to SQL injection if `text` contains user input.

```typescript
sql.literal('DESC') // DESC
```

### `sql.empty`

A safe empty fragment. Useful for optional conditions.

```typescript
const filters = []
sql`SELECT * FROM users ${filters.length ? sql.fragment`WHERE ...` : sql.empty}`
// SELECT * FROM users
```

---

## Config

All fields are optional. Explicit config wins over `PG*` env vars, env wins over defaults. See [`.env.example`](./.env.example) for the full list.

### `ConnectionPartialConfig` / `ConnectionConfig`

| Field | Type | Default | Env |
|---|---|---|---|
| `user` | `string` | `postgres` | `PGUSER` |
| `password` | `string` | — | `PGPASSWORD` |
| `host` | `string` | `localhost` | `PGHOST` |
| `port` | `number` | `5432` | `PGPORT` |
| `database` | `string` | = `user` | `PGDATABASE` |
| `ssl` | `'disable' \| 'prefer' \| 'require'` | `prefer` (or `require` when `caPath` is set) | `PGSSLMODE` |
| `caPath` | `string` | — | `PGSSLROOTCERT` |
| `statementTimeout` | `number` (ms) | `30000` | `PGSTATEMENTTIMEOUT` |
| `responseTimeout` | `number` (ms) | `0` (off) | `PGRESPONSETIMEOUT` |
| `asBigint` | `boolean` | `false` | `PGASBIGINT` |
| `log` | `'none' \| 'fatal' \| 'error' \| 'notice' \| 'query'` | `error` | `PGLOGLEVEL` |

### `PoolPartialConfig` / `PoolConfig`

Everything from `ConnectionConfig`, plus:

| Field | Type | Default | Env |
|---|---|---|---|
| `max` | `number` (≥ 1) | `10` | `PGPOOLMAX` |
| `defaultHandlers` | `Partial<Handlers>` | — | — |

`defaultHandlers` are attached to every connection the pool creates. See `conn.on` for the list of events.

---

## Errors

Every error the driver produces is a `PostgresError` (extends `Error`).

### Fields

| Field | Type | Description |
|---|---|---|
| `message` | `string` | Human-readable message |
| `code` | `string` | PostgreSQL SQLSTATE, or a driver-specific code (`connection_closed`, `pool_closed`, `file_read_failed`, ...) |
| `detail` | `string` | Server-provided detail |
| `severity` | `string` | `ERROR`, `FATAL`, `PANIC` |
| `where` | `string` | Server-provided context |
| `hint` | `string` | Server-provided hint |
| `position` | `string` | Position in the query text |
| `dataType` | `string` | PostgreSQL type name, when relevant |
| `constraint` | `string` | Constraint name, when relevant |


### Driver-specific errors

| Constant | Code | When |
|---|---|---|
| `ErrConnectionClosed` | `connection_closed` | query on a closed connection |
| `ErrSocketFailed` | — | socket dropped mid-query |
| `ErrPoolClosed` | `pool_closed` | pool used after `close()` |
| `ErrFileReadFailed` | `file_read_failed` | `raw`/`file` couldn't read the file |
| `ErrQueryTimeout` | `57014` | server-side `statement_timeout` |
| `ErrPasswordRequired` | — | auth method requires a password |
| `ErrSSLDenied` | — | `ssl: 'require'` but server said no |
| `ErrUntrustedCertificate` | — | TLS verification failed |
| `ErrCertificateFileNotFound` | — | `caPath` points to a missing file |
| `ErrNonceMismatch` | — | SASL nonce mismatch (protocol violation) |
| `ErrSocketFailedDuringAuth` | — | socket dropped during auth |
| `ErrDatabaseNotFound` | — | TCP connect failed |
