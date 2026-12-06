import React, { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Columns2, ImageOff, ImagePlus, Loader2, Trash2, X } from "lucide-react";
import {
  MAX_PHOTOS_PER_RECORD,
  getRecordPhotoUrls,
  uploadRecordPhoto,
} from "../services/medicalRecordPhotoService";

// Signed (temporary) view links for the given photo paths, fetched once per
// path and kept for the life of the component.
function useRecordPhotoUrls(paths) {
  const [urls, setUrls] = useState({});
  const key = [...new Set((paths || []).filter(Boolean))].sort().join("|");
  useEffect(() => {
    const wanted = key ? key.split("|") : [];
    const missing = wanted.filter((path) => !urls[path]);
    if (!missing.length) return undefined;
    let cancelled = false;
    getRecordPhotoUrls(missing)
      .then((next) => { if (!cancelled) setUrls((current) => ({ ...current, ...next })); })
      .catch((error) => console.warn(error.message));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return urls;
}

function PhotoImage({ url, alt }) {
  if (!url) return <div className="mrph-img-loading"><Loader2 size={18} className="mrph-spin" /></div>;
  return <img src={url} alt={alt} loading="lazy" />;
}

/**
 * "Photos (optional)" in the medical record form. Uploads straight to the
 * private bucket on pick; the list itself is saved with the record
 * (template_data.photos) by whichever Save/Complete the vet clicks next.
 */
export function RecordPhotoEditor({ photos, onChange, petId, profile, disabled, onCompare, canCompare }) {
  const list = Array.isArray(photos) ? photos : [];
  const urls = useRecordPhotoUrls(list.map((photo) => photo.path));
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef(null);
  const slotsLeft = MAX_PHOTOS_PER_RECORD - list.length;

  const [cameraOpen, setCameraOpen] = useState(false);
  const captureRef = useRef(null);

  function addFiles(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    uploadFiles(files);
  }

  // Use the live camera when the browser allows it (laptop webcam, phone,
  // tablet). Otherwise fall back to the phone's built-in camera picker.
  function openCamera() {
    if (navigator.mediaDevices?.getUserMedia) setCameraOpen(true);
    else captureRef.current?.click();
  }

  async function uploadFiles(files) {
    if (!files.length) return;
    setError("");
    if (files.length > slotsLeft) {
      setError(`Up to ${MAX_PHOTOS_PER_RECORD} photos per record. Only the first ${Math.max(0, slotsLeft)} were added.`);
    }
    const toUpload = files.slice(0, Math.max(0, slotsLeft));
    if (!toUpload.length) return;
    setUploading(true);
    const added = [];
    for (const file of toUpload) {
      try {
        // eslint-disable-next-line no-await-in-loop
        added.push(await uploadRecordPhoto(file, { petId, profileId: profile?.id }));
      } catch (uploadError) {
        setError(uploadError.message);
      }
    }
    setUploading(false);
    if (added.length) onChange([...list, ...added]);
  }

  const update = (path, patch) => onChange(list.map((photo) => (photo.path === path ? { ...photo, ...patch } : photo)));
  const remove = (path) => onChange(list.filter((photo) => photo.path !== path));

  return (
    <div className="wide field-block mrph">
      <div className="mrph-head">
        <span>Photos <em>(Optional)</em></span>
        {canCompare && (
          <button type="button" className="mrph-compare-btn" onClick={onCompare}>
            <Columns2 size={15} /> Compare with past photos
          </button>
        )}
      </div>
      <p className="mrph-hint">Photos of the pet only (no people). Up to {MAX_PHOTOS_PER_RECORD} per record.</p>

      {list.length > 0 && (
        <div className="mrph-grid">
          {list.map((photo, index) => (
            <div className="mrph-card" key={photo.path}>
              <a className="mrph-thumb" href={urls[photo.path] || undefined} target="_blank" rel="noreferrer" title="Open full size">
                <PhotoImage url={urls[photo.path]} alt={`Photo ${index + 1}`} />
              </a>
              <div className="mrph-card-fields">
                <input
                  type="text"
                  maxLength={80}
                  placeholder="Caption (e.g. left ear)"
                  value={photo.caption || ""}
                  disabled={disabled}
                  onChange={(event) => update(photo.path, { caption: event.target.value })}
                />
                <button type="button" className="mrph-remove" disabled={disabled} onClick={() => remove(photo.path)} aria-label="Remove photo" title="Remove photo">
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mrph-actions">
        <button type="button" className="mrph-add-btn" disabled={disabled || uploading || slotsLeft <= 0 || !petId} onClick={openCamera}>
          <Camera size={16} /> Take Photo
        </button>
        <button type="button" className="mrph-add-btn" disabled={disabled || uploading || slotsLeft <= 0 || !petId} onClick={() => inputRef.current?.click()}>
          {uploading ? <Loader2 size={16} className="mrph-spin" /> : <ImagePlus size={16} />}
          {uploading ? "Uploading…" : slotsLeft <= 0 ? "Photo limit reached" : "Upload Photos"}
        </button>
        <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={addFiles} />
        <input ref={captureRef} type="file" accept="image/*" capture="environment" hidden onChange={addFiles} />
        {list.length === 0 && !uploading && <span className="mrph-empty">No photos added.</span>}
      </div>
      {error && <small className="mr-field-error">{error}</small>}
      {list.length > 0 && <small className="mrph-save-note">Photos are saved with this record when you save or complete it.</small>}
      {cameraOpen && (
        <CameraCaptureModal
          onClose={() => setCameraOpen(false)}
          onCapture={(file) => { setCameraOpen(false); uploadFiles([file]); }}
          onUnavailable={() => { setCameraOpen(false); captureRef.current?.click(); }}
        />
      )}
      <MedicalRecordPhotoStyles />
    </div>
  );
}

/** Live camera preview with a capture button (webcam or device camera). */
function CameraCaptureModal({ onClose, onCapture, onUnavailable }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [facing, setFacing] = useState("environment");
  const [canSwitch, setCanSwitch] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    (async () => {
      try {
        let stream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: facing }, width: { ideal: 1600 }, height: { ideal: 1200 } },
            audio: false,
          });
        } catch (firstError) {
          // Some webcams reject the size/facing hints -- try the plain camera.
          if (firstError?.name === "NotAllowedError" || firstError?.name === "SecurityError") throw firstError;
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }
        if (cancelled) { stream.getTracks().forEach((track) => track.stop()); return; }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setReady(true);
        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        if (!cancelled) setCanSwitch(devices.filter((device) => device.kind === "videoinput").length > 1);
      } catch (cameraError) {
        if (cancelled) return;
        const name = cameraError?.name || "";
        if (name === "NotFoundError" || name === "OverconstrainedError") {
          onUnavailable();
        } else if (name === "NotAllowedError" || name === "SecurityError") {
          setError("Camera access is blocked. Click the camera/lock icon in the browser address bar, choose Allow, then try again. Also check Windows Settings > Privacy & security > Camera.");
        } else if (name === "NotReadableError" || name === "AbortError") {
          setError("The camera is being used by another app (Zoom, Messenger, Camera app, another browser tab). Close it, then try again.");
        } else {
          setError(`The camera could not be opened (${name || cameraError?.message || "unknown"}). Use Upload Photos instead.`);
        }
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing]);

  function capture() {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) { setError("The photo could not be taken. Please try again."); return; }
      onCapture(new File([blob], `camera-${Date.now()}.jpg`, { type: "image/jpeg" }));
    }, "image/jpeg", 0.9);
  }

  return (
    <div className="mrph-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="mrph-modal mrph-camera" onClick={(event) => event.stopPropagation()}>
        <div className="mrph-modal-head">
          <h3><Camera size={18} /> Take Photo</h3>
          <button type="button" className="mrph-close" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        {error ? (
          <p className="mrph-camera-error">{error}</p>
        ) : (
          <div className="mrph-camera-view">
            <video ref={videoRef} playsInline muted />
            {!ready && <div className="mrph-img-loading"><Loader2 size={26} className="mrph-spin" /></div>}
          </div>
        )}
        <div className="mrph-camera-actions">
          {canSwitch && !error && (
            <button type="button" className="mrph-compare-btn" onClick={() => setFacing((current) => (current === "environment" ? "user" : "environment"))}>
              Switch camera
            </button>
          )}
          <button type="button" className="mrph-compare-btn" onClick={onClose}>Cancel</button>
          {!error && (
            <button type="button" className="mrph-shutter" disabled={!ready} onClick={capture}>
              <Camera size={17} /> Capture
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Read-only photos of a past record (History view). */
export function RecordPhotoGallery({ photos, onCompare }) {
  const list = Array.isArray(photos) ? photos : [];
  const urls = useRecordPhotoUrls(list.map((photo) => photo.path));
  if (!list.length) return null;
  return (
    <div className="mrp-history-section mrph">
      <div className="mrph-head">
        <h4>Photos</h4>
        {onCompare && (
          <button type="button" className="mrph-compare-btn" onClick={onCompare}>
            <Columns2 size={15} /> Compare
          </button>
        )}
      </div>
      <div className="mrph-grid">
        {list.map((photo, index) => (
          <a className="mrph-card mrph-card-readonly" key={photo.path} href={urls[photo.path] || undefined} target="_blank" rel="noreferrer" title="Open full size">
            <span className="mrph-thumb"><PhotoImage url={urls[photo.path]} alt={`Photo ${index + 1}`} /></span>
            {photo.caption && <span className="mrph-card-meta"><span className="mrph-caption">{photo.caption}</span></span>}
          </a>
        ))}
      </div>
      <MedicalRecordPhotoStyles />
    </div>
  );
}

/**
 * Side-by-side comparison of any two photos of this pet, across visits.
 * `sources` = [{ id, title, subtitle, isCurrent, photos }], newest first.
 */
export function PhotoCompareModal({ sources, onClose }) {
  const all = useMemo(
    () => (sources || []).flatMap((source) => (source.photos || []).map((photo) => ({ ...photo, source }))),
    [sources],
  );
  const urls = useRecordPhotoUrls(all.map((photo) => photo.path));

  // Default: the most recent past-visit photo on the left, this visit's
  // first photo on the right (falls back to the two newest photos).
  const [leftPath, setLeftPath] = useState(() => {
    const older = all.filter((photo) => !photo.source.isCurrent);
    return (older[0] || all[1] || all[0])?.path || "";
  });
  const [rightPath, setRightPath] = useState(() => {
    const current = all.filter((photo) => photo.source.isCurrent);
    const pick = current[0] || all.find((photo) => photo.path !== leftPath) || all[0];
    return pick?.path || "";
  });

  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pane = (selectedPath, setSelected, side) => {
    const selected = all.find((photo) => photo.path === selectedPath);
    return (
      <div className="mrph-pane">
        <div className="mrph-pane-main">
          {selected ? <PhotoImage url={urls[selected.path]} alt={`${side} photo`} /> : <div className="mrph-img-loading"><ImageOff size={22} /></div>}
        </div>
        {selected && (
          <div className="mrph-pane-meta">
            <strong>{selected.source.title}</strong>
            <span>{selected.source.subtitle}{selected.caption ? ` · ${selected.caption}` : ""}</span>
          </div>
        )}
        <div className="mrph-strip" role="listbox" aria-label={`Choose the ${side} photo`}>
          {all.map((photo) => (
            <button
              type="button"
              key={`${side}-${photo.path}`}
              className={`mrph-strip-item${photo.path === selectedPath ? " active" : ""}`}
              onClick={() => setSelected(photo.path)}
              title={`${photo.source.title} · ${photo.source.subtitle}${photo.caption ? ` · ${photo.caption}` : ""}`}
            >
              <PhotoImage url={urls[photo.path]} alt="" />
              <span>{photo.source.isCurrent ? "This visit" : photo.source.subtitle}</span>
            </button>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="mrph-overlay" role="dialog" aria-modal="true" aria-label="Compare photos" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="mrph-modal">
        <div className="mrph-modal-head">
          <h3><Columns2 size={18} /> Compare Photos</h3>
          <button type="button" className="mrph-close" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        {all.length < 2 ? (
          <p className="mrph-empty">This pet needs at least two photos (from this visit or past visits) to compare.</p>
        ) : (
          <div className="mrph-panes">
            {pane(leftPath, setLeftPath, "left")}
            {pane(rightPath, setRightPath, "right")}
          </div>
        )}
      </div>
      <MedicalRecordPhotoStyles />
    </div>
  );
}

function MedicalRecordPhotoStyles() {
  return (
    <style>{`
      .mrph-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
      .mrph-head h4{margin:0}
      .mrph-head em{font-style:normal;font-weight:600;color:#7b909b}
      .mrph-hint{margin:4px 0 10px;color:#6f7f88;font-size:12.5px;font-weight:500}
      .mrph-compare-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid #cfe4ed;background:#fff;color:#2c7fb8;border-radius:9px;padding:7px 11px;font-size:13px;font-weight:700;cursor:pointer}
      .mrph-compare-btn:hover{background:#f0f8fc}
      .mrph-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px;margin-bottom:10px}
      .mrph-card{display:flex;flex-direction:column;border:1px solid #dbe9ef;border-radius:12px;overflow:hidden;background:#fff;text-decoration:none;color:inherit}
      .mrph-thumb{display:block;aspect-ratio:4/3;background:#eef5f8;overflow:hidden}
      .mrph-thumb img,.mrph-pane-main img,.mrph-strip-item img{width:100%;height:100%;object-fit:cover;display:block}
      .mrph-img-loading{width:100%;height:100%;display:grid;place-items:center;color:#8aa2b0}
      .mrph-card-fields{display:grid;grid-template-columns:1fr auto;gap:6px;padding:8px}
      .mrph-card-fields input{min-width:0;padding:6px 8px;font-size:13px;border:1px solid #d8e8ef;border-radius:8px}
      .mrph-remove{display:grid;place-items:center;width:32px;border:1px solid #f1d3d0;background:#fff6f5;color:#c0392b;border-radius:8px;cursor:pointer}
      .mrph-remove:disabled,.mrph-card-fields input:disabled{opacity:.6;cursor:not-allowed}
      .mrph-card-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:8px}
      .mrph-caption{color:#536b78;font-size:12.5px}
      .mrph-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
      .mrph-add-btn{display:inline-flex;align-items:center;gap:7px;border:1px dashed #9ccbe2;background:#f4fafd;color:#2c7fb8;border-radius:10px;padding:10px 14px;font-weight:700;cursor:pointer}
      .mrph-add-btn:disabled{opacity:.6;cursor:not-allowed}
      .mrph-empty{color:#7b909b;font-size:13px;font-weight:500}
      .mrph-save-note{display:block;margin-top:6px;color:#7b909b;font-weight:500}
      .mrph-spin{animation:mrph-spin 1s linear infinite}
      @keyframes mrph-spin{to{transform:rotate(360deg)}}
      .mrph-overlay{position:fixed;inset:0;z-index:1200;background:rgba(14,38,52,.6);display:grid;place-items:center;padding:20px}
      .mrph-modal{width:min(1100px,100%);max-height:94vh;overflow:auto;background:#fff;border-radius:18px;padding:18px 20px;box-shadow:0 24px 60px rgba(7,40,60,.35)}
      .mrph-modal-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}
      .mrph-modal-head h3{display:flex;align-items:center;gap:8px;margin:0;color:#1d3a4a}
      .mrph-close{display:grid;place-items:center;width:36px;height:36px;border:0;border-radius:50%;background:#eef7fa;color:#2c6b8a;cursor:pointer}
      .mrph-panes{display:grid;grid-template-columns:1fr 1fr;gap:16px}
      .mrph-pane{display:grid;gap:8px;min-width:0}
      .mrph-pane-main{aspect-ratio:4/3;border-radius:12px;overflow:hidden;background:#eef5f8}
      .mrph-pane-main img{object-fit:contain;background:#0f2633}
      .mrph-pane-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;color:#536b78}
      .mrph-pane-meta strong{color:#1d3a4a}
      .mrph-strip{display:flex;gap:8px;overflow-x:auto;padding-bottom:4px}
      .mrph-strip-item{flex:0 0 86px;display:grid;gap:3px;padding:3px;border:2px solid transparent;border-radius:10px;background:#f4fafd;cursor:pointer;font-size:10.5px;color:#536b78;font-weight:700}
      .mrph-strip-item>img,.mrph-strip-item>.mrph-img-loading{height:58px;border-radius:7px;overflow:hidden}
      .mrph-strip-item.active{border-color:#2c7fb8;background:#e6f4fb}
      .mrph-strip-item span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mrph-camera{width:min(720px,100%)}
      .mrph-camera-view{position:relative;aspect-ratio:4/3;border-radius:12px;overflow:hidden;background:#0f2633}
      .mrph-camera-view video{width:100%;height:100%;object-fit:contain;display:block}
      .mrph-camera-view .mrph-img-loading{position:absolute;inset:0;color:#cfe4ed}
      .mrph-camera-error{margin:0;padding:14px;border-radius:12px;background:#fff6f5;color:#b33d35;font-weight:600;font-size:14px}
      .mrph-camera-actions{display:flex;justify-content:flex-end;align-items:center;gap:10px;margin-top:14px;flex-wrap:wrap}
      .mrph-shutter{display:inline-flex;align-items:center;gap:7px;border:0;background:#2c7fb8;color:#fff;border-radius:10px;padding:10px 18px;font-weight:700;cursor:pointer}
      .mrph-shutter:disabled{opacity:.6;cursor:not-allowed}
      @media(max-width:760px){.mrph-panes{grid-template-columns:1fr}}
    `}</style>
  );
}
