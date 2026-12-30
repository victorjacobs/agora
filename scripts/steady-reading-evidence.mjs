import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

export async function checkSteadyReading({ browser, fixture, origin, output, errors, calls, rows, event, finish }) {
  const checks = [], usageChecks = [], failures = []
  const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  for (const mobile of [false, true]) for (const agent of [false, true]) {
    const name = `${mobile ? 'mobile' : 'desktop'}-${agent ? 'agent' : 'project'}`
    const id = agent ? 'linux' : 'classic'
    rows.set(id, { title: `Steady reading ${name}`, running: false, messages: Array.from({ length: 32 }, (_, index) => ({ id: index + 1, role: index % 2 ? 'assistant' : 'user', content: `Stable ${index + 1}: fictional reading anchor.\n\nA second paragraph retains a useful visible transcript row.` })) })
    const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: mobile, isMobile: mobile, colorScheme: mobile ? 'dark' : 'light' })
    await fixture(context)
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(`${origin}/?view=${agent ? 'agent&thread=linux' : 'chat&session=classic'}`)
    const surface = agent ? '.agent-thread .chat-surface' : 'main > .chat-surface'
    await page.locator(`${surface} textarea`).waitFor({ state: 'visible' })
    await page.locator(`${surface} .message`).last().waitFor()
    const quotaBefore = calls.filter(call => call.method === 'cli.exec').length
    assert.equal(await page.locator('option[value="account"], .account-view, [aria-label="Account"]').count(), 0)
    const input = page.locator(`${surface} textarea`), usage = page.getByRole('button', { name: 'Usage', exact: true })
    await input.fill('An unsent fictional draft')
    await usage.click()
    const popup = page.getByRole('dialog', { name: 'Usage details', exact: true })
    await popup.getByText('70% left', { exact: true }).waitFor()
    assert.equal(calls.filter(call => call.method === 'cli.exec').length, quotaBefore + 1)
    assert.equal(await popup.locator('.quota-toggle').count(), 0, 'One click opens quota without a second disclosure')
    const box = await popup.boundingBox(), viewport = page.viewportSize()
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height)
    await page.screenshot({ path: resolve(output, `${name}-usage.png`) })
    await page.keyboard.press('Escape')
    await popup.waitFor({ state: 'hidden' })
    assert.equal(await usage.evaluate(element => element === document.activeElement), true)
    assert.equal(await input.inputValue(), 'An unsent fictional draft')
    await usage.click()
    await popup.waitFor()
    await input.click()
    await popup.waitFor({ state: 'hidden' })
    usageChecks.push({ name, bounds: box, lazyCalls: 1, preservedDraft: true, escapeRestoresFocus: true, outsideCloses: true })
    const owner = `${surface} ${agent && !mobile ? '.chat-scroll' : '.transcript'}`
    await settle(page)
    await page.waitForFunction(selector => { const el = document.querySelector(selector); return el.scrollHeight > el.clientHeight + 500 }, owner)
    async function snapshot(label, choose = false) {
      return page.locator(owner).evaluate((element, { label, choose }) => {
        const bounds = element.getBoundingClientRect()
        if (choose) {
          window.__steadyAnchor = [...element.querySelectorAll('.message .markdown > p')].find(row => { const r = row.getBoundingClientRect(); return r.top >= bounds.top && r.bottom <= bounds.bottom })
          window.__steadyAnchorText = window.__steadyAnchor.textContent
        }
        const anchor = window.__steadyAnchor
        return { label, identity: element.contains(anchor) && anchor.textContent === window.__steadyAnchorText, text: window.__steadyAnchorText, y: anchor.getBoundingClientRect().top - bounds.top, scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, bottom: element.scrollHeight - element.scrollTop - element.clientHeight, documentTop: document.scrollingElement.scrollTop }
      }, { label, choose })
    }
    async function retain(label, before) {
      await settle(page)
      const after = await snapshot(label)
      checks.push({ name, before, after })
      // Native anchoring can adjust scrollTop while retaining the same content at the same visual position.
      if (!after.identity || Math.abs(after.y - before.y) > 1) failures.push(`${name} ${label}: y ${before.y} → ${after.y}; scrollTop ${before.scrollTop} → ${after.scrollTop}`)
    }
    for (const older of [false, true]) {
      await page.locator(owner).evaluate((element, older) => { element.scrollTop = older ? 200 : element.scrollHeight; element.dispatchEvent(new Event('scroll')) }, older)
      await settle(page)
      const before = await snapshot(older ? 'older-before' : 'bottom-before', true)
      await page.screenshot({ path: resolve(output, `${name}-${older ? 'older' : 'bottom'}-before.png`) })
      event(id, 'message.start')
      await retain('start', before)
      event(id, 'message.delta', { text: Array.from({ length: 45 }, (_, n) => `Streaming paragraph ${n + 1}.`).join('\n\n') })
      await page.locator(surface).getByText('Streaming paragraph 45.', { exact: true }).last().waitFor()
      await retain('delta', before)
      event(id, 'message.reasoning', { text: 'Fictional reasoning below the reader.' })
      event(id, 'tool.start', { tool_call_id: 'steady-tool', tool_name: 'terminal', args: { command: 'fictional' } })
      await retain('activity', before)
      event(id, 'tool.complete', { tool_call_id: 'steady-tool', tool_name: 'terminal', result: 'Fictional tool result.' })
      finish(id, 'Completed fictional response.\n\n' + Array.from({ length: 45 }, (_, n) => `Completion paragraph ${n + 1}.`).join('\n\n'))
      await page.locator(surface).getByText('Completion paragraph 45.', { exact: true }).last().waitFor()
      await retain('completion', before)
      if (agent) await page.waitForFunction(() => document.querySelector('[data-agent-id="linux"]')?.classList.contains('unread'))
      await page.screenshot({ path: resolve(output, `${name}-${older ? 'older' : 'bottom'}-after.png`) })
      if (!await page.locator(`${surface} .jump-latest`).isVisible()) {
        failures.push(`${name}: response growth concealed Latest by automatically following`)
        await page.locator(owner).evaluate(element => { element.scrollTop -= 300; element.dispatchEvent(new Event('scroll')) })
        await settle(page)
      }
      await page.locator(`${surface} .jump-latest`).click()
      await settle(page)
      const jumped = await snapshot('latest-before', true)
      assert.ok(jumped.bottom < 2, `${name}: Latest reaches the current bottom`)
      if (agent) await page.waitForFunction(() => !document.querySelector('[data-agent-id="linux"]')?.classList.contains('unread'))
      event(id, 'message.start')
      event(id, 'message.delta', { text: Array.from({ length: 25 }, (_, n) => `After explicit Latest ${n + 1}.`).join('\n\n') })
      await page.locator(surface).getByText('After explicit Latest 25.', { exact: true }).last().waitFor()
      await retain('one-shot-latest', jumped)
      await page.locator(`${surface} .jump-latest`).click()
      await settle(page)
      const activeBefore = await snapshot('same-turn-latest-before', true)
      await page.evaluate(() => { window.__steadyTurnAnchor = window.__steadyAnchor.closest('.message') })
      event(id, 'message.delta', { text: '\n\n' + Array.from({ length: 25 }, (_, n) => `Still streaming after Latest ${n + 1}.`).join('\n\n') })
      await page.locator(surface).getByText('Still streaming after Latest 25.', { exact: true }).last().waitFor()
      await settle(page)
      const activeAfter = await page.locator(owner).evaluate(element => {
        const paragraph = [...window.__steadyTurnAnchor.querySelectorAll('.markdown > p')].find(row => row.textContent === window.__steadyAnchorText)
        return { label: 'same-turn-latest-delta', identity: element.contains(window.__steadyTurnAnchor) && Boolean(paragraph), text: window.__steadyAnchorText, y: paragraph?.getBoundingClientRect().top - element.getBoundingClientRect().top, scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, bottom: element.scrollHeight - element.scrollTop - element.clientHeight }
      })
      checks.push({ name, before: activeBefore, after: activeAfter })
      if (!activeAfter.identity || Math.abs(activeAfter.y - activeBefore.y) > 1 || activeAfter.bottom < 100) failures.push(`${name}: Latest resumed automatic following within the same active response`)
      finish(id, 'Finished after explicit Latest.')
      await settle(page)
    }
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0)
    await context.close()
  }
  const result = { browser: browser.version(), data: 'Actual Vue app; isolated fictional HTTP/WebSocket fixtures; Chromium desktop/mobile emulation, not physical iOS.', checks, usageChecks, failures, errors, submissions: calls.filter(call => call.method === 'prompt.submit').length }
  await writeFile(resolve(output, 'steady-reading.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
  assert.deepEqual(errors, [])
  assert.deepEqual(failures, [], 'Incoming response updates must preserve the existing reading location')
}
