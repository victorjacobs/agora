import assert from 'node:assert/strict'
import { createServer as createHTTPServer } from 'node:http'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'
import { HermesBridge } from '../server/bridge.ts'

const executablePath = process.env.AGORA_BROWSER_PATH
if (!executablePath) throw new Error('Set AGORA_BROWSER_PATH to an installed Chromium.')
const output = resolve(process.env.AGORA_EVIDENCE_DIR || join(process.env.TMPDIR, 'agora-agent-cache'))
const directory = await mkdtemp(join(process.env.TMPDIR, 'agora-cache-browser-'))
const identity = { provider: 'fixture', user_id: 'fictional-cache-reader', org_id: null, display_name: 'Fictional operator' }
const records = [], browserHistories = [], errors = []
const chats = new Map([
  ['release', { title: 'Release checklist', messages: [{ id: 1, role: 'user', content: 'Could you inspect the release notes and flag anything that blocks shipping?' }, { id: 2, role: 'assistant', content: 'PRIVATE_ANSWER_SENTINEL: the fictional checklist is ready.' }] }],
  ['garden', { title: 'Garden weekend', messages: [{ id: 1, role: 'user', content: 'Help me plan the garden work for this weekend.\nStart with the raised beds.' }, { id: 2, role: 'assistant', content: 'PRIVATE_ANSWER_SENTINEL: start with the raised beds.' }] }],
  ['long', { title: 'Generated summary of a long thread', messages: [{ id: 1, role: 'user', content: 'Compare the train routes for our fictional team outing.' }, ...Array.from({ length: 600 }, (_, index) => ({ id: index + 2, role: index % 2 ? 'assistant' : 'user', content: `PRIVATE_LONG_FOLLOWUP_SENTINEL_${index}` }))] }],
])
let gated = false
let releaseGate
const gate = new Promise(resolve => { releaseGate = resolve })
const upstream = createHTTPServer(async (request, response) => {
  const url = new URL(request.url, 'http://fixture.invalid')
  records.push(url.pathname + url.search)
  const send = (body, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)) }
  if (url.pathname === '/auth/native/authorize') {
    const callback = new URL(url.searchParams.get('redirect_uri'))
    callback.search = new URLSearchParams({ code: 'synthetic-code', state: url.searchParams.get('state') }).toString()
    response.writeHead(302, { Location: callback.href }); response.end(); return
  }
  if (url.pathname === '/auth/native/token') return send({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', provider: 'fixture', expires_at: Date.now() / 1000 + 3600 })
  if (url.pathname === '/api/status') return send({ auth_required: true, auth_flows: ['native_pkce'] })
  if (request.headers.authorization !== 'Bearer synthetic-access') return send({}, 401)
  if (url.pathname === '/api/auth/me') return send(identity)
  if (url.pathname === '/api/auth/ws-ticket') return send({ ticket: 'synthetic-ticket', ttl_seconds: 30 })
  if (url.pathname === '/api/profiles/active') return send({ current: 'work' })
  if (url.pathname === '/api/sessions') return send({ sessions: [...chats].map(([id, row]) => ({ id, title: row.title, profile: 'work', last_active: Date.now() / 1000 })), total: chats.size, offset: Number(url.searchParams.get('offset')), limit: 20 })
  const match = url.pathname.match(/^\/api\/sessions\/([^/]+)(\/messages)?$/)
  if (match) {
    const id = match[1], row = chats.get(id)
    if (!row) return send({}, 404)
    if (!match[2]) {
      if (gated) await gate
      return send({ id, profile: 'work', title: row.title, last_active: Date.now() / 1000 })
    }
    const limit = Number(url.searchParams.get('limit')), offset = Number(url.searchParams.get('offset'))
    const end = Math.max(0, row.messages.length - offset)
    const messages = (url.searchParams.get('order') === 'oldest' ? row.messages.slice(offset, offset + limit) : row.messages.slice(Math.max(0, end - limit), end))
    return send({ session_id: id, profile: 'work', messages, pagination: { offset, limit, returned: messages.length } })
  }
  errors.push(`Unexpected synthetic upstream ${url.pathname}`)
  send({}, 404)
})
upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening')
const endpoint = `http://127.0.0.1:${upstream.address().port}`
const bridge = new HermesBridge(endpoint, fetch, { agentDb: join(directory, 'application.sqlite') })
const server = await createServer({ configFile: false, plugins: [vue(), { name: 'synthetic-cache-bridge', configureServer(vite) { vite.middlewares.use(bridge.middleware); bridge.attach(vite.httpServer) } }], server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
let browser
try {
  await mkdir(output, { recursive: true }); await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  const scope = JSON.stringify([endpoint, JSON.stringify(['fixture', identity.user_id, '']), 'work'])
  browser = await chromium.launch({ executablePath, headless: true })
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' })
  await context.routeWebSocket('**/api/ws', ws => {
    ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { heartbeat: false } } }))
    ws.onMessage(raw => {
      const call = JSON.parse(String(raw))
      let result = {}
      if (call.method === 'session.active_list') result = { sessions: [] }
      else if (call.method === 'session.resume') {
        const id = call.params.session_id
        result = { session_id: `runtime-${id}`, stored_session_id: id, info: { profile_name: 'work', title: chats.get(id).title, running: false, model: 'fixture-model', provider: 'fixture' }, message_count: chats.get(id).messages.length, running: false, open_requests: [] }
      } else if (call.method === 'model.options') result = { model: 'fixture-model', provider: 'fixture', providers: [{ slug: 'fixture', name: 'Fictional provider', authenticated: true, models: ['fixture-model'] }] }
      else if (call.method === 'config.get') result = { value: 'high' }
      else if (call.method === 'subagent.list') result = { subagents: [] }
      else if (call.method === 'process.list') result = { processes: [] }
      else if (call.method === 'approval.pending') result = { approvals: [] }
      else if (call.method !== 'client.capabilities') errors.push(`Unexpected synthetic RPC ${call.method}`)
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: call.id, result }))
    })
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => { if (/\/api\/sessions\/[^/]+\/messages/.test(new URL(request.url()).pathname)) browserHistories.push(request.url()) })
  await page.goto(`${origin}/login`)
  await page.waitForURL(url => url.origin === origin && url.pathname === '/')
  async function post(body) {
    const response = await context.request.post(`${origin}/api/agora/agent?profile=work`, { headers: { Origin: origin }, data: { scope, ...body } })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  async function snapshot() {
    const response = await context.request.get(`${origin}/api/agora/agent?profile=work`)
    assert.equal(response.status(), 200)
    return response.json()
  }
  async function untilSummary(predicate) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const value = await snapshot()
      if (predicate(value)) return value
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('Synthetic cache did not converge within six seconds.')
  }
  for (const id of chats.keys()) await post({ id })
  const warm = await untilSummary(value => value.summaryCache === true && value.entries.length === chats.size && value.entries.every(row => row.cachedAt && row.ask === chats.get(row.id).messages[0].content))
  assert.ok(warm.entries.every(row => row.id === 'long' ? row.replyCount === null : row.replyCount === 1))
  assert.ok(warm.entries.every(row => row.rootKey === 'row-1'))
  assert.ok(warm.entries.every(row => row.unread === true))
  const oldestReads = records.filter(path => path.includes('/messages?') && new URL(path, endpoint).searchParams.get('order') === 'oldest').length
  assert.equal(oldestReads, chats.size, 'Read each original message once during initial hydration')
  gated = true
  await post({ action: 'refresh', ids: [...chats.keys()] })
  browserHistories.length = 0
  const started = performance.now()
  await page.goto(origin)
  for (const [id, row] of chats) {
    await page.locator(`[data-agent-id=${id}] .agent-question`).getByText(row.messages[0].content, { exact: true }).waitFor()
    assert.ok(!(await page.locator(`[data-agent-id=${id}] .agent-question`).textContent()).includes(row.title))
  }
  const cacheHitFeedMs = Math.round(performance.now() - started)
  assert.equal(browserHistories.length, 0, 'Warm Agent feed must not read any chat transcripts in the browser')
  assert.equal(await page.locator('.agent-feed .unread-reply').count(), chats.size)
  await page.locator('.agent-channel .workspace-control .unread-reply').waitFor({ state: 'visible' })
  await page.locator('.workspace-switcher:visible').selectOption('chat')
  await page.locator('.sidebar .workspace-control .unread-reply').waitFor({ state: 'visible' })
  assert.equal(await page.locator('.sidebar .workspace-control .sr-only').textContent(), 'Unread Agent replies')
  await page.locator('.workspace-switcher:visible').selectOption('agent')
  assert.equal(await page.locator('.agent-feed').getByText(/PRIVATE_.*SENTINEL/).count(), 0)
  await page.screenshot({ path: join(output, 'desktop-cached-feed.png') })
  gated = false; releaseGate()
  await page.locator('[data-agent-id=release]').getByRole('button', { name: /^Open thread:/ }).click()
  await page.locator('.agent-thread').getByText('PRIVATE_ANSWER_SENTINEL: the fictional checklist is ready.', { exact: true }).waitFor()
  assert.ok(browserHistories.length > 0, 'Only opening a thread loads its transcript')
  await untilSummary(value => value.entries.find(row => row.id === 'release')?.readThrough >= 2)
  await page.goto(origin)
  await page.locator('[data-agent-id=release]').getByText(chats.get('release').messages[0].content, { exact: true }).waitFor()
  assert.equal(await page.locator('[data-agent-id=release] .unread-reply').count(), 0, 'Read state persists through reload')
  assert.equal(await page.locator('[data-agent-id=garden] .unread-reply').count(), 1)
  assert.equal(await page.locator('.agent-channel .workspace-control .unread-reply').count(), 1, 'Another unread thread keeps the heading dot')
  const secondDevice = await browser.newContext()
  const login = await secondDevice.request.get(`${origin}/login`)
  assert.equal(login.status(), 200)
  const shared = await (await secondDevice.request.get(`${origin}/api/agora/agent?profile=work`)).json()
  assert.equal(shared.entries.find(row => row.id === 'release').unread, false)
  assert.equal(shared.entries.find(row => row.id === 'garden').unread, true)
  await secondDevice.close()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-agent-id=long] .agent-question').getByText(chats.get('long').messages[0].content, { exact: true }).waitFor()
  await page.screenshot({ path: join(output, 'mobile-cached-feed.png') })
  await page.getByRole('button', { name: 'Open navigation', exact: true }).click()
  await page.locator('.agent-destination .unread-reply').waitFor({ state: 'visible' })
  await page.screenshot({ path: join(output, 'mobile-agent-unread-sidebar.png') })
  await page.getByRole('button', { name: 'Close navigation', exact: true }).click()
  chats.get('release').messages.push({ id: 3, role: 'user', content: 'PRIVATE_FOLLOWUP_SENTINEL' }, { id: 4, role: 'assistant', content: 'PRIVATE_NEW_ANSWER_SENTINEL' })
  chats.get('release').title = 'A changed generated summary'
  await post({ action: 'refresh', ids: ['release'] })
  await untilSummary(value => value.entries.find(row => row.id === 'release')?.latestReplyId === 4)
  browserHistories.length = 0
  await page.goto(origin)
  await page.locator('[data-agent-id=release] .unread-reply').waitFor()
  await page.locator('[data-agent-id=release] .agent-ask-actions').getByText('3 replies', { exact: true }).waitFor()
  await page.locator('[data-agent-id=release] .agent-question').getByText(chats.get('release').messages[0].content, { exact: true }).waitFor()
  assert.equal(records.filter(path => path.includes('/messages?') && new URL(path, endpoint).searchParams.get('order') === 'oldest').length, oldestReads, 'Known original messages must not be fetched again during summary refresh')
  assert.equal(browserHistories.length, 0)
  assert.equal(await page.locator('.agent-feed').getByText(/PRIVATE_.*SENTINEL/).count(), 0)
  const browserStorage = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]))
  for (const row of chats.values()) assert.ok(!browserStorage.includes(row.messages[0].content.replaceAll('\n', '\\n')))
  assert.doesNotMatch(browserStorage, /PRIVATE_.*SENTINEL|synthetic-access|synthetic-refresh/)
  const database = new DatabaseSync(join(directory, 'application.sqlite'), { readOnly: true })
  try {
    const tables = database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    const stored = JSON.stringify(tables.map(table => database.prepare(`SELECT * FROM "${String(table.name).replaceAll('"', '""')}"`).all()))
    for (const row of chats.values()) assert.ok(stored.includes(row.messages[0].content.replaceAll('\n', '\\n')))
    assert.match(stored, /A changed generated summary/)
    assert.doesNotMatch(stored, /PRIVATE_.*SENTINEL|synthetic-access|synthetic-refresh/)
  } finally { database.close() }
  assert.deepEqual(errors, [])
  const screenshots = [join(output, 'desktop-cached-feed.png'), join(output, 'mobile-cached-feed.png')]
  const screenshotHashes = Object.fromEntries(await Promise.all(screenshots.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])))
  const result = { browser: await browser.version(), cacheHitFeedMs, warmFeedBrowserHistoryReads: 0, rendersWhileUpstreamRefreshBlocked: true, readStateSurvivesReload: true, readStateSharedAcrossLogins: true, unseenReplySurvivesReload: true, transcriptOnlyOnOpen: true, originalAsksSurviveReloadAndTitleChanges: true, longThreadOriginalAskOutsideLatest500: true, oldestReads, storedOnlyFirstMessages: true, storedExcludedContentSentinels: false, browserStorageContainsMessages: false, screenshots, screenshotHashes, errors }
  await writeFile(join(output, 'manifest.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
} finally {
  releaseGate()
  await browser?.close()
  bridge.dispose()
  await server.close()
  await new Promise(resolve => { upstream.close(resolve); upstream.closeAllConnections() })
  await rm(directory, { recursive: true, force: true })
}
