// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('launches the installed app on Agent while retaining its existing root identity and scope', () => {
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'))
  const base = 'https://agora.test/manifest.webmanifest'
  expect(new URL(manifest.start_url, base).searchParams.get('view')).toBe('agent')
  expect(new URL(manifest.start_url, base).searchParams.has('session')).toBe(false)
  expect(new URL(manifest.id, base).href).toBe('https://agora.test/')
  expect(new URL(manifest.scope, base).href).toBe('https://agora.test/')
})
