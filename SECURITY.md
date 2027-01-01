# Security

## Reporting a problem

Please do not open a public issue for a security problem. Use **[Report a vulnerability](https://github.com/quietbytehq/teamux/security/advisories/new)** on GitHub, or write to hello@quietbytehq.uk. Include the Teamux version, your operating system and the steps to reproduce it. Use a test account, never someone else's.

Teamux is a small open-source project. We aim to answer within 7 days and to fix serious problems in the next release. Only the latest release gets security fixes.

## Checking a download

Every file on the [Releases page](https://github.com/quietbytehq/teamux/releases) from v2.3.0 on comes with two checks:

1. **Checksum.** Download `SHA256SUMS` next to the file, then run `sha256sum -c SHA256SUMS --ignore-missing` (Linux) or compare with `Get-FileHash <file>` (Windows PowerShell).
2. **Build attestation.** This proves the file was built by this repository's release workflow: `gh attestation verify <file> --repo quietbytehq/teamux`

The Microsoft Store version is signed by Microsoft. The Windows installers on GitHub are **not** code-signed, so Windows SmartScreen may warn about them. On Windows, prefer the Microsoft Store version.

## What protects your sign-in

| | |
|---|---|
| Saved sign-in | Cookies are encrypted with the key store of your operating system (Windows DPAPI, GNOME Keyring or KWallet). |
| Linux without a keyring | Chromium falls back to a fixed key, which is weak. Settings shows this. Use Shared PC mode there. In the snap, run `sudo snap connect teamux:password-manager-service` once. |
| Shared PC mode | The sign-in is kept in memory only. It is gone when Teamux closes, crashes or the power fails. |
| Released builds | No Developer Tools, no remote debugging, no Node.js command line; on Windows a modified program archive is refused. |

Cookie encryption covers cookies. Other data the Teams web app saves (for example its local database of recent chats) is stored by Chromium as in any browser. Shared PC mode avoids saving any of it.

## What the Privacy Lock is, and is not

The Privacy Lock hides Teams from someone who walks up to your desk. It stays locked after Teamux is closed or killed, and wrong PINs make it wait up to 15 minutes. It does **not** protect against someone who can use your operating system account to read or change files. Lock the computer itself when you leave it.

## Known limits

- Teamux shows the Teams web app and identifies itself to Microsoft as Google Chrome. Microsoft does not support this client.
- `data:` and `blob:` frames are allowed inside the Teams page because Teams uses them.
- Update downloads are checked against a SHA-512 published in the same GitHub release. Someone who took over the repository could publish both.
