import type { Metadata } from 'next';
import { Plus_Jakarta_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import './globals.css';

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700', '800'],
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Twiggy Genie — Food Concierge',
  description: 'Safe, personalized food ordering across 6 Indian cities',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={jakarta.className}>
      <body className="min-h-screen bg-[#FAFAF8] text-stone-900 antialiased">{children}</body>
    </html>
  );
}
