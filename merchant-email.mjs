import { randomUUID } from 'node:crypto'
import nodemailer from 'nodemailer'
import { merchantEmailTemplate } from './merchant-email-templates.mjs'

const addressPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i
const testDomain = /(?:\.(?:test|example|invalid|localhost)|[@.]example\.(?:com|org|net))$/i
const retryDelay = [30_000, 120_000, 600_000]

export function smtpTransport(env = process.env) {
  const { SMTP_HOST:host, SMTP_USER:user, SMTP_PASSWORD:password, SMTP_FROM:from } = env
  if (!host && !user && !password && !from && !env.SMTP_PORT && !env.SMTP_SECURE) return null
  const secureSetting = env.SMTP_SECURE ?? 'false'
  const secure = secureSetting === 'true'
  const port = Number(env.SMTP_PORT ?? (secure ? 465 : 587))
  if (!host || !user || !password?.trim() || !addressPattern.test(from ?? '') ||
    !['true','false'].includes(secureSetting) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Set SMTP_HOST, SMTP_USER, SMTP_PASSWORD and SMTP_FROM, and check SMTP_PORT and SMTP_SECURE.')
  }
  const transport = nodemailer.createTransport({ host, port, secure, requireTLS:!secure,
    auth:{ user,pass:host.toLowerCase() === 'smtp.gmail.com' ? password.replace(/\s/g,'') : password },
    connectionTimeout:10_000, greetingTimeout:10_000, socketTimeout:15_000,
    disableFileAccess:true, disableUrlAccess:true
  },{ from:{ name:'VBank Sandbox',address:from } })
  return transport
}

export function merchantEmail(store, origin, transport) {
  const { get, run } = store
  let running = false
  let stopped = false

  function enqueue(auditId, app, actor, event, reference, date, details) {
    if (!transport) return
    const merchantId = app?.merchant_id ?? (event === 'FEES_UPDATED' ? reference :
      get('SELECT COALESCE(t.merchant_id,m.id) id FROM users u LEFT JOIN merchants m ON m.id=u.id' +
        ' LEFT JOIN team t ON t.user_id=u.id WHERE u.id=?',actor)?.id)
    if (!merchantId) return
    const owner = get('SELECT u.email,m.name FROM merchants m JOIN users u ON u.id=m.id WHERE m.id=? AND u.disabled=0',merchantId)
    if (!owner || !addressPattern.test(owner.email) || testDomain.test(owner.email)) return
    const message = merchantEmailTemplate(event, { merchant:owner.name,application:app?.name,reference,date,origin,details })
    if (!message) return
    run("INSERT INTO merchant_email_outbox(id,audit_id,recipient,subject,text_body,html_body,state,next_at) VALUES (?,?,?,?,?,?,'QUEUED',?)",
      randomUUID(),auditId,owner.email,message.subject,message.text,message.html,Date.now())
  }

  async function tick() {
    if (!transport || running || stopped) return
    running = true
    try {
      // A lease also lets another VBank process recover an interrupted SMTP attempt.
      const entry = get("SELECT * FROM merchant_email_outbox WHERE state IN ('QUEUED','RETRY','SENDING') AND next_at<=? ORDER BY next_at,audit_id LIMIT 1",Date.now())
      if (!entry) return
      const lease = Date.now() + 120_000
      if (!run("UPDATE merchant_email_outbox SET state='SENDING',next_at=? WHERE id=? AND state=? AND next_at=?",
        lease,entry.id,entry.state,entry.next_at).changes) return
      let errorCode = null
      try {
        await transport.sendMail({ to:{ address:entry.recipient,name:'' },subject:entry.subject,text:entry.text_body,html:entry.html_body,
          messageId:`<${entry.id}@${new URL(origin).hostname}>` })
      } catch (error) {
        errorCode = /^[A-Z0-9_]{1,24}$/.test(error.code ?? '') ? error.code : 'SMTP_ERROR'
      }
      if (stopped) return
      const stamp = Date.now()
      const delay = retryDelay[entry.attempts]
      const state = errorCode === null ? 'SENT' : delay === undefined ? 'FAILED' : 'RETRY'
      run("UPDATE merchant_email_outbox SET state=?,attempts=attempts+1,next_at=?,sent_at=?,error_code=? WHERE id=? AND state='SENDING' AND next_at=?",
        state,stamp + (delay ?? 0),state === 'SENT' ? stamp : null,errorCode,entry.id,lease)
    } finally {
      running = false
    }
  }

  function stop() { stopped = true }
  return { enqueue,tick,stop }
}
