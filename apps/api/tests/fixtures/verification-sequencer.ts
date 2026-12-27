import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

export default class VerificationSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const requested = JSON.parse(process.env.JIFFOO_VERIFY_API_ORDER ?? '[]') as string[];
    const byPath = new Map(files.map(file => [
      relative(this.ctx.config.root, file.moduleId).replaceAll('\\', '/'), file,
    ]));
    if (new Set(requested).size !== files.length || requested.length !== files.length
      || requested.some(file => !byPath.has(file))) {
      throw new Error('The diagnostic API order does not match the files Vitest collected.');
    }
    return requested.map(file => byPath.get(file)!);
  }
}
