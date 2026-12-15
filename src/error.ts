import { DataType } from "./protocol/constants"
import { handlers } from "./protocol/datatypes"

export class PostgresError extends Error {
    constructor(
        public override message: string, 
        public severity: string = 'ERROR',
        public code: string = 'undeclared', 
        public detail: string = '', 
        public where: string = '',
        public hint: string = '',          
        public position: string = '',      
        public dataType: string = '',      
        public constraint: string = ''     
    ) {
        super(message)
        this.name = "PostgresError"
    }
}


// FATAL Auth
export const ErrNonceMismatch = () => new PostgresError("Protocol violation: server nonce doesn't match client nonce", "FATAL")
export const ErrPasswordRequired = () => new PostgresError('The authorization method requires a password.', "FATAL")
export const ErrSocketFailedDuringAuth = () => new PostgresError("Socket failed during auth", "FATAL")
export const ErrSSLDenied = () => new PostgresError("SSL is required but server denied it", "FATAL")
export const ErrDatabaseNotFound = () => new PostgresError('Database with that dsn not found', "FATAL")
export const ErrUntrustedCertificate = () => new PostgresError("Database SSL certificate is untrusted or self-signed", "FATAL")
export const ErrCertificateFileNotFound = () => new PostgresError("The SSL certificate file specified in caPath was not found", "FATAL")

// FATAL
export const ErrSocketFailed = () => new PostgresError("Socket Failed", "FATAL")

// Query errors
export const ErrPoolClosed = () => new PostgresError("Pool is closed")
export const ErrConnectionClosed = () => new PostgresError("Connection is closed")
export const ErrFileReadFailed = () => new PostgresError("Failed to read SQL file")


function describeValue(value: unknown): string {
    if (value === null) return 'null'
    if (value === undefined) return 'undefined'
    if (typeof value === 'bigint') return `${value}n`
    if (typeof value === 'string') {
        return value.length > 60 ? `${JSON.stringify(value.slice(0, 60))}…` : JSON.stringify(value)
    }
    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
        return `Uint8Array(length=${value.length})`
    }
    if (value instanceof Date) {
        return `Date(${isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString()})`
    }
    if (Array.isArray(value)) {
        const preview = value.slice(0, 5).map(describeValue).join(', ')
        return `[${preview}${value.length > 5 ? ', …' : ''}] (length=${value.length})`
    }
    if (typeof value === 'object') {
        try {
            const json = JSON.stringify(value)
            return json.length > 120 ? `${json.slice(0, 120)}…` : json
        } catch {
            return Object.prototype.toString.call(value)
        }
    }
    return String(value)
}


export function createBindTypeError(index: number, expectedType: DataType, actualValue: unknown): PostgresError {
    const position = index + 1
    const info = handlers[expectedType]

    const expectedPgType = info?.pgType ?? `oid ${expectedType}`
    const expectedJsShape = info?.jsShape ?? '(undefined type)'

    const message =
        `Parameter $${position} type mismatch.` +
        ``

    return new PostgresError(
        message,
        'ERROR',
        '22000',
        `Expected PostgreSQL type "${expectedPgType}" (${expectedJsShape}), received: ${describeValue(actualValue)}.`,
        'Parameter $${position}',
        '',
        '',
        expectedPgType,
    )
}