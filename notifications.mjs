import { createHmac } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { isIP } from 'node:net'
import { iso } from './db.mjs'

function publicIPv4(address) {
  const [a,b,c] = address.split('.').map(Number)
  return isIP(address) === 4 && a > 0 && a < 224 && !(
    a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113))
}

async function deliver(url, method, headers, body, origins) {
  if (!origins.has(url.origin) || url.protocol !== 'https:' || url.username || url.password ||
    isIP(url.hostname) || url.hostname.startsWith('[')) throw new Error('Destination is unavailable or blocked.')
  const addresses = await Promise.race([
    lookup(url.hostname, { family: 4, all: true }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('DNS lookup timed out.')), 3000).unref())
  ])
  if (!addresses.length || !addresses.every(item => publicIPv4(item.address))) throw new Error('Destination is unavailable or blocked.')
  const address = addresses[0]
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method, headers, agent: false, family: 4,
      lookup: (_name, options, callback) => options.all ? callback(null, [address]) : callback(null, address.address, 4),
      signal: AbortSignal.timeout(5000)
    }, response => {
      let contents = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        contents += chunk
        if (contents.length > 8192) req.destroy(new Error('IPN acknowledgement exceeded 8 KiB.'))
      })
      response.on('error', reject)
      response.on('end', () => resolve({ status: response.statusCode, contents }))
    })
    req.on('error', reject)
    req.end(method === 'POST' ? body : undefined)
  })
}

export function notifications(store, config) {
  const { get, all, run, atomic } = store
  let running = false

  function retry(app, id) {
    const entry = get('SELECT * FROM notifications WHERE app_id=? AND id=?', app.id, id ?? '')
    if (!entry || entry.state === 'SENDING') return null
    run("UPDATE notifications SET state='QUEUED',rule='NORMAL',next_at=? WHERE id=?", iso(Date.now() + app.clock_offset), entry.id)
    return entry.id
  }

  function logs(appId = null) {
    const entries = all('SELECT n.*,i.url,i.method,i.mode FROM notifications n JOIN ipns i ON i.id=n.ipn_id' +
      ' WHERE (? IS NULL OR n.app_id=?) ORDER BY n.created_at DESC,n.rowid DESC LIMIT 150', appId, appId)
    return entries.map(entry => ({ ...entry, snapshot: JSON.parse(entry.snapshot), history: all(
      'SELECT result,http_status,detail,created_at FROM attempts WHERE notification_id=? ORDER BY id DESC', entry.id) }))
  }

  async function tick() {
    if (running) return
    running = true
    try {
      const due = all("SELECT n.*,i.method,i.mode,i.url,i.active,a.webhook_secret,a.clock_offset FROM notifications n" +
        " JOIN ipns i ON i.id=n.ipn_id JOIN apps a ON a.id=n.app_id WHERE a.state='ACTIVE' AND " +
        "((n.state IN ('QUEUED','RETRY') AND n.next_at<=strftime('%Y-%m-%dT%H:%M:%fZ',(?+a.clock_offset)/1000.0,'unixepoch'))" +
        " OR (n.state='SENDING' AND n.next_at<=?)) ORDER BY n.next_at,n.rowid LIMIT 32", Date.now(), iso(Date.now()))
      await Promise.all(due.map(async entry => {
        const leased = run("UPDATE notifications SET state='SENDING',next_at=? WHERE id=? AND state=? AND next_at=?",
          iso(Date.now() + 30_000), entry.id, entry.state, entry.next_at).changes
        if (!leased) return
        const payload = JSON.parse(entry.snapshot)
        const compat = entry.mode === 'compat'
        const message = compat ? { OrderNotificationType: payload.account_reference ? 'RECURRING' : 'IPNCHANGE',
          OrderTrackingId: payload.order_tracking_id, OrderMerchantReference: payload.account_reference || payload.merchant_reference } :
          { event_id: payload.event_id || entry.id, ...payload }
        const body = JSON.stringify(message)
        const query = new URLSearchParams(Object.entries(message).map(([key,value]) => [key,value ?? '']))
        const signed = entry.method === 'GET' ? query.toString() : body
        const time = String(Math.floor(Date.now() / 1000))
        const signature = createHmac('sha256', entry.webhook_secret).update(time + '.' + signed).digest('hex')
        const headers = { 'content-type': 'application/json', accept: 'application/json' }
        if (!compat) {
          headers['x-vbank-timestamp'] = time
          headers['x-vbank-signature'] = 'sha256=' + (entry.rule === 'INVALID_SIGNATURE' ? 'invalid' : signature)
        }
        let success = false
        let status = null
        let detail = ''
        try {
          if (!entry.active) throw new Error('IPN registration is inactive.')
          if (entry.rule === 'FAIL' || (entry.rule === 'RETRY' && entry.attempts === 0)) throw new Error('Simulated merchant delivery failure.')
          if (entry.url === 'local') {
            status = entry.rule === 'INVALID_SIGNATURE' && !compat ? 401 : 200
            success = status === 200
            detail = success ? 'Sandbox inbox acknowledged the event.' : 'Sandbox inbox rejected the simulated signature.'
          } else {
            const url = new URL(entry.url)
            if (entry.method === 'GET') for (const [key,value] of query) url.searchParams.set(key,value)
            const response = await deliver(url, entry.method, headers, body, config.webhookOrigins)
            status = response.status
            success = status >= 200 && status < 300
            if (success && compat) {
              let acknowledgement
              try { acknowledgement = JSON.parse(response.contents) } catch { acknowledgement = null }
              success = String(acknowledgement?.status) === '200'
            }
            detail = success ? 'Merchant acknowledged the event.' : 'Merchant did not acknowledge the event.'
          }
        } catch (error) {
          detail = error.message
        }

        atomic(() => {
          if (!get("SELECT id FROM notifications WHERE id=? AND state='SENDING'", entry.id)) return
          const count = entry.attempts + 1
          const state = success ? 'DELIVERED' : count % 4 === 0 ? 'FAILED' : 'RETRY'
          const stamp = Date.now() + entry.clock_offset
          run('INSERT INTO attempts(notification_id,result,http_status,detail,created_at) VALUES (?,?,?,?,?)',
            entry.id, state, status, detail.slice(0, 300), iso(stamp))
          run('UPDATE notifications SET state=?,attempts=?,next_at=? WHERE id=?', state, count,
            iso(stamp + (success ? 0 : [10_000,30_000,120_000,300_000][(count - 1) % 4])), entry.id)
        })
      }))
    } finally {
      running = false
    }
  }
  return { logs, retry, tick }
}
