import { logError, logFatal, logNotice, logQuery, safe } from "./utils"
import { Connector } from "./protocol/connector"
import { Queue } from "./queue"
import { CloseHandler, compileSqlTemplate, ConnectionConfig, ConnectionEvent, ConnectionPartialConfig, ErrConnectionClosed, ErrFileReadFailed, ErrorHandler, ErrSocketFailed, FatalHandler, Handlers, NoticeHandler, NotifyHandler, PostgresError, QueryHandler, sql } from "."
import { Err, Future, Ok, Resolvers } from 'fluent-future'
import { ReadableStreamDefaultController } from "stream/web"
import { authorizeSocket, createSocket, upgradeSocket } from "./protocol/authorization"
import { Socket } from "net"
import { CollectQuery, ExecuteQuery, ParseRequest, Query, Request, StreamQuery } from "./query"
import { Message, Row, Statement } from "./protocol/types"
import { MessageType } from "./protocol/constants"
import { resolveConnectionConfig } from "./config"
import { readFileSync } from "fs"

const logLevels = {
    none: {
        fatal: false,
        error: false,
        notice: false,
        query: false
    },
    fatal: {
        fatal: true,
        error: false,
        notice: false,
        query: false
    },
    error: {
        fatal: true,
        error: true,
        notice: false,
        query: false
    },
    notice: {
        fatal: true,
        error: true,
        notice: true,
        query: false
    },
    query: {
        fatal: true,
        error: true,
        notice: true,
        query: true
    },
} as const


/**
 * A single-use PostgreSQL connection over one socket. It never reconnects:
 * once the socket is gone the object is dead, so open a new one with
 * `Connection.connect()` (`Pool` and `Listener` do that for you).
 *
 * @example
 * const conn = await Connection.connect({ host: 'localhost', port: 5432, user: 'postgres', password: 'postgres', database: 'test' })
 * const users = await conn.query`SELECT * FROM users WHERE id = ${1}`
 * await conn.close()
 */
export class Connection {
    private readonly config: ConnectionConfig

    private _queue = new Queue<Request>()
    private _connector: Connector

    private _closing: Resolvers<Future<void, PostgresError>> | null = null

    private _parsed = new Map<string, Statement>()
    private _parsing = new Map<string, ParseRequest>()

    private _txLevel = 0

    private _handlers = {
        error: new Set<ErrorHandler>(),
        fatal: new Set<FatalHandler>(),
        notice: new Set<NoticeHandler>(),
        query: new Set<QueryHandler>(),
        notify: new Set<NotifyHandler>(),
        close: new Set<CloseHandler>(),
    } as const
    

    private _emitError(e: PostgresError) { 
        for (const h of this._handlers.error) safe(h, e) 
    }

    private _emitFatal(e: PostgresError) {
        for (const h of this._handlers.fatal) safe(h, e)
    }

    private _emitNotice(n: PostgresError) { 
        for (const h of this._handlers.notice) safe(h, n)
    }

    private _emitQuery(text: string, args: unknown[]) { 
        for (const h of this._handlers.query) safe(h, text, args)
    }

    private _emitNotify(channel: string, payload: string) {
        for (const h of this._handlers.notify) safe(h, channel, payload)
    }

    private _emitClose() {
        for (const h of this._handlers.close) safe(h)
    }


    /**
     * Subscribes to a connection event: `error`, `notice`, `query`, `notify` (channel, payload)
     * or `close` (fires once). Handlers are dropped when the connection closes.
     *
     * @example
     * conn.on('error', err => metrics.inc('pg_errors'))
     */
    on(name: 'error', cb: ErrorHandler): void
    on(name: 'notice', cb: NoticeHandler): void
    on(name: 'query', cb: QueryHandler): void
    on(name: 'notify', cb: NotifyHandler): void
    on(name: 'close', cb: CloseHandler): void
    on(name: 'fatal', cb: FatalHandler): void
    on<K extends ConnectionEvent>(name: K, cb: Handlers[K]): void {
        this._handlers[name].add(cb as any)
    }

    /** Removes a handler added with `on`. */
    off(name: 'error', cb: ErrorHandler): void
    off(name: 'notice', cb: NoticeHandler): void
    off(name: 'query', cb: QueryHandler): void
    off(name: 'notify', cb: NotifyHandler): void
    off(name: 'close', cb: CloseHandler): void
    off(name: 'fatal', cb: FatalHandler): void
    off<K extends ConnectionEvent>(name: K, cb: Handlers[K]): void {
        this._handlers[name].delete(cb as any)
    }


    /**
     * @internal Use `Connection.connect()`. `config` must
     * already be resolved — the constructor never reads from `process.env`.
     */
    private constructor(
        socket: Socket,
        config: ConnectionConfig,
    ) {       
        this.config = config

        const log = logLevels[this.config.log]

        if (log.error) this.on('error', logError)
        if (log.notice) this.on("notice", logNotice)
        if (log.query) this.on('query', logQuery)
        if (log.fatal) this.on("fatal", logFatal)

        this._connector = new Connector(
            socket, config,
            p => this._onData(p),
            () => this._onClose()
        )
    }


    /**
     * Opens a socket, upgrades it to TLS if needed, authorizes, and resolves with a ready connection.
     *
     * Every field is optional. Anything not passed here is taken from `PG*`
     * environment variables, falling back to defaults — see `.env.example` for
     * the full list.
     *
     * @example
     * const conn = await Connection.connect()                     // all from env
     * const conn = await Connection.connect({ port: 5433 })      // override one field
     */
    static connect(config?: ConnectionPartialConfig) {
        const c = resolveConnectionConfig(config)

        return createSocket(c)
            .andThen(s => upgradeSocket(s, c))
            .andThen(s => authorizeSocket(s, c))
            .andThen(s => Ok(new Connection(s, c)))
    }


    private _getStatement(text: string) {
        return this._parsed.get(text)
    }


    private _ensureParseRequest(text: string) {
        const exists = this._parsing.get(text)
        if (exists) return exists

        const request = new ParseRequest(text)

        if (this._connector.isClosed) {
            this._emitFatal(ErrConnectionClosed())
            request.error(ErrConnectionClosed())

            return request
        }

        this._connector.writeParse(request)

        this._queue.push(request)
        this._parsing.set(request.stmt.text, request)

        return request
    }


    private _submitQuery(query: Query<unknown>) {
        if (this._connector.isClosed) {
            this._emitFatal(ErrConnectionClosed())
            query.error(ErrConnectionClosed())
            return
        }

        const err = this._connector.writeQuery(query)
        if (err) {
            this._emitError(err)
            query.error(err)

            return
        }
        this._queue.push(query)
    }


    /**
     * Runs a raw SQL string with `$1, $2, ...` placeholders and returns rows.
     *
     * The text is used as-is — no template compilation, no validation. Parameters
     * in `args` are still bound, so passing them separately is safe; concatenating
     * user input into `text` is not, and that's SQL injection.
     *
     * Prefer `query` with a tagged template unless you genuinely need a raw string
     * (SQL from a file, generated SQL, etc).
     *
     * @example
     * const users = await conn.raw<User>('SELECT * FROM users WHERE id = $1', [1])
     */
    raw<T extends Row>(text: string, args: unknown[] = []) {
        const stmt = this._getStatement(text)

        if (stmt) {
            const query = new CollectQuery<T>(stmt, args)

            this._submitQuery(query)

            return query.resolvers.future
        }

        const pending = this._ensureParseRequest(text)

        return pending.resolvers.future.andThen(stmt => {
            const query = new CollectQuery<T>(stmt, args)

            this._submitQuery(query)
            
            return query.resolvers.future
        })
    }

    
    /**
     * Reads a SQL file and runs it as a raw query with `$1, $2, ...` placeholders.
     *
     * The file contents are used as-is — same caveats as {@link raw}. The file is
     * read synchronously; if you call this often, read the file once into a
     * constant and pass it to {@link raw} instead.
     *
     * @example
     * const users = await conn.file<User>('./sql/users-by-id.sql', [1])
     */
    file<T extends Row>(path: string, args: unknown[] = []) {
        let text: string
        try {
            text = readFileSync(path, "utf8")
        } catch {
            return Future.reject(ErrFileReadFailed())
        }

        return this.raw<T>(text, args)
    }


    /**
     * Runs a query, binding template values as `$1, $2, ...`.
     * Parameterized queries are cached as prepared statements.
     *
     * @example
     * const users = await conn.query<User>`SELECT * FROM users WHERE id = ${1}`
     */
    query<T extends Row>(templates: TemplateStringsArray, ...params: any[]) {
        const { text, args } = compileSqlTemplate(templates, params)

        return this.raw<T>(text, args)
    }
    

    /**
     * Like {@link query}, but for statements that don't return rows (INSERT/UPDATE/DDL/etc).
     *
     * @example
     * await conn.execute`UPDATE users SET name = ${name} WHERE id = ${id}`
     */
    execute(templates: TemplateStringsArray, ...params: any[]) {
        const {text, args} = compileSqlTemplate(templates, params)

        const stmt = this._getStatement(text)

        if (stmt) {
            const query = new ExecuteQuery(stmt, args)

            this._submitQuery(query)

            return query.resolvers.future
        }

        const pending = this._ensureParseRequest(text)
        
        return pending.resolvers.future.andThen(stmt => {
            const query = new ExecuteQuery(stmt, args)

            this._submitQuery(query)

            return query.resolvers.future
        })
    }


    /**
     * Streams query results as a `ReadableStream`, without buffering rows in memory.
     * Ideal for large result sets or piping straight into an HTTP response.
     *
     * @example
     * for await (const row of conn.stream<User>`SELECT * FROM orders`) { ... }
     */
    stream<T extends Row>(templates: TemplateStringsArray, ...params: any[]) {
        let controller!: ReadableStreamDefaultController<T>

        const stream = new ReadableStream<T>({start: c => {controller = c}})

        this._executeStream(templates, params, controller)

        return stream
    }


    /** @internal Used by `Pool.stream` to run a stream on an already created controller. */
    private _executeStream<T extends Row>(templates: TemplateStringsArray, params: any[], controller: ReadableStreamDefaultController<T>) {
        const {text, args} = compileSqlTemplate(templates, params)
        
        const stmt = this._getStatement(text)

        if (stmt) {
            const query = new StreamQuery<T>(stmt, args, controller)

            this._submitQuery(query)

            return 
        }

        const pending = this._ensureParseRequest(text)

        void pending.resolvers.future
            .tap(stmt => {
                const query = new StreamQuery<T>(stmt, args, controller)

                this._submitQuery(query)
            })
            .tapErr(err => controller.error(err))
            .recover()
    }


    /**
     * Runs `txCallback` inside `BEGIN`/`COMMIT`, rolling back on error.
     *
     * @example
     * await conn.begin(async tx => {
     *   await tx.query`UPDATE accounts SET balance = balance - 10 WHERE id = 1`
     * })
     */
    begin<T>(txCallback: (db: Connection) => Promise<T>) {
        const currentLevel = this._txLevel

        const cmd = currentLevel
            ? this.execute`savepoint ${sql.ident(`sp_${currentLevel}`)}`
            : this.execute`begin` 

        return cmd
            .andThen(() => {
                this._txLevel++

                return Future.of(() => txCallback(this))
                    .andThen((result) => {                        
                        return currentLevel
                            ? this.execute`release savepoint ${sql.ident(`sp_${currentLevel}`)}`.map(() => result)
                            : this.execute`commit`.map(() => result)
                    })
                    .orElse(err => {                        
                        const rollbackCmd = currentLevel
                            ? this.execute`rollback to savepoint ${sql.ident(`sp_${currentLevel}`)}`
                            : this.execute`rollback`
                        
                        return rollbackCmd.andThen(() => Future.reject(err))
                    })
                    .finally(() => this._txLevel = currentLevel)
            })
    }


    private _onParameterDescription(msg: Message) {
        const query = this._queue.current as ParseRequest

        query.stmt.parameters = msg.reader.readParameterDescription()
    }


    private _onRowDescription(msg: Message) {
        const query = this._queue.current as ParseRequest

        query.stmt.columns = msg.reader.readRowDescription()

        this._parsing.delete(query.stmt.text)
        this._parsed.set(query.stmt.text, query.stmt)

        query.complete()
    }


    private _onNoData(msg: Message) {
        const query = this._queue.current as ParseRequest

        this._parsing.delete(query.stmt.text)
        this._parsed.set(query.stmt.text, query.stmt)

        query.complete()
    }


    private _onDataRow(msg: Message) {
        const query = this._queue.current as Query<unknown>

        if (query instanceof ExecuteQuery) {
            msg.reader.skipBytes(msg.length)
            return
        }

        query.push(msg.reader.readDataRow(query.stmt, this.config.asBigint))
    }


    private _onCommandComplete(msg: Message) {
        msg.reader.skipBytes(msg.length)

        const query = this._queue.current as Query<unknown>

        query.complete()
        this._emitQuery(query.stmt.text, query.args)
    }


    private _onEmptyQueryResponse(msg: Message) {
        msg.reader.skipBytes(msg.length)

        this._queue.current.complete()
    }


    private _onErrorResponse(msg: Message) {
        const error = msg.reader.readErrorResponse()

        this._emitError(error)

        const query = this._queue.current
        if (!query) return

        if (query instanceof ParseRequest) this._parsing.delete(query.stmt.text)

        query.error(error)
    }


    private _onReadyForQuery(msg: Message) {
        msg.reader.skipBytes(msg.length)
        this._queue.next()

        if (this._closing) this._tryCloseConnector()
    }


    private _onNotice(msg: Message) {
        this._emitNotice(msg.reader.readErrorResponse())
    }


    private _onNotificationResponse(msg: Message) {
        const { name, payload } = msg.reader.readNotificationResponse()

        this._emitNotify(name, payload)
    }


    private readonly _packetHandlers = new Map<MessageType, (msg: Message) => void>([
        [MessageType.ParameterDescription, this._onParameterDescription],
        [MessageType.RowDescription,       this._onRowDescription],
        [MessageType.NoData,               this._onNoData],
        [MessageType.DataRow,              this._onDataRow],
        [MessageType.CommandComplete,      this._onCommandComplete],
        [MessageType.EmptyQueryResponse,   this._onEmptyQueryResponse],
        [MessageType.ErrorResponse,        this._onErrorResponse],
        [MessageType.ReadyForQuery,        this._onReadyForQuery],
        [MessageType.Notice,               this._onNotice],
        [MessageType.NotificationResponse, this._onNotificationResponse],
    ])


    private _onData(msg: Message) {
        const handler = this._packetHandlers.get(msg.type)

        if (handler) {
            handler.call(this, msg)
        } else {
            msg.reader.skipBytes(msg.length)
        }
    }


    private _onClose() {
        while (this._queue.hasMore) this._queue.shift.error(ErrSocketFailed())

        if (!this._closing) this._emitFatal(ErrSocketFailed())

        this._parsed.clear(); this._parsing.clear()

        this._closing?.resolve()

        this._emitClose()
        
        for (const set of Object.values(this._handlers)) set.clear()
    }


    /** Whether the connection is alive and usable. */
    get isOpened() {
        return !this._closing && !this._connector.isClosed
    }


    /** Whether the connection is closed or closing. */
    get isClosed() {
        return this._connector.isClosed || !!this._closing
    }


    private _tryCloseConnector() {
        if (this._queue.hasMore) return

        setTimeout(() => {
            if (!this._closing) return

            if (!this._queue.hasMore) {
                this._connector.close()
            }
        }, 0)
    }


    /**
     * Closes the connection, awaiting for all pending queries. Not usable afterward.
     */
    close() {
        if (this._connector.isClosed) return Future.resolve()

        if (this._closing) return this._closing.future

        const resolvers = Future.withResolvers<void, PostgresError>()
        this._closing = resolvers

        resolvers.future.finally(() => this._closing = null).recover()

        this._tryCloseConnector()

        return resolvers.future
    }
}
