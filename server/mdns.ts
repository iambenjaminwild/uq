import dgram from 'node:dgram';
import os from 'node:os';

export const MDNS_ADDR = '224.0.0.251';
export const MDNS_PORT = 5353;
export const UQ_SERVICE_TYPE = '_uq._tcp.local';

export interface MdnsOptions {
  port: number;
  name?: string;
  version?: string;
  hostIp?: string;
}

/** Pick the first non-internal IPv4 address for LAN mDNS A-records. */
export function pickLanIpv4(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string | null {
  for (const list of Object.values(interfaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal && info.address) {
        return info.address;
      }
    }
  }
  return null;
}

/** Encode a dot-separated DNS name into length-prefixed labels ending in 0x00. */
export function encodeDnsName(name: string): Buffer {
  const parts = name.replace(/\.$/, '').split('.').filter(Boolean);
  const chunks: Buffer[] = [];
  for (const p of parts) {
    const b = Buffer.from(p, 'utf8').subarray(0, 63);
    chunks.push(Buffer.from([b.length]), b);
  }
  chunks.push(Buffer.from([0]));
  return Buffer.concat(chunks);
}

/** Encode a DNS TXT record RDATA buffer from key=value pairs. */
export function encodeTxt(entries: Record<string, string>): Buffer {
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(entries)) {
    const raw = Buffer.from(`${k}=${v}`, 'utf8').subarray(0, 255);
    chunks.push(Buffer.from([raw.length]), raw);
  }
  return chunks.length ? Buffer.concat(chunks) : Buffer.from([0]);
}

function dnsRecord(name: string, type: number, cls: number, ttl: number, rdata: Buffer): Buffer {
  const n = encodeDnsName(name);
  const hdr = Buffer.alloc(10);
  hdr.writeUInt16BE(type, 0);
  hdr.writeUInt16BE(cls, 2);
  hdr.writeUInt32BE(ttl, 4);
  hdr.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([n, hdr, rdata]);
}

function sanitizeLabel(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'UltraQueue';
}

/** Build an unsolicited/response mDNS packet announcing `_uq._tcp.local`. */
export function buildServicePacket(opts: MdnsOptions): Buffer {
  const safeName = sanitizeLabel(opts.name || os.hostname() || 'UltraQueue');
  const instance = `UQ-${safeName}.${UQ_SERVICE_TYPE}`;
  const hostFqdn = `${safeName.toLowerCase()}.local`;
  const ip = opts.hostIp || pickLanIpv4() || '127.0.0.1';
  const ipBytes = Buffer.from(ip.split('.').map(n => Number(n) & 0xff));
  const ttl = 120;

  const header = Buffer.alloc(12);
  header.writeUInt16BE(0x8400, 2); // standard response, authoritative
  header.writeUInt16BE(4, 6);      // 4 answer records (PTR, SRV, TXT, A)

  // PTR _uq._tcp.local -> UQ-<host>._uq._tcp.local
  const ptr = dnsRecord(UQ_SERVICE_TYPE, 12, 1, ttl, encodeDnsName(instance));

  // SRV UQ-<host>._uq._tcp.local -> <host>.local:<port>
  const srvHdr = Buffer.alloc(6);
  srvHdr.writeUInt16BE(0, 0); // priority
  srvHdr.writeUInt16BE(0, 2); // weight
  srvHdr.writeUInt16BE(opts.port & 0xffff, 4);
  const srv = dnsRecord(instance, 33, 0x8001, ttl, Buffer.concat([srvHdr, encodeDnsName(hostFqdn)]));

  // TXT UQ-<host>._uq._tcp.local
  const txt = dnsRecord(instance, 16, 0x8001, ttl, encodeTxt({
    name: opts.name || 'UltraQueue',
    path: '/',
    ver: opts.version || '0',
    proto: '1',
  }));

  // A <host>.local -> IPv4
  const aRec = dnsRecord(hostFqdn, 1, 0x8001, ttl, ipBytes.length === 4 ? ipBytes : Buffer.from([127, 0, 0, 1]));

  return Buffer.concat([header, ptr, srv, txt, aRec]);
}

/** Check if an incoming DNS query packet asks for `_uq._tcp.local` or `_services._dns-sd._udp.local`. */
export function isUqMdnsQuery(msg: Buffer): boolean {
  if (msg.length < 12) return false;
  const flags = msg.readUInt16BE(2);
  if ((flags & 0x8000) !== 0) return false; // ignore responses
  const qd = msg.readUInt16BE(4);
  if (qd === 0) return false;
  const lower = msg.toString('latin1').toLowerCase();
  return lower.includes('\x03_uq\x04_tcp\x05local') || lower.includes('\x09_services\x07_dns-sd\x04_udp\x05local');
}

export interface MdnsHandle {
  stop: () => void;
}

/** Start advertising `_uq._tcp.local` on the LAN (UDP 224.0.0.251:5353).
 *  Gracefully returns a no-op handle if disabled (`UQ_MDNS=0`) or multicast is unavailable. */
export function startMdnsAdvertiser(opts: MdnsOptions): MdnsHandle {
  if (process.env.UQ_MDNS === '0') return { stop: () => {} };
  const hostIp = opts.hostIp || pickLanIpv4();
  if (!hostIp) return { stop: () => {} };

  let socket: dgram.Socket | null = null;
  let timer: NodeJS.Timeout | null = null;
  const packet = buildServicePacket({ ...opts, hostIp });

  const stop = () => {
    if (timer) { clearInterval(timer); timer = null; }
    if (socket) {
      try { socket.close(); } catch { /* ignore */ }
      socket = null;
    }
  };

  try {
    socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('error', () => { stop(); });
    socket.on('message', (msg) => {
      if (isUqMdnsQuery(msg) && socket) {
        try { socket.send(packet, MDNS_PORT, MDNS_ADDR); } catch { /* ignore */ }
      }
    });
    socket.bind(MDNS_PORT, () => {
      try {
        socket?.addMembership(MDNS_ADDR);
        socket?.setMulticastTTL(255);
        socket?.setMulticastLoopback(true);
        socket?.send(packet, MDNS_PORT, MDNS_ADDR);
        console.log(`[mdns] advertising ${UQ_SERVICE_TYPE} at ${hostIp}:${opts.port}`);
      } catch {
        stop();
      }
    });
    // Periodic announcement so newly booted TVs see the host immediately
    timer = setInterval(() => {
      try { socket?.send(packet, MDNS_PORT, MDNS_ADDR); } catch { /* ignore */ }
    }, 60_000);
    timer.unref?.();
  } catch {
    stop();
  }

  return { stop };
}
