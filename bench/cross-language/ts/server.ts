import { Pool } from "../../../src"

const pool = new Pool({
    host: process.env.PGHOST ?? "localhost",
    port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER ?? "postgres",
    password: process.env.PGPASSWORD ?? "postgres",
    database: process.env.PGDATABASE ?? "postgres",
    max: 20,
    ssl: "disable",
})

const SQL = {
    simple:   "SELECT $1::int AS res",
    users10:  "SELECT id, name, balance FROM bench_users WHERE id > $1 ORDER BY id LIMIT 10",
    users100: "SELECT id, name, balance FROM bench_users WHERE id > $1 ORDER BY id LIMIT 100",
} as const

type QueryName = keyof typeof SQL

await Promise.all(
    Array.from({ length: 20 }, () =>
        Promise.all((Object.keys(SQL) as QueryName[]).map(q => pool.raw(SQL[q], [0])))
    )
)

const server = Bun.serve({
    port: 3000,
    routes: {
        "/": () => new Response("ok"),
        "/pgtx/simple":   async () => Response.json(await pool.raw(SQL.simple, [0])),
        "/pgtx/users10":  async () => Response.json(await pool.raw(SQL.users10, [0])),
        "/pgtx/users100": async () => Response.json(await pool.raw(SQL.users100, [0])),
    },
    error(err) {
        console.error(err)
        return Response.json(
            { error: err?.message ?? String(err) },
            { status: 500 }
        )
    },
})

console.log(`pgtx bench server on http://localhost:${server.port}`)

process.on("SIGINT", async () => {
    await pool.close()
    server.stop()
    process.exit(0)
})