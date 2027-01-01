# Settings for IT departments

Put one JSON file on the computer to fix settings that users cannot change in Teamux. All keys are optional.

```json
{
  "sharedPcMode": true,
  "disableUpdates": true,
  "teamsUrl": "https://teams.cloud.microsoft/"
}
```

| Key | Effect |
|---|---|
| `sharedPcMode` | `true`: the sign-in is kept in memory only and is gone when Teamux closes. Recommended for classrooms, labs and shared desks. An earlier saved sign-in is deleted at the next start. |
| `disableUpdates` | `true`: Teamux never checks for updates. You deliver new versions yourself. |
| `teamsUrl` | Start address. Only `teams.cloud.microsoft`, `teams.microsoft.com` and `teams.live.com` are accepted. |

## Where the file goes

| System | Path |
|---|---|
| Windows (all packages) | `C:\Program Files\QuietByte\Teamux\policy.json` |
| Linux (AppImage, deb, pacman, tar.gz) | `/etc/teamux/policy.json` |
| Linux (snap) | `/var/snap/teamux/common/policy.json` |

These folders need administrator rights to write. On Linux the file must belong to root and not be writable by others (`chmod 644`), otherwise Teamux ignores it.

Restart Teamux after a change. If the file has a mistake, Teamux shows a warning at start and ignores the faulty setting, so test on one computer first. Managed settings appear greyed out under **Settings**.

On a computer where users can run their own programs, these settings guide normal use; they are not a barrier against a determined user running a different copy or browser.
