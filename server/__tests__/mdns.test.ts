import { describe, expect, it } from 'vitest';
import { buildServicePacket, encodeDnsName, encodeTxt, isUqMdnsQuery, pickLanIpv4 } from '../mdns.js';

describe('server/mdns', () => {
  it('encodes DNS names as length-prefixed labels with null terminator', () => {
    const buf = encodeDnsName('_uq._tcp.local.');
    expect(buf).toEqual(Buffer.from([
      3, 95, 117, 113,
      4, 95, 116, 99, 112,
      5, 108, 111, 99, 97, 108,
      0,
    ]));
  });

  it('encodes TXT records as length-prefixed key=value strings', () => {
    const buf = encodeTxt({ path: '/', proto: '1' });
    expect(buf.toString('utf8')).toBe('\x06path=/\x07proto=1');
  });

  it('builds a valid authoritative response packet with 4 answer records', () => {
    const pkt = buildServicePacket({ port: 8484, name: 'Living Room', version: '0.29.0', hostIp: '192.168.1.42' });
    expect(pkt.readUInt16BE(2)).toBe(0x8400); // authoritative response
    expect(pkt.readUInt16BE(6)).toBe(4);      // PTR + SRV + TXT + A
    // IPv4 address bytes should be present at end of A record
    expect(pkt.subarray(pkt.length - 4)).toEqual(Buffer.from([192, 168, 1, 42]));
    expect(pkt.toString('latin1')).toContain('ver=0.29.0');
  });

  it('detects _uq._tcp.local queries and ignores responses', () => {
    const qHdr = Buffer.alloc(12);
    qHdr.writeUInt16BE(0x0000, 2); // query
    qHdr.writeUInt16BE(1, 4);      // 1 question
    const query = Buffer.concat([qHdr, encodeDnsName('_uq._tcp.local'), Buffer.from([0, 12, 0, 1])]);
    expect(isUqMdnsQuery(query)).toBe(true);

    const resp = buildServicePacket({ port: 8484, name: 'UQ', hostIp: '10.0.0.5' });
    expect(isUqMdnsQuery(resp)).toBe(false);
  });

  it('picks the first non-internal IPv4 address', () => {
    const ip = pickLanIpv4({
      lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true } as never],
      eth0: [{ address: '192.168.1.20', family: 'IPv4', internal: false } as never],
    });
    expect(ip).toBe('192.168.1.20');
  });
});
