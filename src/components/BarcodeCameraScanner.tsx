import React, { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';

type DetectedBarcode = { rawValue?: string };
type BarcodeDetectorLike = {
  detect: (source: HTMLVideoElement) => Promise<DetectedBarcode[]>;
};
type BarcodeDetectorConstructor = {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
};

type ZXingScannerControls = { stop: () => void };

type Props = {
  onDetected: (value: string) => void;
  onClose: () => void;
};

export default function BarcodeCameraScanner({ onDetected, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const zxingControlsRef = useRef<ZXingScannerControls | null>(null);
  const frameRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  const activeRef = useRef(true);
  const [error, setError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  useEffect(() => {
    activeRef.current = true;
    let detector: BarcodeDetectorLike | null = null;

    const stopCamera = () => {
      activeRef.current = false;
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      zxingControlsRef.current?.stop();
      zxingControlsRef.current = null;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };

    const start = async () => {
      if (!window.isSecureContext) {
        setError('Camera scanning requires HTTPS. Open this POS using its secure https:// address.');
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('This browser does not provide camera access. Please use a recent Chrome or Edge browser, or use a USB/Bluetooth scanner.');
        return;
      }

      const startZXingFallback = async () => {
        const video = videoRef.current;
        if (!video) throw new Error('Camera preview is not ready.');
        const reader = new BrowserMultiFormatReader();
        const controls = await reader.decodeFromVideoDevice(undefined, video, (result) => {
          if (!result || !activeRef.current) return;
          const value = result.getText().trim();
          if (!value) return;
          stopCamera();
          onDetectedRef.current(value);
        });
        if (!activeRef.current) {
          controls.stop();
          return;
        }
        zxingControlsRef.current = controls;
        setCameraReady(true);
      };

      const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
      if (!Detector) {
        try {
          await startZXingFallback();
        } catch (cause) {
          stopCamera();
          const name = cause instanceof DOMException ? cause.name : '';
          if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
            setError('Camera permission was denied. Allow camera access in your browser settings, then try again.');
          } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
            setError('No camera was found on this device.');
          } else {
            setError('Camera scanning is not supported by this browser. Allow camera access or use a USB/Bluetooth scanner.');
          }
        }
        return;
      }

      try {
        const preferred = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code', 'data_matrix', 'pdf417', 'aztec'];
        let formats: string[] | undefined;
        if (typeof Detector.getSupportedFormats === 'function') {
          try {
            const supported = await Detector.getSupportedFormats();
            formats = preferred.filter((format) => supported.includes(format));
          } catch {
            // Some implementations expose the API but fail to enumerate formats.
            // Fall back to the browser's default detector configuration.
          }
        }

        try {
          detector = formats?.length ? new Detector({ formats }) : new Detector();
        } catch {
          // Retry with browser defaults if its advertised format list is incomplete.
          detector = new Detector();
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        if (!activeRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) throw new Error('Camera preview is not ready.');
        video.srcObject = stream;
        await video.play();
        if (!activeRef.current) return;
        setCameraReady(true);

        const scanFrame = async () => {
          if (!activeRef.current || !videoRef.current || !detector) return;
          if (!busyRef.current && videoRef.current.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            busyRef.current = true;
            try {
              const results = await detector.detect(videoRef.current);
              const value = results.find((item) => item.rawValue?.trim())?.rawValue?.trim();
              if (value && activeRef.current) {
                stopCamera();
                onDetectedRef.current(value);
                return;
              }
            } catch {
              // A frame may be undecodable while the camera is moving; keep scanning.
            } finally {
              busyRef.current = false;
            }
          }
          if (activeRef.current) frameRef.current = requestAnimationFrame(scanFrame);
        };
        frameRef.current = requestAnimationFrame(scanFrame);
      } catch (cause) {
        // Release any camera tracks immediately if startup or video playback fails.
        stopCamera();
        const name = cause instanceof DOMException ? cause.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setError('Camera permission was denied. Allow camera access in your browser settings, then try again.');
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setError('No camera was found on this device.');
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          setError('The camera is already in use by another app. Close that app and try again.');
        } else {
          // Native detector startup can fail on partially supported browsers.
          // Retry through ZXing before reporting a camera error.
          activeRef.current = true;
          try {
            await startZXingFallback();
          } catch {
            stopCamera();
            setError('Could not start camera barcode scanning. Check camera permission and try again, or use a USB/Bluetooth scanner.');
          }
        }
      }
    };

    void start();
    return stopCamera;
  }, []);

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/80 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label="Camera barcode scanner">
      <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <h2 className="font-semibold text-slate-900">Scan barcode with camera</h2>
            <p className="text-xs text-slate-500">Use the rear camera and place the barcode inside the frame.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700">Close</button>
        </div>
        <div className="bg-black">
          <video ref={videoRef} muted playsInline className="max-h-[58vh] min-h-56 w-full object-contain" />
        </div>
        <div className="space-y-2 p-4">
          {cameraReady && <p className="text-sm font-medium text-emerald-700">Camera ready — hold the barcode steady.</p>}
          {error && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{error}</div>}
          {!error && !cameraReady && <p className="text-sm text-slate-600">Requesting camera access…</p>}
          <p className="text-xs text-slate-500">Your camera is used only for scanning. No photo or video is uploaded or stored.</p>
        </div>
      </div>
    </div>
  );
}
