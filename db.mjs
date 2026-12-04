import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes, createHash, scryptSync, timingSafeEqual } from 'node:crypto'

export const id = () => randomBytes(32).toString('base64url')
export const hash = value => createHash('sha256').update(value).digest('hex')
export const iso = time => new Date(time).toISOString()
export const DEMO_PASSWORD = 'VirtualBank!2026'
export const methods = ['CARD', 'MTN', 'AIRTEL']
export const currencies = { RWF:0, KES:2, UGX:0, TZS:2, USD:2, ZAR:2, EUR:2, GBP:2 }
export const fixtureStatuses = {
  INITIATED:'Transaction has been created.',
  PENDING:'Waiting for confirmation or customer action.',
  PROCESSING:'Payment is being processed.',
  AUTHORIZED:'Funds have been approved or reserved.',
  SUCCESS:'Payment completed successfully.',
  FAILED:'Payment failed due to a processing error.',
  DECLINED:'Bank or payment provider rejected the payment.',
  CANCELLED:'Transaction was cancelled before completion.',
  EXPIRED:'Transaction exceeded its allowed completion time.',
  REVERSED:'Original transaction was reversed.',
  REFUNDED:'Full payment amount was returned to the customer.',
  PARTIALLY_REFUNDED:'Only part of the payment was returned.',
  ON_HOLD:'Temporarily blocked for security or compliance review.',
  CAPTURED:'Previously authorized funds have been captured.',
  SETTLED:'Financial settlement has been completed.',
  REFUND_PENDING:'Refund requested but not yet completed.',
  DISPUTED:'Customer has disputed the transaction.',
  CHARGEBACK:'Funds debited through a formal chargeback process.'
}
export const recommendedFixtures = {
  CUST001:['Active customer','Successful card payments','SUCCESS'],
  CUST002:['Active customer','Successful MTN MoMo payments','SUCCESS'],
  CUST003:['Active customer','Successful Airtel Money payments','SUCCESS'],
  CUST004:['Insufficient balance','Failed and declined payments','FAILED'],
  CUST005:['Active customer','Pending, processing and expired payments','PENDING'],
  CUST006:['Restricted customer','On hold and declined payments','ON_HOLD'],
  CUST007:['Active customer','Full and partial refunds','REFUNDED'],
  CUST008:['Active customer','Cancelled and reversed payments','CANCELLED'],
  CUST009:['Active customer','Disputes and chargebacks','DISPUTED'],
  CUST010:['Active customer','Authorization, capture and settlement','AUTHORIZED']
}
export const scenarioNames = [
  'Successful card payment', 'Successful MTN payment', 'Successful Airtel payment',
  'Insufficient funds', 'Card authorization declined', 'Invalid payment instrument',
  'Wallet payment rejected', 'Pending payment', 'Delayed processing', 'Card authorized',
  'Payment expired', 'Payment cancelled', 'Payment reversal', 'Full card refund',
  'Partial card refund', 'Full MTN refund', 'Full Airtel refund', 'Refund failed',
  'Payment dispute', 'Chargeback', 'Successful settlement', 'Insufficient settlement balance',
  'Duplicate payment', 'Expired checkout', 'Cross-currency validation', 'Fee reconciliation',
  'Duplicate notifications', 'Delayed notification', 'Merchant checkout', 'Subscription consent',
  'Invalid payment amount', 'Unsupported currency', 'Invalid merchant reference', 'Expired access token',
  'Invalid API credentials', 'Invalid IPN registration', 'IPN delivery failure', 'Invalid webhook signature',
  'IPN retry successful', 'Out-of-order notifications', 'Recurring payment successful', 'Recurring payment failed',
  'Subscription cancelled', 'Subscription expired', 'Order cancellation successful', 'Cancellation rejected',
  'Refund amount exceeds original payment', 'Duplicate refund request', 'Partial mobile refund rejected',
  'Payment completed despite API timeout'
]
const outcomes = {
  4: 'INSUFFICIENT_FUNDS', 5: 'FAILED', 6: 'INVALID', 7: 'REJECTED', 8: 'PENDING',
  9: 'PROCESSING', 10: 'AUTHORIZED', 11: 'EXPIRED', 12: 'CANCELLED'
}
export const merchantNames = ['Demo Merchant', 'Kigali Market', 'Acacia Digital', 'Nyota Services',
  'Imani Books', 'Lakeview Travel', 'Ubuntu Studio', 'Maji Connect', 'Great Lakes Supply', 'Horizon School']
const firstNames = ['Aline','Jean','Marie','Eric','Chantal','Patrick','Diane','Emmanuel','Alice','Olivier',
  'Grace','Samuel','Esther','David','Lydia','Daniel','Noella','Paul','Claudine','Kevin',
  'Sarah','Richard','Josiane','Isaac','Alice','Fabrice','Nadine','Victor','Ruth','Joshua',
  'Rose','Gabriel','Lea','Alex','Clarisse','Yves','Judith','Chris','Anna','Joseph',
  'Amina','Elie','Sonia','Felix','Belinda','Oscar','Naomi','Theo','Joy','Simon']
const lastNames = ['Uwase','Mugisha','Mukamana','Niyonzima','Iradukunda','Bizimana','Mutesi','Habimana','Keza','Nsengimana']
const recommendedCardholders = [
  'Maya Niyera','Yusuf Mugisha','Mariam Mukamana','Emmanuel Niyonzima','Esther Iradukunda',
  'Ibrahim Bizimana','Amina Mutesi','Daniel Habimana','Fatima Keza','Samuel Nsengimana'
]
const previousCardholderFirstNames = ['Maya','Julian','Tessa','Niko','Amara','Theo','Lina','Jules','Nia','Ari']
const previousCardholderLastNames = ['Niyera','Marivo','Solari','Taviri','Elvano']

function seededCustomerName(index) {
  return firstNames[index] + ' ' + lastNames[Math.floor(index / 5)]
}

export function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + scryptSync(password, salt, 32).toString('hex')
}

export function sameSecret(a, b) {
  return typeof a === 'string' && typeof b === 'string' &&
    Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))
}

export function verifyPassword(password, stored) {
  return sameSecret(passwordHash(password, stored.split(':')[0]), stored)
}

function fixtureNumber(instrument) {
  const suffix = instrument.customer_id.slice(4)
  if (instrument.method !== 'CARD') return (instrument.method === 'MTN' ? '0780000' : '0730000') + suffix
  if (suffix === '001') return '4242424242424242'

  const prefix = instrument.label === 'Visa' ? '411111' : '555555'
  const body = prefix + suffix.padStart(9,'0')
  const sum = [...body].reduce((total,digit,index) => {
    const weighted = Number(digit) * (index % 2 === 0 ? 2 : 1)
    return total + (weighted > 9 ? weighted - 9 : weighted)
  },0)
  // Deliberately use the digit after the valid Luhn check digit.
  return body + ((11 - sum % 10) % 10)
}

export function openDatabase(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'))
  const get = (sql, ...parameters) => db.prepare(sql).get(...parameters)
  const all = (sql, ...parameters) => db.prepare(sql).all(...parameters)
  const run = (sql, ...parameters) => db.prepare(sql).run(...parameters)
  const findUserByEmail = email => get('SELECT * FROM users WHERE email=?', email) ??
    get('SELECT u.* FROM user_test_emails e JOIN users u ON u.id=e.user_id WHERE e.address=?', email)
  function ensureTestEmail(userId, name) {
    const existing = get('SELECT address FROM user_test_emails WHERE user_id=?', userId)
    if (existing) return existing.address
    const slug = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g,'').slice(0,38) || 'user'
    let suffix = 1
    while (true) {
      const address = 'mountaincreativeltd+' + slug + (suffix === 1 ? '' : suffix) + '@gmail.com'
      const assigned = findUserByEmail(address)
      if (!assigned || assigned.id === userId) {
        run('INSERT INTO user_test_emails VALUES (?,?)', userId, address)
        return address
      }
      suffix++
    }
  }
  const atomic = operation => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = operation()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  atomic(() => {
    if (get('SELECT id FROM users LIMIT 1')) return
    const password = passwordHash(DEMO_PASSWORD)
    run('INSERT INTO users VALUES (?,?,?,?,?,0)', 'admin', 'admin', 'admin@virtualbank.test', 'Sandbox Admin', password)
    merchantNames.forEach((name, i) => {
      const number = String(i + 1).padStart(3, '0')
      const merchant = 'MER-' + number
      const app = 'APP-' + number
      const created = iso(Date.now())
      run('INSERT INTO merchants(id,name) VALUES (?,?)', merchant, name)
      run('INSERT INTO users VALUES (?,?,?,?,?,0)', merchant, 'merchant', 'merchant' + number + '@virtualbank.test', name, password)
      run('INSERT INTO apps(id,merchant_id,name,consumer_key,webhook_secret,created_at) VALUES (?,?,?,?,?,?)',
        app, merchant, i === 0 ? 'Online Store' : name + ' Store', 'vb_test_' + id(), id(), created)
      run("INSERT INTO ipns VALUES (?,?,'local','POST','compat',1)", 'inbox-' + number, app)
      run('INSERT INTO branches VALUES (?,?,?)', 'branch-' + number, merchant, 'Head office')
    })

    scenarioNames.forEach((scenario, index) => {
      const number = String(index + 1).padStart(3, '0')
      const customer = 'CUS-' + number
      const email = 'customer' + number + '@virtualbank.test'
      const name = seededCustomerName(index)
      run('INSERT INTO users VALUES (?,?,?,?,?,1)', customer, 'customer', email, name, password)
      run('INSERT INTO customers VALUES (?,?,?,?)', customer, scenario, outcomes[index + 1] ?? 'COMPLETED', 'VB-ACC-' + number)
      methods.forEach(method => {
        const label = method === 'CARD' ? (index % 2 ? 'Mastercard' : 'Visa') : method === 'MTN' ? 'MTN MoMo' : 'Airtel Money'
        run('INSERT INTO instruments VALUES (?,?,?,?)', method + '-TEST-' + number, customer, method, label)
      })
    })
  })
  atomic(() => {
    run("UPDATE users SET disabled=1 WHERE role='customer' AND disabled=0")
    run("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role='customer')")
    for (const user of all('SELECT u.id,u.name FROM users u LEFT JOIN user_test_emails e ON e.user_id=u.id WHERE e.user_id IS NULL ORDER BY u.rowid')) {
      ensureTestEmail(user.id,user.name)
    }
    const statuses = Object.keys(fixtureStatuses)
    all('SELECT id FROM customers ORDER BY id').forEach(({ id: customer }, index) => {
      const recommended = recommendedFixtures['CUST' + customer.slice(4)]
      run('INSERT INTO fixture_statuses VALUES (?,?) ON CONFLICT(customer_id) DO UPDATE SET status=excluded.status WHERE status<>excluded.status',
        customer, recommended?.[2] ?? statuses[(index - Object.keys(recommendedFixtures).length + statuses.length) % statuses.length])
    })
    const instruments = all('SELECT i.id,i.customer_id,i.method,i.label,n.number FROM instruments i LEFT JOIN fixture_numbers n ON n.instrument_id=i.id')
    for (const instrument of instruments) {
      if (instrument.method === 'CARD') {
        const suffix = instrument.customer_id.slice(4)
        const index = Number(suffix) - 1
        const cardholder = recommendedCardholders[index] ?? seededCustomerName(index)
        const previousCardholder = previousCardholderFirstNames[index % previousCardholderFirstNames.length] + ' ' +
          previousCardholderLastNames[Math.floor(index / previousCardholderFirstNames.length) % previousCardholderLastNames.length]
        run('INSERT INTO virtual_card_details VALUES (?,?,?,?,?,?,?) ON CONFLICT(instrument_id) DO UPDATE' +
          ' SET cardholder=excluded.cardholder WHERE cardholder<>excluded.cardholder AND cardholder IN (?,?)',
          instrument.id,'CARD' + suffix,cardholder,'Virtual debit card','12/30',String(123 + index),'RWF',
          'Test Customer ' + String(index + 1).padStart(2,'0'),previousCardholder)
      }
      const number = fixtureNumber(instrument)
      if (instrument.number === number) continue
      if (instrument.number) run('INSERT OR IGNORE INTO fixture_number_aliases VALUES (?,?)',instrument.number,instrument.id)
      run('INSERT INTO fixture_numbers VALUES (?,?) ON CONFLICT(instrument_id) DO UPDATE SET number=excluded.number',instrument.id,number)
    }
  })
  return { db, get, all, run, atomic, findUserByEmail, ensureTestEmail }
}
