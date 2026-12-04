# Virtual Bank Sandbox API

Use the merchant API to test Card, MTN MoMo, and Airtel Money with virtual funds. **Merchant → Documentation** shows requests and responses for all 37 operations. Download the OpenAPI file at **/openapi.json** or use the Postman collection and JavaScript SDK from the portal.

| Environment | Pesapal-style API | Native API |
| --- | --- | --- |
| Local | http://127.0.0.1:4310/v3/api | http://127.0.0.1:4310/native/api |
| Public deployment | https://vbank.mountaincre8.com/v3/api | https://vbank.mountaincre8.com/native/api |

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

| Channel | Fixture | Example test number |
| --- | --- | --- |
| Visa | CUST001 | 4111 1100 0000 0014 |
| Mastercard | CUST002 | 5555 5500 0000 0029 |
| MTN MoMo | CUST002 | 0780000002 |
| Airtel Money | CUST003 | 0730000003 |

Keep phone numbers as strings to preserve the leading zero. Card numbers are 16 digits and deliberately fail the real card checksum. The application only matches its own stored test numbers.

For a server-side simulation, POST to **/native/api/Sandbox/Simulate** with the order tracking ID and a test number.

~~~json
{
  "order_tracking_id": "<order tracking ID>",
  "instrument_number": "0780000002",
  "test_status": "SUCCESS"
}
~~~

The **Banking test statuses** selector at checkout lets testers choose one of 18 statuses on each of Visa, Mastercard, MTN MoMo, and Airtel Money. **ON_HOLD** leaves a payment pending for review. **CAPTURED** records an authorization and its successful capture. **SETTLED** records a sandbox settlement, and **REFUND_PENDING** creates a separate refund request.

Choose a unique order reference of 1–50 characters containing letters, digits, dots, colons, underscores, or hyphens. Amounts use major currency units. RWF and UGX require whole units. KES, TZS, USD, and ZAR accept up to two decimal places. To assign an order to a specific fixture, put its Gmail test alias from **Admin → Customers** in **billing_address.email_address** and use that fixture’s payment number at checkout.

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
| 415 | Send a POST with **Content-Type: application/json**. |
| 504 | Verify the order status. The simulated capture may have committed. |

## Refunds, subscriptions, and settlement

- **Refunds.** Send **confirmation_code**, **amount**, **username**, and **remarks**. Approve requests in **Merchant → Refunds**. Use the **refund_id** from the native response for **GetRefundStatus**. Compatibility mode allows one refund request per payment, with full refunds only for mobile money. Native mode follows the application’s configured policy.
- **Subscriptions.** Include **account_number** and **subscription_details** with **start_date**, **end_date**, and **frequency**. Use YYYY-MM-DD or DD-MM-YYYY dates. Both modes support daily, weekly, monthly, and yearly frequency. Native mode also supports quarterly payments. Complete card checkout with consent. Advance the application’s test clock to exercise scheduled renewals.
- **Settlement.** Request a transfer from the application’s available balance to its virtual settled balance. **Reports/Reconciliation** returns ledger totals in integer minor units. Transaction and settlement requests use major units.

## Client tools

Import **/openapi.json** into a client to see operations, authentication, required fields, examples, and errors. The contract uses the running environment’s origin. In Postman, fill in **consumer_key** and **consumer_secret**, then run **RequestToken**, **RegisterIPN**, and **SubmitOrderRequest**. The downloadable JavaScript SDK refreshes its bearer token before expiry.
