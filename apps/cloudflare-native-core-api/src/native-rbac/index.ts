// The path native plugin modules import the admin RBAC tables from.
//
// A build lists plugin modules into `src/native-modules/<slug>/`, and those modules import the framework's
// files by relative path (`'../../../native-rbac'`). The tables themselves live in one place — the shared
// package — and #745 moved them there. This file only forwards: it holds no table of its own, and the
// architecture guards forbid one outside `packages/shared/src/domain/rbac`.
export * from '../../../../packages/shared/src/domain/rbac';
