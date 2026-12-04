import { randomUUID } from 'node:crypto'
import { currencies, methods, iso, fixtureStatuses, recommendedFixtures } from './db.mjs'

export const day = 86_400_000
export const paymentOutcomes = ['COMPLETED','PENDING','PROCESSING','AUTHORIZED','FAILED','INVALID',
  'REJECTED','CANCELLED','EXPIRED','INSUFFICIENT_FUNDS','API_TIMEOUT']
export const notificationRules = ['NORMAL','FAIL','RETRY','DUPLICATE','DELAY','INVALID_SIGNATURE','OUT_OF_ORDER']
export const scopeNames = ['payments','refunds','settings','reports','sandbox']
export const openStates = ['INITIATED','PENDING','PROCESSING','AUTHORIZED']
export const statusLabels = [...openStates, 'COMPLETED','FAILED','INVALID','REJECTED','CANCELLED','EXPIRED',
  'REVERSED','REFUND_PENDING','REFUNDED','PARTIALLY_REFUNDED','REFUND_FAILED','DISPUTED','CHARGEBACK']

export class InputError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function ensure(condition, message, status = 400, code = 'invalid_request') {
  if (!condition) throw new InputError(status, code, message)
}

export function field(value, label, max = 100) {
  ensure(typeof value === 'string' && value.trim() && value.length <= max, label + ' is required (up to ' + max + ' characters).')
  return value.trim()
}

export function currencyOf(value) {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : ''
  ensure(Object.hasOwn(currencies,code), 'Unsupported currency.')
  return code
}

export function units(value, currency) {
  const [, whole, fraction = ''] = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value)) ?? []
  const digits = currencies[currency]
  ensure(whole !== undefined && fraction.slice(digits).replace(/0/g, '') === '', 'Enter a positive amount using ' + digits + ' currency decimal places.')
  const amount = Number(whole) * 10 ** digits + Number(fraction.slice(0, digits).padEnd(digits, '0'))
  ensure(Number.isSafeInteger(amount) && amount > 0, 'Enter a positive amount.')
  return amount
}

const currencySymbols = { '$':'USD','€':'EUR','£':'GBP' }
const billingCurrencies = {
  US:'USD',GB:'GBP',RW:'RWF',KE:'KES',UG:'UGX',TZ:'TZS',ZA:'ZAR',
  AT:'EUR',BE:'EUR',BG:'EUR',CY:'EUR',DE:'EUR',EE:'EUR',ES:'EUR',FI:'EUR',FR:'EUR',GR:'EUR',HR:'EUR',
  IE:'EUR',IT:'EUR',LT:'EUR',LU:'EUR',LV:'EUR',MT:'EUR',NL:'EUR',PT:'EUR',SI:'EUR',SK:'EUR'
}

function paymentAmount(input, billingCountry) {
  const raw = typeof input.amount === 'string' ? input.amount.trim() : input.amount
  const notation = typeof raw === 'string' && /^(?:([a-z]{3}|[$€£])\s*)?(\d{1,9}(?:\.\d{1,2})?)(?:\s*([a-z]{3}|[$€£]))?$/i.exec(raw)
  ensure(!notation || !notation[1] || !notation[3], 'Use one currency marker in the amount.')
  const marker = notation && (notation[1] || notation[3])
  const markedCurrency = marker && currencyOf(currencySymbols[marker] || marker)
  const requested = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : input.currency
  let currency = requested == null || requested === '' || requested === 'AUTO' ? null : currencyOf(requested)
  ensure(!currency || !markedCurrency || currency === markedCurrency, 'Amount currency does not match the currency field.')
  currency ||= markedCurrency
  const country = billingCountry || input.country_code
  if (!currency && country) {
    const code = typeof country === 'string' ? country.trim().toUpperCase() : ''
    ensure(Object.hasOwn(billingCurrencies,code), 'Currency could not be detected from the country. Specify the currency.')
    currency = billingCurrencies[code]
  }
  currency ||= 'RWF'
  return { currency, amount:units(notation ? notation[2] : raw,currency) }
}

export const major = (amount, currency) => amount / 10 ** currencies[currency]
const prorate = (amount, numerator, denominator) => Number(BigInt(amount) * BigInt(numerator) / BigInt(denominator))
export const nowFor = app => Date.now() + app.clock_offset
const signs = { CARD: 'card', MTN: 'mtn', AIRTEL: 'airtel' }
export const openingBalance = (currency, instrument) => {
  if (instrument.endsWith('-004')) return 0
  const base = { RWF:250000, KES:25000, UGX:750000, TZS:450000, USD:1200, ZAR:12000, EUR:1200, GBP:1000 }
  return base[currency] * 10 ** currencies[currency]
}

function nextPeriod(date, frequency, anchor) {
  const time = new Date(date)
  if (frequency === 'DAILY' || frequency === 'WEEKLY') return iso(+time + (frequency === 'DAILY' ? day : 7 * day))
  const monthStep = { MONTHLY: 1, QUARTERLY: 3, YEARLY: 12 }[frequency]
  const expected = new Date(anchor).getUTCDate()
  time.setUTCDate(1)
  time.setUTCMonth(time.getUTCMonth() + monthStep)
  const final = new Date(Date.UTC(time.getUTCFullYear(), time.getUTCMonth() + 1, 0)).getUTCDate()
  time.setUTCDate(Math.min(expected, final))
  return time.toISOString()
}

function dateInput(value, label) {
  ensure(typeof value === 'string', label + ' is required.')
  const reversed = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value)
  const ymd = reversed ? [reversed[3], reversed[2], reversed[1]].join('-') : value
  ensure(/^\d{4}-\d{2}-\d{2}$/.test(ymd), 'Use YYYY-MM-DD or DD-MM-YYYY for ' + label.toLowerCase() + '.')
  const date = new Date(ymd + 'T00:00:00Z')
  ensure(Number.isFinite(+date) && date.toISOString().startsWith(ymd), label + ' is invalid.')
  return date.toISOString()
}

export function engine(store, config, emailAudit) {
  const { get, all, run, atomic } = store
  function audit(app, actor, event, reference = null, details, emailEvent = event) {
    const date = iso(app ? nowFor(app) : Date.now())
    const entry = run('INSERT INTO audit(app_id,actor,event,reference,created_at) VALUES (?,?,?,?,?)',
      app?.id ?? null, actor, event, reference, date)
    if (emailEvent) emailAudit?.(entry.lastInsertRowid,app,actor,emailEvent,reference,date,details)
    return entry
  }
  const orderDetails = entry => ({ 'Merchant reference':entry.reference,
    Amount:`${entry.currency} ${major(entry.amount,entry.currency).toFixed(currencies[entry.currency])}` })
  function loadApp(id, active = true) {
    const app = get('SELECT a.*, m.name merchant_name, m.fee_bps, m.payment_limit FROM apps a JOIN merchants m ON m.id=a.merchant_id WHERE a.id=?', id ?? '')
    ensure(app && (!active || app.state === 'ACTIVE'), 'Application is unavailable.', 404, 'not_found')
    return app
  }
  const journal = (app, currency, kind, reference, entries, time) => {
    ensure(entries.reduce((sum, [, amount]) => sum + amount, 0) === 0, 'Journal entry is out of balance.', 500)
    const journalId = randomUUID()
    run('INSERT INTO journal VALUES (?,?,?,?,?,?)', journalId, app.id, currency, kind, reference, iso(time))
    for (const [account, amount] of entries) {
      if (amount) run('INSERT INTO ledger(journal_id,account,amount) VALUES (?,?,?)', journalId, account, amount)
    }
    return journalId
  }
  const delta = (app, currency, account) => get(
    'SELECT COALESCE(SUM(l.amount),0) balance FROM ledger l JOIN journal j ON j.id=l.journal_id WHERE j.app_id=? AND j.currency=? AND l.account=?',
    app.id, currency, account
  ).balance
  const balance = (app, currency, account) => delta(app, currency, account) + (account.startsWith('instrument:') ? openingBalance(currency, account) : 0)

  function normalizeUrl(value, notification = false) {
    if (notification && value === 'local') return 'local'
    const raw = field(value, 'URL', 2048)
    let url
    try { url = new URL(raw) } catch { throw new InputError(400, 'invalid_url', 'Enter an absolute HTTPS URL.') }
    ensure(!url.username && !url.password && (url.protocol === 'https:' || (!notification && url.origin === config.origin)), 'Use HTTPS or a callback on this sandbox.')
    ensure(!notification || config.webhookOrigins.has(url.origin), 'Use the sandbox inbox or an HTTPS origin configured in VBANK_WEBHOOK_ORIGINS.')
    return url.href
  }

  const ipn = (app, id) => get('SELECT * FROM ipns WHERE app_id=? AND id=? AND active=1', app.id, id ?? '')
  function defaultIpn(app, notify = true) {
    const existing = get("SELECT * FROM ipns WHERE app_id=? AND active=1 ORDER BY (url='local') DESC,rowid LIMIT 1", app.id)
    if (existing) return existing.id
    return registerIpn(app, { url: 'local', ipn_notification_type: 'POST' }, 'compat',notify).id
  }

  function registerIpn(app, input, mode, notify = true) {
    const url = normalizeUrl(input.url, true)
    const method = input.ipn_notification_type
    ensure(['GET','POST'].includes(method), 'Choose GET or POST for notification delivery.')
    const existing = get('SELECT * FROM ipns WHERE app_id=? AND url=? AND method=? AND mode=? AND active=1', app.id, url, method, mode)
    if (existing) return existing
    const ipnId = randomUUID()
    run('INSERT INTO ipns VALUES (?,?,?,?,?,1)', ipnId, app.id, url, method, mode)
    audit(app, app.id, 'IPN_REGISTERED', ipnId, undefined,notify ? 'IPN_REGISTERED' : null)
    return ipn(app, ipnId)
  }

  function submit(app, input, source, mode = 'native', time = nowFor(app)) {
    const reference = field(input.id, 'Merchant reference', 50)
    ensure(/^[a-zA-Z0-9_.:-]+$/.test(reference), 'The merchant reference contains unsupported characters.')
    ensure(!get('SELECT id FROM orders WHERE app_id=? AND reference=?', app.id, reference), 'This merchant reference is already in use.', 409, 'duplicate_reference')
    const description = field(input.description, 'Description')
    const external = source === 'API'
    const callback = input.callback_url || app.callback_url || null
    ensure(!external || callback, 'A callback URL is required.')
    const notification = input.notification_id || (!external ? defaultIpn(app) : '')
    ensure(ipn(app, notification), 'An active notification ID belonging to this application is required.')
    const redirect = input.redirect_mode || 'TOP_WINDOW'
    ensure(['TOP_WINDOW','PARENT_WINDOW'].includes(redirect), 'Invalid redirect mode.')
    const billing = input.billing_address ?? {}
    ensure(billing && typeof billing === 'object' && !Array.isArray(billing), 'Billing address must be an object.')
    const billingKeys = ['email_address','phone_number','country_code','first_name','middle_name','last_name','line_1','line_2','city','state','postal_code','zip_code']
    const billingAddress = Object.fromEntries(billingKeys.filter(key => billing[key] !== undefined).map(key => [key, field(String(billing[key]), key, 160)]))
    const { currency,amount } = paymentAmount(input,billingAddress.country_code)
    ensure(amount <= app.payment_limit, 'The amount exceeds the sandbox payment limit.')
    ensure(!external || billingAddress.email_address || billingAddress.phone_number, 'A billing email or phone number is required.')
    const billingUser = billingAddress.email_address && store.findUserByEmail(billingAddress.email_address.toLowerCase())
    const customerHint = input.customer_id || (billingUser?.role === 'customer' ? billingUser.id : null)
    ensure(!customerHint || get('SELECT id FROM customers WHERE id=?', customerHint), 'Unknown test customer.')
    const orderId = randomUUID()
    run('INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', orderId, app.id, reference, amount,
      currency, description, notification, callback ? normalizeUrl(callback) : null,
      input.cancellation_url ? normalizeUrl(input.cancellation_url) : null, redirect,
      input.branch ? field(input.branch, 'Branch') : null, JSON.stringify(billingAddress), 'INITIATED',
      source, customerHint, iso(time), iso(time + 30 * 60_000))
    if (input.subscription_details) {
      const details = input.subscription_details
      const account = field(input.account_number, 'Subscription account number', 50)
      const start = dateInput(details.start_date, 'Start date')
      const end = iso(Date.parse(dateInput(details.end_date, 'End date')) + day - 1)
      const frequencies = ['DAILY','WEEKLY','MONTHLY','YEARLY', ...(mode === 'native' ? ['QUARTERLY'] : [])]
      ensure(frequencies.includes(details.frequency), 'Unsupported subscription frequency.')
      ensure(end > start && Date.parse(end) > time, 'Subscription must end after the start date and current sandbox time.')
      run('INSERT INTO subscriptions(id,order_id,account_number,frequency,start_at,end_at,next_at) VALUES (?,?,?,?,?,?,?)',
        randomUUID(), orderId, account, details.frequency, start, end, start)
    }
    const created = order(app, orderId)
    audit(app, app.id, 'ORDER_CREATED', orderId, orderDetails(created), ['INVOICE','RECURRING'].includes(source) ? null : 'ORDER_CREATED')
    if (input.subscription_details) audit(app, app.id, 'SUBSCRIPTION_CREATED', orderId, orderDetails(created))
    return created
  }

  const orderColumns = 'o.*, p.instrument_id, p.status payment_state, p.confirmation, p.fee, p.reason, i.method, i.label instrument_label, i.customer_id, u.name customer_name, s.account_number subscription_account, s.id subscription_id'
  const orderJoins = 'FROM orders o LEFT JOIN payments p ON p.order_id=o.id LEFT JOIN instruments i ON i.id=p.instrument_id LEFT JOIN users u ON u.id=i.customer_id' +
    ' LEFT JOIN renewal_orders r ON r.order_id=o.id LEFT JOIN subscriptions s ON r.subscription_id=s.id'
  function order(app, orderId, byReference = false) {
    const found = get('SELECT ' + orderColumns + ' ' + orderJoins + ' WHERE o.app_id=? AND o.' +
      (byReference ? 'reference' : 'id') + '=?', app.id, orderId ?? '')
    ensure(found, 'Order was not found.', 404, 'not_found')
    return found
  }

  function listOrders({ appId, customerId, limit = 200 } = {}) {
    return all('SELECT ' + orderColumns + ',a.name app_name,m.name merchant_name ' + orderJoins +
      ' JOIN apps a ON a.id=o.app_id JOIN merchants m ON m.id=a.merchant_id' +
      ' WHERE (? IS NULL OR o.app_id=?) AND (? IS NULL OR i.customer_id=? OR o.customer_hint=?) ORDER BY o.created_at DESC,o.rowid DESC LIMIT ?',
      appId ?? null, appId ?? null, customerId ?? null, customerId ?? null, customerId ?? null, limit)
  }

  function queue(app, order, event, time = nowFor(app)) {
    if (!order.ipn_id) return
    const rule = app.notification_rule
    const delay = rule === 'DELAY' || (rule === 'OUT_OF_ORDER' && openStates.includes(order.status)) ? 120_000 : 0
    const snapshot = JSON.stringify({ event_id: randomUUID(), order_tracking_id: order.id, merchant_reference: order.reference,
      order_status: order.status, payment_status: order.payment_state ?? null, event,
      ...(order.subscription_account ? { account_reference: order.subscription_account } : {}) })
    for (let i = 0; i < (rule === 'DUPLICATE' ? 2 : 1); i++) {
      run('INSERT INTO notifications VALUES (?,?,?,?,?,?,?, ?,0,?,?)',
        randomUUID(), app.id, order.id, order.ipn_id, event, snapshot, rule, 'QUEUED', iso(time + delay + i * 1000), iso(time))
    }
  }

  function updatePayment(app, original, instrument, state, time, reason = null, event = 'PAYMENT_CHANGED') {
    let confirmation = null
    let fee = 0
    if (state === 'COMPLETED') {
      const account = 'instrument:' + instrument.id
      if (balance(app, original.currency, account) < original.amount) {
        state = 'FAILED'
        reason = 'Insufficient virtual balance'
      } else {
        confirmation = 'VB-' + signs[instrument.method].toUpperCase() + '-' + randomUUID().slice(0, 18).toUpperCase()
        fee = prorate(original.amount, app.fee_bps, 10000)
        journal(app, original.currency, 'PAYMENT', original.id,
          [[account, -original.amount], ['merchant', original.amount - fee], ['fees', fee]], time)
      }
    }
    run('INSERT INTO payments VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(order_id) DO UPDATE SET status=excluded.status,' +
      'confirmation=excluded.confirmation,fee=excluded.fee,reason=excluded.reason,updated_at=excluded.updated_at',
      original.id, instrument.id, state, confirmation, fee, reason, iso(time), iso(time))
    run('UPDATE orders SET status=? WHERE id=?', state, original.id)
    const current = order(app, original.id)
    queue(app, current, event, time)
    audit(app, instrument.customer_id, event + '_' + state, original.id, orderDetails(current))
    return current
  }

  function expire(app, original, time = nowFor(app)) {
    if (openStates.includes(original.status) && Date.parse(original.expires_at) <= time) {
      run("UPDATE orders SET status='EXPIRED' WHERE id=?", original.id)
      run("UPDATE payments SET status='EXPIRED',updated_at=? WHERE order_id=?", iso(time), original.id)
      const current = order(app, original.id)
      queue(app, current, 'ORDER_EXPIRED', time)
      audit(app, 'system', 'ORDER_EXPIRED', original.id, orderDetails(current))
      return current
    }
    return original
  }

  function pay(app, original, input, actor = null, time = nowFor(app), event = 'PAYMENT_CHANGED') {
    const prior = expire(app, original, time)
    if (prior.status === 'EXPIRED') return prior
    ensure(prior.status === 'INITIATED', 'This checkout already has a payment attempt.', 409, 'order_closed')
    const entered = input.instrument_number ? field(input.instrument_number, 'Sandbox payment number', 40).toUpperCase() : null
    const supplied = entered && /^[\d\s-]+$/.test(entered) ? entered.replace(/[\s-]/g,'') : entered
    const alias = supplied ? get('SELECT instrument_id FROM fixture_number_aliases WHERE number=?',supplied)?.instrument_id : null
    const instrument = get('SELECT i.*,f.status fixture_status FROM instruments i JOIN fixture_statuses f ON f.customer_id=i.customer_id' +
      ' JOIN fixture_numbers n ON n.instrument_id=i.id WHERE ' + (supplied && !alias ? 'n.number=?' : 'i.id=?'), alias || supplied || input.instrument_id || '')
    ensure(instrument && (!input.method || input.method === instrument.method), 'Enter a valid sandbox number for the selected payment method.')
    ensure(!actor || actor.role !== 'customer' || actor.id === instrument.customer_id, 'This instrument belongs to another customer.', 403)
    ensure(!prior.customer_hint || prior.customer_hint === instrument.customer_id, 'This checkout is assigned to another test customer.', 403)
    ensure(app.methods.split(',').includes(instrument.method), 'This payment method is disabled.')
    const subscription = get('SELECT * FROM subscriptions WHERE order_id=?', prior.id)
    if (subscription) {
      ensure(instrument.method === 'CARD', 'Recurring payments require a test card.')
      ensure(input.consent === true, 'Customer consent is required for recurring charges.')
      ensure(Date.parse(subscription.end_at) > time, 'This subscription has expired.')
    }
    if (input.test_status !== undefined && input.test_status !== null) {
      ensure(Object.hasOwn(fixtureStatuses,input.test_status), 'Unknown fixture status.')
      ensure(!input.scenario || input.scenario === 'DEFAULT', 'Choose a fixture status or a simulation outcome.')
    }
    const fixture = input.test_status ?? (((!input.scenario || input.scenario === 'DEFAULT') && app.scenario === 'DEFAULT') ? instrument.fixture_status : null)
    const captureFixtures = ['SUCCESS','REVERSED','REFUNDED','PARTIALLY_REFUNDED','CAPTURED','SETTLED','REFUND_PENDING','DISPUTED','CHARGEBACK']
    if (fixture === 'INITIATED') return prior
    const defaultOutcome = captureFixtures.includes(fixture) ? 'COMPLETED' :
      ({ DECLINED:'REJECTED',ON_HOLD:'PENDING' }[fixture] ?? fixture ?? 'COMPLETED')
    const scenario = fixture ? defaultOutcome : input.scenario && input.scenario !== 'DEFAULT' ?
      input.scenario : app.scenario !== 'DEFAULT' ? app.scenario : defaultOutcome
    ensure(paymentOutcomes.includes(scenario), 'Unknown simulation outcome.')
    const chosen = scenario === 'API_TIMEOUT' ? 'COMPLETED' : scenario === 'INSUFFICIENT_FUNDS' ? 'FAILED' : scenario
    ensure(chosen !== 'AUTHORIZED' || fixture === 'AUTHORIZED' || instrument.method === 'CARD', 'Use the AUTHORIZED test status to simulate a wallet authorization.')
    ensure(fixture !== 'PARTIALLY_REFUNDED' || prior.amount >= 2, 'Use at least two minor units for a partial refund fixture.')
    if (fixture === 'CAPTURED') updatePayment(app, prior, instrument, 'AUTHORIZED', time, null, event)
    const paid = updatePayment(app, prior, instrument, chosen, time,
      fixture === 'ON_HOLD' ? 'Payment on hold for review' : scenario === 'INSUFFICIENT_FUNDS' ? 'Insufficient virtual balance' :
        scenario === 'API_TIMEOUT' ? 'Payment response timed out after processing' : null, event)
    if (subscription) {
      run('UPDATE subscriptions SET instrument_id=?,consented_at=? WHERE id=?', instrument.id, iso(time), subscription.id)
      if (paid.status === 'COMPLETED') activateSubscription(app, subscription, paid, time)
    }
    if (paid.status !== 'COMPLETED') return paid
    if (fixture === 'REVERSED') return reverse(app, paid)
    if (fixture === 'SETTLED' && paid.amount > paid.fee) {
      settle(app, { currency:paid.currency, amount:major(paid.amount - paid.fee,paid.currency) })
    }
    if (['REFUNDED','PARTIALLY_REFUNDED','REFUND_PENDING'].includes(fixture)) {
      const amount = fixture === 'PARTIALLY_REFUNDED' ? Math.floor(paid.amount / 2) : paid.amount
      const refund = refundRequest(app, { confirmation_code:paid.confirmation, amount:major(amount,paid.currency),
        username:'Sandbox fixture',remarks:'Simulated refund' }, 'native', true)
      if (fixture !== 'REFUND_PENDING') decideRefund(app, refund.id, 'approve', 'fixture')
    }
    if (fixture === 'DISPUTED' || fixture === 'CHARGEBACK') {
      dispute(app, paid, { reason:'Simulated dispute' }, 'fixture')
      if (fixture === 'CHARGEBACK') dispute(app, paid, { decision:'chargeback' }, 'fixture')
    }
    return order(app, paid.id)
  }

  function activateSubscription(app, subscription, payment, time) {
    const next = subscription.start_at > iso(time) ? subscription.start_at : nextPeriod(iso(time), subscription.frequency, subscription.start_at)
    run("UPDATE subscriptions SET state='ACTIVE',next_at=? WHERE id=?", next, subscription.id)
    audit(app, app.id, 'SUBSCRIPTION_ACTIVATED', subscription.id, orderDetails(payment))
  }

  function resolve(app, original, input) {
    const prior = expire(app, original)
    if (prior.status === 'EXPIRED') return prior
    ensure(['PENDING','PROCESSING','AUTHORIZED'].includes(prior.status) && prior.instrument_id, 'Order has no pending payment.', 409)
    ensure(['COMPLETED','FAILED','REJECTED'].includes(input.scenario), 'Choose COMPLETED, FAILED, or REJECTED.')
    const current = updatePayment(app, prior, get('SELECT * FROM instruments WHERE id=?', prior.instrument_id), input.scenario, nowFor(app))
    const subscription = get('SELECT * FROM subscriptions WHERE order_id=? AND consented_at IS NOT NULL', prior.id)
    if (subscription && current.status === 'COMPLETED') activateSubscription(app, subscription, current, nowFor(app))
    return current
  }

  function cancel(app, original, actor = app.id) {
    const prior = expire(app, original)
    if (prior.status === 'EXPIRED') return prior
    ensure(['INITIATED','PENDING','FAILED'].includes(prior.status), 'Only unpaid, pending, or failed orders can be cancelled.', 409)
    const time = nowFor(app)
    run("UPDATE orders SET status='CANCELLED' WHERE id=?", prior.id)
    run("UPDATE payments SET status='CANCELLED',updated_at=? WHERE order_id=?", iso(time), prior.id)
    const updated = order(app, prior.id)
    queue(app, updated, 'ORDER_CANCELLED', time)
    audit(app, actor, 'ORDER_CANCELLED', prior.id, orderDetails(updated))
    return updated
  }

  function refundRequest(app, input, mode, fixture = false) {
    const confirmation = field(input.confirmation_code, 'Payment confirmation code')
    const entry = get('SELECT o.id FROM orders o JOIN payments p ON p.order_id=o.id WHERE o.app_id=? AND p.confirmation=?', app.id, confirmation)
    ensure(entry, 'Payment was not found.', 404, 'not_found')
    const paid = order(app, entry.id)
    ensure(['COMPLETED','PARTIALLY_REFUNDED','REFUND_FAILED'].includes(paid.payment_state), 'Only a completed payment can be refunded.', 409)
    const amount = units(input.amount, paid.currency)
    const prior = all('SELECT * FROM refunds WHERE order_id=?', paid.id)
    if (mode === 'compat') {
      ensure(prior.length === 0, 'Compatibility mode allows one refund request per payment.', 409)
      ensure(paid.method === 'CARD' || amount === paid.amount, 'Mobile money requires a full refund.')
    } else {
      ensure(prior.every(refund => refund.mode !== 'compat'), 'This payment already has a compatibility-mode refund.', 409)
      const policy = fixture ? null : get('SELECT * FROM refund_policies WHERE app_id=?', app.id)
      if (policy?.mobile_partial === 0) ensure(paid.method === 'CARD' || amount === paid.amount, 'The application requires full mobile refunds.')
      if (policy?.multiple_refunds === 0) ensure(!prior.length, 'The application allows one refund per payment.', 409)
    }
    const committed = prior.filter(refund => refund.state !== 'REFUND_FAILED').reduce((total, refund) => total + refund.amount, 0)
    ensure(amount <= paid.amount - committed, 'Refund exceeds the available payment amount.')
    const refund = randomUUID()
    const time = iso(nowFor(app))
    run('INSERT INTO refunds VALUES (?,?,?,?,?,?,?,?,?)', refund, paid.id, amount, 'REFUND_PENDING', mode,
      field(input.username, 'Requested by'), field(input.remarks, 'Refund reason', 200), time, time)
    audit(app, app.id, 'REFUND_REQUESTED', refund, orderDetails({ ...paid,amount }))
    queue(app, paid, 'REFUND_PENDING')
    return refundStatus(app, refund)
  }

  function refundStatus(app, id) {
    const result = get('SELECT r.*,o.reference,o.currency FROM refunds r JOIN orders o ON o.id=r.order_id WHERE o.app_id=? AND r.id=?', app.id, id ?? '')
    ensure(result, 'Refund was not found.', 404, 'not_found')
    return result
  }

  function returnFunds(app, paid, amount, prior, kind, reference) {
    const total = prior + amount
    const fee = prorate(paid.fee, total, paid.amount) - prorate(paid.fee, prior, paid.amount)
    ensure(balance(app, paid.currency, 'merchant') >= amount - fee, 'Merchant has insufficient available balance.', 409)
    journal(app, paid.currency, kind, reference,
      [['merchant', fee - amount], ['fees', -fee], ['instrument:' + paid.instrument_id, amount]], nowFor(app))
  }

  function decideRefund(app, refundId, decision, actor) {
    const refund = refundStatus(app, refundId)
    ensure(refund.state === 'REFUND_PENDING', 'This refund has already been processed.', 409)
    ensure(['approve','reject'].includes(decision), 'Choose approve or reject.')
    const paid = order(app, refund.order_id)
    const prior = get("SELECT COALESCE(SUM(amount),0) total FROM refunds WHERE order_id=? AND state='REFUNDED'", paid.id).total
    const success = decision === 'approve'
    if (success) {
      ensure(['COMPLETED','PARTIALLY_REFUNDED','REFUND_FAILED'].includes(paid.payment_state), 'Payment is no longer eligible for a refund.', 409)
      returnFunds(app, paid, refund.amount, prior, 'REFUND', refund.id)
    }
    const status = success ? (prior + refund.amount === paid.amount ? 'REFUNDED' : 'PARTIALLY_REFUNDED') :
      (prior ? 'PARTIALLY_REFUNDED' : ['COMPLETED','REFUND_FAILED'].includes(paid.payment_state) ? 'REFUND_FAILED' : paid.payment_state)
    const time = iso(nowFor(app))
    run('UPDATE payments SET status=?,updated_at=? WHERE order_id=?', status, time, paid.id)
    run('UPDATE refunds SET state=?,updated_at=? WHERE id=?', success ? 'REFUNDED' : 'REFUND_FAILED', time, refundId)
    queue(app, order(app, paid.id), success ? status : 'REFUND_FAILED')
    audit(app, actor, success ? 'REFUND_APPROVED' : 'REFUND_REJECTED', refund.id, orderDetails({ ...paid,amount:refund.amount }))
    return refundStatus(app, refundId)
  }

  function dispute(app, paid, input, actor) {
    const decision = input.decision
    const existing = get('SELECT * FROM disputes WHERE order_id=?', paid.id)
    const time = iso(nowFor(app))
    if (!decision) {
      ensure(paid.payment_state === 'COMPLETED' && !existing && !get(
        "SELECT id FROM refunds WHERE order_id=? AND state='REFUND_PENDING'", paid.id), 'Payment is unavailable for dispute.', 409)
      const disputeId = randomUUID()
      run('INSERT INTO disputes VALUES (?,?,?,?,?,?)', disputeId, paid.id, 'DISPUTED', field(input.reason, 'Dispute reason', 250), time, time)
    } else {
      ensure(existing?.state === 'DISPUTED' && ['dismiss','chargeback'].includes(decision), 'Open dispute was not found.', 409)
      if (decision === 'chargeback') returnFunds(app, paid, paid.amount, 0, 'CHARGEBACK', existing.id)
      run('UPDATE disputes SET state=?,updated_at=? WHERE id=?', decision === 'chargeback' ? 'CHARGEBACK' : 'DISMISSED', time, existing.id)
    }
    const state = !decision ? 'DISPUTED' : decision === 'chargeback' ? 'CHARGEBACK' : 'COMPLETED'
    run('UPDATE payments SET status=?,updated_at=? WHERE order_id=?', state, time, paid.id)
    queue(app, order(app, paid.id), state)
    audit(app, actor, state, paid.id, orderDetails(paid), decision === 'dismiss' ? 'DISPUTE_DISMISSED' : state)
    return get('SELECT * FROM disputes WHERE order_id=?', paid.id)
  }

  function reverse(app, paid) {
    ensure(paid.payment_state === 'COMPLETED' && !get("SELECT id FROM refunds WHERE order_id=? AND state='REFUND_PENDING'", paid.id),
      'Only a completed payment with no pending refund can be reversed.', 409)
    returnFunds(app, paid, paid.amount, 0, 'REVERSAL', paid.id)
    run("UPDATE payments SET status='REVERSED',updated_at=? WHERE order_id=?", iso(nowFor(app)), paid.id)
    run("UPDATE orders SET status='REVERSED' WHERE id=?", paid.id)
    const result = order(app, paid.id)
    queue(app, result, 'PAYMENT_REVERSED')
    audit(app, app.id, 'PAYMENT_REVERSED', paid.id, orderDetails(result))
    return result
  }

  function createLink(app, input, kind) {
    const linkId = randomUUID()
    const { currency,amount } = paymentAmount(input)
    ensure(amount <= app.payment_limit, 'The amount exceeds the sandbox payment limit.')
    run('INSERT INTO links VALUES (?,?,?,?,?,1,?,?)', linkId, app.id, field(input.title || input.description, 'Title'), amount, currency, kind, iso(nowFor(app)))
    audit(app, app.id, 'LINK_CREATED', linkId, orderDetails({ currency,amount }), kind === 'QR' ? 'QR_CREATED' : 'LINK_CREATED')
    return get('SELECT * FROM links WHERE id=?', linkId)
  }

  function redeemLink(link, customerId = null) {
    const app = loadApp(link.app_id)
    return submit(app, { id: 'LINK-' + randomUUID(), currency: link.currency, amount: major(link.amount, link.currency),
      description: link.title, customer_id: customerId }, link.kind)
  }

  function createInvoice(app, input) {
    const recipient = field(input.recipient || input.email, 'Recipient email', 160)
    ensure(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient), 'Enter a recipient email address.')
    const invoiceId = randomUUID()
    const due = input.due_date ? iso(Date.parse(dateInput(input.due_date, 'Due date')) + day - 1) : null
    ensure(!due || Date.parse(due) > nowFor(app), 'Invoice due date must be in the future.')
    const payment = submit(app, { ...input, id:input.id || 'INV-' + randomUUID(),
      billing_address:{ ...input.billing_address,email_address:recipient } }, 'INVOICE')
    const expiry = due ?? iso(nowFor(app) + 30 * day)
    run('UPDATE orders SET expires_at=? WHERE id=?', expiry, payment.id)
    run('INSERT INTO invoices VALUES (?,?,?,?,?)', invoiceId, app.id, payment.id, recipient, due)
    audit(app, app.id, 'INVOICE_CREATED', invoiceId, orderDetails(payment))
    return get('SELECT * FROM invoices WHERE id=?', invoiceId)
  }

  function settle(app, input) {
    const currency = currencyOf(input.currency)
    const amount = units(input.amount, currency)
    ensure(balance(app, currency, 'merchant') >= amount, 'Settlement exceeds available balance.', 409)
    const settlement = randomUUID()
    const time = nowFor(app)
    journal(app, currency, 'SETTLEMENT', settlement, [['merchant', -amount], ['settled', amount]], time)
    run('INSERT INTO settlements VALUES (?,?,?,?,?,?)', settlement, app.id, amount, currency, 'COMPLETED', iso(time))
    audit(app, app.id, 'SETTLEMENT_COMPLETED', settlement, orderDetails({ currency,amount }))
    return get('SELECT * FROM settlements WHERE id=?', settlement)
  }

  const subsQuery = 'SELECT s.*,o.reference,o.app_id,o.amount,o.currency,i.customer_id FROM subscriptions s JOIN orders o ON o.id=s.order_id LEFT JOIN instruments i ON i.id=s.instrument_id'
  function subscriptions(app, customerId = null) {
    return all(subsQuery + ' WHERE (? IS NULL OR o.app_id=?) AND (? IS NULL OR i.customer_id=?) ORDER BY o.created_at DESC',
      app?.id ?? null, app?.id ?? null, customerId, customerId)
  }

  function changeSubscription(app, subId, action, actor, customerId = null) {
    const sub = subscriptions(app, customerId).find(entry => entry.id === subId)
    ensure(sub, 'Subscription was not found.', 404, 'not_found')
    const allowed = { pause: ['ACTIVE'], resume: ['PAUSED'], cancel: ['ACTIVE','PAUSED','AWAITING_CONSENT'] }
    ensure(allowed[action]?.includes(sub.state), 'Subscription cannot make that transition.', 409)
    const state = { pause: 'PAUSED', resume: 'ACTIVE', cancel: 'CANCELLED' }[action]
    if (action === 'resume' && (sub.retry_at || sub.next_at) < iso(nowFor(app))) {
      const now = iso(nowFor(app))
      let next = sub.period_at || sub.next_at
      while (next < now && next <= sub.end_at) next = nextPeriod(next, sub.frequency, sub.start_at)
      run('UPDATE subscriptions SET state=?,next_at=?,period_at=NULL,retry_at=NULL,attempts=0 WHERE id=?', state, next, sub.id)
    } else {
      run('UPDATE subscriptions SET state=? WHERE id=?', state, sub.id)
    }
    if (action === 'cancel' && sub.state === 'AWAITING_CONSENT') {
      const initial = order(app, sub.order_id)
      if (initial.status === 'INITIATED') cancel(app, initial, actor)
    }
    audit(app, actor, 'SUBSCRIPTION_' + state, sub.id)
    return subscriptions(app, customerId).find(entry => entry.id === sub.id)
  }

  function renew(app, time) {
    let processed = 0
    for (const sub of subscriptions(app)) {
      if (!['ACTIVE','PAUSED','AWAITING_CONSENT'].includes(sub.state)) continue
      let period = sub.period_at || sub.next_at
      let due = sub.retry_at || period
      let attempts = sub.attempts
      if (sub.state === 'ACTIVE') {
        const original = order(app, sub.order_id)
        while (processed < 100 && Date.parse(due) <= time && due <= sub.end_at) {
          const billedAt = Date.parse(due)
          const billed = submit(app, { id: 'REN-' + randomUUID(), currency: original.currency,
            amount: major(original.amount, original.currency), description: 'Renewal · ' + original.description.slice(0, 88),
            notification_id: ipn(app, original.ipn_id) ? original.ipn_id : defaultIpn(app) }, 'RECURRING', 'native', billedAt)
          run('INSERT INTO renewal_orders VALUES (?,?)', billed.id, sub.id)
          const fixtureFailure = sub.instrument_id.endsWith('-042') && attempts === 0
          const outcome = fixtureFailure ? 'FAILED' : 'COMPLETED'
          const paid = updatePayment(app, billed, get('SELECT * FROM instruments WHERE id=?', sub.instrument_id),
            outcome, billedAt, fixtureFailure ? 'Simulated renewal decline' : null, 'RECURRING_PAYMENT')
          processed++
          if (paid.status !== 'COMPLETED' && attempts < 2 && iso(billedAt + day) <= sub.end_at) {
            attempts++
            due = iso(billedAt + day)
            run('UPDATE subscriptions SET period_at=?,retry_at=?,attempts=?,last_order_id=? WHERE id=?', period, due, attempts, billed.id, sub.id)
            continue
          }
          period = nextPeriod(period, sub.frequency, sub.start_at)
          due = period
          attempts = 0
          run('UPDATE subscriptions SET next_at=?,period_at=NULL,retry_at=NULL,attempts=0,last_order_id=? WHERE id=?', period, billed.id, sub.id)
        }
      }
      if (time > Date.parse(sub.end_at) && (sub.state !== 'ACTIVE' || due > sub.end_at)) {
        run("UPDATE subscriptions SET state='EXPIRED' WHERE id=?", sub.id)
        audit(app, 'system', 'SUBSCRIPTION_EXPIRED', sub.id)
      }
    }
    return processed
  }

  function tick(app) {
    const time = nowFor(app)
    for (const entry of all("SELECT id FROM orders WHERE app_id=? AND expires_at<=? AND status IN ('INITIATED','PENDING','PROCESSING','AUTHORIZED') LIMIT 200", app.id, iso(time))) {
      expire(app, order(app, entry.id), time)
    }
    return renew(app, time)
  }

  function reset(app) {
    for (const table of ['idempotency','settlements','journal','links','api_logs','orders']) {
      run('DELETE FROM ' + table + ' WHERE app_id=?', app.id)
    }
    run("UPDATE apps SET clock_offset=0,scenario='DEFAULT',notification_rule='NORMAL' WHERE id=?", app.id)
    audit(app, app.id, 'SANDBOX_RESET')
  }

  const customers = () => all("SELECT 'CUST'||substr(c.id,5) id,u.name,f.status state,c.bank_account,e.address test_email," +
    " MAX(CASE WHEN i.method='CARD' THEN n.number END) virtual_card_number," +
    " MAX(CASE WHEN i.method='MTN' THEN n.number END) mtn_number," +
    " MAX(CASE WHEN i.method='AIRTEL' THEN n.number END) airtel_number," +
    " MAX(CASE WHEN i.method='CARD' THEN i.label END) card_network" +
    ' FROM customers c JOIN users u ON u.id=c.id JOIN user_test_emails e ON e.user_id=u.id JOIN fixture_statuses f ON f.customer_id=c.id' +
    ' JOIN instruments i ON i.customer_id=c.id JOIN fixture_numbers n ON n.instrument_id=i.id' +
    ' GROUP BY c.id ORDER BY c.id').map(customer => {
    const [profile,purpose] = recommendedFixtures[customer.id] ?? ['Active customer',fixtureStatuses[customer.state]]
    return { ...customer, profile, purpose, description:fixtureStatuses[customer.state] }
  })
  const testCustomers = () => customers().map(({name,bank_account,test_email,...fixture}) => fixture)
  const testCards = () => all("SELECT d.card_id id,'CUST'||substr(i.customer_id,5) customer_id," +
    ' d.cardholder,d.card_type,i.label network,n.number card_number,d.expiry,d.cvv,d.currency' +
    ' FROM virtual_card_details d JOIN instruments i ON i.id=d.instrument_id JOIN fixture_numbers n ON n.instrument_id=i.id' +
    ' ORDER BY d.card_id')
  function reconciliation(app) {
    return all('SELECT j.id,j.currency,j.kind,j.reference,j.created_at, SUM(l.amount) AS difference,' +
      ' SUM(CASE WHEN l.amount>0 THEN l.amount ELSE 0 END) AS credits, -SUM(CASE WHEN l.amount<0 THEN l.amount ELSE 0 END) AS debits' +
      ' FROM journal j JOIN ledger l ON l.journal_id=j.id WHERE (? IS NULL OR j.app_id=?) GROUP BY j.id ORDER BY j.created_at DESC LIMIT 500',
      app?.id ?? null, app?.id ?? null)
  }

  return { audit, loadApp, journal, balance, normalizeUrl, ipn, defaultIpn, registerIpn, submit, order, listOrders,
    queue, expire, pay, resolve, cancel, refundRequest, refundStatus, decideRefund, dispute, reverse, createLink, redeemLink,
    createInvoice, settle, subscriptions, changeSubscription, tick, reset, customers, testCustomers, testCards, reconciliation }
}

export function extendedState(order) {
  return order.payment_state || order.status
}

export function orderResult(order, origin) {
  return { order_tracking_id: order.id, merchant_reference: order.reference,
    redirect_url: origin + '/checkout/' + order.id, currency:order.currency, amount:major(order.amount,order.currency), error: null, status: '200' }
}

export function callbackUrl(order) {
  const raw = order.status === 'CANCELLED' ? (order.cancellation_url || order.callback_url) : order.callback_url
  if (!raw) return null
  const url = new URL(raw)
  url.searchParams.set('OrderTrackingId', order.id)
  url.searchParams.set('OrderMerchantReference', order.reference)
  url.searchParams.set('OrderNotificationType', 'CALLBACKURL')
  return url.href
}

export function transaction(order, compatible = false) {
  const state = extendedState(order)
  const completed = ['COMPLETED','PARTIALLY_REFUNDED','REFUND_FAILED','DISPUTED'].includes(state)
  const reversed = ['REVERSED','REFUNDED','CHARGEBACK'].includes(state)
  const failed = ['FAILED','CANCELLED','REJECTED','EXPIRED'].includes(state)
  const code = completed ? 1 : reversed ? 3 : failed ? 2 : 0
  const result = {
    payment_method: order.method ?? '', amount: major(order.amount, order.currency), created_date: order.created_at,
    confirmation_code: order.confirmation ?? '', payment_status_description: ['Invalid','Completed','Failed','Reversed'][code],
    description: order.reason ?? order.description, message: 'Request processed successfully',
    payment_account: order.instrument_id ? 'Sandbox ' + order.method : '', call_back_url: callbackUrl(order) ?? '',
    status_code: code, merchant_reference: order.reference, currency: order.currency, error: null, status: '200'
  }
  if (!compatible) Object.assign(result, { id: order.id, order_tracking_id: order.id, order_status: order.status,
    payment_state: order.payment_state ?? null, state, source: order.source, customer: '',
    branch: order.branch, fee: major(order.fee ?? 0, order.currency), app_id: order.app_id })
  if (order.subscription_account) {
    result.subscription_transaction_info = {
      account_reference: order.subscription_account, amount: result.amount, first_name: '',
      last_name: '', correlation_id: order.id
    }
  }
  return result
}
