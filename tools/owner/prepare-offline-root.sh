#!/bin/bash
# Bash 3.2+, OpenSSL 3+. Private keys never enter shell variables.
set +x
set -euo pipefail
set -C
umask 077
ulimit -c 0
export LC_ALL=C

stop_offline_root() {
  printf '%s\n' "$1" >&2
  exit 1
}

usage_offline_root() {
  stop_offline_root 'Usage: prepare-offline-root.sh generate NEW_PRIVATE_DIR NEW_PUBLIC_JSON | verify KNOWN_PRIVATE_PEM NEW_PUBLIC_JSON [--original]'
}

[[ $# -eq 3 || $# -eq 4 ]] || usage_offline_root
operation=$1
source_path=$2
handoff=$3
[[ $source_path == /* && $handoff == /* && $handoff != */ ]] || usage_offline_root
[[ $source_path != *[[:cntrl:]]* && $handoff != *[[:cntrl:]]* ]] || usage_offline_root
case "$operation" in
  generate)
    [[ $# -eq 3 && $source_path != */ ]] || usage_offline_root
    [[ ! -e $source_path && ! -L $source_path ]] || stop_offline_root 'Private directory must be new.'
    ;;
  verify)
    [[ $# -eq 3 || ${4:-} == --original ]] || usage_offline_root
    [[ -f $source_path && ! -L $source_path ]] || stop_offline_root 'Specify a regular private key file.'
    ;;
  *) usage_offline_root ;;
esac

public_parent=${handoff%/*}
public_parent=${public_parent:-/}
[[ -d $public_parent && ! -e $handoff && ! -L $handoff && $source_path != "$handoff" ]] ||
  stop_offline_root 'Specify a new handoff file in an existing directory.'
# Compare physical directories, including paths reached via symlinked parents.
# All parents must already exist so the handoff cannot land inside a newly
# created private directory.
public_parent=$(cd -P "$public_parent" && pwd -P)
handoff=${public_parent%/}/${handoff##*/}
source_parent=${source_path%/*}
source_parent=$(cd -P "${source_parent:-/}" && pwd -P)
source_path=${source_parent%/}/${source_path##*/}
if [[ $operation == generate ]]; then
  private_directory=$source_path
  key=$private_directory/root.pk8.pem
  [[ $handoff != "$private_directory" ]] || stop_offline_root 'Handoff overlaps the private directory.'
else
  private_directory=$source_parent
  key=$source_path
  # Also account for case-insensitive mounts and directory aliases.
  ancestor=$public_parent
  while [[ -n $ancestor && $ancestor != / ]]; do
    [[ ! $ancestor -ef $private_directory ]] || stop_offline_root 'Handoff must be outside the private directory.'
    ancestor=${ancestor%/*}
  done
fi
[[ $private_directory != / && $public_parent != "$private_directory" && $public_parent != "$private_directory/"* ]] ||
  stop_offline_root 'Handoff must be outside the private directory.'
[[ -t 0 && -t 2 ]] || stop_offline_root 'Interactive terminal required.'
exec 3<>/dev/tty || stop_offline_root 'Controlling terminal required.'
# Keep echo off even between an OpenSSL prompt and its own terminal setup.
# Restore the complete mode, including an initially disabled echo flag.
terminal_state=$(stty -g <&3) || stop_offline_root 'Cannot read terminal settings.'
stage=
finish_offline_root() {
  local result=$?
  trap - EXIT
  trap '' HUP INT QUIT TERM PIPE
  if ! stty "$terminal_state" <&3; then
    printf 'Cannot restore terminal settings. Reset the terminal before continuing.\n' >&2
    result=1
  fi
  if [[ -n $stage ]]; then
    rm -f "$stage/public.json" || result=1
    rmdir "$stage" || result=1
  fi
  exit "$result"
}
trap finish_offline_root EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 131' QUIT
trap 'exit 141' PIPE
trap 'exit 143' TERM
trap '' TSTP
stty -echo <&3 || stop_offline_root 'Cannot disable terminal echo.'

openssl_hint='OpenSSL 3 or newer required. On macOS put the trusted OpenSSL 3 bin directory before /usr/bin in PATH.'
version=$(openssl version) || stop_offline_root "$openssl_hint"
[[ $version =~ ^OpenSSL[[:space:]]+([0-9]+)\. ]] || stop_offline_root "$openssl_hint"
[[ ${BASH_REMATCH[1]} -ge 3 ]] || stop_offline_root "$openssl_hint"

printf 'Confirm this host is disconnected and private storage is encrypted. Type OFFLINE: ' >&3
IFS= read -r confirmation <&3 || stop_offline_root 'Confirmation required.'
printf '\n' >&3
[[ $confirmation == OFFLINE ]] || stop_offline_root 'Cancelled.'

# Inspect the file by path and by the open descriptor. BSD stat uses
# fstat(0) when no pathname is given. GNU stat follows the descriptor link.
offline_key_stat() {
  case "$kernel" in
    Darwin) /usr/bin/stat -f '%u:%Lp:%l:%z:%d:%i' "$@" ;;
    Linux)
      if [[ $# -eq 0 ]]; then
        stat -L -c '%u:%a:%h:%s:%d:%i' /dev/stdin
      else
        stat -c '%u:%a:%h:%s:%d:%i' "$1"
      fi
      ;;
    *) return 1 ;;
  esac
}

if [[ $operation == generate ]]; then
  kernel=$(uname -s)
  mkdir -m 700 "$source_path" || stop_offline_root 'Cannot create private directory.'
  directory_info=$(offline_key_stat "$source_path") || stop_offline_root 'Cannot verify directory permissions.'
  [[ -d $source_path && ! -L $source_path && $directory_info == "$EUID:700:"* ]] ||
    stop_offline_root 'Private directory must be owner-only (0700).'

  # Noclobber is enabled above. Never reopen the key path for writing.
  [[ ! -e $key && ! -L $key ]] || stop_offline_root 'Key path already exists.'
  exec 4>"$key" || stop_offline_root 'Cannot reserve private key file.'
  key_info=$(offline_key_stat "$key") || stop_offline_root 'Cannot verify key file permissions.'
  descriptor_info=$(offline_key_stat <&4) || stop_offline_root 'Cannot verify key descriptor.'
  [[ -f $key && ! -L $key && $key_info == "$EUID:600:1:0:"* && $descriptor_info == "$key_info" ]] ||
    stop_offline_root 'Expected an empty owner-only regular key file (0600) with one link.'
  # OpenSSL reads the passphrase twice from the controlling terminal. The
  # generated plaintext travels only through this anonymous pipe.
  openssl genpkey -algorithm ED25519 4>&- |
    openssl pkcs8 -topk8 -v2 aes-256-cbc -v2prf hmacWithSHA256 -iter 1000000 >&4 4>&- ||
    stop_offline_root 'Encryption failed. Quarantine the new directory.'
  exec 4>&-
  IFS= read -r header < "$key" || stop_offline_root 'Missing encrypted key.'
  [[ $header == '-----BEGIN ENCRYPTED PRIVATE KEY-----' ]] || stop_offline_root 'Unexpected key format.'
  printf 'Re-enter the passphrase to verify the encrypted key.\n' >&3
fi

# OpenSSL exports only SubjectPublicKeyInfo. Its first 12 bytes identify
# the exact Ed25519 SPKI envelope, followed by a 32-byte public key.
encoded=$(openssl pkey -in "$key" -inform PEM -pubout -outform DER | openssl base64 -A) ||
  stop_offline_root 'Private key verification failed. No handoff created.'
[[ $encoded =~ ^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$ ]] ||
  stop_offline_root 'Expected an Ed25519 private key.'
digest=$(printf '%s' "$encoded" | openssl base64 -d -A | openssl dgst -sha256 -r) ||
  stop_offline_root 'Fingerprint calculation failed.'
digest=${digest%% *}
[[ $digest =~ ^[0-9a-f]{64}$ ]] || stop_offline_root 'Invalid fingerprint.'
if [[ $# -eq 4 ]]; then
  [[ $digest == 0b6205db49d17532cbe0b111e9f3887ffd54399effc8f0a36087188c76772a63 ]] ||
    stop_offline_root 'Original root fingerprint mismatch.'
fi

public_key=${encoded%=}
public_key=${public_key//+/-}
public_key=${public_key//\//_}
stage=$(mktemp -d "$public_parent/.public-root.XXXXXXXX") || stop_offline_root 'Cannot stage handoff.'
printf '{"algorithm":"Ed25519","publicKey":"%s","sha256":"%s"}\n' "$public_key" "$digest" > "$stage/public.json"
[[ ! -e $handoff && ! -L $handoff ]] || stop_offline_root 'Handoff path already exists.'
ln "$stage/public.json" "$handoff" || stop_offline_root 'Cannot publish public handoff.'
