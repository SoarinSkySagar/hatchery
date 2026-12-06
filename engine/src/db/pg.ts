/**
 * Connection settings for `pg` from a Postgres URL. `sslmode=require` (Neon's URLs) turns TLS on with certificate
 * checks (Neon's certificates are public). The parameter is taken out of the URL so pg does not reinterpret it.
 */
export function pgConfig(url: string): { connectionString: string; ssl: false | { rejectUnauthorized: boolean } } {
  const u = new URL(url);
  const mode = u.searchParams.get('sslmode');
  u.searchParams.delete('sslmode');
  const ssl = mode && mode !== 'disable' && mode !== 'allow' ? { rejectUnauthorized: true } : false;
  return { connectionString: u.toString(), ssl };
}

/**
 * The URL for the connection that holds the advisory locks. A session lock needs a session: Neon's pooled hosts
 * (`<endpoint>-pooler.<region>...`, PgBouncer in transaction mode) do not keep one, so the lock goes to the direct host.
 */
export function lockUrl(url: string): string {
  const u = new URL(url);
  const direct = u.hostname.replace(/^([^.]+)-pooler\./, '$1.');
  if (direct === u.hostname) return url;
  u.hostname = direct;
  return u.toString();
}
