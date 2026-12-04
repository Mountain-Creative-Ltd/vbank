import Runtime from './runtime'

export const checkoutMetadata = { title:'VBank Checkout' }

export default function Checkout() {
  return (
    <div className="checkout-body">
      <header className="checkout-header">
        <a href="/" className="brand">
          <span className="brand-mark"><img src="/assets/vbank-logo.png" alt="" /></span>
          <span>VBank</span>
        </a>
        <span className="env-tag"><span /> Sandbox</span>
      </header>
      <main id="checkout" className="checkout-shell">
        <div className="panel loading"><p>Loading checkout…</p></div>
      </main>
      <footer className="site-footer">
        <div className="site-footer-inner">
          <span>Powered by <strong><a href="https://mountaincre8.com/" target="_blank" rel="noopener noreferrer">Mountain Creative</a></strong></span>
          <span>Virtual payments only</span>
          <a href="https://github.com/Mountain-Creative-Ltd" target="_blank" rel="noopener noreferrer">Follow us on GitHub</a>
        </div>
      </footer>
      <Runtime checkout />
    </div>
  )
}
