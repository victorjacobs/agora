import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

function fictionalPdf() {
  const stream = 'BT /F1 14 Tf 40 720 Td (Fictional PDF upload fixture) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ]
  let body = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((value, index) => { offsets.push(Buffer.byteLength(body)); body += `${index + 1} 0 obj\n${value}\nendobj\n` })
  const xref = Buffer.byteLength(body)
  body += `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body)
}

export async function checkPdfUploads({ browser, fixture, origin, output, errors, calls, rows, finish }) {
  const bytes = fictionalPdf()
  const report = { provenance: 'Actual Vue App; fictional fail-closed HTTP/WebSocket fixtures; Chromium emulation, not physical iOS or live Hermes.', cases: [], captures: [] }
  const digest = value => createHash('sha256').update(value).digest('hex')
  for (const [name, selected, mobile] of [['project-desktop', 'classic', false], ['agent-desktop', '', false], ['project-mobile', 'main', true], ['agent-mobile', '', true]]) {
    const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 }, isMobile: mobile, hasTouch: mobile, colorScheme: 'light', acceptDownloads: true })
    await fixture(context)
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    try {
      await page.goto(`${origin}/${selected ? `?session=${selected}` : '?view=agent'}`)
      const input = page.locator(selected ? '#prompt' : '#agent-root')
      await input.waitFor()
      const form = page.locator(`form:has(${selected ? '#prompt' : '#agent-root'})`)
      await form.getByRole('button', { name: 'Attach files', exact: true }).click({ trial: true })
      const filename = name === 'project-desktop' ? 'retry.pdf' : `${name} notes.pdf`
      const before = calls.length
      await form.getByLabel('Choose files').setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: bytes })
      const preview = form.locator('.attachment-preview').filter({ hasText: filename })
      await preview.waitFor()
      assert.equal(await preview.locator('img').count(), 0, 'PDF preview is a filename card, not an image')
      assert.equal(calls.slice(before).filter(call => call.method === 'file.attach').length, 0, 'Selection must not upload before Send')
      if (selected) await input.fill('Review this fictional PDF.')
      await form.locator('.send').click()
      if (name === 'project-desktop') {
        await page.getByText('Fictional PDF upload rejected', { exact: true }).waitFor()
        assert.equal(await input.inputValue(), 'Review this fictional PDF.')
        assert.equal(await preview.count(), 1)
        assert.equal(calls.slice(before).filter(call => call.method === 'prompt.submit').length, 0, 'Known upload failure must not submit or retry')
        await form.locator('.send').click()
      }
      await page.waitForFunction(() => !document.querySelector('.attachment-preview'))
      const submits = calls.slice(before).filter(call => call.method === 'prompt.submit')
      assert.equal(submits.length, 1, 'Only the explicit successful send submits a prompt')
      const submitted = submits[0]
      const upload = calls.slice(before).findLast(call => call.method === 'file.attach')
      assert.deepEqual(Buffer.from(upload.params.data_url.split(',')[1], 'base64'), bytes, 'Upload preserves the original PDF bytes')
      assert.match(submitted.params.text, /@file:/)
      assert.ok(!submitted.params.text.includes('base64') && !submitted.params.text.includes('%PDF-'))
      const id = submitted.params.session_id.replace('runtime-', '')
      assert.equal(rows.get(id).messages.at(-1).content, submitted.params.text)
      if (!selected) {
        if (!mobile) await page.locator(`.agent-ask[data-agent-id="${id}"] .agent-ask-actions button`).first().click()
        await page.locator('#agent-reply').waitFor()
      }
      const transcript = page.locator(selected ? 'main > .chat-surface .transcript' : '.agent-thread .transcript')
      const card = transcript.locator('.media-file').filter({ hasText: filename })
      await card.waitFor()
      const link = card.getByRole('link', { name: `Download ${filename}`, exact: true })
      assert.equal(new URL(await link.getAttribute('href'), origin).searchParams.get('profile'), 'work')
      const downloading = page.waitForEvent('download')
      await link.click()
      const downloaded = await readFile(await (await downloading).path())

      assert.equal(digest(downloaded), digest(bytes), 'Downloaded bytes must equal the original PDF')
      const path = resolve(output, `${name}-pdf.png`)
      await page.screenshot({ path, fullPage: true })
      report.captures.push({ path, sha256: digest(await readFile(path)) })
      finish(id, 'The fictional PDF is available for review.')
      await page.reload()
      await page.locator(selected ? '#prompt' : '#agent-reply').waitFor()
      await page.locator('.transcript .media-file').filter({ hasText: filename }).waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      report.cases.push({ name, filename, submitted: 1, retainedAfterFailure: name === 'project-desktop', downloadMatches: true, restoredFromHistory: true })
    } finally { await context.close() }
  }
  assert.deepEqual(errors, [])
  report.errors = [...errors]
  await writeFile(resolve(output, 'pdf-uploads.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}
