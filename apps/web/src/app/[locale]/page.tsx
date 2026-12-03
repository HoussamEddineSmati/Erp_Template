import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  ArrowRight,
  Building2,
  FileSpreadsheet,
  Globe,
  Layers,
  ShieldCheck,
} from 'lucide-react';
import { getDictionary, isLocale, switchLocalePath } from '@/lib/i18n';

export default async function LocaleHomePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) {
    notFound();
  }

  const dict = getDictionary(locale);
  const dir = locale === 'ar' ? 'rtl' : 'ltr';
  const nextLocale = locale === 'ar' ? 'en' : 'ar';

  const coreAreas = [
    {
      key: 'accounting',
      title: dict.nav.accounting,
      desc: dict.modules.accounting,
      icon: FileSpreadsheet,
    },
    {
      key: 'inventory',
      title: dict.nav.inventory,
      desc: dict.modules.inventory,
      icon: Layers,
    },
    {
      key: 'org',
      title: dict.nav.org,
      desc: dict.modules.org,
      icon: Building2,
    },
    {
      key: 'iam',
      title: dict.modules.iam,
      desc: dict.modules.platform,
      icon: ShieldCheck,
    },
  ];

  return (
    <div dir={dir} className="min-h-screen bg-erp-canvas text-erp-ink">
      <header className="border-b border-erp-border bg-erp-surface">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-erp-primary text-sm font-bold text-white">
              ERP
            </span>
            <div className="min-w-0">
              <p className="text-base font-semibold tracking-tight text-erp-ink">
                {dict.common.appName}
              </p>
              <p className="text-xs text-erp-muted">
                {locale === 'ar'
                  ? 'نواة تخطيط موارد المؤسسات ثنائية اللغة'
                  : 'Bilingual Modular Enterprise Baseline'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Link
              href={switchLocalePath(`/${locale}`, nextLocale)}
              className="inline-flex items-center gap-2 rounded-lg border border-erp-border bg-erp-surface px-3 py-1.5 text-sm font-medium text-erp-ink transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
            >
              <Globe className="h-4 w-4 text-erp-muted" aria-hidden="true" />
              <span>{nextLocale === 'ar' ? dict.common.arabic : dict.common.english}</span>
            </Link>
            <Link
              href={`/${locale}/login`}
              className="inline-flex items-center gap-2 rounded-lg bg-erp-primary px-4 py-1.5 text-sm font-medium text-white transition-colors hover:bg-erp-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary focus-visible:ring-offset-2"
            >
              <span>{dict.common.login}</span>
              <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </header>

      <main id="erp-main-content" className="mx-auto max-w-6xl px-6 py-12">
        <section className="rounded-2xl border border-erp-border bg-erp-surface p-8 shadow-sm">
          <div className="max-w-3xl">
            <span className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-semibold text-erp-primary">
              {locale === 'ar' ? 'منصة متعددة الشركات والفروع' : 'Multi-Company & Multi-Branch Core'}
            </span>
            <h1 className="mt-4 text-3xl font-bold tracking-tight text-erp-ink sm:text-4xl">
              {dict.common.welcome} — {dict.common.appName}
            </h1>
            <p className="mt-3 text-base leading-relaxed text-erp-muted">
              {locale === 'ar'
                ? 'نظام محاسبي ومخزني متكامل بدفاتر غير قابلة للتعديل، ودعم كامل للغة العربية من اليمين إلى اليسار، وفواتير ضريبية متوافقة مع رمز الاستجابة السريعة.'
                : 'Self-hosted modular ERP with immutable double-entry ledgers, Moving Weighted Average inventory valuation, full EN/AR RTL layout parity, and ZATCA TLV QR print templates.'}
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Link
                href={`/${locale}/login`}
                className="inline-flex items-center gap-2 rounded-lg bg-erp-primary px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-erp-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary focus-visible:ring-offset-2"
              >
                <span>{dict.common.login}</span>
                <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
              </Link>
              <Link
                href={`/${locale}/dashboard`}
                className="inline-flex items-center gap-2 rounded-lg border border-erp-border bg-erp-surface px-5 py-2.5 text-sm font-semibold text-erp-ink transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
              >
                <span>{dict.nav.dashboard}</span>
              </Link>
            </div>
          </div>
        </section>

        <section className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {coreAreas.map((area) => {
            const Icon = area.icon;
            return (
              <div
                key={area.key}
                className="rounded-xl border border-erp-border bg-erp-surface p-5"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-erp-primary">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </div>
                <h2 className="mt-4 text-base font-semibold text-erp-ink">
                  {area.title}
                </h2>
                <p className="mt-1 text-sm text-erp-muted">{area.desc}</p>
              </div>
            );
          })}
        </section>
      </main>
    </div>
  );
}
