import { describe, it } from "bun:test"
import { ErrSocketFailed, Pool, PostgresError } from "../src"
import assert, { rejects } from "assert"

describe("Handlers test", async () => {
    it("should attach defaultHandlers.error to every pooled connection", async () => {
        const errors: unknown[] = []

        const pool = new Pool({
            max: 2,
            defaultHandlers: { error: e => { errors.push(e) } },
        })

        const a = await pool.acquire()
        const b = await pool.acquire()

        await rejects(async () => await a.query`SELECT * FROM table_that_does_not_exist_xyz`)
        await rejects(async () => await b.query`SELECT * FROM table_that_does_not_exist_xyz`)
        assert.strictEqual(errors.length, 2)

        pool.release(a)
        pool.release(b)
        await pool.close()
    })

    it("should call defaultHandlers.close once for each connection that drops", async () => {
        let closes = 0
        const pool = new Pool({ max: 2, defaultHandlers: { close: () => { closes++ } } })

        const a = await pool.acquire()
        const b = await pool.acquire()

        a['_connector'].close()
        b['_connector'].close()
        await new Promise(r => setTimeout(r, 100))

        assert.strictEqual(closes, 2)

        pool.release(a)
        pool.release(b)
        await pool.close()
    })

    it("should report an unexpected drop as ErrSocketFailed, but not a deliberate close", async () => {
        const errors: PostgresError[] = []
        const pool = new Pool({
            max: 2,
            defaultHandlers: { fatal: e => { errors.push(e) } },
        })

        const a = await pool.acquire()
        const b = await pool.acquire()
        pool.release(b)

        a['_connector'].close()
        await new Promise(r => setTimeout(r, 100))

        assert.strictEqual(errors.length, 1)
        assert.strictEqual(errors[0].message, ErrSocketFailed().message)

        pool.release(a)
        await pool.close()   // closes idle b on purpose

        assert.strictEqual(errors.length, 1)
    })
})