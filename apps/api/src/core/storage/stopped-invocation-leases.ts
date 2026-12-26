import { escapeIdentifier, type Client } from 'pg';

/** Delete invocation leases after the caller has proved a complete stop on this transaction. */
export function deleteStoppedInvocationLeases(client: Pick<Client, 'query'>, schema: string) {
  return client.query<{ slug: string; token: string; ownerBootNonce: string | null }>(
    `DELETE FROM ${escapeIdentifier(schema)}.plugin_operation_leases WHERE operation LIKE $1 RETURNING slug, token, "ownerBootNonce"`,
    ['plugin-invocation:%'],
  );
}
