import { PostgresError } from "./error"


export function logQuery(text: string, args: unknown[]) {
    console.log(
        `\n\x1b[36m┌─ QUERY ─────────────────────────────────────────\x1b[0m\n`
        + `\x1b[36m│\x1b[0m ${text}\n` 
        + `${args.length !== 0 ? `\x1b[36m│\x1b[0m \x1b[90mArguments:\x1b[0m [${args}]\n` : ''}` 
        + `\x1b[36m└────────────────────────────────────────────────\x1b[0m` 
    )
}


export function logNotice(notice: PostgresError) {
    console.log( 
        `\n\x1b[33m┌─ NOTICE ───────────────────────────────────────\x1b[0m\n` 
        + `\x1b[33m│\x1b[0m ${notice}\n` 
        + `\x1b[33m└────────────────────────────────────────────────\x1b[0m\n` 
    ) 
}


export function logError(error: PostgresError) {
    console.log( 
        `\n\x1b[31m┌─ ERROR ────────────────────────────────────────\x1b[0m\n` 
        + `\x1b[31m│\x1b[0m ${error}\n` 
        + `\x1b[31m└────────────────────────────────────────────────\x1b[0m\n` 
    ) 
}

export function logFatal(error: PostgresError) {
    console.log( 
        `\n\x1b[41m\x1b[97m┌─ FATAL ────────────────────────────────────────\x1b[0m\n` 
        + `\x1b[41m\x1b[97m│\x1b[0m ${error}\n` 
        + `\x1b[41m\x1b[97m└────────────────────────────────────────────────\x1b[0m\n` 
    ) 
}

export function safe<A extends unknown[]>(cb: (...a: A) => void, ...a: A) {
    try { cb(...a) } catch (e) { queueMicrotask(() => { throw e }) }
}