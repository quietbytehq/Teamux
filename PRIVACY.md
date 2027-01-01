# Teamux privacy policy

Last updated: 1 January 2027

Teamux is an unofficial desktop window for the Microsoft Teams web app, published by QuietByte. It is not affiliated with Microsoft.

**QuietByte collects nothing.** Teamux has no analytics, no advertising, no crash reporting and no QuietByte server. We never receive your account, messages, calls, files or contacts.

## Who receives data

- **Microsoft.** You sign in to Microsoft directly, and your messages, calls and files go to Microsoft exactly as in a browser. Your organisation's agreement with Microsoft and the [Microsoft Privacy Statement](https://privacy.microsoft.com/privacystatement) apply.
- **GitHub, for updates only.** Copies downloaded from GitHub ask GitHub once a day whether a newer version exists. GitHub sees your IP address and the Teamux version, as for any web request. You can switch this off in Settings. Microsoft Store and Snap Store copies never do this.

## What is stored on your computer

- Your Teamux settings, and your Privacy Lock PIN as a salted scrypt hash (never the PIN itself).
- The Microsoft Teams sign-in and cache, as in a browser. Cookies are encrypted with your operating system's key store where one is available.
- In **Shared PC mode** the sign-in and cache are kept in memory only and disappear when Teamux closes.

**Settings > Clear Cache & Reset Session** deletes the sign-in and cache of the current profile. Uninstalling and deleting the Teamux data folder removes the rest (`%APPDATA%\Teamux` or `~/.config/Teamux`; the exact name can vary by package).

## Camera, microphone and screen

Only the Microsoft Teams pages can ask for them. Camera effects run on your computer. Screen sharing always asks what to share, and computer sound is shared only if you tick the box.

## Questions

hello@quietbytehq.uk, or an [issue on GitHub](https://github.com/quietbytehq/teamux/issues).
