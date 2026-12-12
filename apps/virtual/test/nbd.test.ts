import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { NbdClient, NBD_MAX_REQUEST } from '../src/ha/nbd';

/** A tiny NBD server over a buffer (fixed newstyle, NBD_OPT_GO, simple replies), as QEMU's exports answer. */
function nbdServer(disk: Buffer, o: { exportName?: string; readOnly?: boolean; writeZeroes?: boolean } = {}) {
  const seen: string[] = [];
  const server = createServer((s: Socket) => {
    let buf = Buffer.alloc(0);
    let stage: 'flags' | 'options' | 'transmit' = 'flags';
    const hello = Buffer.alloc(18);
    Buffer.from('NBDMAGIC').copy(hello, 0);
    Buffer.from('IHAVEOPT').copy(hello, 8);
    hello.writeUInt16BE(3, 16);
    s.write(hello);
    const reply = (opt: number, type: number, data = Buffer.alloc(0)) => {
      const h = Buffer.alloc(20);
      h.writeBigUInt64BE(0x3e889045565a9n, 0);
      h.writeUInt32BE(opt, 8);
      h.writeUInt32BE(type, 12);
      h.writeUInt32BE(data.length, 16);
      s.write(Buffer.concat([h, data]));
    };
    const simple = (cookie: bigint, err: number, data?: Buffer) => {
      const h = Buffer.alloc(16);
      h.writeUInt32BE(0x67446698, 0);
      h.writeUInt32BE(err, 4);
      h.writeBigUInt64BE(cookie, 8);
      s.write(data ? Buffer.concat([h, data]) : h);
    };
    s.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (stage === 'flags') {
          if (buf.length < 4) return;
          buf = buf.subarray(4);
          stage = 'options';
        } else if (stage === 'options') {
          if (buf.length < 16) return;
          const len = buf.readUInt32BE(12);
          if (buf.length < 16 + len) return;
          const opt = buf.readUInt32BE(8);
          const data = buf.subarray(16, 16 + len);
          buf = buf.subarray(16 + len);
          const name = data.subarray(4, 4 + data.readUInt32BE(0)).toString();
          if (opt !== 7 || name !== (o.exportName ?? '')) {
            reply(opt, 0x80000006, Buffer.from(`no export called ${name}`));
            continue;
          }
          const info = Buffer.alloc(12);
          info.writeUInt16BE(0, 0);
          info.writeBigUInt64BE(BigInt(disk.length), 2);
          info.writeUInt16BE(1 | (o.readOnly ? 2 : 0) | (o.writeZeroes ? 64 : 0), 10);
          reply(opt, 3, info);
          reply(opt, 1);
          stage = 'transmit';
        } else {
          if (buf.length < 28) return;
          const type = buf.readUInt16BE(6);
          const cookie = buf.readBigUInt64BE(8);
          const off = Number(buf.readBigUInt64BE(16));
          const len = buf.readUInt32BE(24);
          if (type === 1 && buf.length < 28 + len) return;
          const payload = type === 1 ? buf.subarray(28, 28 + len) : null;
          buf = buf.subarray(28 + (type === 1 ? len : 0));
          seen.push(`${['read', 'write', 'disc', 'flush', '', '', 'zeroes'][type]} ${off}+${len}`);
          if (type === 2) return void s.end();
          if (off + len > disk.length) simple(cookie, 22);
          else if (type === 0) simple(cookie, 0, disk.subarray(off, off + len));
          else if (type === 1) (o.readOnly ? simple(cookie, 1) : (payload!.copy(disk, off), simple(cookie, 0)));
          else if (type === 6) (disk.fill(0, off, off + len), simple(cookie, 0));
          else simple(cookie, 0);
        }
      }
    });
  });
  return { server, seen };
}

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});
const listen = async (server: Server) => {
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return (server.address() as { port: number }).port;
};

describe('the NBD client', () => {
  it('opens an export, reads, writes, zeroes and flushes it', async () => {
    const disk = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < disk.length; i += 512) disk[i] = (i / 512) % 251;
    const { server, seen } = nbdServer(disk, { exportName: 'vda', writeZeroes: true });
    const c = await NbdClient.open({ host: '127.0.0.1', port: await listen(server) }, 'vda');
    expect([c.size, c.readOnly]).toEqual([disk.length, false]);
    expect((await c.read(512, 1024)).equals(disk.subarray(512, 1536))).toBe(true);
    await c.write(4096, Buffer.from('written by the active server'));
    expect(disk.subarray(4096, 4096 + 28).toString()).toBe('written by the active server');
    await c.zero(0, 2048);
    expect(disk.subarray(0, 2048).every((b) => b === 0)).toBe(true);
    await c.flush();
    // Requests in parallel still go one after the other, each with its own answer.
    const [a, b] = await Promise.all([c.read(0, 16), c.read(4096, 7)]);
    expect([a.every((x) => x === 0), b.toString()]).toEqual([true, 'written']);
    await expect(c.read(disk.length - 4, 8)).rejects.toThrow(/past the end/);
    await c.close();
    // The goodbye reaches the server a moment after the client has closed.
    for (let i = 0; i < 50 && !seen.includes('disc 0+0'); i++) await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(['read 512+1024', 'write 4096+28', 'zeroes 0+2048', 'flush 0+0', 'read 0+16', 'read 4096+7', 'disc 0+0']);
  });

  it('moves a big read in parts, writes zeroes itself where the server cannot, and refuses writes to a read-only export', async () => {
    const disk = Buffer.alloc(NBD_MAX_REQUEST + 4096, 7);
    const { server, seen } = nbdServer(disk, { readOnly: true });
    const c = await NbdClient.open({ host: '127.0.0.1', port: await listen(server) }, '');
    const all = await c.read(0, disk.length);
    expect(all.length).toBe(disk.length);
    expect(seen).toEqual([`read 0+${NBD_MAX_REQUEST}`, `read ${NBD_MAX_REQUEST}+4096`]);
    await expect(c.write(0, Buffer.from('x'))).rejects.toThrow(/read-only/);
    await c.close();
    const plain = nbdServer(Buffer.alloc(8192, 1), {});
    const p = await NbdClient.open({ host: '127.0.0.1', port: await listen(plain.server) }, '');
    await p.zero(0, 4096);
    expect(plain.seen).toEqual(['write 0+4096']);
    await p.close();
  });

  it('says why when the export is not there, or the server is not NBD', async () => {
    const { server } = nbdServer(Buffer.alloc(512), { exportName: 'vda' });
    const port = await listen(server);
    await expect(NbdClient.open({ host: '127.0.0.1', port }, 'vdb')).rejects.toThrow(/refused the export vdb: no export called vdb/);
    const notNbd = createServer((s) => s.end('HTTP/1.1 400 Bad Request\r\n\r\n'));
    await expect(NbdClient.open({ host: '127.0.0.1', port: await listen(notNbd) }, '')).rejects.toThrow(/Not an NBD server|closed the connection/);
  });
});
