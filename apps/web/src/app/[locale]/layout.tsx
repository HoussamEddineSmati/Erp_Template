import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { getDictionary, isLocale, SUPPORTED_LOCALES } from '@/lib/i18n';
import { ErpLocaleProvider } from '@/components/erp/ErpContext';

export function generateStaticParams() {
  return SUPPORTED_LOCALES.map((locale) => ({ locale }));
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  if (!isLocale(locale)) {
    notFound();
  }

  const dir = locale === 'ar' ? 'rtl' : 'ltr';
  const dict = getDictionary(locale);

  return (
    <html lang={locale} dir={dir}>
      <body className="min-h-screen bg-erp-canvas text-erp-ink antialiased selection:bg-blue-100 selection:text-erp-primary">
        <a
          href="#erp-main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:start-3 focus:z-50 focus:rounded-md focus:bg-erp-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:outline-none focus:ring-2 focus:ring-blue-400"
        >
          {locale === 'ar' ? 'انتقل إلى المحتوى الرئيسي' : 'Skip to main content'}
        </a>
        <ErpLocaleProvider locale={locale} dir={dir} dict={dict}>
          {children}
        </ErpLocaleProvider>
      </body>
    </html>
  );
}
