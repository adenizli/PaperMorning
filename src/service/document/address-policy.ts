import { BlockList, isIP } from 'net';
import { DocumentFetchError } from './document.types';

/**
 * SSRF guard for document downloads. Only public unicast addresses may be contacted: loopback,
 * private, link-local (cloud metadata 169.254.169.254), carrier-grade NAT, multicast, reserved,
 * documentation and IPv4-mapped/translated IPv6 forms of those are refused. The check runs on the
 * address the socket actually connects to (see SafeDocumentFetcher's lookup), so DNS rebinding
 * between "check" and "connect" is not possible.
 */
const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv6');
}

/** True only for a public unicast address (IPv4-mapped IPv6 is judged as the IPv4 it maps). */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !BLOCKED.check(address, 'ipv4');
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return isPublicAddress(mapped[1]);
    // Hex form of a mapped address ("::ffff:7f00:1").
    const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1], 16);
      const lo = parseInt(hexMapped[2], 16);
      return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return !BLOCKED.check(address, 'ipv6');
  }
  return false;
}

export interface UrlPolicy {
  protocols: readonly string[];
  /** Allowed explicit ports; the protocol's default port is always allowed. */
  ports: readonly number[];
  /** Address check (public unicast by default; tests may allow one loopback test server). */
  isAllowedAddress: (address: string) => boolean;
}

export const DEFAULT_URL_POLICY: UrlPolicy = {
  protocols: ['https:'],
  ports: [],
  isAllowedAddress: isPublicAddress,
};

const MAX_URL_LENGTH = 2048;

/** Parses and vets a URL before any connection: scheme, credentials, port and IP literals. */
export function assertFetchableUrl(raw: string, policy: UrlPolicy = DEFAULT_URL_POLICY): URL {
  if (raw.length > MAX_URL_LENGTH) throw new DocumentFetchError('BLOCKED', 'URL is too long');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DocumentFetchError('BLOCKED', 'URL is not valid');
  }
  if (!policy.protocols.includes(url.protocol)) {
    throw new DocumentFetchError('BLOCKED', `Scheme ${url.protocol} is not allowed`);
  }
  if (url.username || url.password) {
    throw new DocumentFetchError('BLOCKED', 'URLs with credentials are not allowed');
  }
  if (url.port && !policy.ports.includes(Number(url.port))) {
    throw new DocumentFetchError('BLOCKED', `Port ${url.port} is not allowed`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new DocumentFetchError('BLOCKED', `Host ${host || '(empty)'} is not allowed`);
  }
  // IP literals never go through DNS lookup, so they are checked here.
  if (isIP(host) && !policy.isAllowedAddress(host)) {
    throw new DocumentFetchError('BLOCKED', `Address ${host} is not a public address`);
  }
  return url;
}
