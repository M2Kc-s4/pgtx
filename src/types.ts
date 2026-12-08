import { PostgresError } from "./error"

// handlers
export type ConnectionEvent = "error" | "fatal" | "notice" | "notify" | "query" | "close"

export type ErrorHandler = (error: PostgresError) => void 
export type FatalHandler = (error: PostgresError) => void 
export type NoticeHandler = (notice: PostgresError) => void
export type NotifyHandler = (channel: string, payload: string) => void
export type QueryHandler = (text: string, args: unknown[]) => void
export type CloseHandler = () => void

export type Handlers = {
    error: ErrorHandler
    fatal: FatalHandler
    notice: NoticeHandler
    query: QueryHandler
    notify: NotifyHandler
    close: CloseHandler
}

// config
export type SSLMode = 'disable' | 'prefer' | 'require'

export type LogLevel = "none" | "error" | "notice" | "query" | "fatal"

export type ConnectionPartialConfig = {
    user?: string
    password?: string
    host?: string
    port?: number
    database?: string
    log?: LogLevel,
    asBigint?: boolean,
    statementTimeout?: number
    ssl?: SSLMode
    caPath?: string
    responseTimeout?: number
}

export type ConnectionConfig = {
    user: string
    password?: string
    host: string
    port: number
    database: string
    log: LogLevel,
    asBigint: boolean,
    statementTimeout: number
    responseTimeout: number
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

