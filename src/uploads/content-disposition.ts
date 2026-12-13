/**
 * @fileoverview Builds the `Content-Disposition` a download URL signs. A file name is a caller's text,
 * so nothing in it may end the parameter or the header it is put in.
 * @layer uploads
 */
import { encodeComponent } from '../server/utils/prototype-guard'

const LONE_SURROGATE = /\p{Cs}/gu

/** Characters that no form of the name keeps: controls (line breaks among them) and path separators. */
const NEVER_KEPT = /[\p{Cc}/\\]/gu

/** The embeddings, overrides and isolates that reorder how a name is shown (`exe.pdf` for `fdp.exe`). */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/gu

/** What the quoted ASCII form cannot hold, with `%`, which some clients decode there. */
const NOT_ASCII_SAFE = /[^\x20-\x7e]|["%]/gu

/** What `encodeURIComponent` leaves unencoded and RFC 5987 does not allow in a value. */
const LEFT_BY_ENCODING = /['()*]/g

function percentEncoded(character: string): string {
  return `%${character.charCodeAt(0).toString(16).toUpperCase()}`
}

/**
 * The header value for a download: the disposition alone, or followed by the file name as an ASCII
 * fallback (`filename`) and in full (`filename*`, RFC 5987).
 *
 * @param disposition - `attachment` or `inline`.
 * @param fileName - The name to offer; control characters and path separators become `_`, and
 * `BIDI_CONTROLS` are removed.
 * @returns The header value.
 */
export function contentDisposition(
  disposition: 'attachment' | 'inline',
  fileName: string | undefined
): string {
  const name = fileName
    ?.replace(BIDI_CONTROLS, '')
    .replace(LONE_SURROGATE, '\uFFFD')
    .replace(NEVER_KEPT, '_')
  if (!name) return disposition
  const fallback = name.replace(NOT_ASCII_SAFE, '_')
  const full = encodeComponent(name).replace(LEFT_BY_ENCODING, percentEncoded)
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${full}`
}
