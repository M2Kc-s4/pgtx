import { Socket } from 'net'
import { DescribeType } from './constants'
import { Reader } from './reader'
import { Writer } from './writer'
import { PostgresError } from '../error'
import { ParseQuery } from '../query'
import { ResponsePacket, StatementMeta } from '../types'


export class Connector {
    private _writer = new Writer()
    private _residual: Buffer | null = null
    private _scheduled = false
    private _closed = false

    private _onClose: () => void
    private _onData: (buffer: Buffer) => void


    constructor(
        private _socket: Socket,
        onData: (packet: ResponsePacket) => void,
        onClose: () => void
    ) {
        this._onClose = () => {
            this._closed = true
            onClose()
        }

        this._onData = buffer => {
            const currentBuffer = this._residual 
                ? Buffer.concat([this._residual, buffer as Buffer]) 
                : buffer as Buffer
                
            this._residual = null

            const reader = Reader.from(currentBuffer) 

            while (reader.hasMore()) {
                if (!reader.hasFullPacket()) {
                    this._residual = reader.getResidualBuffer()
                    return
                }

                const {type, length} = reader.readType()
                onData({type, length, reader})
            }
        }        

        this._socket.setKeepAlive(true, 10000)
        this._socket.on('data', this._onData)
        this._socket.on('error', () => {})
        this._socket.on('close', this._onClose)
    }


    private _shedule() {
        if (!this._scheduled) {
            this._writer.clear()
            this._scheduled = true
            
            setImmediate(() => {
                if (this.isClosed) return

                this._scheduled = false
                this._writer.hasMore && this._socket.write(this._writer.asBuffer())
                this._writer.clear()
            })
        }
    }

    writeNowait(request: Writer) {
        this._socket.write(request.asBuffer())
    }


    writeParse(query: ParseQuery) {
        this._shedule()

        this._writer
            .writeParse(query.meta.statement, query.text)
            .writeDescribe(DescribeType.Statement, query.meta.statement)
            .writeSync()
    }   


    writeQuery(meta: StatementMeta, args: unknown[]): PostgresError | null {
        this._shedule()

        const err = this._writer
            .writeBind("", meta, args)
        
        if (err) return err

        this._writer
            .writeExecute("")
            .writeSync()
        
        return null
    }


    unwrapSocket() {
        this._socket.off("data", this._onData)
        this._socket.off('close', this._onClose)

        return this._socket
    }


    close() {
        this._socket.destroy()
    }

    get isClosed() {
        return this._closed
    }
}
