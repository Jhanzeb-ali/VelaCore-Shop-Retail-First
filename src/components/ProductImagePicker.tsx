import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Eye,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';

export interface SelectedImagePayload {
  fileName: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  dataBase64: string;
  sizeBytes: number;
  width: number;
  height: number;
}

interface ProductImagePickerProps {
  /** Uploaded/persisted server URL (e.g. /api/images/...) */
  imageUrl: string;
  /** Optional local preview (data URL) maintained by parent or internal */
  localPreviewUrl?: string;
  /** Whether an upload request is currently in flight */
  uploading?: boolean;
  /** Disable all interactive controls */
  disabled?: boolean;
  /** Error message returned from parent upload attempt */
  error?: string | null;
  /** Label shown above the control */
  label?: string;
  /** Helper text */
  helperText?: string;
  /** Called when the user selects/captures and confirms an image ready to upload */
  onSelectImage: (payload: SelectedImagePayload, previewDataUrl: string) => Promise<void> | void;
  /** Called when the user clicks Remove */
  onRemoveImage: () => Promise<void> | void;
  /** Called when the user clicks Retry after a failed upload */
  onRetryUpload?: () => Promise<void> | void;
}

const MAX_BYTES = 2 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return 0;
  const b64 = dataUrl.slice(comma + 1);
  return Math.floor((b64.length * 3) / 4);
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image preview.'));
    img.src = src;
  });
}

async function optimizeImageIfNeeded(
  file: File
): Promise<{ payload: SelectedImagePayload; dataUrl: string }> {
  const originalUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(originalUrl);
  const origW = img.naturalWidth || img.width;
  const origH = img.naturalHeight || img.height;

  const isSupported = ALLOWED_TYPES.has(file.type);
  if (isSupported && file.size <= MAX_BYTES) {
    return {
      dataUrl: originalUrl,
      payload: {
        fileName: file.name,
        mimeType: file.type as 'image/jpeg' | 'image/png' | 'image/webp',
        dataBase64: originalUrl,
        sizeBytes: file.size,
        width: origW,
        height: origH,
      },
    };
  }

  // Auto-resize/compress oversized or unsupported camera formats (e.g. phone photos) to crisp JPEG < 2 MB
  const maxDim = 1400;
  const scale = Math.min(1, maxDim / Math.max(origW, origH, 1));
  const targetW = Math.max(1, Math.round(origW * scale));
  const targetH = Math.max(1, Math.round(origH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Image processing is not supported in this browser.');
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let quality = 0.86;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  let bytes = estimateDataUrlBytes(dataUrl);

  while (bytes > MAX_BYTES - 20_000 && quality > 0.45) {
    quality -= 0.1;
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    bytes = estimateDataUrlBytes(dataUrl);
  }

  if (bytes > MAX_BYTES) {
    throw new Error('Image is still larger than 2 MB after compression. Please pick a smaller image.');
  }

  const baseName = file.name.replace(/\.[^.]+$/, '') || 'product-image';
  return {
    dataUrl,
    payload: {
      fileName: `${baseName}.jpg`,
      mimeType: 'image/jpeg',
      dataBase64: dataUrl,
      sizeBytes: bytes,
      width: targetW,
      height: targetH,
    },
  };
}

function canvasToOptimizedJpeg(video: HTMLVideoElement): {
  payload: SelectedImagePayload;
  dataUrl: string;
} {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const maxDim = 1400;
  const scale = Math.min(1, maxDim / Math.max(vw, vh, 1));
  const targetW = Math.max(1, Math.round(vw * scale));
  const targetH = Math.max(1, Math.round(vh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to capture frame from camera.');
  }
  ctx.drawImage(video, 0, 0, targetW, targetH);

  let quality = 0.88;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  let bytes = estimateDataUrlBytes(dataUrl);
  while (bytes > MAX_BYTES - 20_000 && quality > 0.45) {
    quality -= 0.1;
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    bytes = estimateDataUrlBytes(dataUrl);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return {
    dataUrl,
    payload: {
      fileName: `camera-${stamp}.jpg`,
      mimeType: 'image/jpeg',
      dataBase64: dataUrl,
      sizeBytes: bytes,
      width: targetW,
      height: targetH,
    },
  };
}

export const ProductImagePicker: React.FC<ProductImagePickerProps> = ({
  imageUrl,
  localPreviewUrl = '',
  uploading = false,
  disabled = false,
  error = null,
  label = 'Product Image',
  helperText = 'Browse a JPEG, PNG, or WebP file, drag & drop, or take a photo live with your camera. Large photos are auto-optimized under 2 MB.',
  onSelectImage,
  onRemoveImage,
  onRetryUpload,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mobileCameraInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [dragActive, setDragActive] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [meta, setMeta] = useState<{
    fileName: string;
    sizeBytes: number;
    width: number;
    height: number;
  } | null>(null);
  const [internalPreview, setInternalPreview] = useState('');
  const [imgBroken, setImgBroken] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);

  // Camera modal state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [captured, setCaptured] = useState<{
    payload: SelectedImagePayload;
    dataUrl: string;
  } | null>(null);

  const displaySrc = localPreviewUrl || internalPreview || imageUrl;
  const combinedError = error || localError;
  const isUploaded = Boolean(imageUrl) && !uploading && !error;

  useEffect(() => {
    setImgBroken(false);
  }, [displaySrc]);

  useEffect(() => {
    if (!imageUrl && !localPreviewUrl) {
      setInternalPreview('');
      setMeta(null);
    }
  }, [imageUrl, localPreviewUrl]);

  const stopCameraStream = useCallback(() => {
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = useCallback(
    async (mode: 'environment' | 'user') => {
      stopCameraStream();
      setCameraError(null);
      setCaptured(null);
      setCameraStarting(true);

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraStarting(false);
        setCameraError(
          'Live camera is not available in this browser context. Use "Open Device Camera" below instead.'
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 960 },
          },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch (err: unknown) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError(
            'Camera permission was denied. Please allow camera access in your browser settings, or use "Open Device Camera" below.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setCameraError(
            'No camera was detected on this device. Please browse an image file instead.'
          );
        } else {
          setCameraError(
            'Could not start live camera preview. You can try again or use "Open Device Camera" below.'
          );
        }
      } finally {
        setCameraStarting(false);
      }
    },
    [stopCameraStream]
  );

  // Clean up camera tracks if component unmounts while open
  useEffect(() => {
    return () => {
      stopCameraStream();
    };
  }, [stopCameraStream]);

  // Attach active stream once video element mounts
  useEffect(() => {
    if (cameraOpen && !captured && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [cameraOpen, captured]);

  const handleOpenCamera = () => {
    if (disabled || uploading) return;
    setLocalError(null);
    setCameraOpen(true);
    void startCamera(facingMode);
  };

  const handleCloseCamera = () => {
    stopCameraStream();
    setCaptured(null);
    setCameraError(null);
    setCameraOpen(false);
  };

  const handleSwitchCamera = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    void startCamera(next);
  };

  const handleCaptureFrame = () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      const shot = canvasToOptimizedJpeg(video);
      setCaptured(shot);
      stopCameraStream();
    } catch (err: unknown) {
      setCameraError(err instanceof Error ? err.message : 'Failed to capture photo.');
    }
  };

  const handleRetake = () => {
    setCaptured(null);
    void startCamera(facingMode);
  };

  const handleUseCaptured = async () => {
    if (!captured) return;
    const { payload, dataUrl } = captured;
    handleCloseCamera();
    setLocalError(null);
    setInternalPreview(dataUrl);
    setImgBroken(false);
    setMeta({
      fileName: payload.fileName,
      sizeBytes: payload.sizeBytes,
      width: payload.width,
      height: payload.height,
    });
    await onSelectImage(payload, dataUrl);
  };

  const processFile = async (file: File) => {
    setLocalError(null);
    if (!file.type.startsWith('image/')) {
      setLocalError('Please choose a valid image file (JPEG, PNG, or WebP).');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setLocalError('Selected file is too large (max 15 MB before auto-optimization).');
      return;
    }

    try {
      const { payload, dataUrl } = await optimizeImageIfNeeded(file);
      setInternalPreview(dataUrl);
      setImgBroken(false);
      setMeta({
        fileName: payload.fileName,
        sizeBytes: payload.sizeBytes,
        width: payload.width,
        height: payload.height,
      });
      await onSelectImage(payload, dataUrl);
    } catch (err: unknown) {
      setLocalError(err instanceof Error ? err.message : 'Could not process image.');
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void processFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (disabled || uploading) return;
    const file = e.dataTransfer.files?.[0];
    if (file) void processFile(file);
  };

  const handleClear = async () => {
    setLocalError(null);
    setInternalPreview('');
    setMeta(null);
    await onRemoveImage();
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="block text-xs font-medium text-slate-700">{label}</label>
        {isUploaded && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Ready to save
          </span>
        )}
        {uploading && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Uploading image...
          </span>
        )}
      </div>

      {/* Hidden inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        disabled={disabled || uploading}
        onChange={handleFileChange}
        className="hidden"
      />
      <input
        ref={mobileCameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        disabled={disabled || uploading}
        onChange={handleFileChange}
        className="hidden"
      />

      {!displaySrc ? (
        <div
          onDragEnter={(e) => {
            e.preventDefault();
            if (!disabled && !uploading) setDragActive(true);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (!disabled && !uploading) setDragActive(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            setDragActive(false);
          }}
          onDrop={handleDrop}
          className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
            dragActive
              ? 'border-blue-600 bg-blue-50/70'
              : 'border-slate-300 bg-slate-50/60 hover:border-slate-400'
          }`}
        >
          <p className="text-xs font-medium text-slate-700">
            Drag &amp; drop a product photo here, or choose an option below
          </p>
          <p className="mt-1 text-[11px] text-slate-500">{helperText}</p>
          <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              disabled={disabled || uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
            >
              <Upload className="h-3.5 w-3.5" />
              Browse Image
            </button>
            <button
              type="button"
              disabled={disabled || uploading}
              onClick={handleOpenCamera}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
            >
              <Camera className="h-3.5 w-3.5" />
              Take Photo (Camera)
            </button>
          </div>
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!disabled && !uploading) setDragActive(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            setDragActive(false);
          }}
          onDrop={handleDrop}
          className={`rounded-xl border p-3.5 transition-colors ${
            dragActive
              ? 'border-blue-600 bg-blue-50/50'
              : combinedError
                ? 'border-amber-300 bg-amber-50/30'
                : 'border-slate-200 bg-slate-50/60'
          }`}
        >
          <div className="flex flex-col sm:flex-row gap-4 items-start">
            {/* Large clear preview box */}
            <div className="relative h-40 w-full sm:w-40 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white flex items-center justify-center">
              {!imgBroken ? (
                <img
                  src={displaySrc}
                  alt="Product image preview"
                  referrerPolicy="no-referrer"
                  onError={() => setImgBroken(true)}
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="px-3 text-center text-[11px] text-slate-500">
                  Preview unavailable
                </div>
              )}

              {uploading && (
                <div className="absolute inset-0 bg-slate-900/45 flex flex-col items-center justify-center text-white gap-1">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span className="text-[11px] font-medium">Uploading...</span>
                </div>
              )}

              {!uploading && !imgBroken && (
                <button
                  type="button"
                  onClick={() => setZoomOpen(true)}
                  aria-label="Preview full image"
                  className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-md bg-slate-900/75 px-2 py-1 text-[11px] font-medium text-white hover:bg-slate-900"
                >
                  <Eye className="h-3 w-3" />
                  Preview
                </button>
              )}
            </div>

            {/* Metadata + Controls */}
            <div className="flex-1 min-w-0 space-y-2.5 w-full">
              <div>
                <div className="text-xs font-semibold text-slate-900 truncate">
                  {meta?.fileName || 'Product Image Preview'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 font-mono">
                  {meta
                    ? `${meta.width}×${meta.height} px · ${formatBytes(meta.sizeBytes)}`
                    : isUploaded
                      ? 'Uploaded image'
                      : 'Local preview'}
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  {uploading
                    ? 'Saving image to storage...'
                    : combinedError
                      ? 'Preview is visible locally, but uploading did not complete.'
                      : 'This is how your product photo will appear in the catalog and POS.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={disabled || uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Replace File
                </button>
                <button
                  type="button"
                  disabled={disabled || uploading}
                  onClick={handleOpenCamera}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-60"
                >
                  <Camera className="h-3.5 w-3.5" />
                  Retake (Camera)
                </button>
                {error && onRetryUpload && (
                  <button
                    type="button"
                    disabled={disabled || uploading}
                    onClick={() => void onRetryUpload()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-100 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-200 disabled:opacity-60"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Retry Upload
                  </button>
                )}
                <button
                  type="button"
                  disabled={disabled || uploading}
                  onClick={() => void handleClear()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {combinedError && (
        <p role="alert" className="text-xs text-rose-600">
          {combinedError}
        </p>
      )}

      {/* Full-size Preview Modal */}
      {zoomOpen && displaySrc && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Product image full preview"
          onClick={() => setZoomOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-2xl w-full rounded-xl bg-white p-4 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-display text-sm font-semibold text-slate-900 truncate">
                  {meta?.fileName || 'Product Image Preview'}
                </h3>
                {meta && (
                  <p className="text-[11px] text-slate-500 font-mono">
                    {meta.width}×{meta.height} px · {formatBytes(meta.sizeBytes)}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Close preview"
                onClick={() => setZoomOpen(false)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-center max-h-[70vh] overflow-hidden p-2">
              <img
                src={displaySrc}
                alt="Full product preview"
                referrerPolicy="no-referrer"
                className="max-h-[66vh] w-auto object-contain rounded"
              />
            </div>
          </div>
        </div>
      )}

      {/* Live Camera Capture Modal */}
      {cameraOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Take product photo"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <Camera className="h-4 w-4 text-blue-700" />
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  {captured ? 'Review Captured Photo' : 'Take Product Photo'}
                </h3>
              </div>
              <button
                type="button"
                aria-label="Close camera"
                onClick={handleCloseCamera}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              {cameraError ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-center space-y-3">
                  <p className="text-xs text-amber-900 leading-relaxed">{cameraError}</p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void startCamera(facingMode)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Try Again
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        handleCloseCamera();
                        mobileCameraInputRef.current?.click();
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      Open Device Camera
                    </button>
                  </div>
                </div>
              ) : captured ? (
                <div className="space-y-3">
                  <div className="rounded-lg border border-slate-200 bg-slate-950 overflow-hidden aspect-[4/3] flex items-center justify-center">
                    <img
                      src={captured.dataUrl}
                      alt="Captured product preview"
                      className="h-full w-full object-contain"
                    />
                  </div>
                  <div className="text-center text-[11px] text-slate-500 font-mono">
                    {captured.payload.width}×{captured.payload.height} px ·{' '}
                    {formatBytes(captured.payload.sizeBytes)}
                  </div>
                </div>
              ) : (
                <div className="relative rounded-lg border border-slate-200 bg-slate-950 overflow-hidden aspect-[4/3] flex items-center justify-center">
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="h-full w-full object-cover"
                  />
                  {cameraStarting && (
                    <div className="absolute inset-0 bg-slate-950/70 flex flex-col items-center justify-center text-white gap-2">
                      <Loader2 className="h-5 w-5 animate-spin" />
                      <span className="text-xs">Starting camera...</span>
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCloseCamera}
                  className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>

                {captured ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleRetake}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Retake
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleUseCaptured()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Use This Photo
                    </button>
                  </div>
                ) : (
                  !cameraError && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={cameraStarting}
                        onClick={handleSwitchCamera}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Switch Camera
                      </button>
                      <button
                        type="button"
                        disabled={cameraStarting}
                        onClick={handleCaptureFrame}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                      >
                        <Camera className="h-3.5 w-3.5" />
                        Capture Photo
                      </button>
                    </div>
                  )
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
