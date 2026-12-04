import { fileURLToPath } from 'node:url'
import next from 'next'
import { createApp } from './server.mjs'

const dev = process.argv.includes('--dev')
const port = Number(process.env.PORT ?? 4310)
const host = process.env.VBANK_HOST ?? '127.0.0.1'
const dir = fileURLToPath(new URL('.',import.meta.url))
const web = next({ dev, dir, hostname:host, port })
await web.prepare()

const { server, config } = createApp({ dev, host, port, renderPage:web.getRequestHandler() })
server.listen(port,host,() => console.log('VBank Sandbox is ready at ' + config.origin))
