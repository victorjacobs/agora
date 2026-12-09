import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import sirv from 'sirv'
import { HermesBridge } from './bridge.ts'
import { sessionStorageOptions } from './session-store.ts'
import { agentStorageOptions } from './agent-store.ts'
import { pushConfiguration } from './push.ts'

for (const file of ['.env.local', '.env']) {
  if (existsSync(file)) process.loadEnvFile(file)
}
const endpoint = process.env.HERMES_ENDPOINT
if (!endpoint) throw new Error('Set HERMES_ENDPOINT before starting Agora.')
const dist = resolve('dist')
if (!existsSync(resolve(dist, 'index.html'))) throw new Error('Run npm run build before npm start.')
const port = Number(process.env.AGORA_PORT || 5173)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('AGORA_PORT must be a valid TCP port.')
const bridge = new HermesBridge(endpoint, fetch, { ...sessionStorageOptions(), ...agentStorageOptions(), push: pushConfiguration(), publicOrigin: process.env.AGORA_PUBLIC_ORIGIN || undefined })
const files = sirv(dist, {
  single: true,
  dev: true,
  setHeaders: (response, path) => {
    if (path.endsWith('.ico')) response.setHeader('Content-Type', 'image/x-icon')
  },
})
const server = createServer((request, response) => {
  bridge.middleware(request, response, () => files(request, response))
})
bridge.attach(server)
server.listen(port, '127.0.0.1', () => console.info(`Agora: ${bridge.publicOrigin?.origin || `http://127.0.0.1:${port}`}/`))
server.on('error', error => { console.error(error.message); process.exitCode = 1; bridge.dispose() })
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => { bridge.dispose(); server.close(); server.closeAllConnections() })
}
