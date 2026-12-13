import { afterAll, describe, it } from "bun:test"
import assert, { rejects } from "assert"
import { Pool } from "../src"
import { ErrSocketFailed } from "../src/error"

describe("Timeout behavior", () => {

    // ---------------------------------------------------------------------
    // statementTimeout — server-side, PostgreSQL cancels the query,
    // connection stays alive.
    // ---------------------------------------------------------------------

    describe("statementTimeout", () => {
        describe("per-connection value", () => {
            const pool = new Pool({ statementTimeout: 5000, max: 1 })

            afterAll(async () => {
                await pool.close()
            })

            it("should send statement_timeout to the server via startup options", async () => {
                const rows = await pool.query<{ statement_timeout: string }>`SHOW statement_timeout`

                assert.strictEqual(rows[0].statement_timeout, "5s")
            })
        })

        describe("query cancellation", () => {
            const pool = new Pool({ statementTimeout: 200, max: 1 })

            afterAll(async () => {
                await pool.close()
            })

            it("should cancel a query that runs longer than statementTimeout", async () => {
                await rejects(
                    async () => await pool.query`SELECT pg_sleep(1)`,
                    (err: any) => err.code === "57014"
                )
            })

            it("should keep the connection alive after a cancelled query", async () => {
                const rows = await pool.query<{ value: number }>`SELECT 1 as value`

                assert.strictEqual(rows[0].value, 1)
            })

            it("should not cancel a query that finishes within statementTimeout", async () => {
                const rows = await pool.query<{ value: number }>`SELECT pg_sleep(0.05), 2 as value`

                assert.strictEqual(rows[0].value, 2)
            })

            it("should let a transaction roll back cleanly on timeout", async () => {
                await rejects(
                    async () => await pool.begin(async tx => {
                        await tx.query`SELECT pg_sleep(1)`
                    }),
                    (err: any) => err.code === "57014"
                )

                const rows = await pool.query<{ value: number }>`SELECT 3 as value`
                assert.strictEqual(rows[0].value, 3)
            })
        })
    })


    describe("responseTimeout", () => {

        it("should be off by default", async () => {
            const pool = new Pool({ statementTimeout: 0, max: 1 })

            try {
                const rows = await pool.query<{ value: number }>`SELECT pg_sleep(0.2), 1 as value`

                assert.strictEqual(rows[0].value, 1)
                assert.strictEqual(pool.total, 1)
            } finally {
                await pool.close()
            }
        })

        it("should kill the socket when the server is silent past responseTimeout", async () => {
            const pool = new Pool({
                statementTimeout: 0,
                responseTimeout: 200,
                max: 1,
            })

            try {
                const conn = await pool.acquire()

                await rejects(
                    async () => await conn.query`SELECT pg_sleep(1)`,
                    ErrSocketFailed()
                )

                assert.ok(conn.isClosed)

                pool.release(conn)
            } finally {
                await pool.close()
            }
        })

        it("should not fire on fast queries", async () => {
            const pool = new Pool({
                statementTimeout: 0,
                responseTimeout: 1000,
                max: 1,
            })

            try {
                const rows = await pool.query<{ value: number }>`SELECT 1 as value`

                assert.strictEqual(rows[0].value, 1)
                assert.strictEqual(pool.total, 1)
            } finally {
                await pool.close()
            }
        })


        it("should kill the socket once for a pipelined batch, not once per query", async () => {
            const pool = new Pool({
                statementTimeout: 0,
                responseTimeout: 200,
                max: 1,
            })

            try {
                const conn = await pool.acquire()

                const a = conn.query`SELECT pg_sleep(1)`
                const b = conn.query`SELECT pg_sleep(1)`

                const results = await Promise.allSettled([a, b])

                for (const r of results) {
                    assert.strictEqual(r.status, "rejected")
                    assert.deepEqual((r as PromiseRejectedResult).reason, ErrSocketFailed())
                }

                assert.ok(conn.isClosed)

                pool.release(conn)
            } finally {
                await pool.close()
            }
        })

        it("should not accumulate across sequential successful queries", async () => {
            const pool = new Pool({
                statementTimeout: 0,
                responseTimeout: 200,
                max: 1,
            })

            try {
                for (let i = 0; i < 10; i++) {
                    const rows = await pool.query<{ value: number }>`SELECT ${i}::int as value`
                    assert.strictEqual(rows[0].value, i)

                    await new Promise(r => setTimeout(r, 50))
                }

                assert.strictEqual(pool.total, 1)
            } finally {
                await pool.close()
            }
        })

        it("should reset the watchdog on server-side progress, not just on client-side writes", async () => {
            const pool = new Pool({ statementTimeout: 0, responseTimeout: 300, max: 1 })

            try {
                await pool.execute`SELECT pg_sleep(0.2)`
                await pool.execute`SELECT pg_sleep(0.2)`
                await pool.execute`SELECT pg_sleep(0.2)`
            } finally {
                await pool.close()
            }
        })

        it("should reject queued queries with ErrSocketFailed after the watchdog fires", async () => {
            const pool = new Pool({
                statementTimeout: 0,
                responseTimeout: 200,
                max: 1,
            })

            try {
                const conn = await pool.acquire()

                const first = conn.query`SELECT pg_sleep(1)`
                const second = conn.query`SELECT 2 as value`

                const results = await Promise.allSettled([first, second])

                for (const r of results) {
                    assert.strictEqual(r.status, "rejected")
                    assert.deepEqual((r as PromiseRejectedResult).reason, ErrSocketFailed())
                }

                pool.release(conn)
            } finally {
                await pool.close()
            }
        })
    })


    describe("statementTimeout + responseTimeout", () => {

        it("server-side timeout wins when the server is alive but the query is long", async () => {
            const pool = new Pool({
                statementTimeout: 200,
                responseTimeout: 5000,
                max: 1,
            })

            try {
                await rejects(
                    async () => await pool.query`SELECT pg_sleep(1)`,
                    (err: any) => err.code === "57014"
                )

                // connection must still be usable — the watchdog never fired
                const rows = await pool.query<{ value: number }>`SELECT 1 as value`
                assert.strictEqual(rows[0].value, 1)
            } finally {
                await pool.close()
            }
        })

        it("client-side watchdog wins when the server is silent", async () => {
            const pool = new Pool({
                statementTimeout: 5000,
                responseTimeout: 200,
                max: 1,
            })

            try {
                const conn = await pool.acquire()

                await rejects(
                    async () => await conn.query`SELECT pg_sleep(1)`,
                    ErrSocketFailed()
                )

                assert.ok(conn.isClosed)

                pool.release(conn)
            } finally {
                await pool.close()
            }
        })
    })
})