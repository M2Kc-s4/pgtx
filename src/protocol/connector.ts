import { Socket } from 'net'
import { DescribeType } from './constants'
import { Reader } from './reader'
import { Writer } from './writer'
import { PostgresError } from '../error'
import { ParseRequest, Query } from '../query'
import { Message, Statement } from './types'
import { ConnectionConfig } from '../types'


export class Connector {
    private _writer = new Writer()
    private _residual: Buffer | null = null
    private _scheduled = false
    private _closed = false

    private _watchdog: ReturnType<typeof setTimeout> | null = null

    private _onClose: () => void
    private _onData: (buffer: Buffer) => void

    constructor(
        private _socket: Socket, private config: ConnectionConfig,
        onData: (msg: Message) => void,
        onClose: () => void
    ) {
        this._onClose = () => {
            this._closed = true
            this._disarmWatchdog()
            onClose()
        }

        this._onData = buffer => {
            this._disarmWatchdog()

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

                const {type, length} = reader.readMessage()
                onData({type, length, reader})
            }
        }        

        this._socket.setKeepAlive(true, 10000)
        this._socket.on('data', this._onData)
        this._socket.on('error', () => {})
        this._socket.on('close', this._onClose)
    }


    private _armWatchdog() {
        if (this._closed || !this.config.responseTimeout) return

        this._disarmWatchdog()
        this._watchdog = setTimeout(() => {
            this._watchdog = null
            this.close()
        }, this.config.responseTimeout)
    }


    private _disarmWatchdog() {
        if (this._watchdog) {
            clearTimeout(this._watchdog)
            this._watchdog = null
        }
    }


    private _shedule() {
        if (!this._scheduled) {
            this._writer.clear()
            this._scheduled = true
            
            setImmediate(() => {
                if (this.isClosed) return

                this._scheduled = false
                if (this._writer.hasMore) {
                    this._socket.write(this._writer.asBuffer())
                    this._armWatchdog() 
                }
                this._writer.clear()
            })
        }
    }

    writeNowait(request: Writer) {
        this._armWatchdog()
        this._socket.write(request.asBuffer())
    }


    writeParse(query: ParseRequest) {
        this._shedule()

        this._writer
            .writeParse(query.stmt.name, query.stmt.text)
            .writeDescribe(DescribeType.Statement, query.stmt.name)
            .writeSync()
    }   


    writeQuery(query: Query<unknown>): PostgresError | null {
        this._shedule()

        const err = this._writer
            .writeBind("", query.stmt, query.args)
        
        if (err) return err

        this._writer
            .writeExecute("")
            .writeSync()
        
        return null
    }


    unwrapSocket() {
        this._disarmWatchdog()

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
