export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  thumbnailLink?: string;
  iconLink?: string;
}

export type DriveFileCategory = 'all' | 'images' | 'documents' | 'folders';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

export class DriveUnauthorizedError extends Error {
  constructor(message = 'Sesi Google Drive berakhir. Silakan masuk kembali dengan Google.') {
    super(message);
    this.name = 'DriveUnauthorizedError';
  }
}

async function handleDriveResponse(res: Response): Promise<Response> {
  if (res.status === 401) {
    throw new DriveUnauthorizedError();
  }
  if (!res.ok) {
    let message = `Permintaan Google Drive gagal (${res.status})`;
    try {
      const json = (await res.json()) as { error?: { message?: string } };
      if (json?.error?.message) {
        message = json.error.message;
      }
    } catch {
      // ignore json parse error
    }
    throw new Error(message);
  }
  return res;
}

export function isImageDriveFile(file: DriveFileItem): boolean {
  return file.mimeType.startsWith('image/');
}

export function isFolderDriveFile(file: DriveFileItem): boolean {
  return file.mimeType === 'application/vnd.google-apps.folder';
}

export function isImportableQuestionFile(file: DriveFileItem): boolean {
  const name = file.name.toLowerCase();
  return (
    name.endsWith('.xlsx') ||
    name.endsWith('.xls') ||
    name.endsWith('.docx') ||
    file.mimeType === 'application/vnd.google-apps.spreadsheet' ||
    file.mimeType === 'application/vnd.google-apps.document' ||
    file.mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    file.mimeType === 'application/vnd.ms-excel' ||
    file.mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  );
}

export function formatDriveFileSize(sizeStr?: string): string {
  const bytes = Number(sizeStr || 0);
  if (!bytes || Number.isNaN(bytes)) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function listDriveFiles(params: {
  token: string;
  search?: string;
  category?: DriveFileCategory;
  pageSize?: number;
  pageToken?: string;
}): Promise<{ files: DriveFileItem[]; nextPageToken?: string }> {
  const { token, search = '', category = 'all', pageSize = 30, pageToken } = params;
  const clauses: string[] = ['trashed = false'];

  if (search.trim()) {
    const escaped = search.trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    clauses.push(`name contains '${escaped}'`);
  }

  if (category === 'images') {
    clauses.push("mimeType contains 'image/'");
  } else if (category === 'folders') {
    clauses.push("mimeType = 'application/vnd.google-apps.folder'");
  } else if (category === 'documents') {
    clauses.push(
      "(mimeType = 'application/vnd.google-apps.spreadsheet' or mimeType = 'application/vnd.google-apps.document' or mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' or mimeType = 'application/vnd.ms-excel' or mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')"
    );
  }

  const url = new URL(`${DRIVE_API_BASE}/files`);
  url.searchParams.set('q', clauses.join(' and '));
  url.searchParams.set('pageSize', String(pageSize));
  url.searchParams.set('orderBy', 'modifiedTime desc');
  url.searchParams.set(
    'fields',
    'nextPageToken, files(id, name, mimeType, size, modifiedTime, webViewLink, thumbnailLink, iconLink)'
  );
  if (pageToken) {
    url.searchParams.set('pageToken', pageToken);
  }

  const res = await handleDriveResponse(
    await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    })
  );
  const data = (await res.json()) as { files?: DriveFileItem[]; nextPageToken?: string };
  return {
    files: data.files || [],
    nextPageToken: data.nextPageToken,
  };
}

export async function downloadDriveFileAsBlob(params: {
  token: string;
  file: DriveFileItem;
}): Promise<{ blob: Blob; effectiveFilename: string }> {
  const { token, file } = params;
  let endpoint = `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}?alt=media`;
  let effectiveFilename = file.name;

  if (file.mimeType === 'application/vnd.google-apps.spreadsheet') {
    endpoint = `${DRIVE_API_BASE}/files/${encodeURIComponent(
      file.id
    )}/export?mimeType=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`;
    if (!effectiveFilename.toLowerCase().endsWith('.xlsx')) {
      effectiveFilename = `${effectiveFilename}.xlsx`;
    }
  } else if (file.mimeType === 'application/vnd.google-apps.document') {
    endpoint = `${DRIVE_API_BASE}/files/${encodeURIComponent(
      file.id
    )}/export?mimeType=application/vnd.openxmlformats-officedocument.wordprocessingml.document`;
    if (!effectiveFilename.toLowerCase().endsWith('.docx')) {
      effectiveFilename = `${effectiveFilename}.docx`;
    }
  }

  const res = await handleDriveResponse(
    await fetch(endpoint, {
      headers: { Authorization: `Bearer ${token}` },
    })
  );
  const blob = await res.blob();
  return { blob, effectiveFilename };
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Gagal membaca file dari Google Drive.'));
    reader.readAsDataURL(blob);
  });
}

export async function uploadBlobToDrive(params: {
  token: string;
  fileName: string;
  mimeType: string;
  blob: Blob;
}): Promise<DriveFileItem> {
  const { token, fileName, mimeType, blob } = params;
  const metadata = {
    name: fileName,
    mimeType,
  };

  const formData = new FormData();
  formData.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json' })
  );
  formData.append('file', blob, fileName);

  const url = `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink`;
  const res = await handleDriveResponse(
    await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    })
  );
  return (await res.json()) as DriveFileItem;
}

export async function renameDriveFile(params: {
  token: string;
  fileId: string;
  newName: string;
}): Promise<DriveFileItem> {
  const { token, fileId, newName } = params;
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(
    fileId
  )}?fields=id,name,mimeType,size,modifiedTime,webViewLink`;
  const res = await handleDriveResponse(
    await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: newName.trim() }),
    })
  );
  return (await res.json()) as DriveFileItem;
}

export async function deleteDriveFile(params: {
  token: string;
  fileId: string;
}): Promise<void> {
  const { token, fileId } = params;
  await handleDriveResponse(
    await fetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    })
  );
}
