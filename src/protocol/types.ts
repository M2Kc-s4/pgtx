import { DataType, MessageType } from "./constants"
import { Reader } from "./reader"


// protocol types
export type Row = Record<string, any>

export type ColumnDescription = {
    name: string
    typeOID: DataType
}

export type ParameterDescription = DataType

export type Statement = {
    name: string
    text: string
    columns: ColumnDescription[],
    parameters: ParameterDescription[]
}

export type Message = {
    type:   MessageType
    length: number
    reader: Reader
}


// extended types
export type PgPoint = { x: number, y: number }
export type PgLine = { a: number, b: number, c: number }
export type PgLineSegment = { a: PgPoint, b: PgPoint }
export type PgBox = { high: PgPoint, low: PgPoint }
export type PgPath = { closed: boolean, points: PgPoint[] }
export type PgPolygon = { points: PgPoint[] }
export type PgInterval = { months: number, days: number, microseconds: number }