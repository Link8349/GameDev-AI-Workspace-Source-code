const PACKAGE_FILENAME = 'GameDev-AI-Workspace-Windows11.zip';
const DOWNLOAD_ENDPOINTS = [
  '/api/download-windows-package',
  './downloads/GameDev-AI-Workspace-Windows11.zip',
];

function hasZipMagicHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export async function downloadWindowsPackage(): Promise<{ sizeBytes: number; filename: string }> {
  let lastError = 'Could not reach the Windows package download endpoint.';

  for (const url of DOWNLOAD_ENDPOINTS) {
    try {
      const response = await fetch(url, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      if (!response.ok) {
        lastError = `Server returned HTTP ${response.status} for ${url}.`;
        continue;
      }

      const arrayBuffer = await response.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      if (!hasZipMagicHeader(bytes)) {
        lastError = `Unexpected non-ZIP response from ${url}.`;
        continue;
      }

      const blob = new Blob([bytes], { type: 'application/zip' });
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = PACKAGE_FILENAME;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);

      return { sizeBytes: bytes.byteLength, filename: PACKAGE_FILENAME };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  throw new Error(lastError);
}
