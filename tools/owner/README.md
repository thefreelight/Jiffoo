# Offline publisher root custody

Only the owner runs this procedure on a supervised, disconnected machine.
Preparing a key does not activate it, change a trust policy or authorize
issuance. The tool never searches for keys. It reads only the supplied path.

## Before starting

- Verify the host, shell, tools and script against independently trusted
  sources. Disconnect networking. Disable terminal recording, remote access
  and shell tracing. Use encrypted or disabled swap.
- Mount encrypted offline media that preserves Unix permissions. Use a
  dedicated owner-only parent directory without inherited sharing ACLs.
  Prepare a separate, empty handoff directory outside the private directory
  on a filesystem supporting hard links. Protect both paths against concurrent
  changes. Never place either under a checkout, cloud sync or shared folder.
- Use Bash 3.2 or newer and OpenSSL 3 or newer. Check `openssl version`.
  If macOS resolves LibreSSL, select an already verified OpenSSL installation
  before disconnecting. For example, use `export PATH="/opt/homebrew/bin:$PATH"`
  only if that directory contains the approved OpenSSL binary.
- Plan secure backup and recovery of the encrypted key and independent
  custody of its long, unique passphrase. Never put a passphrase in an
  argument, environment variable, file or command history.

The confirmation is the operator's attestation. The tool cannot establish
network isolation or disk encryption. Use absolute paths throughout. In the
examples, replace the paths with verified local mount points.

## Generate a candidate

```bash
/bin/bash tools/owner/prepare-offline-root.sh generate \
  /Volumes/Vault/candidate-01 /Volumes/Handoff/candidate-01.json
```

The private directory and public output file must both be new. Type
`OFFLINE` at the prompt and press Return. Both the confirmation and the
passphrase are hidden. The tool disables terminal echo for the session and
restores the saved settings on exit. If the process is forcibly killed,
reset the terminal before entering any further sensitive input.

OpenSSL asks for the passphrase twice to encrypt
the generated Ed25519 key. Re-enter it when OpenSSL reads the resulting
key. The tool exports the public data only after successful decryption.

The owner retains `candidate-01/root.pk8.pem` on encrypted offline storage.
Before generation, the tool checks that the effective user owns the new
directory (0700) and empty regular key file (0600). It requires one link and
checks the file against the open descriptor used for writing. These mode
checks cannot detect all inherited ACLs. The owner must verify that no ACL
grants additional access. A failed check leaves the directory and any empty
placeholder for inspection.

The encrypted PKCS#8
container uses AES-256-CBC and PBKDF2-HMAC-SHA256 with 1,000,000 iterations.
The generator streams the plaintext directly to the encryptor. See the
OpenSSL references for [key generation](https://docs.openssl.org/3.0/man1/openssl-genpkey/)
and [PKCS#8 encryption](https://docs.openssl.org/3.0/man1/openssl-pkcs8/).

On interruption or error, quarantine the new directory. It can contain an
encrypted candidate or an incomplete file. Preserve it and retry with
`verify` at the exact known path. Never overwrite it or transfer an
unverified output. If recovery fails, follow the owner's incident process.

## Check a known key or restored backup

```bash
/bin/bash tools/owner/prepare-offline-root.sh verify \
  /Volumes/Vault/candidate-01/root.pk8.pem /Volumes/Handoff/rechecked.json
```

This reads a regular Ed25519 private PEM file, including a previously held
legacy PEM. An encrypted file prompts for its passphrase. The tool never
rewrites the input. Compare the new handoff with the independently recorded
fingerprint. Test backup recovery before relying on a new candidate.

For the specific task of identifying the original historical root, append
`--original` to the `verify` command. It requires SHA-256
`0b6205db49d17532cbe0b111e9f3887ffd54399effc8f0a36087188c76772a63`.
A mismatch fails without producing a handoff. Matching a historical
fingerprint says nothing about current approval.

## Public handoff

Only take the selected public JSON file out of the offline environment.
Never transfer the entire directory, encrypted key or passphrase. The
handoff contains exactly three fields.

| Field | Representation |
| --- | --- |
| `algorithm` | `Ed25519` |
| `publicKey` | Unpadded base64url of the public SubjectPublicKeyInfo DER |
| `sha256` | Lowercase hexadecimal SHA-256 of the same DER bytes |

Confirm the fingerprint over a second trusted channel. Keep private backups
offline. Follow the [publisher trust procedure](../../docs/publisher-trust.md)
for independent review and policy approval.

## Issuance after separate approval

The issuer consumes a plaintext PEM stream. Only after the root is approved
and active in the reviewed offline shared build, use the following pipeline
in an interactive Bash session where Node can open a pipe through
`/dev/stdin`. Verify that capability with harmless dummy data first. Stop
if it is unavailable. Never work around it by saving decrypted output.

```bash
set +x
set -o pipefail
ulimit -c 0
openssl pkey -in /Volumes/Vault/candidate-01/root.pk8.pem -outform PEM |
  node tools/owner/issue-publisher-cert.mjs \
    --publisher-id example-publisher --name "Example Publisher" \
    --public-key "$PUBLISHER_PUBLIC_KEY" --root-private-key /dev/stdin \
    --output /Volumes/Issuance/example-publisher.json
```

Run the pipeline as a unit. Never run the decrypting command alone, redirect
its output to a file or add a logging step. Keep all test overrides unset.
Supply the publisher's independently verified public key. The issuer
rechecks the active trust policy and writes the public certificate and
receipt. Withhold the output on any error. See
[OpenSSL key processing](https://docs.openssl.org/3.0/man1/openssl-pkey/)
and the [issuance and recovery procedure](../../docs/publisher-trust.md).
