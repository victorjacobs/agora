import { describe, expect, it } from 'vitest'
import { attachmentAccept, imageAccept, isPdfAttachment, extractImageReferences, readAttachment } from '../src/hermes/attachments'

describe('image attachment input', () => {
  it('projects persisted image references and screenshot placeholders into images and a caption', () => {
    expect(extractImageReferences('Here is a screenshot can you read it?\n@image:/var/lib/hermes/images/upload.png\n[screenshot]')).toEqual({
      text: 'Here is a screenshot can you read it?', images: ['/var/lib/hermes/images/upload.png'],
    })
    expect(extractImageReferences('@image:`/images/my photo.png`\n@image:"/images/other.png"')).toEqual({
      text: '', images: ['/images/my photo.png', '/images/other.png'],
    })
    for (const text of ['Discuss [screenshot]', '@image:/images/photo.png\nKeep this literal', '```\n@image:/images/photo.png\n```', '@image:javascript:alert(1)\n[screenshot]']) {
      expect(extractImageReferences(text)).toEqual({ text, images: [] })
    }
  })

  it('reads supported files into previews without uploading', async () => {
    const result = await readAttachment(new File(['image bytes'], 'photo.png', { type: 'image/png' }))
    expect(result.name).toBe('photo.png')
    expect(result.dataUrl).toBe('data:image/png;base64,aW1hZ2UgYnl0ZXM=')
    expect(result.id).toBeTruthy()
  })
  it('reads a PDF with the existing attachment shape', async () => {
    const result = await readAttachment(new File(['%PDF-1.7\nfixture'], 'report.pdf', { type: 'application/pdf' }))
    expect(result).toEqual({ id: expect.any(String), name: 'report.pdf', dataUrl: 'data:application/pdf;base64,JVBERi0xLjcKZml4dHVyZQ==' })
  })
  it.each(['', 'application/octet-stream'])('normalizes .pdf files with %s MIME after reading their bytes', async type => {
    const result = await readAttachment(new File(['%PDF-1.7'], 'REPORT.PDF', { type }))
    expect(result.dataUrl).toBe('data:application/pdf;base64,JVBERi0xLjc=')
  })
  it('only infers PDF for .pdf names with unknown MIME', async () => {
    for (const [name, type] of [['file.txt', ''], ['file.pdf', 'text/plain'], ['file.bin', 'application/octet-stream']]) {
      await expect(readAttachment(new File(['%PDF-1.7'], name, { type }))).rejects.toThrow('Choose')
    }
  })
  it('requires PDF magic and bounds PDF size', async () => {
    for (const content of ['not a PDF', 'prefix %PDF-1.7', '%PD']) {
      await expect(readAttachment(new File([content], 'report.pdf', { type: 'application/pdf' }))).rejects.toThrow('PDF')
    }
    await expect(readAttachment(new File([], 'empty.pdf', { type: 'application/pdf' }))).rejects.toThrow('10 MB')
    const oversized = new File(['%PDF-1.7'], 'large.pdf', { type: 'application/pdf' })
    Object.defineProperty(oversized, 'size', { value: 10 * 1024 * 1024 + 1 })
    await expect(readAttachment(oversized)).rejects.toThrow('10 MB')
    const maximum = new File(['%PDF-', new Uint8Array(10 * 1024 * 1024 - 5)], 'maximum.pdf', { type: 'application/pdf' })
    expect((await readAttachment(maximum)).dataUrl).toMatch(/^data:application\/pdf;base64,/)
  })
  it('identifies PDFs by base64 data URL rather than their name', () => {
    const attachment = { id: 'pdf', name: 'photo.png', dataUrl: 'data:application/pdf;base64,JVBERi0=' }
    expect(isPdfAttachment(attachment)).toBe(true)
    for (const dataUrl of ['data:image/png;base64,eA==', 'data:application/pdf,hello', 'https://example.test/report.pdf']) {
      expect(isPdfAttachment({ ...attachment, name: 'report.pdf', dataUrl })).toBe(false)
    }
    expect(attachmentAccept).toBe(`${imageAccept},application/pdf,.pdf`)
  })
  it('rejects unsupported, empty, and oversized files', async () => {
    await expect(readAttachment(new File(['text'], 'file.txt', { type: 'text/plain' }))).rejects.toThrow('Choose')
    await expect(readAttachment(new File([], 'empty.png', { type: 'image/png' }))).rejects.toThrow('10 MB')
    const oversized = new File(['image bytes'], 'large.png', { type: 'image/png' })
    Object.defineProperty(oversized, 'size', { value: 10 * 1024 * 1024 + 1 })
    await expect(readAttachment(oversized)).rejects.toThrow('10 MB')
  })
})
