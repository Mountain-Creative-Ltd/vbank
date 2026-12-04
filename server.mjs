import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { openDatabase, hash, DEMO_PASSWORD, passwordHash, verifyPassword, fixtureStatuses, currencies } from './db.mjs'
import { engine, ensure, field, InputError, major, nowFor, callbackUrl, transaction, paymentOutcomes } from './engine.mjs'
import { gateway } from './api.mjs'
import { portals } from './portal.mjs'
import { notifications } from './notifications.mjs'
import { postmanCollection } from './postman.mjs'
import { describeRoutes, openApi } from './api-reference.mjs'
import { testCustomersWorkbook } from './sandbox-customer-workbook.mjs'
import { merchantEmail, smtpTransport } from './merchant-email.mjs'
import QRCode from 'qrcode'
import MarkdownIt from 'markdown-it'

const source = new URL('./', import.meta.url)
const guideMarkdown = readFileSync(new URL('API.md',source),'utf8').replace(/^# [^\n]*\n/, '')
const markdown = new MarkdownIt({ html:false })
const guideTokens = markdown.parse(guideMarkdown,{})
const guideSections = guideTokens.flatMap((token,index) => {
  if (token.type !== 'heading_open' || token.tag !== 'h2') return []
  const title = guideTokens[index + 1].content
  const id = 'guide-' + title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/-+$/,'')
  token.attrSet('id',id)
  return [{ id,title }]
})
const developerGuide = { html:markdown.renderer.render(guideTokens,markdown.options,{}),sections:guideSections }
const staticFiles = {
  '/assets/styles.css': ['public/styles.css', 'text/css; charset=utf-8'],
  '/assets/icons.svg': ['node_modules/lucide/sprite.svg', 'image/svg+xml'],
  '/assets/favicon.svg': ['public/favicon.svg', 'image/svg+xml'],
  '/assets/vbank-logo.png': ['public/vbank-logo.png', 'image/png'],
  '/assets/vbank-logo-dark.png': ['public/vbank-logo-dark.png', 'image/png'],
  '/assets/vbank-card-front.png': ['public/vbank-card-front.png', 'image/png'],
  '/assets/vbank-card-back.png': ['public/vbank-card-back.png', 'image/png'],
  '/assets/inter.woff2': ['node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', 'font/woff2']
}
const securityHeaders = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
  'cache-control': 'no-store'
}

function pagePolicy({ checkout = false, dev = false, nonce } = {}) {
  const script = ["'self'", nonce && `'nonce-${nonce}'`, dev && "'unsafe-eval'"].filter(Boolean).join(' ')
  return `default-src 'none'; script-src ${script}; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; ` +
    "font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'" + (checkout ? '' : "; frame-ancestors 'none'")
}

function json(response, status, data, headers = {}) {
  response.writeHead(status, { ...securityHeaders, 'content-type': 'application/json; charset=utf-8', ...headers })
  response.end(JSON.stringify(data))
}

async function readJson(request) {
  if (!String(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
    throw new InputError(415, 'unsupported_media_type', 'Send JSON with Content-Type: application/json.')
  }
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size <= 64 * 1024) chunks.push(chunk)
  }
  ensure(size <= 64 * 1024, 'Request exceeds 64 KiB.', 413)
  let body
  try { body = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {} } catch {
    throw new InputError(400, 'invalid_json', 'Request body must be valid JSON.')
  }
  ensure(body && typeof body === 'object' && !Array.isArray(body), 'Request body must be a JSON object.')
  return body
}

async function serve(response, file, type, head = false) {
  const url = new URL(file, source)
  const info = await stat(url)
  response.writeHead(200, {
    ...securityHeaders, 'content-type': type, 'content-length': info.size,
    'content-security-policy': pagePolicy()
  })
  if (head) response.end()
  else createReadStream(url).on('error', error => response.destroy(error)).pipe(response)
}

function sessionCookie(request) {
  return /(?:^|;\s*)vbank_session=([^;]+)/.exec(request.headers.cookie ?? '')?.[1] ?? ''
}
function authCookie(token, https) {
  return 'vbank_session=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (token ? 28800 : 0) + (https ? '; Secure' : '')
}

export function createApp(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 4310)
  const host = options.host ?? process.env.VBANK_HOST ?? '127.0.0.1'
  const publicUrl = new URL(options.origin ?? process.env.VBANK_ORIGIN ?? 'http://127.0.0.1:' + port)
  const origin = publicUrl.origin
  const local = ['127.0.0.1','localhost','[::1]'].includes(publicUrl.hostname)
  ensure(publicUrl.protocol === 'https:' || (local && publicUrl.protocol === 'http:'), 'The public sandbox origin requires HTTPS.')
  const config = { host, port, origin, local, developerGuide, webhookOrigins: new Set((process.env.VBANK_WEBHOOK_ORIGINS ?? '').split(',').map(part => part.trim()).filter(Boolean).map(raw => {
    const url = new URL(raw)
    ensure(url.protocol === 'https:' && !url.username && !url.password, 'Webhook allowlist entries must be HTTPS origins.')
    return url.origin
  })) }
  const transport = options.emailTransport ?? smtpTransport()
  const file = options.dbPath ?? process.env.VBANK_DB ?? fileURLToPath(new URL('data/vbank.sqlite', source))
  const store = openDatabase(file)
  const { get, all, run, atomic } = store
  if (!local) {
    try {
      atomic(() => {
        const admin = get("SELECT pass_hash FROM users WHERE id='admin'")
        if (!verifyPassword(DEMO_PASSWORD, admin.pass_hash)) return
        const password = (options.adminPassword ?? process.env.VBANK_ADMIN_PASSWORD ?? '').trim()
        ensure(password.length >= 16 && password.length <= 100 && password !== DEMO_PASSWORD,
          'Set VBANK_ADMIN_PASSWORD to a unique password of 16–100 characters to initialize public administration.')
        run("UPDATE users SET pass_hash=? WHERE id='admin'", passwordHash(password))
        run('DELETE FROM sessions')
      })
    } catch (error) {
      store.db.close()
      throw error
    }
  }
  let email
  const bank = engine(store, config, (...args) => email?.enqueue(...args))
  const inbox = notifications(store, config)
  const api = gateway(store, bank, inbox, config)
  const contract = openApi(api.reference, origin)
  const supportedCurrencies = Object.keys(currencies)
  const sampleCard = bank.testCards().find(card => card.customer_id === 'CUST001')
  const publicReference = { baseUrl:origin, routes:describeRoutes(api.reference,origin), guide:developerGuide, currencies:supportedCurrencies,
    sampleFixture:{ ...bank.testCustomers().find(fixture => fixture.id === 'CUST001'),
      cardholder:sampleCard?.cardholder,card_currency:sampleCard?.currency } }
  const portal = portals(store, bank, api, inbox, config)
  if (local && options.demo !== false && process.env.VBANK_DEMO_ACTIVITY !== '0') portal.seedDashboard()
  email = merchantEmail(store,origin,transport)
  const loginAttempts = new Map()
  const registrationAttempts = new Map()

  function limitAttempts(attempts, address, limit, message) {
    const stamp = Date.now()
    for (const [key, item] of attempts) if (item.until < stamp) attempts.delete(key)
    const current = attempts.get(address) ?? { count:0, until:stamp + 60_000 }
    ensure(current.count < limit, message, 429)
    current.count++
    attempts.set(address,current)
  }

  function publicOrder(orderId) {
    const entry = get('SELECT app_id FROM orders WHERE id=?', orderId)
    ensure(entry, 'Checkout was not found.', 404, 'not_found')
    const app = bank.loadApp(entry.app_id)
    return { app, entry: bank.expire(app, bank.order(app, orderId)) }
  }

  function checkoutView(app, entry) {
    const subscribed = get('SELECT frequency,start_at,end_at,state FROM subscriptions WHERE order_id=?', entry.id)
    const eligible = app.methods.split(',').filter(method => !subscribed || method === 'CARD')
    return {
      order: transaction(entry), checkout_name: app.checkout_name || app.merchant_name, brand_color: app.brand_color,
      logo_url: app.logo_url, callback: callbackUrl(entry), redirect_mode: entry.redirect_mode, methods: eligible,
      subscription: subscribed ?? null,
      expires_at: entry.expires_at, outcomes: paymentOutcomes, test_statuses: Object.keys(fixtureStatuses)
    }
  }

  function renderPage(request, response, checkout = false) {
    ensure(options.renderPage, 'This server only serves the VBank API.', 404, 'not_found')
    const nonce = randomBytes(16).toString('base64')
    const policy = pagePolicy({ checkout, dev:options.dev, nonce })
    // Next reads the request policy and applies its nonce to framework scripts.
    request.headers['content-security-policy'] = policy
    for (const [name,value] of Object.entries(securityHeaders)) response.setHeader(name,value)
    response.setHeader('content-security-policy',policy)
    return options.renderPage(request,response)
  }

  const server = createServer(async (request, response) => {
    const method = request.method
    const token = sessionCookie(request)
    try {
      const url = new URL(request.url, origin)
      const path = url.pathname
      const canRead = method === 'GET' || method === 'HEAD'
      const input = Object.fromEntries(url.searchParams)
      if (options.renderPage && path.startsWith('/_next/')) return await options.renderPage(request,response)
      if (path === '/health' && canRead) return json(response, 200, { status: 'ok', storage: 'SQLite' })
      if (path === '/openapi.json' && method === 'GET') return json(response, 200, contract)
      if (path === '/public/docs' && method === 'GET') {
        const user = portal.authenticate(token)
        const fixtures = user && ['merchant','admin'].includes(user.role) ?
          { testCustomers:bank.testCustomers(),testCards:bank.testCards() } : {}
        return json(response, 200, { ...publicReference,...fixtures })
      }
      if (canRead && Object.hasOwn(staticFiles, path)) return await serve(response, ...staticFiles[path], method === 'HEAD')
      if (/^\/(?:v3\/|native\/)?api\//.test(path)) {
        ensure(['GET','POST'].includes(method), 'Method is not supported.', 405)
        const context = { token: /^Bearer (.+)$/i.exec(request.headers.authorization ?? '')?.[1], key: request.headers['idempotency-key'] }
        if (method === 'GET' && /\/(?:Customers\/GetList|Sandbox\/GetTestCustomers)$/.test(path)) {
          context.admin = portal.authenticate(token)?.role === 'admin'
        }
        const result = api.handle(method, path, method === 'POST' ? await readJson(request) : input, context)
        return json(response, context.http ?? 200, result)
      }
      if (path === '/portal/config' && canRead) return json(response, 200, { demo_signin:false, merchant_registration:true })
      if (method === 'POST' || method === 'DELETE') {
        ensure(!request.headers.origin || request.headers.origin === origin || (local && request.headers.origin === 'http://localhost:' + port),
          'Request origin is not allowed.', 403, 'origin_denied')
        ensure(request.headers['sec-fetch-site'] !== 'cross-site', 'Request origin is not allowed.', 403, 'origin_denied')
      }
      if (path === '/portal/register' && method === 'POST') {
        limitAttempts(registrationAttempts,request.socket.remoteAddress,10,'Too many registration attempts. Try again in a minute.')
        const session = portal.register(await readJson(request))
        return json(response, 201, { user:portal.authenticate(session) }, { 'set-cookie':authCookie(session,origin.startsWith('https:')) })
      }
      if (path === '/portal/session' && method === 'POST') {
        const address = request.socket.remoteAddress
        limitAttempts(loginAttempts,address,15,'Too many sign-in attempts. Try again in a minute.')
        const session = portal.login(await readJson(request))
        loginAttempts.delete(address)
        return json(response, 200, { user: portal.authenticate(session) }, { 'set-cookie': authCookie(session, origin.startsWith('https:')) })
      }
      if (path === '/portal/session' && method === 'DELETE') {
        ensure(request.headers['sec-fetch-site'] !== 'cross-site', 'Request origin is not allowed.', 403)
        atomic(() => {
          const user = portal.authenticate(token)
          run('DELETE FROM sessions WHERE token_hash=?', hash(token))
          if (user) bank.audit(null,user.id,'PORTAL_SIGN_OUT')
        })
        return json(response, 200, {}, { 'set-cookie': authCookie('', origin.startsWith('https:')) })
      }
      if (path === '/portal/download/test-customers.xlsx' && method === 'GET') {
        const user = portal.authenticate(token)
        ensure(user, 'Sign in to download test customers.', 401, 'sign_in_required')
        ensure(['merchant','admin'].includes(user.role), 'Merchant access is required.', 403)
        const workbook = await testCustomersWorkbook(bank.testCustomers(),bank.testCards(),supportedCurrencies)
        response.writeHead(200, { ...securityHeaders,
          'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition':'attachment; filename="vbank-test-customers.xlsx"',
          'content-length':workbook.byteLength })
        return response.end(workbook)
      }
      const download = /^\/(downloads|portal\/download)\/(postman|sdk|api-guide)$/.exec(path)
      if (download && method === 'GET') {
        if (download[1] === 'portal/download') {
          const user = portal.authenticate(token)
          ensure(user, 'Sign in to open the portal.', 401, 'sign_in_required')
          ensure(user.role !== 'customer', 'Merchant access is required.', 403)
        }
        if (download[2] === 'postman') return json(response, 200, postmanCollection(api.reference, origin),
          { 'content-disposition': 'attachment; filename="virtual-bank.postman_collection.json"' })
        if (download[2] === 'sdk') return await serve(response, 'sdk.mjs', 'text/javascript; charset=utf-8')
        return await serve(response, 'API.md', 'text/markdown; charset=utf-8')
      }
      if (path.startsWith('/portal/')) {
        const user = portal.authenticate(token)
        ensure(user, 'Sign in to open the portal.', 401, 'sign_in_required')
        if (path === '/portal/session' && method === 'GET') return json(response, 200, { user })
        const section = /^\/portal\/([a-z-]+)$/.exec(path)?.[1]
        ensure(section, 'Portal route was not found.', 404)
        if (method === 'GET') return json(response, 200, portal.data(user, section, input.app))
        if (method === 'POST') return json(response, 200, portal.act(user, section, await readJson(request), input.app))
        ensure(false, 'Method is not supported.', 405)
      }

      const begin = /^\/pay\/([a-f0-9-]+)$/.exec(path)
      if (begin && canRead) {
        const link = get('SELECT * FROM links WHERE id=? AND active=1', begin[1])
        ensure(link, 'Payment link is unavailable.', 404, 'not_found')
        bank.loadApp(link.app_id)
        return await renderPage(request,response,true)
      }
      const image = /^\/qr\/([a-f0-9-]+)\.svg$/.exec(path)
      if (image && canRead) {
        const link = get("SELECT * FROM links WHERE id=? AND active=1 AND kind='QR'", image[1])
        ensure(link, 'QR payment link is unavailable.', 404, 'not_found')
        bank.loadApp(link.app_id)
        const svg = await QRCode.toString(origin + '/pay/' + link.id, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' })
        response.writeHead(200, { ...securityHeaders, 'content-type': 'image/svg+xml' })
        return response.end(method === 'HEAD' ? '' : svg)
      }
      const paymentLink = /^\/public\/links\/([a-f0-9-]+)$/.exec(path)
      if (paymentLink) {
        const link = get('SELECT * FROM links WHERE id=? AND active=1', paymentLink[1])
        ensure(link, 'Payment link is unavailable.', 404, 'not_found')
        const app = bank.loadApp(link.app_id)
        if (method === 'GET') return json(response, 200, { title: link.title, merchant: app.checkout_name || app.merchant_name,
          amount: major(link.amount, link.currency), currency: link.currency })
        if (method === 'POST') {
          await readJson(request)
          const entry = atomic(() => bank.redeemLink(link))
          return json(response, 200, { order_tracking_id: entry.id })
        }
      }
      const checkout = /^\/(checkout|public\/checkout)\/([a-f0-9-]+)$/.exec(path)
      if (checkout && checkout[1] === 'checkout' && canRead) {
        atomic(() => publicOrder(checkout[2]))
        return await renderPage(request,response,true)
      }
      if (checkout && checkout[1] === 'public/checkout') {
        const body = method === 'POST' ? await readJson(request) : null
        const value = atomic(() => {
          const { app, entry } = publicOrder(checkout[2])
          if (method !== 'POST') return checkoutView(app, entry)
          const next = body.action === 'cancel' ? bank.cancel(app, entry, 'checkout') : bank.pay(app, entry, {
            instrument_number:field(body.instrument_number,'Sandbox payment number',40),
            method:body.method,scenario:body.scenario,test_status:body.test_status,consent:body.consent
          })
          return { ...checkoutView(app,next), ...(body.action !== 'cancel' && next.status === 'INITIATED' ?
            { notice:'The sandbox order remains initiated. No payment has been processed.' } : {}) }
        })
        return json(response, 200, value)
      }
      if ((path === '/' || path === '/docs') && canRead) return await renderPage(request,response)
      ensure(false, 'Page was not found.', 404, 'not_found')
    } catch (error) {
      if (!(error instanceof InputError)) console.error(error)
      if (!response.headersSent) return json(response, error.status ?? 500, {
        error: { type: error.status ? 'request_error' : 'server_error', code: error.code ?? 'internal_error',
          message: error.status ? error.message : 'The sandbox could not process this request.' },
        status: String(error.status ?? 500)
      })
      response.end()
    }
  })

  server.requestTimeout = 15_000
  server.headersTimeout = 10_000
  let ticking = false
  const timer = setInterval(async () => {
    if (ticking) return
    ticking = true
    try {
      atomic(() => {
        for (const row of all("SELECT id FROM apps WHERE state='ACTIVE'")) bank.tick(bank.loadApp(row.id))
      })
      await inbox.tick()
    } catch (error) {
      console.error('Sandbox background worker:', error.message)
    } finally {
      ticking = false
    }
  }, 1000)
  timer.unref()
  const emailTimer = setInterval(() => {
    email.tick().catch(() => console.error('VBank merchant email worker could not process the queue.'))
  }, 1000)
  emailTimer.unref()
  server.on('close', () => {
    clearInterval(timer)
    clearInterval(emailTimer)
    email.stop()
  })
  return { server, config, store, bank, inbox, api, email }
}
