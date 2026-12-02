# Node.js development environment standard

## Repository-owned version

Each repository declares its own exact Node.js version in a root `.node-version` file. Do not make one machine-wide Node version the default for every project. `package.json#engines.node` expresses that repository's supported version; GitHub Actions reads `.node-version` through `actions/setup-node`'s `node-version-file` input; Cloudflare Pages reads `.node-version` from the project root. Keep these values in sync when a project intentionally changes versions.

## Windows ARM64 development

The VNM website currently targets the checksum-verified official Node.js `22.23.5` Windows ARM64 distribution. The repository bootstrap is `scripts/with-node.ps1`. It selects a verified user-local runtime for only the child process, validates the exact version, host architecture, and npm availability, then runs an npm task. It never changes the user or machine PATH, PowerShell profile, execution policy, or downloads a runtime.

The founder approved and the checksum-verified official archive is installed under `%LOCALAPPDATA%\VNM\Runtimes\node-v22.23.5-win-arm64`. The bootstrap checks this shared user-local runtime first, then `VNM_NODE_HOME`, then the ignored per-worktree QA runtime. No user or machine PATH, PowerShell profile, execution policy, or system-wide Node installation was changed. A new worktree uses the shared runtime without downloading another copy.

Examples:

```powershell
.\scripts\with-node.ps1 dev
.\scripts\with-node.ps1 build
.\scripts\with-node.ps1 ci
.\scripts\with-node.ps1 release:check
```

The `predev`, `prebuild`, and `prepreview` checks reject an incorrectly selected runtime. GitHub and Cloudflare use the same `.node-version` source, and the build check records the active Node/npm versions and architecture.

## Fast Node Manager evaluation

fnm supports `.node-version` and automatic switching on directory changes. Its current Windows release is published as a generic `fnm-windows.zip`; the separate `fnm-arm64.zip` asset is not a Windows ARM64 binary. fnm could potentially run under Windows x64 emulation and install an ARM64 Node distribution, but this has not been validated on this laptop. The current VNM approach uses a verified native ARM64 Node runtime and a repository bootstrap instead, avoiding persistent shell-profile and PATH edits. Reconsider fnm only after its Windows ARM64 packaging and local behavior are verified.

## Other projects

AdminTrace, Project Clandestinus, and future repositories must each select and document their own Node version only if they need Node. A repository's `.node-version`, engine declaration, CI selection, Cloudflare build version (if applicable), and bootstrap must agree for that repository. Do not change another project to VNM's version by default.

## Node 24 migration

Node 24 compatibility is a separate candidate experiment. Build and run the repository's applicable checks in an isolated branch with a temporary test declaration. Record dependency installation, build, browser/regression checks and hosted preview outcomes. Do not alter the accepted Node 22 declaration, production dependencies, Cloudflare production settings, or production release until the founder reviews the results.
