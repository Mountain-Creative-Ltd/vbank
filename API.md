# Virtual Bank Sandbox API

VBank is free for developers to test card, MTN MoMo, and Airtel Money integrations with virtual funds. **Merchant → Documentation** shows requests and responses for all 37 operations. Download the OpenAPI file at **/openapi.json** or use the Postman collection and JavaScript SDK from the portal.

| Environment | VBank Compatibility API | VBank Native API |
| --- | --- | --- |
| Local | http://127.0.0.1:4310/v3/api | http://127.0.0.1:4310/native/api |
| Public deployment | https://vbank.mountaincre8.com/v3/api | https://vbank.mountaincre8.com/native/api |

Use the compatibility API for the basic order, status, and notification fields. Use the native API for expanded transaction states, signed notifications, refund IDs, and advanced sandbox operations.

## Set up a merchant application

1. [Create a merchant account](/#register) or sign in. Self-registration creates a first application with a local notification inbox.
2. Open **Merchant → Applications** and select the application you want to test. Use separate applications when you need isolated balances, credentials, notifications, or test clocks.
3. Open **API credentials**, generate credentials, and copy the consumer key, consumer secret, and webhook secret. The secrets are shown once. Store them on your backend or in a secret manager.
4. Assign the permissions your integration needs. Send the bearer token in the **Authorization** header and send POST bodies as **application/json**.

| Permission | Typical operations |
| --- | --- |
| payments | Submit or cancel orders, look up status, create invoices and payment links, manage subscriptions |
| refunds | Request and look up refunds, reverse eligible payments |
| settings | Register IPN destinations, list payment methods, inspect or retry deliveries |
| reports | View transactions, balances, settlements, and reconciliation |
| sandbox | List test customers, simulate payments, resolve pending tests, advance the test clock |

Each application has its own resources. A token cannot read another application's orders or IPN registrations. Credential rotation revokes the current token set. Browser checkout only needs the hosted URL and a sandbox instrument.

## Run a first test payment

### 1. Request a token

In **Merchant → API credentials**, select an application and generate its credentials. Make them available in **VBANK_CONSUMER_KEY** and **VBANK_CONSUMER_SECRET** before running these PowerShell examples.

~~~powershell
$vbankOrigin = 'http://127.0.0.1:4310'
$vbankApi = "$vbankOrigin/v3/api"
$vbankCredentials = @{
  consumer_key = $env:VBANK_CONSUMER_KEY
  consumer_secret = $env:VBANK_CONSUMER_SECRET
} | ConvertTo-Json
$vbankAuth = Invoke-RestMethod -Method Post -Uri "$vbankApi/Auth/RequestToken" -ContentType 'application/json' -Body $vbankCredentials
$vbankHeaders = @{ Authorization = "Bearer $($vbankAuth.token)" }
~~~

The response includes **token** and a UTC **expiryDate**. Tokens expire after five real minutes and are scoped to one application. Credential rotation or revocation invalidates that application’s issued tokens. The configurable permission groups are **payments**, **refunds**, **settings**, **reports**, and **sandbox**.

### 2. Create an order

~~~powershell
$vbankIpnBody = @{ url = 'local'; ipn_notification_type = 'POST' } | ConvertTo-Json
$vbankIpn = Invoke-RestMethod -Method Post -Uri "$vbankApi/URLSetup/RegisterIPN" -Headers $vbankHeaders -ContentType 'application/json' -Body $vbankIpnBody

$vbankReference = 'ORDER-' + [Guid]::NewGuid().ToString('N')
$vbankWriteHeaders = $vbankHeaders.Clone()
$vbankWriteHeaders['Idempotency-Key'] = $vbankReference
$vbankOrderBody = @{
  id = $vbankReference
  currency = 'RWF'
  amount = 10000
  description = 'Test order'
  callback_url = "$vbankOrigin/"
  notification_id = $vbankIpn.ipn_id
  billing_address = @{ email_address = 'buyer@example.test' }
} | ConvertTo-Json -Depth 4
$vbankOrder = Invoke-RestMethod -Method Post -Uri "$vbankApi/Transactions/SubmitOrderRequest" -Headers $vbankWriteHeaders -ContentType 'application/json' -Body $vbankOrderBody
$vbankOrder.redirect_url
~~~

Save **order_tracking_id** and **merchant_reference**. Open **redirect_url**, select a payment method, and enter a number from **Merchant → Documentation → Test customers**. A merchant bearer token with the **sandbox** permission can also list the reusable fixtures with **GET /native/api/Sandbox/GetTestCustomers**. Customer names and bank account details are restricted to the Admin directory.

An ordinary checkout expires after 30 minutes on the application's test clock. An invoice can supply a future due date. After a payment attempt, verify the existing order before retrying. Resolve pending cases against the original tracking ID or create a new order with a fresh reference when a failed attempt needs another checkout.

| Channel | Fixture | Example test number |
| --- | --- | --- |
| Visa | CUST001 | 4242 4242 4242 4242 |
| Mastercard | CUST002 | 5555 5500 0000 0029 |
| MTN MoMo | CUST002 | 0780000002 |
| Airtel Money | CUST003 | 0730000003 |

Keep phone numbers as strings to preserve the leading zero. The sandbox accepts only its stored test numbers. Hosted checkout uses the test number alone.

For a server-side simulation, POST to **/native/api/Sandbox/Simulate** with the order tracking ID and a test number.

~~~json
{
  "order_tracking_id": "<order tracking ID>",
  "instrument_number": "0780000002",
  "test_status": "SUCCESS"
}
~~~

The **Banking test statuses** selector at checkout lets testers choose one of 18 statuses on each of Visa, Mastercard, MTN MoMo, and Airtel Money. **ON_HOLD** leaves a payment pending for review. **CAPTURED** records an authorization and its successful capture. **SETTLED** records a sandbox settlement, and **REFUND_PENDING** creates a separate refund request.

Choose a unique order reference of 1–50 characters containing letters, digits, dots, colons, underscores, or hyphens. To assign an order to a specific fixture, put its Gmail test alias from **Admin → Customers** in **billing_address.email_address** and use that fixture’s payment number at checkout.

### 3. Verify the result

~~~powershell
$vbankTracking = [uri]::EscapeDataString($vbankOrder.order_tracking_id)
Invoke-RestMethod -Uri "$vbankApi/Transactions/GetTransactionStatus?orderTrackingId=$vbankTracking" -Headers $vbankHeaders
~~~

After a callback, an IPN, or an ambiguous payment response, verify the order’s reference, amount, currency, and capture state before fulfilling it.

| Compatibility code | Status | Meaning |
| --- | --- | --- |
| 0 | Invalid | No verified capture, including unpaid and pending orders |
| 1 | Completed | Captured payment, including a partially refunded payment |
| 2 | Failed | Failed or rejected attempt, cancelled order, or expiry |
| 3 | Reversed | Reversal, full refund, or chargeback |

The native response adds **order_status**, **payment_state**, and **state** to distinguish pending payments, disputes, and refunds.

## Automatic currency detection

One merchant application accepts **USD, EUR, GBP, RWF, KES, UGX, TZS, and ZAR**. Orders, invoices, payment links, and QR payments determine currency when they are created. The resolved currency is returned by the API and shown at checkout.

| How you supply the amount | Example | Result |
| --- | --- | --- |
| Explicit ISO currency | **currency** is **USD**, **amount** is **12.50** | USD 12.50 |
| ISO code in the amount | **amount** is **EUR 25.50** or **25.50 EUR** | EUR 25.50 |
| Supported currency symbol | **amount** is **£12.50** | GBP 12.50 |
| Billing country | **amount** is **25.50** and **billing_address.country_code** is **FR** | EUR 25.50 |
| No currency hint | **amount** is **10000** | RWF 10000 |

Omit **currency** or use **AUTO** to enable detection. The amount's currency marker takes priority over the billing country. If a marker conflicts with an explicit currency, the API returns HTTP 400. Set **country_code** at the top level for payment links, QR codes, and invoices. Supported symbols are **$** for USD, **€** for EUR, and **£** for GBP. If a supplied billing country has no configured mapping, provide an explicit currency.

Amounts use major currency units. RWF and UGX require whole units. The other six accept up to two decimal places. The checkout, refunds, and renewals use the stored currency. Each currency has its own balance. The sandbox performs no exchange-rate conversion. Settlement requests still identify the balance to settle using **currency**.

## Test card details

Use this Visa card to test a successful debit payment. The cardholder name is fictional. Signed-in users can open **All test cards** on this page for the full catalog of 50 sandbox cards.

| Card field | Sandbox value |
| --- | --- |
| Customer ID | CUST001 |
| Card ID | CARD001 |
| Cardholder | Maya Niyera |
| Card type | Virtual debit card |
| Network | Visa |
| Test card number | 4242 4242 4242 4242 |
| Expiry | 12/30 |
| CVV (test only) | 123 |
| Currency | RWF |

For **Sandbox/Simulate**, pass the test card number as **instrument_number**. The simulation endpoint and hosted checkout do not require the cardholder name, expiry, or CVV.

## Test-customer catalog and scenarios

The signed-in catalog on this page lists all 50 fixture IDs, profiles, test purposes, default statuses, card networks, card numbers, MTN numbers, and Airtel numbers. Search by ID, status, network, or number and click a number to copy it.

Sign in as a merchant or administrator, then choose **Download Excel** under **API documentation → Test customers**. The workbook contains the full sandbox list with cardholder names, default statuses, virtual card details, and MTN and Airtel test numbers.

**Card currency** shows the fixture’s denomination. Payments can use **RWF, KES, UGX, TZS, USD, ZAR, EUR, and GBP** through the same merchant application.

| Fixture | Cardholder | Profile | Testing purpose | Default status | Card network | Card number | Card currency | MTN number | Airtel number |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **CUST001** | Maya Niyera | Active customer | Successful card payments | **SUCCESS** | Visa | **4242 4242 4242 4242** | RWF | **0780000001** | **0730000001** |

~~~powershell
Invoke-RestMethod -Uri "$vbankOrigin/native/api/Sandbox/GetTestCustomers" -Headers $vbankHeaders
Invoke-RestMethod -Uri "$vbankOrigin/native/api/Sandbox/GetScenarios" -Headers $vbankHeaders
~~~

| Fixture | Fictional cardholder | Recommended use |
| --- | --- | --- |
| CUST001 | Maya Niyera | Successful card payments |
| CUST002 | Yusuf Mugisha | Successful Mastercard-style card or MTN MoMo payment |
| CUST003 | Mariam Mukamana | Successful Airtel Money payment |
| CUST004 | Emmanuel Niyonzima | Failed or declined payments with insufficient balance |
| CUST005 | Esther Iradukunda | Pending, processing, and expiry scenarios |
| CUST006 | Ibrahim Bizimana | On-hold and declined scenarios |
| CUST007 | Amina Mutesi | Full and partial refund scenarios |
| CUST008 | Daniel Habimana | Cancellation and reversal scenarios |
| CUST009 | Fatima Keza | Dispute and chargeback scenarios |
| CUST010 | Samuel Nsengimana | Authorization, capture, and settlement scenarios |

Use **test_status** in **Sandbox/Simulate** to select a banking case. Omit it to use the application or fixture default. The **scenario** field selects a low-level simulation outcome such as **API_TIMEOUT**. Specify one selector. **Admin → Payment test plan** lists 72 combinations across Visa, Mastercard, MTN MoMo, and Airtel Money.

| Test status | What to verify |
| --- | --- |
| INITIATED | Order remains open without a processed payment. |
| PENDING | Order waits for a later result. |
| PROCESSING | Payment attempt remains in progress. |
| AUTHORIZED | Authorization is recorded. Resolve to **COMPLETED** to capture. |
| SUCCESS | Payment is captured and the native state is **COMPLETED**. |
| FAILED | Payment attempt returns **FAILED**. |
| DECLINED | Native payment state is **REJECTED**. |
| CANCELLED | Order is closed without capture. |
| EXPIRED | Checkout expires. |
| REVERSED | The captured funds return to the test instrument. |
| REFUNDED | A full refund is recorded after capture. |
| PARTIALLY_REFUNDED | Part of the captured payment is refunded. |
| ON_HOLD | The native state remains **PENDING**, with a hold reason. |
| CAPTURED | Authorization and successful capture are both recorded. |
| SETTLED | Capture completes and the sandbox records a settlement. |
| REFUND_PENDING | Capture completes and a separate refund awaits approval. |
| DISPUTED | The captured payment is marked **DISPUTED**. |
| CHARGEBACK | Funds are returned through a simulated chargeback. |

To complete a pending test, POST its **order_tracking_id** and **scenario** set to **COMPLETED**, **FAILED**, or **REJECTED** to **/native/api/Sandbox/ResolvePending**. Use **Sandbox/AdvanceTime** with **hours** from 1 to 8,784 to test expiration, notification retries, or recurring billing. **Sandbox/Reset** requires **confirm** set to **RESET** and clears test activity for the selected application. Use a dedicated application for reset tests.

## Callbacks and IPN

Checkout returns **OrderTrackingId**, **OrderMerchantReference**, and **OrderNotificationType=CALLBACKURL** to the callback URL. An optional **cancellation_url** receives cancellations. Use an HTTPS return URL or the local sandbox origin.

Register IPN separately using GET or POST. **local** records delivery in the sandbox inbox. Configure the receiver’s origin in **VBANK_WEBHOOK_ORIGINS** to enable outbound HTTPS delivery. Deliveries can be delayed, duplicated, replayed, or received out of order.

~~~json
{
  "OrderNotificationType": "IPNCHANGE",
  "OrderTrackingId": "024528d8-ac4f-4228-9ad7-a50b7c38ef7e",
  "OrderMerchantReference": "ORDER-10001"
}
~~~

A recurring IPN sets **OrderNotificationType** to **RECURRING** and uses the subscription account number in **OrderMerchantReference**. Acknowledge compatibility deliveries with HTTP 200 and a JSON body containing **status: 200**.

Register via **/native/api/URLSetup/RegisterIPN** for signed native notifications. Verify **x-vbank-signature** using the application webhook secret. The value is **sha256=** followed by the hexadecimal HMAC-SHA256 of the Unix timestamp from **x-vbank-timestamp**, a period, and the raw POST body. For GET, the signed payload is the URLSearchParams serialization of these event fields in order:

~~~text
event_id, order_tracking_id, merchant_reference, order_status, payment_status, event, account_reference
~~~

Omit absent **account_reference**, include an empty value for missing **payment_status**, and exclude pre-existing query parameters. Compare signatures in constant time, reject old timestamps, and deduplicate by the stable **event_id**. Native notifications accept a successful HTTP acknowledgement.

This Node.js verifier accepts the exact raw POST body before JSON parsing, or the receiver's query parameters for a GET delivery.

~~~javascript
import { createHmac, timingSafeEqual } from 'node:crypto'

const eventFields = [
  'event_id', 'order_tracking_id', 'merchant_reference', 'order_status',
  'payment_status', 'event', 'account_reference'
]

export function verifyVirtualBankIpn({ method, rawBody, query, headers, secret }) {
  const timestamp = headers['x-vbank-timestamp']
  const signature = headers['x-vbank-signature']
  if (typeof timestamp !== 'string' || !/^\d+$/.test(timestamp) ||
      typeof signature !== 'string' || !/^sha256=[0-9a-f]{64}$/.test(signature) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false

  const canonical = new URLSearchParams()
  if (method === 'GET') {
    for (const key of eventFields) {
      if (key !== 'account_reference' || query.has(key)) canonical.set(key, query.get(key) ?? '')
    }
  }
  const payload = method === 'GET' ? canonical.toString() : rawBody
  const expected = createHmac('sha256', secret).update(timestamp + '.').update(payload).digest()
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'))
}
~~~

**IPN/GetDeliveryLogs** shows delivery attempts and response codes. **IPN/Retry** queues an existing event for replay. Confirm that replay and duplicate notifications do not trigger duplicate fulfillment.

## Retries and errors

Use **Idempotency-Key** of up to 120 characters on protected writes. The same key and request replay the original response. Reusing the key with a changed request returns HTTP 409. Token requests and sandbox resets do not use this header. On an ambiguous payment timeout, check the order status before deciding whether to retry.

~~~json
{
  "error": {
    "type": "request_error",
    "code": "invalid_token",
    "message": "Bearer token is invalid or expired."
  },
  "status": "401"
}
~~~

| HTTP status | Action |
| --- | --- |
| 400 | Correct a missing or invalid field. |
| 401 | Check credentials or request a fresh token. |
| 403 | Check the application permission. |
| 404 | Check the identifier and application ownership. |
| 409 | Check order state, reference, or idempotency key. |
| 413 | Keep the JSON request body within 64 KiB. |
| 415 | Send a POST with **Content-Type: application/json**. |
| 504 | Verify the order status. The simulated capture may have committed. |

## Refunds, subscriptions, and settlement

- **Refunds.** Send **confirmation_code**, **amount**, **username**, and **remarks**. Approve requests in **Merchant → Refunds**. Use the **refund_id** from the native response for **GetRefundStatus**. Compatibility mode allows one refund request per payment, with full refunds only for mobile money. Native mode follows the application’s configured policy.
- **Subscriptions.** Include **account_number** and **subscription_details** with **start_date**, **end_date**, and **frequency**. Use YYYY-MM-DD or DD-MM-YYYY dates. Both modes support daily, weekly, monthly, and yearly frequency. Native mode also supports quarterly payments. Complete card checkout with consent. Advance the application’s test clock to exercise scheduled renewals.
- **Settlement.** Request a transfer from the application’s available balance to its virtual settled balance. **Reports/Reconciliation** returns ledger totals in integer minor units. Transaction and settlement requests use major units.

## Client tools

Import **/openapi.json** into a client to see operations, authentication, required fields, examples, and errors. The contract uses the running environment’s origin. In Postman, fill in **consumer_key** and **consumer_secret**, then run **RequestToken**, **RegisterIPN**, and **SubmitOrderRequest**. The downloadable JavaScript SDK refreshes its bearer token before expiry.

## Integration checklist

- Submit an order with a new merchant reference and save the order tracking ID.
- Test a successful payment on each channel and an intentional failure on at least one channel.
- Verify status and amount from your server before fulfilling an order. Use the order tracking ID as your fulfillment deduplication key.
- Retry the same request with its original idempotency key and payload. Confirm a changed payload produces HTTP 409.
- Test expired credentials and renew the token. Verify that a token with a missing permission returns HTTP 403.
- Replay a notification and verify that it does not duplicate fulfillment. For signed native IPN, test an invalid signature and an old timestamp.
- Verify a refund or reversal in reconciliation. For subscriptions, advance the test clock and check the resulting renewal and IPN.
