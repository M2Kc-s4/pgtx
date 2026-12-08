export type ValueOF<T extends Record<string, unknown>> = T[keyof T]

export const RequestType = {
    SimpleQuery: 81, // "Q"
    Parse: 80,       // "P"
    Bind: 66,        // "B"
    Execute: 69,     // "E"
    Sync: 83,        // "S"
    Password: 112,   // "p"
    Describe: 68,    // "D"
    Close: 67        // "C"
} as const

export type RequestType = ValueOF<typeof RequestType>


export const MessageType = {
    RowDescription: 84,       // "T"
    DataRow: 68,              // "D"
    CommandComplete: 67,       // "C"
    ReadyForQuery: 90,        // "Z"
    ErrorResponse: 69,        // "E"
    NoticeResponse: 78,       // "N"
    Authentication: 82,       // "R"
    BackendKeyData: 75,       // "K"
    ParamaterStatus: 83,      // "S"
    ParseComplete: 49,        // "1"
    BindComplete: 50,         // "2"
    CloseComplete: 51,        // "3"
    ParameterDescription: 116, // "t"
    NoData: 110,              // "n"
    Notice: 78,               // "N"
    NotificationResponse: 65, // "A"
    SSLOk: 83,                // "S"
    SSLDenied: 78,            // "N"
    EmptyQueryResponse: 73    // "I"
} as const

export type MessageType = ValueOF<typeof MessageType>


export const DataType = {
    Bool: 16, 
    Bytea: 17, 

    Char: 18, 
    Name: 19,
    Text: 25,
    Varchar: 1043, 
    Bpchar: 1042,

    Int2: 21,
    Int4: 23,
    Int8: 20, 

    Float4: 700, 
    Float8: 701, 
    Numeric: 1700, 

    Timestamp: 1114,    
    Timestamptz: 1184,  
    Date: 1082,
    Time: 1083,
    Timetz: 1266,
    Interval: 1186,

    Json: 114,
    Jsonb: 3802,

    Uuid: 2950,
    Cidr: 650,
    Inet: 869,
    Macaddr: 829,

    Oid: 26,
    Xid: 28,
    Cid: 29,
    Regproc: 24,

    Point: 600,
    Lseg: 601,
    Path: 602,
    Box: 603,
    Polygon: 604,
    Line: 628,

    BoolArray: 1000,
    Int2Array: 1005,
    Int4Array: 1007,
    Int8Array: 1016,
    TextArray: 1009,
    VarcharArray: 1015,
    JsonArray: 199,
    JsonbArray: 3807,
    UuidArray: 2951,
    NumericArray: 1231
} as const

export type DataType = typeof DataType[keyof typeof DataType];

export const INT4Length = 4


export const AuthenticationCode = {
    Ok: 0,
    CleartextPassword: 3,
    MD5Password: 5,
    SASL: 10,
    SASLContinue: 11,
    SASLFinal: 12,
} as const

export type AuthenticationCode = ValueOF<typeof AuthenticationCode>


export const TransactionStatus = {
    Idle: 73,                  // "I"
    InTransactionBlock: 84,    // "T"
    FailedTransactionBlock: 69, // "E"
} as const

export type TransactionStatus = ValueOF<typeof TransactionStatus>


export const DescribeType = {
    Statement: "S",
    Portal: "P",
} as const

export type DescribeType = ValueOF<typeof DescribeType>

export const EMPTY_ARRAY = Object.freeze([]) as never[]
