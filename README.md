# Virtual Bank Sandbox

Virtual Bank is a payment gateway simulator with a Next.js App Router frontend and a Node.js gateway. SQLite stores accounts, applications, transactions, the double-entry ledger, and background jobs. The sandbox supports virtual Visa and Mastercard cards, MTN MoMo, and Airtel Money.

## Run locally

Use Node.js 22.13 or later. From PowerShell:

~~~powershell
Set-Location -LiteralPath 'D:\DEV MC\VBank\vbank-app'
npm install
npm run build
npm start
~~~

Use **npm run dev** for local development with Next.js Fast Refresh. Restart the dev process after editing the Node.js gateway modules.

Open [Virtual Bank](http://127.0.0.1:4310/) and choose **Create a merchant account** or sign in with your own account. The first launch creates *data/vbank.sqlite* with 50 customer fixtures and 150 sandbox payment numbers. To test hosted checkout, use an order link and a sandbox payment number.

Open **Admin → Customers** to see all 50 profiles, including CUST001–CUST010, with their default status, testing purpose, virtual card, MTN number, and Airtel number. Open **Admin → Payment test plan** for the 72 cases covering 18 statuses on each of Visa, Mastercard, MTN MoMo, and Airtel Money.

Every sandbox user has a unique **Test email** under **mountaincreativeltd@gmail.com**, such as **mountaincreativeltd+alineuwase@gmail.com**. Admin can copy fixture aliases from **Customers** and merchant aliases from **Merchants**. Merchant team owners can view team aliases, and signed-in users can copy their own from the account menu. Admins, merchants, and teammates can sign in with either their original address or their test alias. Use a customer fixture’s alias as the billing email to associate a test order with that fixture.

Anyone can register a merchant from the sign-in page with a business name, email, and password. Registration opens the merchant dashboard with a first application and a local IPN inbox. Use **API credentials** to generate a key and secret for that application. Administrators can also provision accounts from **Admin → Merchants**.

## Verify a payment

1. Open the Merchant portal and choose **Create test payment**. For a first payment, use 10,000 RWF.
2. Open **Merchant → Documentation → Test customers** and copy CUST002’s MTN number, **0780000002**. Open the hosted checkout and enter it under **MTN MoMo**. The catalog also includes 16-digit Visa-style and Mastercard-style numbers and **073** Airtel numbers.
3. In **Transactions**, open the completed payment to see its confirmation and receipt. In **IPN logs**, open the matching event to inspect delivery attempts.
4. To test a refund, request it from the transaction. Approve it in **Refunds** and check the returned amount and ledger report.

## Merchant integration

- Use **API credentials** to generate a consumer key and secret, then obtain a five-minute bearer token with **POST /v3/api/Auth/RequestToken**. Credential rotation revokes existing tokens.
- Use **IPN settings** or **RegisterIPN** to create a GET or POST registration. Use **local** as the destination for the local inbox. Submit its ID, your unique reference, a callback URL, and billing email or phone with **SubmitOrderRequest**.
- After checkout or an IPN, call **GetTransactionStatus** with **orderTrackingId**. In compatibility mode, only status codes 0, 1, 2, and 3 are returned. Read the native response for separate order and payment states. The sandbox uses HTTP validation status codes for rejected requests.
- Add an **Idempotency-Key** header to merchant write requests. Matching retries replay the original response. Changing the request under the same key returns a conflict.
- Use **API documentation** on the home page or open **/docs** for the full [developer guide](API.md), a searchable reference for all 37 operations, Postman, and the JavaScript SDK. Sign in to search and copy numbers from all 50 testing customers on the documentation page. The OpenAPI contract is served at **/openapi.json**. Use **/v3/api/** for compatibility contracts and **/native/api/** for extended responses and refund behavior. Native extensions also accept the **/v3/api/** prefix.
- Enable subscription orders with **account_number** and **subscription_details**. Pay with a test card and give consent at checkout. **Simulation rules** provides an application-specific clock for renewals, retries, and expiry.

### Notifications

The local inbox records GET and POST delivery simulations in SQLite. To allow real HTTPS delivery to a test receiver, set **VBANK_WEBHOOK_ORIGINS** to a comma-separated list of HTTPS origins and restart. The delivery worker checks and pins a public IPv4 address and rejects redirects and private destinations. Compatibility notifications require a JSON acknowledgement with **status** set to **200**. Native notifications accept a successful HTTP response.

Native notifications include **x-vbank-timestamp** and **x-vbank-signature**. Compute the signature as HMAC-SHA256 over the timestamp, a period, and the request body for POST. For GET, use the event fields encoded as URLSearchParams in this order:

~~~text
event_id, order_tracking_id, merchant_reference, order_status, payment_status, event, account_reference
~~~

Omit **account_reference** when absent and encode a missing **payment_status** as the empty string. Sign only the event fields. The signature header prefixes the hexadecimal value with **sha256=**. Use the webhook secret displayed during credential generation. The native **event_id** is stable across retries and duplicate notifications.

### Merchant action emails

VBank sends HTML and plain-text emails to the merchant account’s registered email address. The account owner receives notifications for their application, including actions by team members, administrators, API clients and hosted checkout. Routine reads, API token requests and repeated idempotent requests do not generate new messages. Seeded `.test` and other reserved addresses are skipped.

| Area | Email templates |
| --- | --- |
| Account and team | Welcome, administrator provisioning, sign-in and sign-out, password and profile changes, team access and new branches |
| Application and API | Application lifecycle, credential rotation and revocation, permissions, fees and limits, payment methods, checkout and refund settings |
| Payments | New orders, cancellations and expirations, payment outcomes, reversals, invoices, payment links and QR codes |
| Funds and subscriptions | Refund requests and decisions, disputes and chargebacks, settlements, subscription lifecycle and recurring payment outcomes |
| Sandbox and IPN | Simulation settings, clock changes and resets, IPN registrations, deactivation and replay requests |

Set these variables in the ignored **.env** file for local use, or in the service environment for public deployment:

~~~dotenv
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=mountaincreativeltd@gmail.com
SMTP_PASSWORD=<Google app password>
SMTP_FROM=vbank@mountaincre8.com
~~~

VBank requires STARTTLS on port 587. Configure and verify the sender address in Gmail if it differs from the SMTP account. [Gmail Send mail as](https://support.google.com/mail/answer/22370)

Emails are queued in SQLite with the action and delivered by a background worker. Failed deliveries are retried up to three times. Inspect `merchant_email_outbox` for delivery states and error codes. Leaving the SMTP variables unset disables email delivery.

### SQLite and runtime settings

| Environment variable | Default or purpose |
| --- | --- |
| PORT | 4310 |
| VBANK_HOST | 127.0.0.1 |
| VBANK_ORIGIN | http://127.0.0.1:4310, used in links and callback validation |
| VBANK_DB | data/vbank.sqlite, resolved from the app directory by default |
| VBANK_WEBHOOK_ORIGINS | Empty by default, with outbound HTTPS delivery disabled |
| VBANK_ADMIN_PASSWORD | Required when the public database still has the seeded Admin password. Use a unique password of 16–100 characters. |

Each application starts with its own set of test balances. A confirmed application reset clears its payment, ledger, and delivery activity and restores opening balances. SQLite uses write-ahead logging and foreign keys. Funds and fees are stored in integer currency minor units.

## Public sandbox

The public URL is **https://vbank.mountaincre8.com**. On the deployment host, install dependencies with **npm ci**, build with **npm run build**, and start the service with **npm run start:public**. Set **VBANK_ADMIN_PASSWORD** through the service's secret configuration before the first launch. The public profile uses **data/vbank-public.sqlite** and binds to **127.0.0.1:4310**. Keep the database directory on persistent storage. The Node.js entry point serves Next.js and the gateway together and runs the SQLite background workers.

Point DNS for **vbank.mountaincre8.com** at the deployment host and configure its HTTPS reverse proxy to forward requests for that hostname to **http://127.0.0.1:4310**. Use **https://vbank.mountaincre8.com/v3/api/** for the compatibility API and **https://vbank.mountaincre8.com/native/api/** for the native API. Checkout, QR codes, and integration downloads use the public origin.

The public profile supports merchant self-registration and retains virtual payment fixtures. Use **npm start** for the local preview.

## Run tests

~~~powershell
npm test
~~~

The suite starts local HTTP instances and tests payment capture, concurrent duplicate protection, authorization and merchant isolation, refunds, cancellation, IPN replay, recurring consent and renewals, QR and invoice creation, settlement, SQLite persistence across restart, and an application-scoped reset.
