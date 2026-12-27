/**
 * Client-side barcode normalization, matching, and Web Audio feedback helpers
 * for rapid POS checkout scanning.
 */

export interface BarcodeMatchableProduct {
  id: number;
  sku: string;
  barcode: string | null;
}

/**
 * Normalizes a scanned or manually typed barcode / SKU string for lookup.
 * Strips whitespace and non-printable control characters (e.g. GS1/scanner terminators).
 */
export function normalizeScannedCode(raw: string): string {
  return raw
    .replace(/[\x00-\x1F\x7F]/g, '')
    .trim();
}

/**
 * Strips leading zeroes from purely numeric codes (used to reconcile
 * 12-digit UPC-A codes with 13-digit EAN-13 representations emitted by scanners).
 */
function stripNumericLeadingZeroes(code: string): string | null {
  if (!/^\d{8,14}$/.test(code)) return null;
  return code.replace(/^0+/, '') || '0';
}

/**
 * Matches a scanned barcode or SKU against a list of products.
 * Priority:
 * 1. Exact barcode match (case-insensitive, trimmed)
 * 2. Exact SKU match (case-insensitive, trimmed)
 * 3. Numeric leading-zero equivalent barcode match (UPC-A <-> EAN-13)
 */
export function findProductByScannedCode<T extends BarcodeMatchableProduct>(
  products: T[],
  rawCode: string
): T | null {
  const normalized = normalizeScannedCode(rawCode);
  if (!normalized) return null;
  const lower = normalized.toLowerCase();

  const exactBarcode = products.find(
    (p) => p.barcode && normalizeScannedCode(p.barcode).toLowerCase() === lower
  );
  if (exactBarcode) return exactBarcode;

  const exactSku = products.find(
    (p) => normalizeScannedCode(p.sku).toLowerCase() === lower
  );
  if (exactSku) return exactSku;

  const scannedStripped = stripNumericLeadingZeroes(normalized);
  if (scannedStripped) {
    const equivBarcode = products.find((p) => {
      if (!p.barcode) return false;
      const candidateStripped = stripNumericLeadingZeroes(normalizeScannedCode(p.barcode));
      return candidateStripped !== null && candidateStripped === scannedStripped;
    });
    if (equivBarcode) return equivBarcode;
  }

  return null;
}

const SOUND_PREF_KEY = 'velacore_pos_scanner_sound';

export function getScannerSoundEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(SOUND_PREF_KEY);
    return raw !== 'false';
  } catch {
    return true;
  }
}

export function setScannerSoundEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SOUND_PREF_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors (private browsing / quota)
  }
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) return null;
  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtor();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/**
 * Plays a crisp, low-latency POS scanner beep via Web Audio API.
 * - `success`: short high tone (880 Hz)
 * - `warning` / `error`: brief double low buzz (260 Hz)
 */
export function playScanBeep(kind: 'success' | 'warning' | 'error'): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime;

  const scheduleTone = (freq: number, start: number, duration: number, peakGain: number) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = kind === 'success' ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(peakGain, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration + 0.01);
  };

  try {
    if (kind === 'success') {
      scheduleTone(980, now, 0.085, 0.11);
    } else if (kind === 'warning') {
      scheduleTone(440, now, 0.09, 0.09);
      scheduleTone(330, now + 0.11, 0.11, 0.09);
    } else {
      scheduleTone(260, now, 0.11, 0.1);
      scheduleTone(220, now + 0.13, 0.13, 0.1);
    }
  } catch {
    // Ignore audio playback errors
  }
}
