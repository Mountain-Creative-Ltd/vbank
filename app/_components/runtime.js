'use client'

import { useEffect } from 'react'

export default function Runtime({ checkout = false }) {
  useEffect(() => {
    const load = checkout ? import('../../client/checkout.js') : import('../../client/portal.js')
    load.catch(error => {
      console.error('VBank could not load the page.',error)
      const target = document.getElementById(checkout ? 'checkout' : 'app')
      if (target) target.textContent = 'VBank could not load this page. Refresh to try again.'
    })
  },[checkout])
  return null
}
