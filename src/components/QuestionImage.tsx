import React, { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import {
  getProxyImageUrl,
  isExternalHttpUrl,
  normalizeQuestionImageUrl,
} from '../lib/imageUrl.ts';
import {
  extractFirestoreMediaId,
  loadQuestionMediaDataUrl,
} from '../lib/firestoreQuizStore.ts';

interface QuestionImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  showErrorHint?: boolean;
  errorClassName?: string;
}

export default function QuestionImage({
  src,
  alt,
  className = '',
  showErrorHint = false,
  errorClassName = '',
}: QuestionImageProps) {
  const firestoreMediaId = extractFirestoreMediaId(src);
  const normalizedUrl = firestoreMediaId ? '' : normalizeQuestionImageUrl(src);
  const [stage, setStage] = useState<'direct' | 'proxy' | 'failed'>('direct');
  const [resolvedMediaUrl, setResolvedMediaUrl] = useState<string>('');
  const [loadingMedia, setLoadingMedia] = useState<boolean>(Boolean(firestoreMediaId));

  useEffect(() => {
    setStage('direct');
    setResolvedMediaUrl('');
    if (!firestoreMediaId) {
      setLoadingMedia(false);
      return;
    }

    let cancelled = false;
    setLoadingMedia(true);
    loadQuestionMediaDataUrl(src)
      .then((dataUrl) => {
        if (cancelled) return;
        if (dataUrl) {
          setResolvedMediaUrl(dataUrl);
        } else {
          setStage('failed');
        }
      })
      .catch(() => {
        if (!cancelled) setStage('failed');
      })
      .finally(() => {
        if (!cancelled) setLoadingMedia(false);
      });

    return () => {
      cancelled = true;
    };
  }, [src, firestoreMediaId, normalizedUrl]);

  if (!firestoreMediaId && !normalizedUrl) return null;
  if (firestoreMediaId && loadingMedia) {
    return (
      <div className="py-6 text-center text-xs text-slate-400">
        Memuat gambar soal...
      </div>
    );
  }

  if (stage === 'failed') {
    if (!showErrorHint) return null;
    return (
      <div
        className={`flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900 ${errorClassName}`}
      >
        <ImageOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
        <div>
          <p className="font-semibold">Gambar tidak dapat dimuat dari link tersebut.</p>
          <p className="mt-0.5 text-[11px] text-amber-800">
            Pastikan URL valid dan bersifat publik (bukan Google Drive privat / perlu login), atau
            gunakan tombol Upload Gambar.
          </p>
        </div>
      </div>
    );
  }

  const activeSrc = firestoreMediaId
    ? resolvedMediaUrl
    : stage === 'proxy' && isExternalHttpUrl(normalizedUrl)
    ? getProxyImageUrl(normalizedUrl)
    : normalizedUrl;

  if (!activeSrc) return null;

  return (
    <img
      src={activeSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => {
        if (!firestoreMediaId && stage === 'direct' && isExternalHttpUrl(normalizedUrl)) {
          setStage('proxy');
        } else {
          setStage('failed');
        }
      }}
      className={className}
    />
  );
}
