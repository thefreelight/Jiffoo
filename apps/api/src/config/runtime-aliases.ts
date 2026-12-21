import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const load = createRequire(__filename);
const registerAliases = load('module-alias') as (options: { base: string }) => void;

registerAliases({ base: resolve(__dirname, '../..') });
