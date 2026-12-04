import Runtime from './runtime'

export default function Portal() {
  return (
    <>
      <div id="app">
        <div className="initial">
          <span className="brand-mark"><img src="/assets/vbank-logo.png" alt="" /></span>
          <span>VBank</span>
        </div>
      </div>
      <div id="toast" className="toast" role="status" hidden />
      <dialog id="dialog" aria-labelledby="dialog-title" />
      <Runtime />
    </>
  )
}
