const effectiveOrigin = '{{baseUrl}}'
const order = '{{orderTrackingId}}'
const payment = { title: 'Sandbox payment', currency: 'RWF', amount: 10000 }
const examples = {
  RequestToken: { consumer_key: '{{consumer_key}}', consumer_secret: '{{consumer_secret}}' },
  RegisterIPN: { url: 'local', ipn_notification_type: 'POST' },
  SubmitOrderRequest: { id: '{{$guid}}', currency: 'RWF', amount: 10000, description: 'Sandbox test order',
    callback_url: effectiveOrigin + '/', notification_id: '{{notificationId}}',
    billing_address: { email_address: 'buyer@example.test' } },
  GetTransactionStatus: { orderTrackingId: order },
  RefundRequest: { confirmation_code: '{{confirmationCode}}', amount: 10000, username: 'Sandbox operator', remarks: 'Test refund' },
  CancelOrder: { order_tracking_id: order },
  GetBalance: { currency: 'RWF' },
  GetTransactionByReference: { merchant_reference: '{{merchantReference}}' },
  GetRefundStatus: { refund_id: '{{refundId}}' },
  ReversePayment: { order_tracking_id: order },
  PaymentLinksCreate: payment,
  Deactivate: { link_id: '{{linkId}}' },
  InvoicesCreate: { description: 'Sandbox invoice', recipient: 'customer001@virtualbank.test', amount: 10000, currency: 'RWF' },
  InvoicesGetStatus: { invoice_id: '{{invoiceId}}' },
  Generate: payment,
  Request: { amount: 500, currency: 'RWF' },
  SettlementsGetStatus: { settlement_id: '{{settlementId}}' },
  Pause: { subscription_id: '{{subscriptionId}}' },
  Resume: { subscription_id: '{{subscriptionId}}' },
  Cancel: { subscription_id: '{{subscriptionId}}' },
  Retry: { delivery_id: '{{deliveryId}}' },
  Simulate: { order_tracking_id: order, instrument_number: '{{instrumentNumber}}', scenario: 'COMPLETED' },
  Reset: { confirm: '' },
  AdvanceTime: { hours: 24 },
  ResolvePending: { order_tracking_id: order, scenario: 'COMPLETED' }
}
const capture = {
  RequestToken: [['token','token']],
  RegisterIPN: [['notificationId','ipn_id']],
  SubmitOrderRequest: [['orderTrackingId','order_tracking_id'],['merchantReference','merchant_reference']],
  GetTransactionStatus: [['confirmationCode','confirmation_code']],
  RefundRequest: [['refundId','refund_id']],
  PaymentLinksCreate: [['linkId','id']],
  InvoicesCreate: [['invoiceId','id']]
}
const unique = new Set(['Create','GetStatus'])

export function postmanCollection(reference, origin) {
  const groups = new Map()
  for (const route of reference) {
    const [, , group, name] = route.path.split('/')
    const key = unique.has(name) ? group + name : name
    const example = examples[key] ?? {}
    const query = Object.entries(example).map(([field,value]) => field + '=' + value).join('&')
    const url = effectiveOrigin + '/' + (route.compatibility ? 'v3' : 'native') + route.path +
      (route.method === 'GET' && query ? '?' + query : '')
    const item = { name, request: { method: route.method, url } }
    if (route.scope === null || route.scope === 'admin') item.request.auth = { type: 'noauth' }
    if (route.scope === 'admin') item.request.description = 'Requires an authenticated administrator session cookie.'
    if (route.method === 'POST') {
      item.request.header = [{ key: 'Content-Type', value: 'application/json' }]
      item.request.body = { mode:'raw', raw:JSON.stringify(example,null,2), options:{ raw:{ language:'json' } } }
    }
    if (capture[key]) {
      item.event = [{ listen: 'test', script: { type: 'text/javascript', exec: [
        'if (pm.response.code === 200) {', '  const value = pm.response.json();',
        ...capture[key].map(([variable,field]) => '  if (value.' + field + ') pm.collectionVariables.set(' +
          JSON.stringify(variable) + ', value.' + field + ');'), '}'
      ] } }]
    }
    if (!groups.has(group)) groups.set(group,[])
    groups.get(group).push(item)
  }
  return {
    info: { name:'Virtual Bank Sandbox', schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      description:'Generate application credentials in the Merchant portal. Run RequestToken, RegisterIPN, then SubmitOrderRequest to create a sandbox checkout.' },
    auth: { type:'bearer', bearer:[{ key:'token',value:'{{token}}',type:'string' }] },
    variable: [{ key:'baseUrl',value:origin }, ...['token','consumer_key','consumer_secret','notificationId','orderTrackingId',
      'merchantReference','confirmationCode','refundId','linkId','invoiceId','settlementId','subscriptionId','deliveryId','instrumentNumber'].map(key => ({ key,value:'' }))],
    item: [...groups].map(([name,item]) => ({ name,item }))
  }
}
