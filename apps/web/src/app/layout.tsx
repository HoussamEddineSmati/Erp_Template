import type { ReactNode } from 'react';
import './globals.css';

export const metadata = {
  title: 'Enterprise ERP',
  description: 'Bilingual EN/AR Modular Enterprise Resource Planning Platform',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return children;
}
