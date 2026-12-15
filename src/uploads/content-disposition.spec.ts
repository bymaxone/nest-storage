/**
 * @fileoverview The `Content-Disposition` value a download URL signs.
 * @layer uploads
 */
import { contentDisposition } from './content-disposition'

describe('contentDisposition', () => {
  it('is the bare disposition without a file name', () => {
    expect(contentDisposition('attachment', undefined, 'k')).toBe('attachment')
    expect(contentDisposition('inline', undefined, 'k')).toBe('inline')
  })

  it('carries a plain name in both forms', () => {
    expect(contentDisposition('inline', 'report 2024.pdf', 'k')).toBe(
      'inline; filename="report 2024.pdf"; filename*=UTF-8\'\'report%202024.pdf'
    )
  })

  it('lets no quote, backslash, line break or separator out of its parameter', () => {
    expect(contentDisposition('attachment', 'a"b\\c\r\nd/e é😀.txt', 'k')).toBe(
      'attachment; filename="a_b_c__d_e __.txt"; filename*=UTF-8\'\'a%22b_c__d_e%20%C3%A9%F0%9F%98%80.txt'
    )
  })

  it('encodes what encodeURIComponent leaves and a header parameter does not allow', () => {
    expect(contentDisposition('attachment', "it's (1)*.txt; x=%41", 'k')).toBe(
      "attachment; filename=\"it's (1)*.txt; x=_41\"; filename*=UTF-8''it%27s%20%281%29%2A.txt%3B%20x%3D%2541"
    )
  })

  it('replaces a control character and a lone surrogate', () => {
    expect(contentDisposition('attachment', 'a\0\u007f\u0085\ud800b', 'k')).toBe(
      'attachment; filename="a____b"; filename*=UTF-8\'\'a___%EF%BF%BDb'
    )
  })

  it('removes the bidirectional controls that would reorder the name shown', () => {
    const controls = '\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069'
    expect(contentDisposition('attachment', `invoice${controls}fdp.exe`, 'k')).toBe(
      'attachment; filename="invoicefdp.exe"; filename*=UTF-8\'\'invoicefdp.exe'
    )
  })

  it('is the bare disposition when nothing of the name is left', () => {
    expect(contentDisposition('attachment', '\u202e\u2066', 'k')).toBe('attachment')
  })

  // Every place a name comes from drops the format characters: the caller's, and the key's own.
  it.each([
    ['U+202E', '\u202e'],
    ['U+200E', '\u200e'],
    ['U+200F', '\u200f'],
    ['U+061C', '\u061c'],
    ['U+200B', '\u200b'],
    ['U+200C', '\u200c'],
    ['U+200D', '\u200d'],
    ['U+2060', '\u2060'],
    ['U+FEFF', '\ufeff'],
    ['U+00AD', '\u00ad'],
    ['U+E0041', '\u{e0041}']
  ])('keeps %s out of a given name and of one taken from the key', (_code, character) => {
    const expected = 'attachment; filename="ab"; filename*=UTF-8\'\'ab'

    expect(contentDisposition('attachment', `a${character}b`, 'k')).toBe(expected)
    expect(contentDisposition('attachment', undefined, `s/a${character}b`)).toBe(expected)
    expect(contentDisposition('attachment', character, `s/a${character}b`)).toBe(expected)
  })

  // Two lone surrogates join into a supplementary format character once what separates them is gone.
  it.each([
    ['one format character', '\udb40\u200b\udc41'],
    ['several format characters', '\udb40\u200b\u202e\udc41']
  ])('rebuilds no format character from lone surrogates around %s', (_case, halves) => {
    expect(contentDisposition('attachment', `a${halves}b`, 'k')).toBe(
      'attachment; filename="a__b"; filename*=UTF-8\'\'a%EF%BF%BD%EF%BF%BDb'
    )
  })

  // A name of dots alone names a directory, not a file.
  it.each([
    ['one dot', '.'],
    ['two dots', '..'],
    ['two dots around U+200B', '.\u200b.'],
    ['one dot after U+202E', '\u202e.']
  ])('offers a placeholder for a given name of %s', (_case, name) => {
    expect(contentDisposition('attachment', name, 'k')).toBe(
      'attachment; filename="_"; filename*=UTF-8\'\'_'
    )
  })

  it.each([
    ['two dots around U+200B', 's/.\u200b.'],
    ['one dot after U+202E', 's/\u202e.']
  ])('offers a placeholder for a last segment of %s', (_case, key) => {
    expect(contentDisposition('attachment', undefined, key)).toBe(
      'attachment; filename="_"; filename*=UTF-8\'\'_'
    )
  })

  // Only a name of dots alone is replaced: dots that end a longer name stay.
  it('keeps the dots at the end of a longer name', () => {
    expect(contentDisposition('attachment', 'a..', 'k')).toBe(
      'attachment; filename="a.."; filename*=UTF-8\'\'a..'
    )
  })

  it('keeps a name that only starts with dots', () => {
    expect(contentDisposition('attachment', '..a', 'k')).toBe(
      'attachment; filename="..a"; filename*=UTF-8\'\'..a'
    )
  })

  it('leaves the naming to the browser for a key whose last segment has no format character', () => {
    expect(contentDisposition('attachment', undefined, 's\u200e/report.pdf')).toBe('attachment')
    expect(contentDisposition('inline', '\u202e', 's/report.pdf')).toBe('inline')
  })

  it('offers a placeholder for a last segment made of format characters only', () => {
    expect(contentDisposition('attachment', undefined, 's/\u202e')).toBe(
      'attachment; filename="_"; filename*=UTF-8\'\'_'
    )
  })
})
