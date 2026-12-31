import {useState} from 'react';
import {Download} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#e2a66e] px-3.5 text-xs font-semibold text-[#14100b] transition hover:bg-[#eab582] whitespace-nowrap shrink-0"
      >
        <Download className="h-3.5 w-3.5" />
        Install App
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/12 px-3 text-xs font-medium text-[#f3f1ec] transition hover:border-[#e2a66e]/50 whitespace-nowrap shrink-0"
        >
          Install
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
            <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#141822] p-6">
              <h3 className="font-display text-xl font-medium text-[#f3f1ec]">
                Add to Home Screen
              </h3>
              <p className="mt-2.5 text-sm leading-relaxed text-[#9da3b0]">
                1. Tap the Share icon in Safari.
                <br />
                2. Scroll down and select Add to Home Screen.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 min-h-[44px] w-full rounded-xl bg-[#e2a66e] text-sm font-semibold text-[#14100b] transition hover:bg-[#eab582]"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
