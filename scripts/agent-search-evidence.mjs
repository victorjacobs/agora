import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

// Runs inside the maintained real-Vue, fail-closed synthetic Hermes harness.
export async function checkAgentSearch({ browser, fixture, origin, output, errors, calls, rows, references }) {
  const principal = JSON.stringify(['fixture', 'fictional-operator', ''])
  const scope = JSON.stringify(['https://fixture.invalid/hermes', principal, 'work'])
  const now = Date.now()
  const extra = ['search-older', 'search-project', 'search-prepared']
  rows.set(extra[0], { title: 'Archive migration', messages: [{ id: 1, role: 'user', content: 'Locate the needle in the archived inventory.' }, { id: 2, role: 'assistant', content: 'The fictional archived inventory is ready.' }], running: false })
  rows.set(extra[1], { title: 'Needle project', messages: [{ id: 1, role: 'user', content: 'Needle project planning' }], running: false })
  rows.set(extra[2], { title: 'Needle prepared', messages: [], persisted: true, running: false })
  const entries = [
    { id: extra[0], order: 1 },
    ...Array.from({ length: 38 }, (_, index) => ({ id: `search-filler-${index}`, order: index + 2 })),
    ...references.map((row, index) => ({ ...row, order: 40 + index })),
  ].map(row => ({ ...row, created: now - (43 - row.order) * 60000, title: rows.get(row.id)?.title || 'Inventory review', ask: rows.get(row.id)?.messages[0]?.content || 'Review a fictional inventory item.', rootKey: 'row-1', updated: now, replyCount: 1, latestReplyId: 2, readThrough: 2, cachedAt: now, unread: false }))
  const report = { browser: browser.version(), data: 'Actual Vue; isolated fictional HTTP/WebSocket fixtures; no live services. Mobile Chromium emulation, not physical iOS.', captures: [], checks: [] }
  const snapshot = (entries, extra = {}) => ({ scope, principal, profile: 'work', entries, hasMore: false, summaryCache: true, summaryPending: false, ...extra })
  try {
    for (const mobile of [false, true]) {
      const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1160, height: 780 }, isMobile: mobile, hasTouch: mobile, colorScheme: mobile ? 'dark' : 'light', reducedMotion: 'reduce' })
      context.setDefaultTimeout(10000)
      try {
        await fixture(context)
        const requests = []
        context.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url()) })
        await context.route('**/api/agora/agent?**', async route => {
          const request = route.request(), url = new URL(request.url())
          assert.equal(url.searchParams.get('profile'), 'work')
          if (request.method() === 'POST') {
            const body = request.postDataJSON()
            assert.equal(body.scope, scope)
            if (body.action === 'read') return route.fulfill({ json: { ...snapshot([]), entry: entries.find(row => row.id === body.id) } })
            if (body.action === 'refresh') return route.fulfill({ json: snapshot(entries.filter(row => body.ids.includes(row.id))) })
            return route.fallback()
          }
          const ids = url.searchParams.getAll('id'), before = Number(url.searchParams.get('before'))
          assert.ok(ids.length <= 40)
          const available = entries.filter(row => ids.length ? ids.includes(row.id) : !before || row.order < before)
          const selected = ids.length ? available : available.slice(-40)
          return route.fulfill({ json: snapshot(selected, { hasMore: !ids.length && available.length > selected.length, preparedIds: ids.filter(id => id === extra[2]) }) })
        })
        await context.route('**/api/sessions/search?**', route => {
          const url = new URL(route.request().url())
          assert.equal(url.searchParams.get('profile'), 'work')
          assert.equal(url.searchParams.get('limit'), '100')
          assert.equal(url.searchParams.get('exclude_sources'), 'cron,subagent')
          const query = url.searchParams.get('q').toLowerCase()
          const results = [...rows].filter(([, row]) => row.title?.toLowerCase().includes(query) || row.messages.some(message => message.content?.toLowerCase().includes(query))).map(([id, row]) => ({ id, title: row.title, profile: 'work' }))
          return route.fulfill({ json: { results } })
        })
        const page = await context.newPage()
        page.on('pageerror', error => errors.push(error.message))
        async function capture(name) {
          await page.evaluate(() => document.fonts.ready)
          const path = `${output}/agent-search-${name}.png`, bytes = await page.screenshot({ path })
          report.captures.push({ path, viewport: page.viewportSize(), sha256: createHash('sha256').update(bytes).digest('hex') })
        }
        await page.goto(`${origin}/?view=agent`)
        await page.locator('#agent-root').waitFor()
        assert.equal(await page.locator('[data-agent-id="search-older"]').count(), 0, 'Older thread is outside the initial 40-row feed')
        assert.equal(await page.getByRole('button', { name: 'New ask', exact: true }).count(), 0)
        await page.locator('#agent-root').fill('Keep the independent root draft')
        await page.getByRole('button', { name: 'For later', exact: true }).click()
        const beforeSearch = calls.length
        if (mobile) {
          await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
          await capture('mobile-drawer')
          await page.getByRole('dialog', { name: 'Navigation' }).getByRole('button', { name: 'Search Agent threads', exact: true }).click()
        } else await page.getByRole('button', { name: 'Search Agent threads', exact: true }).click()
        const search = page.getByRole('combobox', { name: 'Search Agent threads', exact: true })
        const results = page.getByRole('dialog', { name: 'Search Agent threads', exact: true })
        await search.fill('needle')
        await results.getByRole('option', { name: /Archive migration/ }).waitFor()
        assert.equal(await results.getByRole('option').count(), 1, 'Mixed native search excludes projects and prepared sessions')
        assert.equal(requests.some(url => new URL(url).pathname === '/api/sessions/search-older/messages'), false, 'Searching never hydrates older transcripts')
        await capture(mobile ? 'mobile-results' : 'desktop-results-light')
        if (!mobile) { await page.emulateMedia({ colorScheme: 'dark' }); await capture('desktop-results-dark') }
        await search.press('Enter')
        await page.locator('#agent-reply').waitFor()
        await page.getByText('The fictional archived inventory is ready.', { exact: true }).waitFor()
        assert.equal(new URL(page.url()).searchParams.get('thread'), extra[0])
        assert.equal(new URL(page.url()).searchParams.get('view'), 'agent')
        assert.equal(calls.slice(beforeSearch).some(call => call.method === 'session.resume' && call.params.session_id === extra[0]), true)
        assert.equal(calls.slice(beforeSearch).some(call => call.method === 'prompt.submit'), false)
        await page.locator('#agent-reply').fill('Keep this exact thread draft')
        await capture(mobile ? 'mobile-opened-thread' : 'desktop-opened-thread')
        await page.goBack()
        await page.locator('#agent-root:visible').waitFor()
        assert.equal(new URL(page.url()).searchParams.has('thread'), false)
        assert.equal(await page.getByRole('button', { name: 'For later', exact: true }).getAttribute('aria-pressed'), 'true')
        assert.equal(await page.locator('#agent-root').inputValue(), 'Keep the independent root draft')
        await page.keyboard.press('Control+k')
        await search.fill('nostalgia')
        await results.getByRole('option', { name: /Which old Linux distros/ }).waitFor()
        await page.keyboard.press('Escape')
        await page.waitForFunction(() => !document.querySelector('button[aria-label="Search Agent threads"][aria-expanded="true"]'))
        if (!mobile) {
          await page.keyboard.press('Meta+k')
          await search.waitFor()
          await page.keyboard.press('Escape')
          await page.waitForFunction(() => !document.querySelector('button[aria-label="Search Agent threads"][aria-expanded="true"]'))
        }
        await page.keyboard.press('Control+k')
        await search.fill('needle')
        await results.getByRole('option', { name: /Locate the needle/ }).waitFor()
        await search.press('Enter')
        await page.locator('#agent-reply').waitFor()
        assert.equal(await page.locator('#agent-reply').inputValue(), 'Keep this exact thread draft')
        if (mobile) {
          await page.getByRole('button', { name: 'Back to Agent', exact: true }).click()
          await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
          await page.getByRole('button', { name: 'Projects', exact: true }).click()
          await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
          await page.getByRole('button', { name: 'Search projects', exact: true }).click()
        } else {
          await page.locator('.workspace-switcher:visible').selectOption('chat')
          await page.getByRole('button', { name: 'New project', exact: true }).waitFor()
          await page.getByRole('button', { name: 'Search projects', exact: true }).click()
        }
        const projects = page.getByRole('combobox', { name: 'Find a project' })
        const projectResults = page.getByRole('dialog', { name: 'Switch project', exact: true })
        await projects.fill('needle')
        await projectResults.getByRole('option', { name: /Needle project/ }).waitFor()
        assert.equal(await projectResults.getByRole('option', { name: /Archive migration|Locate the needle|Needle prepared/ }).count(), 0)
        await projects.press('Enter')
        await page.locator('#prompt:visible').waitFor()
        assert.equal(new URL(page.url()).searchParams.get('session'), extra[1])
        report.checks.push(`${mobile ? 'Mobile' : 'Desktop'}: accepted-only mixed results; original asks; older-than-feed native match; bounded reference lookups and no search transcript hydration; exact Agent live thread and browser Back; root/reply drafts and For later filter retained; keyboard search and unchanged Projects search/new`)
        assert.deepEqual(errors, [])
      } finally { await context.close() }
    }
  } finally {
    extra.forEach(id => rows.delete(id))
    report.errors = [...errors]
    await writeFile(`${output}/agent-search.json`, JSON.stringify(report, null, 2))
  }
}
