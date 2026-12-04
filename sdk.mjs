export class VirtualBankClient {
  constructor({ baseUrl, consumerKey, consumerSecret, mode = 'v3', fetcher = fetch }) {
    this.baseUrl = baseUrl.replace(/\/$/, '') + '/' + mode + '/api/'
    this.consumerKey = consumerKey
    this.consumerSecret = consumerSecret
    this.fetcher = fetcher
    this.token = null
    this.expires = 0
  }

  async authenticate() {
    const result = await this.request('Auth/RequestToken', {
      method: 'POST',
      body: { consumer_key: this.consumerKey, consumer_secret: this.consumerSecret },
      publicRequest: true
    })
    this.token = result.token
    this.expires = Date.parse(result.expiryDate)
    return result
  }

  async request(route, { method = 'GET', query, body, idempotencyKey, publicRequest = false } = {}) {
    if (!publicRequest && (!this.token || Date.now() + 5000 >= this.expires)) await this.authenticate()
    const url = new URL(this.baseUrl + route)
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value)
    const headers = { accept: 'application/json' }
    if (!publicRequest) headers.authorization = 'Bearer ' + this.token
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey
    const response = await this.fetcher(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const value = await response.json()
    if (!response.ok || value.error) {
      const error = new Error(value.error?.message || 'Request failed.')
      error.status = response.status
      error.result = value
      throw error
    }
    return value
  }

  submitOrder(order, idempotencyKey) {
    return this.request('Transactions/SubmitOrderRequest', { method: 'POST', body: order, idempotencyKey })
  }

  getTransactionStatus(trackingId) {
    return this.request('Transactions/GetTransactionStatus', { query: { orderTrackingId: trackingId } })
  }
}
