# Visio Nova Mundi CIC website

Source for https://www.visionovamundi.com/, the public website of Visio Nova Mundi Community Interest Company (company no. 16947678).

Built with [Astro](https://astro.build/) and hosted on Cloudflare Pages. A push or merge to `master` deploys to production, so work on a branch and get release approval first.

## Commands

Use the exact Node.js version in `.node-version`. On Windows, run commands through `scripts/with-node.ps1` so a fresh shell and any worktree selects the verified user-local runtime without changing the system PATH. Cloudflare Pages and GitHub Actions read the same repository version file.

| Command | What it does |
| :-- | :-- |
| `npm ci` | Install the exact dependency versions from the lockfile |
| `npm run dev` | Start a local dev server at `localhost:4321` |
| `npm run build` | Build the static site into `./dist/` |
| `npm run preview` | Serve the built site locally |
| `npm run release:check` | Build and run browser QA (no deployment) |
| `npm run verify:production` | Read-only checks against the live site |

## Where things live

- `src/pages/` has one `.astro` file per route.
- `src/layouts/BaseLayout.astro` holds the shared header, footer, design tokens, fonts and page scripts.
- `src/scripts/home-world.ts` is the homepage 3D Earth (Three.js); `src/scripts/cosmic-world.ts` and `unity-house-world.ts` power the Clandestinus and Services scenes.
- `src/data/projects.ts` lists every project and its public status.
- `src/data/project-updates.ts` holds dated project updates. Add only updates backed by project records or published evidence.
- `public/fonts/` contains Atkinson Hyperlegible Next (SIL Open Font License, see `OFL.txt`).

## VNM release workflow

Read [Deployment policy](DEPLOYMENT_POLICY.md), [Production manifest](PRODUCTION.md), and [Release QA](docs/release-qa.md). Use `npm run release:check` for local build and browser QA, and `npm run verify:production` for read-only public verification. Neither command deploys.
