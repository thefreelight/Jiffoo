# Offline publisher root custody

Only the owner runs these tools. Disconnect the supervised machine for
generation, unlocking, verification and issuance. The optional 1Password
transfer window is restricted to encrypted key files.
Preparing a key does not activate it, change a trust policy or authorize
issuance. The tool never searches for keys. It reads only the supplied path.

## Before starting

- Verify the host, shell, tools and script against independently trusted
  sources. Disconnect networking. Disable terminal recording, remote access
  and shell tracing. Use encrypted or disabled swap.
- For fully offline custody, mount encrypted media that preserves Unix
  permissions. Keep the encrypted key and its recovery copies offline.
  For 1Password custody, use the temporary storage described below.
  In both modes choose a dedicated owner-only parent directory without
  inherited sharing ACLs.
  Prepare a separate, empty handoff directory outside the private directory
  on a filesystem supporting hard links. Protect both paths against concurrent
  changes. Never place either under a checkout, cloud sync or shared folder.
- Use Bash 3.2 or newer and OpenSSL 3 or newer. Check `openssl version`.
  If macOS resolves LibreSSL, select an already verified OpenSSL installation
  before disconnecting. For example, use `export PATH="/opt/homebrew/bin:$PATH"`
  only if that directory contains the approved OpenSSL binary.
- Use a long, strong, unique passphrase known only to the owner. Keep it
  **only in memory**. Never save it in 1Password, source control, notes,
  files, arguments, environment variables, shell history or chat. Never
  share it with a person or agent. Type it directly into the offline
  terminal. If forgotten, even a verified backup can become unusable.
  Further issuance may require a separately approved root replacement.

The confirmation is the operator's attestation. The tool cannot establish
network isolation or disk encryption. Use absolute paths throughout. In the
examples, substitute the verified absolute paths for the selected mode.

## Owner-only 1Password custody

1. Establish a separate `Jiffoo Signing` vault accessible solely to the
   owner. Check access before every transfer. Do not share the vault,
   create item links or grant agents, integrations or service accounts
   access. If exclusive custody cannot be confirmed, use offline media.
2. On a FileVault Mac, verify that disk encryption is active. Prepare
   private local staging directories outside source trees and shared
   folders. Ensure they are excluded from file synchronization and all
   backups before generating or downloading anything. Keep the public
   handoff and the issuance history separate from staging.
3. Disconnect the Mac. Generate the encrypted candidate as described below.
   Record the public SPKI SHA-256 independently. Finish all key operations
   and close the issuing and decryption processes before reconnecting.
4. Reconnect only to transfer ciphertext. In the owner-only vault, create a
   [1Password Document](https://support.1password.com/files/) containing
   only the already encrypted `root.pk8.pem`. Never upload a plaintext
   legacy PEM, passphrase or directory. Download the saved Document again
   into a fresh private staging directory. Keep the original intact.
5. Disconnect. Run `verify` on the **downloaded file** and compare its
   public SPKI fingerprint with the independent record. On any failure,
   stop and preserve the original offline for investigation. After a match,
   remove only the temporary local candidate and downloaded copies,
   including any transfer copies. Keep the encrypted Document and public
   verification record.
6. For later use, download only the encrypted Document to fresh private
   staging. Disconnect before unlocking it. Repeat the fingerprint check
   before each authorized issuance session. Close the processes and remove
   the verified temporary key copy before reconnecting.

Public publisher certificates may also be kept as separate Documents in
the owner's vault. Handle those from a separate public workspace outside
the root transfer session. Never attach any private key to a certificate.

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

The tool writes `candidate-01/root.pk8.pem` to the chosen encrypted storage.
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

Give reviewers only the selected public JSON file. Never include the
directory, encrypted key or passphrase in a public handoff. The handoff
contains exactly three fields.

| Field | Representation |
| --- | --- |
| `algorithm` | `Ed25519` |
| `publicKey` | Unpadded base64url of the public SubjectPublicKeyInfo DER |
| `sha256` | Lowercase hexadecimal SHA-256 of the same DER bytes |

Confirm the fingerprint over a second trusted channel. Follow the [publisher trust procedure](../../docs/publisher-trust.md)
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
