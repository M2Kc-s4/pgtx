import { Pool } from "../src"
import postgres from "postgres"

const DB = {
    host: process.env.PGHOST!,
    port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER!,
    password: process.env.PGPASSWORD!,
    database: process.env.PGDATABASE!,
    max: Number(process.env.PGPOOLMAX ?? 20),
}

const pgtx = new Pool(DB)
const pg = postgres(DB)
const bunSql = new Bun.SQL(DB)

const SQL = {
    simple:   "SELECT 1 AS res",
    users10:  "SELECT id, name, balance FROM bench_users ORDER BY id LIMIT 10",
    users100: "SELECT id, name, balance FROM bench_users ORDER BY id LIMIT 100",
} as const

type QueryName = keyof typeof SQL

async function runPgtx(q: QueryName) {
    return pgtx.raw(SQL[q])
}
async function runPostgresJs(q: QueryName) {
    return pg.unsafe(SQL[q])
}
async function runBunSql(q: QueryName) {
    return bunSql.unsafe(SQL[q])
}


function json(data: unknown, status = 200) {
    return Response.json(data, { status })
}

const server = Bun.serve({
    port: 3000,

    routes: {
        "/": () => new Response("ok"),

        "/pgtx/simple":    async () => json(await runPgtx("simple")),
        "/pgtx/users10":   async () => json(await runPgtx("users10")),
        "/pgtx/users100":  async () => json(await runPgtx("users100")),

        "/postgresjs/simple":   async () => json(await runPostgresJs("simple")),
        "/postgresjs/users10":  async () => json(await runPostgresJs("users10")),
        "/postgresjs/users100": async () => json(await runPostgresJs("users100")),

        "/bunsql/simple":   async () => json(await runBunSql("simple")),
        "/bunsql/users10":  async () => json(await runBunSql("users10")),
        "/bunsql/users100": async () => json(await runBunSql("users100")),
    },

    error(err) {
        return json({ error: err?.message ?? String(err) }, 500)
    },
})

console.log(`bench server on http://localhost:${server.port}`)

process.on("SIGINT", async () => {
    await pgtx.close()
    await pg.end()
    await bunSql.close()
    server.stop()
    process.exit(0)
})