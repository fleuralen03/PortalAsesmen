export function extractGoogleDriveFileId(urlStr: string): string | null {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    if (host === 'drive.google.com' || host === 'docs.google.com') {
      const fileMatch = u.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
      if (fileMatch?.[1]) return fileMatch[1];

      const dMatch = u.pathname.match(/\/d\/([a-zA-Z0-9_-]{10,})/);
      if (dMatch?.[1]) return dMatch[1];

      const idParam = u.searchParams.get('id');
      if (idParam && /^[a-zA-Z0-9_-]{10,}$/.test(idParam)) {
        return idParam;
      }
    }
    if (host === 'lh3.googleusercontent.com') {
      const gMatch = u.pathname.match(/^\/d\/([a-zA-Z0-9_-]{10,})/);
      if (gMatch?.[1]) return gMatch[1];
    }
  } catch {
    return null;
  }
  return null;
}

export function normalizeQuestionImageUrl(raw?: string | null): string {
  if (!raw) return '';
  let trimmed = String(raw).trim();
  if (!trimmed) return '';

  // Remove accidental wrapping quotes or angle brackets from copy-paste
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('<') && trimmed.endsWith('>'))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (!trimmed) return '';

  // Preserve data/blob URIs as-is
  if (/^(data:image\/|blob:)/i.test(trimmed)) {
    return trimmed;
  }

  // Handle pasted relative workspace/public paths
  if (/^public\//i.test(trimmed)) {
    return `/${trimmed.slice(7).replace(/^\/+/, '')}`;
  }
  if (trimmed.startsWith('./')) {
    return `/${trimmed.slice(2).replace(/^\/+/, '')}`;
  }
  if (/^assets\//i.test(trimmed) || /^api\//i.test(trimmed)) {
    return `/${trimmed}`;
  }

  // Add https:// when pasted without protocol like www.example.com/...
  if (/^www\./i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }

  // Normalize common cloud share links into direct image URLs
  const driveId = extractGoogleDriveFileId(trimmed);
  if (driveId) {
    return `https://drive.google.com/thumbnail?id=${driveId}&sz=w1600`;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();

    // Dropbox share link -> raw image stream
    if (host === 'www.dropbox.com' || host === 'dropbox.com') {
      parsed.searchParams.delete('dl');
      parsed.searchParams.set('raw', '1');
      return parsed.toString();
    }

    // GitHub blob link -> raw.githubusercontent.com
    if (host === 'github.com') {
      const ghMatch = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
      if (ghMatch) {
        return `https://raw.githubusercontent.com/${ghMatch[1]}/${ghMatch[2]}/${ghMatch[3]}`;
      }
    }
  } catch {
    // Keep trimmed value for relative paths like /assets/... or /src/assets/...
  }

  return trimmed;
}

export function isExternalHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export function getProxyImageUrl(url: string): string {
  return `/api/public/image-proxy?url=${encodeURIComponent(url)}`;
}
