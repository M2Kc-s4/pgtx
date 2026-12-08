import { Future, Resolvers } from "fluent-future";
import { ErrQueryTimeout, PostgresError } from "./error";
import { Row, Statement } from "./protocol/types";
import { EMPTY_ARRAY } from "./protocol/constants";


let counter = 0

function nextStatement() {
    return `s-${counter++}`
}


export abstract class Request {
    abstract error(cause: PostgresError): void
    abstract complete(): void
}


export class ParseRequest extends Request {
    stmt: Statement
    resolvers = Future.withResolvers<Statement, PostgresError>()

    constructor(text: string)  {
        super()
        this.stmt = {
            text,
            name: nextStatement(),
            columns: EMPTY_ARRAY,
            parameters: EMPTY_ARRAY
        }
    }    
    
    override error(cause: PostgresError) {
        this.resolvers.reject(cause)
    }


    override complete() {
        this.resolvers.resolve(this.stmt)
    }
}

export abstract class Query<T> extends Request {
    abstract args: unknown[]
    abstract stmt: Statement

    abstract push(value: T): void
}


export class CollectQuery<T extends Row> extends Query<T> {
    private _rows: T[] = []
    resolvers = Future.withResolvers<T[], PostgresError>()

    constructor(
        public stmt: Statement,
        public args: unknown[]
    )  { super() }    


    push(value: T) {
        this._rows.push(value)
    }

    
    error(cause: PostgresError) {
        this.resolvers.reject(cause)
    }


    complete() {
        this.resolvers.resolve(this._rows)
    }
}


export class ExecuteQuery extends Query<void> {
    resolvers = Future.withResolvers<void, PostgresError>()

    constructor(
        public stmt: Statement,
        public args: unknown[]
    ) { super() }

    push() {}

    error(cause: PostgresError) {
        this.resolvers.reject(cause)
    }


    complete() {
        this.resolvers.resolve()
    }
}


export class StreamQuery<T> extends Query<T> {
    constructor(
        public stmt: Statement,
        public args: unknown[],
        public controller: ReadableStreamDefaultController<T>,
    ) { super() }


    push(value: T) {
        try {
            this.controller.enqueue(value)
        } catch {}
    }


    error(cause: PostgresError) {
        this.controller.error(cause)
    }


    complete() {
        try {
            this.controller.close()
        } catch {}
    }
}
