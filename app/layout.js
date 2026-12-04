import { connection } from 'next/server'

export const metadata = {
  title: 'VBank Sandbox',
  description: 'VBank is a free virtual bank for developers to test payment integrations.',
  icons: { icon: '/assets/vbank-logo.png' }
}

export default async function RootLayout({ children }) {
  await connection()
  return (
    <html lang="en">
      <head><link rel="stylesheet" href="/assets/styles.css" /></head>
      <body>{children}</body>
    </html>
  )
}
