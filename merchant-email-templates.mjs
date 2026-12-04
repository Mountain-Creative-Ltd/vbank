const paymentStates = {
  COMPLETED:['Payment completed','The sandbox payment was captured successfully.'],
  PENDING:['Payment pending','The sandbox payment is waiting for confirmation.'],
  PROCESSING:['Payment processing','The sandbox payment is being processed.'],
  AUTHORIZED:['Payment authorized','The sandbox payment was authorized and is awaiting capture.'],
  FAILED:['Payment failed','The sandbox payment could not be completed.'],
  INVALID:['Payment invalid','The sandbox rejected the payment attempt as invalid.'],
  REJECTED:['Payment declined','The sandbox payment was declined.'],
  CANCELLED:['Payment cancelled','The sandbox payment was cancelled before completion.'],
  EXPIRED:['Payment expired','The sandbox payment expired before completion.']
}

const actions = {
  MERCHANT_REGISTERED:['Welcome to VBank','Your merchant account is ready. Open the portal to manage your sandbox and generate API credentials.'],
  MERCHANT_CREATED:['VBank merchant account created','An administrator created your merchant account and first sandbox application.'],
  PORTAL_SIGN_IN:['Merchant portal sign-in','A sign-in was recorded for your merchant account or team.'],
  PORTAL_SIGN_OUT:['Merchant portal sign-out','A sign-out was recorded for your merchant account or team.'],
  PROFILE_UPDATED:['Merchant profile updated','The merchant account or team profile was updated.'],
  PASSWORD_CHANGED:['Merchant password changed','A merchant account or team password was changed. Existing sessions for that user were signed out.'],
  APPLICATION_CREATED:['Sandbox application created','A new sandbox application is ready in your merchant portal.'],
  APPLICATION_RENAME:['Sandbox application renamed','The application name was updated.'],
  APPLICATION_SUSPEND:['Sandbox application suspended','The application was suspended and its current API tokens were revoked.'],
  APPLICATION_ACTIVATE:['Sandbox application activated','The application is active and can accept sandbox API requests.'],
  APPLICATION_DELETE:['Sandbox application deleted','The application was removed from the merchant portal.'],
  CREDENTIALS_ROTATE:['API credentials rotated','New credentials were generated and existing API tokens were revoked.'],
  CREDENTIALS_REVOKE:['API credentials revoked','API access and current tokens were revoked for this application.'],
  PERMISSIONS_UPDATED:['API permissions updated','The application’s API permission scopes were updated.'],
  TEAM_MEMBER_CREATED:['Team member added','A new team member was added to your merchant account.'],
  TEAM_MEMBER_DISABLED:['Team access disabled','A team member’s access and active sessions were disabled.'],
  BRANCH_CREATED:['Merchant branch created','A new branch was added to your merchant account.'],
  FEES_UPDATED:['Sandbox fees and limit updated','An administrator updated the merchant’s sandbox fees and payment limit.'],
  PAYMENT_METHODS_UPDATED:['Payment methods updated','The enabled sandbox payment methods were updated.'],
  CHECKOUT_SETTINGS_UPDATED:['Checkout settings updated','Your application’s checkout settings were saved.'],
  REFUND_POLICY_UPDATED:['Refund policy updated','Your application’s native API refund rules were updated.'],
  SIMULATION_RULES_UPDATED:['Simulation rules updated','The application’s payment and notification simulation rules were saved.'],
  SANDBOX_CLOCK_ADVANCED:['Sandbox clock advanced','The application’s test clock was advanced. Any resulting payment outcomes are sent separately.'],
  SANDBOX_RESET:['Application sandbox reset','The application’s simulation activity was reset.'],
  IPN_REGISTERED:['IPN endpoint registered','A new instant payment notification registration was created.'],
  IPN_DEACTIVATED:['IPN endpoint deactivated','An instant payment notification registration was deactivated.'],
  IPN_REPLAY_QUEUED:['IPN replay queued','An instant payment notification was queued for delivery again.'],
  ORDER_CREATED:['Test order created','A new sandbox order is ready for checkout.'],
  ORDER_CANCELLED:['Test order cancelled','The sandbox order was cancelled.'],
  ORDER_EXPIRED:['Test order expired','The sandbox order expired before completion.'],
  PAYMENT_REVERSED:['Test payment reversed','The sandbox payment was reversed and virtual funds returned.'],
  INVOICE_CREATED:['Test invoice created','A new sandbox invoice is ready in the merchant portal.'],
  LINK_CREATED:['Payment link created','A new sandbox payment link is available.'],
  LINK_DEACTIVATED:['Payment link deactivated','The sandbox payment link can no longer be used.'],
  QR_CREATED:['Payment QR code created','A new sandbox payment QR code is available.'],
  QR_DEACTIVATED:['Payment QR code deactivated','The sandbox payment QR code can no longer be used.'],
  REFUND_REQUESTED:['Refund requested','A sandbox refund was requested and is awaiting a decision.'],
  REFUND_APPROVED:['Refund approved','The sandbox refund was approved and virtual funds returned.'],
  REFUND_REJECTED:['Refund rejected','The sandbox refund was rejected.'],
  SETTLEMENT_COMPLETED:['Settlement completed','Virtual funds were moved to the application’s settled balance.'],
  DISPUTED:['Payment disputed','A dispute was opened for a sandbox payment.'],
  DISPUTE_DISMISSED:['Payment dispute dismissed','The sandbox dispute was closed and the payment remains completed.'],
  CHARGEBACK:['Chargeback recorded','A sandbox chargeback returned the virtual payment funds.'],
  SUBSCRIPTION_CREATED:['Subscription created','A sandbox subscription was created and is awaiting checkout consent.'],
  SUBSCRIPTION_ACTIVATED:['Subscription activated','The subscription was activated after the initial sandbox payment.'],
  SUBSCRIPTION_ACTIVE:['Subscription resumed','Scheduled sandbox renewals have resumed.'],
  SUBSCRIPTION_PAUSED:['Subscription paused','Scheduled sandbox renewals have been paused.'],
  SUBSCRIPTION_CANCELLED:['Subscription cancelled','Scheduled sandbox renewals have been cancelled.'],
  SUBSCRIPTION_EXPIRED:['Subscription expired','The sandbox subscription reached the end of its term.']
}

const escapeHtml = value => String(value).replace(/[&<>"']/g,char => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[char])

export function merchantEmailTemplate(event, { merchant, application, reference, date, origin, details }) {
  const outcome = /^(PAYMENT_CHANGED|RECURRING_PAYMENT)_(.+)$/.exec(event)
  const payment = outcome && paymentStates[outcome[2]]
  const recurring = outcome?.[1] === 'RECURRING_PAYMENT'
  const template = payment ? (recurring ? ['Recurring ' + payment[0].toLowerCase(), 'Scheduled renewal. ' + payment[1]] : payment) : actions[event]
  if (!template) return null
  const [title, summary] = template
  const rows = Object.entries({ Application:application, Reference:reference, ...details, 'Event time (UTC)':date })
    .filter(([,value]) => value !== null && value !== undefined && value !== '')
  const greeting = 'Hello ' + merchant + ','
  const note = 'VBank sandbox notification. Payments and balances use virtual funds.'
  return {
    subject: 'VBank Sandbox | ' + title,
    text: [greeting,summary,rows.map(([label,value]) => `${label}: ${value}`).join('\n'),
      'Open VBank: ' + origin + '/',note].join('\n\n'),
    html: `<div style="font-family:Arial,sans-serif;color:#152545;max-width:640px"><h1 style="font-size:22px">${escapeHtml(title)}</h1>` +
      `<p>${escapeHtml(greeting)}</p><p>${escapeHtml(summary)}</p><dl>` +
      rows.map(([label,value]) => `<dt><strong>${escapeHtml(label)}</strong></dt><dd>${escapeHtml(value)}</dd>`).join('') +
      `</dl><p><a href="${escapeHtml(origin)}/">Open VBank</a></p><p>${escapeHtml(note)}</p></div>`
  }
}
