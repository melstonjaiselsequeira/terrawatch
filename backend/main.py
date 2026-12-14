from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from PIL import Image, ImageDraw, ImageFilter, UnidentifiedImageError
import numpy as np
import base64
import io
import os
from datetime import datetime, timezone

app = FastAPI(
    title="TerraWatch AI",
    description="Satellite screenshot change detection prototype",
    version="1.7.0",
)

# Set FRONTEND_URL in environment variables if you use a custom frontend domain.
# Vercel preview/production domains and local dev ports are permitted automatically.
frontend_url = os.getenv("FRONTEND_URL", "").strip().rstrip("/")
allowed_origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]
if frontend_url:
    allowed_origins.append(frontend_url)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_origin_regex=r"(https://[a-zA-Z0-9-]+(?:-[a-zA-Z0-9-]+)*\.vercel\.app|http://(localhost|127\.0\.0\.1)(:\d+)?)",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

ALLOWED_TYPES = {"image/jpeg", "image/png", "image/webp"}

# Approximate site polygon for the exact screenshot framing shared earlier.
# Coordinates are normalized x,y values in the range 0..1.
# Recalibrate whenever either uploaded image is cropped/framed differently.
SITE_POLYGON = [
    (0.15, 0.92),
    (0.25, 0.34),
    (0.65, 0.12),
    (0.94, 0.60),
    (0.76, 0.73),
    (0.79, 0.75),
]

# Heuristic RGB screenshot settings, not scientifically validated thresholds.
# The algorithm requires evidence that a pixel looked vegetated BEFORE
# and then became less green, rather than flagging any color difference.
MIN_BEFORE_EXG = 12.0
MIN_EXG_DROP = 22.0
MIN_REGION_FRACTION = 0.0005
MAX_REGIONS = 30


def decode_image(data: bytes) -> np.ndarray:
    try:
        with Image.open(io.BytesIO(data)) as img:
            return np.asarray(img.convert("RGB"), dtype=np.uint8)
    except (UnidentifiedImageError, OSError, ValueError):
        raise ValueError("Could not read image. Upload a valid JPG, PNG, or WEBP.")


def to_data_url(image: np.ndarray) -> str:
    pil_img = Image.fromarray(image)
    if pil_img.mode not in ("RGB", "L"):
        pil_img = pil_img.convert("RGB")
    buf = io.BytesIO()
    pil_img.save(buf, format="JPEG", quality=88)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def resize_image(image: np.ndarray, width: int, height: int) -> np.ndarray:
    pil_img = Image.fromarray(image).resize((width, height), Image.Resampling.LANCZOS)
    return np.asarray(pil_img, dtype=np.uint8)


def _to_gray_f32(image: np.ndarray) -> np.ndarray:
    return (
        0.299 * image[:, :, 0].astype(np.float32)
        + 0.587 * image[:, :, 1].astype(np.float32)
        + 0.114 * image[:, :, 2].astype(np.float32)
    )


def _shift_image(image: np.ndarray, dx: int, dy: int):
    h, w = image.shape[:2]
    aligned = np.zeros_like(image)
    valid_mask = np.zeros((h, w), dtype=np.uint8)

    src_x0 = max(0, -dx)
    src_y0 = max(0, -dy)
    src_x1 = min(w, w - dx)
    src_y1 = min(h, h - dy)

    if src_x1 <= src_x0 or src_y1 <= src_y0:
        return aligned, valid_mask

    dst_x0 = max(0, dx)
    dst_y0 = max(0, dy)
    dst_x1 = dst_x0 + (src_x1 - src_x0)
    dst_y1 = dst_y0 + (src_y1 - src_y0)

    aligned[dst_y0:dst_y1, dst_x0:dst_x1] = image[src_y0:src_y1, src_x0:src_x1]
    valid_mask[dst_y0:dst_y1, dst_x0:dst_x1] = 255
    return aligned, valid_mask


def align_images(reference: np.ndarray, moving: np.ndarray):
    """Align moving image to reference using FFT phase correlation (translation)."""
    h, w = reference.shape[:2]
    empty_mask = np.zeros((h, w), dtype=np.uint8)

    # Downsample for fast FFT correlation while keeping accurate pixel shift.
    max_dim = 512.0
    scale = min(1.0, max_dim / max(w, h))
    sw, sh = max(16, int(round(w * scale))), max(16, int(round(h * scale)))
    ref_small = _to_gray_f32(resize_image(reference, sw, sh))
    mov_small = _to_gray_f32(resize_image(moving, sw, sh))

    diagnostics = {
        "method": "fft_phase_correlation",
        "shift_px": [0, 0],
        "correlation": None,
        "overlap_ratio": None,
    }

    if float(ref_small.std()) < 1e-3 or float(mov_small.std()) < 1e-3:
        return moving, False, empty_mask, diagnostics

    # Apply Hanning window to suppress border wraparound artifacts.
    wy = np.hanning(sh).astype(np.float32)
    wx = np.hanning(sw).astype(np.float32)
    window = np.outer(wy, wx)

    ref_w = (ref_small - ref_small.mean()) * window
    mov_w = (mov_small - mov_small.mean()) * window

    f_ref = np.fft.fft2(ref_w)
    f_mov = np.fft.fft2(mov_w)
    cross_power = f_ref * np.conj(f_mov)
    denom = np.abs(cross_power) + 1e-8
    corr_map = np.fft.ifft2(cross_power / denom).real

    peak_y, peak_x = np.unravel_index(int(np.argmax(corr_map)), corr_map.shape)
    if peak_y > sh // 2:
        peak_y -= sh
    if peak_x > sw // 2:
        peak_x -= sw

    dx = int(round(peak_x / scale))
    dy = int(round(peak_y / scale))
    diagnostics["shift_px"] = [dx, dy]

    aligned, valid_mask = _shift_image(moving, dx, dy)
    overlap_ratio = float(np.count_nonzero(valid_mask)) / max(1, w * h)
    diagnostics["overlap_ratio"] = round(overlap_ratio, 3)
    if overlap_ratio < 0.50:
        return moving, False, empty_mask, diagnostics

    # Verify visual similarity on the overlapping region using normalized cross-correlation.
    ref_gray = _to_gray_f32(reference)
    aln_gray = _to_gray_f32(aligned)
    overlap = valid_mask > 0
    r_vals = ref_gray[overlap]
    a_vals = aln_gray[overlap]
    r_std = float(r_vals.std())
    a_std = float(a_vals.std())
    if r_std < 1e-3 or a_std < 1e-3:
        return moving, False, empty_mask, diagnostics

    ncc = float(np.mean((r_vals - r_vals.mean()) * (a_vals - a_vals.mean())) / (r_std * a_std))
    diagnostics["correlation"] = round(ncc, 3)
    if ncc < 0.12:
        return moving, False, empty_mask, diagnostics

    return aligned, True, valid_mask, diagnostics


def normalize_luminance(reference: np.ndarray, moving: np.ndarray) -> np.ndarray:
    """Match global YCbCr luminance; local shadows and seasonal differences remain."""
    ref_ycbcr = np.asarray(Image.fromarray(reference).convert("YCbCr"), dtype=np.uint8)
    mov_ycbcr = np.asarray(Image.fromarray(moving).convert("YCbCr"), dtype=np.uint8).copy()

    ref_y = ref_ycbcr[:, :, 0].astype(np.float32)
    mov_y = mov_ycbcr[:, :, 0].astype(np.float32)
    ref_mean, ref_std = float(ref_y.mean()), float(ref_y.std())
    mov_mean, mov_std = float(mov_y.mean()), float(mov_y.std())

    if mov_std > 1e-5:
        adjusted = (mov_y - mov_mean) * (max(ref_std, 1.0) / mov_std) + ref_mean
        mov_ycbcr[:, :, 0] = np.clip(adjusted, 0, 255).astype(np.uint8)

    return np.asarray(Image.fromarray(mov_ycbcr, mode="YCbCr").convert("RGB"), dtype=np.uint8)


def build_site_mask(image: np.ndarray) -> np.ndarray:
    h, w = image.shape[:2]
    mask_img = Image.new("L", (w, h), 0)
    points = [(round(x * (w - 1)), round(y * (h - 1))) for x, y in SITE_POLYGON]
    ImageDraw.Draw(mask_img).polygon(points, fill=255)
    return np.asarray(mask_img, dtype=np.uint8)


def _gaussian_blur_f32(arr: np.ndarray) -> np.ndarray:
    """Separable 5x5 Gaussian blur ([1, 4, 6, 4, 1] / 16) in NumPy."""
    p = np.pad(arr, ((0, 0), (2, 2)), mode="edge")
    h_blur = (p[:, :-4] + 4.0 * p[:, 1:-3] + 6.0 * p[:, 2:-2] + 4.0 * p[:, 3:-1] + p[:, 4:]) * (1.0 / 16.0)
    p2 = np.pad(h_blur, ((2, 2), (0, 0)), mode="edge")
    return (p2[:-4, :] + 4.0 * p2[1:-3, :] + 6.0 * p2[2:-2, :] + 4.0 * p2[3:-1, :] + p2[4:, :]) * (1.0 / 16.0)


def excess_green(image: np.ndarray) -> np.ndarray:
    """Simple normalized RGB excess-green proxy; not NDVI."""
    f = image.astype(np.float32)
    r, g, b = f[:, :, 0], f[:, :, 1], f[:, :, 2]
    total = r + g + b + 1e-6
    rn, gn, bn = r / total, g / total, b / total
    return (2.0 * gn - rn - bn) * 255.0


def _extract_regions(mask: np.ndarray, min_area: int, valid_pixels: int):
    """Fast scanline run-length 8-connected components extraction."""
    h, w = mask.shape
    binary = (mask > 0).astype(np.uint8)

    parent = []

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb

    row_runs = []
    prev_runs = []

    for y in range(h):
        row = binary[y]
        if not row.any():
            row_runs.append([])
            prev_runs = []
            continue

        padded = np.empty(w + 2, dtype=np.uint8)
        padded[0] = 0
        padded[1:-1] = row
        padded[-1] = 0
        diffs = np.diff(padded.astype(np.int8))
        starts = np.flatnonzero(diffs == 1)
        ends = np.flatnonzero(diffs == -1)

        cur_runs = []
        p_idx = 0
        n_prev = len(prev_runs)
        for s, e in zip(starts.tolist(), ends.tolist()):
            lbl = len(parent)
            parent.append(lbl)
            # 8-connectivity: overlap if prev_end > s - 1 and prev_start < e + 1
            while p_idx < n_prev and prev_runs[p_idx][1] <= s - 1:
                p_idx += 1
            j = p_idx
            while j < n_prev and prev_runs[j][0] < e + 1:
                union(lbl, prev_runs[j][2])
                j += 1
            cur_runs.append((s, e, lbl))

        row_runs.append(cur_runs)
        prev_runs = cur_runs

    # Accumulate area and bounding boxes per root label.
    comp_stats = {}
    for y, runs in enumerate(row_runs):
        for s, e, lbl in runs:
            root = find(lbl)
            length = e - s
            if root not in comp_stats:
                comp_stats[root] = [length, s, y, e - 1, y]
            else:
                st = comp_stats[root]
                st[0] += length
                if s < st[1]:
                    st[1] = s
                if e - 1 > st[3]:
                    st[3] = e - 1
                st[4] = y

    kept = [
        (root, area, min_x, min_y, max_x, max_y)
        for root, (area, min_x, min_y, max_x, max_y) in comp_stats.items()
        if area >= min_area
    ]
    kept.sort(key=lambda item: item[1], reverse=True)
    kept = kept[:MAX_REGIONS]

    kept_roots = {item[0] for item in kept}
    clean_mask = np.zeros_like(mask)
    if kept_roots:
        for y, runs in enumerate(row_runs):
            for s, e, lbl in runs:
                if find(lbl) in kept_roots:
                    clean_mask[y, s:e] = 255

    regions = []
    for idx, (_, area, min_x, min_y, max_x, max_y) in enumerate(kept, start=1):
        regions.append({
            "id": idx,
            "x": int(min_x),
            "y": int(min_y),
            "width": int(max_x - min_x + 1),
            "height": int(max_y - min_y + 1),
            "pixels": int(area),
            "relative_size_pct": round(area / valid_pixels * 100, 3),
        })

    return clean_mask, regions


def make_change_mask(before: np.ndarray, after: np.ndarray, valid_mask: np.ndarray):
    before_blur = np.asarray(
        Image.fromarray(before).filter(ImageFilter.GaussianBlur(radius=1.5)), dtype=np.uint8
    )
    after_blur = np.asarray(
        Image.fromarray(after).filter(ImageFilter.GaussianBlur(radius=1.5)), dtype=np.uint8
    )

    exg_before = _gaussian_blur_f32(excess_green(before_blur))
    exg_after = _gaussian_blur_f32(excess_green(after_blur))
    exg_drop = exg_before - exg_after

    # Require BOTH (1) meaningful green signal in the before image and
    # (2) a drop in that signal. This avoids flagging pixels just because
    # their color differs between dates.
    candidate = (exg_before >= MIN_BEFORE_EXG) & (exg_drop >= MIN_EXG_DROP) & (valid_mask > 0)
    mask_img = Image.fromarray(np.where(candidate, 255, 0).astype(np.uint8), mode="L")

    # Clean speckles (morphological open 5x5) and join nearby candidate pixels (close 9x9).
    mask_img = mask_img.filter(ImageFilter.MinFilter(size=5)).filter(ImageFilter.MaxFilter(size=5))
    mask_img = mask_img.filter(ImageFilter.MaxFilter(size=9)).filter(ImageFilter.MinFilter(size=9))
    mask = np.asarray(mask_img, dtype=np.uint8)
    mask = np.where(valid_mask > 0, mask, 0).astype(np.uint8)

    valid_pixels = max(1, int(np.count_nonzero(valid_mask)))
    min_area = max(150, int(valid_pixels * MIN_REGION_FRACTION))
    clean_mask, regions = _extract_regions(mask, min_area, valid_pixels)
    return clean_mask, regions, min_area


@app.get("/")
def root():
    return {"name": "TerraWatch AI", "status": "running", "version": app.version}


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/analyze")
async def analyze(
    before: UploadFile = File(...),
    after: UploadFile = File(...),
    use_site_polygon: bool = Form(False),
):
    if before.content_type not in ALLOWED_TYPES or after.content_type not in ALLOWED_TYPES:
        raise HTTPException(status_code=400, detail="Upload JPG, PNG, or WEBP images.")

    try:
        before_bytes, after_bytes = await before.read(), await after.read()
        if not before_bytes or not after_bytes:
            raise ValueError("One or both uploaded images are empty.")
        before_original = decode_image(before_bytes)
        after_original = decode_image(after_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    orig_h, orig_w = after_original.shape[:2]
    scale = min(1.0, 1200.0 / max(orig_w, orig_h))
    width, height = max(1, int(orig_w * scale)), max(1, int(orig_h * scale))
    before_img = resize_image(before_original, width, height)
    after_img = resize_image(after_original, width, height)

    site_mask = (
        build_site_mask(after_img)
        if use_site_polygon
        else np.full((height, width), 255, dtype=np.uint8)
    )
    aligned_before, alignment_ok, overlap_mask, alignment_info = align_images(after_img, before_img)

    warnings = [
        "This is a heuristic RGB screenshot detector, not a validated satellite land-cover model.",
        "Google Earth labels, shadows, seasonal changes, and imagery enhancement may cause false detections.",
    ]
    if use_site_polygon:
        warnings.insert(
            1,
            "The site polygon is approximate and only valid for the previously shared screenshot framing.",
        )

    if not alignment_ok:
        warnings.append("Image alignment failed; change score suppressed.")
        before_preview = before_img
        valid_mask = np.zeros((height, width), dtype=np.uint8)
        clean_mask = np.zeros_like(valid_mask)
        regions = []
        min_area = max(150, int(np.count_nonzero(site_mask) * MIN_REGION_FRACTION))
        changed_pixels, changed_pct = 0, 0.0
        change_level = "Unavailable"
    else:
        before_img = normalize_luminance(after_img, aligned_before)
        valid_mask = np.where((site_mask > 0) & (overlap_mask > 0), 255, 0).astype(np.uint8)
        before_preview = before_img
        clean_mask, regions, min_area = make_change_mask(before_img, after_img, valid_mask)
        valid_pixels = max(1, int(np.count_nonzero(valid_mask)))
        changed_pixels = int(np.count_nonzero(clean_mask))
        changed_pct = round(changed_pixels / valid_pixels * 100, 2)

        if changed_pct >= 50:
            change_level = "Review required"
            warnings.append(
                "More than half the selected area is flagged. Inspect the binary mask; "
                "do not interpret this percentage as confirmed cleared land."
            )
        elif changed_pct >= 15:
            change_level = "High candidate vegetation loss"
        elif changed_pct >= 5:
            change_level = "Moderate candidate vegetation loss"
        elif changed_pct >= 1:
            change_level = "Low candidate vegetation loss"
        else:
            change_level = "Minimal candidate vegetation loss"

    overlay = after_img.copy()
    selected = clean_mask > 0
    if selected.any():
        red_rgb = np.array([235.0, 40.0, 30.0], dtype=np.float32)
        blended = (0.55 * after_img[selected].astype(np.float32) + 0.45 * red_rgb).astype(np.uint8)
        overlay[selected] = blended

    overlay_pil = Image.fromarray(overlay)
    draw = ImageDraw.Draw(overlay_pil)
    box_color = (245, 230, 30)
    for region in regions[:20]:
        x, y, rw, rh = region["x"], region["y"], region["width"], region["height"]
        draw.rectangle([x, y, x + rw, y + rh], outline=box_color, width=2)
        draw.text((x, max(4, y - 14)), f"R{region['id']}", fill=box_color)
    overlay = np.asarray(overlay_pil, dtype=np.uint8)

    report = {
        "project": "TerraWatch AI",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "before_filename": before.filename or "before image",
        "after_filename": after.filename or "after image",
        "image_dimensions": {"width": width, "height": height},
        "alignment": {"succeeded": alignment_ok, "diagnostics": alignment_info},
        "analysis": {
            "method": "FFT phase-correlation alignment + YCbCr luminance normalization + before-vegetation ExG proxy + ExG decrease threshold + morphology",
            "minimum_before_exg": MIN_BEFORE_EXG,
            "minimum_exg_drop": MIN_EXG_DROP,
            "minimum_region_pixels": min_area,
            "site_polygon_enabled": use_site_polygon,
            "site_polygon_normalized_points": SITE_POLYGON if use_site_polygon else None,
        },
        "results": {
            "changed_pixel_count": changed_pixels,
            "changed_area_percentage": changed_pct,
            "analysis_area_pixels": int(np.count_nonzero(valid_mask)),
            "detected_regions": len(regions),
            "change_level": change_level,
        },
        "regions": regions,
        "warnings": warnings,
        "interpretation": "Candidate vegetation loss only. RGB screenshots cannot confirm deforestation or real-world area.",
        "limitations": (
            (["The site polygon is approximate and tied to the original screenshot framing."] if use_site_polygon else [])
            + [
                "Excess green is an RGB proxy, not NDVI or a trained classifier.",
                "Image dates may differ in lighting, season, atmosphere, and processing.",
                "The changed percentage is a pixel ratio, not real-world land area.",
            ]
        ),
    }

    return JSONResponse({
        "before_preview": to_data_url(before_preview),
        "after_preview": to_data_url(after_img),
        "overlay": to_data_url(overlay),
        "mask": to_data_url(clean_mask),
        "stats": {
            "width": width, "height": height,
            "changed_pixel_count": changed_pixels,
            "changed_area_percentage": changed_pct,
            "detected_regions": len(regions),
            "threshold": MIN_EXG_DROP,
            "change_level": change_level,
            "alignment_succeeded": alignment_ok,
            "warnings": warnings,
        },
        "regions": regions,
        "report": report,
    })
