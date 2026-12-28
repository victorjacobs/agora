// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { retireLegacyWorker } from '../src/retire-legacy-worker'

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })
function registration(scope = `${location.origin}/`, scriptURL = `${location.origin}/sw.js`) {
  return { scope, active: { scriptURL }, waiting: null, installing: null, pushManager: { getSubscription: vi.fn().mockResolvedValue({ unsubscribe: vi.fn().mockResolvedValue(true) }) }, getNotifications: vi.fn().mockResolvedValue([{ close: vi.fn() }]), unregister: vi.fn().mockResolvedValue(true) }
}
it('retires only the old root worker and its two preference keys, preserving other browser data', async () => {
  const worker = registration()
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(worker) } })
  localStorage.setItem('agora.reply-notifications', 'true')
  localStorage.setItem('agora.web-push-enabled', 'true')
  localStorage.setItem('agora.workspaces:fixture', 'retain')
  await retireLegacyWorker()
  expect(worker.unregister).toHaveBeenCalledOnce()
  expect((await worker.pushManager.getSubscription()).unsubscribe).toHaveBeenCalledOnce()
  expect((await worker.getNotifications())[0].close).toHaveBeenCalledOnce()
  expect(localStorage.getItem('agora.reply-notifications')).toBeNull()
  expect(localStorage.getItem('agora.web-push-enabled')).toBeNull()
  expect(localStorage.getItem('agora.workspaces:fixture')).toBe('retain')
})
it.each([
  ['https://other.invalid/', `${location.origin}/sw.js`],
  [`${location.origin}/other/`, `${location.origin}/sw.js`],
  [`${location.origin}/`, `${location.origin}/other.js`],
])('leaves unrelated origins/scopes/scripts alone: %s %s', async (scope, script) => {
  const worker = registration(scope, script)
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(worker) } })
  await retireLegacyWorker()
  expect(worker.pushManager.getSubscription).not.toHaveBeenCalled()
  expect(worker.unregister).not.toHaveBeenCalled()
})
it('does not unregister a registration being replaced by another script', async () => {
  const worker = { ...registration(), waiting: { scriptURL: `${location.origin}/replacement.js` } }
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(worker) } })
  await retireLegacyWorker()
  expect(worker.unregister).not.toHaveBeenCalled()
})
it('tolerates unsupported APIs and failed cleanup without blocking startup', async () => {
  vi.stubGlobal('navigator', {})
  await expect(retireLegacyWorker()).resolves.toBeUndefined()
  const worker = registration()
  worker.pushManager.getSubscription.mockRejectedValue(new Error('offline'))
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: vi.fn().mockResolvedValue(worker) } })
  await expect(retireLegacyWorker()).resolves.toBeUndefined()
  expect(worker.unregister).not.toHaveBeenCalled()
})
it('serves a self-retiring tombstone without push/fetch/click listeners or cache deletion', async () => {
  const listeners = new Map<string, (event: { waitUntil: (value: Promise<unknown>) => void }) => void>()
  const worker = registration()
  runInNewContext(readFileSync('public/sw.js', 'utf8'), { self: { location, registration: worker, addEventListener: (name: string, handler: typeof listeners extends Map<string, infer H> ? H : never) => listeners.set(name, handler) } })
  expect([...listeners.keys()]).toEqual(['install', 'activate'])
  let done: Promise<unknown> | undefined
  listeners.get('activate')!({ waitUntil: value => { done = value } })
  await done
  expect(worker.unregister).toHaveBeenCalledOnce()
})
