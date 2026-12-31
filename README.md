# CardSheet — Local Batch Image & AI Portrait Cropper

A 100% client-side, offline browser studio for batch cropping photos and auto-framing passport/ID portraits with local AI.

Zero backend, zero cloud uploads, zero build step, and zero external CDN requests — sensitive photos never leave your computer.

## Running Locally

**Option 1 — Local server (recommended for MediaPipe BlazeFace AI):**
```bash
npx serve .
# or
python -m http.server 8000
```
Open `http://127.0.0.1:8080/` (or the printed port).

**Option 2 — Direct open (zero setup):**
Double-click `index.html` directly. Face detection automatically uses the embedded local OpenCV Haar Cascade fallback (no `fetch()` needed on `file://`).

## Crop Modes

1. **ID / Portrait (AI Face Crop)** — Vendored MediaPipe BlazeFace Short Range (6 facial keypoints) over HTTP(S), with embedded OpenCV Haar Cascade fallback on `file://`. Presets include `ID Badge / Headshot (3:4)` (default), US Passport (`2×2 in`), EU/UK/India (`35×45 mm`), India Visa/OCI, Canada Passport (`50×70 mm`), and 1:1 Square Profile, with eye-midpoint centering, head-size and eye-line sliders, passport framing guides, draggable frame override, and low-confidence warnings.
2. **Manual Crop (Uniform / Individual)** — Drag an 8-handle crop box on the first image to apply the same relative crop across the whole batch (Uniform), or adjust each image independently (Individual), with aspect-ratio presets (`Free`, `1:1`, `4:3`, `3:2`, `16:9`, `3:4`, `ID CR80`).
3. **Pixel / % Crop** — Crop to exact `W × H` pixels with crop-to-fill or exact-box fit and a 9-point anchor grid, or trim a percentage from each edge (linked or independent).
4. **Shape Crop** — Rectangle, Rounded Rectangle (0–50% corner radius), and Circle cutout with real PNG/WebP transparency and draggable framing.

## Export & File Extensions

- **Formats:** `Original` (matches input, auto-upgrades shape cutouts to PNG to keep alpha), `.png`, `.jpg`, `.jpeg`, `.webp`, and uncompressed 24-bit `.bmp` (pure-JS encoder).
- **Quality slider** (`50%–100%`, default `92%`) for lossy formats.
- **Filename templates:** `{name}` (default), `id_card_{n}`, `{name}_crop`, or custom templates.
- **Per-item overrides:** Click any item's name to rename it inline and/or pick a different extension via its dropdown; each file in the ZIP is genuinely encoded in its chosen format.
- **Single-page review & actions:** Rotate 90°, Edit on stage, Single Download, Delete (with Undo toast), plus sequential batch processing with **Pause / Resume** and **Cancel Batch** controls.

## Project Structure

```text
index.html
styles.css
js/
  image-loader.js      # JPG, PNG, WebP, BMP, AVIF + multi-page TIFF (UTIF.js)
  detector.js          # OpenCV.js init (cv.then safe) & rotateCanvas helper
  face-detector.js     # Local MediaPipe BlazeFace + OpenCV Haar fallback
  crop-engines.js      # Portrait framing, Manual, Pixel/%, and Shape crop engines
  stage-editor.js      # Interactive 8-handle drag/resize & framing guide canvas
  exporter.js          # Format/BMP encoders, templates, JSZip batch export
  sample-generator.js  # Built-in sample portrait specimen
  app.js               # State, mode switcher, filmstrip, grid, and undo toast
vendor/
  opencv.js                            # OpenCV 4.10.0 self-contained WASM
  haarcascade_frontalface_default.js   # Embedded Haar cascade for file:// fallback
  jszip.min.js                         # JSZip 3.10.1
  UTIF.js                              # UTIF 3.1.0 TIFF decoder
  pako_inflate.min.js                  # Deflate decompression for TIFF
  mediapipe/                           # Local MediaPipe BlazeFace bundle & model
```
