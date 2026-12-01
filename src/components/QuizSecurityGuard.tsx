import React, { useEffect, useRef, useState, useCallback } from 'react';
import { ShieldAlert, AlertTriangle, EyeOff } from 'lucide-react';
import {
  getQuizSessionState,
  recordStudentViolationToFirestore,
} from '../lib/firestoreQuizStore.ts';

interface QuizSecurityGuardProps {
  quizKey: string;
  attemptId?: string;
  watermarkText?: string;
  isActive: boolean;
  maxViolations?: number;
  serverViolations?: number;
  violationResetToken?: number;
  onAutoSubmit: (reason: string) => void;
  children: React.ReactNode;
}

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

const MOBILE_SCREEN_WAKE_GRACE_MS = 8000;

function isMobileTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarsePointer =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const touchPoints = (navigator.maxTouchPoints || 0) > 0;
  const uaMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  return (coarsePointer && touchPoints) || uaMobile;
}

export default function QuizSecurityGuard({
  quizKey,
  attemptId,
  watermarkText,
  isActive,
  maxViolations = 2,
  serverViolations,
  violationResetToken = 0,
  onAutoSubmit,
  children,
}: QuizSecurityGuardProps) {
  const storageKey = `quiz_violations_${quizKey}`;
  const [violations, setViolations] = useState<number>(() => {
    if (typeof serverViolations === 'number') {
      try {
        localStorage.setItem(storageKey, String(serverViolations));
      } catch {
        // ignore storage failure
      }
      return serverViolations;
    }
    try {
      const saved = localStorage.getItem(storageKey);
      return saved ? Number(saved) || 0 : 0;
    } catch {
      return 0;
    }
  });
  const [warningModal, setWarningModal] = useState<{
    open: boolean;
    reason: string;
    count: number;
  } | null>(null);
  const [privacyShield, setPrivacyShield] = useState<{
    active: boolean;
    message: string;
  }>({ active: false, message: '' });
  const [clockStamp, setClockStamp] = useState<string>(() =>
    new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
  );

  const lastViolationTs = useRef<number>(0);
  const autoSubmittedRef = useRef<boolean>(false);
  const mobileHiddenAtRef = useRef<number | null>(null);
  const mobileFrozenRef = useRef<boolean>(false);

  // Sync violations when quizKey changes or Admin resets violations to 0
  useEffect(() => {
    autoSubmittedRef.current = false;
    lastViolationTs.current = 0;
    mobileHiddenAtRef.current = null;
    mobileFrozenRef.current = false;
    const syncedCount = typeof serverViolations === 'number' ? serverViolations : (() => {
      try {
        const saved = localStorage.getItem(storageKey);
        return saved ? Number(saved) || 0 : 0;
      } catch {
        return 0;
      }
    })();
    try {
      localStorage.setItem(storageKey, String(syncedCount));
    } catch {
      // ignore storage failure
    }
    setViolations(syncedCount);
    setWarningModal(null);
    setPrivacyShield({ active: false, message: '' });
  }, [storageKey, serverViolations, violationResetToken]);

  // Keep screen awake during active exam (Screen Wake Lock API) so mobile screen doesn't auto-sleep
  useEffect(() => {
    if (!isActive || typeof navigator === 'undefined') return;
    const wakeLockApi = (
      navigator as unknown as {
        wakeLock?: {
          request: (type: 'screen') => Promise<WakeLockSentinelLike>;
        };
      }
    ).wakeLock;
    if (!wakeLockApi) return;

    let sentinel: WakeLockSentinelLike | null = null;
    let cancelled = false;

    const acquireWakeLock = async () => {
      if (cancelled || document.hidden || sentinel) return;
      try {
        const lock = await wakeLockApi.request('screen');
        if (cancelled) {
          await lock.release().catch(() => {});
          return;
        }
        sentinel = lock;
        lock.addEventListener?.('release', () => {
          if (sentinel === lock) sentinel = null;
        });
      } catch {
        // Ignore if browser or battery saver blocks Wake Lock
      }
    };

    void acquireWakeLock();

    const handleWakeVisibility = () => {
      if (!document.hidden) {
        void acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', handleWakeVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleWakeVisibility);
      if (sentinel) {
        void sentinel.release().catch(() => {});
        sentinel = null;
      }
    };
  }, [isActive]);

  // Keep dynamic watermark clock updated every 30 seconds
  useEffect(() => {
    if (!isActive) return;
    const interval = window.setInterval(() => {
      setClockStamp(
        new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
      );
    }, 30000);
    return () => window.clearInterval(interval);
  }, [isActive]);

  const recordViolation = useCallback(
    (reason: string) => {
      if (!isActive || autoSubmittedRef.current) return;

      const now = Date.now();
      // Cooldown 2.5 seconds so simultaneous blur + visibilitychange don't double count
      if (now - lastViolationTs.current < 2500) return;
      lastViolationTs.current = now;

      setViolations((prev) => {
        const next = prev + 1;
        try {
          localStorage.setItem(storageKey, String(next));
        } catch {
          // ignore storage failure
        }

        // Report violation to Firestore for live admin monitoring
        const activeAttemptId = attemptId || getQuizSessionState()?.attemptId;
        if (activeAttemptId) {
          recordStudentViolationToFirestore(activeAttemptId, reason).catch(() => {});
        }

        if (next > maxViolations) {
          autoSubmittedRef.current = true;
          onAutoSubmit(
            `Batas pelanggaran keamanan terlampaui (${next}/${maxViolations}): ${reason}. Jawaban level dikirim otomatis.`
          );
        } else {
          setWarningModal({
            open: true,
            reason,
            count: next,
          });
        }

        return next;
      });
    },
    [attemptId, isActive, maxViolations, onAutoSubmit, storageKey]
  );

  useEffect(() => {
    if (!isActive) {
      mobileHiddenAtRef.current = null;
      mobileFrozenRef.current = false;
      setPrivacyShield({ active: false, message: '' });
      return;
    }

    const isMobile = isMobileTouchDevice();

    const triggerScreenshotBlock = (reason: string) => {
      setPrivacyShield({
        active: true,
        message: 'Layar dilindungi otomatis karena terdeteksi percobaan tangkapan layar atau aplikasi lain.',
      });
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard
            .writeText('Tangkapan layar dan penyalinan soal tidak diizinkan selama asesmen berlangsung.')
            .catch(() => {});
        }
      } catch {
        // ignore clipboard permission errors
      }
      recordViolation(reason);
    };

    const handlePageFreeze = () => {
      if (isMobile) {
        mobileFrozenRef.current = true;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        setPrivacyShield({
          active: true,
          message: 'Konten soal disembunyikan saat jendela ujian tidak aktif.',
        });
        if (isMobile) {
          // On mobile, defer judgment until screen wakes so accidental lock / OS sleep isn't penalized
          if (mobileHiddenAtRef.current === null) {
            mobileHiddenAtRef.current = Date.now();
            mobileFrozenRef.current = false;
          }
        } else {
          recordViolation('Terdeteksi berpindah tab atau meminimalkan browser');
        }
      } else if (isMobile && mobileHiddenAtRef.current !== null) {
        const elapsedMs = Date.now() - mobileHiddenAtRef.current;
        const wasDeviceSleep = mobileFrozenRef.current;
        mobileHiddenAtRef.current = null;
        mobileFrozenRef.current = false;

        if (!wasDeviceSleep && elapsedMs > MOBILE_SCREEN_WAKE_GRACE_MS) {
          recordViolation('Terdeteksi berpindah tab atau meninggalkan aplikasi ujian terlalu lama');
        } else {
          // Screen sleep/freeze or quick unlock within grace window: restore screen without penalty
          setPrivacyShield({ active: false, message: '' });
        }
      }
    };

    const handleWindowBlur = () => {
      // Immediately obscure content when another app/snipping overlay takes focus
      setPrivacyShield({
        active: true,
        message: 'Konten soal disembunyikan sementara karena fokus berpindah dari jendela ujian.',
      });
      // On mobile, blur without document.hidden often fires for screen dimming, lock overlay,
      // notifications, or system popups—hide content without recording a violation.
      if (!isMobile && !document.hasFocus()) {
        recordViolation('Terdeteksi meninggalkan jendela ujian atau membuka alat tangkapan layar');
      }
    };

    const handleWindowFocus = () => {
      setPrivacyShield((prev) => (prev.active ? { active: false, message: '' } : prev));
    };

    const handleResize = () => {
      // Mobile split-screen / floating window check
      const isMobileOrTablet = window.screen.width <= 1024;
      if (!isMobileOrTablet) return;

      const widthRatio =
        window.innerWidth / Math.max(1, window.screen.availWidth || window.screen.width);
      const heightRatio =
        window.innerHeight / Math.max(1, window.screen.availHeight || window.screen.height);

      // Split screen vertically or horizontally on mobile devices
      if (widthRatio < 0.72 || heightRatio < 0.52) {
        recordViolation(
          'Terdeteksi mode split-screen atau jendela mengambang pada perangkat mobile'
        );
      }
    };

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const handleCopyOrCut = (e: ClipboardEvent) => {
      e.preventDefault();
    };

    const handleDragStart = (e: DragEvent) => {
      e.preventDefault();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();

      // PrintScreen detection
      if (e.key === 'PrintScreen' || e.code === 'PrintScreen') {
        e.preventDefault();
        triggerScreenshotBlock('Terdeteksi percobaan tangkapan layar (PrintScreen)');
        return;
      }

      // Windows Snipping (Win+Shift+S), macOS screenshot (Cmd+Shift+3/4/5), browser capture (Ctrl+Shift+S)
      if (
        (e.metaKey || e.ctrlKey) &&
        e.shiftKey &&
        ['s', '3', '4', '5'].includes(key)
      ) {
        e.preventDefault();
        triggerScreenshotBlock('Terdeteksi pintasan tangkapan layar (Screenshot)');
        return;
      }

      // DevTools / Inspect / View source / Print / Save
      if (
        e.key === 'F12' ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && ['i', 'j', 'c'].includes(key)) ||
        ((e.ctrlKey || e.metaKey) && ['c', 'u', 'p', 's'].includes(key))
      ) {
        e.preventDefault();
        if ((e.ctrlKey || e.metaKey) && ['p', 's'].includes(key)) {
          setPrivacyShield({
            active: true,
            message: 'Mencetak atau menyimpan halaman soal tidak diizinkan.',
          });
        }
      }
    };

    // Some OSes only fire PrintScreen on keyup
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen' || e.code === 'PrintScreen') {
        e.preventDefault();
        triggerScreenshotBlock('Terdeteksi percobaan tangkapan layar (PrintScreen)');
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('freeze', handlePageFreeze);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);
    window.addEventListener('resize', handleResize);
    document.addEventListener('contextmenu', handleContextMenu);
    document.addEventListener('copy', handleCopyOrCut);
    document.addEventListener('cut', handleCopyOrCut);
    document.addEventListener('dragstart', handleDragStart);
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('keyup', handleKeyUp, true);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('freeze', handlePageFreeze);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('contextmenu', handleContextMenu);
      document.removeEventListener('copy', handleCopyOrCut);
      document.removeEventListener('cut', handleCopyOrCut);
      document.removeEventListener('dragstart', handleDragStart);
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('keyup', handleKeyUp, true);
    };
  }, [isActive, recordViolation]);

  const watermarkLabel = `${(watermarkText || 'PESERTA ASESMEN').slice(0, 42)} · ${clockStamp}`;

  return (
    <>
      {/* Print-only fallback block */}
      <div className="quiz-print-warning">
        Mencetak atau menyimpan halaman asesmen tidak diizinkan demi menjaga kerahasiaan soal.
      </div>

      <div className="quiz-protected-workspace quiz-no-callout relative min-h-screen select-none">
        {/* Subtle security bar indicator */}
        {isActive && (
          <div className="border-b border-slate-200 bg-white px-3.5 py-2 sm:px-4 text-xs text-slate-600">
            <div className="mx-auto flex max-w-5xl items-center justify-between gap-3">
              <div className="flex items-center gap-1.5 min-w-0">
                <ShieldAlert className="h-3.5 w-3.5 text-blue-700 shrink-0" />
                <span className="sm:hidden truncate font-medium">
                  Pengawasan & Anti-Screenshot Aktif
                </span>
                <span className="hidden sm:inline truncate">
                  Mode Pengawasan Aktif · Anti-Screenshot & Watermark Identitas · Dilarang pindah tab atau split-screen
                </span>
              </div>
              <div className="font-mono tabular-nums whitespace-nowrap shrink-0">
                Peringatan:{' '}
                <strong className={violations > 0 ? 'text-amber-700' : 'text-slate-900'}>
                  {violations}
                </strong>
                /{maxViolations}
              </div>
            </div>
          </div>
        )}

        {/* Dynamic repeating anti-leak watermark overlay */}
        {isActive && (
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 z-20 overflow-hidden opacity-[0.065] select-none"
          >
            <div className="grid h-[140vh] w-[140vw] -translate-x-[15vw] -translate-y-[15vh] -rotate-24 grid-cols-3 gap-x-12 gap-y-20 sm:grid-cols-4">
              {Array.from({ length: 24 }).map((_, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-center whitespace-nowrap font-mono text-xs sm:text-sm font-bold tracking-wider text-slate-900 uppercase"
                >
                  {watermarkLabel}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Blur/hide underlying workspace when privacy curtain is active */}
        <div className={privacyShield.active ? 'blur-lg opacity-10 pointer-events-none transition-all duration-75' : ''}>
          {children}
        </div>

        {/* Instant Anti-Screenshot Privacy Curtain */}
        {isActive && privacyShield.active && !warningModal?.open && (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label="Proteksi Layar Aktif"
            className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/95 p-6 text-center text-white backdrop-blur-md"
          >
            <div className="max-w-md space-y-4">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/20 text-amber-400">
                <EyeOff className="h-6 w-6" />
              </div>
              <h3 className="font-display text-lg font-bold">Proteksi Layar Aktif</h3>
              <p className="text-sm leading-relaxed text-slate-300">
                {privacyShield.message ||
                  'Tangkapan layar dan perpindahan jendela tidak diperbolehkan selama sesi asesmen.'}
              </p>
              <button
                type="button"
                onClick={() => setPrivacyShield({ active: false, message: '' })}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700"
              >
                Kembali Mengerjakan Soal
              </button>
            </div>
          </div>
        )}

        {warningModal?.open && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/75 p-4 backdrop-blur-sm"
          >
            <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-xl">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Peringatan Keamanan ({warningModal.count} dari {maxViolations})
                  </h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                    {warningModal.reason}. Jika melebihi {maxViolations} kali pelanggaran, jawaban Anda pada level ini akan dikirim secara otomatis.
                  </p>
                </div>
              </div>
              <div className="mt-6 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setWarningModal(null);
                    setPrivacyShield({ active: false, message: '' });
                  }}
                  className="w-full sm:w-auto min-h-[44px] rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 whitespace-nowrap"
                >
                  Kembali ke Ujian
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
