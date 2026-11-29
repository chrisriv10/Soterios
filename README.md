<p align="center">
  <img src="assets/soteriosLogo.png" alt="Soterios" width="300" />
</p>

<p align="center">
  <strong>Free, open-source security and system maintenance software for Windows.</strong>
</p>

<p align="center">
  <a href="https://chrisriv10.github.io/Soterios/">Website</a> ·
  <a href="https://github.com/chrisriv10/Soterios/releases/latest">Latest release</a> ·
  <a href="https://github.com/chrisriv10/Soterios/wiki">Documentation</a> ·
  <a href="https://chrisriv10.github.io/Soterios/feedback/">Help &amp; Feedback</a>
</p>

<p align="center">
  <a href="https://github.com/chrisriv10/Soterios/releases/latest"><img src="https://img.shields.io/github/v/release/chrisriv10/Soterios?style=flat-square&label=Latest%20Release" alt="Latest Release" /></a>
  <a href="https://github.com/chrisriv10/Soterios/releases/latest"><img src="https://img.shields.io/github/downloads/chrisriv10/Soterios/total?style=flat-square&label=Downloads" alt="Downloads" /></a>
  <a href="https://github.com/chrisriv10/Soterios/actions/workflows/build-all.yml"><img src="https://github.com/chrisriv10/Soterios/actions/workflows/build-all.yml/badge.svg" alt="Windows Build" /></a>
  <a href="https://github.com/chrisriv10/Soterios/actions/workflows/codeql.yml"><img src="https://github.com/chrisriv10/Soterios/actions/workflows/codeql.yml/badge.svg" alt="CodeQL" /></a>
  <a href="https://github.com/chrisriv10/Soterios/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" /></a>
</p>

## Download and install

Soterios supports **Windows 10 and 11, x64**. The per-machine installer and application require administrator approval. Some features also need an internet connection for updates or optional lookups.

Download the current installer from [GitHub Releases](https://github.com/chrisriv10/Soterios/releases/latest). Releases include a Chromium extension package.

The Windows installer is **not Authenticode-signed**. Download `SHA256SUMS.txt` alongside the installer and compare its hash in PowerShell:

```powershell
Get-FileHash .\Soterios-Setup-*.exe -Algorithm SHA256
```

Compare the displayed SHA-256 value with the installer entry in `SHA256SUMS.txt`.

## Features

- **Malware Scanner:** Scan files with ClamAV, review detections, and manage quarantined files. Soterios can also show Microsoft Defender status and threat history.
- **Security Audit:** Review Windows security settings, including Defender, UAC, Windows Update, BitLocker, Secure Boot, PowerShell policy, and SMBv1.
- **Process Inspector:** Inspect running processes, resource use, risk indicators, and saved process history.
- **Network Monitor and Firewall:** Review active connections and network activity, then inspect and manage Windows Firewall rules.
- **Password Tools:** Generate passwords, check strength, and run optional breach checks.
- **Maintenance:** Find large or duplicate files, clear temporary files, schedule cleanup, and review startup items and system reports.
- **Windows Debloat:** Review optional Store apps and remove selected packages for the current user.
- **System Restore:** Review restore points and create a checkpoint.
- **Hardware status:** View CPU and GPU temperatures when sensors are available, and review disk SMART health.
- **Browser extension:** Check password reuse, use Google Safe Browsing, apply signed threat-feed warnings, and block ads and trackers.
- **Optional Ollama assistant:** Ask about your system or request supported Soterios actions using Ollama running on your PC.
- **Dashboard and Help & Feedback:** Choose six status cards and set their order, then open support, documentation, or feedback from Settings.

## Screenshots

These are screenshots of the application:

<p align="center">
  <img src="assets/site/screenshots/maintenance.png" alt="Soterios Maintenance page showing system maintenance tools" width="900" />
</p>

<p align="center">
  <img src="assets/site/screenshots/privacy-settings.png" alt="Soterios Privacy settings page" width="760" />
</p>

## Privacy

Soterios does not include telemetry or analytics. System inspection, scanning, and maintenance run on your PC. Some features contact external services when you use them:

| Feature | Service and data |
|---------|------------------|
| ClamAV definitions | Downloads malware definitions when you request an update. |
| Password breach checks | Have I Been Pwned receives the first five characters of a SHA-1 password hash, not the password. |
| Email breach checks | XposedOrNot receives the email address entered for the check. |
| Network map | A geolocation lookup uses the IP address being mapped. |
| Browser warnings | Google Safe Browsing checks the current page URL when enabled. |
| Browser threat feed | The extension periodically downloads signed indicators from Soterios's feed, sourced from CERT Polska and URLhaus. |
| AI Assistant | Connects to Ollama running locally on your PC. |

**Privacy Mode** disables optional external lookups and selected history features. See the [Privacy and Security guide](https://github.com/chrisriv10/Soterios/wiki/Privacy-and-Security) for details and local data locations.

## Open source and security

Soterios is free under the [MIT License](LICENSE). Source code, release history, and security reporting instructions are public. Report vulnerabilities privately using the process in [SECURITY.md](SECURITY.md), not through public issues.

Releases include SHA-256 checksums, a CycloneDX Node.js SBOM, Rust dependency metadata, and a checksummed browser extension package. The installer signing status is stated above and in each release.

## Development setup

### Requirements

- [Node.js](https://nodejs.org/) 26 or newer
- [Git](https://git-scm.com/)
- Windows 10/11 x64 for system-level testing
- Rust 1.85.1 for the native process inspector

Install the pinned Rust toolchain:

```powershell
rustup toolchain install 1.85.1-x86_64-pc-windows-msvc --profile minimal --component clippy,rustfmt
```

### Clone and run

```powershell
git clone https://github.com/chrisriv10/Soterios.git
cd Soterios
npm install
npm start
```

On Windows, `npm install` downloads the pinned ClamAV archive and verifies its SHA-256 checksum. Use `npm run dev` to open DevTools.

### Build

```powershell
npm run dist:win
npm run extension:build
npm run extension:validate
npm run extension:package
npm run native-host:build
npm run native:process
npm run feed:verify
```

Build output is written to `dist/`. See the [Development Guide](https://github.com/chrisriv10/Soterios/wiki/Development) for architecture and build details.

### Environment variables

| Variable | Description |
|----------|-------------|
| `SOTERIOS_DISABLE_GPU=1` | Use software rendering if GPU drivers cause issues. |
| `SOTERIOS_USERDATA=<path>` | Set a custom user data directory. |
| `SOTERIOS_LOG_FILE=1` or `SOTERIOS_LOG_FILE=<path>` | Enable local file logging. |
| `SOTERIOS_LOG_LEVEL=<level>` | Set log verbosity: `debug`, `info`, `warn`, or `error`. |

### Tests

```powershell
npm test
npm run smoke:integration
npm run smoke:alerts
npm run check:i18n
npm run validate:i18n
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the complete development workflow and [Help & Feedback](https://chrisriv10.github.io/Soterios/feedback/) to report a problem or suggest an improvement.

## Project structure

```text
src/main/              Electron main process and IPC
src/preload/           Context bridge APIs
src/core/              Database, event bus, and service registry
src/security/          Scanning, audit, firewall, network, and process services
src/tools/             Built-in tool modules
src/scripts/           Maintenance and reporting scripts
src/ui/                Renderer pages, styles, and shared code
src/i18n/locales/      Application translations
native/                Rust process inspector
browser-extension/     Chromium extension and threat-feed client
assets/                Application icons and bundled resources
tests/                 Unit, integration, and validation tests
tools/                 Build, packaging, and validation scripts
```

## Documentation

- [User and developer guides](https://github.com/chrisriv10/Soterios/wiki)
- [Troubleshooting](https://github.com/chrisriv10/Soterios/wiki/Troubleshooting)
- [Privacy and Security](https://github.com/chrisriv10/Soterios/wiki/Privacy-and-Security)
- [Browser Extension](https://github.com/chrisriv10/Soterios/wiki/Browser-Extension)
- [Security policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)
- [Changelog](CHANGELOG.md)

## Contributing

Contributions, bug reports, and testing help are welcome. Before starting substantial work, comment on an issue and wait for maintainer assignment. Open focused pull requests, describe the change, and run relevant tests. See [CONTRIBUTING.md](CONTRIBUTING.md) for project standards.

Security issues should be reported privately through [SECURITY.md](SECURITY.md).

## License

Soterios is released under the [MIT License](LICENSE).

**Copyright © 2026 Christopher Rivera**
