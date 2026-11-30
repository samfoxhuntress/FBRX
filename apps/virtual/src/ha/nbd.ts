import { connect, type Socket } from 'node:net';

/**
 * A small NBD client (the network block device protocol, fixed newstyle, simple replies): reads and writes a disk that
 * QEMU exports. High availability uses it to read what changed in a running machine's disk (libvirt's pull backup
 * exports it) and to write it into the standby's copy (qemu-nbd exports that). One request at a time.
 */
const NBDMAGIC = Buffer.from('NBDMAGIC');
const IHAVEOPT = Buffer.from('IHAVEOPT');
const REPLY_MAGIC = 0x3e889045565a9n;
const REQUEST_MAGIC = 0x25609513;
const SIMPLE_REPLY_MAGIC = 0x67446698;
const FLAG_FIXED_NEWSTYLE = 1;
const FLAG_NO_ZEROES = 2;
const OPT_GO = 7;
const REP_ACK = 1;
const REP_INFO = 3;
const INFO_EXPORT = 0;
const CMD_READ = 0;
const CMD_WRITE = 1;
const CMD_DISC = 2;
const CMD_FLUSH = 3;
const CMD_WRITE_ZEROES = 6;
const TRANSMIT_FLAG_READ_ONLY = 1 << 1;
const TRANSMIT_FLAG_SEND_WRITE_ZEROES = 1 << 6;
/** The most one request moves; bigger reads and writes go in parts. */
export const NBD_MAX_REQUEST = 32 * 1024 * 1024;

export type NbdTarget = { host: string; port: number } | { path: string };

export class NbdError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

/** Reads exactly what is asked from a socket, in order. */
class Reader {
  private chunks: Buffer[] = [];
  private have = 0;
  private waiting: { n: number; resolve: (b: Buffer) => void; reject: (e: Error) => void } | null = null;
  private failed: Error | null = null;

  constructor(socket: Socket) {
    socket.on('data', (d: Buffer) => {
      this.chunks.push(d);
      this.have += d.length;
      this.pump();
    });
    const fail = (e: Error) => {
      this.failed ??= e;
      const w = this.waiting;
      this.waiting = null;
      w?.reject(this.failed);
    };
    socket.on('error', fail);
    socket.on('close', () => fail(new NbdError('The NBD server closed the connection')));
  }

  private pump() {
    const w = this.waiting;
    if (!w || this.have < w.n) return;
    const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    const out = all.subarray(0, w.n);
    const rest = all.subarray(w.n);
    this.chunks = rest.length ? [rest] : [];
    this.have = rest.length;
    this.waiting = null;
    w.resolve(Buffer.from(out));
  }

  read(n: number): Promise<Buffer> {
    if (this.failed && this.have < n) return Promise.reject(this.failed);
    return new Promise((resolve, reject) => {
      this.waiting = { n, resolve, reject };
      this.pump();
    });
  }
}

export class NbdClient {
  private cookie = 1n;
  private busy: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly socket: Socket,
    private readonly reader: Reader,
    /** The export's size in bytes. */
    readonly size: number,
    readonly readOnly: boolean,
    private readonly writeZeroes: boolean,
  ) {}

  /** Connects and opens the export (its name; '' for qemu-nbd's default). */
  static async open(target: NbdTarget, exportName: string, o: { timeoutMs?: number } = {}): Promise<NbdClient> {
    const socket = 'path' in target ? connect(target.path) : connect(target.port, target.host);
    socket.setNoDelay(true);
    const reader = new Reader(socket);
    const timer = setTimeout(() => socket.destroy(new NbdError('The NBD server did not answer in time')), o.timeoutMs ?? 10_000);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
      });
      const hello = await reader.read(18);
      if (!hello.subarray(0, 8).equals(NBDMAGIC) || !hello.subarray(8, 16).equals(IHAVEOPT)) throw new NbdError('Not an NBD server (or not the newstyle protocol)');
      const flags = hello.readUInt16BE(16);
      if (!(flags & FLAG_FIXED_NEWSTYLE)) throw new NbdError('The NBD server does not speak fixed newstyle');
      const mine = FLAG_FIXED_NEWSTYLE | (flags & FLAG_NO_ZEROES);
      const head = Buffer.alloc(4);
      head.writeUInt32BE(mine);
      socket.write(head);
      // NBD_OPT_GO with the export's name and no information asked for (the server sends NBD_INFO_EXPORT anyway).
      const name = Buffer.from(exportName);
      const data = Buffer.alloc(4 + name.length + 2);
      data.writeUInt32BE(name.length, 0);
      name.copy(data, 4);
      data.writeUInt16BE(0, 4 + name.length);
      const opt = Buffer.alloc(16);
      IHAVEOPT.copy(opt, 0);
      opt.writeUInt32BE(OPT_GO, 8);
      opt.writeUInt32BE(data.length, 12);
      socket.write(Buffer.concat([opt, data]));
      let size: number | null = null;
      let tflags = 0;
      for (;;) {
        const r = await reader.read(20);
        if (r.readBigUInt64BE(0) !== REPLY_MAGIC) throw new NbdError('The NBD server answered the option with something else');
        const type = r.readUInt32BE(12);
        const len = r.readUInt32BE(16);
        const body = len ? await reader.read(len) : Buffer.alloc(0);
        if (type & 0x80000000) {
          const why = body.length ? body.toString('utf8') : `option error ${type & 0x7fffffff}`;
          throw new NbdError(`The NBD server refused the export ${exportName || '(default)'}: ${why}`);
        }
        if (type === REP_INFO && body.length >= 12 && body.readUInt16BE(0) === INFO_EXPORT) {
          size = Number(body.readBigUInt64BE(2));
          tflags = body.readUInt16BE(10);
        } else if (type === REP_ACK) break;
      }
      if (size === null) throw new NbdError('The NBD server did not say how big the export is');
      clearTimeout(timer);
      return new NbdClient(socket, reader, size, !!(tflags & TRANSMIT_FLAG_READ_ONLY), !!(tflags & TRANSMIT_FLAG_SEND_WRITE_ZEROES));
    } catch (e) {
      clearTimeout(timer);
      socket.destroy();
      throw e;
    }
  }

  /** One request and its simple reply, after the one before. */
  private request(type: number, offset: number, length: number, data?: Buffer): Promise<Buffer> {
    const run = async () => {
      const head = Buffer.alloc(28);
      head.writeUInt32BE(REQUEST_MAGIC, 0);
      head.writeUInt16BE(0, 4);
      head.writeUInt16BE(type, 6);
      const cookie = this.cookie++;
      head.writeBigUInt64BE(cookie, 8);
      head.writeBigUInt64BE(BigInt(offset), 16);
      head.writeUInt32BE(length, 24);
      this.socket.write(data ? Buffer.concat([head, data]) : head);
      const r = await this.reader.read(16);
      if (r.readUInt32BE(0) !== SIMPLE_REPLY_MAGIC) throw new NbdError('The NBD server answered with something else than a simple reply');
      const err = r.readUInt32BE(4);
      if (r.readBigUInt64BE(8) !== cookie) throw new NbdError('The NBD server answered another request');
      if (err) throw new NbdError(`The NBD server could not ${type === CMD_READ ? 'read' : type === CMD_FLUSH ? 'flush' : 'write'} at ${offset} (error ${err})`, err);
      return type === CMD_READ ? this.reader.read(length) : Buffer.alloc(0);
    };
    const p = this.busy.then(run, run);
    this.busy = p.catch(() => undefined);
    return p;
  }

  private check(offset: number, length: number) {
    if (offset < 0 || length < 0 || offset + length > this.size) throw new NbdError(`${offset}+${length} is past the end of the disk (${this.size} bytes)`);
  }

  async read(offset: number, length: number): Promise<Buffer> {
    this.check(offset, length);
    const parts: Buffer[] = [];
    for (let at = offset; at < offset + length; at += NBD_MAX_REQUEST) parts.push(await this.request(CMD_READ, at, Math.min(NBD_MAX_REQUEST, offset + length - at)));
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts);
  }

  async write(offset: number, data: Buffer): Promise<void> {
    if (this.readOnly) throw new NbdError('The export is read-only');
    this.check(offset, data.length);
    for (let at = 0; at < data.length; at += NBD_MAX_REQUEST) await this.request(CMD_WRITE, offset + at, Math.min(NBD_MAX_REQUEST, data.length - at), data.subarray(at, at + NBD_MAX_REQUEST));
  }

  /** Zeroes a range: one request where the server can, else written zeroes. */
  async zero(offset: number, length: number): Promise<void> {
    if (this.readOnly) throw new NbdError('The export is read-only');
    this.check(offset, length);
    for (let at = offset; at < offset + length; at += NBD_MAX_REQUEST) {
      const n = Math.min(NBD_MAX_REQUEST, offset + length - at);
      if (this.writeZeroes) await this.request(CMD_WRITE_ZEROES, at, n);
      else await this.request(CMD_WRITE, at, n, Buffer.alloc(n));
    }
  }

  async flush(): Promise<void> {
    await this.request(CMD_FLUSH, 0, 0);
  }

  /** Says goodbye and closes. */
  async close(): Promise<void> {
    await this.busy;
    const head = Buffer.alloc(28);
    head.writeUInt32BE(REQUEST_MAGIC, 0);
    head.writeUInt16BE(CMD_DISC, 6);
    await new Promise<void>((resolve) => this.socket.end(head, () => resolve()));
    this.socket.destroy();
  }
}
