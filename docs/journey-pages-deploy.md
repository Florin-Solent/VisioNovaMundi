# Journey V3 - zero-cost deployment on Cloudflare Pages

Decision (founder, 2026-12-07): no R2 subscription and no new financial commitment. The approved media set (505 files, 366.8 MB) is served same-origin as static assets of the existing Cloudflare Pages project `visionovamundi` (Free plan). The finished R2 implementation is kept as an optional future architecture ([journey-media-r2.md](journey-media-r2.md)); it was never activated and nothing was uploaded to R2.

## Technical compatibility (verified against Cloudflare documentation)

| Requirement | Pages Free limit | Journey V3 |
|---|---|---|
| Files per site | 20,000 | 597 files (measured) |
| Size per asset | 25 MiB | largest film 15.7 MiB / 16.4 MB (`v-952.mp4`); artifact total 360.7 MiB |
| Static asset requests | free, unlimited | same-origin, no Functions |
| Manual Wrangler deployment to a Git-integrated project | supported (`wrangler pages deploy`) | used for releases |
| Disabling automatic production deployments | supported (Settings, Build, Branch control) | recommended before release; founder approval needed |

## Contractual permission (separate from the technical limits)

Cloudflare's service-specific terms (Content Delivery Network, Free/Pro/Business) say that, unless the customer is Enterprise, serving video or a disproportionate share of other large files through the CDN requires paid services (named examples: the Developer Platform, Images, Stream). Cloudflare may disable or limit CDN access for suspected breach and will make reasonable efforts to notify. The "Delivering videos with Cloudflare" policy page adds that video streaming from Cloudflare's network on Free plans has not been allowed, that Free, Pro and Business sites serving video can have content redirected with an email notice, and it recommends Stream.

Neither page mentions Pages or Workers static assets. Pages is part of the Developer Platform, but whether free-plan Pages counts as a permitted "paid service" for video is NOT stated. Consequently:

- Technical compatibility is established (limits above).
- Contractual permission is NOT confirmed. This is an unresolved publication condition.
- Written clarification was requested on 2026-12-07 in the Cloudflare Community, Developers / Cloudflare Pages: https://community.cloudflare.com/t/pages-free-plan-are-short-mp4-films-as-static-assets-permitted-staff-reply-please/987921 (Free plans cannot open support cases outside billing, account and registrar topics). No reply from Cloudflare staff at the time of writing. Record the reply, its author and date here when it arrives; a community answer that is not from staff does not settle the question.
- Likely consequence if Cloudflare disagrees: warning email and redirect or limitation of the media, not a billing charge.
- Resolution options (founder decision): (a) ask Cloudflare support or the account team for written confirmation that short MP4s as Pages static assets on the Free plan are permitted; (b) accept the documented risk with R2 or another host as the prepared fallback (R2 is a Developer Platform service but needs a paid subscription, which is not authorised); (c) serve the films from a DNS-only (grey-cloud) subdomain, which Cloudflare names as a fix for redirected sites, if a separate host is later approved.

## Architecture

- `src/components/JourneyDocumentary.astro` builds media URLs as `/journey-media/<file>`. `JOURNEY_MEDIA_BASE` selects another base (for example the R2 domain).
- `public/journey-media/` is gitignored; binaries stay outside Git and are restored from the private release store.
- `src/data/journey-media-manifest.json` (505 files, sha256, bytes) is the integrity and clearance source. Only manifest files may exist in `dist/journey-media/`.
- `public/_headers` gives `/journey-media/*` a 7-day cache. Range requests and seeking are served by Pages.

## Protection against Git deployments

A Git checkout has no media. `npm run build` runs `scripts/require-media.mjs` as `prebuild`: on Cloudflare (`CF_PAGES=1`) with fewer than 505 files in `public/journey-media` the build fails, so Cloudflare keeps the previous deployment live. Local builds are unaffected. No live setting is changed. Recommended, not applied: disable automatic production deployments (live setting, founder approval).

## Release procedure

1. Check out the approved commit on `release/journey-v3-rc2-r2`, clean tree; restore `public/journey-media` (505 files).
2. Full local suite: `scripts/run-rc-release-check.ps1` (162 route/viewport/motion cases, media playback and seeking, Pages artifact check, R2 option build check).
3. Dry run, uploads nothing: `node scripts/deploy-pages.mjs`.
4. Preview (public upload, founder approval required): `node scripts/deploy-pages.mjs --preview --execute`, then `HOSTED_URL=https://<preview>.visionovamundi.pages.dev node scripts/rc-journey-media-check.mjs` (playback, seeking, galleries, remote sha256 of all 505 files, privacy, axe).
5. Production (explicit founder GO): `node scripts/deploy-pages.mjs --production --execute --founder-approved`; keep the log in `output/pages-deploys/`.
6. Verify production per DEPLOYMENT_POLICY.md (`HOSTED_URL=https://www.visionovamundi.com`).

## Rollback

Recorded 2026-12-07 by `scripts/cf-pages-inspect.cmd` (read-only):

- Current production: `bb9825e2-401b-496b-8214-8e5805877dae` (master, commit `645523a`).
- Previous production: `912d0d68-3385-4bf0-b2b4-8e401e1b0a44` (commit `d80ff5f`).

Rollback is a Pages dashboard operation (Deployments, Rollback) and needs founder approval. Re-run `cf-pages-inspect.cmd` immediately before release; deployments are kept 30 days (the 100 most recent always).

## Billing

No subscription, plan change or paid product. Manual Wrangler deployments do not consume the 500 Git builds per month.

## Verification record for candidate 1d08915

Tested commit: `1d08915703f9c11524f326f5e24883aaf26ac8c5` on `release/journey-v3-rc2-r2` (Windows ARM64, Node 22.23.5, bundled Chromium 155). This document is the only later change.

- Full suite (run rc-20261207-011221): 162/162 route, viewport and motion cases passed, 428 internal destinations checked, axe clean, including the homepage 1440 px contrast case.
- Pages artifact check: 597 files, 360.7 MiB, 505/505 media files (158 films) match the manifest, no legacy, private or R2 references.
- Media check, same-origin: Range/MIME OK for 158/158 films, 483/483 gallery images decoded, 19/19 licensed photographs credited, axe clean, no film downloaded at initial load.
- Playback and seeking: the first run of the media step on this commit failed 4 desktop seek samples (`v-2344`, `v-944`, `v-922`, `v-930`, contiguous in the sample order) while the laptop was also being used for browser work; mobile passed 10/10. Two unchanged re-runs on an idle laptop (rc-20261207-014247, rc-20261207-014621) passed 10/10 on both viewports, the second as a complete runner pass (ALL STEPS PASSED). The earlier commits' media runs also passed. The cause is attributed to environmental load, which is not proven; the check was not weakened. Re-run the media check on an idle machine before the hosted preview.
- R2 option build: 505 references under the versioned R2 domain, passed (R2 stays optional and inactive).
