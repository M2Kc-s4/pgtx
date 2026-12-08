import { logError, logNotice, logQuery, safe } from "./utils"
import { Connector } from "./protocol/connector"
import { Queue } from "./queue"
import { CloseHandler, compileSqlTemplate, ConnectionConfig, ConnectionEvent, ConnectionPartialConfig, ErrorHandler, Handlers, NoticeHandler, NotifyHandler, QueryHandler, sql } from "."
import { Err, Future, Ok, Resolvers } from 'fluent-future'
import { ErrConnectionClosed, ErrSocketFailed, PostgresError } from "./error"
import { ReadableStreamDefaultController } from "stream/web"
import { authorizeSocket, createSocket, upgradeSocket } from "./protocol/authorization"
import { Socket } from "net"
import { CollectQuery, ExecuteQuery, ParseRequest, Query, Request, StreamQuery } from "./query"
import { Message, Row, Statement } from "./protocol/types"
import { MessageType } from "./protocol/constants"
import { resolveConnectionConfig } from "./config"

const logLevels = {
    none: {
        error: false,
        notice: false,
        query: false
    },
    error: {
        error: true,
        notice: false,
        query: false
    },
    notice: {
        error: true,
        notice: true,
        query: false
    },
    query: {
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
    private _parsing = new Map<string, Future<Statement, PostgresError>>()

    private _txLevel = 0

    private _handlers = {
        error: new Set<ErrorHandler>(),
        notice: new Set<NoticeHandler>(),
        query: new Set<QueryHandler>(),
        notify: new Set<NotifyHandler>(),
        close: new Set<CloseHandler>()
    } as const

    private _emitError(e: PostgresError) { 
        for (const handler of this._handlers.error) safe(handler, e) 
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
    on<K extends ConnectionEvent>(name: K, cb: Handlers[K]): void {
        this._handlers[name].add(cb as any)
    }

    /** Removes a handler added with `on`. */
    off(name: 'error', cb: ErrorHandler): void
    off(name: 'notice', cb: NoticeHandler): void
    off(name: 'query', cb: QueryHandler): void
    off(name: 'notify', cb: NotifyHandler): void
    off(name: 'close', cb: CloseHandler): void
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

        this._connector = new Connector(socket,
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


    private _createParseRequest(text: string) {
        const parseRequest = new ParseRequest(
            text, this.config.queryTimeout 
        )

        this._connector.writeParse(parseRequest)
        
        this._queue.push(parseRequest)
        
        this._parsing.set(text, parseRequest.resolvers.future)
    }


    /**
     * Runs a query, binding template values as `$1, $2, ...`.
     * Parameterized queries are cached as prepared statements.
     *
     * @example
     * const users = await conn.query<User>`SELECT * FROM users WHERE id = ${1}`
     */
    query<T extends Row>(templates: TemplateStringsArray, ...params: any[]) {
        if (this.isClosed) {
            this._emitError(ErrConnectionClosed)
            return Err(ErrConnectionClosed)
        }

        const { text, args } = compileSqlTemplate(templates, params)

        const parsed = this._parsed.get(text)

        if (parsed) {
            const query = new CollectQuery<T>(
                parsed, args, this.config.queryTimeout
            )

            const err = this._connector.writeQuery(query)

            if (err) {
                this._emitError(err)
                query.error(err)
            } else {
                this._queue.push(query)
            }

            return query.resolvers.future
        }


        if (!this._parsing.has(text)) this._createParseRequest(text)
    
        const parsing = this._parsing.get(text)!

        return parsing.andThen(stmt => {
            const query = new CollectQuery<T>(
                stmt, args, this.config.queryTimeout
            )

            if (this._connector.isClosed) {
                this._emitError(ErrConnectionClosed)
                query.error(ErrConnectionClosed)

                return query.resolvers.future
            }

            const err = this._connector.writeQuery(query)

            if (err) {
                this._emitError(err)
                query.error(err)
            } else {
                this._queue.push(query)
            }
            
            return query.resolvers.future
        })
    }
    

    /**
     * Like {@link query}, but for statements that don't return rows (INSERT/UPDATE/DDL/etc).
     *
     * @example
     * await conn.execute`UPDATE users SET name = ${name} WHERE id = ${id}`
     */
    execute(templates: TemplateStringsArray, ...params: any[]) {
        if (this.isClosed) {
            this._emitError(ErrConnectionClosed)
            return Err(ErrConnectionClosed)
        }

        const {text, args} = compileSqlTemplate(templates, params)

        const parsed = this._parsed.get(text)

        if (parsed) {
            const query = new ExecuteQuery(
                parsed, args, this.config.queryTimeout
            )

            const err = this._connector.writeQuery(query)

            if (err) {
                this._emitError(err)
                query.error(err)
            } else {
                this._queue.push(query)                
            }

            return query.resolvers.future
        }


        if (!this._parsing.has(text)) this._createParseRequest(text)

        const parsing = this._parsing.get(text)!
        
        return parsing.andThen(stmt => {
            const query = new ExecuteQuery(
                stmt, args, this.config.queryTimeout
            )

            if (this._connector.isClosed) {
                this._emitError(ErrConnectionClosed) 
                query.error(ErrConnectionClosed)

                return query.resolvers.future
            }

            const err = this._connector.writeQuery(query)

            if (err) {
                this._emitError(err)
                query.error(err)
            } else {
                this._queue.push(query)
            }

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
        if (this.isClosed) {
            this._emitError(ErrConnectionClosed)
            throw ErrConnectionClosed
        }
        
        let controller!: ReadableStreamDefaultController<T>

        const stream = new ReadableStream<T>({
            start: c => {
                controller = c
            }
        })

        this._executeStream(templates, params, controller)

        return stream
    }


    /** @internal Used by `Pool.stream` to run a stream on an already created controller. */
    private _executeStream<T extends Row>(templates: TemplateStringsArray, params: any[], controller: ReadableStreamDefaultController<T>) {
        if (this.isClosed) {
            this._emitError(ErrConnectionClosed)
            controller.error(ErrConnectionClosed)
            return
        }

        const {text, args} = compileSqlTemplate(templates, params)
        
        const parsed = this._parsed.get(text)

        if (parsed) {
            const query = new StreamQuery<T>(
                parsed, args, controller, 
                this.config.queryTimeout
            )

            const err = this._connector.writeQuery(query)

            if (err) {
                this._emitError(err)
                controller.error(err)
            } else {
                this._queue.push(query)
            }

            return 
        }


        if (!this._parsing.has(text)) this._createParseRequest(text)

        const parsing = this._parsing.get(text)!

        void parsing
            .tap(stmt => {
                const query = new StreamQuery<T>(
                    stmt, args, controller, 
                    this.config.queryTimeout
                )

                if (this._connector.isClosed) {
                    this._emitError(ErrConnectionClosed)
                    controller.error(ErrConnectionClosed)

                    return
                }

                const err = this._connector.writeQuery(query)

                if (err) {
                    this._emitError(err)
                    controller.error(err)
                } else {
                    this._queue.push(query)
                }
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
        while (this._queue.hasMore) this._queue.shift.error(ErrSocketFailed)

        if (!this._closing) this._emitError(ErrSocketFailed)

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
