/**
 * @fileoverview Builds the `Content-Disposition` a download URL signs. A file name is a caller's text,
 * so nothing in it may end the parameter or the header it is put in.
 * @layer uploads
 */
import { encodeComponent } from '../server/utils/prototype-guard'

const LONE_SURROGATE = /\p{Cs}/gu

/** Characters that no form of the name keeps: controls (line breaks among them) and path separators. */
const NEVER_KEPT = /[\p{Cc}/\\]/gu

/**
 * The format characters (Unicode `Cf`): invisible ones, among them the marks and overrides that reorder how a
 * name is shown (`exe.pdf` for `fdp.exe`).
 */
const FORMAT_CHARACTERS = /\p{Cf}/gu

/** A name of dots alone, which names a directory and not a file. */
const DOTS_ONLY = /^\.+$/

/** What the quoted ASCII form cannot hold, with `%`, which some clients decode there. */
const NOT_ASCII_SAFE = /[^\x20-\x7e]|["%]/gu

/** What `encodeURIComponent` leaves unencoded and RFC 5987 does not allow in a value. */
const LEFT_BY_ENCODING = /['()*]/g

function percentEncoded(character: string): string {
  return `%${character.charCodeAt(0).toString(16).toUpperCase()}`
}

/**
 * The name for a key whose last segment holds a format character, which a browser would keep when it names
 * the file from the URL; `undefined` for any other key, which leaves the naming to the browser.
 */
function nameFromKey(key: string): string | undefined {
  const segment = key.slice(key.lastIndexOf('/') + 1)
  const shown = segment.replace(FORMAT_CHARACTERS, '')
  return shown === segment ? undefined : shown || '_'
}

/**
 * The header value for a download: the disposition alone, or followed by the file name as an ASCII
 * fallback (`filename`) and in full (`filename*`, RFC 5987).
 *
 * @param disposition - `attachment` or `inline`.
 * @param fileName - The name to offer; control characters and path separators become `_`, and
 * format characters are removed. A name of dots alone is offered as `_`.
 * @param key - The object's key; it names the file when `fileName` leaves nothing and the last segment
 * holds a format character.
 * @returns The header value.
 */
export function contentDisposition(
  disposition: 'attachment' | 'inline',
  fileName: string | undefined,
  key: string
): string {
  // Surrogates first: two lone ones could join into a format character once what parts them is removed.
  // A key holds none.
  const given = fileName?.replace(LONE_SURROGATE, '\uFFFD').replace(FORMAT_CHARACTERS, '')
  // An empty name is no name, so this is not `??`.
  const name = (given === undefined || given === '' ? nameFromKey(key) : given)
    ?.replace(NEVER_KEPT, '_')
    .replace(DOTS_ONLY, '_')
  if (!name) return disposition
  const fallback = name.replace(NOT_ASCII_SAFE, '_')
  const full = encodeComponent(name).replace(LEFT_BY_ENCODING, percentEncoded)
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${full}`
}
