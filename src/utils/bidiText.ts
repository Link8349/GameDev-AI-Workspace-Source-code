/**
 * Bidirectional text helpers for Persian / Arabic / Hebrew (RTL) and English (LTR)
 * user-generated content while keeping code blocks, file paths, and identifiers strictly LTR.
 */

const RTL_CHAR_REGEX = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const LTR_CHAR_REGEX = /[A-Za-z\u00C0-\u024F]/;

/**
 * Matches typical relative/Windows/Unix file paths inside prose so they can be
 * isolated as LTR without reversing slashes or extensions inside RTL sentences.
 */
const FILE_PATH_TOKEN_REGEX =
  /((?:[A-Za-z]:\\|\/)?(?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+(?:\.[A-Za-z0-9]{1,8})?)/g;

export type DetectedTextDirection = 'rtl' | 'ltr';

/**
 * Determines the primary paragraph direction using the Unicode First-Strong algorithm
 * (matching HTML dir="auto" semantics deterministically in tests and SSR).
 */
export function detectParagraphDirection(text: string): DetectedTextDirection {
  for (const ch of text) {
    if (RTL_CHAR_REGEX.test(ch)) return 'rtl';
    if (LTR_CHAR_REGEX.test(ch)) return 'ltr';
  }
  return 'ltr';
}

export interface InlineBidiToken {
  kind: 'text' | 'inline_code' | 'file_path';
  value: string;
}

/**
 * Splits a prose paragraph into plain text, inline `code`, and file-path tokens
 * so inline code and technical paths render isolated in LTR while Persian/mixed
 * sentences render naturally with dir="auto".
 */
export function tokenizeProseWithTechnicalIsolates(paragraph: string): InlineBidiToken[] {
  const tokens: InlineBidiToken[] = [];
  const codeSegments = paragraph.split(/(`[^`]+`)/g);

  for (const seg of codeSegments) {
    if (!seg) continue;
    if (seg.startsWith('`') && seg.endsWith('`') && seg.length > 2) {
      tokens.push({ kind: 'inline_code', value: seg.slice(1, -1) });
      continue;
    }

    let lastIndex = 0;
    FILE_PATH_TOKEN_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = FILE_PATH_TOKEN_REGEX.exec(seg)) !== null) {
      if (match.index > lastIndex) {
        tokens.push({ kind: 'text', value: seg.slice(lastIndex, match.index) });
      }
      tokens.push({ kind: 'file_path', value: match[0] });
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < seg.length) {
      tokens.push({ kind: 'text', value: seg.slice(lastIndex) });
    }
  }

  return tokens;
}
