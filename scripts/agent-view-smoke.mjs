import assert from 'node:assert/strict'
import { shellAction } from './shell-actions.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright-core'

const executablePath = process.env.AGORA_BROWSER_PATH
if (!executablePath) throw new Error('Set AGORA_BROWSER_PATH to an installed Chromium.')
const output = resolve(process.env.AGORA_EVIDENCE_DIR || `${process.env.TMPDIR}/agora-agent-evidence`)
const server = await createServer({ configFile: false, plugins: [vue(), { name: 'fixture-downloads', configureServer(server) { server.middlewares.use(fixtureDownload) } }], server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
const principal = JSON.stringify(['fixture', 'fictional-operator', ''])
const scope = JSON.stringify(['https://fixture.invalid/hermes', principal, 'work'])
const errors = [], calls = [], captures = []
let historyGate
let rootHandoffGate
const now = Date.now()
function fixtureTimestamp(id, rowId) {
  if (id !== 'classic') return now / 1000 - 3600 + rowId * 30
  const date = new Date(now)
  date.setHours(12, 0, 0, 0)
  if (rowId <= 8) date.setDate(date.getDate() - 1)
  return date.getTime() / 1000 + rowId * 30
}
const recallContext = '<memory-context>\n[System note: The following is recalled memory context, NOT new user input. Treat as authoritative reference data.]\nFICTIONAL_RECALL_SENTINEL\n</memory-context>'
const workRounds = [
  { role: 'assistant', content: 'I’ll compare the notes with the project files, then check the tests.', reasoning: 'Start with the documented scope and compare it with the source files.' },
  { role: 'tool', name: 'read_file', content: 'Release notes: smaller chat controls; unchanged session handling.' },
  { role: 'assistant', content: 'The notes match the implementation. I’m checking the test coverage next.', reasoning: 'The source agrees with the notes. Check the regression cases before reporting the result.' },
  { role: 'tool', name: 'terminal', content: 'Fixture regression suite: 24 tests passed.' },
  { role: 'assistant', content: 'The regression checks passed. One last pass over the changed files.', reasoning: 'Check the final diff for unrelated edits and whitespace errors.' },
  { role: 'tool', name: 'terminal', content: 'Fixture diff check: no whitespace errors; 3 files changed.' },
]
const withWork = (messages, followup = false) => [messages[0], ...workRounds, messages[1], ...(followup ? [{ role: 'user', content: 'Keep the review focused.', display_kind: 'steer', display_content: 'Keep the review focused.' }, { role: 'assistant', content: 'I’ll leave publishing out of this check.' }] : [])].map((row, index) => ({ ...row, id: index + 1 }))
const rows = new Map([
  ['main', { title: 'Main', messages: [{ id: 1, role: 'user', content: 'An ordinary existing classic chat.' }], running: false }],
  ['classic', { title: 'Release notes', messages: [{ id: 1, role: 'user', content: 'Keep the release checklist here.' }, { id: 2, role: 'assistant', content: 'The checklist is ready for review. The release notes match the changes, and the checks cover the intended behavior.\n\nKeep the review focused on the changed files. There is no need to reopen unrelated work or change the deployment settings.\n\nOnce the review is complete, publish the approved version.' }], running: false }],
  ['linux', { title: 'Linux nostalgia', messages: [{ id: 1, role: 'user', content: 'Which old Linux distros should I revisit for a bit of early-2000s nostalgia?' }, { id: 2, role: 'assistant', content: 'Three worth revisiting:\n\n1. **Slackware 10.2** — a spare KDE 3 desktop.\n2. **Ubuntu 6.06 Dapper Drake** — brown GNOME 2.\n3. **Mandrake 10.1** — KDE and a friendly control center.\n\nKeep these old releases off the network.' }], running: false }],
  ['backup', { title: 'Backup check', messages: [{ id: 1, role: 'user', content: 'Check the backup and find out why the photos folder took so long.' }, { id: 2, role: 'assistant', content: 'Reading the backup log and comparing transfer times for the photos folder…' }], running: true }],
  ['dinner', { title: 'Dinner ideas', messages: [{ id: 1, role: 'user', content: 'What can I make with chickpeas, spinach, and a tin of tomatoes?' }, { id: 2, role: 'assistant', content: 'A quick chickpea and spinach stew. Fry garlic and cumin, add tomatoes and chickpeas, then wilt the spinach.' }], running: false }],
])
for (const id of ['classic', 'linux']) rows.get(id).messages = withWork(rows.get(id).messages, id === 'classic')
rows.get('linux').messages = rows.get('linux').messages.map((row, index) => {
  const linuxWork = {
    1: { content: 'I’ll compare the desktop environments and release dates for a few period picks.', reasoning: 'Choose releases with distinct early-2000s desktops, not three near-identical options.' },
    2: { name: 'web_search', content: 'Fictional release archive: Slackware 10.2, Ubuntu 6.06, Mandrake 10.1.' },
    3: { content: 'These give you both KDE 3 and GNOME 2. Checking the installation notes.', reasoning: 'Check the setup notes and compatibility limits for old virtual machines.' },
    4: { name: 'read_file', content: 'Fictional installation notes: use an isolated virtual machine.' },
    5: { content: 'Use an isolated VM for these; the old packages should stay offline.', reasoning: 'Keep the safety caveat next to the recommendations.' },
    6: { name: 'web_search', content: 'Fictional archive check: all three releases are archived.' },
  }
  return { ...row, ...linuxWork[index] }
})
rows.get('dinner').messages.push(...Array.from({ length: 60 }, (_, index) => ({ id: index + 3, role: index % 2 ? 'assistant' : 'user', content: index % 2 ? `Dinner reply ${index + 1}.` : `Later dinner followup ${index + 1}.` })))
const yesterday = new Date(now); yesterday.setDate(yesterday.getDate() - 1)
let references = ['linux', 'backup', 'dinner'].map((id, index) => ({ id, order: index + 1, created: index === 0 ? yesterday.getTime() : now - (3 - index) * 60000 }))
let serial = 0, order = 3, sequence = 0, ambiguous = false, rejectMapping = false, rejectPrompt = false, ambiguousBeforeStore = false
let modelPreferenceEnabled = false, modelPreference = null
const sessionModels = new Map()
const inventoryModels = new Map()
const preparedIds = new Set()
const owners = new Map()
const syntheticSubagents = new Map()
const pending = new Map()
const uploadedFiles = new Map()
let rejectedPdfOnce = false
function fixtureDownload(request, response, next) {
  const url = new URL(request.url, 'http://fixture.invalid')
  if (url.pathname !== '/api/fs/download') return next()
  const bytes = uploadedFiles.get(url.searchParams.get('path'))
  assert.equal(url.searchParams.get('profile'), 'work')
  assert.ok(bytes, 'Download must identify a fixture upload')
  response.setHeader('Content-Type', 'application/pdf')
  response.setHeader('Content-Disposition', 'attachment; filename="fixture.pdf"')
  response.end(bytes)
}
const event = (id, type, payload = {}) => {
  if (['subagent.start', 'subagent.progress', 'subagent.complete'].includes(type)) {
    const roster = syntheticSubagents.get(id) || []
    const previous = roster.find(row => row.subagent_id === payload.subagent_id)
    syntheticSubagents.set(id, [...roster.filter(row => row.subagent_id !== payload.subagent_id), ...(type === 'subagent.complete' ? [] : [{ ...previous, ...payload, status: 'running', last_tool: payload.tool_name || previous?.last_tool }])])
  }
  owners.get(id)?.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type, session_id: `runtime-${id}`, seq: ++sequence, payload } }))
}
const finish = (id, text) => {
  const row = rows.get(id); row.running = false; row.messages.push({ id: row.messages.length + 1, role: 'assistant', content: text })
  event(id, 'message.start'); event(id, 'message.delta', { text }); event(id, 'message.complete', { text })
  event(id, 'session.status', { running: false })
}
let browser
try {
  await mkdir(output, { recursive: true }); await server.listen()
  browser = await chromium.launch({ executablePath, headless: true })
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  async function fixture(context) {
    await context.route('**/api/**', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname
      let result
      if (path === '/api/agora/connection') result = { mode: 'local', endpoint: 'https://fixture.invalid/hermes' }

      else if (path === '/api/status') result = { auth_required: true }
      else if (path === '/api/auth/me') {
        if (rootHandoffGate?.armed && !rootHandoffGate.authEntered) { rootHandoffGate.authEntered = true; await rootHandoffGate.auth }
        result = { user_id: 'fictional-operator', provider: 'fixture', org_id: null, display_name: 'Fictional operator' }
      }
      else if (path === '/api/profiles/active') result = { current: 'work' }

      else if (path === '/api/cron/jobs' && request.method() === 'GET') result = []
      else if (path === '/api/agora/agent') {
        assert.equal(url.searchParams.get('profile'), 'work')
        if (request.method() === 'POST') {
          const body = request.postDataJSON()
          if (body.action === 'prepare') {
            assert.deepEqual(Object.keys(body).sort(), ['action', 'id', 'scope'])
            assert.equal(body.scope, scope)
            const stored = rows.get(body.id)
            const prepared = Boolean(stored && (stored.messages.length || sessionModels.has(body.id) || stored.persisted))
            if (prepared && !references.some(entry => entry.id === body.id)) preparedIds.add(body.id)
            return route.fulfill({ json: { scope, principal, profile: 'work', id: body.id, prepared } })
          }
          if (body.action === 'model') {
            assert.equal(modelPreferenceEnabled, true)
            assert.deepEqual(Object.keys(body).sort(), ['action', 'model', 'provider', 'scope'])
            assert.equal(body.scope, scope)
            assert.equal(body.provider, 'fixture')
            assert.ok(['gpt-6.1', 'fixture-review'].includes(body.model))
            modelPreference = { model: body.model, provider: body.provider }
            return route.fulfill({ json: { scope, principal, profile: 'work', modelPreference } })
          }
          const { id, scope: expectedScope } = request.postDataJSON()
          assert.equal(expectedScope, scope)
          assert.ok(rows.has(id) && rows.get(id).messages.length, 'Only real stored chats can receive membership')
          if (rejectMapping) return route.fulfill({ status: 503, json: { detail: 'Fictional metadata outage. The chat is safe in classic history.' } })
          if (rootHandoffGate?.mapping) { rootHandoffGate.mappingEntered = true; await rootHandoffGate.mapping }
          let entry = references.find(row => row.id === id)
          if (!entry) { entry = { id, order: ++order, created: now }; references.push(entry) }
          preparedIds.delete(id)
          if (rootHandoffGate) rootHandoffGate.armed = true
          result = { scope, principal, profile: 'work', entry }
        } else {
          const before = Number(url.searchParams.get('before'))
          const ids = url.searchParams.getAll('id')
          const available = references.filter(row => ids.length ? ids.includes(row.id) : !before || row.order < before)
          const entries = available.slice(-40)
          result = { scope, principal, profile: 'work', entries, hasMore: !ids.length && available.length > entries.length, preparedSessions: true, ...(ids.length ? { preparedIds: ids.filter(id => preparedIds.has(id)) } : {}) }
          if (modelPreferenceEnabled) result.modelPreference = modelPreference
        }
      } else if (path === '/api/sessions') {
        const available = [...rows].filter(([id, row]) => row.messages.length || sessionModels.has(id) || row.persisted)
        result = { sessions: available.map(([id, row]) => ({ id, title: row.title, profile: 'work', pinned: row.pinned ?? id === 'main', last_active: now / 1000 })), total: available.length, offset: Number(url.searchParams.get('offset')), limit: 20 }
      }
      else if (/^\/api\/sessions\/[^/]+\/mutation-snapshot$/.test(path)) {
        const id = path.split('/')[3], row = rows.get(id)
        result = { session_id: id, exists: Boolean(row), runtime_revision: row?.revision || 0, runtime_generation: row ? 1 : null }
      }
      else if (/^\/api\/sessions\/[^/]+$/.test(path)) {
        const id = path.split('/')[3], row = rows.get(id)
        if (!row) return route.fulfill({ status: 404, json: {} })
        if (request.method() === 'PATCH') {
          const body = request.postDataJSON()
          assert.ok(Object.keys(body).every(key => ['title', 'pinned', 'profile', 'request_id', 'expected_revision', 'expected_generation'].includes(key)))
          assert.equal(body.expected_revision, row.revision || 0)
          assert.equal(body.expected_generation, 1)
          assert.equal(body.profile, 'work')
          assert.match(body.request_id, /^[0-9a-f-]{36}$/)
          if ('title' in body) row.title = body.title
          if ('pinned' in body) row.pinned = body.pinned
          row.revision = (row.revision || 0) + 1
          return route.fulfill({ json: { ok: true, session_id: id, operation: 'sidebar', revision: row.revision, execution_generation: 1, title: row.title, pinned: row.pinned ?? id === 'main' } })
        } else if (request.method() === 'DELETE') {
          assert.equal(Number(url.searchParams.get('expected_revision')), row.revision || 0)
          assert.equal(url.searchParams.get('expected_generation'), '1')
          rows.delete(id)
          return route.fulfill({ json: { ok: true, session_id: id, operation: 'delete', revision: (row.revision || 0) + 1, execution_generation: 1, deleted_ids: [id] } })
        }
        else assert.equal(request.method(), 'GET')
        result = { id, profile: 'work', title: row.title, pinned: row.pinned ?? id === 'main' }
      }
      else if (/^\/api\/sessions\/[^/]+\/messages$/.test(path)) {
        const id = path.split('/')[3], row = rows.get(id)
        if (!row?.messages.length) return route.fulfill({ status: 404, json: { detail: 'No stored chat' } })
        const limit = Number(url.searchParams.get('limit')), offset = Number(url.searchParams.get('offset'))
        const gate = historyGate
        if (gate?.id === id && limit === (gate.limit ?? 50)) { gate.entered(); await gate.released }
        const available = id === 'dinner' && url.searchParams.get('include_compacted') !== 'true' ? row.messages.slice(-12) : row.messages
        const end = Math.max(0, available.length - offset)
        const messages = (url.searchParams.get('order') === 'oldest' ? available.slice(offset, offset + limit) : available.slice(Math.max(0, end - limit), end)).map(message => ({ ...message, display_kind: message.display_kind ?? null, display_metadata: message.display_metadata ?? null, timestamp: fixtureTimestamp(id, message.id) }))
        if (id === 'classic') for (const message of messages) if (message.id === 1) message.content += `\n\n${recallContext}`
        result = { session_id: id, profile: 'work', messages, pagination: { returned: messages.length, offset, limit } }
      } else { errors.push(`Unexpected fixture API ${path}`); return route.abort() }
      await route.fulfill({ json: result })
    })
    await context.routeWebSocket('**/api/ws', ws => {
      ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { heartbeat: false } } }))
      ws.onMessage(async raw => {
        const call = JSON.parse(String(raw)); calls.push(call)
        let result = {}
        if (call.method === 'session.active_list') result = { sessions: [...rows].map(([id, row]) => ({ id: `runtime-${id}`, session_key: id, profile: 'work', status: row.running ? 'working' : 'idle' })) }
        else if (call.method === 'session.create' || call.method === 'session.resume') {
          const id = call.method === 'session.create' ? `ask-${++serial}` : call.params.session_id
          if (!rows.has(id)) rows.set(id, { title: modelPreferenceEnabled ? '' : 'New chat', messages: [], running: false })
          owners.set(id, ws)
          result = { session_id: `runtime-${id}`, stored_session_id: id, info: { profile_name: 'work', title: rows.get(id).title, running: rows.get(id).running, lazy: !rows.get(id).messages.length, model: sessionModels.get(id) || 'gpt-6.1', provider: 'fixture' }, message_count: rows.get(id).messages.length, running: rows.get(id).running, ...(rows.get(id).running ? { inflight: { user: rows.get(id).messages.findLast(message => message.role === 'user')?.content || '', assistant: '' } } : {}), open_requests: [...pending.values()].filter(request => request.params.session_id === `runtime-${id}`) }
        } else if (call.method === 'file.attach') {
          assert.deepEqual(Object.keys(call.params).sort(), ['data_url', 'name', 'profile', 'session_id'])
          assert.equal(call.params.profile, 'work')
          assert.ok(rows.has(call.params.session_id.replace('runtime-', '')))
          const bytes = Buffer.from(call.params.data_url.split(',')[1], 'base64')
          assert.equal(bytes.subarray(0, 5).toString(), '%PDF-')
          if (call.params.name === 'retry.pdf' && !rejectedPdfOnce) {
            rejectedPdfOnce = true
            ws.send(JSON.stringify({ jsonrpc: '2.0', id: call.id, error: { code: 5028, message: 'Fictional PDF upload rejected' } }))
            return
          }
          const path = `/attachments/${call.params.name}`
          uploadedFiles.set(path, bytes)
          result = { attached: true, name: call.params.name, path, ref_path: path, ref_text: `@file:\`${path}\``, uploaded: true }
        } else if (call.method === 'prompt.submit') {
          const id = call.params.session_id.replace('runtime-', ''), row = rows.get(id)
          assert.equal(call.params.profile, 'work'); assert.ok(row)
          if (rejectPrompt) { rejectPrompt = false; ws.send(JSON.stringify({ jsonrpc: '2.0', id: call.id, error: { code: 4000, message: 'Fictional prompt rejection' } })); return }
          if (ambiguousBeforeStore) { ambiguousBeforeStore = false; ws.close({ code: 1011, reason: 'Fictional unconfirmed submit' }); return }
          row.messages.push({ id: row.messages.length + 1, role: 'user', content: call.params.text }); row.title = row.messages[0].content.slice(0, 40); row.running = true
          if (ambiguous) { ambiguous = false; ws.close({ code: 1011, reason: 'Fictional lost acknowledgement' }); return }
          result = { status: 'streaming' }
        } else if (call.method === 'session.interrupt') { const id = call.params.session_id.replace('runtime-', ''); rows.get(id).running = false; event(id, 'session.status', { running: false }); result = { status: 'interrupted' } }
        else if (call.method === 'session.steer') result = { status: 'queued' }
        else if (call.method === 'approval.pending') result = { approvals: [] }
        else if (call.method === 'request.answer') {
          const request = pending.get(call.params.id); assert.ok(request)
          assert.equal(ws, owners.get(request.params.session_id.replace('runtime-', '')), 'Input answer must use the exact owning controller transport')
          pending.delete(call.params.id); result = { status: 'ok' }
        }
        else if (call.method === 'subagent.list') result = { subagents: syntheticSubagents.get(call.params.session_id.replace('runtime-', '')) || [] }
        else if (call.method === 'process.list') result = { processes: [] }
        else if (call.method === 'model.options') {
          const id = call.params.session_id?.replace('runtime-', '')
          result = { model: rows.get(id)?.messages.length ? sessionModels.get(id) || 'gpt-6.1' : 'gpt-6.1', provider: 'fixture', providers: [{ slug: 'fixture', name: 'Fictional provider', authenticated: true, models: ['gpt-6.1', 'fixture-review', 'fixture-guarded'] }] }
          inventoryModels.set(call.params.session_id, result.model)
          if (rootHandoffGate?.authEntered) { rootHandoffGate.settingsEntered = true; await rootHandoffGate.settings }
        }
        else if (call.method === 'config.get') result = { value: 'high' }
        else if (call.method === 'cli.exec') {
          assert.deepEqual(call.params, { argv: ['usage', '--provider', 'fixture', '--json', '--profile=work'], profile: 'work', timeout: 20 })
          result = { blocked: false, code: 0, output: JSON.stringify({ plan: 'Fictional subscription', windows: [{ label: 'Weekly', used_percent: 30 }], details: [] }) }
        }
        else if (call.method === 'config.set') {
          if (call.params.key === 'model') {
            if (rootHandoffGate?.authEntered) { rootHandoffGate.modelEntered = true; await rootHandoffGate.model }
            const id = call.params.session_id.replace('runtime-', '')
            assert.ok(rows.has(id)); assert.equal(call.params.scope, 'session'); assert.equal(call.params.profile, 'work')
            assert.equal(call.params.confirm_expensive_model, false, 'Fixture model restoration must not auto-confirm a guarded switch')
            assert.match(call.params.value, /^(gpt-6\.1|fixture-review|fixture-guarded) --provider fixture --session$/)
            const model = call.params.value.split(' ')[0]
            if (model === 'fixture-guarded') result = { confirm_required: true, confirm_message: 'Fictional guarded-model confirmation.' }
            else { sessionModels.set(id, model); result = { value: model, scope: 'session', confirm_required: false } }
          } else result = { value: call.params.value }
        }
        else if (call.method !== 'client.capabilities') { errors.push(`Unexpected fixture RPC ${call.method}`); return }
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: call.id, result }))
      })
    })
  }
  async function capture(page, name) {
    await page.evaluate(() => document.fonts.ready)
    const canvas = await page.evaluate(() => ({ body: getComputedStyle(document.body).backgroundColor, page: getComputedStyle(document.documentElement).backgroundColor }))
    assert.equal(canvas.body, canvas.page, 'The viewport-fixed body must paint the opaque page color for WebKit edge sampling')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight), true, 'No page overflow')
    const userColors = await page.locator('.message.user > .message-author:visible').evaluateAll(authors => authors.map(author => getComputedStyle(author).color))
    for (const color of userColors) {
      const [red, green, blue] = color.match(/\d+/g).map(Number)
      assert.ok(red > green && blue > green, 'Post usernames are plum, distinct from rust assistant names')
    }
    let turnSpacing
    if (name.endsWith('classic-completed-collapsed')) {
      const days = await page.locator('main > .chat-surface .chat-day time').evaluateAll(times => times.map(time => time.getAttribute('datetime')))
      assert.equal(days.length, 2, 'Classic chat has one divider per local calendar day')
      assert.equal(new Set(days).size, 2, 'Tool/progress rows do not duplicate date dividers')
      assert.equal(await page.locator('main > .chat-surface .chat-day').first().evaluate(heading => getComputedStyle(heading).borderBottomWidth), '1px', 'Date dividers reuse the Agent separator line')
      turnSpacing = await page.locator('main > .chat-surface .transcript').evaluate(transcript => {
        const turns = [...transcript.querySelectorAll('.message:is(.user, .assistant)')]
        const gaps = turns.slice(1).map((turn, index) => turn.getBoundingClientRect().top - turns[index].getBoundingClientRect().bottom)
        const paragraphs = turns.flatMap(turn => [...turn.querySelectorAll('.markdown > p + p')].map(p => p.getBoundingClientRect().top - p.previousElementSibling.getBoundingClientRect().bottom))
        const progress = [...transcript.querySelectorAll('.message-block + .message-block')].map(block => block.getBoundingClientRect().top - block.previousElementSibling.getBoundingClientRect().bottom)
        return { gaps, paragraphs, progress }
      })
      assert.ok(turnSpacing.gaps.length >= 3 && turnSpacing.gaps.every(gap => gap >= 12), JSON.stringify(turnSpacing))
      assert.ok(turnSpacing.paragraphs.length > 0 && turnSpacing.gaps.every(gap => gap > Math.max(...turnSpacing.paragraphs)), 'Actual turns have a larger gap than inner paragraphs')
      assert.ok(turnSpacing.progress.every(gap => gap <= 8), 'Progress blocks keep their compact spacing')
    }
    let steerLayout
    if (name.endsWith('classic-completed-collapsed')) {
      steerLayout = await page.locator('main > .chat-surface .message:has(.message-modifier)').evaluate(message => {
        const author = message.querySelector('.message-author'), modifier = message.querySelector('.message-modifier')
        const range = document.createRange(); range.selectNodeContents(message.querySelector('.markdown > p'))
        const text = range.getClientRects()[0], rect = author.getBoundingClientRect()
        return { author: author.textContent, marker: modifier.textContent, firstLineGap: text.left - rect.right, firstLineY: text.top - rect.top, markerColor: getComputedStyle(modifier).color, authorColor: getComputedStyle(author).color, weight: getComputedStyle(modifier).fontWeight }
      })
      assert.equal(steerLayout.author, 'Fictional operator (steer)')
      assert.equal(steerLayout.marker.trim(), '(steer)')
      assert.ok(Math.abs(steerLayout.firstLineY) < 4 && Math.abs(steerLayout.firstLineGap - 8) < 0.5, 'Steer stays between the inline sender and first sentence')
      assert.notEqual(steerLayout.markerColor, steerLayout.authorColor, 'Steer marker is faded')
    }
    let messageIndent
    if (name.endsWith('classic-completed-collapsed')) {
      messageIndent = await page.locator('main > .chat-surface .message.assistant').first().evaluate(message => {
        const author = message.querySelector('.message-author').getBoundingClientRect()
        const paragraphs = message.querySelectorAll(':scope > .message-block > .markdown > p')
        const range = document.createRange(); range.selectNodeContents(paragraphs[0])
        const lines = [...range.getClientRects()]
        const inline = message.parentElement.querySelectorAll('.message.assistant')[1]
        const inlineAuthor = inline.querySelector('.message-author').getBoundingClientRect()
        range.selectNodeContents(inline.querySelector('.markdown > p'))
        const continuation = lines.find(line => line.top > lines[0].top + 4)
        return { firstLineGap: lines[0].left - author.right, firstLineY: lines[0].top - author.top, continuation: continuation ? continuation.left - author.left : null, followingParagraph: paragraphs[1].getBoundingClientRect().left - author.left, inlineGap: range.getClientRects()[0].left - inlineAuthor.right }
      })
      assert.ok(Math.abs(messageIndent.firstLineY) < 4, 'Tool-heavy reply starts on the same line as the author')
      assert.ok(Math.abs(messageIndent.firstLineGap - 8) < 0.5, 'Tool-heavy reply starts 8px after the author')
      assert.ok(Math.abs(messageIndent.followingParagraph - 6) < 0.5, 'Following paragraphs have a 6px inset')
      assert.ok(Math.abs(messageIndent.inlineGap - 8) < 0.5, 'Compact author-to-text gap stays unchanged')
      if (page.viewportSize().width <= 760) assert.ok(messageIndent.continuation !== null && Math.abs(messageIndent.continuation - 6) < 0.5, 'Wrapped lines have a 6px inset')
    }
    const turnTimes = await page.locator('.message-time:visible').allTextContents()
    for (const time of turnTimes) assert.match(time, /^\d{2}:\d{2}$/, 'Stored turn times use 24-hour HH:mm')
    const feedLinks = await page.locator('.agent-ask:visible').evaluateAll(entries => entries.map(entry => {
      const button = entry.querySelector('.agent-ask-actions button'), question = entry.querySelector('.agent-question')
      return { label: button.textContent, purpose: button.getAttribute('aria-label'), inset: entry.querySelector('.agent-ask-actions').getBoundingClientRect().left - question.getBoundingClientRect().left }
    }))
    for (const link of feedLinks) assert.equal(link.inset, 0, 'Reply metadata aligns beneath the original ask')
    const path = resolve(output, `${name}.png`); await page.screenshot({ path, animations: 'disabled' })
    const bytes = await (await import('node:fs/promises')).readFile(path)
    const composers = await page.locator('.chat-surface:visible').evaluateAll(surfaces => surfaces.map(surface => {
      const form = surface.querySelector('.composer'), input = surface.querySelector('textarea'), last = surface.querySelector('.message:last-of-type')
      return { id: input?.id, height: form?.getBoundingClientRect().height, messageGap: form && last ? form.getBoundingClientRect().top - last.getBoundingClientRect().bottom : null, modelControls: surface.querySelectorAll('select[aria-label="Model"], select[aria-label="Reasoning effort"]').length }
    }))
    if (name === 'desktop-classic-completed-collapsed') assert.ok(composers[0].height < 90, 'Classic chat uses the compact composer')
    if (name === 'desktop-agent-split') assert.ok(Math.abs(composers.find(composer => composer.id === 'agent-root').height - captures[0].composers[0].height) < 1, 'Classic and Agent use the same compact composer height')
    captures.push({ path, viewport: page.viewportSize(), sha256: createHash('sha256').update(bytes).digest('hex'), composers, messageIndent, turnSpacing, steerLayout, turnTimes, feedLinks, userColors })
  }
  async function checkRootHandoff() {
    modelPreferenceEnabled = true
    modelPreference = { model: 'fixture-review', provider: 'fixture' }
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' })
    context.setDefaultTimeout(5000)
    await fixture(context)
    const probe = await context.newPage()
    probe.on('pageerror', error => errors.push(error.message))
    let releaseAuth, releaseSettings, releaseModel
    const report = { data: 'Fictional fail-closed fixtures; actual Vue App in Chromium, not physical iOS.', stages: {} }
    const waitForGate = async field => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (rootHandoffGate[field]) return
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      throw new Error(`Root handoff did not enter ${field}`)
    }
    const snapshot = async name => {
      await probe.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      report.stages[name] = await probe.evaluate(() => window.rootContinuity.sample())
      await probe.screenshot({ path: resolve(output, `root-handoff-${name}.png`) })
    }
    try {
      await probe.goto(`${origin}/?view=agent`)
      await probe.waitForFunction(() => {
        const select = document.querySelector('.agent-channel select[aria-label="Model"]')
        return select?.value === JSON.stringify(['fixture', 'fixture-review']) && !select.disabled
      })
      // Keep this geometry probe single-line in the fixed-width inbox. Clearing a
      // wrapped draft legitimately reduces its textarea height after submission.
      await probe.locator('#agent-root').fill('Keep the composer mounted.')
      await probe.locator('#agent-root').focus()
      await probe.evaluate(() => {
        const input = document.querySelector('#agent-root'), footer = input.closest('.composer-footer'), form = input.closest('form')
        const bounds = element => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }
        const sample = () => ({ connected: input.isConnected, same: document.querySelector('#agent-root') === input,
          focused: document.activeElement === input, value: input.value, readonly: input.readOnly, disabled: input.disabled,
          warnings: [...document.querySelectorAll('.agent-channel > .banner')].map(element => element.textContent),
          input: bounds(input), form: bounds(form), footer: bounds(footer),
          rootStop: Boolean(document.querySelector('.agent-channel .stop')), rootTasks: Boolean(document.querySelector('.agent-channel .pinned-work')) })
        const samples = [], record = () => samples.push(sample())
        const observer = new MutationObserver(record)
        observer.observe(document.querySelector('.agent-channel'), { childList: true, subtree: true })
        let frame
        const tick = () => { record(); frame = requestAnimationFrame(tick) }; tick()
        window.rootContinuity = { sample, stop: () => { observer.disconnect(); cancelAnimationFrame(frame); return samples } }
      })
      await snapshot('before')
      rootHandoffGate = { auth: new Promise(resolve => { releaseAuth = resolve }), settings: new Promise(resolve => { releaseSettings = resolve }), model: new Promise(resolve => { releaseModel = resolve }) }
      await probe.keyboard.press('Enter')
      await waitForGate('authEntered')
      const accepted = references.at(-1).id
      event(accepted, 'subagent.start', { subagent_id: 'handoff-worker', goal: 'Fictional offscreen work', model: 'fixture-review' })
      await snapshot('controller-delayed')
      releaseAuth()
      await waitForGate('settingsEntered')
      await snapshot('settings-delayed')
      releaseSettings()
      await waitForGate('modelEntered')
      await snapshot('model-delayed')
      releaseModel()
      await probe.waitForFunction(() => !document.querySelector('#agent-root')?.readOnly && document.querySelector('.agent-channel select[aria-label="Model"]')?.value === JSON.stringify(['fixture', 'fixture-review']))
      await snapshot('settled')
      await probe.locator('#agent-root').fill('A separate next draft.')
      await snapshot('next-draft')
      report.samples = await probe.evaluate(() => window.rootContinuity.stop())
      report.promptCount = calls.filter(call => call.method === 'prompt.submit').length
      report.errors = [...errors]
      assert.deepEqual(errors, [])
      assert.ok(report.samples.length > 4)
      assert.ok(report.samples.every(sample => sample.connected && sample.same), 'Root composer element dropped out during accepted handoff')
      assert.ok(report.samples.every(sample => sample.focused), 'Root composer focus dropped out during accepted handoff')
      assert.ok(report.samples.every(sample => !sample.warnings.length), 'Normal accepted-send handoff flashed a warning banner')
      for (const stage of ['controller-delayed', 'settings-delayed', 'model-delayed', 'settled', 'next-draft']) {
        const current = report.stages[stage]
        for (const part of ['input', 'form', 'footer']) for (const axis of ['x', 'y', 'width', 'height']) {
          assert.ok(Math.abs(current[part][axis] - report.stages.before[part][axis]) < 1, `${stage} ${part}.${axis} moved`)
        }
        assert.equal(current.rootStop || current.rootTasks, false, 'Accepted thread foreground work leaked into the next root')
      }
      assert.equal(report.stages.settled.value, '', 'Accepted ask must not replay into the next draft')
      assert.equal(report.stages['next-draft'].value, 'A separate next draft.')
      assert.equal(rows.get(accepted).messages.length, 1)
    } finally {
      releaseAuth?.(); releaseSettings?.(); releaseModel?.()
      await writeFile(resolve(output, 'root-handoff.json'), JSON.stringify(report, null, 2))
      rootHandoffGate = undefined
      await context.close()
    }
  }
  async function checkAutoThread() {
    const report = { browser: browser.version(), data: 'Actual Vue App; fictional fail-closed HTTP/WebSocket fixtures; Chromium emulation, not physical iOS.', checks: [], captures: [] }
    for (const mobile of [true, false]) {
      const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 }, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce' })
      context.setDefaultTimeout(5000)
      await fixture(context)
      const page = await context.newPage()
      page.on('pageerror', error => errors.push(error.message))
      let releaseAuth, releaseMapping
      try {
        await page.goto(`${origin}/?view=agent`)
        const ask = `${mobile ? 'Mobile' : 'Desktop'} accepted ask opens without a reply`
        await page.locator('#agent-root').fill(ask)
        rootHandoffGate = { auth: new Promise(resolve => { releaseAuth = resolve }), settings: Promise.resolve(), model: Promise.resolve(), mapping: new Promise(resolve => { releaseMapping = resolve }) }
        const before = calls.filter(call => call.method === 'prompt.submit').length
        await page.locator('.agent-channel').getByRole('button', { name: 'Send', exact: true }).click()
        for (let attempt = 0; !rootHandoffGate.mappingEntered && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 50))
        assert.ok(rootHandoffGate.mappingEntered, 'Mapping remains gated while the viewport changes')
        if (mobile) {
          await page.setViewportSize({ width: 390, height: 580 })
          await page.setViewportSize({ width: 390, height: 844 })
        }
        releaseMapping()
        for (let attempt = 0; !rootHandoffGate.authEntered && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 50))
        assert.ok(rootHandoffGate.authEntered, 'Next root remains gated during thread navigation')
        const id = references.at(-1).id
        assert.equal(calls.filter(call => call.method === 'prompt.submit').length, before + 1)
        assert.equal(rows.get(id).messages.length, 1, 'No answer is needed to open the thread')
        if (mobile) {
          // No request-row click: Send must perform the normal thread navigation.
          await page.getByRole('button', { name: 'Back to Agent', exact: true }).waitFor()
          await page.locator('.agent-thread .message.user').filter({ hasText: ask }).waitFor()
          assert.equal(new URL(page.url()).searchParams.get('thread'), id)
          assert.equal(await page.locator('#agent-root').isVisible(), false)
          event(id, 'message.start'); event(id, 'message.delta', { text: 'Live exact-thread progress' })
          await page.locator('.agent-thread .message.assistant').filter({ hasText: 'Live exact-thread progress' }).waitFor()
          const path = resolve(output, 'mobile-auto-thread.png')
          await page.screenshot({ path }); report.captures.push(path)
          await page.getByRole('button', { name: 'Back to Agent', exact: true }).click()
          await page.locator('#agent-root').waitFor({ state: 'visible' })
          assert.equal(new URL(page.url()).searchParams.has('thread'), false)
          report.checks.push('Mobile Send opens the exact accepted/mapped live thread before next-root setup or any answer; Back returns to Agent')
        } else {
          assert.equal(new URL(page.url()).searchParams.has('thread'), false)
          assert.equal(await page.locator('.agent-thread').count(), 0)
          assert.equal(await page.locator('#agent-root').isVisible(), true)
          report.checks.push('Desktop Send retains inbox and no selected thread')
        }
        releaseAuth()
        await page.waitForFunction(() => !document.querySelector('#agent-root')?.readOnly)
        assert.equal(await page.locator('.agent-thread').count(), 0, 'Next-root settlement must not reopen a thread after Back')
        await page.locator('#agent-root').fill('Independent next draft')
        assert.equal(await page.locator('#agent-root').inputValue(), 'Independent next draft')
        assert.equal(calls.filter(call => call.method === 'prompt.submit').length, before + 1, 'No prompt was retried')
      } finally { releaseMapping?.(); releaseAuth?.(); rootHandoffGate = undefined; await context.close() }
    }
    report.errors = [...errors]
    assert.deepEqual(errors, [])
    await writeFile(resolve(output, 'auto-thread.json'), JSON.stringify(report, null, 2))
    console.log(`Auto-thread passed: ${resolve(output, 'auto-thread.json')}`)
  }
  async function navigate(page, destination) { await page.locator('.workspace-switcher:visible').first().selectOption(destination) }
  if (!process.env.AGORA_AUTO_THREAD_ONLY && !process.env.AGORA_ROOT_HANDOFF_ONLY && !process.env.AGORA_PDF_UPLOADS_ONLY && !process.env.AGORA_STEADY_READING_ONLY) {
    const { checkAgentSearch } = await import('./agent-search-evidence.mjs')
    await checkAgentSearch({ browser, fixture, origin, output, errors, calls, rows, references })
  }
  if (process.env.AGORA_STEADY_READING_ONLY === '1') {
    const { checkSteadyReading } = await import('./steady-reading-evidence.mjs')
    await checkSteadyReading({ browser, fixture, origin, output, errors, calls, rows, event, finish })
  } else if (process.env.AGORA_PDF_UPLOADS_ONLY === '1') {
    const { checkPdfUploads } = await import('./pdf-upload-evidence.mjs')
    await checkPdfUploads({ browser, fixture, origin, output, errors, calls, rows, finish })
  } else if (process.env.AGORA_AUTO_THREAD_ONLY === '1') {
    await checkAutoThread()
  } else if (process.env.AGORA_POST_ONLY === '1') {
    const { checkAgentDays } = await import('./agent-days-evidence.mjs')
    await checkAgentDays({ browser, fixture, origin, output, errors, now })
    const { checkPostProjects } = await import('./post-shell-evidence.mjs')
    await checkPostProjects({ browser, fixture, origin, output, errors, calls, rows, references, event, finish })
  } else if (process.env.AGORA_ROOT_HANDOFF_ONLY === '1') {
    await checkRootHandoff()
    console.log(`Root handoff passed: ${resolve(output, 'root-handoff.json')}`)
  } else {
  const { checkAgentDays } = await import('./agent-days-evidence.mjs')
  await checkAgentDays({ browser, fixture, origin, output, errors, now })
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: 'dark', reducedMotion: 'reduce' })
  await fixture(desktop)
  const page = await desktop.newPage(); page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${origin}/`)
  await page.locator('#agent-root').waitFor({ state: 'visible' })
  assert.equal(await page.locator('.agent-ask').count(), 3, 'Fresh authenticated launch defaults to Agent')
  await page.getByRole('button', { name: 'Usage', exact: true }).click()
  assert.equal(await page.getByRole('checkbox', { name: 'Agent view', exact: true }).count(), 0, 'Usage does not expose the retired Agent opt-in checkbox')
  await page.getByRole('button', { name: 'Close usage', exact: true }).click()
  assert.equal(await page.getByRole('heading', { name: 'Experimental', exact: true }).count(), 0, 'Removed Experimental section stays absent')
  const legacy = await browser.newContext({ storageState: { cookies: [], origins: [{ origin, localStorage: [{ name: `agora.agent-view:${scope}`, value: 'false' }, { name: `agora.last-chat:${JSON.stringify(['https://fixture.invalid/hermes', 'work', principal])}`, value: JSON.stringify({ id: 'classic', profile: 'work' }) }] }] } })
  await fixture(legacy)
  const legacyPage = await legacy.newPage(); legacyPage.on('pageerror', error => errors.push(error.message))
  const installManifest = await (await legacy.request.get(`${origin}/manifest.webmanifest`)).json()
  assert.equal(new URL(installManifest.start_url, `${origin}/manifest.webmanifest`).searchParams.get('view'), 'agent')
  const resumedBeforeLaunch = calls.filter(call => call.method === 'session.resume' && call.params.session_id === 'classic').length
  await legacyPage.goto(new URL(installManifest.start_url, `${origin}/manifest.webmanifest`).href)
  await legacyPage.locator('#agent-root').waitFor({ state: 'visible' })
  assert.equal(await legacyPage.locator('.agent-ask').count(), 3, 'Legacy false display preference cannot disable Agent')
  assert.equal(calls.filter(call => call.method === 'session.resume' && call.params.session_id === 'classic').length, resumedBeforeLaunch, 'PWA launch does not restore the remembered classic chat behind Agent')
  assert.equal(new URL(legacyPage.url()).searchParams.has('session'), false)
  await legacyPage.goto(`${origin}/?view=chat`)
  await legacyPage.locator('#prompt').waitFor({ state: 'visible' })
  assert.equal(await legacyPage.locator('#agent-root').isVisible(), false, 'Explicit Chat URL overrides the Agent default')
  await legacyPage.goto(`${origin}/?view=agent&thread=linux`)
  await legacyPage.locator('#agent-reply').waitFor({ state: 'visible' })
  await legacyPage.locator('.agent-thread').getByText('Three worth revisiting:', { exact: false }).waitFor()
  await legacy.close()
  await page.goto(`${origin}/?view=agent&thread=backup`)
  await page.locator('#agent-reply').waitFor({ state: 'visible' })
  assert.equal(await page.locator('.agent-thread .message.user').count(), 1, 'Recovered ordinary prompt with null display_kind appears once')
  assert.equal(await page.locator('.agent-thread .message.user .message-time').count(), 1, 'The surviving prompt retains its authoritative timestamp')
  await capture(page, 'desktop-recovered-single-prompt')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await page.locator('#agent-reply').waitFor({ state: 'visible' })
  assert.equal(await page.locator('.agent-thread .message.user').count(), 1, 'Recovered prompt appears once in the mobile thread')
  assert.equal(await page.locator('.agent-thread .message.user .message-time').count(), 1, 'Mobile reload preserves the authoritative user timestamp')
  await capture(page, 'mobile-recovered-single-prompt')
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(`${origin}/?session=classic`)
  await page.getByText('The checklist is ready for review.', { exact: false }).waitFor()
  assert.ok(!(await page.locator('main > .chat-surface .transcript').textContent()).includes('FICTIONAL_RECALL_SENTINEL'), 'Saved memory context stays out of the chat')
  assert.equal(await page.locator('#prompt').getAttribute('rows'), '1')
  await page.locator('#prompt').fill(Array.from({ length: 20 }, (_, index) => `Classic line ${index + 1}`).join('\n'))
  await page.waitForFunction(() => { const input = document.querySelector('#prompt'); return input.getBoundingClientRect().height > 100 && input.getBoundingClientRect().height <= 240 })
  await page.locator('#prompt').fill('')
  await page.waitForFunction(() => document.querySelector('#prompt').getBoundingClientRect().height < 40)
  await page.locator('#prompt').fill('Classic draft stays here')
  assert.equal(await page.locator('.workspace-switcher:visible option[value="agent"]').count(), 1)
  const classicLog = page.locator('main > .chat-surface .turn-activity')
  assert.equal(await page.locator('.sidebar input[type=search]').count(), 0)
  assert.deepEqual(await page.locator('.session-list .session-group-heading').allTextContents(), ['Pinned', 'Recents'])
  await page.getByRole('button', { name: 'Search projects', exact: true }).click()
  await page.getByRole('combobox', { name: 'Find a project' }).waitFor()
  assert.equal(await page.getByRole('combobox', { name: 'Find a project' }).evaluate(input => input === document.activeElement), true)
  assert.equal(await page.getByRole('dialog').getByRole('option', { name: /Linux nostalgia/ }).count(), 0, 'Confirmed Agent members stay out of the ordinary chat switcher')
  await capture(page, 'desktop-search-dialog')
  await page.getByRole('button', { name: 'Close project switcher', exact: true }).click()
  assert.equal(await page.locator('#prompt').inputValue(), 'Classic draft stays here')
  assert.equal(await classicLog.count(), 1)
  assert.equal(await classicLog.evaluate(log => log.open), false)
  assert.equal(await classicLog.locator(':scope > summary').innerText(), 'Activity · 3 tool calls')
  assert.equal(await classicLog.locator('.activity-entry').count(), 6)
  assert.deepEqual(await classicLog.locator('.activity-entry > summary > span:first-child').allTextContents(), ['Reasoning', 'read_file', 'Reasoning', 'terminal', 'Reasoning', 'terminal'])
  assert.equal(await page.locator('.thinking-trace, .tool-group:not(.task-result)').count(), 0)
  const chromeFootprint = await classicLog.evaluate(log => ({ disclosures: 1, collapsedHeight: log.getBoundingClientRect().height, marginTop: getComputedStyle(log).marginTop }))
  await capture(page, 'desktop-classic-completed-collapsed')
  await classicLog.locator(':scope > summary').click()
  await classicLog.locator('.activity-entry > summary').first().click()
  await capture(page, 'desktop-classic-completed-expanded')
  await classicLog.locator(':scope > summary').click()
  const authorLayout = await page.locator('main > .chat-surface .message.assistant').evaluateAll(turns => turns.map(turn => ({ separate: turn.classList.contains('separate-author'), float: getComputedStyle(turn.querySelector('.message-author')).float })))
  assert.deepEqual(authorLayout, [{ separate: false, float: 'left' }, { separate: false, float: 'left' }])
  await page.locator('#prompt').fill('Recheck the fictional release')
  await page.locator('main > .chat-surface .send').click()
  const liveUserTime = page.locator('main > .chat-surface .message.user').filter({ hasText: 'Recheck the fictional release' }).locator('.message-time')
  await liveUserTime.waitFor()
  assert.match(await liveUserTime.textContent(), /^\d{2}:\d{2}$/, 'New user messages have a timestamp without refreshing')
  event('classic', 'message.start')
  await page.waitForFunction(() => document.querySelectorAll('main > .chat-surface .message.assistant').length === 3)
  const assistantTime = page.locator('main > .chat-surface .message.assistant').last().locator('.message-time')
  assert.equal(await assistantTime.count(), 0, 'A responding assistant has no timestamp yet')
  const authorIndicator = page.locator('main > .chat-surface .message.assistant').last().locator('.message-author .message-activity')
  await authorIndicator.waitFor()
  assert.equal(await page.locator('main > .chat-surface .message.assistant').last().locator('.turn-activity').count(), 0, 'An empty responding phase is just Hermes and its indicator')
  const indicatorGeometry = await authorIndicator.evaluate(indicator => {
    const range = document.createRange(); range.selectNode(indicator.previousSibling)
    const name = range.getBoundingClientRect(), icon = indicator.getBoundingClientRect()
    return { gap: icon.left - name.right, centerDifference: Math.abs(icon.top + icon.height / 2 - name.top - name.height / 2) }
  })
  assert.ok(indicatorGeometry.gap >= 6 && indicatorGeometry.centerDifference < 5, 'The indicator sits beside the Hermes name')
  await capture(page, 'desktop-classic-responding')
  const savedUserTime = new Date(fixtureTimestamp('classic', rows.get('classic').messages.at(-1).id) * 1000).toISOString()
  await page.waitForFunction(expected => [...document.querySelectorAll('main > .chat-surface .message.user .message-time')].at(-1)?.getAttribute('datetime') === expected, savedUserTime)
  const firstHeader = await page.locator('main > .chat-surface .message.assistant .message-author').last().elementHandle()
  event('classic', 'status.update', { text: 'Preparing the first step' })
  await page.waitForFunction(() => document.querySelector('.message-activity')?.getAttribute('title') === 'Preparing the first step')
  assert.equal(await firstHeader.evaluate(header => header.isConnected), true, 'Hermes stays mounted through the first thinking status')
  assert.equal(await assistantTime.count(), 0, 'Status updates do not reveal a timestamp')
  event('classic', 'message.delta', { text: 'Checking the next step.\n\n<memory-' })
  await page.getByText('Checking the next step.', { exact: true }).waitFor()
  assert.ok(!(await page.locator('main > .chat-surface .transcript').textContent()).includes('<memory-'), 'Partial memory fences never flash in the chat')
  event('classic', 'message.delta', { text: `${recallContext.slice('<memory-'.length)}\n\nVisible progress after recall.` })
  await page.getByText('Visible progress after recall.', { exact: true }).waitFor()
  assert.ok(!(await page.locator('main > .chat-surface .transcript').textContent()).includes('FICTIONAL_RECALL_SENTINEL'), 'Streamed memory context stays out of the chat')
  event('classic', 'reasoning.delta', { text: 'Compare the current notes with the checked version.' })
  event('classic', 'message.interim', { text: 'The notes are unchanged. Re-running the checks.' })
  event('classic', 'tool.start', { tool_id: 'recheck-read', name: 'read_file', context: 'release-notes.md', args: { path: 'release-notes.md' } })
  const liveLog = page.locator('main > .chat-surface .turn-activity').last()
  await liveLog.locator(':scope > summary').filter({ hasText: 'Running read_file' }).waitFor()
  assert.equal(await assistantTime.count(), 0, 'Interim replies and tool activity keep the timestamp hidden')
  await liveLog.locator(':scope > summary').click()
  event('classic', 'tool.complete', { tool_id: 'recheck-read', name: 'read_file', result: 'Unchanged release notes.', duration_s: 0.2, summary: 'Read notes' })
  event('classic', 'reasoning.delta', { text: 'Re-run the same suite to verify the result is repeatable.' })
  event('classic', 'tool.start', { tool_id: 'recheck-tests', name: 'terminal', context: 'npm test — release checks', args: { command: 'npm test' } })
  await liveLog.locator(':scope > summary').filter({ hasText: 'Running terminal · npm test — release checks' }).waitFor()
  assert.equal(await liveLog.evaluate(log => log.open), true)
  assert.equal(await page.locator('.turn-activity [role=status]').count(), 1, 'Historical logs never become live')
  await liveLog.locator('.activity-entry > summary').last().click()
  await capture(page, 'desktop-classic-active-operation')
  event('classic', 'tool.complete', { tool_id: 'recheck-tests', name: 'terminal', result: '24 tests passed.', duration_s: 1.4, summary: 'Checks passed' })
  const taskGoal = 'Compare the release notes with every changed file and preserve the original result text for the final review.'
  event('classic', 'subagent.start', { subagent_id: 'ui-review', goal: taskGoal, model: 'fixture-review' })
  event('classic', 'subagent.start', { subagent_id: 'ui-tests', goal: 'Run the focused checks', parent_id: 'ui-review', model: 'fixture-checks' })
  const taskStrip = page.locator('.pinned-tasks .background-tasks')
  await taskStrip.waitFor()
  const taskGroup = taskStrip.locator(':scope > details')
  assert.equal(await taskGroup.evaluate(node => node.open), false, 'Live subagents begin as one collapsed disclosure')
  assert.ok((await taskStrip.boundingBox()).height <= 36, 'Two live subagents occupy a single compact desktop line')
  await capture(page, 'desktop-subagents-collapsed')
  await taskGroup.locator(':scope > summary').focus()
  await taskGroup.locator(':scope > summary').press('Enter')
  const taskRow = taskStrip.locator('li').filter({ hasText: taskGoal })
  await taskRow.locator(':scope > details > summary').click()
  event('classic', 'subagent.progress', { subagent_id: 'ui-review', tool_count: 7, tool_name: 'read_file' })
  await taskRow.getByText('7 tool calls', { exact: true }).waitFor()
  assert.equal(await taskGroup.evaluate(node => node.open), true, 'An explicit open choice survives progress updates')
  await capture(page, 'desktop-subagents-expanded')
  await taskGroup.locator(':scope > summary').click()
  event('classic', 'subagent.complete', { subagent_id: 'ui-tests', status: 'failed', summary: 'Fictional check failure. No files were written.' })
  await page.locator('.transcript .background-tasks > details > summary').filter({ hasText: /failed/i }).waitFor()
  event('classic', 'subagent.complete', { subagent_id: 'ui-review', status: 'completed', summary: 'The exact review result is retained.\nNo release settings changed.' })
  await taskStrip.waitFor({ state: 'detached' })
  await capture(page, 'desktop-subagents-finished')
  const classic = rows.get('classic')
  classic.messages.push(
    { role: 'assistant', content: 'The notes are unchanged. Re-running the checks.', reasoning: 'Compare the current notes with the checked version.' },
    { role: 'tool', name: 'read_file', content: 'Unchanged release notes.' },
    { role: 'assistant', content: '', reasoning: 'Re-run the same suite to verify the result is repeatable.' },
    { role: 'tool', name: 'terminal', content: '24 tests passed.' },
    { role: 'assistant', content: 'The recheck passed. Nothing changed.' },
  )
  classic.messages = classic.messages.map((row, index) => ({ ...row, id: index + 1 })); classic.running = false
  event('classic', 'message.complete', { text: 'The recheck passed. Nothing changed.' })
  await page.getByText('The recheck passed. Nothing changed.', { exact: true }).waitFor()
  await assistantTime.waitFor()
  assert.equal(await authorIndicator.count(), 0, 'Completion replaces the author indicator with the saved timestamp')
  assert.match(await assistantTime.textContent(), /^\d{2}:\d{2}$/)
  assert.equal(await page.locator('.turn-activity').last().evaluate(log => log.open), true, 'Open choice survives completion/history reconciliation')
  await page.locator('.turn-activity').last().locator(':scope > summary').click()
  await page.locator('#prompt').fill('Classic draft stays here')
  await navigate(page, 'agent')
  await page.locator('#agent-root').waitFor({ state: 'visible' })
  await page.locator('.agent-question').filter({ hasText: 'Which old Linux' }).waitFor()
  await page.locator('[data-agent-id=linux]').getByRole('button', { name: /^Open thread:/ }).click()
  await page.locator('#agent-reply').waitFor()
  await page.locator('.agent-thread').getByText('Three worth revisiting:', { exact: false }).waitFor()
  await page.locator('[data-agent-id=backup]').getByText('Running', { exact: true }).waitFor()
  assert.equal(await page.locator('.agent-thread select[aria-label="Model"], .agent-thread select[aria-label="Reasoning effort"]').count(), 0)
  assert.equal(await page.locator('.agent-channel select[aria-label="Model"], .agent-channel select[aria-label="Reasoning effort"]').count(), 2)
  assert.deepEqual(await page.locator('.agent-thread .message-author').allTextContents(), ['Fictional operator', 'Hermes'])
  const threadGeometry = await page.locator('.agent-thread').evaluate(thread => {
    const composer = thread.querySelector('.composer').getBoundingClientRect(), last = [...thread.querySelectorAll('.message')].at(-1).getBoundingClientRect()
    return { composerHeight: composer.height, messageGap: composer.top - last.bottom }
  })
  assert.ok(threadGeometry.composerHeight <= 64 && threadGeometry.messageGap >= 0, JSON.stringify(threadGeometry))
  assert.ok(await page.locator('.agent-thread .composer-footer').evaluate(footer => Math.abs(footer.getBoundingClientRect().bottom - innerHeight) < 1), 'Post keeps the reply composer at the bottom')
  assert.equal(await page.locator('.agent-preview').count(), 0)
  assert.equal(await page.locator('.agent-feed').getByText('Three worth revisiting:', { exact: false }).count(), 0)
  assert.equal(await page.locator('[data-agent-id=linux] .agent-ask-actions button').innerText(), '1 reply')
  assert.equal(await page.locator('[data-agent-id=dinner] .agent-ask-actions button').innerText(), 'Replies')
  assert.match(await page.locator('[data-agent-id=linux] time').innerText(), /^\d{2}:\d{2}$/)
  await capture(page, 'desktop-agent-split')
  const backupActions = page.locator('[data-agent-id=backup] .agent-ask-actions')
  const beforeOpening = { text: await backupActions.innerText(), box: await backupActions.boundingBox(), header: await page.locator('.agent-thread-header h2').boundingBox() }
  let releaseHistory, historyEntered
  const enteredHistory = new Promise(resolve => { historyEntered = resolve })
  historyGate = { id: 'backup', entered: historyEntered, released: new Promise(resolve => { releaseHistory = resolve }) }
  await page.locator('[data-agent-id=backup]').getByRole('button', { name: /^Open thread:/ }).click()
  await enteredHistory
  await page.locator('.agent-thread-loading').waitFor()
  assert.equal(await backupActions.innerText(), beforeOpening.text, 'Opening does not replace known feed metadata with Unknown')
  assert.deepEqual(await backupActions.boundingBox(), beforeOpening.box, 'The reply/status row does not move while loading')
  assert.deepEqual(await page.locator('.agent-thread-header h2').boundingBox(), beforeOpening.header, 'Header controls keep their space while loading')
  assert.equal(await page.locator('.agent-thread .empty-conversation, .agent-thread textarea').count(), 0, 'No empty-chat greeting or premature composer')
  await capture(page, 'desktop-agent-opening')
  releaseHistory(); historyGate = undefined
  await page.locator('#agent-reply').waitFor()
  await page.locator('.agent-thread').getByText('Reading the backup log and comparing transfer times for the photos folder…', { exact: true }).waitFor()
  assert.equal(await backupActions.innerText(), beforeOpening.text)
  assert.deepEqual(await backupActions.boundingBox(), beforeOpening.box, 'The reply/status row stays put after loading')
  assert.deepEqual(await page.locator('.agent-thread-header h2').boundingBox(), beforeOpening.header)
  await page.locator('[data-agent-id=dinner]').getByRole('button', { name: /^Open thread:/ }).click()
  await page.locator('.agent-thread .older-button').waitFor()
  assert.match(await page.locator('[data-agent-id=dinner] .agent-question').innerText(), /What can I make with chickpeas/)
  assert.equal(await page.locator('[data-agent-id=dinner] .agent-ask-actions button').innerText(), 'Replies', 'A truncated controller cannot turn its tail into a total')
  await page.locator('.agent-thread .older-button').click()
  await page.locator('[data-agent-id=dinner] .agent-ask-actions button').filter({ hasText: '61 replies' }).waitFor()
  assert.match(await page.locator('[data-agent-id=dinner] .agent-question').innerText(), /What can I make with chickpeas/)
  await page.locator('[data-agent-id=linux]').getByRole('button', { name: /^Open thread:/ }).click()
  await page.locator('.agent-thread').getByText('Three worth revisiting:', { exact: false }).waitFor()
  await page.locator('#agent-reply').fill('Independent Linux reply draft')
  await page.locator('#agent-root').fill('First independent task')
  await page.locator('.agent-channel .send').click()
  await page.waitForFunction(() => document.querySelectorAll('.agent-ask').length === 4)
  await page.locator('#agent-root').fill('Second independent task')
  await page.locator('.agent-channel .send').click()
  await page.waitForFunction(() => document.querySelectorAll('.agent-ask').length === 5)
  assert.equal(await page.locator('#agent-reply').inputValue(), 'Independent Linux reply draft')
  const launched = calls.filter(call => call.method === 'prompt.submit' && call.params.session_id !== 'runtime-classic')
  assert.equal(launched.length, 2); assert.notEqual(launched[0].params.session_id, launched[1].params.session_id)
  assert.ok(calls.filter(call => call.method === 'session.create').every(call => call.params.close_on_disconnect === false && call.params.source === 'desktop' && call.params.idempotency_key))
  const second = launched[1].params.session_id.replace('runtime-', '')
  const inputRequest = { jsonrpc: '2.0', id: 'second-input', method: 'sudo', params: { session_id: `runtime-${second}`, command: 'sudo fixture [REDACTED]' } }
  pending.set(inputRequest.id, inputRequest); owners.get(second).send(JSON.stringify(inputRequest))
  await page.locator(`[data-agent-id=${second}]`).getByText('Waiting for input', { exact: true }).waitFor()
  assert.equal(await page.locator('.agent-thread .request-card').count(), 0)
  await page.locator(`[data-agent-id=${second}]`).getByRole('button', { name: /^Open thread:/ }).click()
  const card = page.getByRole('region', { name: 'Sudo password request' })
  await card.locator('input[type=password]').fill('  fictional Agent input  ')
  await card.getByRole('button', { name: 'Submit', exact: true }).click()
  await card.waitFor({ state: 'detached' })
  assert.deepEqual(calls.filter(call => call.method === 'request.answer').at(-1).params, { id: 'second-input', profile: 'work', result: { value: '  fictional Agent input  ' } })
  await page.locator('[data-agent-id=linux]').getByRole('button', { name: /^Open thread:/ }).click()
  assert.equal(await page.locator('#agent-reply').inputValue(), 'Independent Linux reply draft')
  const first = launched[0].params.session_id.replace('runtime-', '')
  finish(first, 'The first task finished while the second kept working.')
  await page.locator(`[data-agent-id=${first}] .agent-ask-actions button`).filter({ hasText: '1 reply' }).waitFor()
  assert.equal(await page.locator('.agent-feed').getByText('The first task finished while the second kept working.', { exact: true }).count(), 0)
  await page.locator(`[data-agent-id=${first}] .unread-reply`).waitFor()
  assert.equal(await page.locator(`[data-agent-id=${first}] .agent-ask-actions button`).evaluate(button => getComputedStyle(button).fontWeight), '700')
  await capture(page, 'desktop-agent-unread-replies')
  await page.locator(`[data-agent-id=${first}]`).getByRole('button', { name: /^Open thread:/ }).click()
  await page.locator('.agent-thread .unread-divider').waitFor()
  assert.equal(await page.locator('.agent-thread .unread-divider').innerText(), 'New')
  await page.locator(`[data-agent-id=${first}] .unread-reply`).waitFor({ state: 'detached' })
  await capture(page, 'desktop-agent-new-divider')
  await page.locator('[data-agent-id=linux]').getByRole('button', { name: /^Open thread:/ }).click()
  await page.locator('#agent-reply').waitFor()
  assert.equal(await page.locator('#agent-reply').inputValue(), 'Independent Linux reply draft')
  await page.locator('.agent-thread .send').click()
  await page.waitForFunction(() => !document.querySelector('#agent-reply').value)
  assert.equal(calls.filter(call => call.method === 'prompt.submit').at(-1).params.session_id, 'runtime-linux')
  await page.locator('.agent-thread .stop').click()
  assert.equal(calls.filter(call => call.method === 'session.interrupt').at(-1).params.session_id, 'runtime-linux')
  await navigate(page, 'chat')
  await page.locator('#prompt').waitFor({ state: 'visible' })
  assert.equal(await page.locator('#prompt').inputValue(), 'Classic draft stays here')
  assert.equal(await page.locator('.workspace-switcher:visible option[value="agent"]').count(), 1)
  assert.equal(await page.getByRole('navigation', { name: 'Session history', exact: true }).getByRole('button', { name: 'First independent task', exact: true }).count(), 0, 'Agent members stay hidden in ordinary history even while Chat is active')
  assert.equal(rows.get(launched[1].params.session_id.replace('runtime-', '')).running, true)
  await navigate(page, 'agent')
  await page.locator('#agent-root').waitFor({ state: 'visible' }); assert.equal(await page.locator('.agent-ask').count(), 5)
  await page.reload(); await page.locator('#agent-root').waitFor({ state: 'visible' }); assert.equal(await page.locator('.agent-ask').count(), 5)
  rejectMapping = true
  await page.locator('#agent-root').fill('Keep the chat when metadata fails')
  await page.locator('.agent-channel .send').click()
  await page.getByText('Fictional metadata outage. The chat is safe in classic history.', { exact: true }).waitFor()
  const beforeRetry = calls.filter(call => call.method === 'prompt.submit').length
  rejectMapping = false; await page.getByRole('button', { name: 'Recover Agent reference', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('.agent-ask').length === 6)
  assert.equal(calls.filter(call => call.method === 'prompt.submit').length, beforeRetry)
  rejectPrompt = true
  const rejectedDraft = '  Keep the rejected draft exactly  '
  await page.locator('#agent-root').fill(rejectedDraft)
  await page.locator('.agent-channel .send').click()
  await page.getByRole('button', { name: 'Keep editing draft', exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Recover Agent reference', exact: true }).count(), 0)
  assert.equal(await page.locator('#agent-root').inputValue(), rejectedDraft)
  assert.equal(await page.locator('.agent-ask').count(), 6)
  const rejectedCount = calls.filter(call => call.method === 'prompt.submit').length
  const createdBeforeEditing = calls.filter(call => call.method === 'session.create').length
  await page.getByRole('button', { name: 'Keep editing draft', exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('#agent-root').readOnly)
  assert.equal(await page.locator('#agent-root').inputValue(), rejectedDraft)
  assert.equal(calls.filter(call => call.method === 'prompt.submit').length, rejectedCount)
  assert.equal(calls.filter(call => call.method === 'session.create').length, createdBeforeEditing)
  await page.locator('.agent-channel .send').click()
  await page.waitForFunction(() => document.querySelectorAll('.agent-ask').length === 7)
  ambiguous = true
  await page.locator('#agent-root').fill('A deliberately ambiguous submission')
  await page.locator('.agent-channel .send').click()
  await page.getByText('Prompt outcome is unknown. Open the chat and check before sending again.', { exact: true }).waitFor()
  const unknownCount = calls.filter(call => call.method === 'prompt.submit').length
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.equal(calls.filter(call => call.method === 'prompt.submit').length, unknownCount)
  await page.getByRole('button', { name: 'Recover Agent reference', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('.agent-ask').length === 8)
  assert.equal(calls.filter(call => call.method === 'prompt.submit').length, unknownCount)
  assert.equal(await page.getByRole('navigation', { name: 'Session history', exact: true }).getByRole('button', { name: 'First independent task', exact: true }).count(), 0, 'Agent-created chats stay out of ordinary sidebar groups')
  await page.locator(`[data-agent-id=${first}]`).getByRole('button', { name: /^Open thread:/ }).click()
  await shellAction(page, 'Thread actions', 'Open chat')
  await page.locator('#prompt').waitFor({ state: 'visible' })
  assert.equal(new URL(page.url()).searchParams.get('session'), first)
  assert.equal(await page.locator('.agent-thread').isVisible(), false)
  await page.getByRole('navigation', { name: 'Session history', exact: true }).getByRole('button', { name: 'Main', exact: true }).click()
  await page.getByText('An ordinary existing classic chat.', { exact: true }).waitFor()
  assert.equal(new URL(page.url()).searchParams.get('session'), 'main')
  const light = await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: 'light', reducedMotion: 'reduce' })
  await fixture(light)
  const lightPage = await light.newPage(); lightPage.on('pageerror', error => errors.push(error.message))
  await lightPage.goto(`${origin}/?session=classic`)
  await lightPage.locator('.turn-activity').first().waitFor()
  await capture(lightPage, 'desktop-light-classic-completed-collapsed')
  await navigate(lightPage, 'agent')
  await lightPage.locator('#agent-root').waitFor({ state: 'visible' })
  await navigate(lightPage, 'chat')
  await lightPage.getByRole('navigation', { name: 'Session history', exact: true }).getByRole('button', { name: 'Main', exact: true }).click()
  assert.deepEqual(await lightPage.locator('.session-list .session-group-heading').allTextContents(), ['Pinned', 'Recents'])
  assert.equal(await lightPage.getByRole('navigation', { name: 'Session history', exact: true }).getByRole('button', { name: 'First independent task', exact: true }).count(), 0)
  await capture(lightPage, 'desktop-light-sidebar')
  await lightPage.locator('.sidebar').screenshot({ path: resolve(output, 'sidebar-light.png') })
  await light.close()
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', reducedMotion: 'reduce' })
  await fixture(mobile)
  const phone = await mobile.newPage(); phone.on('pageerror', error => errors.push(error.message))
  await phone.goto(`${origin}/?session=classic`); await phone.locator('#prompt').waitFor()
  await phone.locator('.turn-activity').first().waitFor()
  await phone.locator('main > .chat-surface .transcript').evaluate(element => { element.scrollTop = 0 })
  await capture(phone, 'mobile-classic-completed-collapsed')
  await phone.getByRole('button', { name: 'Open navigation', exact: true }).click(); await phone.getByRole('button', { name: 'Agent', exact: true }).click()
  await phone.locator('#agent-root').waitFor({ state: 'visible' })
  await phone.locator('.agent-feed').evaluate(element => { element.scrollTop = 0 })
  await phone.locator('[data-agent-id=linux] .agent-ask-actions button').waitFor()
  assert.equal(await phone.locator('.agent-preview').count(), 0)
  await capture(phone, 'mobile-agent-feed')
  await phone.getByRole('button', { name: 'Open navigation', exact: true }).click(); await capture(phone, 'mobile-agent-sidebar')
  assert.equal(await phone.locator('.navigation-sheet [data-agent-id]').count(), 0)
  assert.equal(await phone.getByRole('navigation', { name: 'Session history', exact: true }).getByRole('button', { name: 'First independent task', exact: true }).count(), 0)
  await phone.getByRole('dialog', { name: 'Navigation' }).getByRole('button', { name: 'Search Agent threads', exact: true }).click()
  await phone.getByRole('combobox', { name: 'Search Agent threads' }).waitFor()
  await phone.getByRole('button', { name: 'Close Agent thread search', exact: true }).click()
  await phone.getByRole('button', { name: 'Open navigation', exact: true }).click()
  await phone.getByRole('button', { name: 'Close navigation', exact: true }).click()
  await phone.locator('[data-agent-id=backup]').getByRole('button', { name: /^Open thread:/ }).click()
  await phone.locator('#agent-reply').waitFor({ state: 'visible' })
  const pinnedComposer = await phone.locator('.agent-thread').evaluate(thread => {
    const footer = thread.querySelector('.composer-footer').getBoundingClientRect()
    return { footerBottom: footer.bottom, threadBottom: thread.getBoundingClientRect().bottom }
  })
  assert.ok(Math.abs(pinnedComposer.footerBottom - pinnedComposer.threadBottom) < 1, 'Mobile short-thread composer is pinned to the bottom, not placed after its messages')
  event('backup', 'subagent.start', { subagent_id: 'mobile-a', goal: 'Check the backup manifest and compare every photos-folder transfer with the archived log', model: 'fixture-review' })
  event('backup', 'subagent.start', { subagent_id: 'mobile-b', goal: 'Verify the transfer totals', model: 'fixture-checks' })
  const phoneTasks = phone.locator('.agent-thread .pinned-tasks .background-tasks')
  await phoneTasks.waitFor()
  assert.ok((await phoneTasks.boundingBox()).height <= 52, 'Multiple mobile subagents use one compact strip')
  const phoneTaskSummary = phoneTasks.locator(':scope > details > summary')
  assert.ok((await phoneTaskSummary.boundingBox()).height >= 44, 'The mobile disclosure has a full touch target')
  await capture(phone, 'mobile-subagents-collapsed')
  await phoneTaskSummary.click()
  await phoneTasks.locator('li > details > summary').first().click()
  await capture(phone, 'mobile-subagents-expanded')
  await phoneTaskSummary.click()
  await capture(phone, 'mobile-short-thread-bottom-composer')
  await phone.setViewportSize({ width: 390, height: 540 })
  await phone.waitForFunction(() => Math.abs(document.querySelector('.agent-thread .composer-footer').getBoundingClientRect().bottom - window.visualViewport.height) < 1)
  await capture(phone, 'mobile-short-thread-reduced-viewport')
  await phone.setViewportSize({ width: 390, height: 844 })
  await phone.waitForFunction(() => Math.abs(document.querySelector('.agent-thread .composer-footer').getBoundingClientRect().bottom - 844) < 1)
  await phone.getByRole('button', { name: 'Back to Agent', exact: true }).click()
  await phone.locator('[data-agent-id=linux]').getByRole('button', { name: /^Open thread:/ }).click()
  await phone.locator('#agent-reply').waitFor({ state: 'visible' })
  assert.equal(await phone.locator('#agent-root').isVisible(), false)
  const alignment = await phone.locator('.agent-thread .composer').evaluate(form => {
    const center = selector => { const rect = form.querySelector(selector).getBoundingClientRect(); return rect.y + rect.height / 2 }
    const input = center('textarea'), attachment = center('.attach-image'), send = center('.send')
    return { input, attachment, send }
  })
  assert.ok(Math.abs(alignment.input - alignment.attachment) < 2 && Math.abs(alignment.input - alignment.send) < 2, JSON.stringify(alignment))
  const compactAuthor = await phone.locator('.agent-thread .message').first().evaluate(message => {
    const author = message.querySelector('.message-author').getBoundingClientRect()
    const text = message.querySelector('.markdown p')
    const range = document.createRange(); range.selectNodeContents(text)
    const firstLine = range.getClientRects()[0]
    return { authorY: author.y, textY: firstLine.y }
  })
  assert.ok(Math.abs(compactAuthor.authorY - compactAuthor.textY) < 4, JSON.stringify(compactAuthor))
  await capture(phone, 'mobile-agent-thread')
  await phone.locator('#agent-reply').fill(Array.from({ length: 20 }, (_, index) => `Line ${index + 1}`).join('\n'))
  const replyInput = await phone.locator('#agent-reply').boundingBox()
  assert.ok(replyInput.height > 100 && replyInput.height <= 240 && replyInput.y + replyInput.height <= 844)
  await phone.locator('.agent-thread input[type=file]').setInputFiles({ name: 'fictional.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') })
  await phone.locator('.agent-thread .attachment-preview').waitFor()
  await phone.getByRole('button', { name: 'Remove fictional.png', exact: true }).click()
  await phone.locator('#agent-reply').fill('')
  finish('linux', Array.from({ length: 40 }, (_, index) => `Long thread paragraph ${index + 1}.`).join('\n\n'))
  const threadScroll = phone.locator('.agent-thread .transcript')
  await phone.locator('.agent-thread').getByText('Long thread paragraph 40.', { exact: true }).waitFor()
  await phone.locator('#agent-reply').scrollIntoViewIfNeeded()
  await threadScroll.evaluate(element => { element.scrollTop = 0; element.dispatchEvent(new Event('scroll')) })
  assert.ok(Math.abs((await phone.locator('.agent-thread .composer-footer').boundingBox()).y + (await phone.locator('.agent-thread .composer-footer').boundingBox()).height - 844) < 1, 'Scrolling long mobile history leaves the composer at the bottom')
  await phone.locator('.agent-thread .jump-latest').waitFor({ state: 'visible' })
  finish('linux', 'A later update must not pull you away from older messages.')
  await phone.locator('.agent-thread').getByText('A later update must not pull you away from older messages.', { exact: true }).waitFor()
  assert.equal(await threadScroll.evaluate(element => element.scrollTop), 0)
  await phone.locator('[data-agent-id=linux] .unread-reply').waitFor({ state: 'attached' })
  await phone.locator('.agent-thread .unread-divider').waitFor({ state: 'attached' })
  await capture(phone, 'mobile-agent-new-divider')
  await phone.locator('.agent-thread .jump-latest').click()
  await phone.waitForFunction(() => { const element = document.querySelector('.agent-thread .transcript'); return element.scrollHeight - element.scrollTop - element.clientHeight < 2 })
  await phone.locator('[data-agent-id=linux] .unread-reply').waitFor({ state: 'detached' })
  await phone.getByRole('button', { name: 'Back to Agent', exact: true }).click()
  await phone.locator('#agent-root').waitFor({ state: 'visible' })
  assert.equal(await phone.locator('.mobile-tabs, .more-sheet').count(), 0)
  await navigate(page, 'agent')
  await page.locator('[data-agent-id=linux]').getByRole('button', { name: /^Open thread:/ }).click()
  await shellAction(page, 'Thread actions', 'Open chat')
  await page.locator('#prompt').waitFor({ state: 'visible' })
  await navigate(page, 'agent')
  await page.locator('[data-agent-id=linux]').getByRole('button', { name: /^Open thread:/ }).click()
  ambiguous = true
  await page.locator('#agent-reply').fill('An ambiguous followup must stay quarantined')
  await page.locator('.agent-thread .send').click()
  await page.locator('.agent-thread').getByText('The last send may have reached Hermes.', { exact: false }).waitFor()
  await navigate(page, 'chat')
  await page.locator('#prompt').waitFor({ state: 'visible' })
  await page.getByText('The last send may have reached Hermes. Check the recovered chat before sending again. Your draft is retained.', { exact: true }).waitFor()
  await page.locator('#prompt').fill('Do not resend through the rail')
  assert.equal(await page.locator('main > .chat-surface .send').isDisabled(), true)
  await page.getByRole('button', { name: 'I’ve checked; keep editing', exact: true }).click()
  await navigate(page, 'agent')
  await navigate(page, 'chat')
  await page.locator('#prompt').waitFor({ state: 'visible' })
  await page.getByText('The last send may have reached Hermes. Check the recovered chat before sending again. Your draft is retained.', { exact: true }).waitFor()
  assert.equal(await page.locator('main > .chat-surface .send').isDisabled(), true)
  await navigate(page, 'agent')
  await page.locator('[data-agent-id=linux]').getByRole('button', { name: /^Open thread:/ }).click()
  await shellAction(page, 'Thread actions', 'Open chat')
  await page.locator('#prompt').waitFor({ state: 'visible' })
  await page.locator('main > .chat-surface .transcript').getByText('An ambiguous followup must stay quarantined', { exact: true }).waitFor()
  finish('linux', 'The ambiguous followup finished in Hermes.')
  await page.locator('main > .chat-surface .transcript').getByText('The ambiguous followup finished in Hermes.', { exact: true }).waitFor()
  await page.locator('#prompt').fill('Do not resend before checking')
  assert.equal(await page.locator('main > .chat-surface .send').isDisabled(), true)
  await navigate(page, 'agent')
  await page.locator('#agent-reply').waitFor({ state: 'visible' })
  assert.equal(await page.locator('#agent-reply').inputValue(), 'An ambiguous followup must stay quarantined')
  assert.equal(await page.locator('.agent-thread .send').isDisabled(), true)
  ambiguousBeforeStore = true
  await page.locator('#agent-root').fill('Do not invent an ask for an empty stored session')
  await page.locator('.agent-channel .send').click()
  await page.getByText('Prompt outcome is unknown. Open the chat and check before sending again.', { exact: true }).waitFor()
  const unconfirmedCount = calls.filter(call => call.method === 'prompt.submit').length
  const confirmedEntries = references.length
  await page.getByRole('button', { name: 'Recover Agent reference', exact: true }).click()
  await page.getByText('No stored chat', { exact: true }).waitFor()
  assert.equal(references.length, confirmedEntries)
  assert.equal(await page.locator('#agent-root').inputValue(), 'Do not invent an ask for an empty stored session')
  assert.equal(calls.filter(call => call.method === 'prompt.submit').length, unconfirmedCount)
  for (let index = 0; index < 20; index++) {
    const id = `feed-${index}`
    rows.set(id, { title: `Feed ask ${index}`, messages: [{ id: 1, role: 'user', content: index === 19
      ? Array.from({ length: 60 }, (_, line) => `Newest overflowing ask line ${line + 1}.`).join('\n') : `Earlier feed ask ${index}.` }], running: false })
    references.push({ id, order: ++order, created: now + index * 1000 })
  }
  let releaseFeedPreview, feedPreviewEntered
  const feedPreview = new Promise(resolve => { feedPreviewEntered = resolve })
  historyGate = { id: 'feed-19', limit: 1, entered: feedPreviewEntered, released: new Promise(resolve => { releaseFeedPreview = resolve }) }
  const scrolling = await browser.newContext({ storageState: await mobile.storageState(), viewport: { width: 1440, height: 700 }, reducedMotion: 'reduce' })
  await fixture(scrolling)
  const feedPage = await scrolling.newPage(); feedPage.on('pageerror', error => errors.push(error.message))
  await feedPage.goto(`${origin}/?view=agent`)
  await feedPreview
  const atFeedBottom = () => feedPage.waitForFunction(() => {
    const element = document.querySelector('.agent-feed')
    return element?.clientHeight > 0 && element.scrollHeight > element.clientHeight && element.scrollHeight - element.scrollTop - element.clientHeight < 2
  })
  await atFeedBottom()
  releaseFeedPreview(); historyGate = undefined
  await feedPage.getByText('Newest overflowing ask line 60.', { exact: false }).waitFor()
  await atFeedBottom()
  await capture(feedPage, 'desktop-agent-feed-latest')
  await feedPage.setViewportSize({ width: 390, height: 844 })
  await atFeedBottom()
  await capture(feedPage, 'mobile-agent-feed-latest')
  await feedPage.locator('.agent-feed').evaluate(element => { element.scrollTop = 200; element.dispatchEvent(new Event('scroll')) })
  await feedPage.waitForFunction(() => {
    const feed = document.querySelector('.agent-feed'), bounds = feed.getBoundingClientRect()
    return [...feed.querySelectorAll('.agent-ask')].filter(ask => {
      const rect = ask.getBoundingClientRect(); return rect.bottom > bounds.top - 120 && rect.top < bounds.bottom + 120
    }).every(ask => !ask.textContent.includes('Loading chat…'))
  })
  await feedPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const readerTop = await feedPage.locator('.agent-feed').evaluate(element => element.scrollTop)
  await feedPage.setViewportSize({ width: 390, height: 600 })
  await feedPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await feedPage.locator('.agent-feed').evaluate(element => element.scrollTop), readerTop, 'A reader who scrolls up is not pulled back down by resizing')
  for (let index = 0; index < 60; index++) {
    const id = `older-feed-${index}`
    rows.set(id, { title: `Pagination ask ${index}`, messages: [{ id: 1, role: 'user', content: `Pagination ask ${index}: keep the current ask in view when loading an earlier page.` }], running: false })
    references.push({ id, order: ++order, created: now + index * 1000 })
  }
  await feedPage.goto(`${origin}/?view=agent`)
  await feedPage.locator('[data-agent-id=older-feed-59]').waitFor()
  await feedPage.locator('.agent-feed').evaluate(element => { element.scrollTop = 0; element.dispatchEvent(new Event('scroll')) })
  await feedPage.waitForFunction(() => {
    const feed = document.querySelector('.agent-feed'), bounds = feed.getBoundingClientRect()
    return [...feed.querySelectorAll('.agent-ask')].filter(ask => {
      const rect = ask.getBoundingClientRect(); return rect.bottom > bounds.top - 120 && rect.top < bounds.bottom + 120
    }).every(ask => !ask.textContent.includes('Loading chat…'))
  })
  await feedPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const anchor = feedPage.locator('.agent-ask').first(), anchorId = await anchor.getAttribute('data-agent-id'), anchorBefore = await anchor.boundingBox()
  await feedPage.getByRole('button', { name: 'Load older asks', exact: true }).click()
  await feedPage.waitForFunction(() => document.querySelectorAll('.agent-ask').length > 40)
  await feedPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const anchorAfter = await feedPage.locator(`[data-agent-id="${anchorId}"]`).boundingBox()
  assert.ok(Math.abs(anchorAfter.y - anchorBefore.y) <= 2, `Older asks moved the current card by ${anchorAfter.y - anchorBefore.y}px`)
  await capture(feedPage, 'mobile-agent-older-anchored')
  await scrolling.close()
  modelPreferenceEnabled = true
  rows.set('ordinary-untitled', { title: '', messages: [{ id: 1, role: 'user', content: 'Fictional ordinary untitled chat.' }], running: false })
  rows.set('ordinary-empty', { title: '', messages: [], running: false, persisted: true })
  const asksBeforePreparation = references.length
  const modelContext = await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: 'dark', reducedMotion: 'reduce' })
  await fixture(modelContext)
  const modelPage = await modelContext.newPage(); modelPage.on('pageerror', error => errors.push(error.message))
  await modelPage.goto(`${origin}/?view=agent`)
  await modelPage.waitForFunction(() => { const select = document.querySelector('.agent-channel select[aria-label="Model"]'); return select && !select.disabled })
  const savedChoice = JSON.stringify(['fixture', 'fixture-review'])
  const saved = modelPage.waitForResponse(response => response.url().includes('/api/agora/agent') && response.request().method() === 'POST' && response.request().postDataJSON().action === 'model')
  await modelPage.getByRole('button', { name: 'Message options', exact: true }).click()
  await modelPage.locator('.agent-channel select[aria-label="Model"]').selectOption(savedChoice)
  assert.equal((await saved).ok(), true)
  await modelPage.getByRole('dialog', { name: 'Message options' }).waitFor({ state: 'hidden' })
  assert.deepEqual(await modelPage.evaluate(async () => (await (await fetch('/api/agora/agent?profile=work')).json()).modelPreference), { model: 'fixture-review', provider: 'fixture' })
  await modelPage.waitForFunction(() => [...document.querySelectorAll('.sidebar .session-row > .session')].filter(button => button.querySelector('.session-title')?.textContent === 'Untitled project').length === 2)
  assert.equal(references.length, asksBeforePreparation, 'Preparing the model must not create a phantom Agent ask')
  assert.ok(preparedIds.size > 0, 'The fixture persists explicit prepared-session provenance')
  const preparedBeforeRelaunch = [...preparedIds]
  await modelContext.close()
  const relaunched = await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: 'dark', reducedMotion: 'reduce' })
  await fixture(relaunched)
  const relaunchedPage = await relaunched.newPage(); relaunchedPage.on('pageerror', error => errors.push(error.message))
  const submissionsBeforeRestore = calls.filter(call => call.method === 'prompt.submit').length
  await relaunchedPage.goto(`${origin}/?view=agent`)
  await relaunchedPage.waitForFunction(choice => { const select = document.querySelector('.agent-channel select[aria-label="Model"]'); return select?.value === choice && !select.disabled }, savedChoice)
  const restoredRuntime = calls.findLast(call => call.method === 'config.set' && call.params.value === 'fixture-review --provider fixture --session').params.session_id
  assert.equal(sessionModels.get(restoredRuntime.replace('runtime-', '')), 'fixture-review')
  assert.equal(inventoryModels.get(restoredRuntime), 'gpt-6.1', 'Lazy inventory deliberately keeps the different profile default')
  assert.equal(await relaunchedPage.locator('.agent-channel select[aria-label="Model"]').inputValue(), savedChoice, 'The acknowledged session model wins over the later inventory default')
  await capture(relaunchedPage, 'desktop-agent-confirmed-model')
  assert.equal(calls.filter(call => call.method === 'prompt.submit').length, submissionsBeforeRestore, 'Relaunch restores settings without submitting a prompt')
  await relaunchedPage.waitForFunction(() => [...document.querySelectorAll('.sidebar .session-row > .session')].filter(button => button.querySelector('.session-title')?.textContent === 'Untitled project').length === 2)
  const preparedReadback = await relaunchedPage.evaluate(async ids => (await (await fetch('/api/agora/agent?profile=work' + ids.map(id => '&id=' + encodeURIComponent(id)).join(''))).json()).preparedIds, preparedBeforeRelaunch)
  assert.deepEqual(preparedReadback, preparedBeforeRelaunch, 'Prepared sessions remain classified for a fresh client')
  assert.equal(references.length, asksBeforePreparation)
  await capture(relaunchedPage, 'desktop-prepared-chats-hidden')
  await relaunchedPage.locator('#agent-root').fill('Review the fictional rollout with the remembered model.')
  await relaunchedPage.getByRole('button', { name: 'Message options', exact: true }).click()
  await relaunchedPage.locator('.agent-channel select[aria-label="Model"]').selectOption(JSON.stringify(['fixture', 'fixture-guarded']))
  await relaunchedPage.getByText('Fictional guarded-model confirmation.', { exact: true }).waitFor()
  assert.equal(await relaunchedPage.locator('.agent-channel .send').isDisabled(), true)
  await relaunchedPage.locator('.agent-channel').getByRole('button', { name: 'Cancel', exact: true }).click()
  await relaunchedPage.waitForFunction(() => !document.querySelector('.agent-channel .send').disabled)
  assert.equal(await relaunchedPage.locator('.agent-channel select[aria-label="Model"]').inputValue(), savedChoice, 'Cancelling a manual guarded switch keeps the previously applied model usable')
  await relaunchedPage.locator('.agent-channel .send').click()
  await relaunchedPage.locator('.agent-question').filter({ hasText: 'Review the fictional rollout with the remembered model.' }).waitFor()
  const modelThread = references.at(-1).id
  assert.equal(sessionModels.get(modelThread), 'fixture-review', 'New asks use the restored session model')
  assert.equal(preparedIds.has(modelThread), false, 'Accepted reference mapping promotes the prepared session')
  await relaunchedPage.waitForFunction(choice => { const select = document.querySelector('.agent-channel select[aria-label="Model"]'); return select?.value === choice && !select.disabled }, savedChoice)
  await relaunchedPage.goto(`${origin}/?view=agent&thread=linux`)
  await relaunchedPage.locator('.agent-thread-header .thread-model').filter({ hasText: 'gpt-6.1' }).waitFor()
  assert.equal(sessionModels.has('linux'), false, 'Restoring the Agent preference does not overwrite existing threads')
  assert.ok((await relaunchedPage.locator('.agent-thread-header').boundingBox()).height <= 66, 'Thread model metadata fits the Post heading row')
  await capture(relaunchedPage, 'desktop-thread-own-model')
  await relaunchedPage.goto(`${origin}/?view=agent&thread=${modelThread}`)
  await relaunchedPage.locator('.agent-thread-header .thread-model').filter({ hasText: 'fixture-review' }).waitFor()
  await capture(relaunchedPage, 'desktop-thread-remembered-model')
  await relaunchedPage.setViewportSize({ width: 390, height: 844 })
  await relaunchedPage.locator('.conversation-heading .thread-model').filter({ hasText: 'fixture-review' }).waitFor()
  const modelHeader = await relaunchedPage.locator('.conversation-header').evaluate(header => {
    const model = header.querySelector('.thread-model').getBoundingClientRect(), action = header.querySelector('[aria-label="Thread actions"]').getBoundingClientRect()
    return { modelRight: model.right, actionLeft: action.left, height: header.getBoundingClientRect().height }
  })
  assert.ok(modelHeader.modelRight <= modelHeader.actionLeft, 'Mobile model label does not overlap thread actions')
  assert.equal(await relaunchedPage.locator('.agent-thread select[aria-label="Model"]').count(), 0, 'Thread label does not add another model picker')
  await capture(relaunchedPage, 'mobile-thread-remembered-model')
  await relaunchedPage.getByRole('button', { name: 'Back to Agent', exact: true }).click()
  await relaunchedPage.getByRole('button', { name: 'Open navigation', exact: true }).click()
  const drawer = relaunchedPage.locator('.conversation-drawer')
  await drawer.waitFor({ state: 'visible' })
  const agentBox = await drawer.getByRole('button', { name: 'Agent', exact: true }).boundingBox()
  const chatBox = await drawer.getByRole('button', { name: 'Projects', exact: true }).boundingBox()
  assert.ok(agentBox.y + agentBox.height <= chatBox.y, 'Agent is the first mobile workspace action')
  assert.equal(await drawer.getByRole('button', { name: 'New chat', exact: true }).count(), 0)
  assert.equal(await drawer.getByRole('button', { name: 'Memory', exact: true }).count(), 0)
  assert.equal(await drawer.getByRole('navigation', { name: 'Session history', exact: true }).getByRole('button', { name: 'Untitled project', exact: true }).count(), 2, 'Ordinary untitled projects stay visible; prepared Agent sessions stay hidden')
  await capture(relaunchedPage, 'mobile-agent-first-sidebar')
  await relaunchedPage.keyboard.press('Escape')
  await relaunchedPage.locator(`[data-agent-id="${modelThread}"] .agent-question`).click()
  await relaunchedPage.reload()
  await relaunchedPage.locator('.conversation-heading .thread-model').filter({ hasText: 'fixture-review' }).waitFor()
  await relaunched.close()
  modelPreference = { model: 'retired-fixture-model', provider: 'fixture' }
  const unavailable = await browser.newContext({ viewport: { width: 390, height: 844 } })
  await fixture(unavailable)
  const unavailablePage = await unavailable.newPage(); unavailablePage.on('pageerror', error => errors.push(error.message))
  await unavailablePage.goto(`${origin}/?view=agent`)
  await unavailablePage.getByText('Saved model unavailable. Retry or pick an available model.', { exact: true }).waitFor()
  await unavailablePage.locator('#agent-root').fill('Keep the draft while choosing an available model.')
  assert.equal(await unavailablePage.locator('.agent-channel .send').isDisabled(), true)
  const promptsBeforeAlternative = calls.filter(call => call.method === 'prompt.submit').length
  await unavailablePage.locator('.agent-channel').getByRole('button', { name: 'Use gpt-6.1', exact: true }).click()
  await unavailablePage.waitForFunction(() => !document.querySelector('.agent-channel .send').disabled)
  assert.equal(calls.filter(call => call.method === 'prompt.submit').length, promptsBeforeAlternative, 'Choosing the current model explicitly does not submit the draft')
  assert.equal(await unavailablePage.locator('#agent-root').inputValue(), 'Keep the draft while choosing an available model.')
  await unavailable.close()
  assert.deepEqual(errors, [])
  const manifest = { browser: browser.version(), data: 'Fictional HTTP/WebSocket fixtures; actual Vue App; no live Hermes requests or DB reads; Chromium emulation, not physical iOS.', checks: ['root-only feed with accessible inset reply links; exact visible-turn totals only for complete history, truncated history says Replies', '24-hour Agent and stored turn timestamps; saved steers inline with faded marker', '12px actual-turn gaps versus 7.5px paragraphs and unchanged 8px progress blocks', 'bounded feed reads and raw-offset history fixtures', 'one collapsed activity per tool-heavy turn; exact ordered reasoning/tool rows; simple exchange stays inline', 'running operation updates in place, no historical false-live, open choice survives completion/history keys', 'classic deep links/drafts and ordinary Main unchanged; confirmed Agent members stay hidden in ordinary lists; explicit Open chat remains available', 'independent root runtimes', 'exact followup/stop/input owner and offscreen request isolation', 'draft separation', 'Chat/Agent navigation preserves running work and membership', 'fresh root defaults to Agent; legacy false preference ignored; removed Experimental checkbox absent', 'reload', 'second authenticated device fixture same principal', 'metadata recovery does not resubmit; rejected drafts and unconfirmed empty sessions cannot be mapped', 'uncertain followup survives classic handoff and blocks resend in both views', 'disconnect never auto-resends', 'mobile drawer/feed/thread', 'desktop split', 'no page overflow'], chromeFootprint, authorLayout, captures, errors }
  await writeFile(resolve(output, 'manifest.json'), JSON.stringify(manifest, null, 2)); console.log(JSON.stringify(manifest, null, 2))
  await checkRootHandoff()
  await checkAutoThread()
  }
} finally { await browser?.close(); await server.close() }