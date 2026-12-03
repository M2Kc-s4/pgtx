import { Connection } from "./connection"
import { PostgresError } from "./error"

export type Branded<T, Brand> = T & {__brand: Brand}

export type ValueOF<T extends Record<string, unknown>> = T[keyof T]

export type ClauseStrategyParams = {
    text: string,
    args: any[],
}


export type Waiter = {
    resolve: (conn: Connection) => void
    reject: (err: PostgresError) => void
}


// handlers
export type ConnectionEvent = "error" | "notice" | "notify" | "query" | "close"

export type ErrorHandler = (error: PostgresError) => void
export type NoticeHandler = (notice: PostgresError) => void
export type NotifyHandler = (channel: string, payload: string) => void
export type QueryHandler = (text: string, args: unknown[]) => void
export type CloseHandler = () => void

export type Handlers = {
    error: ErrorHandler
    notice: NoticeHandler
    query: QueryHandler
    notify: NotifyHandler
    close: CloseHandler
}


// config
export type SSLMode = 'disable' | 'prefer' | 'require'

export type LogLevel = "none" | "error" | "notice" | "query"

export type ConnectionPartialConfig = {
    user: string
    password?: string
    host: string
    port: number
    database: string
    logLevel?: LogLevel,
    int8toBigint?: boolean,
    queryTimeout?: number
    ssl?: SSLMode
    caPath?: string
}

export type ConnectionConfig = {
    user: string
    password?: string
    host: string
    port: number
    database: string
    logLevel: LogLevel,
    int8toBigint: boolean,
    queryTimeout: number
    ssl: SSLMode
    caPath?: string
}

export type PoolPartialConfig = ConnectionPartialConfig &  {
    max?: number
    defaultHandlers?: Partial<Handlers>
}

export type PoolConfig = ConnectionPartialConfig & {
    max: number
    defaultHandlers?: Partial<Handlers>
}


// protocol
