import { imageSource } from './media'
export interface ImageAttachment { id: string; name: string; dataUrl: string }
export const imageAccept = 'image/png,image/jpeg,image/webp,image/gif'
export const attachmentAccept = `${imageAccept},application/pdf,.pdf`
export function isPdfAttachment(attachment: ImageAttachment): boolean {
  return /^data:application\/pdf;base64,/i.test(attachment.dataUrl)
}
export async function readAttachment(file: File): Promise<ImageAttachment> {
  const pdf = file.type === 'application/pdf' || (/\.pdf$/i.test(file.name) && ['', 'application/octet-stream'].includes(file.type))
  if (!imageAccept.split(',').includes(file.type) && !pdf) throw new Error('Choose a PNG, JPEG, WebP, GIF, or PDF file.')
  if (!file.size || file.size > 10 * 1024 * 1024) throw new Error('Files must be between 1 byte and 10 MB.')
  let dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Could not read file.'))
    reader.onerror = () => reject(new Error('Could not read file.'))
    reader.readAsDataURL(file)
  })
  if (pdf) {
    const encoded = dataUrl.slice(dataUrl.indexOf(',') + 1)
    if (!atob(encoded.slice(0, 8)).startsWith('%PDF-')) throw new Error('Choose a valid PDF file (missing %PDF- header).')
    dataUrl = `data:application/pdf;base64,${encoded}`
  }
  return { id: crypto.randomUUID(), name: file.name || (pdf ? 'Pasted PDF' : 'Pasted image'), dataUrl }
}

export function extractImageReferences(text: string): { text: string; images: string[] } {
  const lines = text.split('\n')
  let end = lines.length
  while (end && (lines[end - 1]!.trim() === '[screenshot]' || !lines[end - 1]!.trim())) end--
  let start = end
  const images: string[] = []
  while (start) {
    const match = /^@image:(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)$/.exec(lines[start - 1]!.trim())
    if (!match) break
    const value = match[1]!
    const source = imageSource(['`', '"', "'"].includes(value[0]!) ? value.slice(1, -1) : value)
    if (!source) return { text, images: [] }
    images.unshift(source)
    start--
  }
  if (!images.length) return { text, images: [] }
  return { text: lines.slice(0, start).join('\n').trimEnd(), images: [...new Set(images)] }
}
