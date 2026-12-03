# HyperFrames Video API

A local-first **TypeScript backend**, built on HeyGen's open-source [HyperFrames](https://github.com/heygen-com/hyperframes) renderer. Accept explicit video plans or use a **LangGraph video agent wrapping [freetier-deepagent-framework](https://github.com/RY0502/freetier-deepagent-framework)** to plan a video, generate images/narration, build an editable composition, and render the finished video. **All project state is filesystem-backed.**

No Studio application, HeyGen account, database service, or AI credential is needed for uploaded-media/JSON rendering. AI calls use the framework's exported helpers, not direct NVIDIA requests, and never silently return dummy media.

## Setup

Requires **Node.js 22.19+**, Git, FFmpeg/FFprobe, and Chrome/Chromium. Native Windows 10/11 x64 and macOS use the same TypeScript backend; WSL is not required. On macOS:

```bash
brew install ffmpeg
npm ci
cp .env.example .env
npm run setup:browser
npm run dev
```

On Windows, install Node.js 22.19+ and Git for Windows, then install a full 64-bit FFmpeg build (including `ffprobe.exe`). For example, in PowerShell:

```powershell
winget install --id Gyan.FFmpeg --exact
# Open a new PowerShell window so the updated PATH is available, then:
node --version
git --version
ffmpeg -version
ffprobe -version
npm ci
Copy-Item .env.example .env
npm run setup:browser
npm run dev
```

If PowerShell blocks `npm.ps1`, use `npm.cmd` in place of `npm`; no execution-policy change is needed. Use a short local project/data path, such as `C:\work\hyperframes`, to avoid Windows path-length limits. Install dependencies on each target OS with `npm ci`; do not copy `node_modules` from macOS to Windows. The lockfile uses HTTPS for the pinned Git dependency, so no GitHub SSH key is required.

`FFMPEG_PATH`/`FFPROBE_PATH` can remain `ffmpeg`/`ffprobe` when their `.exe` files are on PATH. Otherwise set their executable paths in `.env`, for example `FFMPEG_PATH='C:/Tools/ffmpeg/bin/ffmpeg.exe'` and `FFPROBE_PATH='C:/Tools/ffmpeg/bin/ffprobe.exe'`. Spaces are supported; use forward slashes in `.env` paths to avoid backslash escape ambiguity. Do not configure `.cmd`/`.bat` wrappers as FFmpeg/Chrome executables. `CHROME_PATH='C:/Program Files/Google/Chrome/Application/chrome.exe'` selects an existing Windows Chrome instead of the managed browser.

HyperFrames can download its managed Chrome when needed. For an existing browser, set `CHROME_PATH` to the executable, not the application directory. Linux containers need Chrome's system libraries; see [HyperFrames deployment documentation](https://hyperframes.heygen.com).

The API listens at `http://127.0.0.1:3000`. To build/start without the TypeScript runner:

```bash
npm run build
npm start
```

Set `API_KEY` and send `Authorization: Bearer <your-key>` to all `/v1/` routes when authentication is enabled. Non-loopback bindings are rejected without a key. Do not expose this developer backend directly to the public internet.

## Create a complete video

The supplied example renders without uploaded media or AI:

```bash
curl -sS http://127.0.0.1:3000/v1/renders \
  -H 'Content-Type: application/json' \
  --data-binary @examples/render.json
```

The `202` response contains a job `id` and `statusUrl`. Poll it until `status` is `succeeded` or `failed`, then download the output:

```bash
curl -sS http://127.0.0.1:3000/v1/jobs/JOB_ID
curl -f http://127.0.0.1:3000/v1/jobs/JOB_ID/download -o video.mp4
```

The `curl` examples use Bash syntax. In Windows PowerShell, submit the same JSON file without shell-specific quoting:

```powershell
$job = Invoke-RestMethod -Uri http://127.0.0.1:3000/v1/renders -Method Post `
  -ContentType 'application/json' -Body (Get-Content -Raw examples/render.json)
Invoke-RestMethod -Uri "http://127.0.0.1:3000/v1/jobs/$($job.id)"
# Once the job succeeds:
Invoke-WebRequest -Uri "http://127.0.0.1:3000/v1/jobs/$($job.id)/download" -OutFile video.mp4
```

Jobs progress through planning/generation (AI only), composition building, checking, rendering, and output verification. Failures have an explicit `error`; logs are available at `/v1/jobs/JOB_ID/log`. The original plan is available at `/v1/jobs/JOB_ID/plan`, can be edited, and can be resubmitted to `/v1/renders`.

Outputs, native source files, and plans persist in `data/jobs/JOB_ID/`. A single render worker drains the persisted queue; interrupted jobs are requeued on restart. **Run one server process per `DATA_DIR`**; a filesystem process lock prevents concurrent writers. Job/asset metadata is cached in memory while running and persisted as atomic JSON snapshots. Do not edit active metadata/checkpoints while the server is running.

```text
data/
  assets/ASSET_ID/asset.json        # Asset metadata, alongside original/normalized media
  jobs/JOB_ID/job.json             # Request, status, phase, output location
  jobs/JOB_ID/plan.json            # Final editable composition
  jobs/JOB_ID/agent-state.json     # Agent responses, plan validation, generated-asset checkpoints
  jobs/JOB_ID/composition/         # Native HyperFrames project
  jobs/JOB_ID/artifacts/           # Finished video or multi-file export
  jobs/JOB_ID/verification.json    # Decoded-output acceptance report, including failures
  requirements/DRAFT_ID/requirements.json # Draft/explicitly confirmed requirements
  analysis/CONTENT_AND_MODEL_HASH.json    # Successful content-addressed asset observations
```

Agent recovery reuses completed text/plan/media steps instead of starting over. A crash between an external service finishing and the local checkpoint being committed can still repeat that one call; this is not exactly-once billing. On first startup with an older `jobs.sqlite`, existing assets/jobs/plans are migrated read-only to JSON. The database is retained unchanged as a backup, and `.filesystem-migration.json` records completion. **New projects create no SQLite database; no Neon/Postgres state store or checkpointer is used.**

Use a local filesystem for `DATA_DIR`; filesystem locks/atomic renames are not a distributed lock for SMB/network shares or cloud-sync folders. Metadata currently records absolute media/output paths, so copying an existing `data/` directory between operating systems is not a supported migration; start a fresh data directory and re-upload media on the target machine.

For failed/cancelled jobs, `POST /v1/jobs/JOB_ID/retry` requeues the **same job ID** and reuses its checkpoints. It does not reset the three-attempt plan-validation budget or change the original request; edit/resubmit a plan as a new render when the content itself needs changing.

## Upload images, footage, and audio

```bash
curl -sS http://127.0.0.1:3000/v1/assets -F 'file=@picture.png'
curl -sS http://127.0.0.1:3000/v1/assets -F 'file=@footage.mp4'
curl -sS http://127.0.0.1:3000/v1/assets -F 'file=@music.mp3'
```

Use the returned `id` as `assetId` in clips. Input formats:

| Media | Extensions |
|---|---|
| Images | PNG, JPG/JPEG, WebP, GIF, BMP |
| Audio | MP3, WAV, M4A, AAC, FLAC, OGG, Opus, AIFF |
| Footage | MP4, MOV, MKV, WebM, AVI, M4V |
| LUT | 3D `.cube`, size 2-65 |
| Trusted native resources | WOFF/WOFF2/TTF/OTF, WASM, Lottie, JSON |

Actual codec support depends on the installed FFmpeg and Chrome builds. Audio is decoded to stereo 48 kHz WAV on upload, so the renderer receives a consistent format. Original uploads are retained. Animated GIF uploads are treated as image assets; use video or a native seekable animation for frame-accurate motion.

Visual clips support `image`, `video`, `text` (including timed captions), and `shape`; position, dimensions, opacity, rotation, fit, track layering, fade-in/out, slide, zoom, rotation, and Ken Burns. Video clips support source trimming, playback rate, and `includeAudio`. All times are seconds. `track` controls visual z-order; clips on the same track paint in their array order.

### Place selected excerpts of one audio file anywhere

Include this `audio` array in a composition with duration at least 12 seconds; replace the two UUID placeholders with the uploaded audio asset's ID:

```json
{
  "audio": [
    {
      "id": "intro-music",
      "assetId": "AUDIO_ASSET_UUID",
      "sourceStart": 12,
      "sourceEnd": 16,
      "start": 0,
      "duration": 4,
      "volume": 0.5,
      "fadeIn": 0.2,
      "fadeOut": 0.3
    },
    {
      "id": "outro-music",
      "assetId": "AUDIO_ASSET_UUID",
      "sourceStart": 30,
      "sourceEnd": 34,
      "start": 8,
      "duration": 4,
      "volume": 0.8
    }
  ]
}
```

`sourceStart/sourceEnd` select the source excerpt; `start` places it on the video timeline. At `playbackRate: 2`, a four-second source excerpt occupies two timeline seconds: `duration = (sourceEnd - sourceStart) / playbackRate`. `sourceEnd` is optional when `duration` is supplied. Invalid or out-of-bounds excerpts are rejected, not silently shortened. Repeat a segment by adding more clips; overlap tracks to mix music, narration, and sound effects. Audio gain/fades and time placement use HyperFrames' native mixing pipeline.

## All native image treatments

`GET /v1/effects` returns the **complete catalog from the pinned HyperFrames release**, including ranges, presets, palettes, and canonical controls. `GET /v1/effects/kuwahara` (or another capability name) returns detail. Treatments are applied and validated by HyperFrames, not approximated with CSS filters.

Supported native families include correction (exposure, contrast, shadows/highlights, temperature, tint, saturation, vibrance), wheels, RGB/master curves, hue curves, HSL secondaries, LUTs, presets, vignette/grain, and the renderer's stylized effects:

**Blur, pixelation, chroma bleed, tape damage/tracking/noise, film artifacts, halftone, two-ink print, ASCII, dithering, bloom, monochrome screen, scanlines, chromatic aberration, CRT curvature, digital glitch, engraving, crosshatch, and Kuwahara.**

Example image/video clip:

```json
{
  "id": "hero",
  "type": "image",
  "assetId": "IMAGE_ASSET_UUID",
  "start": 0,
  "duration": 5,
  "motion": "ken-burns",
  "treatment": {
    "preset": "warm-daylight",
    "intensity": 0.6,
    "adjust": { "contrast": 0.1, "saturation": 0.15 },
    "details": { "vignette": 0.2, "grain": 0.1 },
    "effects": { "bloom": 0.2 }
  }
}
```

For a custom LUT, upload the `.cube` and use `"lut": {"assetId": "LUT_ASSET_UUID", "intensity": 0.7}` inside `treatment`. Other treatment keys use the upstream contract unchanged. Unknown effects/invalid ranges fail the job with HyperFrames' error details.

## Optional custom animation effects

Custom effects are a separate, **opt-in** layer, not new HyperFrames native treatments. Existing compositions without `effects` keep the existing authoring/render path. Existing agent requests cannot add custom effects unless `enableCustomEffects:true` is supplied. No new runtime dependencies, AI services, generated JavaScript, or external effect assets are required.

`GET /v1/custom-effects` returns the preset catalog, parameter schema, limits, and limitations. All 40 presets use deterministic seeded SVG/GSAP animation rendered by HyperFrames:

| Family | Preset names |
|---|---|
| Lightning / energy | `lightning`, `flash`, `electric-outline`, `sparks`, `glowing-trail` |
| Weather / atmosphere | `rain`, `snow`, `clouds`, `fog`, `wind`, `smoke` |
| Celebration / particles | `confetti`, `fireworks`, `bubbles`, `leaves`, `glitter`, `dust`, `hearts` |
| Comic | `surprise-burst`, `speed-lines`, `sweat-drop`, `question-mark`, `anger-symbol`, `squash-stretch`, `freeze-frame` |
| Camera | `zoom`, `pan`, `shake`, `whip-pan`, `track-region`, `push-in`, `pull-out` |
| Image animation | `float`, `bounce`, `spin`, `flip`, `swing`, `elastic`, `photo-stack`, `page-turn` |

Add an optional `effects` array to an ordinary `/v1/renders` composition:

```json
{
  "effects": [
    {
      "id": "slow-push", "preset": "zoom", "target": "hero",
      "start": 1, "duration": 6,
      "from": {"scale": 1}, "to": {"scale": 1.4, "x": -25}
    },
    {
      "id": "bolt", "preset": "lightning",
      "start": 3.25, "duration": 0.75,
      "seed": 42, "intensity": 0.6, "color": "#b9e8ff"
    },
    {
      "id": "impact", "preset": "shake",
      "start": 3.25, "duration": 0.3, "intensity": 0.5
    }
  ]
}
```

`hero` must be a visual **clip ID**, not an asset UUID. Use `motion:"none"` on that image when custom effects supply its motion. All times are composition seconds; effects must last at least one output frame and fit inside the composition and, when targeted, the clip. Effects return to the underlying layout after their window; extend the duration to the end of the clip to retain a camera pose until the cut. Overlays paint above their target; frame-wide overlays paint above the scene. Simultaneous transforms compose in declaration order through isolated wrappers instead of overwriting existing GSAP transforms.

Shared parameters are `id`, `preset`, `start`, `duration`, optional `target`, `intensity` (0..1, default 0.6; zero disables the effect), and `seed` (unsigned 32-bit integer, default 1). Decorative presets also accept `color` (six-digit hex), `count` (1..48, default 16), and normalized `position:{x,y}` for bolts/bursts/symbols/explosions/trails. Camera presets accept optional `from`/`to` poses with `x`, `y` in target-local pixels and `scale` from 0.1..5. `pan` requires `to`; `shake` uses intensity instead of poses. `track-region` requires `region:{x,y,width,height}` inside the target and computes a maximum 5x zoom that centers that fixed region; this is **not automatic subject tracking**.

Omit `target` for frame-wide overlays/camera motion. Image animations require a target; `photo-stack` and `page-turn` require an image. `freeze-frame` accepts an image or video: for video, FFmpeg extracts the exact source-time frame using the clip trim/playback rate, and the frame is shown only during the effect window. Audio is not frozen, delayed, or otherwise changed. Custom camera/image transforms continue; use a still image with no other motion for a completely frozen punchline. `office-v1` supports frame-wide effects only; arbitrary SVG character targeting is intentionally not exposed.

For prompt-driven authoring, add `"enableCustomEffects":true` to `/v1/agent/videos` and explicitly request the presets/timings in the prompt. The agent uses the same validated catalog; effects never create sound automatically. Add supplied thunder or other sound clips through the existing audio array and source-excerpt controls.

Safety/compatibility boundaries: maximum 24 effects per composition and a total declared particle budget of 320; no live randomness, callback-driven drawing, shaders, WebGL, or network downloads. Weather/smoke/page turns are stylized; electric outlines follow the clip rectangle, not a segmented person's silhouette. `position` does not relocate full-frame weather. Confirmed **unchanged slideshow and office contracts reject all custom effects** rather than silently weakening their decoded verification. Uncontracted jobs retain artifact verification, not a claim of per-effect semantic verification. Lip sync is unchanged.

`npm run test:effects` renders both 20-preset showcase videos, an actual video freeze, combined native grading/custom effects, and an office effect example under `data/effects-test/`. It exercises the API/agent path without AI credentials, checks suppressed-callback backward seeks and effect-window isolation in Chrome, checks encoded frames/audio timing, and decodes the frozen video. The compatibility workflow runs it on macOS and Windows.

## Native HyperFrames and feature scope

The JSON API is a convenient, typed authoring surface, **not a claim to reproduce every Studio/CLI workflow as a new API**. The pinned upstream CLI is installed in full (`npm run hyperframes -- --help`). Native HTML preserves the open-source composition/render capabilities beyond JSON:

| Capability | Access |
|---|---|
| GSAP, CSS, WAAPI, Lottie, Anime.js, Three.js/custom `hf-seek` adapters | Trusted native compositions; supply runtime files/resources |
| Sub-compositions, SVG/canvas graphics, charts, maps, shader transitions, caption/overlay blocks | Native HTML and upstream registry items |
| Native treatments, palettes, LUTs | JSON treatments or native HTML |
| Variables and parametrized renders | Native request `variables`; resubmit to render variations |
| MP4, WebM, MOV/ProRes, GIF, PNG sequences, HLS | Both render endpoints |
| Timeline inspection, snapshots, beat/audio analysis, registry authoring and other developer tools | Installed upstream CLI on saved composition directories |
| AI planning, image generation, narration | LangGraph video agent using the free-tier framework's exported helpers |

Enable `ENABLE_NATIVE_HTML=true` **only for trusted callers**:

```bash
curl -sS http://127.0.0.1:3000/v1/native-renders \
  -H 'Content-Type: application/json' \
  --data-binary @examples/native.json
```

A native request contains `files` (must include `index.html`), optional `assets: [{"assetId": "...", "name": "photo.png"}]`, `registryItems: ["shader-wipe"]`, `variables`, and `output`. Assets are copied into `assets/`; GSAP is available at `lib/gsap.min.js`. Audio assets should be named `.wav`, since uploads are normalized. Fonts, WASM, and Lottie binaries can be uploaded as native resources and referenced the same way. JSON/CSS/JS/HTML files can be supplied under subdirectories. Install registry blocks with `registryItems` and **mount/use them in your HTML**; installation alone does not add them to the timeline.

Native paths use forward slashes on every OS. File paths and asset names must be unique ignoring case; Windows device names (`CON`, `NUL`, `COM1`, etc.) and case variants of the reserved `assets/`/`lib/` directories are rejected on all platforms so the same request remains portable.

Native JavaScript executes in Chrome and is **not a hostile-code sandbox**. Native compositions can request external resources; use self-contained assets for deterministic/private rendering. Browser sandboxing does not turn arbitrary HTML into a safe multi-tenant service. API/provider credentials are not inherited by renderer subprocesses, outside-project files are refused, and backend rendering disables HyperFrames telemetry. The duration and JSON layout limits apply to structured plans; trusted native authors are responsible for the root metadata and resource budget.

Paid Studio features, HeyGen cloud/account operations, proprietary remaking/podcast workflows, and AI video generation/ASR/background-removal integrations are **not implemented by this backend**. Upstream local-AI commands are available in the installed CLI but are not used by the API.

## Free-tier framework + LangGraph

Our agent keeps its domain-specific plan/validation workflow. Underneath it calls the actual framework's **`callTextLlm`**, **`createImageGenTool`**, and **`createAudioGenTool`** exports. Opt-in vision uses its exported **`createVisionProviders` + `FreeTierOrchestrator.invoke`**, passing actual image bytes. It does **not** instantiate the framework's Neon-backed `DeepAgentRunner`, `StateStore`, or database checkpointer. General research/live-data subagents and web tools are not automatically enabled.

The framework and its orchestrator are pinned to Git commits in `package.json`/`package-lock.json` for reproducible installs. The orchestrator is a Git dependency so its `prepare` build runs during installation; the committed upstream `dist/` snapshot alone is incomplete. Image/audio providers are the ones implemented by that pinned framework, not replacements written here.

Fill applicable placeholders in `.env`:

| Variables | Meaning |
|---|---|
| `GROQ_API_KEY`, `HUGGINGFACE_API_KEY`, `NVIDIA_API_KEY`, `REQUESTY_API_KEY`, `FREEAI_API_KEY`, `SAMBANOVA_API_KEY`, `CEREBRAS_API_KEY` | Configure at least one text provider |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Cloudflare text-provider credentials |
| `*_TEXT_MODEL` | Served text model; defaults follow the pinned framework |
| `AI_TEXT_PROVIDER`, `AI_VISION_PROVIDER` | `auto` or an explicit provider name; independently filters the framework's configured providers for each operation |
| `*_VISION_MODEL` | Vision model for opted-in asset analysis/snapshot review; defaults follow the framework |
| `NVIDIA_API_KEY_1..N`, `REQUESTY_API_KEY_1..N`, `FREEAI_API_KEY_1..N`, Cloudflare numbered credentials | Additional rotating keys; keep numbering contiguous |
| `AI_IMAGE_MODEL`, `AI_IMAGE_WIDTH`, `AI_IMAGE_HEIGHT` | Framework Pollinations image generation |
| `GROQ_API_KEY_1..N`, `AI_TTS_MODEL`, `AI_TTS_VOICE` | Framework Groq narration; a plain `GROQ_API_KEY` is reused when `_1` is absent |
| `AI_TEXT_TEMPERATURE`, `AI_MAX_TOKENS` | Planner sampling/token limit |
| `AI_REQUEST_TIMEOUT_MS`, `AI_CALL_TIMEOUT_MS` | Per-request timeout and total call budget, including upstream retries |

The exported text factory currently orders configured providers **Cloudflare -> Requesty -> NVIDIA -> FreeAI -> Groq -> Cerebras -> HuggingFace -> SambaNova**, with quota rotation handled inside the framework's orchestrator. This is the helper's order, not `DeepAgentRunner`'s different provider sequence. Images use its Pollinations tool; narration uses its Groq TTS tool with key rotation. Provider/model availability and free-tier terms are external dependencies, not guarantees of this backend.

Each framework call runs in an isolated subprocess with only relevant provider environment variables; credentials are not written into request/checkpoint files. Cancellation/timeout terminates the call rather than leaving upstream tool requests and file writes running. Temporary call files are removed on normal completion/failure/cancellation. Provider cooldowns are per call; persisted agent checkpoints preserve completed work across process restarts.

Windows subprocesses retain essential OS variables (including case-insensitive PATH, SystemRoot, AppData and browser locations), not the full parent environment. Cancellation/timeouts use Windows' built-in `taskkill.exe` with the specific child PID and its descendants; logs are closed before command completion so retries and cleanup do not retain open log handles. Stop the foreground server with Ctrl+C for graceful checkpoint/queue shutdown; force-closing the terminal relies on restart recovery.

Legacy direct-NVIDIA settings (`NVIDIA_LLM_MODEL`, `NVIDIA_LLM_BASE_URL`, `NVIDIA_IMAGE_ENDPOINT`, `NVIDIA_TTS_ENDPOINT`, etc.) are no longer used. For NVIDIA **through the framework**, use `NVIDIA_TEXT_MODEL` and `NVIDIA_API_URL`. Provider `*_API_URL` overrides are **full inference URLs**, including `/chat/completions`, not base URLs. There is no direct-NVIDIA fallback. A different adapter can implement `AiProvider` in `src/ai.ts` and be injected into `createApp`.

```bash
curl -sS http://127.0.0.1:3000/v1/agent/videos \
  -H 'Content-Type: application/json' \
  -d '{
    "prompt": "Make a 10-second landscape video about a mountain sunrise, with two cinematic generated images, short narration and timed captions.",
    "duration": 10,
    "width": 1920,
    "height": 1080,
    "generateImages": true,
    "narrate": true,
    "assetIds": [],
    "output": {"format": "mp4", "quality": "high"}
  }'
```

The graph performs **optional asset analysis -> plan -> validate contract/schema -> bounded repair -> generate assets -> resolve timing**, followed by normal composition/render/output verification. By default it sends your prompt and selected asset metadata through the framework's configured text providers, not uploaded media bytes. With `analyzeAssets:true`, selected image bytes/video keyframes go to the vision provider and their observations go to the text planner. With `reviewVisuals:true`, rendered snapshots also go to vision. **On provider failover those payloads can be sent to another configured provider**; only configure providers approved for your data, or explicitly select one. Image-generation prompts go to Pollinations and narration text to Groq. Generated media is stored as real assets. Narration uses its actual synthesized duration; if it cannot fit, the job fails instead of truncating speech. Captions are plan-authored text timings, not word-aligned ASR.

For planning from existing uploads only, omit `generateImages` and `narrate`. Missing configuration, invalid plans, and upstream tools returning error strings produce explicit failures. CPU rendering works on macOS; `output.gpu=true` requests upstream GPU encoding on supported NVIDIA/FFmpeg hosts, not AI inference.

## API reference

| Method / route | Purpose |
|---|---|
| `GET /health` | HTTP liveness |
| `GET /v1/capabilities` | Configured features and limits |
| `GET /v1/schema` | JSON Schemas for all three job requests |
| `GET /v1/effects`, `/v1/effects/:name` | Native treatment catalog and detail |
| `GET /v1/custom-effects` | Opt-in procedural animation presets, schema and limits |
| `GET /v1/catalog?query=...` | Upstream block/component catalog |
| `POST /v1/assets`, `GET /v1/assets/:id` | Upload and metadata |
| `POST /v1/assets/:id/analyze` | Opt-in cached image/video observations or local audio energy |
| `POST /v1/requirements`, `GET /v1/requirements/:id` | Extract/read a draft contract and ambiguities |
| `POST /v1/requirements/:id/confirm` | Explicit confirmation with stale-draft hash protection |
| `POST /v1/renders` | Explicit JSON composition |
| `POST /v1/native-renders` | Trusted native HTML |
| `POST /v1/agent/videos` | Framework-backed LangGraph creation |
| `GET /v1/jobs?limit=20&offset=0`, `/v1/jobs/:id` | Jobs and status |
| `POST /v1/jobs/:id/cancel` | Cancel queued/active job |
| `POST /v1/jobs/:id/retry` | Retry failed/cancelled job using its existing checkpoints |
| `GET /v1/jobs/:id/plan`, `/v1/jobs/:id/log` | Editable plan and diagnostics |
| `GET /v1/jobs/:id/agent-state` | File-backed agent checkpoint |
| `GET /v1/jobs/:id/verification` | Successful/failed output verification report; 409 until available |
| `GET /v1/jobs/:id/download` | Download single-file output |
| `GET /v1/jobs/:id/artifacts`, `/v1/jobs/:id/artifacts/*` | Multi-file manifests/downloads |

Use `output.start/end` to render only a timeline range. GIF/PNG sequences have no audio. HLS/PNG sequence jobs return a file manifest; `/download` reports that those outputs need per-file downloads.

## Confirmed requirements and production verification

Ordinary prompts remain supported, but schema validity alone cannot establish that the agent understood a request. For exact supplied-media work:

1. Upload all resolved media. `POST /v1/requirements` accepts the same prompt, `assetIds`, dimensions, FPS and duration as an agent request, **without** an existing `requirements` field. Extraction makes at most three schema/JSON attempts and returns a persisted **draft**, its `hash`, and `ambiguities`; it does not approve the result.
2. Inspect/edit the returned `requirements` and resolve ambiguities. Submit `{ "expectedHash": "<current draft hash>", "requirements": { ... } }` to `POST /v1/requirements/:id/confirm`. This validates asset durations, dimensions, cuts and scene feasibility, and rejects stale hashes with 409. Confirmation is an explicit caller assertion, not an AI judgment.
3. Copy the confirmed document's **`requirements` object** into `POST /v1/agent/videos` or `/v1/renders`. There is no `requirementsId` lookup. Directly submitting a structured contract also constitutes explicit confirmation. Agent requests must list every contracted asset in `assetIds`; set `generateImages:false`, `narrate:false`. Generate/approve media first if it needs AI generation.
4. Planning checks exact media identity, source offsets, placement, gain/fades, dimensions and actions before proceeding. Contract violations trigger bounded planner repair, with a total three-attempt budget persisted across retries. A successful render is then decoded and verified; a mismatch leaves the job **failed**, not downloadable as a successful output.

`GET /v1/schema` exposes the full contract schemas. Both kinds use `version:1`, `width`, `height`, `fps`, `duration`, and resolved `audio` entries with `assetId`, `start`, `duration`, `sourceStart`, optional `playbackRate`/`volume`/`fadeIn`/`fadeOut`. Contract hashes ignore object key and declaration-array order while retaining duplicates.

| Contract kind | Supported guarantee |
|---|---|
| `slideshow` | `images:[{assetId,start,duration}]` must cover the entire timeline without gaps/overlaps, with frame-aligned cuts and input/output dimensions equal. Only unchanged full-screen stills are allowed: no overlays, fades, generated media or effects. Every decoded frame is compared at 96x54 with encoding tolerance. |
| `office` | Exact `scene:{template:"office-v1",actions:[...]}` plus `checks` of expected bay/pose states. Validated actions compile into consistent SVG characters and seekable GSAP animation. Decoded checkpoints measure character shirt positions, seated/standing pose and requested surprise mouths; transfer samples measure walking paths. Captions may be added, using `caption-` clip IDs. |

`office-v1` is deliberately bounded: 1280x720, Maya/Ben/Dev/Sam initially at their Project A desks, four A seats (0-3) and three usable B seats (0-2). Supported actions are `work`, `idea`, `move`, `escort`, `stand`, `look` (`behind`/`A`/`B`), `surprise`, and one Maya `phone` call. Every action specifies `actor`, `start`, `duration`; transfers specify `to` and `seat`, and escorts add `companion`/`companionSeat`. Shared-actor overlaps, occupied/reserved destinations, an escort without co-location, and looking behind without first standing fail validation. Minimum durations are 0.25s for work, 0.5s for idea/phone, and 1s for walking/surprise. Phone actions specify `text` and `audioClipId`, linked to supplied audio at the same start time and exact clip ID. Captions share a fixed area, so overlaps fail validation with precise repair feedback. State checks contain `time`, all four `locations`, optional `standing`/`surprised`; place them outside transfers/camera reaction effects. Torso-only pose measurement avoids confusing a raised phone arm with standing; decoded surprise-mouth assertions currently require a standing actor. This is a reusable action template, **not arbitrary text-to-character-animation or generative video**.

Strict output checking currently supports **full-range MP4 only**. Reports include actual frame count/timestamps, image/state/path measurements, independently reconstructed audio mix comparisons, quarter-second correlation/gain/error, measured lag (within 2 ms), silent gaps, cut-boundary errors, and output SHA-256. Audio comparisons account for source trims, speed, gain, overlaps and fades, with AAC tolerances. Scene renders use HyperFrames' low-memory screenshot profile with experimental fast capture disabled. Jobs without contracts explicitly report **artifact integrity only**, not semantic prompt compliance.

`analyzeAssets:true` adds content observations before planning. Images use vision; videos sample 10%, 50%, 90% of source duration. Successful results are cached by file content, kind, analyzer version and provider/model configuration, so duplicate uploads reuse them. Invalid vision responses get at most three format-repair attempts, then fail explicitly and are not cached. Keys are not included in cache files/identity. Audio analysis measures local RMS activity in quarter-second bins only: **no transcription, speech/music classification, dialogue validation or phoneme alignment**.

`reviewVisuals:true` requires a contract and saves additional vision observations of rendered snapshots. Successful individual observations are also cached by image bytes and provider/model identity, so a later retry can reuse already reviewed frames. These are supplementary probabilistic review evidence, **not an automatic semantic pass/fail verdict**. A requested review failing to return valid observations still fails the job explicitly. Inspect the saved frames/observations for creative and readability issues; raster/action checks do not prove every detail of arbitrary natural-language instructions or every transient gesture.

Select providers explicitly when required, e.g. `AI_TEXT_PROVIDER=nvidia` and `AI_VISION_PROVIDER=nvidia`; `auto` retains framework failover. A fatal authentication error in the first auto-selected provider is not silently bypassed. Accepted names and approved model configuration are exposed in `.env.example`/`/v1/schema`; image/TTS tools keep their framework-defined provider choices.

## Real-video test

```bash
npm test
npm run test:video
npm run test:exports
npm run test:framework
npm run test:production
```

`tests/VideoRenderTest.ts` exports `VideoRenderTest`. It synthesizes image/video/MP3 inputs with FFmpeg, uploads them **through the API**, applies native treatments/motion/text, places two distinct one-second audio excerpts at different video times (including playback-rate conversion and fades), renders an actual H.264 MP4, and downloads/probes/decodes it. Assertions verify video dimensions/duration, actual grayscale treatment and footage placement, silence outside the requested slots, and the selected excerpts' audio frequencies. No AI keys or network media are required; the first render may download Chrome and font resources.

The finished test video and editable project remain under `data/video-test/jobs/JOB_ID/`; temporary test inputs are removed. Unit/API tests also cover request validation, authentication, filesystem persistence/locking, non-destructive legacy migration, real framework text-provider rotation against a local fixture server, upstream media tools with mocked HTTP responses, cancellation, and LangGraph recovery from partially completed media generation. Live provider inference needs your configured services and is not asserted by these credential-free tests.

`test:exports` also renders the supplied trusted native/variables example to all six supported output formats and checks their downloadable artifacts. These outputs remain under `data/export-test/`.

`test:framework` exercises the compiled backend and framework subprocess against a local LLM fixture endpoint, through the agent API to a real HyperFrames MP4, and verifies JSON job/checkpoint persistence with a data path containing spaces. It leaves the video in `data/framework-test/paths with spaces/`.

`test:production` uses an explicitly injected contract-planning fixture (no live AI calls) and real HyperFrames to render a short strict image/audio video and a changed-timing office action scene. It then alters encoded outputs seven ways: imagery, gain, audio delay, source waveform, sound in silent gaps, office character positions and the surprised mouth. Production verification must reject each and persist a failed report. Outputs remain under `data/production-test/`. The compatibility workflow runs this on both target platforms; local native Windows execution still requires a Windows host.

The test runner expands its own file list instead of depending on shell globs. Portability tests cover Windows environment/executable resolution, paths with spaces, process failures/timeouts, closed log handles and portable native filenames. A Windows-only test verifies cancellation kills descendants. `.github/workflows/compatibility.yml` runs the unit suite, actual audio/effects video, six exports and compiled-framework video on Windows (Node 22) and macOS (Node 24) without live AI credentials.

### Live supplied-image / audio-timing test

```bash
NVIDIA_TEXT_MODEL=nvidia/nemotron-3.5-bolt-e4b AI_MAX_TOKENS=4096 AI_TEXT_TEMPERATURE=0 npm run test:assets -- --nvidia-text
```

In Windows PowerShell, set the same run-only values before invoking the test:

```powershell
$env:NVIDIA_TEXT_MODEL = 'nvidia/nemotron-3.5-bolt-e4b'
$env:AI_MAX_TOKENS = '4096'
$env:AI_TEXT_TEMPERATURE = '0'
npm run test:assets -- --nvidia-text
```

`tests/AssetTimingVideoTest.ts` exports `AssetTimingVideoTest`. It creates three original scenic PNGs and a 24-second original MP3, uploads the exact files through `/v1/assets`, and submits a **natural-language prompt**, not a prewritten composition, through `/v1/agent/videos`. The real framework-backed agent selects the assets and timings; the test never patches its plan or replaces its output. Image/audio generation and narration are disabled because the request uses supplied media.

| Image | Video interval | Audio's video interval | Excerpt from the supplied MP3 |
|---|---|---|---|
| Mountains | 0-3 seconds | 0.25-2.75 seconds | 6.25-8.75 seconds |
| Ocean | 3-7 seconds | 3.25-6.75 seconds | 0.5-4 seconds |
| City | 7-12 seconds | 7.25-11.75 seconds | 13.125-17.625 seconds |
| Same mountains again | 12-15 seconds | 12.5-14.5 seconds | 9.5-11.5 seconds |

The video uses hard cuts and unchanged full-screen images to make timing directly measurable. Audio plays at normal speed and volume `0.65`, with silence outside the four windows. Assertions check **every decoded frame**, actual frame timestamps, selected source waveforms throughout each excerpt, gain, all silent gaps and the waveform around each audio cut. Audio correlation must exceed `0.97`, each subsection must exceed `0.95`, and measured source/timeline lag must be within 2 ms; the report includes actual values. Unit regressions prove the assertions reject one-frame image errors, wrong excerpts, delayed audio, wrong volume and sound leaking past a cut.

Everything persists under `data/asset-timing-test/`: `inputs/` contains the supplied PNGs/MP3 and original music WAV, `prompt.txt` is the actual prompt, `request.json` includes uploaded asset IDs, `verification.json` records measured results and hashes, `review/contact-sheet.png` is a preview, and **`supplied-assets-timing.mp4`** is the finished video. Normal jobs, checkpoints and editable HyperFrames source remain under `jobs/JOB_ID/`.

This is a **live-provider test**, excluded from `npm test` and credential-free CI. It needs an approved text provider but no hosted image or speech service. `--nvidia-text` explicitly restricts the framework to NVIDIA without editing `.env`; omit it to use the configured provider sequence. Use a model served by your account. A subsequent invocation reuses the saved job; `npm run test:assets -- --verify-only` checks an already completed output without AI calls, while `--new-plan` submits a fresh live request with the same inputs and preserves previous jobs. The test fails explicitly if planning violates the prompt; passing this scenario does not guarantee arbitrary natural-language prompts are always interpreted correctly.

### Live office-comedy example

```bash
npm run demo:office
```

`tests/OfficeComedyVideo.ts` runs the real LangGraph agent and framework text/TTS helpers, saves its caption/dialogue storyboard, and renders `examples/office-comedy.ts` as an original 50-second animated office cartoon. The native authoring harness supplies the consistent four characters and their exact movements; it is not generated footage or a claim that the generic JSON agent automatically authors these SVG animations. The result includes native halftone/bloom treatments, camera/reaction animation, original synthesized comic music, and the final spoken HR line. All generated media, checkpoints, editable source and output remain under `data/office-comedy/`; the convenient final copy is `data/office-comedy/project-a-project-b.mp4`.

This is a **live-provider example**, excluded from the credential-free unit suite. `--prepare` stops after planning/dialogue, `--new-plan` starts a fresh checkpoint without deleting previous attempts, and `--nvidia-text` explicitly limits text calls to NVIDIA through the framework without modifying `.env`. On macOS, `--local-speech` explicitly substitutes the installed Samantha voice if hosted speech credentials are unavailable:

```bash
NVIDIA_TEXT_MODEL=nvidia/nemotron-3.5-bolt-e4b AI_MAX_TOKENS=4096 npm run demo:office -- --nvidia-text --local-speech
```

This per-run model selection leaves `.env` unchanged; use a model actually served by your NVIDIA account. The local-speech option is macOS-only and is recorded as such in `result.json`; the normal framework/Groq mode remains cross-platform. A cached completed checkpoint reuses its existing narration even if invocation options later change; use `--new-plan` when changing the actual spoken voice. The harness does not silently bypass provider authentication failures or substitute fake generated images.

New office productions save a random music seed and vary tempo, key, melody, swing and arrangement. `--new-plan` also chooses a new music seed; ordinary rerenders reuse the saved audio. The shared `originalSoundtrack(seconds, seed)` helper supports reproducible variations, while omitting the seed preserves the original deterministic fixtures byte-for-byte.

HyperFrames is Apache-2.0 licensed. This project uses its published package rather than copying upstream source.

### Bandwidth office comedy

```bash
npm run demo:bandwidth
```

`tests/BandwidthOfficeVideo.ts` creates a 34-second, 1280x720 cinematic/comic animated office video: a happy developer games and drinks coffee, his female boss watches from her glass office and calls his desk, and he reacts with shock and an awkward internal thought. The only visible text is the two dialogue captions. Original synthesized music is ducked during speech; telephone, reaction and synthetic laughter clips have explicit timeline/source windows.

The example uses real framework-backed NVIDIA story/LangGraph planning, then `examples/bandwidth-office.ts` supplies trusted SVG/GSAP choreography rendered by actual HyperFrames. Native halftone/bloom and the opt-in shake/speed-line presets supply the comic reaction. This is authored animation, not generated live-action footage or a new generic scene template; existing API flows remain unchanged.

Outputs, editable source, uploaded assets and checkpoints persist under `data/bandwidth-office/`; the finished movie is **`bandwidth.mp4`**, with `contact-sheet.png` and `verification.json`. The harness checks decoded frame timestamps, caption boundaries, independently sought scene samples, coffee/phone poses and the original mixed soundtrack before marking its job successful. Authoritative blueprint mismatches participate in the agent's existing three-attempt repair loop; incompatible cached plans cannot bypass those checks.

Facial details are clipped to the developer's face, with explicit checks against unexpected detached strokes and non-finite SVG geometry. Decoded scene samples are retained for visual inspection. These checks protect the authored scene; they do not guarantee that arbitrary SVGs have correct anatomy.

Laughter is one **0.9-second burst at 25.8-26.7 seconds**, with no chorus or looping; only music continues afterward. A new production chooses and persists its music seed. Repeat runs reuse cached media and planning; `npm run demo:bandwidth -- --new-music` chooses a different arrangement, starts a matching plan, and preserves previous job artifacts.

This live-provider example is excluded from the credential-free suite. Its initial run needs NVIDIA text credentials. Speech uses installed macOS Samantha/Daniel voices because the configured framework/Groq speech credential returned HTTP 401; `.env` is not modified and no lip-sync stack is added. On Windows, first supply `boss.wav`, `thought.wav` and a 0.9-second `laugh-once.wav` in `data/bandwidth-office/production-media/` instead of invoking macOS speech. Laughter is synthesized locally, not a stock audience recording.

### Regenerated examples using the production path

```bash
AI_TEXT_PROVIDER=nvidia AI_VISION_PROVIDER=nvidia \
NVIDIA_TEXT_MODEL=nvidia/nemotron-3.5-lightning-30b-a3b \
NVIDIA_VISION_MODEL=nvidia/nemotron-3.5-super-vl-120b-a12b \
AI_MAX_TOKENS=12000 npm run demo:verified
```

In PowerShell set those `$env:NAME = 'value'` variables individually, then run `npm run demo:verified`. Use models actually available to your account. The command never edits `.env`.

`tests/VerifiedExamples.ts` regenerates **both** examples through the normal live framework-backed `/v1/agent/videos` endpoint, with explicit confirmed contracts, actual asset analysis and rendered vision review enabled. The supplied-image example also exercises draft extraction/explicit confirmation and cache reuse. Its original fixture prompt supplies the exact four image/audio windows listed above. The office contract supplies the exact action schedule, including both return trips and escorts; the agent submits `composition.scene`, timed audio and captions, and the production compiler executes those actions. It no longer substitutes a native handwritten choreography for that agent output.

The original HR recording is reused as a supplied WAV; **no new speech/transcription/lip-sync stack was added**. By default the harness reads the previous `data/office-comedy/storyboard.json` and normalized voice asset. On a fresh machine, supply an existing recording of the HR line with `--voice-file "C:/media/hr-dialogue.wav"`; this is cross-platform and does not invoke macOS speech. Changing the supplied voice after an existing run requires `--new-plan`. Original comic music and the three scenic images/MP3 are generated locally as deterministic fixtures.

Finished copies are **`data/verified-examples/assets.mp4`** and **`data/verified-examples/office.mp4`**, with `assets-verification.json`/`office-verification.json`, actual prompts/requests, original uploads, requirements, checkpoints, review frames and editable HyperFrames projects retained. Earlier example outputs are not overwritten. Use `--assets-only` or `--office-only` to run one, `--new-plan` for fresh jobs while preserving old job directories, or `--verify-only` to re-decode completed outputs and check their recorded hashes without any AI calls.
