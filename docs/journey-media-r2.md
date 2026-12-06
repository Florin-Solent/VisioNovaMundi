# Journey media on Cloudflare R2

Architecture
- Site: Cloudflare Pages (project `visionovamundi`). Source, stories, configuration and the media manifest: GitHub.
- Approved production media (photos, film posters, films): Cloudflare R2 bucket `vnm-journey-media`, objects under `journey/<version>/<file>`, served at `https://media.visionovamundi.com/journey/<version>/`.
- Unpublished and private media stays in the local private infrastructure only (`output/private-preview-runtime`, `work/`, gitignored). Nothing there is uploaded.
- `public/journey-media/` is gitignored: no binary media enters Git history.

Versioning and integrity
- `src/data/journey-media-manifest.json` lists every published object with SHA-256, size and MIME type, and the version prefix (`v1`). `src/data/journey-published-media.json` maps destination cards to those files (including credit data for the licensed Romanian photographs).
- Objects are immutable per version: upload `Cache-Control: public, max-age=31536000, immutable`. New or changed media gets a new version prefix (`v2`), so rollback is changing the version in the manifest and rebuilding; old objects stay until deliberately removed.
- The build emits a media URL only for files in the manifest.

Delivery
- MIME types are set per object (`image/jpeg`, `video/mp4`). Films are MP4 (H.264/AAC), `faststart` (moov first) and stripped of metadata, served with `Accept-Ranges: bytes` for seeking; the page uses `preload="none"` with posters.
- R2 egress is free. Use a custom domain on the R2 bucket (not the rate-limited r2.dev URL) so Cloudflare's CDN cache applies.
- Browsers load images and video cross-origin from the media subdomain without CORS; if a future feature fetches media from script, add a CORS rule for `https://www.visionovamundi.com`.

Activation (each step needs founder approval; none has been done)
1. Create the R2 bucket (private; do not enable r2.dev).
2. `node scripts/journey-media-r2.mjs upload public/journey-media --execute` after `npx wrangler login`.
3. Attach custom domain `media.visionovamundi.com` to the bucket. This is the moment the media becomes public.
4. `node scripts/journey-media-r2.mjs verify https://media.visionovamundi.com/journey/v1` (availability, SHA-256, MIME, cache, Range seeking, unlisted names not served).
5. Push the clean release branch, check the Pages preview, then merge.

Rollback
- Site: re-promote the previous verified Cloudflare Pages deployment. The previous site never references `journey/v1`, so media cannot break it.
- Media: set the manifest version back and rebuild; or detach the custom domain to take media offline at once.

Account activation and access (verified 2026-12-06 against Cloudflare documentation)
- Buckets are never public by default; public access needs explicit action. A custom domain makes the bucket public and lets Cloudflare Cache, WAF and access controls apply; the r2.dev address is for non-production use only. The custom domain must be a zone in the same Cloudflare account (visionovamundi.com already is).
- Cloudflare documentation does not state a payment-method requirement for the free tier. Third-party guides report that the dashboard may ask for a payment method the first time R2 is enabled. Confirm in the dashboard at activation and stop for founder approval if it asks.
- Until activation is approved there is no bucket, no domain and no upload. Local verification uses JOURNEY_MEDIA_BASE=/journey-media.

Cost (Cloudflare R2 pricing page, checked 2026-12-06)
- Standard storage: 10 GB-month/month free, then $0.015/GB-month. Class A (writes/lists): 1 million/month free, then $4.50/million. Class B (reads): 10 million/month free, then $0.36/million. Egress is free.
- This release stores 0.37 GB in 505 objects; the upload is about 505 Class A operations. Inside the free tier. No paid use without founder approval.

Verification before and after activation
- Before: `node scripts/journey-media-r2.mjs local public/journey-media` (manifest, SHA-256), `scripts/rc-journey-media-check.mjs` (playback, seeking, galleries, credits, privacy) and `scripts/rc-r2-config-check.mjs` (production build references only the versioned domain), all run by `scripts/run-rc-release-check.cmd`.
- After activation: `node scripts/journey-media-r2.mjs verify https://media.visionovamundi.com/journey/v1`.

## Private activation (2026-12-07)

`scripts/run-r2-activation.cmd` (run from C:\workspace\VNM-Journey-V3) checks the Wrangler login, creates the **private** bucket
`vnm-journey-media` (no custom domain, no r2.dev URL), uploads the 505 manifest files under `journey/v1/` with the manifest MIME type and
`Cache-Control: public, max-age=31536000, immutable`, then downloads every object through the authenticated API and compares SHA-256 and size
(`node scripts/journey-media-r2.mjs verify-private <tmp-dir>`). Only manifest-listed names are ever uploaded; the local directory is checked first.
Logs: `output/r2-activation/<timestamp>/`. Content-type and cache headers are set at upload and are re-verified over HTTP by `verify` once the media domain is authorised.

## Hosted verification (manifest-driven)

After the media domain is attached and a Cloudflare Pages preview exists (non-production hostname):

1. `node scripts/journey-media-r2.mjs verify https://media.visionovamundi.com/journey/v1`  (200, SHA-256, MIME, immutable cache, Range 206 for films, unlisted names refused).
2. `HOSTED_URL=https://<id>.visionovamundi.pages.dev node scripts/rc-journey-media-check.mjs`  (remote integrity of all 505 objects through the media domain, no private/preview markers,
   only R2 media requests, initial load budget, no film download before play, 483 gallery images decode, 19 licensed photographs with credit and source, lightbox,
   Range/MIME for all 158 films, browser playback and seeking for a sample, expanded galleries, axe serious/critical).
3. `checkJourneyMedia` (legacy hosted acceptance) now delegates to step 2 when the page uses the manifest-driven documentary.

## Legacy media retired

The earlier AI-enhanced, "natural", "quality" and cinematic stills and clips (83 files under `public/images/journey/` and `public/media/journey/`) were not referenced by any page
but would have shipped publicly. They are removed from the release branch (they remain in RC1 history and the `rc1-local-recovery` tag). `release-check` now fails if any
legacy Journey media directory exists in the source or in the build, or if the build contains Journey media outside the approved manifest.
