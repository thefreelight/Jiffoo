# Publisher root custody

Only the owner runs these tools. Disconnect the supervised machine by
default. For owner-only 1Password custody, the owner can explicitly choose
connected preparation, restore verification or certificate issuance.
Preparing a key does not activate it, change a trust policy or authorize
issuance. The tool never searches for keys. It reads only the supplied path.

## Before starting

- Verify the host, shell, tools and script against independently trusted
  sources. Disable terminal recording, remote access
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
  share it with a person or agent. Type it directly into the local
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
3. Disconnect the Mac for `generate`, or explicitly choose the connected
   option below. Generate the encrypted candidate and record the public
   SPKI SHA-256 independently. Wait for successful exit.
4. Reconnect if needed. Immediately create an owner-only vault
   [1Password Document](https://support.1password.com/files/) containing
   only the already encrypted `root.pk8.pem`. Never upload a plaintext
   legacy PEM, passphrase or directory. Download the saved Document again
   into a fresh private staging directory. Keep the original intact.
5. Disconnect for `verify`, or use `verify-connected` under the connected
   option. Check the **downloaded file** and compare its public SPKI
   fingerprint with the independent record. On any failure,
   stop and preserve the original offline for investigation. After a match,
   remove only the temporary local candidate and downloaded copies,
   including any transfer copies. Keep the encrypted Document and public
   verification record.
6. For each authorized issuance, download only the encrypted Document to
   fresh private staging. By default, disconnect, run `verify`, compare
   the root fingerprint and stay offline through signing and cleanup.
   Alternatively, explicitly select [connected issuance](#connected-issuance-for-1password).

Public publisher certificates may also be kept as separate Documents in
the owner's vault. Handle those from a separate public workspace outside
the root transfer session. Never attach any private key to a certificate.

### Connected preparation for 1Password

On a trusted FileVault Mac, the owner may accept the additional risk of
remote exposure during generation and the first restore check. A compromised
host can capture the passphrase or key in memory. Confirm exclusive vault
access, secure staging and the precautions above. The tool does not connect
to 1Password or perform the transfer. Use the following commands **separately**
at steps 3 and 5, with absolute paths matching your staging setup. Type
`CONNECTED` at each confirmation prompt. Keep the terminal local and private.

Step 3, before upload:

```bash
/bin/bash tools/owner/prepare-offline-root.sh generate-connected \
  "$STAGING/candidate-01" "$HANDOFF/candidate-01.json"
```

Step 5, after uploading and downloading the Document in step 4:

```bash
/bin/bash tools/owner/prepare-offline-root.sh verify-connected \
  "$STAGING/restore/root.pk8.pem" "$HANDOFF/rechecked.json"
```

The downloaded file must be a single encrypted PKCS#8 PEM produced by
this tool, owned by the operator with mode 0600, in an owner-only 0700
directory. Historical checks with `--original` require offline `verify`.

### Connected issuance for 1Password

For each separately approved certificate, the owner may accept the risk of
remote capture of the key or passphrase during signing on a supervised,
trusted FileVault Mac. Apply the precautions above and confirm exclusive
vault access. Keep remote access, recording and tracing disabled.

1. Verify the publisher ID, display name and publisher public SPKI SHA-256
   over a separate trusted channel. Confirm the expected root fingerprint
   independently against the approved active policy. Keep all test signing
   settings and trust overrides unset.
2. Download the encrypted Document into a new owner-only directory (0700)
   as a single encrypted PKCS#8 PEM (0600). Use a fresh handoff path
   outside that directory. Run the following command, type `CONNECTED`
   and enter the root passphrase directly at the local prompt.

   ```bash
   /bin/bash tools/owner/prepare-offline-root.sh verify-connected \
     "$STAGING/private/root.pk8.pem" "$HANDOFF/issuance-root.json"
   ```

3. Compare the exported public key and fingerprint with the approved root.
   Stop on any mismatch. Use the same checked file in the
   [issuance pipeline](#issuance-after-separate-approval) and enter the
   root passphrase again when prompted. Only the owner handles the root.
   Send only the encrypted Document through 1Password during this session.

## Generate a candidate offline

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

## Check a known key or restored backup offline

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
and active in the reviewed shared build, use the following pipeline
in an interactive Bash session where Node can open a pipe through
`/dev/stdin`. Verify that capability with harmless dummy data first. Stop
if it is unavailable. Never work around it by saving decrypted output.
Set `ROOT_FILE` to the verified encrypted file and `CERTIFICATE_FILE` to a
fresh output path in the protected issuance history. Pass the plaintext
only through the anonymous pipe.

```bash
set +x
set -o pipefail
ulimit -c 0
openssl pkey -in "$ROOT_FILE" -outform PEM |
  node tools/owner/issue-publisher-cert.mjs \
    --publisher-id example-publisher --name "Example Publisher" \
    --public-key "$PUBLISHER_PUBLIC_KEY" --root-private-key /dev/stdin \
    --output "$CERTIFICATE_FILE"
```

Run the pipeline as a unit. Never run the decrypting command alone, redirect
its output to a file or add a logging step. Keep all test overrides unset.
Supply the publisher's independently verified public key. The issuer
rechecks the active trust policy and writes the public certificate and
receipt. Verify the certificate signature with the reviewed verifier.
Require an official root and compare both fingerprints, the publisher
identity and the exact certificate SHA-256 against the approved inputs
and receipt before handoff. Withhold the output on any error.

On success, failure or interruption, close key-handling processes and
remove session-only downloaded key copies. Check for remnants after a
forced exit. Preserve the vault Document, offline originals, certificate
and receipt history. Complete cleanup before reconnecting in offline mode.
See
[OpenSSL key processing](https://docs.openssl.org/3.0/man1/openssl-pkey/)
and the [issuance and recovery procedure](../../docs/publisher-trust.md).
