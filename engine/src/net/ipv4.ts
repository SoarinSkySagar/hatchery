import dns from 'node:dns';

/**
 * Resolve names over IPv4 only. On some networks a combined A + AAAA lookup (Node's default) waits out a 5 s resolver
 * timeout on every new connection, which made each chain and mirror call take 5-6 s and caused bursts of
 * "fetch failed". Every endpoint the engine talks to has an IPv4 address. Set HATCHERY_DNS_ANY=1 to turn this off.
 */
if (!process.env.HATCHERY_DNS_ANY) {
  const original = dns.lookup;
  const patched = ((hostname: string, options: unknown, callback?: unknown) => {
    if (typeof options === 'function') return original(hostname, { family: 4 }, options as never);
    if (typeof options === 'number') return original(hostname, { family: options || 4 }, callback as never);
    const o = (options ?? {}) as dns.LookupOptions;
    return original(hostname, { ...o, family: o.family || 4 } as never, callback as never);
  }) as typeof dns.lookup;
  dns.lookup = patched;
}
