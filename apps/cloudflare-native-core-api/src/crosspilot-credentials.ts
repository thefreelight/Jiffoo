import { encryptNativeUserSecret, decryptNativeUserSecret, type PluginSettingsEnv } from './plugin-settings';

type Input = Record<string, unknown>;
function required(value: unknown) {
  if (typeof value !== 'string' || value.trim().length < 3 || value.length > 512 || /[\s\x00-\x1f]/.test(value))
    throw Error('Invalid carrier credentials');
  return value;
}
function fields(provider: string, input: Input): Input {
  if (provider === 'kuaidi100')
    return {
      kuaidi100Key: required(input.kuaidi100Key),
      kuaidi100Secret: required(input.kuaidi100Secret),
      ...(input.kuaidi100Customer ? { kuaidi100Customer: required(input.kuaidi100Customer) } : {}),
      kuaidi100Enabled: true,
    };
  if (provider === 'yunyang')
    return {
      yunyangAppId: required(input.yunyangAppId),
      yunyangAppKey: required(input.yunyangAppKey),
      yunyangEnabled: true,
    };
  throw Error('Unsupported provider');
}

export async function changeCarrier(env: PluginSettingsEnv, owner: string, input: Input) {
  const provider = String(input.provider);
  if (!['kuaidi100', 'yunyang'].includes(provider)) return 400;
  const remove = input.action === 'removeCredentials';
  let encrypted = '';
  if (!remove) {
    let config;
    try {
      config = fields(provider, input);
    } catch {
      return 400;
    }
    encrypted = JSON.stringify(await encryptNativeUserSecret(env, JSON.stringify({ owner, provider, config })));
  }
  // Keep the signing key stable while a booking is awaiting a callback.
  const allowed = `NOT EXISTS(SELECT 1 FROM crosspilot_pickups WHERE owner_id=?1 AND provider=?2 AND state IN ('submitting','waiting','uncertain'))`;
  const query = remove
    ? `DELETE FROM crosspilot_personal_carriers WHERE owner_id=?1 AND provider=?2 AND ${allowed} RETURNING provider`
    : `INSERT INTO crosspilot_personal_carriers(owner_id,provider,encrypted_config) SELECT ?1,?2,?3 WHERE ${allowed}
 ON CONFLICT(owner_id,provider) DO UPDATE SET encrypted_config=excluded.encrypted_config,updated_at=CURRENT_TIMESTAMP RETURNING provider`;
  const result = await env.DB.prepare(query)
    .bind(owner, provider, ...(remove ? [] : [encrypted]))
    .first();
  return result ? 200 : 409;
}
export async function personalCarriers(env: PluginSettingsEnv, owner: string) {
  const { results } = await env.DB.prepare(
    'SELECT provider, encrypted_config FROM crosspilot_personal_carriers WHERE owner_id=?',
  )
    .bind(owner)
    .all<{ provider: string; encrypted_config: string }>();
  const config: Input = { mode: 'live' };
  for (const row of results) {
    const data = JSON.parse(await decryptNativeUserSecret(env, JSON.parse(row.encrypted_config)));
    if (data.owner !== owner || data.provider !== row.provider) throw Error('Invalid carrier owner');
    Object.assign(config, fields(row.provider, data.config));
  }
  return config;
}
