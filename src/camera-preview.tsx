import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import BarcodeCameraScanner from './components/BarcodeCameraScanner';
import './index.css';

function CameraPreview() {
  const [open, setOpen] = useState(false);
  const [lastValue, setLastValue] = useState('');
  const [scanCount, setScanCount] = useState(0);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-xl flex-col gap-5 p-4 sm:p-8">
      <header className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">Isolated HTTPS device test</p>
        <h1 className="text-2xl font-bold text-slate-950">Barcode Camera Scanner</h1>
        <p className="text-sm leading-6 text-slate-600">
          Test the device camera and barcode decoding only. This page does not connect to POS APIs,
          tenant data, sales, inventory, or any database.
        </p>
      </header>

      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="font-semibold text-slate-900">Camera test</h2>
        <p className="text-sm text-slate-600">Allow camera permission, point the rear camera at a barcode, and hold it steady.</p>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="w-full rounded-lg bg-blue-700 px-4 py-3 text-sm font-semibold text-white hover:bg-blue-800"
        >
          Scan with Camera
        </button>
        <div className="rounded-lg bg-slate-50 p-3 text-sm">
          <div className="text-xs font-medium text-slate-500">Successful scans</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-slate-900">{scanCount}</div>
          <div className="mt-3 text-xs font-medium text-slate-500">Last decoded value</div>
          <div className="mt-1 break-all font-mono text-base text-slate-900">{lastValue || 'Not scanned yet'}</div>
        </div>
      </section>

      <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs leading-5 text-amber-950">
        <strong>Privacy:</strong> video is processed in this browser only. No image, video, or decoded
        barcode is uploaded or saved by this test page. Use a non-sensitive sample barcode.
      </section>

      <footer className="text-xs text-slate-500">
        Device test only · HTTPS required · Close the scanner after testing
      </footer>

      {open && (
        <BarcodeCameraScanner
          onDetected={(value) => {
            setLastValue(value);
            setScanCount((count) => count + 1);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </main>
  );
}

createRoot(document.getElementById('camera-preview-root')!).render(<CameraPreview />);
