import { progressPrefix } from './verify-run-support.mjs';

// This reporter is additive. The normal Vitest reporters and CI JSON are still
// the source of truth for the verification verdict and catalogue coverage.
export default class VerificationProgress {
  constructor({ write = line => console.log(line), now = () => performance.now() } = {}) {
    this.write = write;
    this.now = now;
  }

  onTestRunStart(specifications) {
    this.started = this.now();
    this.total = specifications.length;
    this.files = new Map();
    this.running = new Map();
    this.counts = { passed: 0, failed: 0, skipped: 0, pending: 0 };
    this.fileCounts = { passed: 0, failed: 0, skipped: 0 };
    this.report(`selected ${this.total} files; ${this.progress()}`);
  }

  onTestModuleStart(module) {
    this.running.set(module.id, this.now());
    this.report(`file start ${JSON.stringify(module.relativeModuleId)}; ${this.progress()}`);
  }

  onTestModuleEnd(module) {
    const state = module.state();
    if (!['passed', 'failed', 'skipped'].includes(state) || this.files.has(module.id)) return;
    const name = module.relativeModuleId;
    const started = this.running.get(module.id);
    const duration = started === undefined ? null : this.now() - started;
    this.running.delete(module.id);
    this.files.set(module.id, { name, state, duration });
    this.fileCounts[state]++;
    for (const test of module.children.allTests()) this.counts[test.result().state]++;
    this.report(`file ${state} ${JSON.stringify(name)}; duration=${duration === null ? 'unknown' : this.seconds(duration)}; ${this.progress()}`);
  }

  onTestRunEnd(modules, errors, reason) {
    if (!this.files) this.onTestRunStart([]);
    // A collection failure or skip may not have emitted a start event.
    for (const module of modules) this.onTestModuleEnd(module);
    this.report(`run ${reason}; ${this.progress()}; unhandled errors=${errors.length}`);
    const slow = [...this.files.values()].filter(file => file.duration !== null)
      .sort((a, b) => b.duration - a.duration).slice(0, 5);
    if (slow.length) this.report(`slowest files: ${slow.map(file => `${this.seconds(file.duration)} ${JSON.stringify(file.name)}`).join('; ')}`);
  }

  seconds(duration) { return `${(duration / 1000).toFixed(2)}s`; }

  progress() {
    const { passed, failed, skipped, pending } = this.counts;
    return `elapsed=${this.seconds(this.now() - this.started)}; files=${this.files.size}/${this.total} completed, ${this.total - this.files.size} remaining (${this.fileCounts.passed} passed, ${this.fileCounts.failed} failed, ${this.fileCounts.skipped} skipped); tests=${passed} passed, ${failed} failed, ${skipped} skipped, ${pending} pending`;
  }

  report(line) { this.write(progressPrefix + line); }
}
