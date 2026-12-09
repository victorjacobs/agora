const opening = '<memory-context>'
const closing = '</memory-context>'
const note = '[System note: The following is recalled memory context,'

export function withoutRecalledContext(text: string, streaming = false): string {
  if (!text.includes('<')) return text
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) || []
  const output: string[] = []
  let fence: { marker: string; length: number } | undefined
  let hidden = false
  let changed = false

  for (const [index, line] of lines.entries()) {
    if (hidden) {
      const end = line.toLowerCase().indexOf(closing)
      if (end >= 0) { hidden = false; output.push(line.slice(end + closing.length)) }
      continue
    }

    const marker = line.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n)?$/)
    if (marker) {
      if (!fence) fence = { marker: marker[1]![0]!, length: marker[1]!.length }
      else if (marker[1]![0] === fence.marker && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = undefined
      output.push(line)
      continue
    }
    if (fence) { output.push(line); continue }

    // Only the producer's block-shaped system wrapper is internal, not examples or inline tags.
    if (/^ {0,3}<memory-context>[\t ]*(?:\r?\n)?$/i.test(line)) {
      const next = (lines[index + 1] || '').trimStart()
      if (next.startsWith(note) || streaming && note.startsWith(next.trimEnd())) {
        hidden = true; changed = true
        continue
      }
    }
    if (streaming && index === lines.length - 1 && /^ {0,3}</.test(line) && opening.startsWith(line.trimStart().toLowerCase())) {
      changed = true
      continue
    }
    output.push(line)
  }
  return changed ? output.join('').trimEnd() : text
}
