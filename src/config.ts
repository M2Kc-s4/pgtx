import { env } from "process"
import type {
    ConnectionConfig,
    ConnectionPartialConfig,
    LogLevel,
    PoolConfig,
    PoolPartialConfig,
    SSLMode,
} from "./types"

function toBool(input?: string): boolean | undefined {
    if (input == null || input === "") return undefined
    const s = input.trim().toLowerCase()
    if (s === "1" || s === "true"  || s === "yes" || s === "on")  return true
    if (s === "0" || s === "false" || s === "no"  || s === "off") return false
    return undefined
}

function toLog(input?: string): LogLevel | undefined {
    if (!input) return undefined
    const s = input.toLowerCase()
    return (s === "query" || s === "none" || s === "error" || s === "notice" || s === 'fatal')
        ? s as LogLevel
        : undefined
}

function toSSL(input?: string): SSLMode | undefined {
    if (!input) return undefined
    const s = input.toLowerCase()
    return (s === "require" || s === "prefer" || s === "disable")
        ? s as SSLMode
        : undefined
}

function toPort(input?: string): number | undefined {
    if (!input) return undefined
    const n = Number(input)
    return (Number.isFinite(n) && n >= 1 && n <= 65535) ? n : undefined
}

function toTimeout(input?: string): number | undefined {
    if (!input) return undefined
    const n = Number(input)
    return (Number.isFinite(n) && n > 0) ? n : undefined
}

function toMax(input?: string): number | undefined {
    if (!input) return undefined
    const n = Number(input)
    return (Number.isFinite(n) && n >= 1) ? n : undefined
}

export function resolveConnectionConfig(
    input: ConnectionPartialConfig = {}
): ConnectionConfig {
    const user     = input.user     ?? env.PGUSER     ?? "postgres"
    const password = input.password ?? env.PGPASSWORD
    const host     = input.host     ?? env.PGHOST     ?? "localhost"
    const port     = input.port     ?? toPort(env.PGPORT) ?? 5432
    const database = input.database ?? env.PGDATABASE ?? user

    const log     = input.log ?? toLog(env.PGLOGLEVEL) ?? "error"
    const asBigint     = input.asBigint ?? toBool(env.PGASBIGINT) ?? false
    const statementTimeout = input.statementTimeout ?? toTimeout(env.PGSTATEMENTTIMEOUT) ?? 30000
    const responseTimeout = input.responseTimeout ?? toTimeout(env.PGRESPONSETIMEOUT) ?? 0

    const caPath = input.caPath ?? env.PGSSLROOTCERT
    const ssl    = input.ssl ?? (caPath ? "require" : toSSL(env.PGSSLMODE) ?? "prefer")

    return { user, password, host, port, database, log, asBigint, statementTimeout, responseTimeout, caPath, ssl }
}

export function resolvePoolConfig(
    input: PoolPartialConfig = {}
): PoolConfig {
    const conn = resolveConnectionConfig(input)

    const max = input.max
        ?? toMax(env.PGPOOLMAX)
        ?? 10

    return {
        ...conn,
        max,
        defaultHandlers: input.defaultHandlers,
    }
}
