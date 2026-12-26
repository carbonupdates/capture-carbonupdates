# capture.carbonupdates.com

Anyone drops recordings of a real place: phone, drone, LiDAR, fixed camera or sensor. Capture labels them
(place, one of Nepal's 753 local governments, date, device), asks the sender only when something is unclear,
lets a person check them, turns them into 3D, and keeps every date of the same place together.

**Status: test copy, not connected to Action or World yet.**

## The journey
`uploading → needs_info → in_review → queued → processing → final_check → published` (or `rejected`, `failed`, `withdrawn`)

| Dropped | Becomes | Runs on |
|---|---|---|
| phone or drone video, or 30+ photos | 3D scene (Gaussian splat) | helper with an NVIDIA GPU |
| .las .laz .ply .xyz .pts .e57 | 3D scan | helper on any computer |
| fixed-camera clip | dated stills | helper on any computer |
| fewer photos | dated photos | nothing to run |
| .csv .json with a time column | charts | nothing to run |

Phone and drone files in the same drop are solved together into one scene. LiDAR, stills and readings are shown with it
on one line of time; they are not merged into one model. Models from different dates are not aligned to each other yet.

## Try it
```
npm install
cp .dev.vars.example .dev.vars        # choose the two keys
npm run dev                           # http://localhost:8787, reviewers: /review
npm test
```
Processing, in a second terminal:
```
pip install -r processor/requirements.txt
CAPTURE_URL=http://localhost:8787 PROCESSOR_KEY=... python processor/capture_processor.py
```
On Kaggle use `processor/kaggle_helper.ipynb`. Without a GPU, `--points-only` sends just the sparse points, for testing.

## Live devices
`/connect` gives a device its own key. Sensors post JSON or CSV to `/api/feed/readings` (at most every 4 s).
Cameras post one JPEG to `/api/feed/frame` (at most one a minute); `agents/camera_push.py` does that for RTSP cameras.
Each new device is checked once; every camera still is checked before it is public.

## On phones
Installable on Android (Install app) and iPhone (Share, then Add to Home Screen). It opens without a connection, but recordings
made offline are not queued: send them once there is internet. Uploads need the page to stay open. After changing any file in
the `SHELL` list of `public/sw.js`, raise the number in `CACHE`.

## Connecting the other sites
- **Action** (approvals): bind this database (`capture-carbonupdates`) as a second D1, or call `/api/review/*` with `REVIEW_KEY`.
  Capture never gets access to Action's own database.
- **World**: read `/api/feed.geojson` (published places) and `/api/places/<id>` (every date with its 3D, stills and readings).

## Deploys
Through Cloudflare Workers Builds, like World: the Worker `capture-carbonupdates` is connected to this repository, and every
push to `main` deploys. The database (D1) and bucket (R2) exist already; the tables are created on first use, so there is no
migration to run. `REVIEW_KEY` and `PROCESSOR_KEY` are set once in the dashboard: Worker, Settings, Variables and Secrets, type Secret.
Until they are set, uploads work but `/review` and the processing helper stay locked.
While `TEST_COPY` is on in `wrangler.jsonc`, search engines are told to stay away.
Before launch: have the consent text and Nepali wording read, and decide how long original videos are kept.

## Privacy
Originals are never public. Published photos lose GPS, phone model and thumbnails. Videos are never published, only the 3D or stills
made from them. Contact details stay with reviewers. A sender can delete everything with their link.

`scripts/build-geo.mjs` rebuilds the boundaries from the World repository (OCHA COD-AB Nepal, Survey Department).
