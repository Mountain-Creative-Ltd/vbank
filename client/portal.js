import jsQR from 'jsqr'

const root = document.querySelector('#app')
const dialog = document.querySelector('#dialog')
const toast = document.querySelector('#toast')
const state = { user: null, section: 'dashboard', app: '', data: null, period: 7, search: '', status: '', mobile: false }
const roleName = { admin: 'Admin', merchant: 'Merchant', customer: 'Customer' }
const nav = {
  merchant: [
    ['Overview', ['dashboard','transactions','reports']],
    ['Payments', ['payment-links','qr','invoices','methods','refunds','subscriptions','settlements']],
    ['Developers', ['applications','credentials','ipn-settings','api-logs','ipn-logs','playground','docs','simulation']],
    ['Business', ['branches','team','settings']]
  ],
  admin: [
    ['Overview', ['dashboard','merchants','customers','test-plan','reports','docs']],
    ['Banking', ['bank','cards','mtn','airtel','transactions','refunds','reversals','chargebacks','settlements','ledger']],
    ['Platform', ['applications','credentials','ipn-logs','simulation','fees','audit','settings']]
  ],
  customer: [
    ['Overview', ['dashboard','bank','cards','mtn','airtel']],
    ['Payments', ['pay','scan','requests','approvals','transactions','receipts','refunds','subscriptions','disputes']],
    ['Account', ['notifications','profile','security']]
  ]
}


function formPanel(title, hint, fields, action, submitLabel) {
  return '<section class="panel">' + panelHead(title,hint) + '<div class="panel-body"><form class="form-grid" data-inline="' + action +
    '">' + fields + '<div class="error" data-error hidden></div><div class="actions"><button class="btn primary">' + escapeHtml(submitLabel) + '</button></div></form></div></section>'
}
function toggleSet(title, values, selected) {
  return '<div class="stack" style="gap:.44rem"><label>' + escapeHtml(title) + '</label><div class="checks">' +
    values.map(value => check('set_' + value,methods[value] || labelCase(value),selected.includes(value))).join('') + '</div></div>'
}
function playground(data) {
  const routes = data.routes.filter(route => route.scope && (route.scope !== 'admin' || state.user.role === 'admin'))
  return heading('API playground', info.playground[2]) + '<div class="grid-two">' +
    formPanel('Request','Uses the selected application’s portal access.',
      pick('mode','API mode',[['v3','Compatibility'],['native','Native']],'v3') +
      pick('endpoint','Endpoint',routes.map(route => [route.method + ' ' + route.path, route.method + ' ' + route.path])) +
      '<label>JSON payload or query parameters<textarea name="payload" rows="10" class="mono" spellcheck="false">{}</textarea></label>',
      'playground','Send request') +
    '<section class="panel">' + panelHead('Response','HTTP status and JSON body') + '<div class="panel-body"><pre id="play-response" class="code-block">Send a request to see its response here.</pre></div></section></div>'
}
function docs(data) {
  const groups = Map.groupBy(data.routes, route => route.group)
  const fixtureColumns = [['id','Customer ID'],['cardholder','Cardholder'],['profile','Profile'],['purpose','Testing purpose'],['state','Default status'],
    ['card_network','Card network'],['virtual_card_number','Card number'],['card_currency','Card currency'],
    ['mtn_number','MTN number'],['airtel_number','Airtel number']]
  const cardsByCustomer = new Map((data.testCards ?? []).map(card => [card.customer_id,card]))
  const fixtureRows = data.testCustomers?.map(customer => {
    const card = cardsByCustomer.get(customer.id)
    return { ...customer,cardholder:card?.cardholder,card_currency:card?.currency }
  })
  const paymentCurrencies = (data.currencies ?? []).join(', ')
  const jump = (id,title) => '<button type="button" class="btn small" data-doc-jump="' + escapeHtml(id) + '">' + escapeHtml(title) + '</button>'
  const describeField = (name,field,required) => {
    const types = field.type ?? field.oneOf?.map(item => item.type).join(' or ')
    const children = Object.entries(field.properties ?? {}).map(([child,schema]) => describeField(child,schema,field.required?.includes(child))).join('')
    return '<li><code>' + escapeHtml(name) + '</code> · ' + (required ? 'Required' : 'Optional') +
      (types ? ' · ' + escapeHtml(Array.isArray(types) ? types.join(' or ') : types) : '') +
      (field.enum ? ' · ' + escapeHtml(field.enum.join(', ')) : '') +
      (field.description ? ' · ' + escapeHtml(field.description) : '') + (children ? '<ul>' + children + '</ul>' : '') + '</li>'
  }
  const endpoint = route => {
    const fields = Object.entries(route.fields)
    const example = Object.fromEntries(fields.filter(([name,field]) => !field.optional || name === 'callback_url')
      .map(([name,field]) => [name, name === 'notification_id' ? data.fixtures?.notification_id || field.example :
        name === 'callback_url' ? data.baseUrl + '/' : field.example]))
    const query = new URLSearchParams(example).toString()
    const request = route.method + ' ' + route.primaryPath + (route.method === 'GET' && query ? '?' + query : '') +
      (route.scope === 'admin' ? '\nCookie: vbank_session=<admin session>' : route.scope ? '\nAuthorization: Bearer <token>' : '') +
      (route.method === 'POST' ? '\nContent-Type: application/json\n\n' + JSON.stringify(example,null,2) : '')
    const parameters = fields.map(([name,field]) => describeField(name,field,!field.optional)).join('')
    return '<details class="api-endpoint" data-doc-endpoint="' + escapeHtml(route.method + ' ' + route.primaryPath + ' ' + route.description) +
      '"><summary><span class="status info">' + route.method + '</span><code>' +
      escapeHtml(route.primaryPath) + '</code></summary><div class="api-endpoint-body stack"><p>' + escapeHtml(route.description) + '</p>' +
      '<p class="form-note">' + (route.scope ? 'Permission · ' + escapeHtml(route.scope) : 'No bearer token required') + '</p>' +
      (parameters ? '<ul class="form-note">' + parameters + '</ul>' : '') +
      '<h3>Example request</h3><pre class="code-block">' + escapeHtml(request) +
      '</pre><h3>Example response · HTTP 200</h3><pre class="code-block">' + escapeHtml(JSON.stringify(route.response,null,2)) + '</pre>' +
      (route.compatibility && JSON.stringify(route.response) !== JSON.stringify(route.nativeResponse) ?
        '<h3>Native response</h3><pre class="code-block">' + escapeHtml(JSON.stringify(route.nativeResponse,null,2)) + '</pre>' : '') + '</div></details>'
  }
  return heading('API documentation', info.docs[2],
    '<a class="btn" href="/openapi.json" download="virtual-bank.openapi.json">' + icon('download') + ' OpenAPI</a>' +
    anchor('Postman collection','/downloads/postman','download') +
    '<a class="btn" href="/downloads/sdk" download="sdk.mjs">' + icon('download') + ' JavaScript SDK</a>' +
    '<a class="btn" href="/downloads/api-guide" download="Virtual Bank API.md">' + icon('download') + ' Integration guide</a>') +
    '<div class="stack"><nav class="actions docs-jump" aria-label="Documentation sections">' +
    jump('test-customers','Test customers') + (data.testCards ? jump('docs-test-cards','All test cards') : '') +
    jump('endpoint-reference','API reference') +
    data.guide.sections.map(section => jump(section.id,section.title)).join('') + '</nav>' +
    '<section id="test-customers" class="panel table-panel">' +
    panelHead('Test customers',data.testCustomers ? 'Use sandbox numbers in hosted checkout or Sandbox/Simulate. Click a number to copy it.' :
      'Sign in to browse all test customers and download their virtual card and mobile money details in Excel.') +
    (paymentCurrencies ? '<div class="table-toolbar"><p class="form-note"><strong>Supported payment currencies</strong> · ' +
      escapeHtml(paymentCurrencies) + '</p></div>' : '') +
    (fixtureRows ? '<div class="table-toolbar"><label class="search">' + icon('search') +
      '<input type="search" id="docs-fixture-filter" aria-label="Search test customers" placeholder="Search test customers"></label>' +
      '<span class="form-note" data-fixture-count aria-live="polite">' + fixtureRows.length + ' fixtures</span>' +
      '<a class="btn" href="/portal/download/test-customers.xlsx" download="vbank-test-customers.xlsx">' +
      icon('download') + ' Download Excel</a></div>' +
      '<div id="docs-fixtures">' + table(fixtureRows,fixtureColumns,false) + '</div>' :
      (data.sampleFixture ? table([data.sampleFixture],fixtureColumns,false) : '') +
      '<div class="panel-body">' + anchor('Sign in to see test customers','/?next=docs#login','log-in','primary') + '</div>') +
    '</section>' + (data.testCards ? '<section id="docs-test-cards" class="panel table-panel">' +
      panelHead('All test cards','Sandbox-only cardholder names, card numbers, expiry dates, and test CVVs.') +
      '<details class="api-endpoint docs-card-list"><summary>View ' + data.testCards.length + ' test cards</summary>' +
      table(data.testCards,[['id','Card ID'],['customer_id','Customer ID'],['cardholder','Cardholder'],
        ['card_type','Card type'],['network','Network'],['card_number','Test card number'],['expiry','Expiry'],
        ['cvv','CVV (test only)'],['currency','Card currency']],false) + '</details></section>' : '') +
    '<article class="panel developer-guide">' +
    panelHead('Developer guide','Compatibility API ' + data.baseUrl + '/v3/api · Native API ' + data.baseUrl + '/native/api') +
    '<div class="panel-body guide-content">' + data.guide.html + '</div></article>' +
    '<section id="endpoint-reference" class="panel table-panel">' +
    panelHead('API reference','Expand an endpoint to see authentication, parameters, and example requests and responses.') +
    '<div class="table-toolbar"><label class="search">' + icon('search') +
    '<input type="search" id="docs-api-filter" aria-label="Search endpoints" placeholder="Search endpoints"></label>' +
    '<span class="form-note" data-endpoint-count aria-live="polite">' + data.routes.length + ' endpoints</span></div>' +
    [...groups].map(([group,routes]) => '<section class="api-group"><h3>' + escapeHtml(group.replace(/([a-z])([A-Z])/g,'$1 $2')) +
      '</h3>' + routes.map(endpoint).join('') + '</section>').join('') + '</section></div>'
}
function simulation(data) {
  const app = data.app
  if (!app) return heading('Simulation rules',info.simulation[2]) + '<div class="panel loading">Create an application to configure simulation.</div>'
  return heading('Simulation rules',info.simulation[2]) + '<div class="stack">' +
    formPanel('Application defaults','Checkout can select a specific outcome for a test payment.',
      pick('scenario','Payment outcome',['DEFAULT',...data.outcomes].map(value => [value,labelCase(value)]),app.scenario) +
      pick('notification_rule','Notification behavior',data.notificationRules.map(value => [value,labelCase(value)]),app.notification_rule),'simulation','Save rules') +
    formPanel('Application test clock','Current sandbox time ' + date(data.clock) + '. Advancing the clock processes due renewals and expirations.',
      hidden('action','clock') + field('hours','Advance by hours','24','number'),'simulation','Advance time') +
    (owner() ? '<section class="panel">' + panelHead('Reset application','Clears payments, balance entries, and test activity for the selected application.') +
      '<div class="panel-body">' + btn('Reset application','rotate-ccw','danger','reset') + '</div></section>' : '') + '</div>'
}
function settings(data) {
  const app = data.app
  if (!app) return heading(humanSection('settings'),info.settings[2]) + '<div class="panel loading">Create an application to configure checkout.</div>'
  return heading(humanSection('settings'),info.settings[2], state.user.role === 'admin' ? '' :
    '<button type="button" class="btn" data-nav="methods">' + icon('credit-card') + ' Payment methods</button>') +
    '<div class="stack">' + formPanel('Hosted checkout','Changes apply to the selected application.',
      field('checkout_name','Merchant display name',app.checkout_name,'text',false) + field('logo_url','Logo URL',app.logo_url,'url',false) +
      field('brand_color','Checkout accent color',app.brand_color,'color') + field('callback_url','Default callback URL',app.callback_url,'url',false),
      'settings','Save checkout settings') + formPanel('Native refund policy','These settings apply to extended sandbox refunds.',
      hidden('action','refund-policy') + check('mobile_partial','Allow partial mobile money refunds',data.refundPolicy?.mobile_partial) +
      check('multiple_refunds','Allow multiple refunds per payment',data.refundPolicy?.multiple_refunds),'settings','Save refund policy') + '</div>'
}

function render() {
  const data = state.data
  const section = state.section
  const customer = state.user.role === 'customer'
  let content
  const actions = {
    merchants: () => btn('Add merchant','plus','primary','new-merchant'),
    transactions: () => !customer && allowed() && data.app ? btn('Export','download','','export') + btn('Create test payment','plus','primary','new-payment') : btn('Export','download','','export'),
    'payment-links': () => data.app && allowed() ? btn('Create payment link','plus','primary','new-link') : '',
    qr: () => data.app && allowed() ? btn('Generate QR code','qr-code','primary','new-qr') : '',
    invoices: () => data.app && allowed() ? btn('Create invoice','plus','primary','new-invoice') : '',
    refunds: () => !customer && data.app && allowed() ? btn('Request refund','plus','primary','new-refund') : '',
    settlements: () => data.app && allowed() ? btn('Request settlement','plus','primary','new-settlement') : '',
    applications: () => owner() ? btn('New application','plus','primary','new-app') : '',
    credentials: () => data.app && owner() ? (data.app.credential_ready ? btn('Test credentials','flask-conical','','test-token') : '') +
      btn('API permissions','lock-keyhole','','permissions') + btn(data.app.credential_ready ? 'Rotate credentials' : 'Generate credentials','key-round','primary','rotate') : '',
    'ipn-settings': () => data.app && allowed() ? btn('Register IPN URL','plus','primary','new-ipn') : '',
    reports: () => btn('Export CSV','download','','export'),
    branches: () => data.app && allowed() ? btn('Add branch','plus','primary','new-branch') : '',
    team: () => data.app && owner() ? btn('Add team member','plus','primary','new-member') : '',
    disputes: () => customer ? btn('Open dispute','plus','primary','new-dispute') : ''
  }
  switch (section) {
    case 'dashboard': content = dashboard(data); break
    case 'playground': content = playground(data); break
    case 'docs': content = docs(data); break
    case 'simulation': content = simulation(data); break
    case 'settings': content = settings(data); break
    case 'cards': {
      const first = data.rows?.[0]
      const preview = first ? '<section class="panel surface-gap">' + panelHead('Card details',first.id + ' · ' + first.customer_id) +
        '<div class="panel-body">' + virtualCardDetails(first) + '</div></section>' : ''
      content = tableView(section,data.rows || [],'',preview)
      break
    }
    case 'methods':
      content = heading('Payment methods',info.methods[2]) + formPanel('Checkout channels','Choose which instruments customers may use.',
        toggleSet('Enabled methods',['CARD','MTN','AIRTEL'],(data.app?.methods ?? '').split(',')),'methods','Save payment methods')
      break
    case 'profile': case 'security':
      content = heading(humanSection(section),info[section][2]) + (section === 'profile' ?
        formPanel('Customer profile',state.user.email,field('name','Display name',state.user.name),'profile','Save profile') :
        formPanel('Change password','Saving a password signs you out of all sessions.',
          field('current','Current password','','password') + field('password','New password','','password'),'security','Change password'))
      break
    case 'pay':
      content = heading('Pay merchant',info.pay[2]) + formPanel('Open checkout','Paste a checkout or payment link from this Virtual Bank sandbox.',
        field('url','Payment link','','url'),'pay','Open checkout')
      break
    case 'scan':
      content = heading('Scan QR',info.scan[2]) + '<section class="panel">' + panelHead('Scan a payment QR code','Use a camera or choose a photo of a QR code.') +
        '<div class="panel-body stack"><div class="actions">' + btn('Start camera','camera','primary','camera') +
        '</div><video id="qr-video" autoplay playsinline muted hidden style="width:min(100%,480px)"></video>' +
        '<label>Upload QR image<input type="file" id="qr-file" accept="image/*"></label><div class="error" id="qr-error" hidden></div></div></section>'
      break
    default: content = tableView(section,data.rows || [],actions[section]?.() || '')
  }
  shell(content)
}

function openDialog(title, body, description = '') {
  if (dialog.open) dialog.close()
  dialog.innerHTML = '<header class="dialog-head"><div><h2 id="dialog-title">' + escapeHtml(title) + '</h2>' +
    (description ? '<p>' + escapeHtml(description) + '</p>' : '') + '</div><button type="button" class="btn-icon" aria-label="Close dialog" data-action="close">' +
    icon('x') + '</button></header><div class="dialog-body">' + body + '</div>'
  dialog.showModal()
}

function modalForm(title, description, section, fields, button, appOverride = '') {
  openDialog(title,'<form class="form-grid" data-inline="' + section + '" data-app="' + escapeHtml(appOverride) + '">' + fields +
    '<div class="error" data-error hidden></div><div class="form-actions">' + btn('Cancel',null,'','close') +
    '<button class="btn primary">' + escapeHtml(button) + '</button></div></form>',description)
}

function account() {
  const details = '<div class="stack">' + '<div class="record"><span>Signed in as</span><strong>' + escapeHtml(state.user.name) +
    '</strong><span>' + escapeHtml(state.user.email) + '</span></div>' +
    (state.user.test_email ? '<div class="record"><span>Test email</span><strong>' + copyTestEmail(state.user.test_email) + '</strong></div>' : '') +
    '<div class="actions">' +
    (state.user.role === 'customer' ? '<button class="btn" data-nav="profile">Profile</button>' : '') +
    '<button class="btn" data-nav="security">Change password</button>' +
    btn('Sign out','log-out','','signout') + '</div></div>'
  openDialog('Sandbox account',details)
}

function resultDialog(title, values) {
  const links = Object.entries(values).filter(([key,value]) => ['redirect_url','url','qr_url'].includes(key) && value && value !== 'local')
  const records = Object.entries(values).filter(([key,value]) => !['error','status','redirect_url','url','qr_url'].includes(key) && value != null &&
    ['string','number'].includes(typeof value)).map(([key,value]) => '<div class="record"><span>' + escapeHtml(labelCase(key)) +
      '</span><strong>' + escapeHtml(value) + '</strong></div>').join('')
  const qr = values.qr_url ? '<img style="width:9rem;height:9rem" src="' + escapeHtml(values.qr_url) + '" alt="Payment QR code">' : ''
  openDialog(title,'<div class="stack"><div class="data-grid">' + records + '</div>' + qr + '<div class="actions">' +
    links.map(([key,value]) => anchor(key === 'qr_url' ? 'Open QR code' : key === 'url' ? 'Open payment link' : 'Open checkout',value,key === 'qr_url' ? 'qr-code' : 'external-link',key === 'redirect_url' ? 'primary' : '') +
      '<button type="button" class="btn" data-copy="' + escapeHtml(value) + '">' + icon('copy') + ' Copy link</button>').join('') +
    (values.consumer_secret ? '<button type="button" class="btn primary" data-copy="' +
      escapeHtml(JSON.stringify({consumer_key:values.consumer_key,consumer_secret:values.consumer_secret,webhook_secret:values.webhook_secret},null,2)) +
      '">' + icon('copy') + ' Copy credentials</button>' : '') +
    (values.initial_password ? '<button type="button" class="btn primary" data-copy="' +
      escapeHtml('Email: ' + (values.test_email || values.email) + '\nInitial password: ' + values.initial_password) + '">' + icon('copy') +
      ' Copy sign-in details</button>' : '') + '</div></div>',
    values.initial_password ? 'Copy the sign-in details now. The merchant can sign in and generate credentials from API credentials.' :
      values.consumer_secret ? 'Copy the secrets now. The portal only displays them once.' : '')
}

let detailRow
function formattedCardNumber(value) {
  return String(value ?? '').match(/.{1,4}/g)?.join(' ') ?? ''
}

function virtualCardDetails(card) {
  const number = formattedCardNumber(card.card_number)
  const attributes = [
    ['Customer ID',card.customer_id],['Card ID',card.id],['Cardholder',card.cardholder],
    ['Card type',card.card_type],['Card network',card.network],['Card number',number],
    ['Expiry date',card.expiry],['CVV (test only)',card.cvv],['Currency',card.currency]
  ]
  return '<div class="virtual-card-layout"><div class="virtual-card" aria-hidden="true">' +
    '<div class="virtual-card-top"><span class="card-brand">' + brandMark(true) + ' VBank</span>' + icon('wifi') + '</div>' +
    '<div class="virtual-card-chiprow"><span class="virtual-card-chip"></span><span>TEST CARD</span></div>' +
    '<div class="virtual-card-number">' + escapeHtml(number) + '</div>' +
    '<div class="virtual-card-bottom"><div><span>CARDHOLDER</span><strong>' + escapeHtml(card.cardholder) +
    '</strong></div><div><span>EXPIRY</span><strong>' + escapeHtml(card.expiry) +
    '</strong></div><b>' + escapeHtml(card.network) + '</b></div></div>' +
    '<div class="stack"><dl class="virtual-card-facts">' + attributes.map(([label,value]) =>
      '<div><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(value) + '</dd></div>').join('') +
    '</dl><div class="actions"><button type="button" class="btn small" data-copy="' + escapeHtml(card.card_number) + '">' +
    icon('copy') + ' Copy test card number</button></div></div></div>'
}

function showDetail(row) {
  detailRow = row
  const section = state.section === 'dashboard' ? 'transactions' : state.section
  if (section === 'cards') {
    openDialog(row.id + ' · ' + row.network,virtualCardDetails(row),'Virtual debit card')
    return
  }
  const columns = schema[section] || []
  const fields = [...new Set([...columns.map(([key]) => key),...[
    'description','confirmation_code','order_tracking_id','order_status','payment_state','merchant','application','reason','next_at',
    'end_at','consented_at','account_number','settled','permission','duration_ms'
  ].filter(key => key in row)])]
  const values = fields.filter(key => key in row).map(key => '<div class="record"><span>' + escapeHtml(fieldLabels[key] || labelCase(key)) +
    '</span><strong>' + cell(row,key) + '</strong></div>').join('')
  let actions = ''
  const customer = state.user.role === 'customer'
  if (section === 'customers' && state.user.role === 'admin') {
    actions += [['virtual_card_number','Copy card number'],['mtn_number','Copy MTN number'],['airtel_number','Copy Airtel number']]
      .map(([key,label]) => '<button type="button" class="btn" data-copy="' + escapeHtml(row[key]) + '">' + icon('copy') + ' ' + label + '</button>').join('')
  }
  if (section === 'test-plan') actions += '<button type="button" class="btn" data-copy="' +
    escapeHtml(row.number) + '">' + icon('copy') + ' Copy sandbox number</button>'
  if (['transactions','reversals','requests','approvals','receipts'].includes(section)) {
    if (row.redirect_url && ['INITIATED','PENDING','PROCESSING','AUTHORIZED'].includes(row.state)) actions += anchor('Open checkout',row.redirect_url,'external-link','primary')
    if (row.confirmation_code) actions += btn('Print receipt','printer','','receipt')
    if (!customer && allowed()) {
      if (['INITIATED','PENDING','FAILED'].includes(row.state)) actions += btn('Cancel order','x-circle','danger','cancel-order')
      if (['PENDING','PROCESSING','AUTHORIZED'].includes(row.state)) actions += btn('Resolve payment','circle-check','','resolve')
      if (['COMPLETED','PARTIALLY_REFUNDED','REFUND_FAILED'].includes(row.state)) actions += btn('Request refund','rotate-ccw','','new-refund')
      if (row.state === 'COMPLETED') actions += btn('Reverse payment','undo-2','danger','reverse')
    }
    if (customer && row.state === 'COMPLETED') actions += btn('Open dispute','shield-alert','','new-dispute')
  }
  if (allowed() && !customer && row.state === 'REFUND_PENDING') actions += btn('Approve refund','check','primary','approve-refund') + btn('Reject refund','x','danger','reject-refund')
  if (allowed() && section === 'subscriptions') {
    if (row.state === 'ACTIVE') actions += btn('Pause subscription','pause','','pause-sub')
    if (row.state === 'PAUSED') actions += btn('Resume subscription','play','','resume-sub')
    if (['ACTIVE','PAUSED','AWAITING_CONSENT'].includes(row.state)) actions += btn('Cancel subscription','x','danger','cancel-sub')
  }
  if (owner() && section === 'applications') {
    actions += btn('Rename','pencil','','rename-app')
    actions += row.state === 'ACTIVE' ? btn('Suspend','pause','','suspend-app') : btn('Activate','play','primary','activate-app')
    actions += btn('Delete','trash-2','danger','delete-app')
  }
  if (owner() && section === 'credentials') actions += btn('Rotate credentials','key-round','primary','rotate') + btn('Revoke credentials','ban','danger','revoke')
  if (owner() && section === 'team' && !row.disabled) actions += btn('Disable access','ban','danger','disable-member')
  if (allowed() && section === 'ipn-settings' && row.active) actions += btn('Deactivate','ban','danger','disable-ipn')
  if (allowed() && section === 'ipn-logs') actions += btn('Replay delivery','rotate-ccw','','retry-ipn')
  if (allowed() && ['payment-links','qr'].includes(section) && row.active) actions += btn('Deactivate','ban','danger','deactivate-link')
  if (section === 'fees') actions += btn('Edit fees & limits','pencil','primary','edit-fees')
  if (section === 'chargebacks' && row.state === 'DISPUTED') actions += btn('Dismiss dispute','x','','dismiss-dispute') + btn('Process chargeback','shield-alert','danger','chargeback')
  const history = row.history ? '<div><h3 style="margin-bottom:.55rem;font-size:.9rem">Delivery history</h3>' +
    (row.history.length ? row.history.map(item => '<p class="form-note">' + escapeHtml(date(item.created_at)) + ' · ' + escapeHtml(item.result) + ' · ' +
      escapeHtml(item.detail) + '</p>').join('') : '<p class="form-note">No attempts recorded.</p>') + '</div>' : ''
  const previews = row.request_preview ? '<div class="stack"><h3>Request preview</h3><pre class="code-block">' +
    escapeHtml(row.request_preview) + '</pre><h3>Response preview</h3><pre class="code-block">' + escapeHtml(row.response_preview) + '</pre></div>' : ''
  openDialog(row.merchant_reference || row.title || row.name || row.reference || humanSection(section),
    '<div class="stack"><div class="data-grid">' + values + '</div>' + history + previews + '<div class="actions">' + actions + '</div></div>')
}

function modalAction(action) {
  const row = detailRow || {}
  const app = row.app_id || ''
  const form = modalForm
  if (action === 'new-merchant') return form('Add merchant','Creates a merchant login, an application, and a local IPN inbox.','merchants',
    hidden('action','create') + field('name','Business name') + field('email','Merchant email','','email') +
    field('application_name','First application','Online Store'),'Create merchant')
  if (action === 'new-payment') return form('Create test payment','A checkout link is generated for this payment.','transactions',
    hidden('action','create') + field('id','Merchant reference','','text',false) + field('description','Description') + amountFields() +
    field('branch','Business branch (optional)','','text',false) +
    '<details><summary class="form-note">Recurring payment settings</summary><div class="form-grid" style="padding-top:.5rem">' +
    field('account_number','Subscription account number','','text',false) + '<div class="form-columns">' + field('start_date','Start date','','date',false) +
    field('end_date','End date','','date',false) + '</div>' + pick('frequency','Frequency',['DAILY','WEEKLY','MONTHLY','QUARTERLY','YEARLY'],'MONTHLY') + '</div></details>','Create payment')
  if (action === 'new-link' || action === 'new-qr') return form(action === 'new-qr' ? 'Generate QR code' : 'Create payment link',
    'Every checkout started from this link creates a separate order.',action === 'new-qr' ? 'qr' : 'payment-links',
    hidden('action','create') + field('title','Title') + amountFields(),action === 'new-qr' ? 'Generate QR code' : 'Create link')
  if (action === 'new-invoice') return form('Create invoice','Share the checkout link with the sandbox recipient.','invoices',
    field('description','Description') + field('recipient','Recipient email','','email') + amountFields() + field('due_date','Due date','','date',false),'Create invoice')
  if (action === 'new-refund') return form('Request refund','An authorized user can approve the request in Refunds.','refunds',
    hidden('action','request') + field('confirmation_code','Confirmation code',row.confirmation_code || '') +
    field('amount','Amount',row.amount ?? '','number').replace('type="number"','type="number" step="0.01" min="0.01"') +
    pick('mode','Refund rules',[['compat','Compatibility'],['native','Extended sandbox']],'compat') +
    field('remarks','Reason'),'Request refund',app)
  if (action === 'new-settlement') return form('Request settlement','A virtual settlement reduces the selected application’s available balance.','settlements',
    amountFields(false),'Request settlement')
  if (action === 'new-app') return form('New application','Generate API credentials after creating this application.','applications',
    hidden('action','create') + field('name','Application name') + (state.user.role === 'admin' ? field('merchant_id','Merchant ID','MER-001') : ''),'Create application')
  if (action === 'new-ipn') return form('Register IPN destination','Enter local for the sandbox inbox or an approved HTTPS URL.','ipn-settings',
    hidden('action','create') + field('url','Destination','local') + pick('ipn_notification_type','Delivery method',['POST','GET'],'POST') +
    pick('mode','Payload format',[['compat','Compatibility'],['native','Signed native webhook']],'compat'),'Register IPN')
  if (action === 'new-branch') return form('Add branch','','branches',field('name','Branch name'),'Add branch')
  if (action === 'new-member') return form('Add team member','Use a .test email and a temporary password with at least 12 characters.','team',
    field('name','Name') + field('email','Sandbox email','','email') + field('password','Temporary password','','password') +
    pick('permission','Permission',['operator','viewer'],'operator'),'Add team member')
  if (action === 'new-dispute') return form('Open dispute','Use the order tracking ID from your receipt.','disputes',
    field('order_tracking_id','Order tracking ID',row.order_tracking_id || '') + field('reason','Reason'),'Open dispute')
  if (action === 'permissions') return form('API permissions','Changes apply to bearer-token requests.','credentials',
    hidden('action','permissions') + toggleSet('Enabled permissions',state.data.permissions,(state.data.app.permissions || '').split(',')),'Save permissions')
  if (action === 'test-token') return form('Test credentials','Generate a five-minute bearer token.','credentials',
    hidden('action','test') + field('consumer_key','Consumer key',state.data.app.consumer_key) +
    field('consumer_secret','Consumer secret','','password'),'Generate token')
  if (action === 'resolve') return form('Resolve pending payment','','transactions',
    hidden('action','resolve') + hidden('order_tracking_id',row.order_tracking_id) +
    pick('scenario','Final outcome',['COMPLETED','FAILED','REJECTED'],'COMPLETED'),'Resolve payment',app)
  if (action === 'reset') return form('Reset application','This permanently removes sandbox payments, ledger entries, links, and delivery logs for the selected application.','simulation',
    hidden('action','reset') + field('confirm','Type RESET to continue'),'Reset application')
  if (action === 'rename-app') return form('Rename application','','applications',hidden('action','rename') + field('name','Application name',row.name),'Save name',row.id)
  if (action === 'edit-fees') return form('Fees & limits',row.name,'fees',hidden('merchant_id',row.id) +
    field('fee_bps','Fee (basis points)',row.fee_bps,'number') + field('payment_limit','Payment limit (minor units)',row.payment_limit,'number'),'Save fees')
  const confirmations = {
    rotate:['Rotate credentials','credentials','rotate','Current bearer tokens are revoked when new credentials are issued.'],
    revoke:['Revoke credentials','credentials','revoke','This revokes API credentials and current bearer tokens.'],
    'cancel-order':['Cancel order','transactions','cancel','This checkout will stop accepting payments.','order_tracking_id',row.order_tracking_id],
    reverse:['Reverse payment','transactions','reverse','Funds return to the original test instrument.','order_tracking_id',row.order_tracking_id],
    'approve-refund':['Approve refund','refunds','approve','Funds return to the original test instrument.','refund_id',row.id],
    'reject-refund':['Reject refund','refunds','reject','','refund_id',row.id],
    'pause-sub':['Pause subscription','subscriptions','pause','','subscription_id',row.id],
    'resume-sub':['Resume subscription','subscriptions','resume','','subscription_id',row.id],
    'cancel-sub':['Cancel subscription','subscriptions','cancel','Future renewals stop.','subscription_id',row.id],
    'suspend-app':['Suspend application','applications','suspend','This application stops processing requests.'],
    'activate-app':['Activate application','applications','activate',''],
    'delete-app':['Delete application','applications','delete','New API requests and checkout are disabled for this application.'],
    'disable-member':['Disable access','team','disable','','user_id',row.id],
    'disable-ipn':['Deactivate IPN','ipn-settings','deactivate','','ipn_id',row.id],
    'retry-ipn':['Replay delivery','ipn-logs','retry','','delivery_id',row.id],
    'deactivate-link':['Deactivate link',state.section,'deactivate','','link_id',row.id],
    'dismiss-dispute':['Dismiss dispute','chargebacks','dismiss','','order_tracking_id',row.order_id],
    chargeback:['Process chargeback','chargebacks','chargeback','Funds return to the original test instrument.','order_tracking_id',row.order_id]
  }
  const match = confirmations[action]
  if (match) {
    const [title,section,verb,note,key,value] = match
    const override = (section === 'applications' || section === 'credentials') && state.section === section && dialog.open && row.id ? row.id : app
    form(title,note,section,hidden(section === 'chargebacks' ? 'decision' : 'action',verb) + (key ? hidden(key,value) : ''),title,override)
  }
}
const info = {
  dashboard: ['Overview','layout-dashboard','Track payments, balances, and activity in your sandbox.'],
  transactions: ['Transactions','arrow-left-right','Review payment attempts and verify their current status.'],
  customers: ['Customers','users','View customer fixtures, lifecycle statuses, and sandbox payment numbers.'],
  'test-plan': ['Payment test plan','list-checks','72 planned cases. Run all 18 statuses for Visa, Mastercard, MTN MoMo, and Airtel Money.'],
  reports: ['Reports','chart-no-axes-combined','Review balanced ledger journals for each currency.'],
  'payment-links': ['Payment links','link-2','Create reusable checkout links for sandbox payments.'],
  qr: ['QR codes','qr-code','Generate scannable links to hosted checkout.'],
  invoices: ['Invoices','file-text','Create payment requests with a recipient and optional due date.'],
  methods: ['Payment methods','credit-card','Choose which test payment channels appear at checkout.'],
  refunds: ['Refunds','rotate-ccw','Review refund requests and their progress.'],
  subscriptions: ['Subscriptions','repeat-2','Manage customer consent, recurring schedules, and renewals.'],
  settlements: ['Settlements','landmark','Move available funds to a virtual settlement account.'],
  applications: ['Applications','panels-top-left','Manage your merchant applications and their access.'],
  credentials: ['API credentials','key-round','Generate and rotate credentials for the selected application.'],
  'ipn-settings': ['IPN settings','webhook','Register notification destinations for the selected application.'],
  'api-logs': ['API logs','list-filter','Review request results and response times.'],
  'ipn-logs': ['IPN logs','radio','Inspect delivery attempts and replay a notification.'],
  playground: ['API playground','terminal','Run a sandbox request and inspect its JSON response.'],
  docs: ['Documentation','book-open','Explore endpoints and download integration resources.'],
  'test-customers': ['Test customers','flask-conical','Choose from 50 fixture customers and their virtual instruments.'],
  simulation: ['Simulation rules','sliders-horizontal','Choose outcomes, advance the test clock, or reset the selected application.'],
  branches: ['Business branches','building-2','Manage the locations represented in your sandbox.'],
  team: ['Team','users-round','Give sandbox teammates operator or viewer access.'],
  settings: ['Settings','settings','Configure the checkout display and default return URL.'],
  merchants: ['Merchants','store','Create sandbox merchant accounts and review their access.'],
  bank: ['Bank accounts','landmark','View virtual bank accounts.'],
  cards: ['Virtual cards','credit-card','View full test card details, including expiry, test CVV, and account currency.'],
  mtn: ['MTN MoMo','smartphone','View MTN sandbox wallets.'],
  airtel: ['Airtel Money','smartphone','View Airtel sandbox wallets.'],
  reversals: ['Reversals','undo-2','Review completed payment reversals.'],
  chargebacks: ['Chargebacks','shield-alert','Review disputes and their resolution.'],
  ledger: ['Ledger','notebook-pen','Inspect debit and credit entries in the double-entry ledger.'],
  fees: ['Fees & limits','badge-percent','Manage merchant fees and per-payment limits.'],
  audit: ['Audit logs','clipboard-list','Review changes across the sandbox.'],
  pay: ['Pay merchant','shopping-bag','Open a Virtual Bank checkout or payment link.'],
  scan: ['Scan QR','scan-line','Scan a Virtual Bank payment QR code with your camera or an image.'],
  requests: ['Payment requests','inbox','Find unpaid orders addressed to your test account.'],
  approvals: ['Approve payment','circle-check','Open a request and choose a test instrument to pay.'],
  receipts: ['Receipts','receipt-text','View and print receipts for recorded payments.'],
  disputes: ['Disputes','shield-alert','Review or open a dispute about a sandbox payment.'],
  notifications: ['Notifications','bell','Review events related to your payments.'],
  profile: ['Profile','circle-user-round','Manage your sandbox display name.'],
  security: ['Security','shield-check','Change your sandbox password and revoke existing sessions.']
}

const icon = name => '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="/assets/icons.svg#' + name + '"></use></svg>'
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[character])
const labelCase = value => String(value ?? '').replaceAll('_',' ').toLowerCase().replace(/(^| )\w/g, match => match.toUpperCase())
const status = value => {
  const type = ['COMPLETED','ACTIVE','DELIVERED','REFUNDED','DISMISSED'].includes(value) ? 'good' :
    ['FAILED','REFUND_FAILED','CHARGEBACK','REJECTED','INVALID','DELETED'].includes(value) ? 'bad' :
    ['PENDING','QUEUED','RETRY','REFUND_PENDING','PROCESSING','AWAITING_CONSENT','DISPUTED','INITIATED'].includes(value) ? 'wait' : 'info'
  return '<span class="status ' + type + '">' + escapeHtml(labelCase(value || 'Unknown')) + '</span>'
}
const fmt = (value, code = 'RWF') => new Intl.NumberFormat('en', {
  maximumFractionDigits: ['RWF','UGX'].includes(code) ? 0 : 2,
  minimumFractionDigits: ['RWF','UGX'].includes(code) ? 0 : 2
}).format(Number(value ?? 0)) + ' ' + code
const date = value => value ? new Intl.DateTimeFormat('en-GB', { day:'numeric',month:'short',year:'numeric',
  hour:'2-digit',minute:'2-digit',timeZone:'Africa/Johannesburg' }).format(new Date(value)) : '—'
const btn = (text, name, cls = '', event = '') => '<button type="button" class="btn ' + cls + '" data-action="' + event + '">' +
  (name ? icon(name) : '') + escapeHtml(text) + '</button>'
const anchor = (text, href, name, cls = '') => '<a class="btn ' + cls + '" href="' + escapeHtml(href) + '">' + (name ? icon(name) : '') + escapeHtml(text) + '</a>'
const option = (value, label = value, current = null) => '<option value="' + escapeHtml(value) + '"' + (value === current ? ' selected' : '') + '>' + escapeHtml(label) + '</option>'
const envTag = '<span class="env-tag"><span></span> Sandbox</span>'
const brandMark = (dark = false) => '<span class="brand-mark"><img src="/assets/vbank-logo' + (dark ? '-dark' : '') + '.png" alt=""></span>'
const brand = (dark = false) => '<a class="brand" href="/">' + brandMark(dark) + '<span>VBank</span></a>'
const githubUrl = 'https://github.com/Mountain-Creative-Ltd'
function siteFooter(includeDocs = false) {
  return '<footer class="site-footer"><div class="site-footer-inner"><span>Powered by <strong><a href="https://mountaincre8.com/" target="_blank" rel="noopener noreferrer">Mountain Creative</a></strong></span>' +
    '<div class="actions">' + (includeDocs ? '<a href="/docs">' + icon('book-open') + ' API documentation</a>' : '') +
    '<a href="' + githubUrl + '" target="_blank" rel="noopener noreferrer">' + icon('github') + ' Follow us on GitHub</a></div></div></footer>'
}
const methods = { CARD:'Card', MTN:'MTN MoMo', AIRTEL:'Airtel Money', BANK:'Bank account' }
const allowed = () => state.user?.permission !== 'viewer'
const owner = () => allowed() && !state.user?.permission
const portalUrl = section => '/portal/' + section + (state.app ? '?app=' + encodeURIComponent(state.app) : '')
const humanSection = section => state.user?.role === 'customer' && section === 'transactions' ? 'Transaction history' :
  state.user?.role === 'customer' && section === 'bank' ? 'Bank account' :
  state.user?.role === 'admin' && section === 'settings' ? 'System settings' : info[section]?.[0]
const field = (name, label, value = '', type = 'text', required = true) =>
  '<label>' + escapeHtml(label) + '<input name="' + name + '" type="' + type + '" value="' + escapeHtml(value ?? '') + '"' + (required ? ' required' : '') + '></label>'
const pick = (name, label, options, current) => '<label>' + escapeHtml(label) + '<select name="' + name + '">' +
  options.map(entry => Array.isArray(entry) ? option(entry[0],entry[1],current) : option(entry,entry,current)).join('') + '</select></label>'
const check = (name,label,isChecked = false) => '<label class="check"><input type="checkbox" name="' + name + '"' + (isChecked ? ' checked' : '') + '>' + escapeHtml(label) + '</label>'
function amountFields(detect = true) {
  const currencies = state.data?.currencies || ['RWF']
  const amount = detect ? '<label>Amount<input name="amount" type="text" placeholder="10000 or EUR 25.50" required></label>' :
    '<label>Amount<input name="amount" type="number" min="0.01" step="0.01" required></label>'
  return '<div class="form-columns">' + amount + pick('currency','Currency',
    detect ? [['AUTO','Auto-detect'],...currencies] : currencies,detect ? 'AUTO' : 'RWF') + '</div>' +
    (detect ? '<label>Billing country (optional)<input name="country_code" type="text" placeholder="Two-letter code, e.g. GB" maxlength="2"></label>' +
      '<p class="form-note">Auto-detect reads a currency marker or billing country. With neither, it uses RWF.</p>' : '')
}
const hidden = (name,value) => '<input type="hidden" name="' + name + '" value="' + escapeHtml(value) + '">'
const heading = (title, text, actions = '') => '<div class="page-heading"><div><h1>' + escapeHtml(title) +
  '</h1><p>' + escapeHtml(text || '') + '</p></div>' + (actions ? '<div class="actions">' + actions + '</div>' : '') + '</div>'
const panelHead = (title, subtitle = '', actions = '') => '<header class="panel-heading"><div><h2>' + escapeHtml(title) +
  '</h2>' + (subtitle ? '<p>' + escapeHtml(subtitle) + '</p>' : '') + '</div>' + actions + '</header>'
const badgeMethod = value => value ? '<span class="inline"><span class="method-icon ' + value.toLowerCase() + '">' +
  (value === 'CARD' ? icon('credit-card') : escapeHtml(value === 'AIRTEL' ? 'A' : value)) + '</span>' + escapeHtml(methods[value] || value) + '</span>' : '—'

async function req(url, method = 'GET', payload) {
  const response = await fetch(url, { method,
    ...(payload === undefined ? {} : { headers: { 'content-type':'application/json' }, body:JSON.stringify(payload) }) })
  const result = await response.json()
  if (!response.ok) {
    const error = new Error(result.error?.message || 'The request failed.')
    error.status = response.status
    throw error
  }
  return result
}

let toastTimer
function notify(message, bad = false) {
  clearTimeout(toastTimer)
  toast.textContent = message
  toast.classList.toggle('bad',bad)
  toast.hidden = false
  toastTimer = setTimeout(() => { toast.hidden = true }, 3600)
}

function loginView() {
  const registering = location.hash === '#register'
  const title = registering ? 'Create a merchant account' : 'Sign in to VBank'
  const note = registering ? 'Create an application and start testing payments.' : 'Open your merchant or administrator sandbox.'
  const passwordFields = registering ?
    '<label>Password<input type="password" name="password" autocomplete="new-password" minlength="10" maxlength="100" placeholder="At least 10 characters" required></label>' +
    '<label>Confirm password<input type="password" name="confirm_password" autocomplete="new-password" required></label>' :
    '<label>Password<input type="password" name="password" autocomplete="current-password" placeholder="Enter your password" required></label>'
  root.innerHTML = '<div class="landing-page"><main class="login-shell"><section class="login-content">' + brand() +
    '<div class="login-form">' + envTag + '<h1>' + title + '</h1><p>' + note + '</p>' +
    '<form class="form-grid" id="' + (registering ? 'register-form' : 'login-form') + '">' +
    (registering ? '<label>Business name<input name="name" autocomplete="organization" maxlength="100" required></label>' : '') +
    '<label>Email address<input type="email" name="email" autocomplete="username" maxlength="160" placeholder="you@example.com" required></label>' +
    passwordFields + '<div class="error" data-error hidden></div><button class="btn primary">' +
    (registering ? 'Create account' : 'Sign in') + '</button></form>' +
    '<div class="access-switch">' + (registering ? 'Already have an account? <a href="#login">Sign in</a>' :
      'New to VBank? <a href="#register">Create a merchant account</a>') + '</div></div></section>' +
    '<aside class="login-art"><div class="login-art-inner"><span class="free-label">' + icon('code') + ' Free to use for developers</span>' +
    '<h2>Virtual bank for developers.</h2><p>Build and test card, MTN MoMo, and Airtel Money integrations with virtual funds.</p>' +
    '<div class="landing-cards"><figure class="landing-card-sample">' +
    '<img id="sample-card-front" src="/assets/vbank-card-front.png" width="2022" height="1275" alt="Front of the VBank Visa test card for Maya Niyera">' +
    '<img id="sample-card-back" src="/assets/vbank-card-back.png" width="2022" height="1275" loading="lazy" alt="Back of the VBank Visa test card with a test-only CVV" hidden>' +
    '</figure><div class="landing-card-tools"><div class="card-side-toggle" role="group" aria-label="Sample card side">' +
    '<button type="button" data-card-face="front" aria-controls="sample-card-front" aria-pressed="true">Front</button>' +
    '<button type="button" data-card-face="back" aria-controls="sample-card-back" aria-pressed="false">Back</button></div>' +
    '<a href="/docs#guide-test-card-details">View sample card details</a></div></div></div></aside></main>' + siteFooter(true) + '</div>'
}

async function submitAccessForm(form) {
  const registering = form.id === 'register-form'
  const {email,password,name,confirm_password} = Object.fromEntries(new FormData(form))
  const failure = form.querySelector('[data-error]')
  const button = form.querySelector('button')
  failure.hidden = true
  button.disabled = true
  try {
    if (registering && password !== confirm_password) throw new Error('Passwords do not match.')
    const result = registering ? await req('/portal/register','POST',{name,email,password}) :
      await req('/portal/session','POST',{email,password})
    state.user = result.user
    state.app = ''
    if (new URLSearchParams(location.search).get('next') === 'docs') {
      location.assign('/docs#test-customers')
      return
    }
    if (new URLSearchParams(location.search).get('landing') === '1') history.replaceState(null,'','/')
    await go('dashboard')
  } catch (error) {
    failure.textContent = error.message
    failure.hidden = false
  } finally {
    button.disabled = false
  }
}

function shell(content) {
  const user = state.user
  const groups = nav[user.role]
  const items = groups.map(([group, sections]) => '<div class="nav-group"><div class="nav-label">' + group + '</div>' +
    sections.map(section => '<button class="nav-link' + (section === state.section ? ' active' : '') + '" data-nav="' + section + '"' +
      (section === state.section ? ' aria-current="page"' : '') + '>' + icon(info[section][1]) + escapeHtml(humanSection(section)) + '</button>').join('') + '</div>').join('')
  const initials = user.name.split(' ').slice(0,2).map(part => part.charAt(0)).join('').toUpperCase()
  const apps = state.data?.apps || []
  const workspace = apps.length ? '<div class="workspace"><span class="workspace-avatar">' + icon(user.role === 'customer' ? 'wallet' : 'store') +
    '</span><label><small>' + (user.role === 'customer' ? 'Banking workspace' : 'Selected application') +
    '</small><select id="workspace" aria-label="Selected application">' + apps.map(app => option(app.id,app.name,state.app)).join('') + '</select></label></div>' :
    '<div class="workspace"><span class="workspace-avatar">' + icon('store') + '</span><label><small>Workspace</small>' + escapeHtml(user.name) + '</label></div>'
  root.innerHTML = '<div class="app-shell"><aside class="sidebar' + (state.mobile ? ' open' : '') + '">' + brand(true) + workspace +
    '<nav class="nav" aria-label="Portal navigation">' + items + '</nav><div class="nav-divider"></div><footer class="sidebar-footer">' +
    '<button class="nav-link" data-action="account">' + icon('circle-user-round') + ' Account</button><button class="nav-link" data-action="signout">' + icon('log-out') +
    ' Sign out</button></footer></aside><div class="main-area"><header class="topbar"><div class="crumb"><button aria-label="Toggle navigation" class="btn-icon menu-btn" data-action="menu">' +
    icon('menu') + '</button><span class="crumb-workspace">' + roleName[user.role] + ' portal</span><span class="crumb-sep">' + icon('chevron-right') +
    '</span><strong>' + escapeHtml(humanSection(state.section)) + '</strong></div><div class="top-actions">' + envTag +
    '<button type="button" class="inline profile-trigger" data-action="account"><span class="avatar">' + escapeHtml(initials) + '</span><span class="profile-text">' +
    escapeHtml(user.name) + '<small>' + roleName[user.role] + ' account</small></span>' + icon('chevron-down') +
    '</button></div></header><main class="main" id="main">' + content + '</main>' + siteFooter() + '</div></div>'
}

let visit = 0
let mediaStream
function stopCamera() {
  mediaStream?.getTracks().forEach(track => track.stop())
  mediaStream = null
}
async function go(section, updateHash = true) {
  if (!state.user) return
  const permitted = [...nav[state.user.role].flatMap(([, sections]) => sections), 'security']
  const next = permitted.includes(section) ? section : 'dashboard'
  const serial = ++visit
  stopCamera()
  const keep = state.section === next
  if (!keep) { state.search = ''; state.status = '' }
  state.section = next
  state.mobile = false
  if (updateHash && location.hash !== '#' + next) history.replaceState(null,'','#' + next)
  if (!state.data || !keep) shell('<div class="panel loading">Loading ' + escapeHtml(humanSection(next).toLowerCase()) + '…</div>')
  try {
    const fresh = await req(portalUrl(next))
    if (serial !== visit) return
    state.data = fresh
    state.user = state.data.user
    state.app = state.data.app?.id || state.data.apps?.[0]?.id || ''
    render()
  } catch (error) {
    if (serial !== visit) return
    if (error.status === 401) { state.user = null; state.data = null; loginView(); return }
    shell('<div class="error">' + escapeHtml(error.message) + '</div>')
  }
}

function metric(label, value, detail, symbol, color = '') {
  return '<div class="panel metric"><div class="metric-label"><span class="metric-icon ' + color + '">' + icon(symbol) + '</span>' + escapeHtml(label) +
    '</div><div class="metric-value">' + value + '</div><div class="metric-foot">' + detail + '</div></div>'
}

function chart(data, period) {
  const code = data.overviewCurrency || 'RWF'
  const dates = []
  const today = new Date(data.clock || Date.now())
  today.setUTCHours(0,0,0,0)
  const series = new Map(data.stats.map(row => [row.date,row.amount]))
  for (let i = period - 1; i >= 0; i--) {
    const stamp = new Date(+today - i * 86400000)
    dates.push({ date:stamp, value:series.get(stamp.toISOString().slice(0,10)) ?? 0 })
  }
  const total = dates.reduce((sum,item) => sum + item.value,0)
  const maxValue = Math.max(...dates.map(item => item.value),1000)
  const magnitude = 10 ** Math.floor(Math.log10(maxValue))
  const step = Math.max(1,Math.ceil(maxValue / (magnitude * 4)) * magnitude)
  const chartMax = step * 4
  const xs = dates.map((item,i) => ({ ...item, x:48 + i * 537 / (dates.length - 1), y:137 - item.value * 117 / chartMax }))
  const curve = xs.map((point,i) => i === 0 ? 'M ' + point.x + ' ' + point.y :
    'C ' + ((xs[i-1].x + point.x)/2) + ' ' + xs[i-1].y + ' ' + ((xs[i-1].x + point.x)/2) + ' ' + point.y + ' ' + point.x + ' ' + point.y).join(' ')
  const compact = new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1})
  const axis = [0,1,2,3,4].map(i => {
    const y = 137 - i * 117 / 4
    return '<line x1="48" y1="' + y + '" x2="585" y2="' + y + '" stroke="#ebebf4" stroke-dasharray="3 4"/><text x="8" y="' + (y+4) + '">' + compact.format(step*i) + '</text>'
  }).join('')
  const labels = xs.filter((item,i) => period === 7 || i % 5 === 0 || i === xs.length - 1).map(item =>
    '<text text-anchor="middle" x="' + item.x + '" y="157">' + new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',timeZone:'UTC'}).format(item.date) + '</text>').join('')
  const points = period === 7 ? xs.map(point => '<circle cx="' + point.x + '" cy="' + point.y + '" r="3" fill="#fff" stroke="#7850ed" stroke-width="1.6"><title>' +
    escapeHtml(fmt(point.value,code)) + '</title></circle>').join('') : ''
  return '<div class="panel">' + panelHead('Payment volume', fmt(total,code) + ' captured over ' + period + ' days',
    '<div class="segment" aria-label="Chart period"><button data-action="period-7" class="' + (period === 7 ? 'active' : '') + '">7D</button><button data-action="period-30" class="' +
    (period === 30 ? 'active' : '') + '">30D</button></div>') + '<div class="chart-wrap"><svg class="chart" viewBox="0 0 605 168" role="img" aria-label="Daily captured payment volume in ' + escapeHtml(code) + '">' +
    '<defs><linearGradient id="chart-fill" x2="0" y2="1"><stop stop-color="#9d78ff" stop-opacity=".33"/><stop offset="1" stop-color="#b7a4ff" stop-opacity=".05"/></linearGradient></defs>' +
    axis + '<path d="' + curve + ' L 585 137 L 48 137 Z" fill="url(#chart-fill)"/><path d="' + curve +
    '" fill="none" stroke="#7952e9" stroke-width="2.5" stroke-linecap="round"/>' + points + labels +
    '</svg><div class="chart-legend"><i></i> Captured volume · ' + escapeHtml(code) + '</div></div></div>'
}

function channels(data, period) {
  const now = new Date(data.clock || Date.now())
  now.setUTCHours(0,0,0,0)
  const from = new Date(+now - (period - 1) * 86400000).toISOString().slice(0,10)
  const values = ['CARD','MTN','AIRTEL'].map(method => data.dayStats.filter(row => row.method === method && row.date >= from).reduce((count,row) => count + row.count,0))
  const total = values.reduce((sum,item) => sum + item,0)
  const percentages = values.map(value => total ? Math.round(value * 100 / total) : 0)
  const colors = ['#7952ec','#aa8af5','#d8c7ff']
  const first = total ? values[0] * 100 / total : 0
  const second = total ? first + values[1] * 100 / total : 0
  const gradient = total ? 'conic-gradient(' + colors[0] + ' 0 ' + first + '%, ' + colors[1] + ' ' + first + '% ' + second + '%, ' + colors[2] + ' ' + second + '% 100%)' : '#f0edf7'
  return '<section class="panel">' + panelHead('Payment methods','Captured payments by channel') + '<div class="channel-content"><div class="donut" style="background:' +
    gradient + '"><div><strong>' + total + '</strong><small>payments</small></div></div>' +
    ['Cards','MTN MoMo','Airtel Money'].map((method,i) => '<div class="legend-row"><i class="legend-dot" style="background:' + colors[i] + '"></i><span>' +
      method + '</span><b>' + percentages[i] + '%</b></div>').join('') + '</div></section>'
}

const txColumns = [['merchant_reference','Reference'],['customer','Customer'],['payment_method','Method'],['amount','Amount'],['state','Status'],['created_date','Created']]
const schema = {
  transactions:txColumns, receipts:txColumns, reversals:txColumns, approvals:txColumns, requests:txColumns,
  customers:[['id','Customer ID'],['name','Customer'],['test_email','Test email'],['profile','Profile'],['purpose','Testing purpose'],['state','Default status'],['virtual_card_number','Virtual card'],['mtn_number','MTN number'],['airtel_number','Airtel number']],
  'test-plan':[['id','Case'],['channel','Payment channel'],['state','Test status'],['customer','Customer fixture'],['description','Expected outcome']],
  merchants:[['name','Business'],['email','Email'],['test_email','Test email'],['state','Account status'],['applications','Applications'],['id','Merchant ID']],
  'payment-links':[['title','Title'],['amount','Amount'],['active','Status'],['url','Payment link'],['created_at','Created']],
  qr:[['title','Title'],['amount','Amount'],['active','Status'],['qr_url','QR code'],['url','Payment link']],
  invoices:[['merchant_reference','Reference'],['recipient','Recipient'],['amount','Amount'],['state','Status'],['due_at','Due date'],['redirect_url','Checkout']],
  refunds:[['reference','Reference'],['amount','Amount'],['state','Status'],['remarks','Reason'],['created_at','Requested']],
  subscriptions:[['account_number','Account'],['amount','Amount'],['frequency','Frequency'],['state','Status'],['next_at','Next charge']],
  settlements:[['id','Settlement ID'],['amount','Amount'],['state','Status'],['created_at','Created']],
  applications:[['name','Application'],['id','Application ID'],['state','Status'],['methods','Methods'],['created_at','Created']],
  credentials:[['name','Application'],['consumer_key','Consumer key'],['credential_ready','Credentials'],['permissions','Permissions']],
  branches:[['name','Branch'],['id','Branch ID']],
  team:[['name','Name'],['email','Email'],['test_email','Test email'],['permission','Permission'],['disabled','Access']],
  'ipn-settings':[['id','Notification ID'],['url','Destination'],['method','Method'],['mode','Mode'],['active','Status']],
  'api-logs':[['method','Method'],['path','Endpoint'],['result','HTTP'],['duration_ms','Latency (ms)'],['summary','Result'],['created_at','Date']],
  'ipn-logs':[['event','Event'],['order_id','Order'],['method','Method'],['state','Status'],['attempts','Attempts'],['created_at','Created']],
  ledger:[['kind','Entry'],['reference','Reference'],['account','Account'],['amount','Amount'],['created_at','Date']],
  reports:[['kind','Journal'],['currency','Currency'],['debits','Debits'],['credits','Credits'],['difference','Difference'],['created_at','Date']],
  audit:[['event','Event'],['actor','Actor'],['reference','Reference'],['created_at','Date']],
  chargebacks:[['reference','Reference'],['state','Status'],['amount','Amount'],['reason','Reason'],['created_at','Date']],
  disputes:[['reference','Reference'],['state','Status'],['amount','Amount'],['reason','Reason'],['created_at','Date']],
  notifications:[['event','Event'],['reference','Reference'],['created_at','Date']],
  fees:[['name','Merchant'],['id','Merchant ID'],['fee_bps','Fee (bps)'],['payment_limit','Limit (minor units)']],
  methods:[['method','Payment method'],['enabled','Status']],
  bank:[['id','Account'],['label','Type'],['customer','Customer'],['balance','Available']],
  cards:[['id','Card ID'],['customer_id','Customer ID'],['cardholder','Cardholder'],['network','Network'],['card_number','Card number'],['expiry','Expiry'],['currency','Currency']],
  mtn:[['id','Wallet ID'],['label','Network'],['customer','Customer'],['balance','Available']],
  airtel:[['id','Wallet ID'],['label','Network'],['customer','Customer'],['balance','Available']]
}

const fieldLabels = Object.fromEntries(Object.values(schema).flat())
function copyTestEmail(email) {
  return '<button type="button" class="table-link" data-copy="' + escapeHtml(email) + '" aria-label="Copy test email ' +
    escapeHtml(email) + '">' + escapeHtml(email) + '</button>'
}
function cell(row,key) {
  const value = row[key]
  if (key === 'test_email' && value) return copyTestEmail(value)
  if (key === 'card_number' && value) {
    const formatted = escapeHtml(formattedCardNumber(value))
    return state.section === 'docs' ? '<button type="button" class="table-link mono" data-copy="' + escapeHtml(value) +
      '" aria-label="Copy test card number for ' + escapeHtml(row.id) + '">' + formatted + '</button>' : formatted
  }
  if (key === 'state' && ['customers','test-plan','docs'].includes(state.section) && value) return '<code>' + escapeHtml(value) + '</code>'
  if (state.section === 'docs' && ['virtual_card_number','mtn_number','airtel_number'].includes(key) && value) {
    const network = key === 'virtual_card_number' ? row.card_network : key === 'mtn_number' ? 'MTN' : 'Airtel'
    const number = key === 'virtual_card_number' ? value.match(/.{1,4}/g).join(' ') : value
    return '<button type="button" class="table-link mono" data-copy="' + escapeHtml(value) +
      '" aria-label="Copy ' + escapeHtml(network + ' number for ' + row.id) + '">' + escapeHtml(number) + '</button>'
  }
  if (key === 'state') return status(value)
  if (key === 'outcome') return value ? status(value) : '—'
  if (key === 'active') return status(value ? 'ACTIVE' : 'INACTIVE')
  if (key === 'disabled') return status(value ? 'DISABLED' : 'ACTIVE')
  if (key === 'credential_ready') return status(value ? 'ACTIVE' : 'UNCONFIGURED')
  if (key === 'amount' || key === 'balance' || key === 'debits' || key === 'credits') return value == null ? '—' : escapeHtml(fmt(value,row.currency))
  if (key.endsWith('_at') || key === 'created_date') return escapeHtml(date(value))
  if (key === 'payment_method' || (key === 'method' && methods[value])) return badgeMethod(value)
  if (['redirect_url','qr_url','url'].includes(key) && value && (key !== 'url' || value.includes('/pay/'))) {
    return '<a href="' + escapeHtml(value) + '" target="_blank" rel="noopener">' + (key === 'qr_url' ? 'Open QR' : key === 'redirect_url' ? 'Checkout' : 'Open link') + '</a>'
  }
  return escapeHtml(value === null || value === undefined || value === '' ? '—' : key === 'event' || key === 'kind' ? labelCase(value) : value)
}

let displayedRows = []
function table(rows, columns, detail = true) {
  displayedRows = rows
  if (!rows.length) return '<div class="table-empty">' + icon('inbox') + '<h3>No records found</h3><p class="form-note">Items will appear here as sandbox activity is recorded.</p></div>'
  return '<div class="table-wrap"><table><thead><tr>' + columns.map(([,label]) => '<th scope="col">' + label + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map((row,index) => '<tr>' + columns.map(([key],col) => {
      const value = cell(row,key)
      return '<td>' + (col === 0 ? (detail ? '<button class="table-link" data-row="' + index + '">' + value + '</button>' : '<strong>' + value + '</strong>') : value) + '</td>'
    }).join('') + '</tr>').join('') + '</tbody></table></div>'
}

function tableView(section, rows, actions = '', preview = '') {
  const columns = schema[section] || []
  const visible = columns.filter(([field]) => rows.length === 0 || rows.some(row => field in row))
  const states = [...new Set(rows.map(row => row.state).filter(Boolean))].sort()
  const needle = state.search.toLowerCase()
  const filtered = rows.filter(row => (!state.status || row.state === state.status) && (!needle || Object.values(row).some(value => String(value).toLowerCase().includes(needle))))
  return heading(humanSection(section),info[section][2],actions) + preview + '<section class="panel table-panel"><div class="table-toolbar"><label class="search">' + icon('search') +
    '<input id="filter-search" aria-label="Search records" placeholder="Search records" value="' + escapeHtml(state.search) + '"></label>' +
    (states.length ? '<select id="filter-status" aria-label="Filter by status">' + option('','All statuses',state.status) +
      states.map(value => option(value,labelCase(value),state.status)).join('') + '</select>' : '') +
    '</div><div id="table-results">' + table(filtered,visible) + '</div></section>'
}

function dashboard(data) {
  const customer = state.user.role === 'customer'
  const admin = state.user.role === 'admin'
  const code = data.overviewCurrency || 'RWF'
  const balance = data.balances.find(row => row.currency === code)
  const captureRate = data.totals?.total ? Math.round((data.totals.captured || 0) / data.totals.total * 100) : 0
  const newPayment = !customer && allowed() && data.app ? btn('Create test payment','plus','primary','new-payment') : ''
  const actions = customer ? '<button class="btn primary" data-nav="pay">' + icon('shopping-bag') + ' Pay merchant</button>' :
    '<button class="btn" type="button" data-nav="docs">' + icon('book-open') + ' API documentation</button>' +
    btn('Export','download','','export') + newPayment
  const stats = customer ? data.instruments.map(row => metric(row.label, escapeHtml(fmt(row.balance,row.currency)),
    escapeHtml(row.id),row.method === 'BANK' ? 'landmark' : row.method === 'CARD' ? 'credit-card' : 'smartphone')).join('') :
    metric('Captured volume',escapeHtml(fmt(data.totals?.volume,code)), 'Across recorded ' + escapeHtml(code) + ' payments','trending-up') +
    metric(admin ? 'Test merchants' : 'Available balance',admin ? escapeHtml(data.counts?.merchants) : escapeHtml(fmt(balance?.available,code)),
      admin ? 'Seeded merchant accounts' : 'Ready for virtual settlement','wallet','green') +
    metric('Transactions',escapeHtml(data.totals?.total ?? 0),'All payment attempts','arrow-left-right','blue') +
    metric('Capture rate',captureRate + '%','<b>' + escapeHtml(data.totals?.captured || 0) + ' captured</b> across all attempts','circle-check','amber')
  return heading('Overview', info.dashboard[2], actions) + '<div class="metric-grid">' + stats + '</div>' +
    (customer ? '' : '<div class="grid-two">' + chart(data,state.period) + channels(data,state.period) + '</div>') +
    '<section class="panel table-panel">' + panelHead('Recent transactions','Latest payment activity',
      '<button type="button" class="btn small" data-nav="transactions">View all</button>') + table(data.orders.slice(0,5),txColumns) + '</section>'
}

function saveCsv() {
  const section = state.section === 'dashboard' ? 'transactions' : state.section
  const rows = state.section === 'dashboard' ? state.data.orders : displayedRows
  const columns = schema[section]
  if (!columns?.length || !rows.length) return notify('There are no records to export.')
  const quote = value => {
    const text = String(value ?? '')
    return '"' + (/^[=+@\-\t\r\n]/.test(text) && typeof value !== 'number' ? "'" : '') + text.replaceAll('"','""') + '"'
  }
  const csv = [columns.map(([,title]) => quote(title)).join(','), ...rows.map(row => columns.map(([key]) => quote(row[key])).join(','))].join('\r\n')
  const url = URL.createObjectURL(new Blob([csv],{type:'text/csv'}))
  const link = document.createElement('a')
  link.href = url
  link.download = 'virtual-bank-' + section + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url),1000)
}

function printReceipt(row) {
  if (!row?.confirmation_code) return
  const details = [['Payment reference',row.merchant_reference],['Confirmation code',row.confirmation_code],
    ['Merchant',row.merchant || 'Virtual Bank sandbox'],['Amount',fmt(row.amount,row.currency)],['Payment method',methods[row.payment_method]],
    ['Status',labelCase(row.state)],['Date',date(row.created_date)]]
  const page = window.open('','_blank','popup,width=620,height=680')
  if (!page) return notify('The browser blocked the receipt window.',true)
  const title = page.document.createElement('h1')
  title.textContent = 'Virtual Bank sandbox receipt'
  page.document.body.append(title)
  for (const [label,value] of details) {
    const item = page.document.createElement('p')
    item.textContent = label + ': ' + (value || '—')
    page.document.body.append(item)
  }
  page.print()
}

function checkoutNavigate(value) {
  const url = new URL(value,location.origin)
  const local = url.origin === location.origin || (['127.0.0.1','localhost'].includes(location.hostname) &&
    ['127.0.0.1','localhost'].includes(url.hostname) && url.port === location.port && url.protocol === location.protocol)
  if (!local || !/^\/(?:pay|checkout)\/[a-f0-9-]+$/.test(url.pathname)) throw new Error('Use a payment link or checkout from this sandbox.')
  location.assign(url.pathname)
}

function scanImage(source,width,height) {
  if (!width || !height) return null
  const scale = Math.min(1,900 / Math.max(width,height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1,Math.floor(width * scale))
  canvas.height = Math.max(1,Math.floor(height * scale))
  const context = canvas.getContext('2d',{willReadFrequently:true})
  context.drawImage(source,0,0,canvas.width,canvas.height)
  return jsQR(context.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height)?.data ?? null
}

function qrError(error) {
  const field = document.querySelector('#qr-error')
  if (field) { field.textContent = error.message; field.hidden = false }
}

async function camera() {
  const video = document.querySelector('#qr-video')
  if (mediaStream) { stopCamera(); video.hidden = true; return }
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access is unavailable. Upload a QR image instead.')
    const stream = await navigator.mediaDevices.getUserMedia({ video:{ facingMode:{ideal:'environment'} },audio:false })
    if (!video.isConnected) { stream.getTracks().forEach(track => track.stop()); return }
    video.srcObject = stream
    video.hidden = false
    mediaStream = stream
    const decode = () => {
      if (mediaStream !== stream) return
      try {
        const value = scanImage(video,video.videoWidth,video.videoHeight)
        if (value) { stopCamera(); checkoutNavigate(value); return }
      } catch (error) { stopCamera(); qrError(error); return }
      setTimeout(decode,240)
    }
    setTimeout(decode,400)
  } catch (error) { qrError(error) }
}

function filterTable() {
  const section = state.section
  const rows = state.data.rows || []
  const needle = state.search.toLowerCase()
  const columns = (schema[section] || []).filter(([field]) => rows.length === 0 || rows.some(row => field in row))
  const visible = rows.filter(row => (!state.status || row.state === state.status) &&
    (!needle || Object.values(row).some(value => String(value).toLowerCase().includes(needle))))
  document.querySelector('#table-results').innerHTML = table(visible,columns)
}

async function submitForm(form) {
  const failure = form.querySelector('[data-error]')
  failure.hidden = true
  const values = Object.fromEntries(new FormData(form))
  const section = form.dataset.inline
  const button = form.querySelector('button:not([type="button"])')
  button.disabled = true
  try {
    if (section === 'pay') return checkoutNavigate(values.url)
    if (section === 'transactions' && values.account_number) {
      values.subscription_details = { start_date:values.start_date,end_date:values.end_date,frequency:values.frequency }
    }
    if (section === 'credentials' && values.action === 'permissions') values.permissions = Object.keys(values).filter(key => key.startsWith('set_')).map(key => key.slice(4))
    if (section === 'methods') values.methods = Object.keys(values).filter(key => key.startsWith('set_')).map(key => key.slice(4))
    if (section === 'playground') {
      const [method,path] = values.endpoint.split(' ')
      const payload = JSON.parse(values.payload)
      const result = await req(portalUrl(section),'POST',{ method,path:'/' + values.mode + path,payload })
      document.querySelector('#play-response').textContent = 'HTTP ' + result.http + '\n\n' + JSON.stringify(result.output,null,2)
      return
    }
    const app = form.dataset.app || state.app
    const result = await req('/portal/' + section + (app ? '?app=' + encodeURIComponent(app) : ''),'POST',values)
    if (dialog.open) dialog.close()
    if (section === 'applications' && values.action === 'delete' && app === state.app) state.app = ''
    if (section === 'applications' && values.action === 'create' && result.id) state.app = result.id
    if (section === 'security') { state.user = null; state.data = null; loginView(); notify(result.message); return }
    await go(state.section)
    if (result.initial_password || result.consumer_secret || result.token || result.redirect_url || result.qr_url || (section === 'payment-links' && result.url)) {
      const title = result.initial_password ? 'Merchant created' : result.consumer_secret ? 'API credentials' : result.token ? 'Bearer token' : section === 'invoices' ? 'Invoice created' :
        section === 'transactions' ? 'Test payment created' : section === 'qr' ? 'Payment QR code' : 'Payment link created'
      resultDialog(title,result)
    } else notify(result.message || 'Changes saved.')
  } catch (error) {
    if (section === 'playground' && error.status) {
      document.querySelector('#play-response').textContent = 'HTTP ' + error.status + '\n\n' + error.message
    } else {
      failure.textContent = error.message
      failure.hidden = false
    }
  } finally {
    button.disabled = false
  }
}

document.addEventListener('submit',event => {
  const form = event.target
  event.preventDefault()
  if (form.id === 'login-form' || form.id === 'register-form') {
    void submitAccessForm(form)
  } else if (form.dataset.inline) void submitForm(form)
})

document.addEventListener('click',async event => {
  const cardFace = event.target.closest('[data-card-face]')
  if (cardFace) {
    for (const button of document.querySelectorAll('[data-card-face]')) {
      const selected = button === cardFace
      button.setAttribute('aria-pressed',String(selected))
      document.getElementById('sample-card-' + button.dataset.cardFace).hidden = !selected
    }
    return
  }
  const jump = event.target.closest('[data-doc-jump]')
  if (jump) {
    document.getElementById(jump.dataset.docJump)?.scrollIntoView({ block:'start' })
    return
  }
  const target = event.target.closest('[data-action],[data-row],[data-nav],[data-copy]')
  if (!target) {
    if (state.mobile && !event.target.closest('.sidebar')) {
      state.mobile = false
      document.querySelector('.sidebar')?.classList.remove('open')
    }
    return
  }
  if (target.dataset.copy) {
    try { await navigator.clipboard.writeText(target.dataset.copy); notify('Copied to clipboard.') }
    catch { notify('Clipboard access is unavailable.',true) }
    return
  }
  if (target.dataset.nav) {
    if (dialog.open) dialog.close()
    await go(target.dataset.nav)
    return
  }
  if (target.dataset.row !== undefined) { showDetail(displayedRows[Number(target.dataset.row)]); return }
  const action = target.dataset.action
  if (action === 'signout') {
    try { await req('/portal/session','DELETE'); if (dialog.open) dialog.close(); state.user = null; state.data = null; loginView() }
    catch (error) { notify(error.message,true) }
  } else if (action === 'menu') {
    state.mobile = !state.mobile
    document.querySelector('.sidebar')?.classList.toggle('open',state.mobile)
  } else if (action === 'account') account()
  else if (action === 'close') dialog.close()
  else if (action === 'export') saveCsv()
  else if (action === 'receipt') printReceipt(detailRow)
  else if (action === 'camera') await camera()
  else if (action.startsWith('period-')) { state.period = Number(action.slice(7)); render() }
  else {
    if (!dialog.open) detailRow = null
    modalAction(action)
  }
})

document.addEventListener('input',event => {
  if (event.target.id === 'filter-search') { state.search = event.target.value; filterTable() }
  if (event.target.id === 'docs-fixture-filter' || event.target.id === 'docs-api-filter') {
    const filteringFixtures = event.target.id === 'docs-fixture-filter'
    const query = event.target.value.trim().toLowerCase()
    const items = document.querySelectorAll(filteringFixtures ? '#docs-fixtures tbody tr' : '[data-doc-endpoint]')
    let count = 0
    for (const item of items) {
      const value = filteringFixtures ? item.textContent : item.dataset.docEndpoint
      item.hidden = !value.toLowerCase().includes(query)
      if (!item.hidden) count++
    }
    if (!filteringFixtures) {
      for (const group of document.querySelectorAll('.api-group')) group.hidden = !group.querySelector('[data-doc-endpoint]:not([hidden])')
    }
    const itemName = filteringFixtures ? 'fixture' : 'endpoint'
    document.querySelector(filteringFixtures ? '[data-fixture-count]' : '[data-endpoint-count]').textContent =
      count + ' ' + itemName + (count === 1 ? '' : 's')
  }
})
document.addEventListener('change',async event => {
  const target = event.target
  if (target.id === 'workspace') { state.app = target.value; state.search = ''; state.status = ''; await go(state.section) }
  if (target.id === 'filter-status') { state.status = target.value; filterTable() }
  if (target.id === 'qr-file' && target.files[0]) {
    try {
      const image = await createImageBitmap(target.files[0])
      const decoded = scanImage(image,image.width,image.height)
      image.close()
      if (!decoded) throw new Error('The image does not contain a readable QR code.')
      checkoutNavigate(decoded)
    } catch (error) { qrError(error) }
  }
})
window.addEventListener('hashchange',() => {
  if (location.pathname !== '/') return
  if (state.user) void go(location.hash.slice(1),false)
  else loginView()
})
dialog.addEventListener('close',() => { if (!dialog.open) dialog.replaceChildren() })
if (location.pathname === '/docs') {
  state.section = 'docs'
  document.title = 'API Documentation | VBank'
  const header = '<header class="checkout-header">' + brand() + anchor('Open portal','/','log-in','primary') + '</header>'
  try {
    root.innerHTML = header + '<main class="main public-docs">' + docs(await req('/public/docs')) + '</main>' + siteFooter()
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block:'start' })
  } catch (error) {
    root.innerHTML = header + '<main class="main public-docs"><div class="error">' + escapeHtml(error.message) + '</div></main>' + siteFooter()
  }
} else if (new URLSearchParams(location.search).get('landing') === '1') {
  loginView()
} else {
  try {
    const response = await req('/portal/session')
    state.user = response.user
    if (new URLSearchParams(location.search).get('next') === 'docs') location.assign('/docs#test-customers')
    else await go(location.hash.slice(1) || 'dashboard')
  } catch {
    loginView()
  }
}
