import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSheet } from 'read-excel-file/node'
import { createApp } from '../server.mjs'
import { DEMO_PASSWORD, fixtureStatuses } from '../db.mjs'

async function launch(t, dbPath = ':memory:', options = {}) {
  const app = createApp({ dbPath, demo: false, emailTransport:false, ...options })
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    const ended = once(app.server, 'close')
    app.server.close()
    await ended
    app.store.db.close()
  }
  t.after(close)
  const base = 'http://127.0.0.1:' + app.server.address().port

  async function request(path, { body, cookie, token, key } = {}) {
    const headers = { accept: 'application/json' }
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (cookie) headers.cookie = cookie
    if (token) headers.authorization = 'Bearer ' + token
    if (key) headers['idempotency-key'] = key
    const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers,
      body: body === undefined ? undefined : JSON.stringify(body) })
    const type = response.headers.get('content-type') ?? ''
    const result = type.includes('application/json') ? await response.json() :
      type.includes('spreadsheetml.sheet') ? Buffer.from(await response.arrayBuffer()) : await response.text()
    return { code: response.status, result, headers: response.headers }
  }

  async function login(email) {
    const result = await request('/portal/session', { body: { email: email + '@virtualbank.test', password: DEMO_PASSWORD } })
    assert.equal(result.code, 200)
    return result.headers.get('set-cookie').split(';')[0]
  }

  async function authorize(cookie, appId) {
    const rotation = await request('/portal/credentials?app=' + appId, { cookie, body: { action: 'rotate' } })
    assert.equal(rotation.code, 200)
    const credentials = { consumer_key: rotation.result.consumer_key, consumer_secret: rotation.result.consumer_secret }
    const token = await request('/v3/api/Auth/RequestToken', { body: credentials })
    assert.equal(token.code, 200)
    assert.ok(Date.parse(token.result.expiryDate) - Date.now() > 290_000)
    return { ...credentials, token: token.result.token }
  }

  function orderBody(id, override = {}) {
    return { id, currency:'RWF', amount:10000, description:'Test checkout', callback_url: app.config.origin + '/',
      notification_id:'inbox-001', billing_address:{email_address:'customer001@virtualbank.test'}, ...override }
  }
  const instrumentNumber = id => app.store.get('SELECT number FROM fixture_numbers WHERE instrument_id=?',id).number
  return { ...app, close, request, login, authorize, orderBody, instrumentNumber }
}

test('Next page dispatch preserves gateway routes and the separate checkout frame policy', async t => {
  const rendered = []
  const app = await launch(t,':memory:',{ renderPage(request,response) {
    rendered.push(request.url)
    assert.equal(request.headers['content-security-policy'],response.getHeader('content-security-policy'))
    response.end('Next page')
  } })
  const landing = await app.request('/?landing=1')
  const docs = await app.request('/docs')
  const landingPolicy = landing.headers.get('content-security-policy')
  assert.equal(landing.result,'Next page')
  assert.equal(docs.result,'Next page')
  assert.match(landingPolicy,/script-src 'self' 'nonce-[^']+'/)
  assert.match(landingPolicy,/frame-ancestors 'none'/)
  assert.doesNotMatch(landingPolicy,/unsafe-eval/)
  assert.notEqual(landingPolicy,docs.headers.get('content-security-policy'))
  assert.equal((await app.request('/public/docs')).code,200)
  assert.equal((await app.request('/checkout/00000000-0000-0000-0000-000000000000')).code,404)
  assert.equal((await app.request('/pay/00000000-0000-0000-0000-000000000000')).code,404)

  const cookie = await app.login('merchant001')
  const { token } = await app.authorize(cookie,'APP-001')
  const order = await app.request('/v3/api/Transactions/SubmitOrderRequest',{ token,body:app.orderBody('NEXT-ORDER') })
  const link = await app.request('/native/api/PaymentLinks/Create',{ token,body:{ title:'Next link',amount:50,currency:'EUR' } })
  const checkoutPaths = ['/checkout/' + order.result.order_tracking_id,new URL(link.result.url).pathname]
  for (const path of checkoutPaths) {
    const checkout = await app.request(path)
    assert.equal(checkout.result,'Next page')
    assert.doesNotMatch(checkout.headers.get('content-security-policy'),/frame-ancestors/)
  }
  assert.deepEqual(rendered,['/?landing=1','/docs',...checkoutPaths])
})

test('merchant email follows committed actions, survives restart and retries without leaking credentials', async t => {
  const directory = await mkdtemp(join(tmpdir(),'vbank-mail-'))
  let app, restarted
  try {
    const path = join(directory,'merchant.sqlite')
    const failed = []
    const messages = []
    app = await launch(t,path,{ emailTransport:{ sendMail:async message => {
      failed.push(message)
      throw Object.assign(new Error('temporary SMTP failure'),{ code:'ETIMEDOUT' })
    } } })
    const merchantAddress = 'merchant@vbank-mail-qa.dev'
    const secondAddress = 'second@vbank-mail-qa.dev'
    const password = 'VBank mail integration 2026!'
    const register = email => app.request('/portal/register',{ body:{ name:'<QA merchant>',email,password } })
    const signup = await register(merchantAddress)
    const secondSignup = await register(secondAddress)
    assert.equal(signup.code,201)
    assert.equal(secondSignup.code,201)
    await app.login('merchant001')
    assert.deepEqual(app.store.all('SELECT recipient FROM merchant_email_outbox ORDER BY audit_id').map(row => row.recipient),
      [merchantAddress,secondAddress])
    const cookie = signup.headers.get('set-cookie').split(';')[0]
    const appId = (await app.request('/portal/applications',{ cookie })).result.apps[0].id
    const { token, consumer_secret:secret } = await app.authorize(cookie,appId)
    const ipn = (await app.request('/v3/api/URLSetup/GetIpnList',{ token })).result[0].ipn_id
    const body = app.orderBody('MAIL-ORDER',{ notification_id:ipn,billing_address:{ email_address:'buyer@vbank-mail-qa.dev' } })
    const submit = '/v3/api/Transactions/SubmitOrderRequest'
    const order = await app.request(submit,{ token,body,key:'mail-order' })
    assert.equal(order.code,200)
    assert.deepEqual((await app.request(submit,{ token,body,key:'mail-order' })).result,order.result)
    assert.equal((await app.request(submit,{ token,body:{ ...body,id:'INVALID-MAIL',amount:-1 } })).code,400)
    const tracking = order.result.order_tracking_id
    const paid = await app.request('/public/checkout/' + tracking,{ body:{ instrument_number:'4242424242424242',test_status:'SUCCESS' } })
    assert.equal(paid.result.order.state,'COMPLETED')
    await app.email.tick()
    assert.ok(failed.length >= 1)
    const retry = app.store.get("SELECT * FROM merchant_email_outbox WHERE id=(SELECT id FROM merchant_email_outbox ORDER BY audit_id LIMIT 1)")
    assert.equal(retry.state,'RETRY')
    assert.equal(retry.error_code,'ETIMEDOUT')
    const count = app.store.get('SELECT COUNT(*) total FROM merchant_email_outbox').total
    assert.equal(count,5)

    await app.close()
    restarted = await launch(t,path,{ emailTransport:{ sendMail:async message => { messages.push(message) } } })
    restarted.store.run("UPDATE merchant_email_outbox SET next_at=0 WHERE state='RETRY'")
    for (let i = 0; i < count; i++) await restarted.email.tick()
    assert.equal(restarted.store.get("SELECT COUNT(*) total FROM merchant_email_outbox WHERE state='SENT'").total,count)
    assert.equal(messages.find(message => message.messageId === failed[0].messageId)?.to.address,merchantAddress)
    assert.deepEqual(messages.filter(message => message.to.address === secondAddress).map(message => message.subject),
      ['VBank Sandbox | Welcome to VBank'])
    const payment = messages.find(message => message.subject === 'VBank Sandbox | Payment completed')
    assert.equal(payment.to.address,merchantAddress)
    assert.match(payment.text,/MAIL-ORDER/)
    assert.match(payment.text,/RWF 10000/)
    assert.match(payment.html,/&lt;QA merchant&gt;/)
    for (const value of [password,secret,token,'4242424242424242','buyer@vbank-mail-qa.dev']) {
      assert.equal(messages.some(message => message.text.includes(value) || message.html.includes(value)),false)
    }
  } finally {
    await restarted?.close()
    await app?.close()
    await rm(directory,{ recursive:true,force:true })
  }
})

test('public profile uses the custom HTTPS origin and refuses shared demo credentials', async t => {
  const origin = 'https://vbank.mountaincre8.com'
  const adminPassword = 'PublicSandboxIntegrationTest!2026'
  assert.throws(() => createApp({ dbPath: ':memory:', origin, adminPassword: '' }), /VBANK_ADMIN_PASSWORD/)
  const app = await launch(t, ':memory:', { origin, adminPassword })
  assert.equal((await app.request('/portal/config')).result.demo_signin, false)
  for (const email of ['admin','merchant001','customer001']) {
    assert.equal((await app.request('/portal/session', {
      body: { email: email + '@virtualbank.test', password: DEMO_PASSWORD }
    })).code, 401)
  }
  const signedIn = await app.request('/portal/session', { body: { email: 'admin@virtualbank.test', password: adminPassword } })
  assert.equal(signedIn.code, 200)
  assert.match(signedIn.headers.get('set-cookie'), /; Secure/)
  const cookie = signedIn.headers.get('set-cookie').split(';')[0]
  const collection = await app.request('/portal/download/postman', { cookie })
  assert.equal(collection.result.variable.find(item => item.key === 'baseUrl').value, origin)
  const { token } = await app.authorize(cookie, 'APP-001')
  const order = await app.request('/v3/api/Transactions/SubmitOrderRequest', { token, body: app.orderBody('PUBLIC-URL') })
  assert.equal(order.code, 200)
  assert.equal(new URL(order.result.redirect_url).origin, origin)
})

test('fixture counts, payment capture, idempotency, isolation and ledger reconciliation', async t => {
  const app = await launch(t)
  assert.equal(app.api.reference.length,37)
  assert.equal(app.store.get('SELECT COUNT(*) n FROM users').n,61)
  assert.equal(app.store.get('SELECT COUNT(*) n FROM instruments').n,150)
  assert.equal(app.store.get('SELECT COUNT(*) n FROM customers').n,50)
  const merchant = await app.login('merchant001')
  const second = await app.login('merchant002')
  const admin = await app.login('admin')
  const customer = await app.request('/portal/session',{body:{email:'customer001@virtualbank.test',password:DEMO_PASSWORD}})
  assert.equal(customer.code,401)
  assert.equal((await app.request('/portal/ledger',{cookie:merchant})).code,403)
  assert.equal((await app.request('/portal/ledger',{cookie:admin})).code,200)
  assert.equal((await app.request('/portal/transactions?app=APP-001',{cookie:second})).code,404)
  const {token,consumer_secret} = await app.authorize(merchant,'APP-001')
  const {token:other} = await app.authorize(second,'APP-002')
  const body = app.orderBody('ORDER-10001')
  const create = '/v3/api/Transactions/SubmitOrderRequest'
  const placed = await app.request(create,{body,token,key:'place-10001'})
  assert.equal(placed.code,200)
  const tracking = placed.result.order_tracking_id
  assert.equal((await app.request(create,{body,token,key:'place-10001'})).result.order_tracking_id,tracking)
  assert.equal((await app.request(create,{body:{...body,amount:10},token,key:'place-10001'})).code,409)
  assert.equal((await app.request(create,{body,token})).code,409)
  assert.ok(!Object.hasOwn((await app.request('/public/checkout/' + tracking)).result,'instruments'))
  const status = '/v3/api/Transactions/GetTransactionStatus?orderTrackingId=' + tracking
  assert.equal((await app.request(status,{token})).result.status_code,0)
  assert.equal((await app.request(status,{token:other})).code,404)
  const results = await Promise.all(Array.from({length:2},() => app.request('/public/checkout/' + tracking,{
    body:{instrument_number:app.instrumentNumber('MTN-TEST-001'),scenario:'COMPLETED'}
  })))
  assert.deepEqual(results.map(result => result.code).sort(),[200,409])
  const paid = await app.request(status,{token})
  assert.equal(paid.result.status_code,1)
  assert.equal(paid.result.amount,10000)
  assert.ok(paid.result.confirmation_code)
  assert.match(paid.result.call_back_url,/OrderTrackingId=/)
  const balances = await app.request('/native/api/Balance/GetBalance?currency=RWF',{token})
  assert.deepEqual(balances.result.balances,[{currency:'RWF',available:9850,settled:0,fees:150}])
  const report = await app.request('/native/api/Reports/Reconciliation',{token})
  assert.equal(report.result.journals.length,1)
  assert.equal(report.result.journals[0].difference,0)
  assert.equal(report.result.journals[0].credits,10000)
  const audit = await app.request('/portal/api-logs?app=APP-001',{cookie:merchant})
  assert.ok(audit.result.rows.every(row => !row.request_preview?.includes(consumer_secret) && !row.response_preview?.includes(token)))
  app.store.run('UPDATE tokens SET expiry=0 WHERE app_id=?','APP-001')
  assert.equal((await app.request(status,{token})).code,401)
})

test('OpenAPI and the portal reference document each registered merchant operation', async t => {
  const app = await launch(t)
  const {code,result:spec} = await app.request('/openapi.json')
  assert.equal(code,200)
  assert.equal(spec.openapi,'3.1.0')
  assert.equal(spec.servers[0].url,app.config.origin)
  const ids = new Set()
  for (const route of app.api.reference) {
    for (const prefix of ['/v3','/native']) {
      const operation = spec.paths[prefix + route.path]?.[route.method.toLowerCase()]
      assert.ok(operation,route.path)
      assert.ok(!ids.has(operation.operationId))
      ids.add(operation.operationId)
      assert.ok(operation.responses[200].content['application/json'].example)
      const security = route.scope === 'admin' ? [{adminSession:[]}] : route.path === '/api/Sandbox/GetTestCustomers' ?
        [{bearerAuth:[]},{adminSession:[]}] : route.scope ? [{bearerAuth:[]}] : []
      assert.deepEqual(operation.security,security)
    }
  }
  assert.equal(ids.size,74)
  const refundPath = '/api/Transactions/RefundRequest'
  for (const [mode,hasRefundId] of [['/v3',false],['/native',true]]) {
    const sample = spec.paths[mode + refundPath].post.responses[200].content['application/json'].example
    assert.equal(Object.hasOwn(sample,'refund_id'),hasRefundId)
  }
  const cookie = await app.login('merchant001')
  const docs = await app.request('/portal/docs',{cookie})
  assert.equal(docs.result.routes.length,37)
  assert.ok(docs.result.routes.every(route => route.description && route.response))
  const guide = await app.request('/portal/download/api-guide',{cookie})
  assert.match(guide.result,/vbank\.mountaincre8\.com/)
  const publicDocs = await app.request('/public/docs')
  assert.equal(publicDocs.code,200)
  assert.equal(publicDocs.result.routes.length,37)
  assert.equal(Object.hasOwn(publicDocs.result,'testCustomers'),false)
  assert.equal(Object.hasOwn(publicDocs.result,'fixtures'),false)
  const sample = publicDocs.result.sampleFixture
  assert.deepEqual([sample.id,sample.profile,sample.purpose,sample.state,sample.card_network,
    sample.virtual_card_number,sample.mtn_number,sample.airtel_number],
  ['CUST001','Active customer','Successful card payments','SUCCESS','Visa','4242424242424242','0780000001','0730000001'])
  assert.ok(!('name' in sample) && !('test_email' in sample) && !('bank_account' in sample))
  assert.match(publicDocs.result.guide.html,/<h2 id="guide-test-customer-catalog-and-scenarios">/)
  assert.match(publicDocs.result.guide.html,/verifyVirtualBankIpn/)
  assert.deepEqual(docs.result.guide,publicDocs.result.guide)
  const signedDocs = await app.request('/public/docs',{cookie})
  assert.equal(signedDocs.result.testCustomers.length,50)
  assert.equal(signedDocs.result.testCustomers[0].id,'CUST001')
  assert.ok(signedDocs.result.testCustomers.every(row => !('name' in row) && !('test_email' in row) && !('bank_account' in row)))
  assert.equal((await app.request('/downloads/api-guide')).result,guide.result)
  assert.equal((await app.request('/downloads/postman')).result.item.flatMap(group => group.item).length,37)
  assert.match((await app.request('/downloads/sdk')).result,/VirtualBankClient/)
})

test('one merchant application detects all eight currencies and keeps their balances separate', async t => {
  const app = await launch(t)
  const merchant = await app.login('merchant001')
  const {token} = await app.authorize(merchant,'APP-001')
  const submit = '/v3/api/Transactions/SubmitOrderRequest'
  const order = (id,fields) => app.request(submit,{token,body:app.orderBody(id,{
    currency:undefined,billing_address:{email_address:'buyer@example.test'},...fields
  })})
  const cases = [
    ['USD',{amount:'$12.50'},12.5],
    ['GBP',{amount:14.5,billing_address:{email_address:'buyer@example.test',country_code:'GB'}},14.5],
    ['RWF',{amount:1000},1000],
    ['KES',{amount:'15.50 KES'},15.5],
    ['UGX',{amount:1100,country_code:'UG'},1100],
    ['TZS',{amount:1000,currency:'tzs'},1000],
    ['ZAR',{amount:40,currency:'AUTO',country_code:'ZA'},40],
    ['EUR',{amount:'EUR 25.50',country_code:'GB'},25.5]
  ]
  for (const [currency,fields,amount] of cases) {
    const created = await order('CURRENCY-' + currency,fields)
    assert.equal(created.code,200,JSON.stringify(created.result))
    assert.equal(created.result.currency,currency)
    assert.equal(created.result.amount,amount)
    const tracking = created.result.order_tracking_id
    const checkout = await app.request('/public/checkout/' + tracking)
    assert.equal(checkout.result.order.currency,currency)
    const paid = await app.request('/native/api/Sandbox/Simulate',{token,body:{
      order_tracking_id:tracking,instrument_number:app.instrumentNumber('CARD-TEST-001'),test_status:'SUCCESS'
    }})
    assert.equal(paid.result.state,'COMPLETED')
    assert.equal(paid.result.currency,currency)
  }
  const rejected = [
    {amount:'EUR 25.50',currency:'USD'}, {amount:100,country_code:'CA'},
    {amount:'UGX 12.25'}, {amount:'EUR 25.50 USD'}
  ]
  for (const [index,fields] of rejected.entries()) assert.equal((await order('INVALID-CURRENCY-' + index,fields)).code,400)
  const balances = (await app.request('/native/api/Balance/GetBalance',{token})).result.balances
  assert.deepEqual(new Set(balances.map(row => row.currency)),new Set(cases.map(([currency]) => currency)))
  assert.ok(balances.every(row => row.available > 0))
  const dashboard = (await app.request('/portal/dashboard',{cookie:merchant})).result
  assert.equal(dashboard.overviewCurrency,'EUR')
  assert.equal(dashboard.totals.volume,25.5)
  const invoice = await app.request('/native/api/Invoices/Create',{token,body:{
    description:'Billing test',recipient:'buyer@example.test',amount:25.50,billing_address:{country_code:'FR'}
  }})
  assert.equal(invoice.result.currency,'EUR')
  assert.equal(invoice.result.amount,25.5)
  for (const path of ['/native/api/PaymentLinks/Create','/native/api/QRCode/Generate']) {
    const link = await app.request(path,{token,body:{title:'Currency test',amount:'£18.25'}})
    assert.equal(link.result.currency,'GBP')
    assert.equal(link.result.amount,18.25)
    const checkout = await app.request('/public/links/' + link.result.id,{body:{}})
    const linkedOrder = await app.request('/public/checkout/' + checkout.result.order_tracking_id)
    assert.equal(linkedOrder.result.order.currency,'GBP')
  }
  assert.ok(app.bank.reconciliation(app.bank.loadApp('APP-001')).every(row => row.difference === 0))
})

test('admin lists all customer statuses and onboards a merchant with independent API access', async t => {
  const app = await launch(t)
  const admin = await app.login('admin')
  const existingMerchant = await app.login('merchant001')
  const customers = await app.request('/portal/customers', { cookie: admin })
  assert.equal(customers.result.rows.length, 50)
  assert.ok(customers.result.rows.every(row => row.description && row.virtual_card_number && row.mtn_number && row.airtel_number))
  assert.deepEqual(new Set(customers.result.rows.map(row => row.state)),new Set(Object.keys(fixtureStatuses)))
  assert.equal((await app.request('/portal/customers',{cookie:existingMerchant})).code,403)
  assert.equal((await app.request('/native/api/Sandbox/GetTestCustomers',{cookie:existingMerchant})).code,401)
  assert.equal((await app.request('/native/api/Sandbox/GetTestCustomers',{cookie:admin})).result.customers.length,50)
  const body = { action: 'create', name: 'Future Test Merchant', email: 'future@virtualbank.test', application_name: 'Integration Test' }
  assert.equal((await app.request('/portal/merchants', { cookie: existingMerchant, body })).code, 403)
  const created = await app.request('/portal/merchants', { cookie: admin, body })
  assert.equal(created.code, 200)
  assert.ok(created.result.initial_password.length >= 12)
  assert.equal((await app.request('/portal/merchants', { cookie: admin, body })).code, 409)
  const directory = await app.request('/portal/merchants', { cookie: admin })
  assert.ok(!JSON.stringify(directory.result).includes(created.result.initial_password))
  const signedIn = await app.request('/portal/session', { body: {
    email: created.result.email, password: created.result.initial_password
  } })
  assert.equal(signedIn.result.user.role, 'merchant')
  const cookie = signedIn.headers.get('set-cookie').split(';')[0]
  const workspace = await app.request('/portal/credentials', { cookie })
  assert.equal(workspace.result.apps.length, 1)
  assert.equal(workspace.result.app.name, body.application_name)
  assert.equal(workspace.result.app.credential_ready, 0)
  const appId = workspace.result.app.id
  assert.equal((await app.request('/portal/credentials?app=' + appId, { cookie: existingMerchant, body: { action: 'rotate' } })).code, 404)
  const { token } = await app.authorize(cookie, appId)
  const inbox = await app.request('/v3/api/URLSetup/GetIpnList', { token })
  assert.equal(inbox.result[0].url, 'local')
  const order = await app.request('/v3/api/Transactions/SubmitOrderRequest', {
    token, body: app.orderBody('FUTURE-TEST', { notification_id: inbox.result[0].ipn_id })
  })
  assert.equal(order.code, 200)
  const { token: originalToken } = await app.authorize(existingMerchant,'APP-001')
  const orderPath = '/v3/api/Transactions/GetTransactionStatus?orderTrackingId=' + order.result.order_tracking_id
  assert.equal((await app.request(orderPath, { token: originalToken })).code, 404)
  assert.equal((await app.request(orderPath, { token })).code, 200)
})

test('an anonymous visitor can register a merchant and immediately use the merchant API', async t => {
  const app = await launch(t)
  const registration = { name:'Self-service Shop',email:'signup@example.test',password:'SignupTest2026!',role:'admin' }
  const created = await app.request('/portal/register',{body:registration})
  assert.equal(created.code,201)
  assert.equal(created.result.user.role,'merchant')
  assert.equal(created.result.user.email,registration.email)
  assert.equal(created.result.user.test_email,'mountaincreativeltd+selfserviceshop@gmail.com')
  assert.ok(!JSON.stringify(created.result).includes(registration.password))
  const cookie = created.headers.get('set-cookie').split(';')[0]
  const workspace = await app.request('/portal/credentials',{cookie})
  assert.equal(workspace.result.apps.length,1)
  assert.equal(workspace.result.app.name,'Online Store')
  const {token} = await app.authorize(cookie,workspace.result.app.id)
  const ipn = await app.request('/v3/api/URLSetup/GetIpnList',{token})
  assert.equal(ipn.result[0].url,'local')
  assert.equal((await app.request('/portal/merchants',{cookie})).code,403)
  assert.equal((await app.request('/portal/register',{body:registration})).code,409)
  assert.equal((await app.request('/portal/register',{body:{...registration,email:'weak@example.test',password:'short'}})).code,400)
  assert.equal((await app.request('/portal/session',{body:{email:registration.email,password:registration.password}})).code,200)
  assert.equal((await app.request('/portal/config')).result.demo_signin,false)
})

test('refund approval, mobile restrictions, native multiple refunds and cancellation', async t => {
  const app = await launch(t)
  const cookie = await app.login('merchant001')
  const {token} = await app.authorize(cookie,'APP-001')
  const submit = async (reference, instrument) => {
    const created = await app.request('/v3/api/Transactions/SubmitOrderRequest',{token,body:app.orderBody(reference)})
    assert.equal(created.code,200)
    if (!instrument) return created.result.order_tracking_id
    const paid = await app.request('/public/checkout/' + created.result.order_tracking_id,{
      body:{instrument_number:app.instrumentNumber(instrument),scenario:'COMPLETED'}
    })
    assert.equal(paid.code,200)
    return paid.result.order
  }
  const payment = await submit('MTN-REFUND','MTN-TEST-001')
  const request = { confirmation_code:payment.confirmation_code,amount:100,username:'Merchant',remarks:'Sandbox refund' }
  assert.equal((await app.request('/v3/api/Transactions/RefundRequest',{token,body:request})).code,400)
  const native = '/native/api/Transactions/RefundRequest'
  const first = await app.request(native,{token,body:request})
  const second = await app.request(native,{token,body:{...request,amount:9900}})
  assert.equal(first.result.state,'REFUND_PENDING')
  assert.equal(second.result.state,'REFUND_PENDING')
  assert.equal((await app.request(native,{token,body:request})).code,400)
  for (const result of [first,second]) {
    const approved = await app.request('/portal/refunds?app=APP-001',{cookie,body:{action:'approve',refund_id:result.result.refund_id}})
    assert.equal(approved.result.state,'REFUNDED')
  }
  assert.equal(app.bank.balance(app.bank.loadApp('APP-001'),'RWF','merchant'),0)
  assert.equal(app.bank.balance(app.bank.loadApp('APP-001'),'RWF','instrument:MTN-TEST-001'),250000)
  const cancelled = await submit('CANCEL-ONE')
  const cancel = '/v3/api/Transactions/CancelOrder'
  assert.equal((await app.request(cancel,{token,body:{order_tracking_id:cancelled}})).code,200)
  assert.equal((await app.request(cancel,{token,body:{order_tracking_id:cancelled}})).code,409)
  assert.equal((await app.request('/public/checkout/' + cancelled,{body:{instrument_number:app.instrumentNumber('CARD-TEST-001')}})).code,409)
})

test('admin cards and signed-in documentation show complete fictional test card records', async t => {
  const app = await launch(t)
  const admin = await app.login('admin')
  const merchant = await app.login('merchant001')
  const cards = await app.request('/portal/cards',{cookie:admin})
  assert.equal(cards.result.rows.length,50)
  assert.deepEqual(cards.result.rows.find(row => row.id === 'CARD001'),{
    id:'CARD001',customer_id:'CUST001',cardholder:'Maya Niyera',card_type:'Virtual debit card',
    network:'Visa',card_number:'4242424242424242',expiry:'12/30',cvv:'123',currency:'RWF'
  })
  assert.equal((await app.request('/portal/cards',{cookie:merchant})).code,403)
  const docs = await app.request('/public/docs',{cookie:merchant})
  assert.equal(docs.result.testCustomers[0].virtual_card_number,'4242424242424242')
  assert.ok(docs.result.testCustomers.every(row => !('cvv' in row) && !('expiry' in row)))
  assert.deepEqual(docs.result.testCards,cards.result.rows)
  assert.equal(new Set(docs.result.testCards.map(row => row.cardholder)).size,50)
  assert.deepEqual(docs.result.testCards.slice(0,4).map(row => row.cardholder),[
    'Maya Niyera','Yusuf Mugisha','Mariam Mukamana','Emmanuel Niyonzima'
  ])
  const signedPortalDocs = await app.request('/portal/docs',{cookie:merchant})
  assert.deepEqual(signedPortalDocs.result.testCards,docs.result.testCards)
  const guestDocs = await app.request('/public/docs')
  assert.equal(Object.hasOwn(guestDocs.result,'testCards'),false)
  for (const detail of ['Maya Niyera','Yusuf Mugisha','4242 4242 4242 4242','12/30','123','RWF']) {
    assert.ok(guestDocs.result.guide.html.includes(detail))
  }
})

test('merchant documentation publishes sandbox numbers that work for checkout and API simulation', async t => {
  const app = await launch(t)
  const merchant = await app.login('merchant001')
  const {token} = await app.authorize(merchant,'APP-001')
  const docs = await app.request('/portal/docs',{cookie:merchant})
  const catalog = docs.result.testCustomers
  assert.equal(catalog.length,50)
  const listed = await app.request('/native/api/Sandbox/GetTestCustomers',{token})
  assert.deepEqual(listed.result.customers,catalog)
  assert.ok(catalog.every(row => !('name' in row) && !('bank_account' in row)))
  const numbers = catalog.flatMap(row => [row.virtual_card_number,row.mtn_number,row.airtel_number])
  assert.equal(new Set(numbers).size,150)
  for (const row of catalog) {
    assert.match(row.virtual_card_number,row.card_network === 'Visa' ? /^4\d{15}$/ : /^55\d{14}$/)
    const digits = [...row.virtual_card_number].reverse().map(Number)
    const luhn = digits.reduce((sum,digit,index) => sum + (index % 2 ? (digit > 4 ? 2 * digit - 9 : 2 * digit) : digit),0)
    if (row.id === 'CUST001') {
      assert.equal(row.virtual_card_number,'4242424242424242')
      assert.equal(luhn % 10,0)
    } else {
      assert.notEqual(luhn % 10,0)
    }
    assert.match(row.mtn_number,/^078\d{7}$/)
    assert.match(row.airtel_number,/^073\d{7}$/)
  }
  const [visa,mtn] = catalog
  for (const input of [
    { number:visa.virtual_card_number.match(/.{4}/g).join(' '),mode:'checkout' },
    { number:mtn.mtn_number,mode:'simulate' }
  ]) {
    const order = await app.request('/v3/api/Transactions/SubmitOrderRequest',{token,body:app.orderBody('CATALOG-' + input.mode,{
      billing_address:{email_address:'buyer@example.test'}
    })})
    const tracking = order.result.order_tracking_id
    const body = {instrument_number:input.number,test_status:'SUCCESS'}
    if (input.mode === 'checkout') {
      const result = await app.request('/public/checkout/' + tracking,{body:{...body,method:'CARD'}})
      assert.equal(result.result.order.state,'COMPLETED')
    } else {
      const result = await app.request('/native/api/Sandbox/Simulate',{token,body:{...body,order_tracking_id:tracking}})
      assert.equal(result.result.state,'COMPLETED')
    }
  }
})

test('signed-in developers can download the complete sandbox customer workbook', async t => {
  const app = await launch(t)
  const path = '/portal/download/test-customers.xlsx'
  assert.equal((await app.request(path)).code,401)
  const merchant = await app.login('merchant001')
  const admin = await app.login('admin')
  const { result:docs } = await app.request('/public/docs',{ cookie:merchant })
  const download = await app.request(path,{ cookie:merchant })
  assert.equal(download.code,200)
  assert.equal((await app.request(path,{ cookie:admin })).code,200)
  assert.match(download.headers.get('content-disposition'),/^attachment; filename="vbank-test-customers\.xlsx"$/)
  assert.equal(download.headers.get('cache-control'),'no-store')
  const rows = await readSheet(download.result,'Test customers')
  const cards = new Map(docs.testCards.map(card => [card.customer_id,card]))
  const headerIndex = rows.findIndex(row => row[0] === 'Customer ID')
  assert.ok(headerIndex >= 0)
  assert.equal(rows[headerIndex].length,15)
  assert.deepEqual(rows[headerIndex].slice(-4),['Card currency','MTN number','Airtel number','Supported payment currencies'])
  assert.equal(docs.sampleFixture.card_currency,'RWF')
  assert.equal(docs.currencies.length,8)
  assert.equal(rows.length - headerIndex - 1,docs.testCustomers.length)
  for (const [index,customer] of docs.testCustomers.entries()) {
    const card = cards.get(customer.id)
    assert.deepEqual(rows[headerIndex + 1 + index],[
      customer.id,card.cardholder,customer.profile,customer.purpose,customer.state,
      card.id,card.card_type,card.network,card.card_number,card.expiry,card.cvv,card.currency,
      customer.mtn_number,customer.airtel_number,docs.currencies.join(', ')
    ])
  }
})

test('all users have unique Gmail aliases with role and billing isolation', async t => {
  const app = await launch(t)
  assert.equal(app.store.get('SELECT COUNT(*) n FROM user_test_emails').n,61)
  const admin = await app.login('admin')
  const {result:directory} = await app.request('/portal/customers',{cookie:admin})
  const aline = directory.rows.find(row => row.id === 'CUST001')
  assert.equal(aline.test_email,'mountaincreativeltd+alineuwase@gmail.com')
  assert.ok(directory.rows.every(row => /^mountaincreativeltd\+[a-z0-9]+@gmail\.com$/.test(row.test_email)))
  assert.equal((await app.request('/portal/session',{body:{email:aline.test_email,password:DEMO_PASSWORD}})).code,401)
  const merchantSession = await app.request('/portal/session',{body:{
    email:'MountainCreativeLtd+DemoMerchant@gmail.com',password:DEMO_PASSWORD
  }})
  assert.equal(merchantSession.result.user.id,'MER-001')
  const merchant = merchantSession.headers.get('set-cookie').split(';')[0]
  const catalog = (await app.request('/portal/docs',{cookie:merchant})).result.testCustomers
  assert.ok(catalog.every(row => !('test_email' in row)))
  const duplicate = await app.request('/portal/merchants',{cookie:admin,body:{
    action:'create',name:'Duplicate alias',email:aline.test_email
  }})
  assert.equal(duplicate.code,409)
  const added = await app.request('/portal/merchants',{cookie:admin,body:{
    action:'create',name:'Demo Merchant',email:'new-merchant@virtualbank.test'
  }})
  assert.equal(added.result.test_email,'mountaincreativeltd+demomerchant2@gmail.com')
  const team = await app.request('/portal/team?app=APP-001',{cookie:merchant,body:{
    action:'create',name:'Éric Example',email:'eric@virtualbank.test',password:'Test password 2026',permission:'viewer'
  }})
  assert.equal(team.result.test_email,'mountaincreativeltd+ericexample@gmail.com')
  const {token} = await app.authorize(merchant,'APP-001')
  const order = await app.request('/v3/api/Transactions/SubmitOrderRequest',{token,body:app.orderBody('EMAIL-ALIAS',{
    billing_address:{email_address:aline.test_email}
  })})
  assert.equal(order.code,200)
  const checkout = '/public/checkout/' + order.result.order_tracking_id
  const wrongCustomer = await app.request(checkout,{body:{instrument_number:app.instrumentNumber('MTN-TEST-002'),test_status:'SUCCESS'}})
  assert.equal(wrongCustomer.code,403)
  const assignedCustomer = await app.request(checkout,{body:{instrument_number:aline.mtn_number,test_status:'SUCCESS'}})
  assert.equal(assignedCustomer.result.order.state,'COMPLETED')
})

test('all 72 status and channel combinations work through checkout without customer login', async t => {
  const app = await launch(t)
  const admin = await app.login('admin')
  const merchant = await app.login('merchant001')
  const {token} = await app.authorize(merchant,'APP-001')
  assert.equal((await app.request('/native/api/Customers/GetList',{token})).code,403)
  assert.ok(!Object.hasOwn((await app.request('/native/api/Sandbox/GetScenarios',{token})).result,'customers'))
  assert.equal((await app.request('/portal/test-plan',{cookie:merchant})).code,403)
  const fixtures = (await app.request('/portal/test-plan',{cookie:admin})).result.rows
  assert.equal(fixtures.length,72)
  for (const channel of ['Visa card','Mastercard','MTN MoMo','Airtel Money']) {
    assert.deepEqual(new Set(fixtures.filter(row => row.channel === channel).map(row => row.state)),new Set(Object.keys(fixtureStatuses)))
  }
  const mapped = { SUCCESS:'COMPLETED', DECLINED:'REJECTED', ON_HOLD:'PENDING',
    CAPTURED:'COMPLETED', SETTLED:'COMPLETED', REFUND_PENDING:'COMPLETED' }
  for (const fixture of fixtures) {
    const created = await app.request('/v3/api/Transactions/SubmitOrderRequest',{token,body:app.orderBody('TEST-' + fixture.id,{
      billing_address:{email_address:'buyer@example.test'}
    })})
    assert.equal(created.code,200,fixture.state)
    const key = created.result.order_tracking_id
    const path = '/public/checkout/' + key
    const method = {'MTN MoMo':'MTN','Airtel Money':'AIRTEL'}[fixture.channel] || 'CARD'
    const wrong = await app.request(path,{body:{instrument_number:fixture.number,method:method === 'CARD' ? 'MTN' : 'CARD'}})
    assert.equal(wrong.code,400)
    const settled = await app.request(path,{body:{instrument_number:fixture.number,method,test_status:fixture.state}})
    assert.equal(settled.code,200,JSON.stringify(settled.result))
    assert.equal(settled.result.order.state,mapped[fixture.state] || fixture.state)
    assert.equal(settled.result.order.customer,'')
    assert.ok(!JSON.stringify(settled.result).includes(fixture.number))
    const account = app.bank.loadApp('APP-001')
    if (fixture.state === 'REFUND_PENDING') assert.equal(app.store.get('SELECT state FROM refunds WHERE order_id=?',key).state,'REFUND_PENDING')
    if (fixture.state === 'SETTLED') assert.ok(app.bank.balance(account,'RWF','settled') > 0)
  }
  assert.ok(app.bank.reconciliation(app.bank.loadApp('APP-001')).every(row => row.difference === 0))
})

test('recurring consent, clock, IPN retry, QR link and scoped SQLite reset across restart', async t => {
  const folder = await mkdtemp(join(tmpdir(),'vbank-test-'))
  const dbPath = join(folder,'bank.sqlite')
  const app = await launch(t,dbPath)
  const originalNumber = app.instrumentNumber('CARD-TEST-001')
  const cookie = await app.login('merchant001')
  const {token} = await app.authorize(cookie,'APP-001')
  const another = await app.login('merchant002')
  const second = await app.authorize(another,'APP-002')
  const otherOrder = await app.request('/v3/api/Transactions/SubmitOrderRequest',{
    token:second.token,body:app.orderBody('OTHER',{notification_id:'inbox-002'})
  })
  assert.equal(otherOrder.code,200)
  assert.equal((await app.request('/v3/api/URLSetup/RegisterIPN',{token,body:{url:'http://127.0.0.1:1234',ipn_notification_type:'GET'}})).code,400)
  const registered = await app.request('/native/api/URLSetup/RegisterIPN',{token,body:{url:'local',ipn_notification_type:'GET'}})
  assert.equal(registered.code,200)
  await app.request('/portal/simulation?app=APP-001',{cookie,body:{scenario:'DEFAULT',notification_rule:'RETRY'}})
  const start = new Date(Date.now() + 86400000).toISOString().slice(0,10)
  const end = new Date(Date.now() + 4 * 86400000).toISOString().slice(0,10)
  const created = await app.request('/v3/api/Transactions/SubmitOrderRequest',{token,body:app.orderBody('SUB-ONE',{
    notification_id:registered.result.ipn_id,account_number:'SUB-TEST-001',subscription_details:{start_date:start,end_date:end,frequency:'DAILY'}
  })})
  assert.equal(created.code,200)
  const tracking = created.result.order_tracking_id
  const endpoint = '/public/checkout/' + tracking
  assert.equal((await app.request(endpoint,{body:{instrument_number:app.instrumentNumber('CARD-TEST-001')}})).code,400)
  assert.equal((await app.request(endpoint,{body:{instrument_number:app.instrumentNumber('MTN-TEST-001'),consent:true}})).code,400)
  assert.equal((await app.request(endpoint,{body:{instrument_number:app.instrumentNumber('CARD-TEST-001'),consent:true,scenario:'COMPLETED'}})).result.order.state,'COMPLETED')
  await app.inbox.tick()
  const events = await app.request('/native/api/IPN/GetDeliveryLogs',{token})
  assert.equal(events.result.deliveries[0].state,'RETRY')
  const delivery = events.result.deliveries[0].id
  await app.request('/native/api/IPN/Retry',{token,body:{delivery_id:delivery}})
  await app.inbox.tick()
  assert.equal(app.inbox.logs('APP-001').find(entry => entry.id === delivery).state,'DELIVERED')
  const clock = await app.request('/native/api/Sandbox/AdvanceTime',{token,body:{hours:25}})
  assert.ok(clock.result.renewals_processed >= 1)
  const transactions = await app.request('/native/api/Transactions/GetTransactions',{token})
  const renewed = transactions.result.transactions.find(entry => entry.source === 'RECURRING')
  assert.equal(renewed.subscription_transaction_info.account_reference,'SUB-TEST-001')
  const qr = await app.request('/native/api/QRCode/Generate',{token,body:{title:'Pay by QR',amount:1000,currency:'RWF'}})
  assert.equal(qr.code,200)
  assert.match((await app.request(new URL(qr.result.qr_url).pathname)).result,/<svg/)
  const opened = await app.request('/public/links/' + qr.result.id,{body:{}})
  assert.equal(opened.code,200)
  const invoice = await app.request('/native/api/Invoices/Create',{token,body:{
    description:'School invoice',recipient:'customer001@virtualbank.test',currency:'RWF',amount:1000
  }})
  assert.equal(invoice.code,200)
  const settlement = await app.request('/native/api/Settlements/Request',{token,body:{currency:'RWF',amount:1000}})
  assert.equal(settlement.code,200)
  await app.close()

  const reopened = await launch(t,dbPath)
  try {
    assert.equal(reopened.instrumentNumber('CARD-TEST-001'),originalNumber)
    const status = id => '/v3/api/Transactions/GetTransactionStatus?orderTrackingId=' + id
    assert.equal((await reopened.request(status(tracking),{token})).result.status_code,1)
    assert.equal((await reopened.request('/native/api/Sandbox/Reset',{token,body:{confirm:'RESET'}})).code,200)
    assert.equal((await reopened.request(status(tracking),{token})).code,404)
    assert.equal((await reopened.request(status(otherOrder.result.order_tracking_id),{token:second.token})).code,200)
    assert.equal(reopened.store.get('SELECT COUNT(*) n FROM customers').n,50)
    assert.equal(reopened.store.get('SELECT COUNT(*) n FROM journal WHERE app_id=?','APP-001').n,0)
  } finally {
    await reopened.close()
    await rm(folder,{recursive:true,force:true})
  }
})
