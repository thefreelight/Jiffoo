# Install Jiffoo Self-Hosted

This guide is prepared for the independent Docker Compose release channel,
version `1.0.154`. Use it when the corresponding release bundle is available
from the approved release channel. The new channel does not use the legacy
installer, image feed, or automatic updater. An existing legacy installation
cannot be converted in place with this guide.

## What you need

- One Linux amd64 host with Docker Engine and Docker Compose v2.24.4 or newer,
  including Compose support for `!reset`. The production bundle targets Linux
  amd64; the Windows QA environment is not a supported production host.
- Separate HTTPS hosts for Admin and Shop, DNS, matching TLS certificate and
  key files readable by UID 1000, an unused local HTTPS port and an available
  Compose subnet. The included PostgreSQL, Redis and S3-compatible storage are
  private to the project. Route your HTTPS ingress to the loopback edge.
- The approved `release.json`, `release-evidence.json` and
  `jiffoo-core-v1.0.154-569c313a5465.tar.gz`. During review, obtain these from
  the authorized draft and use the granted registry access. An unpublished
  draft or private registry image cannot be consumed anonymously.

The source for this candidate is
`569c313a546516d079ef82718e86d80e638dc398`. Compare the draft or published
asset hashes to the independently reviewed evidence before extraction. The
checksum catches different bytes; obtain the expected value from the authorized
release record, not from an unverified copy of the bundle.

## Verify and start a new project

From the directory containing the three downloaded files, use Linux `sh`,
`jq`, `sha256sum`, and `tar`:

```sh
set -eu
umask 077
source_commit=569c313a546516d079ef82718e86d80e638dc398
bundle=jiffoo-core-v1.0.154-569c313a5465.tar.gz
test "$(jq -er '.sourceCommit' release-evidence.json)" = "$source_commit"
test "$(jq -er '.sourceCommit' release.json)" = "$source_commit"
test "$(jq -er '.version' release.json)" = 1.0.154
printf '%s  %s\n' "$(jq -er '.bundleSha256' release-evidence.json)" "$bundle" | sha256sum -c -
printf '%s  %s\n' "$(jq -er '.manifestSha256' release-evidence.json)" release.json | sha256sum -c -
mkdir -- jiffoo-self-hosted-1.0.154
tar -xzf "$bundle" -C jiffoo-self-hosted-1.0.154
cmp release.json jiffoo-self-hosted-1.0.154/release.json
cd jiffoo-self-hosted-1.0.154
sh bin/jiffoo-host verify "$PWD" "$source_commit"
cp deploy/compose/.env.example deploy/compose/.env
chmod 600 deploy/compose/.env
```

The verifier pulls the immutable image references from the manifest and
checks the Linux amd64 platform, image labels and hashes of the deployment
files. Stop on any failure. Do not edit the manifest or the bundled Compose
files to make a local image or a mutable tag pass.

Edit only the new `deploy/compose/.env`. Replace the example values with
your project name, distinct secrets, chosen bucket, HTTPS origins, absolute
TLS paths, edge port and exact source SHA. The [operator guide](operator-guide.md#first-deployment)
explains the required secret formats and TLS setup. Set
`EXTENSION_MARKETPLACE_URL=` and `EXTENSION_TEST_SIGNING_MODE=false`;
leave the test root unset. Marketplace is not part of this release.

Set `project` to your configured, unused Compose project name. Start from
new named volumes:

```sh
project=jiffoo-store
docker compose -p "$project" --env-file deploy/compose/.env \
  -f deploy/compose/compose.yml -f deploy/compose/compose.release.yml \
  up -d --no-build --wait --wait-timeout 600 edge
docker compose -p "$project" --env-file deploy/compose/.env \
  -f deploy/compose/compose.yml -f deploy/compose/compose.release.yml ps -a
```

Open Admin over HTTPS, complete first-time administrator setup, and sign in.
Visit Shop separately. Check Admin System health and Compose: both APIs and
both Workers should be healthy and the initialization tasks should have
exited successfully. Confirm the version and revision in Admin. A reachable
Shop homepage alone does not prove Worker health.

## Add plugins and themes by ZIP

- **Plugin:** In Admin, open **Appearance & extensions → Plugins → Upload
  plugin**. Choose the compatible `.zip` from the publisher you trust and
  select **Check package**. Review the slug, version, publisher/trust status,
  permissions and database plan. Confirm the exact slug and any authorized
  database change requested by the preview. The plugin starts disabled.
  Configure the required settings in its detail page, then enable it and
  verify it is active. A locally admitted unsigned package remains unsigned;
  the upload does not certify the publisher. Do not enable test signing to
  install a package or bypass a refusal.
- **Theme:** In Admin, open **Appearance & extensions → Themes → Upload
  theme**. Use a compatible data-only ZIP for the intended Shop or Admin
  target, review the unsigned trust confirmation, then install and activate
  it from the matching tab. Open the target surface again to confirm the
  result. Keep the previous theme available for restoration. Do not add
  executable files or arbitrary stylesheets to a theme ZIP.

If a package is invalid, incompatible, or does not match its declared trust
status, keep the current installation and obtain a corrected ZIP from the
publisher. Do not change trust settings to proceed. A payment plugin must
have separately verified provider configuration before it is enabled on a
store that can accept payments.

## Protect data and upgrade deliberately

Keep the verified release bundle and immutable image references, and create
an off-host backup during a maintenance window. Use the [backup and
restore instructions](operator-guide.md#backup); the backup contains data and
secrets and does not include Docker images. Verify the backup hash, preserve
the previous volumes, and rehearse restore before relying on it.

For a later native update, follow the [operator update procedure](operator-guide.md#update)
only after confirming that the installed release matches its recorded
manifest and migration inventory. Review the plan digest and the prior-release
backup. After a migration has committed, or its outcome is unknown, restore
the verified backup into fresh volumes rather than starting old application
images on migrated data.

Do not point an existing legacy installation or its updater at this bundle.
The legacy and new migration lines and deployment layouts are different;
moving existing data requires a separately approved migration and recovery
plan. Leave the legacy installation and update URLs as they are.
