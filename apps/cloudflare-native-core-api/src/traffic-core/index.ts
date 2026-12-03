// The path native plugin modules import the traffic domain from.
//
// A build lists plugin modules into `src/native-modules/<slug>/`, and those modules import the framework's
// files by relative path (`'../../../traffic-core'`). The domain code itself lives in one place — the shared
// package — and #745 moved it there. This file only forwards: it holds no logic of its own, and the
// architecture guards forbid a copy outside `packages/shared/src/domain/traffic`.
export * from '../../../../packages/shared/src/domain/traffic';
