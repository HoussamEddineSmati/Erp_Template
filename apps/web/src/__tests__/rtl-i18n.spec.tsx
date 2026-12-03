import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { config as middlewareConfig, middleware } from '@/middleware';
import {
  formatMoneyDisplay,
  getDictionary,
  getDirection,
  isLocale,
  pickLocalized,
  switchLocalePath,
} from '@/lib/i18n';
import {
  DocumentPageShell,
  ErpShell,
  getAvailableDocumentActions,
  type ErpNavGroup,
} from '@/components';

const sampleNavGroups: ErpNavGroup[] = [
  {
    id: 'core',
    label: 'Core',
    items: [
      {
        id: 'dashboard',
        label: 'Dashboard',
        href: '/en/dashboard',
      },
      {
        id: 'invoices',
        label: 'Sales Invoices',
        href: '/en/sales/invoices',
        permission: 'sales:invoice:read',
      },
      {
        id: 'admin',
        label: 'Users & Roles',
        href: '/en/platform/users',
        permission: 'iam:user:manage',
      },
    ],
  },
];

describe('RTL & i18n infrastructure', () => {
  it('validates supported locales and resolves directions', () => {
    expect(isLocale('en')).toBe(true);
    expect(isLocale('ar')).toBe(true);
    expect(isLocale('fr')).toBe(false);

    expect(getDirection('en')).toBe('ltr');
    expect(getDirection('ar')).toBe('rtl');
  });

  it('picks localized strings with clean fallback', () => {
    expect(pickLocalized('en', 'Acme Trading', 'شركة أكمي')).toBe('Acme Trading');
    expect(pickLocalized('ar', 'Acme Trading', 'شركة أكمي')).toBe('شركة أكمي');
    expect(pickLocalized('ar', 'Fallback EN', '')).toBe('Fallback EN');
    expect(pickLocalized('en', '', 'البديل')).toBe('البديل');
  });

  it('switches locale prefix while preserving route and query parameters', () => {
    expect(switchLocalePath('/en/sales/invoices?status=POSTED', 'ar')).toBe(
      '/ar/sales/invoices?status=POSTED',
    );
    expect(switchLocalePath('/ar/accounting/trial-balance', 'en')).toBe(
      '/en/accounting/trial-balance',
    );
    expect(switchLocalePath('/dashboard', 'ar')).toBe('/ar/dashboard');
    expect(switchLocalePath('/en/sales?a=1?b=2', 'ar')).toBe('/ar/sales?a=1?b=2');
    expect(switchLocalePath('/en/sales?a=1?b=2#top', 'ar')).toBe(
      '/ar/sales?a=1?b=2#top',
    );
  });

  it('tightens middleware api exclusion so /api-keys is localized while /api/* is excluded', () => {
    const matcherPattern = new RegExp(`^${middlewareConfig.matcher[0]}$`);
    expect(matcherPattern.test('/api')).toBe(false);
    expect(matcherPattern.test('/api/v1/health')).toBe(false);
    expect(matcherPattern.test('/api-keys')).toBe(true);
    expect(matcherPattern.test('/api-keys/new')).toBe(true);

    const res = middleware(new NextRequest('http://localhost:3000/api-keys?tab=1'));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('http://localhost:3000/en/api-keys?tab=1');
  });

  it('formats decimal money strings without float drift', () => {
    expect(formatMoneyDisplay('12345.67895', 'en', 'SAR')).toBe('SAR 12,345.6790');
    expect(formatMoneyDisplay('12345.67895', 'ar', 'SAR')).toBe('12,345.6790 SAR');
    expect(formatMoneyDisplay('-50.5', 'en', 'USD')).toBe('USD -50.5000');
  });

  it('renders ErpShell in EN (dir="ltr") and AR (dir="rtl") with permission filtering and logical classes', () => {
    const enDict = getDictionary('en');
    const arDict = getDictionary('ar');

    const enHtml = renderToStaticMarkup(
      <ErpShell
        locale="en"
        dict={enDict}
        navGroups={sampleNavGroups}
        activePath="/en/sales/invoices"
        companyName="Riyadh Trading Co."
        userDisplayName="Amina Hassan"
        userPermissions={['sales:invoice:read']}
        branches={[
          { id: 'b1', code: 'HQ', nameEn: 'Headquarters', nameAr: 'المركز الرئيسي' },
        ]}
        activeBranchId="b1"
      >
        <div>EN Content</div>
      </ErpShell>,
    );

    expect(enHtml).toContain('dir="ltr"');
    expect(enHtml).toContain('Sales Invoices');
    expect(enHtml).not.toContain('Users &amp; Roles');
    expect(enHtml).toContain('lg:ps-64');
    expect(enHtml).toContain('border-e');
    expect(enHtml).toContain('ms-auto');

    const arHtml = renderToStaticMarkup(
      <ErpShell
        locale="ar"
        dict={arDict}
        navGroups={sampleNavGroups}
        activePath="/ar/sales/invoices"
        companyName="شركة الرياض للتجارة"
        userDisplayName="أمينة حسن"
        userPermissions={['*:*:*']}
        branches={[
          { id: 'b1', code: 'HQ', nameEn: 'Headquarters', nameAr: 'المركز الرئيسي' },
        ]}
        activeBranchId="b1"
      >
        <div>محتوى عربي</div>
      </ErpShell>,
    );

    expect(arHtml).toContain('dir="rtl"');
    expect(arHtml).toContain('المركز الرئيسي');
    expect(arHtml).toContain('Users &amp; Roles');
    expect(arHtml).toContain('rtl:translate-x-full');
  });

  it('renders DocumentPageShell with lifecycle-gated workflow actions in EN and AR', () => {
    expect(getAvailableDocumentActions('DRAFT')).toEqual(['SUBMIT']);
    expect(getAvailableDocumentActions('PENDING_APPROVAL')).toEqual(['APPROVE', 'REJECT']);
    expect(getAvailableDocumentActions('APPROVED')).toEqual(['POST']);
    expect(getAvailableDocumentActions('POSTED')).toEqual(['REVERSE']);
    expect(getAvailableDocumentActions('REVERSED')).toEqual([]);

    const arDict = getDictionary('ar');
    const html = renderToStaticMarkup(
      <DocumentPageShell
        locale="ar"
        dict={arDict}
        title={arDict.nav.salesInvoices}
        docNumber="INV-HQ-2026-00001"
        status="POSTED"
        onSave={() => undefined}
        onWorkflowAction={() => undefined}
        onPrint={() => undefined}
        onOpenAudit={() => undefined}
      >
        <div>Body</div>
      </DocumentPageShell>,
    );

    expect(html).toContain('dir="rtl"');
    expect(html).toContain(arDict.statuses.POSTED);
    expect(html).toContain(arDict.actions.reverse);
    expect(html).not.toContain(`>${arDict.actions.save}<`);
  });
});
