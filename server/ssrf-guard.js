import dns from 'node:dns/promises';
import ipaddr from 'ipaddr.js';

export class SecurityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SecurityError';
  }
}

/**
 * Validates a target URL against SSRF and protocol restrictions.
 * Ensures that:
 * 1. Protocol is strictly http: or https:
 * 2. Hostname resolves to public IP addresses only (no private, loopback, link-local, cloud metadata).
 *
 * @param {string} rawUrl - The user-supplied URL.
 * @returns {Promise<{ url: URL, resolvedIps: string[] }>} Validated URL and resolved IPs.
 */
export async function validateTargetUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new SecurityError('Invalid or empty URL provided');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (err) {
    throw new SecurityError(`Malformed URL: ${err.message}`);
  }

  // 1. Protocol Whitelisting
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SecurityError(`Unsupported protocol "${parsed.protocol}". Only HTTP and HTTPS are permitted.`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, ''); // strip IPv6 brackets if present

  if (!hostname) {
    throw new SecurityError('URL must include a valid hostname.');
  }

  // 2. Resolve Hostname to IP addresses
  let ips = [];
  if (ipaddr.isValid(hostname)) {
    ips = [hostname];
  } else {
    try {
      const records = await dns.lookup(hostname, { all: true });
      if (!records || records.length === 0) {
        throw new SecurityError(`Could not resolve hostname: ${hostname}`);
      }
      ips = records.map((r) => r.address);
    } catch (dnsErr) {
      if (dnsErr instanceof SecurityError) throw dnsErr;
      throw new SecurityError(`DNS resolution failed for "${hostname}": ${dnsErr.message}`);
    }
  }

  // 3. Inspect each IP for private / internal / metadata ranges
  for (const ip of ips) {
    let parsedIp;
    try {
      parsedIp = ipaddr.parse(ip);
    } catch {
      throw new SecurityError(`Invalid IP format encountered: ${ip}`);
    }

    // Handle IPv4-mapped IPv6 addresses (e.g., ::ffff:127.0.0.1)
    if (parsedIp.kind() === 'ipv6' && parsedIp.isIPv4MappedAddress()) {
      parsedIp = parsedIp.toIPv4Address();
    }

    const range = parsedIp.range();

    // In ipaddr.js, only 'unicast' indicates standard publicly routable address
    if (range !== 'unicast') {
      throw new SecurityError(
        `Target IP address "${ip}" is not permitted (blocked range: ${range}). SSRF protection active.`
      );
    }
  }

  return { url: parsed, resolvedIps: ips };
}
