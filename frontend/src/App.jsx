import React, { useEffect, useState } from 'react';
import { Satellite, Upload, ScanSearch, FileDown, ShieldCheck, Activity, Image as ImageIcon, AlertTriangle, CheckCircle2, LoaderCircle, ArrowRight, Sparkles, Clock } from 'lucide-react';

// Use same-origin /api in production (single Vercel project) and localhost in Vite dev.
const API = (
  import.meta.env.VITE_API_URL ??
  (import.meta.env.DEV ? 'http://127.0.0.1:8000' : '/api')
).replace(/\/$/, '');
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_UPLOAD_DIM = 1200;
const MAX_RAW_BYTES = 1.8 * 1024 * 1024;

function prepareUploadFile(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, MAX_UPLOAD_DIM / Math.max(img.width, img.height));
      if (scale === 1 && file.size <= MAX_RAW_BYTES) {
        resolve(file);
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(file);
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            resolve(file);
            return;
          }
          const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
          resolve(new File([blob], name, { type: 'image/jpeg' }));
        },
        'image/jpeg',
        0.9
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

function formatBytes(bytes) {
  if (!bytes) return '';
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function ImageDrop({ label, file, setFile, onInvalidFile, hint }) {
  const [drag, setDrag] = useState(false);
  const [previewUrl, setPreviewUrl] = useState('');

  useEffect(() => {
    if (!file) {
      setPreviewUrl('');
      return undefined;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const choose = (f) => {
    if (!f) return;
    if (ALLOWED_TYPES.has(f.type)) {
      onInvalidFile('');
      setFile(f);
    } else {
      onInvalidFile(`Unsupported file "${f.name}". Please upload a JPG, PNG, or WEBP image.`);
    }
  };

  return <div className={`drop-card ${drag ? 'dragging' : ''}`}
    onDragOver={e => { e.preventDefault(); setDrag(true); }}
    onDragLeave={() => setDrag(false)}
    onDrop={e => { e.preventDefault(); setDrag(false); choose(e.dataTransfer.files?.[0]); }}>
    <div className="drop-top"><span className="step-dot">{label.startsWith('01') ? '01' : '02'}</span><span className="drop-label">{label.slice(3)}</span></div>
    <label className="drop-zone">
      {previewUrl ? <img className="upload-preview" src={previewUrl} alt={label} /> : <div className="upload-empty"><div className="upload-icon"><Upload size={22}/></div><strong>Drop image here</strong><span>or click to browse</span><small>JPG, PNG, WEBP</small></div>}
      <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => { choose(e.target.files?.[0]); e.target.value = ''; }} />
    </label>
    <div className="file-meta"><span>{file ? file.name : hint}</span><span>{file ? formatBytes(file.size) : 'No file selected'}</span></div>
  </div>;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildReadableReportHtml(result) {
  const r = result.report;
  const res = r.results || {};
  const align = r.alignment || {};
  const diag = align.diagnostics || {};
  const analysis = r.analysis || {};
  const generated = r.generated_at ? new Date(r.generated_at).toLocaleString() : new Date().toLocaleString();
  const regions = Array.isArray(r.regions) ? r.regions : [];
  const warnings = Array.isArray(r.warnings) ? r.warnings : [];
  const limitations = Array.isArray(r.limitations) ? r.limitations : [];

  const regionRows = regions.length
    ? regions.map((reg) => `
        <tr>
          <td><strong>Region ${String(reg.id).padStart(2, '0')}</strong></td>
          <td>(${reg.x}, ${reg.y})</td>
          <td>${reg.width} &times; ${reg.height} px</td>
          <td>${Number(reg.pixels || 0).toLocaleString()} px&sup2;</td>
          <td>${reg.relative_size_pct}%</td>
        </tr>`).join('')
    : `<tr><td colspan="5" class="muted">No significant change regions detected.</td></tr>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>TerraWatch AI — Change Detection Report</title>
  <style>
    *{box-sizing:border-box}
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#142030;background:#f5f7fa;margin:0;padding:32px 20px;line-height:1.55}
    .page{max-width:960px;margin:0 auto;background:#fff;border:1px solid #dde4ee;border-radius:12px;padding:32px;box-shadow:0 4px 20px rgba(15,23,42,.05)}
    .header{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;border-bottom:2px solid #e5ebf3;padding-bottom:18px;margin-bottom:24px}
    .kicker{font-size:11px;font-weight:700;letter-spacing:1.2px;color:#3f7a20;text-transform:uppercase}
    h1{margin:6px 0 4px;font-size:26px;color:#0b1726}
    .meta{font-size:13px;color:#52657a}
    .print-btn{background:#0b1726;color:#fff;border:0;border-radius:7px;padding:10px 16px;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}
    .print-btn:hover{background:#1b314d}
    .stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:24px}
    .card{border:1px solid #e2e8f0;background:#f8fafc;border-radius:8px;padding:14px}
    .card-label{font-size:11px;font-weight:700;letter-spacing:.8px;color:#64748b;text-transform:uppercase}
    .card-val{font-size:22px;font-weight:700;color:#0f172a;margin:6px 0 2px}
    .card-sub{font-size:12px;color:#64748b}
    .banner{padding:12px 14px;border-radius:8px;margin-bottom:20px;font-size:13px;border:1px solid #d7e7c5;background:#f3faeb;color:#274d14}
    .banner.warn{border-color:#f0c36d;background:#fff8e6;color:#7a4f01}
    h2{font-size:16px;margin:26px 0 12px;color:#0b1726;border-bottom:1px solid #edf2f7;padding-bottom:6px}
    .gallery{display:grid;grid-template-columns:repeat(2,1fr);gap:14px}
    .shot{border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;background:#0b1523}
    .shot img{display:block;width:100%;height:240px;object-fit:contain;background:#07111f}
    .shot figcaption{padding:8px 12px;font-size:12px;font-weight:600;color:#334155;background:#f8fafc;border-top:1px solid #e2e8f0}
    table{width:100%;border-collapse:collapse;font-size:13px}
    th,td{text-align:left;padding:10px 12px;border-bottom:1px solid #e2e8f0}
    th{background:#f8fafc;color:#475569;font-size:11px;text-transform:uppercase;letter-spacing:.6px}
    .muted{color:#64748b;text-align:center}
    ul{margin:8px 0 0;padding-left:20px;font-size:13px;color:#334155}
    li{margin:5px 0}
    .details{display:grid;grid-template-columns:repeat(2,1fr);gap:8px 20px;font-size:13px;color:#334155}
    .footer{margin-top:28px;padding-top:14px;border-top:1px solid #e5ebf3;font-size:12px;color:#64748b;display:flex;justify-content:space-between}
    @media(max-width:700px){.stats,.gallery,.details{grid-template-columns:1fr}.header{flex-direction:column}}
    @media print{body{background:#fff;padding:0}.page{border:0;box-shadow:none;padding:0}.print-btn{display:none}}
  </style>
</head>
<body>
  <div class="page">
    <div class="header">
      <div>
        <div class="kicker">TerraWatch AI &middot; Satellite Change Detection Report</div>
        <h1>Change Analysis Summary</h1>
        <div class="meta">Generated: ${escapeHtml(generated)} &middot; Before: <strong>${escapeHtml(r.before_filename)}</strong> &middot; After: <strong>${escapeHtml(r.after_filename)}</strong></div>
      </div>
      <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
    </div>

    <div class="banner ${align.succeeded ? '' : 'warn'}">
      <strong>Status:</strong> ${align.succeeded ? 'Alignment succeeded' : 'Alignment failed (change score suppressed)'} &mdash;
      <strong>Assessment:</strong> ${escapeHtml(res.change_level || 'Unavailable')}
    </div>

    <div class="stats">
      <div class="card"><div class="card-label">Flagged Area</div><div class="card-val">${escapeHtml(res.changed_area_percentage)}%</div><div class="card-sub">${escapeHtml(res.change_level)}</div></div>
      <div class="card"><div class="card-label">Changed Pixels</div><div class="card-val">${Number(res.changed_pixel_count || 0).toLocaleString()}</div><div class="card-sub">Out of ${Number(res.analysis_area_pixels || 0).toLocaleString()} analyzed</div></div>
      <div class="card"><div class="card-label">Detected Regions</div><div class="card-val">${escapeHtml(res.detected_regions)}</div><div class="card-sub">Connected candidate areas</div></div>
      <div class="card"><div class="card-label">Canvas Resolution</div><div class="card-val">${escapeHtml(r.image_dimensions?.width)} &times; ${escapeHtml(r.image_dimensions?.height)}</div><div class="card-sub">Normalized pixels</div></div>
    </div>

    <h2>Visual Comparison</h2>
    <div class="gallery">
      <figure class="shot"><img src="${result.overlay}" alt="Change overlay" /><figcaption>Change Overlay (highlighted in red)</figcaption></figure>
      <figure class="shot"><img src="${result.mask}" alt="Binary change mask" /><figcaption>Binary Change Mask</figcaption></figure>
      <figure class="shot"><img src="${result.before_preview}" alt="Before image" /><figcaption>Before Image (${escapeHtml(r.before_filename)})</figcaption></figure>
      <figure class="shot"><img src="${result.after_preview}" alt="After image" /><figcaption>After Image (${escapeHtml(r.after_filename)})</figcaption></figure>
    </div>

    <h2>Detected Regions (${regions.length})</h2>
    <table>
      <thead><tr><th>Region</th><th>Position (x, y)</th><th>Bounding Box</th><th>Area</th><th>Share of Analyzed Area</th></tr></thead>
      <tbody>${regionRows}</tbody>
    </table>

    <h2>Analysis Details</h2>
    <div class="details">
      <div><strong>Method:</strong> ${escapeHtml(analysis.method)}</div>
      <div><strong>Coverage:</strong> Full overlapping image area</div>
      <div><strong>Alignment Overlap:</strong> ${diag.overlap_ratio != null ? `${(diag.overlap_ratio * 100).toFixed(1)}%` : 'N/A'}</div>
      <div><strong>Alignment Similarity:</strong> ${diag.correlation != null ? diag.correlation : 'N/A'}</div>
      <div><strong>Min Before ExG / Drop:</strong> ${escapeHtml(analysis.minimum_before_exg)} / ${escapeHtml(analysis.minimum_exg_drop)}</div>
      <div><strong>Min Region Area:</strong> ${Number(analysis.minimum_region_pixels || 0).toLocaleString()} px</div>
    </div>

    <h2>Interpretation &amp; Warnings</h2>
    <p style="font-size:13px;color:#334155;margin:0 0 8px"><strong>Interpretation:</strong> ${escapeHtml(r.interpretation)}</p>
    <ul>${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>

    <h2>Limitations</h2>
    <ul>${limitations.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>

    <div class="footer"><span>TerraWatch AI &middot; Earth Observation Prototype</span><span>Not for operational or legal decisions</span></div>
  </div>
</body>
</html>`;
}

export default function App() {
  const [before, setBefore] = useState(null);
  const [after, setAfter] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [view, setView] = useState('overlay');
  const [health, setHealth] = useState('checking');
  const [tab, setTab] = useState('detect');
  const [history, setHistory] = useState([]);

  useEffect(() => {
    fetch(`${API}/health`).then(r => r.ok ? setHealth('online') : setHealth('offline')).catch(() => setHealth('offline'));
  }, []);

  const canAnalyze = before && after && !busy;
  const downloadReport = () => {
    if (!result?.report) return;
    const html = buildReadableReportHtml(result);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'terrawatch-change-report.html'; a.click();
    URL.revokeObjectURL(url);
  };
  const analyze = async () => {
    setBusy(true); setError(''); setResult(null);
    try {
      const [beforeFile, afterFile] = await Promise.all([
        prepareUploadFile(before),
        prepareUploadFile(after),
      ]);
      const form = new FormData();
      form.append('before', beforeFile);
      form.append('after', afterFile);
      const res = await fetch(`${API}/analyze`, { method: 'POST', body: form });
      const raw = await res.text();
      let data = null;
      try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
      if (!res.ok) throw new Error(data?.detail || `Server error (${res.status})`);
      if (!data) throw new Error('Empty response from analysis server');
      setResult(data);
      setView('overlay');
      setHistory(prev => [{
        id: Date.now(),
        timestamp: new Date().toLocaleTimeString(),
        beforeName: before.name,
        afterName: after.name,
        data,
      }, ...prev.slice(0, 9)]);
    } catch (e) {
      setError(`${e.message}. Check that the backend is running at ${API}.`);
    } finally { setBusy(false); }
  };

  const activeImage = result ? ({ overlay: result.overlay, before: result.before_preview, after: result.after_preview, mask: result.mask }[view]) : null;
  const stats = result?.stats;
  const alignmentFailed = stats && stats.alignment_succeeded === false;

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark"><Satellite size={21}/></div><div><b>TerraWatch<span> AI</span></b><small>EARTH OBSERVATION</small></div></div>
      <div className="side-section">WORKSPACE</div>
      <button type="button" className={`nav-item ${tab === 'detect' ? 'active' : ''}`} onClick={() => setTab('detect')}><ScanSearch size={17}/><span>Change Detection</span><span className="nav-pill">01</span></button>
      <button type="button" className={`nav-item ${tab === 'history' ? 'active' : ''}`} onClick={() => setTab('history')}><Activity size={17}/><span>Analysis History</span>{history.length > 0 && <span className="nav-pill">{String(history.length).padStart(2, '0')}</span>}</button>
      <div className="side-bottom"><div className="status-indicator"><span className={`status-dot ${health}`}></span><div><b>Analysis engine</b><small>{health === 'online' ? 'API connected' : health === 'checking' ? 'Connecting…' : 'Backend offline'}</small></div></div><div className="sidebar-note">HACKATHON PROTOTYPE<br/>v1.7.0 · LOCAL ENVIRONMENT</div></div>
    </aside>

    <main className="main">
      <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <b>{tab === 'detect' ? 'Change Detection' : 'Analysis History'}</b></div><div className="top-right"><span className="live-chip"><span></span> LIVE WORKSPACE</span><div className="avatar">TW</div></div></header>

      {tab === 'history' ? (
        <section className="history-section">
          <div className="section-heading">
            <div><div className="section-kicker">SESSION LOG</div><h2>Analysis history</h2><p>Recent comparisons run in this session. Select any run to inspect its output.</p></div>
            <button type="button" className="secondary-button" onClick={() => setTab('detect')}><ScanSearch size={15}/> New comparison</button>
          </div>
          {history.length ? (
            <div className="history-list">
              {history.map(item => (
                <button key={item.id} type="button" className="history-row" onClick={() => { setResult(item.data); setView('overlay'); setTab('detect'); }}>
                  <div className="region-icon"><Clock size={16}/></div>
                  <div className="region-info">
                    <b>{item.beforeName} → {item.afterName}</b>
                    <small>{item.timestamp} · {item.data.stats.change_level} · {item.data.stats.detected_regions} regions</small>
                  </div>
                  <div className="region-pct">{item.data.stats.alignment_succeeded ? `${item.data.stats.changed_area_percentage}%` : 'Align failed'}</div>
                </button>
              ))}
            </div>
          ) : (
            <div className="empty-state"><div className="empty-icon"><Clock size={22}/></div><div><b>No analyses yet</b><p>Run a before/after image comparison to populate your session history.</p></div><div className="empty-status"><span></span> IDLE</div></div>
          )}
        </section>
      ) : (
        <>
          <section className="hero">
            <div className="hero-copy"><div className="eyebrow"><Sparkles size={13}/> SATELLITE INTELLIGENCE PLATFORM</div><h1>See what changed<br/><em>on Earth.</em></h1><p>Compare satellite imagery across time. Detect potential changes, map affected regions, and turn observations into actionable intelligence.</p><div className="hero-meta"><span><ShieldCheck size={15}/> Image-based analysis</span><span><Activity size={15}/> Near-instant results</span></div></div>
            <div className="orbit-art"><div className="orbit orbit-one"></div><div className="orbit orbit-two"></div><div className="earth"><div className="earth-land land-one"></div><div className="earth-land land-two"></div><div className="earth-glow"></div></div><div className="satellite-icon"><Satellite size={29}/></div><div className="orbit-label label-a">EARTH OBSERVATION</div><div className="orbit-label label-b">CHANGE ANALYTICS</div></div>
          </section>

          <section className="section-heading"><div><div className="section-kicker">01 / INPUT DATA</div><h2>Image comparison</h2><p>Upload two images of the same area captured at different times.</p></div><div className="data-tag"><span className="tiny-dot"></span> {before && after ? '2 IMAGES READY' : 'AWAITING INPUT'}</div></section>
          <section className="upload-grid">
            <ImageDrop label="01 BEFORE IMAGE" file={before} setFile={setBefore} onInvalidFile={setError} hint="Earlier capture · T1"/>
            <div className="compare-arrow"><ArrowRight size={18}/></div>
            <ImageDrop label="02 AFTER IMAGE" file={after} setFile={setAfter} onInvalidFile={setError} hint="Later capture · T2"/>
          </section>
          <div className="action-row">
            <div className="hint"><span className="hint-dot"></span> Best results with similar framing, scale, and lighting.</div>
            <button className="primary-button" disabled={!canAnalyze} onClick={analyze}>{busy ? <><LoaderCircle className="spin" size={17}/> Analyzing imagery…</> : <><ScanSearch size={17}/> Detect changes <ArrowRight size={16}/></>}</button>
          </div>
          {error && <div className="error-banner"><AlertTriangle size={18}/><span>{error}</span></div>}

          {result && <section className="results-section">
            <div className="section-heading results-heading"><div><div className="section-kicker">02 / ANALYSIS OUTPUT</div><h2>Change intelligence</h2><p>Potential visual differences identified between the two captures.</p></div><button className="secondary-button" onClick={downloadReport}><FileDown size={16}/> Export report</button></div>
            {alignmentFailed && <div className="warning-banner"><AlertTriangle size={18}/><span><strong>Image alignment failed:</strong> Not enough matching visual features were found between the two images, so the change score was suppressed. Try two captures with closer framing or perspective.</span></div>}
            <div className="stats-grid">
              <div className="stat-card"><div className="stat-label">CHANGED PIXELS</div><div className="stat-value">{stats.changed_pixel_count.toLocaleString()}</div><div className="stat-foot">Pixels in detected regions</div></div>
              <div className="stat-card accent-stat"><div className="stat-label">FLAGGED IMAGE AREA</div><div className="stat-value">{stats.changed_area_percentage}<small>%</small></div><div className="stat-foot">{stats.change_level || 'Approx. share of image pixels'}</div></div>
              <div className="stat-card"><div className="stat-label">DETECTED REGIONS</div><div className="stat-value">{stats.detected_regions}</div><div className="stat-foot">Connected change candidates</div></div>
              <div className="stat-card"><div className="stat-label">IMAGE RESOLUTION</div><div className="stat-value">{stats.width}<small> × </small>{stats.height}</div><div className="stat-foot">Normalized comparison canvas</div></div>
            </div>
            <div className="analysis-grid">
              <div className="panel image-panel"><div className="panel-head"><div><b>Visual change map</b><small>Detected regions are highlighted in red</small></div><span className={`result-chip ${alignmentFailed ? 'warn' : ''}`}>{alignmentFailed ? <><AlertTriangle size={13}/> ALIGNMENT FAILED</> : <><CheckCircle2 size={13}/> ANALYSIS COMPLETE</>}</span></div>
                <div className="view-tabs">{[['overlay','Change overlay'],['before','Before'],['after','After'],['mask','Binary mask']].map(([key,label])=><button key={key} className={view===key?'selected':''} onClick={()=>setView(key)}>{label}</button>)}</div>
                <div className="result-image-wrap"><img src={activeImage} alt="Satellite change analysis result"/></div>
                <div className="image-caption"><span><span className="legend-red"></span> Potential change</span><span>{stats.width} × {stats.height} px</span></div>
              </div>
              <div className="panel region-panel"><div className="panel-head"><div><b>Region observations</b><small>Largest detected candidates</small></div><span className="count-badge">{result.regions.length}</span></div>
                {result.regions.length ? <div className="region-list">{result.regions.slice(0,8).map(r=><div className="region-row" key={r.id}><div className="region-icon"><ScanSearch size={16}/></div><div className="region-info"><b>Region {String(r.id).padStart(2,'0')}</b><small>{r.width} × {r.height} px · {r.pixels.toLocaleString()} px²</small></div><div className="region-pct">{r.relative_size_pct}%</div></div>)}</div> : <div className="empty-regions"><ImageIcon size={26}/><b>{alignmentFailed ? 'Alignment unavailable' : 'No significant regions'}</b><span>{alignmentFailed ? 'Use images with clearer shared landmarks.' : 'Try a pair with more visible differences.'}</span></div>}
                <div className="caution"><AlertTriangle size={15}/><span>{stats.warnings?.length ? stats.warnings.join(' ') : 'Visual differences can be caused by shadows, clouds, seasonality, or image misalignment. Review before drawing conclusions.'}</span></div>
              </div>
            </div>
            <div className="report-strip"><div className="report-icon"><FileDown size={20}/></div><div><b>Your analysis report is ready</b><p>Includes visual comparison images, metrics, region table, and limitations (printable to PDF).</p></div><button className="secondary-button" onClick={downloadReport}>Download Report <FileDown size={15}/></button></div>
          </section>}

          {!result && <section className="empty-state"><div className="empty-icon"><ImageIcon size={22}/></div><div><b>Your analysis workspace is ready</b><p>Upload both images to reveal detected changes, region metrics, and your exportable report.</p></div><div className="empty-status"><span></span> READY</div></section>}
        </>
      )}
      <footer><span>© 2026 TERRAWATCH AI</span><span>BUILT FOR ORCA CODER · HACKATHON DEMO</span><span>NOT FOR OPERATIONAL DECISIONS</span></footer>
    </main>
  </div>;
}
