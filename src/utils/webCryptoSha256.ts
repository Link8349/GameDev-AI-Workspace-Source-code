/**
 * Computes a real 64-character lowercase hexadecimal SHA-256 digest in browser
 * environments using the standard Web Crypto API (crypto.subtle.digest).
 *
 * When Web Crypto is unavailable (for example, an insecure non-localhost HTTP
 * origin without crypto.subtle), returns an explicit truthful notice instead
 * of fabricating a synthetic or repeated hash.
 */

export const BROWSER_SHA256_UNAVAILABLE =
  'Unavailable in this browser context (Web Crypto API not available)';

export const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

export function isValidSha256Hex(value: string | null | undefined): boolean {
  return typeof value === 'string' && SHA256_HEX_REGEX.test(value);
}

export async function computeBrowserSha256(
  content: string,
  subtleOverride?: Pick<SubtleCrypto, 'digest'> | null,
): Promise<string> {
  const subtle =
    subtleOverride !== undefined
      ? subtleOverride
      : typeof globalThis !== 'undefined' && globalThis.crypto?.subtle
        ? globalThis.crypto.subtle
        : null;

  if (!subtle || typeof subtle.digest !== 'function') {
    return BROWSER_SHA256_UNAVAILABLE;
  }

  try {
    const encoded = new TextEncoder().encode(content);
    const buffer = await subtle.digest('SHA-256', encoded);
    const bytes = new Uint8Array(buffer);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return SHA256_HEX_REGEX.test(hex) ? hex : BROWSER_SHA256_UNAVAILABLE;
  } catch {
    return BROWSER_SHA256_UNAVAILABLE;
  }
}
