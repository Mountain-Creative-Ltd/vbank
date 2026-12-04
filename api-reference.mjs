import { currencies, methods, fixtureStatuses } from './db.mjs'
import { paymentOutcomes, statusLabels, notificationRules } from './engine.mjs'

const currency = { type:'string', enum:Object.keys(currencies), example:'RWF' }
const str = (example, description) => ({ type:'string', example, ...(description ? { description } : {}) })
const amount = { oneOf:[{type:'number',exclusiveMinimum:0},{type:'string',pattern:'^\\d+(\\.\\d{1,2})?$'}], example:10000,
  description:'Positive amount in major currency units. Use whole units for RWF and UGX.' }
const opt = schema => ({ ...schema, optional:true })
const paymentCurrency = opt({ ...currency,enum:[...Object.keys(currencies),'AUTO'],
  description:'Explicit ISO code, or AUTO to detect from the amount or billing country. Defaults to RWF without a currency hint.' })
const detectAmount = { oneOf:[{type:'number',exclusiveMinimum:0},{type:'string',maxLength:40}],example:'EUR 25.50',
  description:'A positive amount in major units. Optional ISO prefix or suffix, or use $, €, or £. RWF and UGX require whole units.' }
const countryCode = opt(str('FR','Two-letter billing country. Used when the currency field and amount contain no currency.'))
const tracking = str('024528d8-ac4f-4228-9ad7-a50b7c38ef7e','Order tracking ID from order submission.')
const reference = { ...str('ORDER-10001'),maxLength:50,pattern:'^[a-zA-Z0-9_.:-]+$' }
const confirmation = str('VB-MTN-F8518ACD-F915-4471')
const timestamp = '2026-12-04T12:00:00.000Z'
const identifier = str('466dc063-6c0a-44ae-8f69-d9e44d0cd42e')
const outcome = (choices, example) => ({ type:'string',enum:choices,example })
const envelope = fields => ({ ...fields,error:null,status:'200' })
const list = (key, example) => envelope({ [key]:[example] })
const orderResult = (origin,code = 'RWF',value = 10000) => envelope({ order_tracking_id:tracking.example,merchant_reference:reference.example,
  redirect_url:origin + '/checkout/' + tracking.example,currency:code,amount:value })
const statusResult = envelope({ payment_method:'MTN',amount:10000,created_date:timestamp,confirmation_code:confirmation.example,
  payment_status_description:'Completed',description:'Test order',message:'Request processed successfully',
  payment_account:'Sandbox MTN',call_back_url:'https://merchant.example.test/return?OrderTrackingId=' + tracking.example + '&OrderMerchantReference=ORDER-10001&OrderNotificationType=CALLBACKURL',
  status_code:1,merchant_reference:reference.example,currency:'RWF' })
const nativeTransaction = { ...statusResult,id:tracking.example,order_tracking_id:tracking.example,order_status:'COMPLETED',
  payment_state:'COMPLETED',state:'COMPLETED',source:'API',customer:'',branch:null,fee:150,app_id:'APP-001' }
const ipn = envelope({ url:'local',ipn_id:'inbox-001',ipn_notification_type_description:'POST',ipn_notification_type:1,ipn_status:1,ipn_status_description:'Active' })
const link = origin => ({ id:identifier.example,app_id:'APP-001',title:'Test payment',amount:25.50,
  currency:'EUR',active:1,kind:'LINK',created_at:timestamp,url:origin + '/pay/' + identifier.example })
const invoice = origin => ({ id:identifier.example,app_id:'APP-001',order_id:tracking.example,recipient:'customer002@virtualbank.test',
  due_at:null,...orderResult(origin,'EUR',25.50),state:'INITIATED' })
const settlement = { id:identifier.example,app_id:'APP-001',amount:500,currency:'RWF',state:'COMPLETED',created_at:timestamp }
const subscription = { id:identifier.example,order_id:tracking.example,account_number:'SUB-CUS-002',frequency:'MONTHLY',
  start_at:timestamp,end_at:'2027-12-31T23:59:59.999Z',next_at:'2027-01-04T12:00:00.000Z',state:'ACTIVE',
  consented_at:timestamp,last_order_id:null,retry_at:null,period_at:null,attempts:0,
  reference:reference.example,app_id:'APP-001',amount:10000,currency:'RWF' }
const buyerEmail = 'buyer@example.test'
const fixtureExample = { id:'CUST001',state:'SUCCESS',
  virtual_card_number:'4242424242424242',mtn_number:'0780000001',airtel_number:'0730000001',
  card_network:'Visa',profile:'Active customer',purpose:'Successful card payments',description:'Payment completed successfully.' }
const billing = { type:'object',description:'Supply at least one contact field.',anyOf:[{required:['email_address']},{required:['phone_number']}],
  properties:{email_address:{type:'string',format:'email'},phone_number:{type:'string'},first_name:{type:'string'},last_name:{type:'string'},
    country_code:{type:'string'},city:{type:'string'},state:{type:'string'},middle_name:{type:'string'},line_1:{type:'string'},
    line_2:{type:'string'},postal_code:{type:['string','integer']},zip_code:{type:['string','integer']}},
  example:{email_address:buyerEmail} }
const frequency = ['DAILY','WEEKLY','MONTHLY','YEARLY']
const date = str('2026-12-05','ISO YYYY-MM-DD or DD-MM-YYYY.')
const subscriptionDetails = { type:'object',required:['start_date','end_date','frequency'],properties:{
  start_date:date,end_date:date,frequency:outcome([...frequency,'QUARTERLY'],'MONTHLY')
},example:{start_date:'2026-12-05',end_date:'2027-12-31',frequency:'MONTHLY'} }
const paymentInput = { title:str('Test payment'),amount:detectAmount,currency:paymentCurrency,country_code:countryCode }
const subscriptionResponse = envelope({ subscription })
const refund = { id:identifier.example,order_id:tracking.example,amount:10000,state:'REFUND_PENDING',mode:'native',
  username:'Sandbox operator',remarks:'Test refund',created_at:timestamp,updated_at:timestamp,reference:reference.example,currency:'RWF' }

const entries = {
  'Auth/RequestToken':['Issue a bearer token valid for five minutes. Rotation or revocation invalidates existing application tokens.',
    { consumer_key:str('vb_test_replace_me'),consumer_secret:str('vbs_replace_me') },
    envelope({token:'replace_with_issued_bearer_token',expiryDate:'2026-12-04T12:05:00.000Z',message:'Authentication successful'})],
  'URLSetup/RegisterIPN':['Register or retrieve a notification destination for the application. Use local for the sandbox inbox or an allowlisted HTTPS URL.',
    { url:str('local'),ipn_notification_type:outcome(['GET','POST'],'POST') },ipn],
  'URLSetup/GetIpnList':['List the application’s IPN registrations, including inactive destinations.',{},[ipn]],
  'Transactions/SubmitOrderRequest':['Create an unpaid order and return its hosted checkout URL, amount, and detected currency. Provide a callback URL or configure an application default. Recurring orders require consent and a test card. QUARTERLY is native-only.',
    { id:reference,currency:paymentCurrency,amount:detectAmount,country_code:countryCode,description:{...str('Test order'),maxLength:100},
      callback_url:{...opt(str('https://merchant.example.test/return')),format:'uri'},notification_id:str('inbox-001'),
      billing_address:billing,cancellation_url:opt(str('https://merchant.example.test/cancel')),
      redirect_mode:opt(outcome(['TOP_WINDOW','PARENT_WINDOW'],'TOP_WINDOW')),branch:opt(str('Online Store')),
      account_number:opt(str('SUB-CUS-002')),subscription_details:opt(subscriptionDetails) },origin => orderResult(origin,'EUR',25.50)],
  'Transactions/GetTransactionStatus':['Read the latest status using the order tracking ID. Always verify this after a checkout callback or IPN.',
    { orderTrackingId:tracking },statusResult,nativeTransaction],
  'Transactions/RefundRequest':['Queue a refund for approval in the merchant portal. Compatibility mode accepts one refund request per payment, full only for mobile channels.',
    { confirmation_code:confirmation,amount,username:str('Sandbox operator'),remarks:str('Test refund') },
    {status:'200',message:'Refund request accepted'},envelope({refund_id:identifier.example,state:'REFUND_PENDING',message:'Refund request accepted'})],
  'Transactions/CancelOrder':['Cancel an initiated, pending, or failed order. A captured payment requires a refund or an eligible reversal.',
    { order_tracking_id:tracking },{status:'200',message:'Order cancelled'},origin => ({...orderResult(origin),state:'CANCELLED',message:'Order cancelled'})],
  'Balance/GetBalance':['Return available, settled, and fee balances in major units for one or all supported currencies.',
    { currency:opt(currency) },list('balances',{currency:'RWF',available:9850,settled:0,fees:150})],
  'Transactions/GetTransactions':['List up to 200 recent orders, newest first. Optional filters apply to the recent results.',
    { state:opt(outcome(statusLabels,'COMPLETED')),currency:opt(currency) },list('transactions',nativeTransaction)],
  'Transactions/GetTransactionByReference':['Look up an application order by merchant reference.',{merchant_reference:reference},nativeTransaction],
  'Transactions/GetRefundStatus':['Look up a refund by the ID returned in native mode.',{refund_id:identifier},envelope({refund})],
  'Transactions/ReversePayment':['Reverse an eligible completed payment and return funds to the original test instrument.',
    {order_tracking_id:tracking},{...nativeTransaction,order_status:'REVERSED',payment_state:'REVERSED',state:'REVERSED',
      payment_status_description:'Reversed',status_code:3}],
  'PaymentLinks/Create':['Create a reusable payment link that creates a new order for each checkout.',paymentInput,origin => envelope(link(origin))],
  'PaymentLinks/GetList':['List the application’s links, including generated QR links.',{},origin => list('links',link(origin))],
  'PaymentLinks/Deactivate':['Stop an active link from creating new checkouts.',{link_id:identifier},envelope({link_id:identifier.example,state:'INACTIVE'})],
  'Invoices/Create':['Create an invoice with a hosted checkout. If provided, the due date must be in the future.',
    {description:str('School fees'),recipient:str(buyerEmail),amount:detectAmount,currency:paymentCurrency,country_code:countryCode,due_date:opt(date),id:opt(reference)},invoice],
  'Invoices/GetStatus':['Return the invoice and its current order state.',{invoice_id:identifier},invoice],
  'QRCode/Generate':['Create a payment link and return a URL for its scannable SVG QR code.',paymentInput,
    origin => envelope({...link(origin),kind:'QR',qr_url:origin + '/qr/' + identifier.example + '.svg'})],
  'Settlements/Request':['Move available funds to the virtual settled balance immediately.',{amount:{...amount,example:500},currency},envelope({settlement})],
  'Settlements/GetStatus':['Look up a virtual settlement by ID.',{settlement_id:identifier},envelope({settlement})],
  'Settlements/GetList':['List the application’s virtual settlements.',{},list('settlements',settlement)],
  'PaymentMethods/GetList':['Return the three test payment channels and whether each is enabled.',{},
    envelope({methods:methods.map(name => ({name,enabled:true}))})],
  'Customers/GetList':['List sandbox customer records. Administrator session required.',{},
    list('customers',{...fixtureExample,name:'Example fixture',bank_account:'VB-ACC-EXAMPLE',
      test_email:'mountaincreativeltd+examplefixture@gmail.com'})],
  'Subscriptions/GetList':['List subscription states, consent, and renewal schedule details.',{},list('subscriptions',subscription)],
  'Subscriptions/Pause':['Pause an active subscription.',{subscription_id:identifier},envelope({subscription:{...subscription,state:'PAUSED'}})],
  'Subscriptions/Resume':['Resume a paused subscription.',{subscription_id:identifier},subscriptionResponse],
  'Subscriptions/Cancel':['Stop future renewals for a subscription.',{subscription_id:identifier},envelope({subscription:{...subscription,state:'CANCELLED'}})],
  'Reports/Transactions':['Return captured totals per currency and up to 200 recent orders.',{},
    envelope({totals:[{currency:'RWF',count:1,gross:10000,fees:150}],transactions:[nativeTransaction]})],
  'Reports/Reconciliation':['Return up to 500 ledger journals. Credits, debits, and differences use integer minor units.',{},
    list('journals',{id:identifier.example,currency:'RWF',kind:'PAYMENT',reference:tracking.example,created_at:timestamp,difference:0,credits:10000,debits:10000})],
  'IPN/GetDeliveryLogs':['Return up to 150 recent deliveries with their attempt history.',{},
    list('deliveries',{id:identifier.example,app_id:'APP-001',order_id:tracking.example,ipn_id:'inbox-001',
      event:'PAYMENT_CHANGED',state:'DELIVERED',attempts:1,method:'POST',mode:'compat',url:'local',rule:'NORMAL',
      snapshot:{event_id:identifier.example,order_tracking_id:tracking.example,merchant_reference:reference.example,
        order_status:'COMPLETED',payment_status:'COMPLETED',event:'PAYMENT_CHANGED'},
      created_at:timestamp,next_at:timestamp,history:[{result:'DELIVERED',http_status:200,detail:'Sandbox inbox acknowledged the event.',created_at:timestamp}]})],
  'IPN/Retry':['Queue an existing notification for replay with normal delivery behavior.',{delivery_id:identifier},envelope({delivery_id:identifier.example})],
  'Sandbox/Simulate':['Make one payment attempt on an initiated order with a sandbox number. Choose either test_status for a banking fixture or scenario for an engine outcome. API_TIMEOUT can return HTTP 504 after payment commits.',
    { order_tracking_id:tracking,instrument_number:str('0780000002','Use a number from the merchant test fixtures.'),scenario:opt(outcome(['DEFAULT',...paymentOutcomes],'COMPLETED')),
      test_status:opt(outcome(Object.keys(fixtureStatuses),'SUCCESS')),
      consent:opt({type:'boolean',example:true,description:'Required for recurring orders.'}) },nativeTransaction],
  'Sandbox/Reset':['Clears order, payment, balance, and delivery activity for the application. Returns its test balances to their starting amounts.',
    {confirm:outcome(['RESET'],'RESET')},envelope({message:'Application sandbox reset.'})],
  'Sandbox/GetTestCustomers':['List 50 reusable test fixtures with their profile, default status, and test payment numbers. Requires the sandbox permission or an administrator session.',{},list('customers',fixtureExample)],
  'Sandbox/AdvanceTime':['Advance this application’s clock and run due renewals and expirations. Authentication expiry uses real time.',
    {hours:{type:'integer',minimum:1,maximum:8784,example:24}},envelope({time:timestamp,renewals_processed:0})],
  'Sandbox/GetScenarios':['List supported test outcomes, notification rules, and transaction lifecycle states.',{},
    envelope({outcomes:paymentOutcomes,notifications:notificationRules,lifecycle:statusLabels,test_statuses:Object.keys(fixtureStatuses)})],
  'Sandbox/ResolvePending':['Resolve an existing pending, processing, or authorized payment.',
    {order_tracking_id:tracking,scenario:outcome(['COMPLETED','FAILED','REJECTED'],'COMPLETED')},nativeTransaction]
}

export function describeRoutes(routes, origin) {
  return routes.map(route => {
    const key = route.path.slice('/api/'.length)
    const entry = entries[key]
    if (!entry) throw new Error('Missing API documentation for ' + key)
    const [description,fields,response,nativeResponse] = entry
    const group = key.split('/')[0]
    const primaryPath = (route.compatibility ? '/v3' : '/native') + route.path
    const show = value => typeof value === 'function' ? value(origin) : value
    return {...route,key,group,description,fields,primaryPath,response:show(response),nativeResponse:show(nativeResponse ?? response)}
  })
}

function responseSchema(value) {
  if (value === null) return {}
  if (Array.isArray(value)) return {type:'array',items:value.length ? responseSchema(value[0]) : {}}
  if (typeof value === 'object') return {type:'object',properties:Object.fromEntries(
    Object.entries(value).map(([key,field]) => [key,responseSchema(field)])
  )}
  return {type:typeof value}
}

function operation(route, native) {
  const requestFields = Object.entries(route.fields)
  const required = requestFields.filter(([,field]) => !field.optional).map(([name]) => name)
  const schemaOnly = ({ example,optional,...schema }) => schema
  const response = native ? route.nativeResponse : route.response
  const json = (schema,example) => ({'application/json':{schema,example}})
  const parameters = route.method === 'GET' ? requestFields.map(([name,field]) => ({
    name,in:'query',required:!field.optional,schema:schemaOnly(field),example:field.example
  })) : route.scope && route.key !== 'Sandbox/Reset' ? [{name:'Idempotency-Key',in:'header',required:false,
    schema:{type:'string',maxLength:120},description:'Replay the original response for the same application, operation, and request body.'}] : []
  const documented = {
    operationId:route.key.replace('/','_') + (native ? '_native' : '_v3'),
    tags:[route.group],summary:route.description,
    security:route.scope === 'admin' ? [{adminSession:[]}] : route.key === 'Sandbox/GetTestCustomers' ?
      [{bearerAuth:[]},{adminSession:[]}] : route.scope ? [{bearerAuth:[]}] : [],
    ...(route.scope ? {'x-virtualbank-permission':route.scope} : {}),
    ...(parameters.length ? {parameters} : {}),
    responses:{
      200:{description:'Successful request.',content:json(responseSchema(response),response)},
      400:{ $ref:'#/components/responses/InvalidRequest' },
      ...(route.scope || route.key === 'Auth/RequestToken' ? {401:{$ref:'#/components/responses/Unauthorized'}} : {}),
      ...(route.scope ? {403:{$ref:'#/components/responses/Forbidden'},404:{$ref:'#/components/responses/NotFound'}} : {}),
      ...(route.method === 'POST' && route.scope ? {409:{$ref:'#/components/responses/Conflict'}} : {}),
      ...(route.method === 'POST' ? {415:{$ref:'#/components/responses/UnsupportedMediaType'}} : {}),
      ...(route.key === 'Sandbox/Simulate' ? {504:{description:'Simulation timed out. Payment may have completed.',
        content:json({$ref:'#/components/schemas/Error'},{status:'504',error:{type:'timeout',code:'sandbox_timeout',
          message:'The simulation timed out. Verify the order independently.'}})}} : {})
    }
  }
  if (route.method === 'POST') {
    const properties = Object.fromEntries(requestFields.map(([name,field]) => [name,schemaOnly(field)]))
    if (!native && route.key === 'Transactions/SubmitOrderRequest') properties.subscription_details = {
      ...properties.subscription_details,properties:{...properties.subscription_details.properties,frequency:{type:'string',enum:frequency}}
    }
    documented.requestBody = {required:true,content:json({type:'object',required,properties},
      Object.fromEntries(requestFields.filter(([,field]) => !field.optional).map(([name,field]) => [name,field.example])))}
  }
  return documented
}

export function openApi(routes, origin) {
  const paths = {}
  for (const route of describeRoutes(routes,origin)) {
    for (const prefix of ['/v3','/native']) {
      const path = prefix + route.path
      paths[path] = { ...paths[path], [route.method.toLowerCase()]:operation(route,prefix === '/native') }
    }
  }
  const errors = { InvalidRequest:'Invalid or missing input.', Unauthorized:'Credentials or bearer token are invalid or expired.',
    Forbidden:'Application permission is missing.',NotFound:'The resource is unavailable to this application.',
    Conflict:'The request conflicts with application or resource state.',UnsupportedMediaType:'Send application/json.' }
  return {
    openapi:'3.1.0',info:{title:'Virtual Bank Sandbox API',version:'1.0.0',
      description:'Merchant API for sandbox payments. Use /v3 for Pesapal-style contracts and /native for extended responses.'},
    servers:[{ url:origin }],paths,
    components:{securitySchemes:{bearerAuth:{type:'http',scheme:'bearer'},adminSession:{type:'apiKey',in:'cookie',name:'vbank_session'}},
      schemas:{ Error:{type:'object',required:['error','status'],properties:{status:{type:'string'},error:{type:'object',
        required:['type','code','message'],properties:{type:{type:'string'},code:{type:'string'},message:{type:'string'}}}}}},
      responses:Object.fromEntries(Object.entries(errors).map(([name,description]) => [name,{description,
        content:{'application/json':{schema:{$ref:'#/components/schemas/Error'}}}}]))}
  }
}
