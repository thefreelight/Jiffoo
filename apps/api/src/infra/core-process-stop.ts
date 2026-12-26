import { escapeIdentifier, type Client } from 'pg';

/** Record the complete-stop proof on the operator's fenced transaction. */
export async function recordCompleteStop(client: Pick<Client, 'query'>, schema: string, proof: { requestId: string; actorId: string; evidenceDigest: string }): Promise<void> {
  await client.query(
    `UPDATE ${escapeIdentifier(schema)}.core_processes SET state = 'DEAD_CONFIRMED', "deathConfirmedAt" = clock_timestamp() AT TIME ZONE 'UTC', "deathProof" = $1::jsonb`,
    [JSON.stringify(proof)],
  );
}
