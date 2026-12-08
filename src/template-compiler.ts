
export type TemplateDraft = {
    text: string,
    args: any[],
}


const cache = new WeakMap<TemplateStringsArray, string>()

export function compileSqlTemplate(templates: TemplateStringsArray, args: unknown[], argOffset = 0) {
    const cached = cache.get(templates)
    
    if (cached) return {args, text: cached}
    
    const templateLength = templates.length
    
    const query: TemplateDraft = {
        text: '',
        args: [] as unknown[],
    }

    templates.forEach((template, index) => {
        query.text += template

        if (index === templateLength - 1) return

        const value = args[index]

        if (value instanceof Clause) {
            value.map(query)
        } else {
            query.args.push(value)
            query.text += `$${query.args.length + argOffset}`
        }
    })

    !args.some(value => value instanceof Clause) && cache.set(templates, query.text)
    
    return query 
}


export abstract class Clause {
    abstract map(draft: TemplateDraft): void
}


export class ArrayClause extends Clause {
    private constructor(
        private readonly array: any[],
        private readonly separator: string = ", "
    ) { super() }

    static create(array: any[], separator: string = ", "): ArrayClause {

        return new ArrayClause(array, separator) 
    }

    override map(draft: TemplateDraft) {
        this.array.forEach((value, index) => {
            if (index) draft.text += this.separator

            if (value instanceof Clause) {
                value.map(draft)
            } 
            else {
                draft.args.push(value)
                draft.text += `$${draft.args.length}`
            }
        })
    }
}


export class EmptyClause extends Clause {
    static create() {
        return new EmptyClause()
    }

    map(draft: TemplateDraft) {}
}

export const emptyClause = EmptyClause.create()


export class ExcludeUpdateClause extends Clause {
    private constructor(
        readonly fields: string[],
    ) { super() }

    static create(fields: string[]): ExcludeUpdateClause {
        return new ExcludeUpdateClause(fields)
    }

    public map(draft: TemplateDraft) {
        draft.text += this.fields.map(f => `${f} = EXCLUDED.${f}`)
            .join(', ')
    }
}


export class FragmentClause extends Clause {
    private constructor(
        readonly templates: TemplateStringsArray,
        readonly args: any[]
    ) {super()}

    static create(strings: TemplateStringsArray, ...values: any[]) {
        return new FragmentClause(strings, values)
    }

    override map(draft: TemplateDraft) {
        const compiled = compileSqlTemplate(this.templates, this.args, draft.args.length)

        draft.args.push(...compiled.args)
        draft.text += compiled.text
    }
}


export class IdentifierClause<T extends string> extends Clause {
    private constructor(
        readonly value: T
    ) {super()}

    static create<T extends string>(identificator: T) {
        return new IdentifierClause<T>(identificator)
    }

    override map(draft: TemplateDraft) {
        draft.text += `"${this.value}"`
    }
}


export class InsertClause<T extends Record<string, any>> extends Clause {
    private constructor(
        readonly inserts: T[]
    ) {super()}

    static create<T extends Record<string, any>>(...objects: NoInfer<T>[]) {
        return new InsertClause<T>(objects)
    }

    override map(draft: TemplateDraft) {
        if (this.inserts.length === 0) {
            draft.args.push(undefined)
            draft.text += `(undefined) values ($${draft.args.length})`
            return
        }

        const columns = Object.keys(this.inserts[0])

        draft.text += `(${columns.join(', ')}) VALUES `

        this.inserts.forEach((object, index) => {
            if (index) draft.text += ', '
            

            draft.text += 
                `(${Object.values(object).map(value => {
                    if (value === undefined) return "DEFAULT"
                    
                    draft.args.push(value)
                    return `$${draft.args.length}`
                })
                    .join(", ")})`
        })
    }
}


export class LiteralClause<T extends string> extends Clause {
    private constructor(
        readonly value: T
    ) {super()}

    static create<T extends string>(value: T): LiteralClause<T> {
        return new LiteralClause(value)
    }

    override map(draft: TemplateDraft) {
        draft.text += this.value
    }
}


export class UpdateClause<T extends Record<string, any>> extends Clause {
    private constructor(
        readonly updateMap: T,
    ) { super() }

    static create<T extends Record<string, any>>(object: T) {
        return new UpdateClause<T>(object)
    }

    override map(draft: TemplateDraft) {
        const entries = Object.entries(this.updateMap).filter(([_, value]) => value !== undefined)
            
        entries.forEach(([key, value], index) => {
            if (index) draft.text += ', '
            
            draft.args.push(value)
            draft.text += `${key} = $${draft.args.length}`
        })
    }
}

export class WhereClause<T extends Record<string, any>> extends Clause {
    private constructor(
        private _value: T,
    ) { super() }

    public static create<T extends Record<string, any>>(whereMap: T) {
        return new WhereClause<T>(whereMap)
    }

    override map(draft: TemplateDraft) {
        const entries = Object.entries(this._value).filter(([_, value]) => value !== undefined)
            
        entries.forEach(([key, value], index) => {
            if (index) draft.text += ' AND '
            
            draft.args.push(value)
            draft.text += `"${key}" = $${draft.args.length}`
        })
    }
}


/**
 * Core SQL tagging utility for Pgtx.
 * Provides type-safe helpers for building dynamic queries with recursive support.
 */
export const sql = {
    /** 
     * Creates a VALUES clause for INSERT queries.
     * Supports single objects and arrays of objects.
     * 
     * @example 
     * sql.insert({ name: 'Ivan', age: 25 }) 
     * // Result: (name, age) VALUES ($1, $2)
     * 
     * @example 
     * sql.insert({ id: 1 }, { id: 2 }) 
     * // Result: (id) VALUES ($1), ($2)
     */
    insert: InsertClause.create,

    /** 
     * Generates a SET clause for UPDATE queries from a JavaScript object.
     * 
     * @example 
     * sql.update({ status: 'active', updated_at: new Date() }) 
     * // Result: status = $1, updated_at = $2
     */
    update: UpdateClause.create,

    /** 
     * Generates an assignment list for ON CONFLICT DO UPDATE using the EXCLUDED table.
     * 
     * @example 
     * sql`INSERT INTO users ${sql.insert(data)} ON CONFLICT (id) DO UPDATE SET ${sql.excluded(['name', 'email'])}`
     * // Result: name = EXCLUDED.name, email = EXCLUDED.email
     */
    excluded: ExcludeUpdateClause.create,
    
    /** 
     * Represents a safe empty SQL fragment.
     * Useful for dynamic query building when a condition or list might be optional.
     * 
     * @example 
     * const filters = [];
     * sql`SELECT * FROM users ${filters.length ? sql.fragment`WHERE ...` : sql.empty}`
     * // Result: SELECT * FROM users
     */
    empty: emptyClause,

    /**
   * Generates a list of conditions for a WHERE clause from a JavaScript object.
   * Works similarly to sql.update, but uses ' AND ' as a separator instead of a comma.
   *
   * @example
   * sql`SELECT * FROM users WHERE ${sql.where({ active: true, role: 'admin' })}`
   * // Result: active = $1 AND role = $2
   *
   * @example
   * sql`DELETE FROM tasks WHERE ${sql.where({ id: 10, user_id: 5 })}`
   * // Result: id = $1 AND user_id = $2
   */
    where: WhereClause.create,    

    /** 
     * Safely escapes SQL identifiers (table or column names) using double quotes.
     * 
     * @example 
     * sql.ident('users') 
     * // Result: "users"
     * 
     * @example 
     * sql.ident('table.column') 
     * // Result: "table.column"
     */
    ident: IdentifierClause.create,

    /** 
     * Injects raw, unescaped SQL strings. 
     * ⚠️ Use with caution to prevent SQL injection!
     * 
     * @example 
     * sql.literal('DESC') 
     * // Result: DESC
     */
    literal: LiteralClause.create,

    /** 
     * Creates a reusable, recursive SQL fragment.
     * Fragments can be nested within each other; argument numbering is handled automatically.
     * 
     * @example 
     * const filter = sql.fragment`age > ${18}`;
     * sql`SELECT * FROM users WHERE ${filter} AND status = ${'active'}`
     * // Result: SELECT * FROM users WHERE age > $1 AND status = $2
     */
    fragment: FragmentClause.create,

    /** 
     * Formats an array for dynamic lists (IN clauses, column lists, or joined conditions).
     * Supports recursive Clauses (fragments, idents) within the array.
     * 
     * @example 
     * // Case A: IN clause (manual brackets)
     * sql`WHERE id IN (${sql.array([1, 2])})`
     * // Result: WHERE id IN ($1, $2)
     * 
     * @example 
     * // Case B: Dynamic WHERE conditions
     * const conds = [sql.fragment`a = 1`, sql.fragment`b = ${2}`];
     * sql`WHERE ${sql.array(conds, ' AND ')}`
     * // Result: WHERE a = 1 AND b = $1
     * 
     * @example 
     * // Case C: Column list
     * sql`SELECT ${sql.array([sql.ident('id'), sql.ident('name')])}`
     * // Result: SELECT "id", "name"
     */
    array: ArrayClause.create,
}