import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'

// Real Vue rendering and CSS, using only the maintained synthetic transport.
export async function checkAgentDays({ browser, fixture, origin, output, errors, now }) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', timezoneId: 'UTC' })
  await fixture(context)
  const today = new Date(now); today.setUTCHours(12, 0, 0, 0)
  const previous = new Date(today); previous.setUTCDate(previous.getUTCDate() - 1)
  const messages = ['Which old Linux distros should I revisit?', 'Try an isolated virtual machine.', 'What about the desktop?', 'Compare KDE 3 with GNOME 2.'].map((content, index) => ({ id: index + 1, role: index % 2 ? 'assistant' : 'user', content, timestamp: (index < 2 ? previous : today).getTime() / 1000 + index * 30 }))
  await context.route('**/api/sessions/linux/messages?**', route => {
    const url = new URL(route.request().url()), limit = Number(url.searchParams.get('limit')), offset = Number(url.searchParams.get('offset'))
    const page = url.searchParams.get('order') === 'oldest' ? messages.slice(offset, offset + limit) : messages.slice(Math.max(0, messages.length - offset - limit), Math.max(0, messages.length - offset))
    return route.fulfill({ json: { session_id: 'linux', profile: 'work', messages: page, pagination: { returned: page.length, offset, limit } } })
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  const report = { browser: browser.version(), data: 'Actual Vue; fictional HTTP/WebSocket fixtures; mobile Chromium emulation, not physical iOS.', samples: [] }
  async function sample(selector, heading, name) {
    await page.evaluate(() => document.fonts.ready)
    const styles = await page.locator(selector).evaluateAll(nodes => nodes.map(node => {
      const css = getComputedStyle(node), after = getComputedStyle(node, '::after')
      return { text: node.textContent, borderTop: css.borderTopWidth, borderBottom: css.borderBottomWidth, padding: css.padding, margin: css.margin, afterContent: after.content, afterHeight: after.height, afterBackground: after.backgroundColor }
    }))
    const days = await page.locator(heading).count()
    await page.screenshot({ path: `${output}/${name}.png` })
    report.samples.push({ name, days, styles })
    await writeFile(`${output}/agent-days.json`, JSON.stringify(report, null, 2))
    return { styles, days }
  }
  try {
    await page.goto(`${origin}/?view=agent`)
    await page.locator('[data-agent-id="dinner"] .agent-question').filter({ hasText: 'chickpeas' }).waitFor()
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 })
      const asks = await sample('.agent-ask', '.agent-day', `days-inbox-${width}`)
      assert.equal(asks.styles.length, 3)
      assert.equal(asks.days, 2, 'One heading for each local day, not each ask')
      for (const row of asks.styles) {
        assert.equal(row.borderTop, '0px')
        assert.equal(row.borderBottom, '0px', 'No per-message rule or extra line above the next day')
        assert.equal(row.padding, '13px 16px 15px', 'Keep mobile ask spacing')
      }
      const days = await sample('.agent-day', '.agent-day', `days-headings-${width}`)
      for (const day of days.styles) {
        assert.equal(day.borderBottom, '0px')
        assert.equal(day.afterHeight, '1px', 'Exactly one day rule from the existing pseudo-element')
      }
      await page.locator('[data-agent-id="linux"] .agent-question').click()
      await page.locator('.agent-thread .message').nth(3).waitFor()
      const thread = await sample('.agent-thread .message', '.agent-thread .chat-day', `days-thread-${width}`)
      assert.equal(thread.days, 2)
      assert.equal(thread.styles.length, 4)
      for (const row of thread.styles) assert.equal(row.borderBottom, '0px', 'Thread messages stay borderless')
      const threadDays = await sample('.agent-thread .chat-day', '.agent-thread .chat-day', `days-thread-headings-${width}`)
      for (const day of threadDays.styles) assert.equal(day.borderBottom, '1px', 'Keep the existing single thread day line')
      await page.getByRole('button', { name: 'Back to Agent', exact: true }).click()
    }
    assert.deepEqual(errors, [])
  } finally { await context.close() }
}
