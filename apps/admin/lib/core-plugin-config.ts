import { parsePluginConfigSchema } from 'shared/src/extensions/plugin-config-schema';
import type { PluginConfigSchema } from '@/components/plugins/plugin-config-utils';

/** Translate the Core package schema into fields consumed by the shared settings form. */
export function corePluginConfigFields(raw: unknown): PluginConfigSchema | undefined {
  if (raw === undefined || raw === null) return undefined;
  const { schema } = parsePluginConfigSchema(raw);
  if (!schema) return undefined;
  const required = new Set(schema.required);
  return Object.fromEntries(Object.entries(schema.properties).map(([key, descriptor]) => [key, {
    type: descriptor.sensitive ? 'secret' : descriptor.type,
    label: descriptor.title,
    description: descriptor.description,
    required: required.has(key),
    enum: descriptor.sensitive ? undefined : descriptor.enum,
    placeholder: !descriptor.sensitive && descriptor.default !== undefined ? String(descriptor.default) : undefined,
    minimum: descriptor.minimum,
    maximum: descriptor.maximum,
    minLength: descriptor.minLength,
    maxLength: descriptor.maxLength,
  }]));
}
