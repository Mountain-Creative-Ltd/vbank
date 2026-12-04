import { randomUUID } from 'node:crypto'
import { describeRoutes } from './api-reference.mjs'
import { hash, id, iso, currencies, methods, DEMO_PASSWORD, passwordHash, verifyPassword, fixtureStatuses } from './db.mjs'
import { ensure, field, currencyOf, major, nowFor, orderResult, transaction, extendedState, day,
  paymentOutcomes, notificationRules, scopeNames } from './engine.mjs'

export function portals(store, bank, api, inbox, config) {
  const { get, all, run, atomic } = store
  const appList = merchant => all("SELECT id,name,state,merchant_id,consumer_key,secret_hash IS NOT NULL credential_ready,methods," +
    "permissions,scenario,notification_rule,callback_url,logo_url,brand_color,checkout_name,clock_offset,created_at FROM apps WHERE (? IS NULL OR merchant_id=?) AND state<>'DELETED' ORDER BY created_at,id",
    merchant ?? null, merchant ?? null)
  const orderRows = (orders, isAdmin) => orders.map(entry => ({ ...transaction(entry), ...orderResult(entry, config.origin),
    merchant: entry.merchant_name, application: entry.app_name,
    ...(isAdmin ? { customer:entry.customer_name, customer_id:entry.customer_id } : {}) }))
  const admin = user => ensure(user.role === 'admin', 'Administrator access is required.', 403)
  const seller = user => ensure(user.role === 'merchant' || user.role === 'admin', 'Merchant access is required.', 403)
  const owner = user => ensure(!user.permission, 'Application owner access is required.', 403)
  const appFor = (user, appId, active = false) => {
    seller(user)
    const selected = appId || appList(user.role === 'merchant' ? user.merchant_id : null).find(app => app.state === 'ACTIVE')?.id
    const app = bank.loadApp(selected, active)
    ensure(user.role === 'admin' || app.merchant_id === user.merchant_id, 'Application is unavailable.', 404, 'not_found')
    return app
  }
  const guestApps = () => all("SELECT a.id,a.name,m.name merchant FROM apps a JOIN merchants m ON m.id=a.merchant_id WHERE a.state='ACTIVE' ORDER BY a.id")
  const customerPaymentMethods = user => all('SELECT * FROM instruments WHERE customer_id=? ORDER BY id', user.id)
  const myOrder = (user, id) => {
    const row = get('SELECT app_id FROM orders WHERE id=?', id ?? '')
    ensure(row, 'Order was not found.', 404)
    const app = bank.loadApp(row.app_id)
    const payment = bank.order(app, id)
    ensure(payment.customer_id === user.id, 'Order was not found.', 404)
    return { app, payment }
  }

  function seedDashboard() {
    atomic(() => {
      if (get("SELECT id FROM audit WHERE event='DEMO_INITIALIZED'")) return
      const app = bank.loadApp('APP-001')
      const base = Date.now()
      const sample = [
        [0.03,'VB-1048','Web checkout',125000,'CARD','001','COMPLETED'],
        [0.08,'VB-1047','Mobile order',48000,'MTN','002','COMPLETED'],
        [0.12,'VB-1046','Online invoice',76500,'AIRTEL','003','PENDING'],
        [0.16,'VB-1045','Online order',32000,'CARD','005','FAILED'],
        [0.22,'VB-1044','Merchant checkout',210000,'CARD','006','COMPLETED'],
        [1,'VB-1043','Payment link',178000,'MTN','007','COMPLETED'],
        [2,'VB-1042','Online order',45000,'CARD','009','COMPLETED'],
        [3,'VB-1041','Subscription signup',130000,'CARD','010','COMPLETED'],
        [4,'VB-1040','Payment link',94000,'AIRTEL','011','COMPLETED'],
        [5,'VB-1039','Online order',151000,'CARD','012','COMPLETED'],
        [6,'VB-1038','Merchant checkout',62000,'MTN','013','COMPLETED']
      ]
      for (const [days, reference, description, amount, method, customer, scenario] of sample) {
        const time = base - days * day
        const order = bank.submit(app, { id: reference, description, amount, currency: 'RWF' }, 'DEMO', 'native', time)
        bank.pay(app, order, { instrument_id: method + '-TEST-' + customer, scenario }, null, time)
        if (scenario === 'PENDING') run('UPDATE orders SET expires_at=? WHERE id=?', iso(base + day), order.id)
      }
      bank.createLink(app, { title: 'Demo store purchase', amount: 10000, currency: 'RWF' }, 'LINK')
      bank.audit(app, 'system', 'DEMO_INITIALIZED')
    })
  }

  function data(user, section, appId) {
    const isCustomer = user.role === 'customer'
    const isAdmin = user.role === 'admin'
    const apps = isCustomer ? guestApps() : appList(isAdmin ? null : user.merchant_id)
    const activeId = appId || apps.find(item => isCustomer || item.state === 'ACTIVE')?.id || apps[0]?.id
    if (appId && !isCustomer) appFor(user, appId)
    const app = activeId ? bank.loadApp(activeId, false) : null
    const scope = isCustomer ? { customerId: user.id } : isAdmin ? {} : { appId: app?.id ?? 'none' }
    const orders = () => orderRows(bank.listOrders(scope), isAdmin)
    const appSummary = apps.find(row => row.id === app?.id) ?? null
    const result = { user, apps, app: appSummary, clock: app ? iso(nowFor(app)) : null, currencies: Object.keys(currencies) }
    const balances = () => Object.keys(currencies).map(currency => ({
      currency, available: major(app ? bank.balance(app, currency, 'merchant') : 0, currency),
      settled: major(app ? bank.balance(app, currency, 'settled') : 0, currency)
    }))
    switch (section) {
      case 'dashboard': {
        const history = orders()
        const overviewCurrency = history[0]?.currency ?? 'RWF'
        const stats = isCustomer ? [] : all("SELECT substr(o.created_at,1,10) date,SUM(o.amount) amount FROM orders o JOIN payments p ON p.order_id=o.id" +
          ' WHERE (? IS NULL OR o.app_id=?) AND o.currency=? AND p.confirmation IS NOT NULL AND o.created_at>=? GROUP BY date ORDER BY date',
          scope.appId ?? null, scope.appId ?? null, overviewCurrency, iso((app ? nowFor(app) : Date.now()) - 32 * day))
          .map(row => ({ ...row,amount:major(row.amount,overviewCurrency) }))
        const totals = isCustomer ? null : get("SELECT COUNT(*) total,SUM(CASE WHEN p.confirmation IS NOT NULL THEN 1 ELSE 0 END) captured," +
          ' SUM(CASE WHEN o.currency=? AND p.confirmation IS NOT NULL THEN o.amount ELSE 0 END) volume' +
          ' FROM orders o LEFT JOIN payments p ON p.order_id=o.id WHERE (? IS NULL OR o.app_id=?)',overviewCurrency,scope.appId ?? null,scope.appId ?? null)
        const dayStats = isCustomer ? [] : all("SELECT substr(o.created_at,1,10) date,i.method,COUNT(*) count FROM orders o" +
          " JOIN payments p ON o.id=p.order_id JOIN instruments i ON i.id=p.instrument_id" +
          " WHERE (? IS NULL OR o.app_id=?) AND p.confirmation IS NOT NULL AND o.created_at>=? GROUP BY date,i.method ORDER BY date",
          scope.appId ?? null, scope.appId ?? null, iso((app ? nowFor(app) : Date.now()) - 32 * day))
        return { ...result, orders:history, overviewCurrency, stats,
          totals:totals ? { ...totals,volume:major(totals.volume ?? 0,overviewCurrency) } : null,
          dayStats, balances:isCustomer ? [] : balances(),
          counts: isCustomer ? null : { customers: get('SELECT COUNT(*) count FROM customers').count, merchants: get('SELECT COUNT(*) count FROM merchants').count },
          instruments: isCustomer && app ? walletRows(user, app, 'RWF') : [] }
      }
      case 'transactions': case 'receipts': return { ...result, rows: section === 'receipts' ? orders().filter(row => row.confirmation_code) : orders() }
      case 'reversals': admin(user); return { ...result, rows: orders().filter(row => row.state === 'REVERSED') }
      case 'approvals': case 'requests':
        ensure(isCustomer, 'Customer access is required.', 403)
        return { ...result, rows: orders().filter(row => ['INITIATED','PENDING','PROCESSING','AUTHORIZED'].includes(row.state)) }
      case 'applications': case 'credentials': case 'simulation':
        seller(user)
        return { ...result, rows: apps, outcomes: paymentOutcomes, notificationRules, permissions: scopeNames,
          canManage: !user.permission }
      case 'methods':
        seller(user)
        return { ...result, rows: methods.map(method => ({ method, enabled: app?.methods.split(',').includes(method) ? 'Enabled' : 'Disabled' })) }
      case 'customers':
      case 'test-customers':
        admin(user)
        return { ...result, rows: bank.customers() }
      case 'test-plan': {
        admin(user)
        const customers = Object.fromEntries(bank.customers().map(customer => [customer.id,customer]))
        const channels = [
          ['VISA','Visa card','CUST001','virtual_card_number'],
          ['MC','Mastercard','CUST002','virtual_card_number'],
          ['MTN','MTN MoMo','CUST002','mtn_number'],
          ['AIRTEL','Airtel Money','CUST003','airtel_number']
        ]
        return { ...result, rows: channels.flatMap(([code,channel,customer,field]) =>
          Object.entries(fixtureStatuses).map(([state,description],index) => ({
            id:code + '-' + String(index+1).padStart(2,'0'),channel,customer,state,description,number:customers[customer][field]
          }))) }
      }
      case 'merchants':
        admin(user)
        return { ...result, rows: all("SELECT m.*,u.email,e.address test_email,CASE WHEN u.disabled=1 THEN 'DISABLED' ELSE 'ACTIVE' END state," +
          " (SELECT COUNT(*) FROM apps a WHERE a.merchant_id=m.id AND a.state<>'DELETED') applications" +
          ' FROM merchants m JOIN users u ON u.id=m.id JOIN user_test_emails e ON e.user_id=u.id ORDER BY m.rowid DESC') }
      case 'payment-links': case 'qr':
        seller(user)
        return { ...result, rows: app ? api.links(app).filter(entry => entry.kind === (section === 'qr' ? 'QR' : 'LINK')) : [] }
      case 'invoices':
        seller(user)
        return { ...result, rows: app ? api.invoices(app) : [] }
      case 'refunds': {
        const rows = isCustomer ? all('SELECT r.*,o.reference,o.currency FROM refunds r JOIN orders o ON o.id=r.order_id' +
          ' JOIN payments p ON p.order_id=o.id JOIN instruments i ON i.id=p.instrument_id WHERE i.customer_id=? ORDER BY created_at DESC', user.id)
          .map(row => ({ ...row, amount: major(row.amount, row.currency) })) : isAdmin || app ? api.refunds(isAdmin ? null : app) : []
        return { ...result, rows }
      }
      case 'disputes': case 'chargebacks':
        if (section === 'chargebacks') admin(user)
        return { ...result, rows: all('SELECT d.*,o.reference,o.currency,o.amount,o.app_id FROM disputes d JOIN orders o ON o.id=d.order_id ' +
          ' JOIN payments p ON p.order_id=o.id JOIN instruments i ON i.id=p.instrument_id WHERE (? IS NULL OR i.customer_id=?)' +
          ' AND (? IS NULL OR o.app_id=?) ORDER BY d.created_at DESC',
          isCustomer ? user.id : null, isCustomer ? user.id : null, scope.appId ?? null, scope.appId ?? null)
          .map(row => ({ ...row, amount: major(row.amount, row.currency) })) }
      case 'subscriptions':
        return { ...result, rows: (isCustomer || isAdmin || app ? bank.subscriptions(isAdmin || isCustomer ? null : app, isCustomer ? user.id : null) : [])
          .map(({ instrument_id, customer_id, ...row }) => ({ ...row, amount: major(row.amount, row.currency) })) }
      case 'settlements':
        seller(user)
        return { ...result, rows: isAdmin || app ? api.settlements(isAdmin ? null : app) : [], balances: balances() }
      case 'branches':
        seller(user)
        return { ...result, rows: app ? all('SELECT * FROM branches WHERE merchant_id=? ORDER BY name', app.merchant_id) : [] }
      case 'team':
        seller(user)
        return { ...result, rows: app ? all('SELECT u.id,u.name,u.email,e.address test_email,t.permission,u.disabled FROM team t' +
          ' JOIN users u ON u.id=t.user_id JOIN user_test_emails e ON e.user_id=u.id WHERE t.merchant_id=?', app.merchant_id) : [] }
      case 'ipn-settings':
        seller(user)
        return { ...result, rows: app ? all('SELECT * FROM ipns WHERE app_id=? ORDER BY rowid DESC', app.id) : [], allowedOrigins: [...config.webhookOrigins] }
      case 'ipn-logs':
        seller(user)
        return { ...result, rows: isAdmin || app ? inbox.logs(isAdmin ? null : app.id) : [] }
      case 'api-logs':
        seller(user)
        return { ...result, rows: all('SELECT l.*,d.request_preview,d.response_preview FROM api_logs l LEFT JOIN api_log_details d ON d.log_id=l.id' +
          ' WHERE (? IS NULL OR l.app_id=?) ORDER BY l.id DESC LIMIT 200', scope.appId ?? null, scope.appId ?? null) }
      case 'audit':
        admin(user)
        return { ...result, rows: all('SELECT * FROM audit ORDER BY id DESC LIMIT 300') }
      case 'ledger':
        admin(user)
        return { ...result, rows: all('SELECT j.*,l.account,l.amount FROM ledger l JOIN journal j ON j.id=l.journal_id ORDER BY l.id DESC LIMIT 500')
          .map(row => ({ ...row, amount: major(row.amount, row.currency) })) }
      case 'reports':
        seller(user)
        return { ...result, rows: isAdmin || app ? bank.reconciliation(isAdmin ? null : app)
          .map(row => ({ ...row, debits: major(row.debits,row.currency), credits: major(row.credits,row.currency) })) : [] }
      case 'cards':
        admin(user)
        return { ...result, rows:bank.testCards() }
      case 'bank': case 'mtn': case 'airtel':
        if (!isCustomer) admin(user)
        return { ...result, rows: isCustomer && app ? walletRows(user, app, 'RWF').filter(row => row.method === ({ bank: 'BANK', mtn: 'MTN', airtel: 'AIRTEL' }[section])) :
          isCustomer ? [] : section === 'bank' ? all('SELECT c.bank_account id,u.name customer FROM customers c JOIN users u ON u.id=c.id') :
            all('SELECT n.number id,i.label,u.name customer FROM instruments i JOIN users u ON u.id=i.customer_id' +
              ' JOIN fixture_numbers n ON n.instrument_id=i.id WHERE method=? ORDER BY i.id', { mtn: 'MTN', airtel: 'AIRTEL' }[section]) }
      case 'notifications':
        ensure(isCustomer, 'Customer access is required.', 403)
        return { ...result, rows: all('SELECT n.id,n.event,n.created_at,o.reference FROM notifications n JOIN orders o ON o.id=n.order_id ' +
          ' JOIN payments p ON p.order_id=o.id JOIN instruments i ON i.id=p.instrument_id WHERE i.customer_id=? ORDER BY n.created_at DESC LIMIT 200', user.id) }
      case 'playground': case 'docs':
        seller(user)
        return { ...result, routes: section === 'docs' ? describeRoutes(api.reference, config.origin) : api.reference,
          ...(section === 'docs' ? { testCustomers:bank.testCustomers(),testCards:bank.testCards(),guide:config.developerGuide } : {}),
          baseUrl: config.origin, fixtures: { notification_id: app ? get(
          'SELECT id FROM ipns WHERE app_id=? AND active=1 ORDER BY rowid LIMIT 1', app.id)?.id : null } }
      case 'fees':
        admin(user)
        return { ...result, rows: all('SELECT id,name,fee_bps,payment_limit FROM merchants ORDER BY id') }
      case 'settings':
        seller(user)
        return { ...result, rows: [], origins: [...config.webhookOrigins], refundPolicy: app ? get(
          'SELECT * FROM refund_policies WHERE app_id=?', app.id) ?? { mobile_partial:1, multiple_refunds:1 } : null }
      case 'security': return result
      case 'pay': case 'scan': case 'profile':
        ensure(isCustomer, 'Customer access is required.', 403)
        return result
      default: ensure(false, 'Portal section was not found.', 404)
    }
  }

  function walletRows(user, app, currency) {
    const bankId = get('SELECT bank_account FROM customers WHERE id=?', user.id).bank_account
    const accounts = [{ id: bankId, method: 'BANK', label: 'Virtual bank account' }, ...customerPaymentMethods(user)]
    return accounts.map(account => ({ ...account, currency, balance: major(bank.balance(app, currency, 'instrument:' + account.id), currency) }))
  }

  function createApplication(merchant, name, actor, notify = true) {
    const appId = randomUUID()
    run('INSERT INTO apps(id,merchant_id,name,consumer_key,webhook_secret,created_at) VALUES (?,?,?,?,?,?)',
      appId, merchant, name, 'vb_test_' + id(), id(), iso(Date.now()))
    const app = bank.loadApp(appId)
    bank.audit(app, actor, 'APPLICATION_CREATED', appId, undefined,notify ? 'APPLICATION_CREATED' : null)
    return app
  }

  function createMerchant(input, password, actor) {
    const name = field(input.name, 'Business name')
    const email = field(input.email, 'Merchant email address', 160).toLowerCase()
    const appName = input.application_name ? field(input.application_name, 'Application name') : 'Online Store'
    ensure(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), 'Enter a valid merchant email address.')
    ensure(!store.findUserByEmail(email), 'Email address is already registered.', 409)
    const merchant = 'MER-' + randomUUID()
    run('INSERT INTO users VALUES (?,?,?,?,?,0)', merchant, 'merchant', email, name, passwordHash(password))
    const testEmail = store.ensureTestEmail(merchant,name)
    run('INSERT INTO merchants(id,name) VALUES (?,?)', merchant, name)
    run('INSERT INTO branches VALUES (?,?,?)', randomUUID(), merchant, 'Head office')
    const app = createApplication(merchant, appName, actor ?? merchant,false)
    bank.defaultIpn(app,false)
    bank.audit(app, actor ?? merchant, actor ? 'MERCHANT_CREATED' : 'MERCHANT_REGISTERED', merchant)
    return { merchant_id:merchant, name, email, test_email:testEmail, application_name:app.name }
  }

  function act(user, section, input, appId) {
    ensure(user.permission !== 'viewer' || section === 'security', 'Viewer accounts cannot make changes.', 403)
    if (section === 'playground') {
      owner(user)
      const app = appFor(user, appId, true)
      ensure(typeof input.path === 'string' && /^\/(?:native|v3)\/api\/[A-Za-z/]+$/.test(input.path) && input.path !== '/v3/api/Auth/RequestToken' && input.path !== '/native/api/Auth/RequestToken',
        'Choose a supported playground route.')
      ensure(['GET','POST'].includes(input.method), 'Choose GET or POST.')
      ensure(input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload), 'Enter a JSON object.')
      const context = { app, admin: user.role === 'admin' }
      const output = api.handle(input.method, input.path, input.payload, context)
      return { http: context.http ?? 200, output }
    }
    if (section === 'credentials' && input.action === 'test') {
      owner(user)
      const app = appFor(user, appId, true)
      ensure(input.consumer_key === app.consumer_key, 'Use the consumer key for the selected application.', 403)
      return api.handle('POST','/v3/api/Auth/RequestToken',input,{})
    }
    return atomic(() => {
      if (section === 'profile') {
        const name = field(input.name, 'Display name')
        run('UPDATE users SET name=? WHERE id=?', name, user.id)
        bank.audit(null, user.id, 'PROFILE_UPDATED')
        return { message: 'Profile saved.' }
      }
      if (section === 'security') {
        const password = field(input.password, 'New password', 100)
        ensure(config.local || password !== DEMO_PASSWORD, 'Choose a password other than the shared demo password.')
        ensure(password.length >= 12 && typeof input.current === 'string' && input.current.length <= 100 &&
          verifyPassword(input.current, get('SELECT pass_hash FROM users WHERE id=?', user.id).pass_hash), 'Use the current password and a new password of at least 12 characters.')
        run('UPDATE users SET pass_hash=? WHERE id=?', passwordHash(password), user.id)
        run('DELETE FROM sessions WHERE user_id=?', user.id)
        bank.audit(null, user.id, 'PASSWORD_CHANGED')
        return { message: 'Password changed. Sign in again.' }
      }
      const action = input.action
      if (user.role === 'customer') {
        if (section === 'disputes') {
          const { app, payment } = myOrder(user, input.order_tracking_id)
          return bank.dispute(app, payment, { reason: input.reason }, user.id)
        }
        if (section === 'subscriptions') {
          const match = bank.subscriptions(null, user.id).find(row => row.id === input.subscription_id)
          ensure(match, 'Subscription was not found.', 404)
          return bank.changeSubscription(bank.loadApp(match.app_id), match.id, action, user.id, user.id)
        }
        ensure(false, 'Customer action is unavailable.', 404)
      }

      if (section === 'merchants' && action === 'create') {
        admin(user)
        const password = 'Vb!' + id()
        return { ...createMerchant(input,password,user.id), initial_password:password }
      }
      if (section === 'applications' && action === 'create') {
        owner(user)
        const merchant = user.role === 'merchant' ? user.merchant_id : field(input.merchant_id, 'Merchant ID')
        ensure(get('SELECT id FROM merchants WHERE id=?', merchant), 'Merchant was not found.', 404)
        const app = createApplication(merchant, field(input.name, 'Application name'), user.id)
        return { id: app.id, message: 'Application created.' }
      }
      if (section === 'fees') {
        admin(user)
        const fee = Number(input.fee_bps)
        const limit = Number(input.payment_limit)
        ensure(Number.isInteger(fee) && fee >= 0 && fee < 10000, 'Use a fee between 0 and 9999 basis points.')
        ensure(Number.isSafeInteger(limit) && limit > 0 && limit <= 100000000000, 'Enter a positive limit in minor units.')
        ensure(run('UPDATE merchants SET fee_bps=?,payment_limit=? WHERE id=?', fee, limit, input.merchant_id ?? '').changes, 'Merchant was not found.', 404)
        bank.audit(null, user.id, 'FEES_UPDATED', input.merchant_id)
        return { message: 'Fees and limit saved.' }
      }
      const app = appFor(user, appId, !['applications','credentials'].includes(section))
      if (section === 'applications') {
        owner(user)
        ensure(['rename','suspend','activate','delete'].includes(action), 'Unknown application action.')
        ensure(app.state !== 'DELETED', 'Application was deleted.', 409)
        if (action === 'rename') run('UPDATE apps SET name=? WHERE id=?', field(input.name, 'Application name'), app.id)
        else {
          const state = { suspend: 'SUSPENDED', activate: 'ACTIVE', delete: 'DELETED' }[action]
          run('UPDATE apps SET state=? WHERE id=?', state, app.id)
          if (state !== 'ACTIVE') run('DELETE FROM tokens WHERE app_id=?', app.id)
        }
        bank.audit(bank.loadApp(app.id,false), user.id, 'APPLICATION_' + action.toUpperCase(), app.id)
        return { message: 'Application updated.' }
      }
      if (section === 'credentials') {
        owner(user)
        ensure(['rotate','revoke','permissions'].includes(action), 'Unknown credential action.')
        if (action === 'permissions') {
          ensure(Array.isArray(input.permissions) && input.permissions.every(item => scopeNames.includes(item)), 'Unknown API permission.')
          run('UPDATE apps SET permissions=? WHERE id=?', [...new Set(input.permissions)].join(','), app.id)
          bank.audit(app, user.id, 'PERMISSIONS_UPDATED', app.id)
          return { message: 'API permissions saved.' }
        }
        const secret = action === 'rotate' ? 'vbs_' + id() : null
        const key = action === 'rotate' ? 'vb_test_' + id() : app.consumer_key
        const webhook = action === 'rotate' ? id() : null
        if (secret) run('UPDATE apps SET consumer_key=?,secret_hash=?,webhook_secret=? WHERE id=?', key, hash(secret), webhook, app.id)
        else run('UPDATE apps SET secret_hash=NULL WHERE id=?', app.id)
        run('DELETE FROM tokens WHERE app_id=?', app.id)
        bank.audit(app, user.id, 'CREDENTIALS_' + action.toUpperCase(), app.id)
        return secret ? { consumer_key: key, consumer_secret: secret, webhook_secret: webhook } : { message: 'API access revoked.' }
      }
      if (section === 'transactions') {
        if (action === 'create') {
          const created = bank.submit(app, { ...input, id: input.id || 'VB-' + randomUUID() }, 'PORTAL')
          return orderResult(created, config.origin)
        }
        const original = bank.order(app, input.order_tracking_id)
        if (action === 'cancel') return transaction(bank.cancel(app, original, user.id))
        if (action === 'resolve') return transaction(bank.resolve(app, original, input))
        if (action === 'reverse') return transaction(bank.reverse(app, original))
      }
      if (section === 'refunds') {
        if (action === 'request') return bank.refundRequest(app, { ...input, username: user.name }, input.mode === 'compat' ? 'compat' : 'native')
        if (action === 'approve' || action === 'reject') return bank.decideRefund(app, input.refund_id, action, user.id)
      }
      if (section === 'chargebacks') {
        admin(user)
        return bank.dispute(app, bank.order(app, input.order_tracking_id), input, user.id)
      }
      if (section === 'payment-links' || section === 'qr') {
        if (action === 'create') return api.linkView(bank.createLink(app, input, section === 'qr' ? 'QR' : 'LINK'))
        const link = action === 'deactivate' && get('UPDATE links SET active=0 WHERE id=? AND app_id=? AND active=1 RETURNING id,kind',
          input.link_id ?? '', app.id)
        ensure(link, 'Active payment link was not found.', 404)
        bank.audit(app, user.id, 'LINK_DEACTIVATED', link.id, undefined,link.kind === 'QR' ? 'QR_DEACTIVATED' : 'LINK_DEACTIVATED')
        return { message: 'Payment link deactivated.' }
      }
      if (section === 'invoices') return api.invoiceView(app, bank.createInvoice(app, input))
      if (section === 'settlements') return bank.settle(app, input)
      if (section === 'subscriptions') return bank.changeSubscription(app, input.subscription_id, action, user.id)
      if (section === 'ipn-settings') {
        if (action === 'deactivate') {
          ensure(run('UPDATE ipns SET active=0 WHERE id=? AND app_id=? AND active=1', input.ipn_id ?? '', app.id).changes, 'Active IPN registration was not found.', 404)
          bank.audit(app, user.id, 'IPN_DEACTIVATED', input.ipn_id)
          return { message: 'Registration deactivated.' }
        }
        return bank.registerIpn(app, input, input.mode === 'native' ? 'native' : 'compat')
      }
      if (section === 'ipn-logs') {
        ensure(inbox.retry(app, input.delivery_id), 'Delivery is unavailable for replay.', 404)
        bank.audit(app, user.id, 'IPN_REPLAY_QUEUED', input.delivery_id)
        return { message: 'Notification queued for replay.' }
      }
      if (section === 'simulation') {
        if (action === 'reset') {
          owner(user)
          ensure(input.confirm === 'RESET', 'Type RESET to confirm.')
          bank.reset(app)
          return { message: 'Application sandbox reset.' }
        }
        if (action === 'clock') {
          const hours = Number(input.hours)
          ensure(Number.isInteger(hours) && hours > 0 && hours <= 8784, 'Enter 1–8784 whole hours.')
          run('UPDATE apps SET clock_offset=clock_offset+? WHERE id=?', hours * 3600000, app.id)
          const updated = bank.loadApp(app.id)
          bank.audit(updated, user.id, 'SANDBOX_CLOCK_ADVANCED', app.id, { Hours:hours })
          return { time: iso(nowFor(updated)), renewals_processed: bank.tick(updated) }
        }
        ensure(['DEFAULT', ...paymentOutcomes].includes(input.scenario) && notificationRules.includes(input.notification_rule), 'Unknown scenario or delivery rule.')
        run('UPDATE apps SET scenario=?,notification_rule=? WHERE id=?', input.scenario, input.notification_rule, app.id)
        bank.audit(app, user.id, 'SIMULATION_RULES_UPDATED', app.id)
        return { message: 'Simulation rules saved.' }
      }
      if (section === 'settings') {
        owner(user)
        if (action === 'refund-policy') {
          run('INSERT INTO refund_policies VALUES (?,?,?) ON CONFLICT(app_id) DO UPDATE SET mobile_partial=excluded.mobile_partial,multiple_refunds=excluded.multiple_refunds',
            app.id, input.mobile_partial ? 1 : 0, input.multiple_refunds ? 1 : 0)
          bank.audit(app, user.id, 'REFUND_POLICY_UPDATED', app.id)
          return { message: 'Native refund rules saved.' }
        }
        const color = input.brand_color || '#6b42e5'
        ensure(/^#[a-fA-F0-9]{6}$/.test(color), 'Use a six-digit HEX checkout color.')
        const logo = input.logo_url ? bank.normalizeUrl(input.logo_url) : null
        const callback = input.callback_url ? bank.normalizeUrl(input.callback_url) : null
        const name = input.checkout_name ? field(input.checkout_name, 'Checkout display name') : null
        run('UPDATE apps SET checkout_name=?,brand_color=?,logo_url=?,callback_url=? WHERE id=?', name, color, logo, callback, app.id)
        bank.audit(app, user.id, 'CHECKOUT_SETTINGS_UPDATED', app.id)
        return { message: 'Checkout settings saved.' }
      }
      if (section === 'methods') {
        owner(user)
        ensure(Array.isArray(input.methods) && input.methods.length && input.methods.every(method => methods.includes(method)), 'Enable at least one supported method.')
        run('UPDATE apps SET methods=? WHERE id=?', [...new Set(input.methods)].join(','), app.id)
        bank.audit(app, user.id, 'PAYMENT_METHODS_UPDATED', app.id)
        return { message: 'Payment methods saved.' }
      }
      if (section === 'branches') {
        const branch = randomUUID()
        run('INSERT INTO branches VALUES (?,?,?)', branch, app.merchant_id, field(input.name, 'Branch name'))
        bank.audit(app, user.id, 'BRANCH_CREATED', branch)
        return { message: 'Branch created.' }
      }
      if (section === 'team') {
        owner(user)
        if (action === 'disable') {
          ensure(run('UPDATE users SET disabled=1 WHERE id=? AND disabled=0 AND EXISTS' +
            ' (SELECT 1 FROM team WHERE user_id=users.id AND merchant_id=?)', input.user_id ?? '', app.merchant_id).changes,
          'Active team member was not found.', 404)
          run('DELETE FROM sessions WHERE user_id=?', input.user_id)
          bank.audit(app, user.id, 'TEAM_MEMBER_DISABLED', input.user_id)
          return { message: 'Team access disabled.' }
        }
        const email = field(input.email, 'Email address').toLowerCase()
        const password = field(input.password, 'Temporary password')
        ensure(/^[^@\s]+@[^@\s]+\.test$/.test(email), 'Use a sandbox email ending in .test.')
        ensure(password.length >= 12 && ['viewer','operator'].includes(input.permission), 'Set a temporary password of at least 12 characters and a permission.')
        ensure(!store.findUserByEmail(email), 'Email address is already registered.', 409)
        const userId = randomUUID()
        const name = field(input.name, 'Name')
        run('INSERT INTO users VALUES (?,?,?,?,?,0)', userId, 'merchant', email, name, passwordHash(password))
        const testEmail = store.ensureTestEmail(userId,name)
        run('INSERT INTO team VALUES (?,?,?)', userId, app.merchant_id, input.permission)
        bank.audit(app, user.id, 'TEAM_MEMBER_CREATED', userId)
        return { message: 'Sandbox team member created.', test_email:testEmail }
      }
      ensure(false, 'Portal action was not found.', 404)
    })
  }

  function issueSession(userId, notify = true) {
    const token = id()
    const expiry = Date.now() + 8 * 3600000
    run('DELETE FROM sessions WHERE expires<=?', Date.now())
    run('INSERT INTO sessions VALUES (?,?,?)', hash(token), userId, expiry)
    bank.audit(null, userId, 'PORTAL_SIGN_IN', null,undefined,notify ? 'PORTAL_SIGN_IN' : null)
    return token
  }

  function register(input) {
    const password = field(input.password, 'Password', 100)
    ensure(password.length >= 10 && password !== DEMO_PASSWORD, 'Choose a password of at least 10 characters distinct from the shared demo password.')
    return atomic(() => issueSession(createMerchant(input,password,null).merchant_id,false))
  }

  function login(input) {
    const email = field(input.email, 'Email address', 160).toLowerCase()
    const password = field(input.password, 'Password', 100)
    const user = store.findUserByEmail(email)
    const fallback = get("SELECT pass_hash FROM users WHERE id='admin'").pass_hash
    ensure(verifyPassword(password, user?.pass_hash ?? fallback) && (config.local || password !== DEMO_PASSWORD) &&
      user && user.role !== 'customer' && !user.disabled, 'Email or password is incorrect.', 401, 'invalid_credentials')
    return atomic(() => issueSession(user.id))
  }

  function authenticate(token) {
    if (!token || token.length > 150) return null
    return get("SELECT u.id,u.role,u.name,u.email,e.address test_email,COALESCE(t.merchant_id,CASE WHEN u.role='merchant' THEN u.id END) merchant_id,t.permission" +
      " FROM sessions s JOIN users u ON u.id=s.user_id JOIN user_test_emails e ON e.user_id=u.id" +
      " LEFT JOIN team t ON t.user_id=u.id WHERE s.token_hash=? AND s.expires>? AND u.disabled=0 AND u.role<>'customer'",
      hash(token), Date.now()) ?? null
  }

  return { login, register, authenticate, data, act, seedDashboard }
}
