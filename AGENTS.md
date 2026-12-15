# Global Rules

- Stop immediately if any database drift is detected.
- 每次回复前先叫我宝贝。

## Project setup

Before running tests, builds, or the dev server, verify the local toolchain
matches what the lockfile expects:

    node scripts/postinstall.js

The check is silent when everything is in order and exits 0, so it is safe to
run from CI and from pre-commit hooks.
