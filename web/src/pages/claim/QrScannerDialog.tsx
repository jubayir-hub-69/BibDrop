import { AlertCircle, Camera, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Modal } from '../../components/Modal';
import { extractPassToken } from './pass-token';

interface DetectedBarcode {
  rawValue?: string;
}

interface BarcodeDetectorInstance {
  detect(source: ImageBitmapSource): Promise<DetectedBarcode[]>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorInstance;
  getSupportedFormats?: () => Promise<string[]>;
}

function getBarcodeDetectorCtor(): BarcodeDetectorConstructor | null {
  if (typeof window === 'undefined' || !('BarcodeDetector' in window)) {
    return null;
  }
  const ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor })
    .BarcodeDetector;
  return typeof ctor === 'function' ? ctor : null;
}

/**
 * Strictly feature-detects native QR scanning support (`BarcodeDetector` + camera access).
 * Returns `false` on unsupported desktop browsers with zero console noise.
 */
export function isQrScannerSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  return (
    'BarcodeDetector' in window &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

export interface QrScannerDialogProps {
  open: boolean;
  onClose: () => void;
  onTokenDetected: (token: string) => void;
}

export function QrScannerDialog({ open, onClose, onTokenDetected }: QrScannerDialogProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onCloseRef = useRef(onClose);
  const onTokenDetectedRef = useRef(onTokenDetected);
  onCloseRef.current = onClose;
  onTokenDetectedRef.current = onTokenDetected;

  const [cameraState, setCameraState] = useState<'starting' | 'scanning' | 'error'>('starting');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [hintText, setHintText] = useState<string>(
    'Point your camera at the QR code on your race bib pass.',
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let scanTimerId: number | null = null;

    const stopMedia = () => {
      if (scanTimerId !== null) {
        window.clearTimeout(scanTimerId);
        scanTimerId = null;
      }
      if (stream !== null) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        stream = null;
      }
      const video = videoRef.current;
      if (video) {
        video.srcObject = null;
      }
    };

    const startScanner = async () => {
      setCameraState('starting');
      setErrorText(null);
      setHintText('Point your camera at the QR code on your race bib pass.');

      const DetectorCtor = getBarcodeDetectorCtor();
      if (!DetectorCtor || !navigator.mediaDevices?.getUserMedia) {
        setCameraState('error');
        setErrorText('QR camera scanning is not supported on this browser. Paste your pass code instead.');
        return;
      }

      try {
        if (typeof DetectorCtor.getSupportedFormats === 'function') {
          const formats = await DetectorCtor.getSupportedFormats();
          if (cancelled) {
            return;
          }
          if (!formats.includes('qr_code')) {
            setCameraState('error');
            setErrorText('This browser does not support QR code decoding. Paste your pass link or code instead.');
            return;
          }
        }

        const detector = new DetectorCtor({ formats: ['qr_code'] });

        const mediaStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });

        if (cancelled) {
          for (const track of mediaStream.getTracks()) {
            track.stop();
          }
          return;
        }

        stream = mediaStream;
        const video = videoRef.current;
        if (!video) {
          stopMedia();
          return;
        }

        video.srcObject = mediaStream;
        await video.play();
        if (cancelled) {
          stopMedia();
          return;
        }

        setCameraState('scanning');

        const scanOnce = async () => {
          if (cancelled || !videoRef.current) {
            return;
          }
          const el = videoRef.current;
          if (el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            try {
              const codes = await detector.detect(el);
              if (cancelled) {
                return;
              }
              for (const code of codes) {
                if (typeof code.rawValue !== 'string' || code.rawValue.trim().length === 0) {
                  continue;
                }
                const token = extractPassToken(code.rawValue);
                if (token !== null) {
                  cancelled = true;
                  stopMedia();
                  onCloseRef.current();
                  onTokenDetectedRef.current(token);
                  return;
                }
                setHintText(
                  'QR detected, but it does not contain a valid BibDrop pass. Try scanning your race pass card.',
                );
              }
            } catch {
              // Ignore transient frame decode errors and continue scanning.
            }
          }
          if (!cancelled) {
            scanTimerId = window.setTimeout(() => {
              void scanOnce();
            }, 220);
          }
        };

        scanTimerId = window.setTimeout(() => {
          void scanOnce();
        }, 220);
      } catch (err) {
        if (cancelled) {
          return;
        }
        stopMedia();
        setCameraState('error');
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          setErrorText(
            'Camera permission was denied. Allow camera access or close this window to paste your pass code.',
          );
        } else if (err instanceof DOMException && err.name === 'NotFoundError') {
          setErrorText('No camera was detected on this device. Paste your pass link or code instead.');
        } else {
          setErrorText('Could not start the camera right now. You can paste your pass link or code instead.');
        }
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      stopMedia();
    };
  }, [open]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Scan Pass QR"
      description="Align the QR code from your race bib card inside the frame."
      size="sm"
      footer={
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
      }
    >
      <div className="stack">
        {cameraState === 'error' ? (
          <div className="claim-banner claim-banner--warning" role="alert">
            <AlertCircle size={18} className="claim-banner-icon" aria-hidden="true" />
            <div className="claim-banner-body">
              <div className="claim-banner-title">Camera unavailable</div>
              <p className="claim-banner-text">{errorText}</p>
            </div>
          </div>
        ) : (
          <div className="claim-qr-viewport">
            <video
              ref={videoRef}
              className="claim-qr-video"
              playsInline
              muted
              autoPlay
              aria-label="Live camera preview for QR scanning"
            />
            {cameraState === 'scanning' ? (
              <div className="claim-qr-reticle" aria-hidden="true" />
            ) : (
              <div
                className="cluster-sm text-sm text-secondary"
                style={{ position: 'absolute', padding: 'var(--space-3)' }}
              >
                <span className="spin-icon" aria-hidden="true">
                  <Loader2 size={16} />
                </span>
                <span>Starting camera…</span>
              </div>
            )}
          </div>
        )}

        <div className="cluster-sm text-xs text-muted" aria-live="polite">
          <Camera size={14} aria-hidden="true" />
          <span>{hintText}</span>
        </div>
      </div>
    </Modal>
  );
}
