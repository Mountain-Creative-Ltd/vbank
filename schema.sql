CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('admin','merchant','customer')),
  email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pass_hash TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS user_test_emails (
  user_id TEXT PRIMARY KEY REFERENCES users(id), address TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS merchants (
  id TEXT PRIMARY KEY REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED,
  name TEXT NOT NULL, fee_bps INTEGER NOT NULL DEFAULT 150, payment_limit INTEGER NOT NULL DEFAULT 100000000
);
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY REFERENCES users(id), scenario TEXT NOT NULL, outcome TEXT NOT NULL, bank_account TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS instruments (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id), method TEXT NOT NULL, label TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fixture_statuses (
  customer_id TEXT PRIMARY KEY REFERENCES customers(id), status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fixture_numbers (
  instrument_id TEXT PRIMARY KEY REFERENCES instruments(id), number TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS virtual_card_details (
  instrument_id TEXT PRIMARY KEY REFERENCES instruments(id),
  card_id TEXT NOT NULL UNIQUE,
  cardholder TEXT NOT NULL,
  card_type TEXT NOT NULL,
  expiry TEXT NOT NULL,
  cvv TEXT NOT NULL,
  currency TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fixture_number_aliases (
  number TEXT PRIMARY KEY, instrument_id TEXT NOT NULL REFERENCES instruments(id)
);
CREATE TABLE IF NOT EXISTS branches (id TEXT PRIMARY KEY, merchant_id TEXT NOT NULL REFERENCES merchants(id), name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS team (
  user_id TEXT PRIMARY KEY REFERENCES users(id), merchant_id TEXT NOT NULL REFERENCES merchants(id),
  permission TEXT NOT NULL CHECK(permission IN ('operator','viewer'))
);
CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY, merchant_id TEXT NOT NULL REFERENCES merchants(id), name TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'ACTIVE', consumer_key TEXT UNIQUE NOT NULL, secret_hash TEXT,
  webhook_secret TEXT NOT NULL, methods TEXT NOT NULL DEFAULT 'CARD,MTN,AIRTEL',
  permissions TEXT NOT NULL DEFAULT 'payments,refunds,settings,reports,sandbox',
  scenario TEXT NOT NULL DEFAULT 'DEFAULT', notification_rule TEXT NOT NULL DEFAULT 'NORMAL',
  callback_url TEXT, logo_url TEXT, brand_color TEXT NOT NULL DEFAULT '#6b42e5',
  checkout_name TEXT, clock_offset INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tokens (token_hash TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id), expiry INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS refund_policies (
  app_id TEXT PRIMARY KEY REFERENCES apps(id),
  mobile_partial INTEGER NOT NULL DEFAULT 1 CHECK(mobile_partial IN (0,1)),
  multiple_refunds INTEGER NOT NULL DEFAULT 1 CHECK(multiple_refunds IN (0,1))
);
CREATE TABLE IF NOT EXISTS ipns (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id), url TEXT NOT NULL,
  method TEXT NOT NULL CHECK(method IN ('GET','POST')), mode TEXT NOT NULL CHECK(mode IN ('compat','native')),
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id), reference TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>0), currency TEXT NOT NULL, description TEXT NOT NULL,
  ipn_id TEXT REFERENCES ipns(id), callback_url TEXT, cancellation_url TEXT,
  redirect_mode TEXT NOT NULL DEFAULT 'TOP_WINDOW', branch TEXT, billing TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL, source TEXT NOT NULL, customer_hint TEXT REFERENCES customers(id),
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, UNIQUE(app_id,reference)
);
CREATE TABLE IF NOT EXISTS payments (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  instrument_id TEXT NOT NULL REFERENCES instruments(id), status TEXT NOT NULL,
  confirmation TEXT UNIQUE, fee INTEGER NOT NULL DEFAULT 0, reason TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK(amount>0), state TEXT NOT NULL, mode TEXT NOT NULL,
  username TEXT NOT NULL, remarks TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS disputes (
  id TEXT PRIMARY KEY, order_id TEXT UNIQUE NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  state TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY, order_id TEXT UNIQUE NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  account_number TEXT NOT NULL, frequency TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT NOT NULL,
  next_at TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'AWAITING_CONSENT',
  instrument_id TEXT REFERENCES instruments(id), consented_at TEXT, last_order_id TEXT,
  retry_at TEXT, period_at TEXT, attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS links (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id), title TEXT NOT NULL, amount INTEGER NOT NULL,
  currency TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, kind TEXT NOT NULL DEFAULT 'LINK', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS renewal_orders (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id), order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  recipient TEXT NOT NULL, due_at TEXT, UNIQUE(order_id)
);
CREATE TABLE IF NOT EXISTS settlements (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id), amount INTEGER NOT NULL,
  currency TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS journal (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id), currency TEXT NOT NULL,
  kind TEXT NOT NULL, reference TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY, journal_id TEXT NOT NULL REFERENCES journal(id) ON DELETE CASCADE,
  account TEXT NOT NULL, amount INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id), order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  ipn_id TEXT NOT NULL REFERENCES ipns(id), event TEXT NOT NULL, snapshot TEXT NOT NULL, rule TEXT NOT NULL,
  state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY, notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  result TEXT NOT NULL, http_status INTEGER, detail TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_logs (
  id INTEGER PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id), method TEXT NOT NULL, path TEXT NOT NULL,
  result INTEGER NOT NULL, duration_ms INTEGER NOT NULL, summary TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_log_details (
  log_id INTEGER PRIMARY KEY REFERENCES api_logs(id) ON DELETE CASCADE,
  request_preview TEXT NOT NULL, response_preview TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, app_id TEXT REFERENCES apps(id), actor TEXT NOT NULL,
  event TEXT NOT NULL, reference TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS merchant_email_outbox (
  id TEXT PRIMARY KEY, audit_id INTEGER NOT NULL UNIQUE REFERENCES audit(id), recipient TEXT NOT NULL,
  subject TEXT NOT NULL, text_body TEXT NOT NULL, html_body TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('QUEUED','SENDING','RETRY','SENT','FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, sent_at INTEGER, error_code TEXT
);
CREATE INDEX IF NOT EXISTS merchant_email_due ON merchant_email_outbox(state,next_at);
CREATE TABLE IF NOT EXISTS idempotency (
  app_id TEXT NOT NULL REFERENCES apps(id), route TEXT NOT NULL, key TEXT NOT NULL,
  request_hash TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(app_id,route,key)
);
CREATE INDEX IF NOT EXISTS ledger_account ON ledger(account,journal_id);
CREATE INDEX IF NOT EXISTS orders_app_date ON orders(app_id,created_at);
CREATE INDEX IF NOT EXISTS instruments_owner ON instruments(customer_id,method);
CREATE INDEX IF NOT EXISTS notifications_due ON notifications(state,next_at);
CREATE INDEX IF NOT EXISTS journal_app ON journal(app_id,currency);
CREATE INDEX IF NOT EXISTS refunds_order ON refunds(order_id);
