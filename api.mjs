import { randomUUID } from 'node:crypto'
import { currencies, methods, hash, id, iso, sameSecret, fixtureStatuses } from './db.mjs'
import { ensure, field, currencyOf, major, nowFor, orderResult, transaction, paymentOutcomes, notificationRules, statusLabels } from './engine.mjs'

const ok = (result = {}) => ({ ...result, error: null, status: '200' })
const ipnView = entry => ok({ url: entry.url, ipn_id: entry.id, ipn_notification_type_description: entry.method,
  ipn_notification_type: entry.method === 'GET' ? 0 : 1, ipn_status: entry.active, ipn_status_description: entry.active ? 'Active' : 'Inactive' })
const moneyRow = entry => ({ ...entry, amount: major(entry.amount, entry.currency) })
const subscriptionView = ({ instrument_id, customer_id, ...entry }) => moneyRow(entry)
const stable = value => {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
  return value
}
function scrub(value, depth = 0) {
  if (depth > 4) return '[nested]'
  if (Array.isArray(value)) return value.slice(0,3).map(item => scrub(item,depth+1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0,30).map(([key,item]) => [
    key, /password|secret|token|credential|billing|email|phone|account|url|username|remarks|description|name|number/i.test(key) ?
      '[redacted]' : scrub(item,depth+1)
  ]))
  return typeof value === 'string' ? value.slice(0,160) : value
}

export function gateway(store, bank, inbox, config) {
  const { get, all, run, atomic } = store
  const routes = new Map()
  const add = (method, path, scope, fn, compatibility = false) => routes.set(method + ' /api/' + path, { method, path, scope, fn, compatibility })
  const post = (path, scope, fn, compatibility) => add('POST', path, scope, fn, compatibility)
  const read = (path, scope, fn, compatibility) => add('GET', path, scope, fn, compatibility)
  const checkout = entry => orderResult(entry, config.origin)
  const linkView = entry => ({ ...moneyRow(entry), url: config.origin + '/pay/' + entry.id,
    ...(entry.kind === 'QR' ? { qr_url: config.origin + '/qr/' + entry.id + '.svg' } : {}) })
  const invoiceView = (app, entry) => ({ ...entry, ...checkout(bank.order(app, entry.order_id)),
    state: bank.order(app, entry.order_id).status })
  const refunds = app => all('SELECT r.*,o.reference,o.currency,o.app_id FROM refunds r JOIN orders o ON o.id=r.order_id ' +
    'WHERE (? IS NULL OR o.app_id=?) ORDER BY r.created_at DESC', app?.id ?? null, app?.id ?? null).map(moneyRow)
  const settlements = app => all('SELECT * FROM settlements WHERE (? IS NULL OR app_id=?) ORDER BY created_at DESC', app?.id ?? null, app?.id ?? null).map(moneyRow)
  const invoices = app => all('SELECT * FROM invoices WHERE app_id=? ORDER BY rowid DESC', app.id).map(entry => invoiceView(app, entry))
  const links = app => all('SELECT * FROM links WHERE app_id=? ORDER BY created_at DESC', app.id).map(linkView)
  const transactionList = app => bank.listOrders({ appId: app.id }).map(entry => transaction(entry))

  post('Auth/RequestToken', null, ({ input, context }) => {
    const key = field(input.consumer_key, 'Consumer key', 120)
    const secret = field(input.consumer_secret, 'Consumer secret', 120)
    const stored = get("SELECT id,secret_hash FROM apps WHERE consumer_key=? AND state='ACTIVE'", key)
    if (stored) context.logAppId = stored.id
    ensure(stored?.secret_hash && sameSecret(hash(secret), stored.secret_hash), 'Invalid consumer credentials.', 401, 'invalid_credentials')
    const expires = Date.now() + 300_000
    const token = id()
    run('DELETE FROM tokens WHERE expiry<=?', Date.now())
    run('INSERT INTO tokens VALUES (?,?,?)', hash(token), stored.id, expires)
    return ok({ token, expiryDate: iso(expires), message: 'Authentication successful' })
  }, true)
  post('URLSetup/RegisterIPN', 'settings', ({ app, input, mode }) => ipnView(bank.registerIpn(app, input, mode)), true)
  read('URLSetup/GetIpnList', 'settings', ({ app }) => all('SELECT * FROM ipns WHERE app_id=? ORDER BY rowid', app.id).map(ipnView), true)
  post('Transactions/SubmitOrderRequest', 'payments', ({ app, input, mode }) => checkout(bank.submit(app, input, 'API', mode)), true)
  read('Transactions/GetTransactionStatus', 'payments', ({ app, input, mode }) =>
    transaction(bank.expire(app, bank.order(app, input.orderTrackingId ?? input.order_tracking_id)), mode === 'compat'), true)
  post('Transactions/RefundRequest', 'refunds', ({ app, input, mode }) => {
    const result = bank.refundRequest(app, input, mode)
    return mode === 'compat' ? { status: '200', message: 'Refund request accepted' } :
      ok({ refund_id: result.id, state: result.state, message: 'Refund request accepted' })
  }, true)
  post('Transactions/CancelOrder', 'payments', ({ app, input, mode }) => {
    const current = bank.cancel(app, bank.order(app, input.order_tracking_id))
    const message = 'Order ' + current.status.toLowerCase()
    return mode === 'compat' ? { status: '200', message } : ok({ ...checkout(current), state: current.status, message })
  }, true)

  read('Balance/GetBalance', 'reports', ({ app, input }) => {
    const codes = input.currency ? [currencyOf(input.currency)] : Object.keys(currencies)
    return ok({ balances: codes.map(currency => ({ currency, available: major(bank.balance(app, currency, 'merchant'), currency),
      settled: major(bank.balance(app, currency, 'settled'), currency), fees: major(bank.balance(app, currency, 'fees'), currency) })) })
  })
  read('Transactions/GetTransactions', 'reports', ({ app, input }) => ok({
    transactions: transactionList(app).filter(item => (!input.state || item.state === input.state) && (!input.currency || item.currency === input.currency)) }))
  read('Transactions/GetTransactionByReference', 'payments', ({ app, input }) => transaction(
    bank.expire(app, bank.order(app, input.merchant_reference ?? input.reference, true))))
  read('Transactions/GetRefundStatus', 'refunds', ({ app, input }) => ok({ refund: moneyRow(bank.refundStatus(app, input.refund_id)) }))
  post('Transactions/ReversePayment', 'refunds', ({ app, input }) => transaction(bank.reverse(app, bank.order(app, input.order_tracking_id))))
  post('PaymentLinks/Create', 'payments', ({ app, input }) => ok(linkView(bank.createLink(app, input, 'LINK'))))
  read('PaymentLinks/GetList', 'payments', ({ app }) => ok({ links: links(app) }))
  post('PaymentLinks/Deactivate', 'payments', ({ app, input }) => {
    const link = get('UPDATE links SET active=0 WHERE id=? AND app_id=? AND active=1 RETURNING id,kind', input.link_id ?? '', app.id)
    ensure(link, 'Active payment link was not found.', 404, 'not_found')
    bank.audit(app, app.id, 'LINK_DEACTIVATED', link.id, undefined,link.kind === 'QR' ? 'QR_DEACTIVATED' : 'LINK_DEACTIVATED')
    return ok({ link_id: input.link_id, state: 'INACTIVE' })
  })
  post('Invoices/Create', 'payments', ({ app, input }) => ok(invoiceView(app, bank.createInvoice(app, input))))
  read('Invoices/GetStatus', 'payments', ({ app, input }) => {
    const entry = get('SELECT * FROM invoices WHERE id=? AND app_id=?', input.invoice_id ?? '', app.id)
    ensure(entry, 'Invoice was not found.', 404, 'not_found')
    return ok(invoiceView(app, entry))
  })
  post('QRCode/Generate', 'payments', ({ app, input }) => ok(linkView(bank.createLink(app, input, 'QR'))))
  post('Settlements/Request', 'reports', ({ app, input }) => ok({ settlement: moneyRow(bank.settle(app, input)) }))
  read('Settlements/GetStatus', 'reports', ({ app, input }) => {
    const entry = get('SELECT * FROM settlements WHERE id=? AND app_id=?', input.settlement_id ?? '', app.id)
    ensure(entry, 'Settlement was not found.', 404, 'not_found')
    return ok({ settlement: moneyRow(entry) })
  })
  read('Settlements/GetList', 'reports', ({ app }) => ok({ settlements: settlements(app) }))
  read('PaymentMethods/GetList', 'settings', ({ app }) => ok({ methods: methods.map(name => ({ name, enabled: app.methods.split(',').includes(name) })) }))
  read('Customers/GetList', 'admin', () => ok({ customers: bank.customers() }))
  read('Subscriptions/GetList', 'payments', ({ app }) => ok({ subscriptions: bank.subscriptions(app).map(subscriptionView) }))
  for (const action of ['Pause','Resume','Cancel']) {
    post('Subscriptions/' + action, 'payments', ({ app, input }) => ok({ subscription: subscriptionView(
      bank.changeSubscription(app, input.subscription_id, action.toLowerCase(), app.id)) }))
  }
  read('Reports/Transactions', 'reports', ({ app }) => {
    const transactions = transactionList(app)
    const totals = all("SELECT o.currency, COUNT(*) count, SUM(o.amount) gross, SUM(p.fee) fees FROM orders o JOIN payments p ON p.order_id=o.id WHERE o.app_id=? AND p.confirmation IS NOT NULL GROUP BY o.currency",
      app.id).map(row => ({ ...row, gross: major(row.gross, row.currency), fees: major(row.fees, row.currency) }))
    return ok({ totals, transactions })
  })
  read('Reports/Reconciliation', 'reports', ({ app }) => ok({ journals: bank.reconciliation(app) }))
  read('IPN/GetDeliveryLogs', 'settings', ({ app }) => ok({ deliveries: inbox.logs(app.id) }))
  post('IPN/Retry', 'settings', ({ app, input }) => {
    const retry = inbox.retry(app, input.delivery_id)
    ensure(retry, 'Delivery is unavailable for replay.', 404, 'not_found')
    bank.audit(app, app.id, 'IPN_REPLAY_QUEUED', retry)
    return ok({ delivery_id: retry })
  })
  post('Sandbox/Simulate', 'sandbox', ({ app, input, context }) => {
    const original = bank.order(app, input.order_tracking_id)
    const current = bank.pay(app, original, { instrument_number:field(input.instrument_number,'Sandbox payment number',40),
      scenario:input.scenario,test_status:input.test_status,consent:input.consent })
    if (input.scenario === 'API_TIMEOUT' || current.reason === 'Payment response timed out after processing') context.http = 504
    return context.http === 504 ? { status: '504', error: { type: 'timeout', code: 'sandbox_timeout',
      message: 'The simulation timed out. Verify the order independently.' } } : transaction(current)
  })
  post('Sandbox/Reset', 'sandbox', ({ app, input }) => {
    ensure(input.confirm === 'RESET', 'Send confirm: RESET to reset this application.')
    bank.reset(app)
    return ok({ message: 'Application sandbox reset.' })
  })
  read('Sandbox/GetTestCustomers', 'sandbox', () => ok({ customers: bank.testCustomers() }))
  post('Sandbox/AdvanceTime', 'sandbox', ({ app, input }) => {
    const hours = Number(input.hours)
    ensure(Number.isInteger(hours) && hours > 0 && hours <= 24 * 366, 'Advance time by 1–8784 whole hours.')
    run('UPDATE apps SET clock_offset=clock_offset+? WHERE id=?', hours * 3_600_000, app.id)
    const updated = bank.loadApp(app.id)
    bank.audit(updated, app.id, 'SANDBOX_CLOCK_ADVANCED', app.id, { Hours:hours })
    return ok({ time: iso(nowFor(updated)), renewals_processed: bank.tick(updated) })
  })
  read('Sandbox/GetScenarios', 'sandbox', () => ok({ outcomes: paymentOutcomes, notifications: notificationRules,
    lifecycle: statusLabels, test_statuses: Object.keys(fixtureStatuses) }))
  post('Sandbox/ResolvePending', 'sandbox', ({ app, input }) => transaction(bank.resolve(app, bank.order(app, input.order_tracking_id), input)))

  function authorize(token) {
    ensure(typeof token === 'string' && token.length <= 150, 'A bearer token is required.', 401, 'invalid_token')
    const row = get('SELECT app_id FROM tokens WHERE token_hash=? AND expiry>?', hash(token), Date.now())
    ensure(row, 'Bearer token is invalid or expired.', 401, 'invalid_token')
    return bank.loadApp(row.app_id)
  }

  function handle(method, path, input, context) {
    const bare = path.replace(/^\/(?:v3|native)(?=\/api\/)/, '')
    const route = routes.get(method + ' ' + bare)
    ensure(route, 'API endpoint was not found.', 404, 'not_found')
    const mode = path.startsWith('/native/') || !route.compatibility ? 'native' : 'compat'
    const started = performance.now()
    let result
    let failure
    try {
      if (route.scope === 'admin') ensure(context.admin, 'Administrator sign-in is required.', 403, 'permission_denied')
      const fixtureAdmin = route.path === 'Sandbox/GetTestCustomers' && context.admin
      const app = route.scope && route.scope !== 'admin' && !fixtureAdmin ? (context.app || authorize(context.token)) : null
      if (app) {
        context.logAppId = app.id
        ensure(context.app || app.permissions.split(',').includes(route.scope), 'Application credentials lack this permission.', 403, 'permission_denied')
      }
      result = atomic(() => {
        const key = method === 'POST' && app && context.key && !bare.endsWith('/Reset') ? field(context.key, 'Idempotency key', 120) : null
        const fingerprint = key ? hash(JSON.stringify(stable(input))) : null
        const previous = key ? get('SELECT * FROM idempotency WHERE app_id=? AND route=? AND key=?', app.id, mode + bare, key) : null
        if (previous) {
          ensure(previous.request_hash === fingerprint, 'Idempotency key was reused with a different request.', 409, 'idempotency_conflict')
          const recorded = JSON.parse(previous.result)
          context.http = recorded.http
          return recorded.result
        }
        const output = route.fn({ app, input, mode, context })
        if (key) run('INSERT INTO idempotency VALUES (?,?,?,?,?)', app.id, mode + bare, key, fingerprint,
          JSON.stringify({ http: context.http ?? 200, result: output }))
        return output
      })
      return result
    } catch (error) {
      context.http = error.status ?? 500
      failure = { error: { code: error.status ? error.code : 'internal_error' } }
      throw error
    } finally {
      if (context.logAppId) atomic(() => {
        const entry = run('INSERT INTO api_logs(app_id,method,path,result,duration_ms,summary,created_at) VALUES (?,?,?,?,?,?,?)',
          context.logAppId, method, path, context.http ?? 200, Math.round(performance.now() - started),
          result?.error?.code || failure?.error?.code || 'Request processed', iso(Date.now()))
        run('INSERT INTO api_log_details VALUES (?,?,?)', entry.lastInsertRowid,
          JSON.stringify(scrub(input)).slice(0,3000), JSON.stringify(scrub(result ?? failure ?? null)).slice(0,3000))
      })
    }
  }
  const reference = [...routes.values()].map(({ method, path, scope, compatibility }) => ({ method, path: '/api/' + path, scope, compatibility }))
  return { handle, reference, linkView, invoiceView, refunds, settlements, invoices, links, transactionList }
}
