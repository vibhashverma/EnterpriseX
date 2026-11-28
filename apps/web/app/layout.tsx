import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import Providers from './providers';

export const metadata: Metadata = { title: 'EnterpriseX ERP', description: 'Integrated finance, procurement, inventory and sales (synthetic demo data)' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
      <body><Providers>{children}</Providers></body>
    </html>
  );
}
