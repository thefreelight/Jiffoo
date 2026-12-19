# Publisher trust and certificate issuance

## Roles and inputs

Only the owner generates, unlocks and uses the Ed25519 root. Work offline
by default. The owner may explicitly select connected preparation,
restore verification or certificate issuance under the conditions below. The publisher holds a
separate Ed25519 package signing key and sends only its base64url SPKI DER
public key, publisher ID and public display name to the owner. Confirm the
identity and key fingerprint through a separate trusted channel. Use public
values only for certificate fields.

Use a reviewed build of the matching shared package and SDK. The owner tool
loads the built shared verifier. Keep test signing and test overrides unset
for release work. A root must be active in that build's trust policy to
issue a certificate. Retiring roots can only validate specific existing ZIP
digests approved by the policy. Revoked roots cannot validate packages.

## Official roots in policy version 2

Both Ed25519 roots are active. Compare the receipt's `signingRootFingerprint`
with the SHA-256 of the intended root's public SPKI DER.

| Root | SHA-256 |
| --- | --- |
| Original | `0b6205db49d17532cbe0b111e9f3887ffd54399effc8f0a36087188c76772a63` |
| Second | `8d869758ee9f1f452fb9550151da08e763fed76cd4b828701661b3dc346294de` |

The `OFFICIAL_ROOT_PUBLIC_KEY` export and official installation records
without a root fingerprint remain tied to the original root. Version 1
verifiers cannot validate a certificate issued by the second root. Upgrade
the verifier before distributing packages signed under that root.

## Root custody

Choose fully offline encrypted media or the
[owner-only 1Password procedure](../tools/owner/README.md#owner-only-1password-custody).
The latter permits a Document in the dedicated `Jiffoo Signing` vault
containing the already encrypted PKCS#8 file. Use a private FileVault Mac
directory excluded from synchronization and backups for temporary storage.
By default reconnect only for ciphertext transfer, then disconnect again.

An owner accepting the risk of remote compromise on a trusted FileVault Mac
may explicitly select `generate-connected` and `verify-connected` for a new
candidate and its first 1Password restore. Immediately transfer only the
verified encrypted file to the owner-only vault. In either mode, download
a fresh copy and verify it against the independently recorded SPKI SHA-256
before removing temporary copies. Preserve the original on failure.
Historical checks with `--original` always require offline verification.
For each separately approved issuance, disconnect before unlocking the
root unless the owner explicitly chooses the
[connected issuance procedure](../tools/owner/README.md#connected-issuance-for-1password).
This option requires a supervised, trusted FileVault Mac, exclusive owner
access to the vault and a fresh encrypted download. A compromised host
can capture the passphrase or unlocked key during signing.

The strong, unique root passphrase exists only in the owner's memory. Never
store it in 1Password, a repository or any other record, or disclose it to
an agent or another person. Forgetting it can permanently prevent further
issuance under this root. Recovering a vault account or a file backup cannot
replace that passphrase. A replacement root requires separate approval.
Public publisher certificates may be retained separately in the vault.

## Issue and record

Use a restricted, backed-up issuance directory on a filesystem supporting
hard links. Keep one directory for the owner's receipt history. Supply a fresh
output name for each issuance.

Keep the issuance history separate from temporary private key storage.
In either mode, use the
[owner's issuance pipeline](../tools/owner/README.md#issuance-after-separate-approval)
to pass the decrypted root directly to the issuer through `/dev/stdin`.
Never create a plaintext key file.

The tool rechecks the serialized certificate against the active trust policy
before writing. It flushes both files, then publishes a receipt before exposing
the certificate. It syncs directory entries on POSIX. A successful run exits
zero with no console output. Transfer only the certificate to the publisher.

The adjacent `<publisherCertificateFingerprint>.receipt.json` contains:

| Field | Meaning |
| --- | --- |
| `schemaVersion` | 1 |
| `issuedAt` | UTC timestamp from the issuing host |
| `publisherId` | Certified publisher ID |
| `publisherCertificateFingerprint` | SHA-256 over the exact certificate bytes including the final newline |
| `publisherPublicKeyFingerprint` | SHA-256 over the publisher's SPKI DER |
| `signingRoot` | `official` for release issuance, `test` for isolated test fixtures |
| `signingRootFingerprint` | SHA-256 over the signing root's SPKI DER |

Digests use lowercase hexadecimal. Receipts contain public metadata only.
Protect the receipt history independently. A receipt is an audit record and
does not establish trust.

Existing paths are never overwritten. A repeated certificate in the same
directory collides with its receipt even under another output name. On error,
withhold the output and reconcile the directory against the audit history.
An interruption between the two links can leave a receipt alone. A late
storage error can leave both files. Check their fingerprints and the failure
cause before recovery. Preserve the evidence.

## Sign and check the artifact

Keep the publisher key outside the package tree. Use the issued certificate
unchanged so its fingerprint matches the receipt.

```sh
jiffoo-plugin pack --input dist/package --output unsigned.zip
jiffoo-plugin sign --input unsigned.zip --certificate publisher.json \
  --key publisher.pem --output signed.zip
jiffoo-plugin verify --input signed.zip --sha256 "$EXPECTED_ZIP_SHA256"
```

Signing verifies the completed ZIP before linking it to the requested output.
Both commands print a JSON report with the artifact SHA-256, publisher ID and
name, certificate fingerprint, root kind and root fingerprint. Compare the
identity and fingerprints with the approved release record. Require
`signingRoot` to be `official` in the release environment.

The signature binds the file listing and content hashes. The optional
`--sha256` also checks exact archive bytes against an independently retained
digest, including ZIP metadata. Verify the downloaded artifact before
installation. Unsigned inputs, invalid signatures and digest mismatches exit
nonzero. Signature verification alone does not establish plugin safety or
compatibility with a target instance.

## Changing the approved roots

1. Require explicit approval for a root change. Verify the new public key's
   SPKI DER fingerprint independently. Keep private material outside source,
   builds, logs and release artifacts. The issuer cannot enroll a root.
2. Introduce the active public key through a reviewed trust-policy change.
   Exercise issuance, signing and verification with isolated fixtures. Ship
   matching verifier builds to issuers, SDK users and consuming runtimes
   before distributing packages from that root. Record the build versions
   and independently verified public fingerprints.
3. Before planned retirement, inventory previously accepted releases and
   collect exact ZIP SHA-256 values from trusted release records. Reissue
   publisher certificates under the replacement root and verify new packages.
   Change the old root to retiring only with the reviewed list of historical
   digests. Verify an approved historical archive and rejection of any new
   certificate or unlisted archive from the retiring root.
4. For compromise, revoke the affected root and distribute the updated policy
   promptly. Do not grandfather artifacts under a compromised key. Inventory
   installed packages separately and review replacement or removal. An
   offline verifier retains its previous policy until its build is updated.
   Never roll back to a version that restores a revoked root.

Retain evidence of the policy change, artifact hashes, affected versions and
verification results. Test overrides are confined to automated tests and
cannot be used to approve a production key.
