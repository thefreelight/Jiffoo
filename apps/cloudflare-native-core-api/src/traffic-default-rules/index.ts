// The path native plugin modules import the default traffic rules from.
//
// A build lists plugin modules into `src/native-modules/<slug>/`, and those modules import the framework's
// files by relative path (`'../../../traffic-default-rules'`). The rules themselves live in one place — the
// shared package — and #745 moved them there. This file only forwards: it holds no rule of its own, and the
// architecture guards forbid a copy outside `packages/shared/src/domain/traffic`.
export * from '../../../../packages/shared/src/domain/traffic';
