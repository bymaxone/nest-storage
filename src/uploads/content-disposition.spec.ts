/**
 * @fileoverview The `Content-Disposition` value a download URL signs.
 * @layer uploads
 */
import { contentDisposition } from './content-disposition'

describe('contentDisposition', () => {
  it('is the bare disposition without a file name', () => {
    expect(contentDisposition('attachment', undefined)).toBe('attachment')
    expect(contentDisposition('inline', undefined)).toBe('inline')
  })

  it('carries a plain name in both forms', () => {
    expect(contentDisposition('inline', 'report 2024.pdf')).toBe(
      'inline; filename="report 2024.pdf"; filename*=UTF-8\'\'report%202024.pdf'
    )
  })

  it('lets no quote, backslash, line break or separator out of its parameter', () => {
    expect(contentDisposition('attachment', 'a"b\\c\r\nd/e é😀.txt')).toBe(
      'attachment; filename="a_b_c__d_e __.txt"; filename*=UTF-8\'\'a%22b_c__d_e%20%C3%A9%F0%9F%98%80.txt'
    )
  })

  it('encodes what encodeURIComponent leaves and a header parameter does not allow', () => {
    expect(contentDisposition('attachment', "it's (1)*.txt; x=%41")).toBe(
      "attachment; filename=\"it's (1)*.txt; x=_41\"; filename*=UTF-8''it%27s%20%281%29%2A.txt%3B%20x%3D%2541"
    )
  })

  it('replaces a control character and a lone surrogate', () => {
    expect(contentDisposition('attachment', 'a\0\u007f\u0085\ud800b')).toBe(
      'attachment; filename="a____b"; filename*=UTF-8\'\'a___%EF%BF%BDb'
    )
  })

  it('removes the bidirectional controls that would reorder the name shown', () => {
    const controls = '\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069'
    expect(contentDisposition('attachment', `invoice${controls}fdp.exe`)).toBe(
      'attachment; filename="invoicefdp.exe"; filename*=UTF-8\'\'invoicefdp.exe'
    )
  })

  it('is the bare disposition when nothing of the name is left', () => {
    expect(contentDisposition('attachment', '\u202e\u2066')).toBe('attachment')
  })
})
