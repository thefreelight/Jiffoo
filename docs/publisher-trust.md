# Publisher trust and offline issuance

## Roles and inputs

The owner keeps the Ed25519 root private key offline. The publisher holds a
separate Ed25519 package signing key and sends only its base64url SPKI DER
public key, publisher ID and public display name to the owner. Confirm the
identity and key fingerprint through a separate trusted channel. Use public
values only for certificate fields.

Use a reviewed build of the matching shared package and SDK. The owner tool
loads the built shared verifier. Keep test signing and test overrides unset
for release work. A root must be active in that build's trust policy to
issue a certificate. Retiring roots can only validate specific existing ZIP
digests approved by the policy. Revoked roots cannot validate packages.

## Issue and record

Use a restricted, backed-up issuance directory on a filesystem supporting
hard links. Keep one directory for the owner's receipt history. Supply a fresh
output name for each issuance.

```sh
node tools/owner/issue-publisher-cert.mjs \
  --publisher-id example-publisher --name "Example Publisher" \
  --public-key "$PUBLISHER_PUBLIC_KEY" --root-private-key "$ROOT_KEY_PATH" \
  --output "$ISSUANCE_DIR/example-publisher.json"
```

The tool rechecks the serialized certificate against the active trust policy
before writing. It flushes both files, then publishes a receipt before exposing
the certificate. It syncs directory entries on POSIX. A successful run exits
zero with no console output. Transfer only the certificate to the publisher.

The adjacent `<publisherCertificateFingerprint>.receipt.json` contains:

| Field | Meaning |
| --- | --- |
| `schemaVersion` | 1 |
| `issuedAt` | UTC timestamp from the offline host |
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
