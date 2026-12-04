const main = document.querySelector('#checkout')
const [area,id] = location.pathname.slice(1).split('/')
const isLink = area === 'pay'
const endpoint = isLink ? '/public/links/' + id : '/public/checkout/' + id
const names = { CARD:'Card', MTN:'MTN MoMo', AIRTEL:'Airtel Money' }
const symbols = { CARD:'credit-card', MTN:'smartphone', AIRTEL:'wallet' }
const e = value => String(value ?? '').replace(/[&<>"']/g,character => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[character])
const icon = name => '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="/assets/icons.svg#' + name + '"></use></svg>'
const title = value => String(value).replaceAll('_',' ').toLowerCase().replace(/^\w/,letter => letter.toUpperCase())
const money = (value,currency) => new Intl.NumberFormat('en',{
  maximumFractionDigits:['RWF','UGX'].includes(currency) ? 0 : 2,
  minimumFractionDigits:['RWF','UGX'].includes(currency) ? 0 : 2
}).format(value) + ' ' + currency
let view
let selected
let processing = false

async function req(body) {
  const response = await fetch(endpoint,body === undefined ? {} : {
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)
  })
  const payload = await response.json()
  if (!response.ok) throw new Error(payload.error?.message || 'Checkout is unavailable.')
  return payload
}

function merchantSummary(name,amount,currency,description,reference,logo) {
  return '<aside class="panel order-panel"><p>Pay to</p><div class="brand">' +
    (logo ? '<img class="merchant-logo" src="' + e(logo) + '" alt="">' : icon('store')) + '<span>' + e(name) + '</span></div><h1>' +
    e(money(amount,currency)) + '</h1><p>' + e(description) + '</p>' + (reference ? '<p>Order ' + e(reference) + '</p>' : '') + '</aside>'
}

function result() {
  const {order,callback,redirect_mode} = view
  const current = order.state
  const okay = current === 'COMPLETED' || current === 'PARTIALLY_REFUNDED'
  const underway = ['PENDING','PROCESSING','AUTHORIZED'].includes(current)
  const headline = okay ? 'Payment completed' : underway ? 'Payment awaiting confirmation' :
    'Payment ' + String(current).toLowerCase().replaceAll('_',' ')
  return '<div class="checkout-panel checkout-result panel">' + icon(okay ? 'circle-check' : underway ? 'clock-3' : 'info') +
    '<h2>' + e(headline) + '</h2><p>' + (order.confirmation_code ? 'Confirmation ' + e(order.confirmation_code) :
      underway ? 'Check this page again after the merchant resolves the test payment.' : e(order.description)) +
    '</p><div class="actions">' + (underway ? '<button class="btn" type="button" data-refresh>Refresh status</button>' : '') +
    (callback ? '<a class="btn primary" href="' + e(callback) + '" target="' + (redirect_mode === 'PARENT_WINDOW' ? '_parent' : '_top') + '">Return to merchant</a>' :
      '<a class="btn" href="/">Back to Virtual Bank</a>') + '</div></div>'
}

function render() {
  if (isLink) {
    main.innerHTML = '<div class="checkout-layout">' + merchantSummary(view.merchant,view.amount,view.currency,view.title) +
      '<section class="panel checkout-panel"><h2>Start checkout</h2><p>Choose your test payment method on the next screen.</p>' +
      '<form class="form-grid"><div class="error" hidden></div><button class="btn primary">Continue to payment</button></form></section></div>'
    return
  }
  const {order,methods,checkout_name,logo_url,brand_color,subscription} = view
  const canPay = order.state === 'INITIATED'
  if (!methods.includes(selected)) selected = methods[0]
  const numberLabel = selected === 'CARD' ? 'Virtual card number' : selected === 'MTN' ? 'Sandbox MTN number' : 'Sandbox Airtel number'
  const subscriptionText = subscription ? '<label class="check"><input type="checkbox" name="consent" required> I authorize ' + e(title(subscription.frequency).toLowerCase()) +
    ' sandbox charges through ' + e(subscription.end_at.slice(0,10)) + '.</label>' : ''
  main.style.setProperty('--checkout-color',brand_color)
  const payment = '<section class="panel checkout-panel"><h2>Payment method</h2><p>Use a test number from the merchant API documentation.</p>' +
    '<form class="form-grid"><div class="method-picks">' + methods.map(method => '<button type="button" class="' + (method === selected ? 'active' : '') +
      '" data-method="' + method + '" aria-pressed="' + (method === selected) + '">' + icon(symbols[method]) + names[method] + '</button>').join('') + '</div>' +
    (selected ? '<label>' + numberLabel + '<input name="instrument_number" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" maxlength="40" required></label>' +
      (view.notice ? '<p role="status" class="form-note">' + e(view.notice) + '</p>' : '') +
      '<label>Sandbox outcome<select name="scenario"><option value="DEFAULT">Application or fixture default</option>' +
      '<optgroup label="Banking test statuses">' +
      view.test_statuses.map(outcome => '<option value="test:' + outcome + '">' + e(outcome) + '</option>').join('') + '</optgroup>' +
      '<optgroup label="Other simulation outcomes">' + view.outcomes.filter(outcome => !view.test_statuses.includes(outcome))
        .map(outcome => '<option value="' + outcome + '">' + e(title(outcome)) + '</option>').join('') + '</optgroup></select></label>' +
      subscriptionText + '<div class="error" hidden></div><button class="btn primary">Pay ' + e(money(order.amount,order.currency)) + '</button>' :
      '<p class="form-note">There is no eligible instrument for this checkout.</p><div class="error" hidden></div>') +
    '<button type="button" class="btn" data-cancel>Cancel checkout</button></form></section>'
  main.innerHTML = '<div class="checkout-layout">' + merchantSummary(checkout_name,order.amount,order.currency,order.description,order.merchant_reference,logo_url) +
    (canPay ? payment : result()) + '</div>'
}

async function load() {
  try { view = await req(); render() }
  catch (error) { main.innerHTML = '<div class="panel checkout-panel"><h2>Checkout unavailable</h2><p>' + e(error.message) + '</p><a class="btn" href="/">Back to Virtual Bank</a></div>' }
}

async function send(body) {
  if (processing) return
  processing = true
  const buttons = main.querySelectorAll('button')
  const errorBox = main.querySelector('.error')
  buttons.forEach(button => { button.disabled = true })
  if (errorBox) errorBox.hidden = true
  try {
    const result = await req(body)
    if (isLink) { location.assign('/checkout/' + result.order_tracking_id); return }
    view = result
    render()
    if (result.callback && result.order.state !== 'INITIATED' && window.top === window) {
      setTimeout(() => location.assign(result.callback),1600)
    }
  } catch (error) {
    if (errorBox) { errorBox.textContent = error.message; errorBox.hidden = false }
  } finally {
    processing = false
    buttons.forEach(button => { button.disabled = false })
  }
}

main.addEventListener('submit',event => {
  event.preventDefault()
  const data = new FormData(event.target)
  const choice = data.get('scenario')
  void send(isLink ? {} : { instrument_number:data.get('instrument_number'),method:selected,
    ...(choice.startsWith('test:') ? {test_status:choice.slice(5)} : {scenario:choice}),consent:data.has('consent') })
})
main.addEventListener('click',event => {
  const button = event.target.closest('button')
  if (button?.dataset.method) { selected = button.dataset.method; render(); main.querySelector('[data-method="' + selected + '"]')?.focus() }
  if (button?.hasAttribute('data-cancel')) void send({ action:'cancel' })
  if (button?.hasAttribute('data-refresh')) void load()
})
await load()
