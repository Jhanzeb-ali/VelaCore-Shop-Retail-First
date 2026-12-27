import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Flashlight,
  FlashlightOff,
  ImageUp,
  Keyboard,
  Loader2,
  RefreshCw,
  ScanBarcode,
  Search,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  getScannerSoundEnabled,
  normalizeScannedCode,
  playScanBeep,
  setScannerSoundEnabled,
} from '../lib/barcode.ts';

export type ScanOutcome =
  | {
      status: 'added';
      code: string;
      productName: string;
      detail: string;
      priceLabel?: string;
    }
  | {
      status: 'out_of_stock';
      code: string;
      productName: string;
      detail: string;
    }
  | {
      status: 'not_found';
      code: string;
      detail: string;
    }
  | {
      status: 'error';
      code: string;
      detail: string;
    };

interface BarcodeScannerModalProps {
  open: boolean;
  onClose: () => void;
  onScanCode: (code: string) => Promise<ScanOutcome>;
  onSearchFallback?: (code: string) => void;
  title?: string;
  defaultContinuous?: boolean;
  showModeToggle?: boolean;
  inputPlaceholder?: string;
  helperText?: string;
  doneLabel?: string;
  hideSessionCount?: boolean;
}

interface NativeBarcodeDetectorResult {
  rawValue?: string;
}

interface NativeBarcodeDetector {
  detect: (source: HTMLVideoElement | HTMLCanvasElement | ImageBitmap) => Promise<NativeBarcodeDetectorResult[]>;
}

interface NativeBarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

const DESIRED_NATIVE_FORMATS = [
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'code_128',
  'code_39',
  'code_93',
  'itf',
  'codabar',
  'qr_code',
];

const SAME_CODE_COOLDOWN_MS = 1800;
const SCAN_INTERVAL_MS = 110;

async function createNativeDetector(): Promise<NativeBarcodeDetector | null> {
  if (typeof window === 'undefined') return null;
  const Ctor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorConstructor })
    .BarcodeDetector;
  if (!Ctor) return null;
  try {
    if (typeof Ctor.getSupportedFormats === 'function') {
      const supported = await Ctor.getSupportedFormats();
      const formats = DESIRED_NATIVE_FORMATS.filter((f) => supported.includes(f));
      if (formats.length === 0) return null;
      return new Ctor({ formats });
    }
    return new Ctor({ formats: DESIRED_NATIVE_FORMATS });
  } catch {
    return null;
  }
}

export const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({
  open,
  onClose,
  onScanCode,
  onSearchFallback,
  title = 'Scan Product Barcode',
  defaultContinuous = true,
  showModeToggle = true,
  inputPlaceholder = 'Type or scan barcode / SKU manually...',
  helperText = 'Supports EAN-13, EAN-8, UPC-A, UPC-E, Code 128, Code 39, ITF, Codabar, and QR codes.',
  doneLabel = 'Done Scanning',
  hideSessionCount = false,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const zxingReaderRef = useRef<import('@zxing/browser').BrowserMultiFormatReader | null>(null);
  const nativeDetectorRef = useRef<NativeBarcodeDetector | null>(null);
  const nativeFailedRef = useRef(false);
  const rafTimerRef = useRef<number | null>(null);
  const scanningFrameRef = useRef(false);
  const processingCodeRef = useRef(false);
  const lastScannedRef = useRef<{ code: string; at: number } | null>(null);
  const mountedRef = useRef(true);
  const onScanCodeRef = useRef(onScanCode);
  const onCloseRef = useRef(onClose);

  onScanCodeRef.current = onScanCode;
  onCloseRef.current = onClose;

  const [starting, setStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [continuousMode, setContinuousMode] = useState(defaultContinuous);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => getScannerSoundEnabled());
  const [manualCode, setManualCode] = useState('');
  const [busyLookup, setBusyLookup] = useState(false);
  const [decodingPhoto, setDecodingPhoto] = useState(false);
  const [lastOutcome, setLastOutcome] = useState<ScanOutcome | null>(null);
  const [scanFlash, setScanFlash] = useState<'added' | 'error' | null>(null);
  const [sessionAddedCount, setSessionAddedCount] = useState(0);

  const continuousModeRef = useRef(continuousMode);
  const soundEnabledRef = useRef(soundEnabled);
  continuousModeRef.current = continuousMode;
  soundEnabledRef.current = soundEnabled;

  const clearScanTimer = useCallback(() => {
    if (rafTimerRef.current !== null) {
      window.clearTimeout(rafTimerRef.current);
      rafTimerRef.current = null;
    }
  }, []);

  const stopCamera = useCallback(() => {
    clearScanTimer();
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
    setTorchSupported(false);
    setTorchOn(false);
  }, [clearScanTimer]);

  const getZxingReader = useCallback(async () => {
    if (zxingReaderRef.current) return zxingReaderRef.current;
    const [{ BrowserMultiFormatReader, BarcodeFormat }, { DecodeHintType }] = await Promise.all([
      import('@zxing/browser'),
      import('@zxing/library'),
    ]);
    const hints = new Map<import('@zxing/library').DecodeHintType, unknown>();
    hints.set(DecodeHintType.POSSIBLE_FORMATS, [
      BarcodeFormat.EAN_13,
      BarcodeFormat.EAN_8,
      BarcodeFormat.UPC_A,
      BarcodeFormat.UPC_E,
      BarcodeFormat.CODE_128,
      BarcodeFormat.CODE_39,
      BarcodeFormat.CODE_93,
      BarcodeFormat.ITF,
      BarcodeFormat.CODABAR,
      BarcodeFormat.QR_CODE,
    ]);
    hints.set(DecodeHintType.TRY_HARDER, true);
    const reader = new BrowserMultiFormatReader(hints);
    zxingReaderRef.current = reader;
    return reader;
  }, []);

  const triggerOutcomeFeedback = useCallback((outcome: ScanOutcome) => {
    setLastOutcome(outcome);
    if (outcome.status === 'added') {
      setSessionAddedCount((c) => c + 1);
      setScanFlash('added');
      if (soundEnabledRef.current) playScanBeep('success');
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(55);
        } catch {
          // ignore
        }
      }
    } else if (outcome.status === 'out_of_stock') {
      setScanFlash('error');
      if (soundEnabledRef.current) playScanBeep('warning');
    } else {
      setScanFlash('error');
      if (soundEnabledRef.current) playScanBeep('error');
    }
    window.setTimeout(() => {
      if (mountedRef.current) setScanFlash(null);
    }, 520);
  }, []);

  const handleDetectedCode = useCallback(
    async (rawCode: string, source: 'camera' | 'manual' | 'photo') => {
      const code = normalizeScannedCode(rawCode);
      if (!code || processingCodeRef.current) return;

      if (source === 'camera') {
        const now = Date.now();
        const prev = lastScannedRef.current;
        if (prev && prev.code.toLowerCase() === code.toLowerCase() && now - prev.at < SAME_CODE_COOLDOWN_MS) {
          return;
        }
        lastScannedRef.current = { code, at: now };
      } else {
        lastScannedRef.current = { code, at: Date.now() };
      }

      processingCodeRef.current = true;
      setBusyLookup(true);
      try {
        const outcome = await onScanCodeRef.current(code);
        if (!mountedRef.current) return;
        triggerOutcomeFeedback(outcome);
        if (outcome.status === 'added' && !continuousModeRef.current) {
          stopCamera();
          window.setTimeout(() => {
            if (mountedRef.current) onCloseRef.current();
          }, 260);
        }
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        triggerOutcomeFeedback({
          status: 'error',
          code,
          detail: err instanceof Error ? err.message : 'Lookup failed for scanned code.',
        });
      } finally {
        processingCodeRef.current = false;
        if (mountedRef.current) setBusyLookup(false);
      }
    },
    [stopCamera, triggerOutcomeFeedback]
  );

  const decodeCurrentFrame = useCallback(async (): Promise<string | null> => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return null;
    }

    // Fast path: native hardware-accelerated BarcodeDetector when available
    if (nativeDetectorRef.current && !nativeFailedRef.current) {
      try {
        const results = await nativeDetectorRef.current.detect(video);
        const match = results.find((r) => r.rawValue && normalizeScannedCode(r.rawValue));
        if (match?.rawValue) {
          return normalizeScannedCode(match.rawValue);
        }
        return null;
      } catch {
        // Fallback to ZXing for subsequent frames if native detect throws
        nativeFailedRef.current = true;
      }
    }

    // Cross-browser fallback: ZXing pure-JS multi-format decoder on cropped/scaled canvas
    const canvas = canvasRef.current;
    if (!canvas) return null;

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    // Focus decoding on a generous center band to speed up 1D barcode recognition
    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(vw, vh));
    const targetW = Math.max(1, Math.round(vw * scale));
    const targetH = Math.max(1, Math.round(vh * scale));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, targetW, targetH);

    try {
      const reader = await getZxingReader();
      const result = reader.decodeFromCanvas(canvas);
      const txt = result?.getText?.();
      return txt ? normalizeScannedCode(txt) : null;
    } catch {
      return null;
    }
  }, [getZxingReader]);

  const scheduleNextScan = useCallback(() => {
    clearScanTimer();
    if (!mountedRef.current || !streamRef.current) return;
    rafTimerRef.current = window.setTimeout(async () => {
      if (!mountedRef.current || !streamRef.current) return;
      if (!scanningFrameRef.current && !processingCodeRef.current) {
        scanningFrameRef.current = true;
        try {
          const code = await decodeCurrentFrame();
          if (code && mountedRef.current) {
            await handleDetectedCode(code, 'camera');
          }
        } finally {
          scanningFrameRef.current = false;
        }
      }
      if (mountedRef.current && streamRef.current) {
        scheduleNextScan();
      }
    }, SCAN_INTERVAL_MS);
  }, [clearScanTimer, decodeCurrentFrame, handleDetectedCode]);

  const startCamera = useCallback(
    async (opts?: { facing?: 'environment' | 'user'; deviceId?: string }) => {
      stopCamera();
      setCameraError(null);
      setStarting(true);

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setStarting(false);
        setCameraError(
          'Live camera is not supported in this browser context. You can upload a barcode photo or enter the barcode manually below.'
        );
        return;
      }

      const desiredFacing = opts?.facing ?? facingMode;
      const desiredDevice = opts?.deviceId ?? selectedDeviceId;

      try {
        const videoConstraints: MediaTrackConstraints = desiredDevice
          ? {
              deviceId: { exact: desiredDevice },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            }
          : {
              facingMode: { ideal: desiredFacing },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });

        if (!mountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;

        const videoEl = videoRef.current;
        if (videoEl) {
          videoEl.srcObject = stream;
          await videoEl.play().catch(() => {});
        }

        const [track] = stream.getVideoTracks();
        if (track) {
          const caps =
            typeof track.getCapabilities === 'function'
              ? (track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean })
              : null;
          setTorchSupported(Boolean(caps?.torch));
          setTorchOn(false);
        }

        // Refresh enumerated cameras once permission has been granted
        if (typeof navigator.mediaDevices.enumerateDevices === 'function') {
          const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
          const cams = devices.filter((d) => d.kind === 'videoinput');
          if (mountedRef.current) setVideoDevices(cams);
        }

        if (!nativeDetectorRef.current && !nativeFailedRef.current) {
          nativeDetectorRef.current = await createNativeDetector();
        }
        // Pre-warm ZXing decoder in background only when native detector isn't available
        if (!nativeDetectorRef.current) {
          void getZxingReader().catch(() => {});
        }

        setStarting(false);
        scheduleNextScan();
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        setStarting(false);
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError(
            'Camera permission was denied. Allow camera access in your browser settings, or use photo scan / manual entry below.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setCameraError(
            'No camera was detected on this device. Connect a camera, scan from a photo, or type the barcode below.'
          );
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          setCameraError(
            'Your camera is currently in use by another app or tab. Close it and tap Try Again.'
          );
        } else {
          setCameraError(
            'Could not start the camera stream. Try again, upload a barcode photo, or enter the code manually.'
          );
        }
      }
    },
    [facingMode, selectedDeviceId, stopCamera, getZxingReader, scheduleNextScan]
  );

  // Lifecycle when modal opens/closes
  useEffect(() => {
    mountedRef.current = true;
    if (!open) {
      stopCamera();
      return;
    }

    lastScannedRef.current = null;
    setLastOutcome(null);
    setSessionAddedCount(0);
    setContinuousMode(defaultContinuous);
    setManualCode('');
    setScanFlash(null);
    void startCamera({ facing: facingMode, deviceId: selectedDeviceId || undefined });

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopCamera();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('keydown', onKeyDown);
      stopCamera();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleSwitchCamera = async () => {
    if (videoDevices.length > 1 && selectedDeviceId) {
      const idx = videoDevices.findIndex((d) => d.deviceId === selectedDeviceId);
      const next = videoDevices[(idx + 1) % videoDevices.length];
      setSelectedDeviceId(next.deviceId);
      await startCamera({ deviceId: next.deviceId });
      return;
    }
    const nextFacing = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextFacing);
    setSelectedDeviceId('');
    await startCamera({ facing: nextFacing, deviceId: '' });
  };

  const handleDeviceChange = async (nextDeviceId: string) => {
    setSelectedDeviceId(nextDeviceId);
    await startCamera({ deviceId: nextDeviceId });
  };

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const nextTorch = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: nextTorch } as MediaTrackConstraintSet],
      });
      setTorchOn(nextTorch);
    } catch {
      setTorchSupported(false);
      setTorchOn(false);
    }
  };

  const handleToggleSound = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      setScannerSoundEnabled(next);
      return next;
    });
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = normalizeScannedCode(manualCode);
    if (!cleaned) return;
    setManualCode('');
    await handleDetectedCode(cleaned, 'manual');
  };

  const handlePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setDecodingPhoto(true);
    let objectUrl = '';
    try {
      objectUrl = URL.createObjectURL(file);
      let decoded: string | null = null;

      // Try native BarcodeDetector first on loaded image
      const detector = nativeDetectorRef.current ?? (await createNativeDetector());
      if (detector && typeof createImageBitmap === 'function') {
        try {
          const bitmap = await createImageBitmap(file);
          try {
            const results = await detector.detect(bitmap);
            const first = results.find((r) => r.rawValue && normalizeScannedCode(r.rawValue));
            if (first?.rawValue) decoded = normalizeScannedCode(first.rawValue);
          } finally {
            bitmap.close?.();
          }
        } catch {
          // fallback to ZXing
        }
      }

      if (!decoded) {
        try {
          const reader = await getZxingReader();
          const result = await reader.decodeFromImageUrl(objectUrl);
          const text = result?.getText?.();
          if (text) decoded = normalizeScannedCode(text);
        } catch {
          decoded = null;
        }
      }

      if (decoded) {
        await handleDetectedCode(decoded, 'photo');
      } else {
        triggerOutcomeFeedback({
          status: 'error',
          code: file.name,
          detail: 'No readable barcode or QR code found in that image. Try a clearer, closer shot.',
        });
      }
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (mountedRef.current) setDecodingPhoto(false);
    }
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-4"
    >
      <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden flex flex-col max-h-[94vh]">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200">
          <div className="flex items-center gap-2 min-w-0">
            <ScanBarcode className="h-4 w-4 text-blue-700 shrink-0" />
            <h3 className="font-display text-sm sm:text-base font-semibold text-slate-900 truncate">
              {title}
            </h3>
            {!hideSessionCount && sessionAddedCount > 0 && (
              <span className="text-xs font-mono text-emerald-700 tabular-nums shrink-0">
                · {sessionAddedCount} added
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleToggleSound}
              title={soundEnabled ? 'Mute scan beep' : 'Enable scan beep'}
              aria-label={soundEnabled ? 'Mute scan beep' : 'Enable scan beep'}
              className="h-9 w-9 rounded-lg flex items-center justify-center text-slate-600 hover:bg-slate-100"
            >
              {soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close barcode scanner"
              className="h-9 w-9 rounded-lg flex items-center justify-center text-slate-600 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto">
          {/* Camera viewport */}
          {cameraError ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-5 text-center space-y-3">
              <AlertCircle className="h-6 w-6 text-amber-700 mx-auto" />
              <p className="text-xs sm:text-sm text-amber-950 leading-relaxed max-w-md mx-auto">
                {cameraError}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3.5 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Try Again
                </button>
                <button
                  type="button"
                  disabled={decodingPhoto}
                  onClick={() => photoInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
                >
                  {decodingPhoto ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ImageUp className="h-3.5 w-3.5" />
                  )}
                  Scan from Photo
                </button>
              </div>
            </div>
          ) : (
            <div
              className={`relative rounded-lg overflow-hidden bg-slate-950 aspect-[16/10] border-2 transition-colors ${
                scanFlash === 'added'
                  ? 'border-emerald-500'
                  : scanFlash === 'error'
                  ? 'border-rose-500'
                  : 'border-slate-800'
              }`}
            >
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="h-full w-full object-cover"
              />

              {/* Subtle aiming frame */}
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
                <div className="relative w-full max-w-xs h-32 sm:h-36">
                  <span className="absolute top-0 left-0 h-6 w-6 border-t-2 border-l-2 border-white/90 rounded-tl-md" />
                  <span className="absolute top-0 right-0 h-6 w-6 border-t-2 border-r-2 border-white/90 rounded-tr-md" />
                  <span className="absolute bottom-0 left-0 h-6 w-6 border-b-2 border-l-2 border-white/90 rounded-bl-md" />
                  <span className="absolute bottom-0 right-0 h-6 w-6 border-b-2 border-r-2 border-white/90 rounded-br-md" />
                  <div className="absolute inset-x-3 top-1/2 -translate-y-1/2 h-px bg-blue-400/90" />
                </div>
              </div>

              {/* Quiet bottom scrim instruction */}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/80 via-slate-950/35 to-transparent px-3 py-2 flex items-center justify-between text-[11px] text-white/90">
                <span>Center barcode or QR code inside the frame</span>
                {busyLookup && (
                  <span className="inline-flex items-center gap-1">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Looking up...
                  </span>
                )}
              </div>

              {starting && (
                <div className="absolute inset-0 bg-slate-950/80 flex flex-col items-center justify-center text-white gap-2">
                  <Loader2 className="h-6 w-6 animate-spin" />
                  <span className="text-xs">Starting camera...</span>
                </div>
              )}
            </div>
          )}

          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => void handlePhotoSelected(e)}
          />

          {/* Camera controls & scan mode */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {showModeToggle ? (
              <div
                role="group"
                aria-label="Scan mode"
                className="inline-flex items-center rounded-lg bg-slate-100 p-0.5 border border-slate-200"
              >
                <button
                  type="button"
                  onClick={() => setContinuousMode(true)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    continuousMode ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Continuous
                </button>
                <button
                  type="button"
                  onClick={() => setContinuousMode(false)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    !continuousMode ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Single Item
                </button>
              </div>
            ) : (
              <span className="text-xs text-slate-500">Single scan · auto-fills on detect</span>
            )}

            <div className="flex items-center gap-1.5">
              {torchSupported && !cameraError && (
                <button
                  type="button"
                  onClick={() => void handleToggleTorch()}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
                    torchOn
                      ? 'border-amber-300 bg-amber-50 text-amber-800'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {torchOn ? <FlashlightOff className="h-3.5 w-3.5" /> : <Flashlight className="h-3.5 w-3.5" />}
                  {torchOn ? 'Flash Off' : 'Flash'}
                </button>
              )}
              {!cameraError && (
                <button
                  type="button"
                  disabled={starting}
                  onClick={() => void handleSwitchCamera()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Switch
                </button>
              )}
              <button
                type="button"
                disabled={decodingPhoto}
                onClick={() => photoInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
              >
                {decodingPhoto ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Camera className="h-3.5 w-3.5" />
                )}
                Photo
              </button>
            </div>
          </div>

          {videoDevices.length > 1 && !cameraError && (
            <div className="flex items-center gap-2">
              <label htmlFor="pos-camera-select" className="text-xs text-slate-500 whitespace-nowrap">
                Camera:
              </label>
              <select
                id="pos-camera-select"
                value={selectedDeviceId}
                onChange={(e) => void handleDeviceChange(e.target.value)}
                className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
              >
                {!selectedDeviceId && <option value="">Default ({facingMode === 'environment' ? 'Back' : 'Front'})</option>}
                {videoDevices.map((d, idx) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || `Camera ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Last scan result feedback */}
          {lastOutcome && (
            <div
              className={`rounded-lg border px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs ${
                lastOutcome.status === 'added'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                  : lastOutcome.status === 'out_of_stock'
                  ? 'border-amber-200 bg-amber-50 text-amber-950'
                  : 'border-rose-200 bg-rose-50 text-rose-950'
              }`}
            >
              <div className="flex items-start gap-2 min-w-0">
                {lastOutcome.status === 'added' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle
                    className={`h-4 w-4 shrink-0 mt-0.5 ${
                      lastOutcome.status === 'out_of_stock' ? 'text-amber-700' : 'text-rose-700'
                    }`}
                  />
                )}
                <div className="min-w-0">
                  <div className="font-semibold truncate">
                    {'productName' in lastOutcome
                      ? lastOutcome.productName
                      : lastOutcome.status === 'not_found'
                      ? `Not found: ${lastOutcome.code}`
                      : 'Scan issue'}
                  </div>
                  <div className="text-[11px] opacity-90 mt-0.5">
                    {lastOutcome.detail}
                    {lastOutcome.status === 'added' && lastOutcome.priceLabel ? (
                      <span className="font-mono tabular-nums"> · {lastOutcome.priceLabel}</span>
                    ) : null}
                  </div>
                </div>
              </div>
              {lastOutcome.status === 'not_found' && onSearchFallback && (
                <button
                  type="button"
                  onClick={() => {
                    onSearchFallback(lastOutcome.code);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-800 hover:bg-rose-100 whitespace-nowrap shrink-0"
                >
                  <Search className="h-3 w-3" />
                  Search
                </button>
              )}
            </div>
          )}

          {/* Manual entry fallback */}
          <form onSubmit={(e) => void handleManualSubmit(e)} className="pt-1 border-t border-slate-100">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Keyboard className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  placeholder={inputPlaceholder}
                  className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-2 text-xs font-mono focus:border-blue-600 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={busyLookup || !manualCode.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {busyLookup && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {continuousMode ? 'Add' : 'Apply'}
              </button>
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">{helperText}</p>
          </form>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-slate-200 bg-slate-50">
          <span className="text-xs text-slate-500">
            {continuousMode ? 'Ready for next item after each scan.' : 'Closes automatically after 1 scan.'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            {doneLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
