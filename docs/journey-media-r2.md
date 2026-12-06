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

Cost (Cloudflare R2 pricing page, checked 2026-12-06)
- Standard storage: 10 GB-month/month free, then $0.015/GB-month. Class A: 1 million/month free, then $4.50/million. Class B: 10 million/month free, then $0.36/million. Egress free.
- This release stores 0.37 GB in about 505 objects, and uploads cost about 505 Class A operations: inside the free tier. Cloudflare may still require a payment method on the account to enable R2; confirm at activation. No paid use without founder approval.
