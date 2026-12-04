'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Globe, LogIn } from 'lucide-react';
import { loginSchema } from '@erp/shared/dto';
import { useErpLocale } from '@/components/erp/ErpContext';
import { loginWithCredentials } from '@/lib/api-client';
import { getSession } from '@/lib/auth';
import { sanitizeNextPath } from '@/lib/auth-redirect';
import { getDictionary, switchLocalePath, type Locale } from '@/lib/i18n';
import { loginErrorMessage } from '@/lib/login-error';

/** Post-login destination: sanitized `?next=` (read client-side only) or the dashboard. */
function resolveDestination(locale: Locale): string {
  const next = new URLSearchParams(window.location.search).get('next');
  return sanitizeNextPath(next, locale) ?? `/${locale}/dashboard`;
}

export default function LoginPage() {
  const localeCtx = useErpLocale();
  const locale: Locale = localeCtx?.locale ?? 'en';
  const dict = localeCtx?.dict ?? getDictionary(locale);
  const dir = locale === 'ar' ? 'rtl' : 'ltr';
  const nextLocale: Locale = locale === 'ar' ? 'en' : 'ar';

  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (getSession()) {
      router.replace(resolveDestination(locale));
    }
  }, [router, locale]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitError(null);

    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      const errors: { email?: string; password?: string } = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (field === 'email' && !errors.email) {
          errors.email = email.trim() === '' ? dict.validation.required : dict.validation.invalidEmail;
        }
        if (field === 'password' && !errors.password) {
          errors.password = dict.validation.required;
        }
      }
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});

    setSubmitting(true);
    try {
      await loginWithCredentials(parsed.data, locale);
      router.replace(resolveDestination(locale));
    } catch (err) {
      setSubmitError(
        loginErrorMessage(err, {
          rateLimited: dict.pages.loginRateLimited,
          failed: dict.pages.loginFailed,
        }),
      );
      setSubmitting(false);
    }
  };

  const inputClass =
    'mt-1 w-full rounded-lg border border-erp-border bg-erp-surface px-3 py-2 text-sm text-erp-ink placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary';

  return (
    <div dir={dir} className="flex min-h-screen flex-col bg-erp-canvas text-erp-ink">
      <header className="flex items-center justify-between border-b border-erp-border bg-erp-surface px-6 py-4">
        <Link href={`/${locale}`} className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-erp-primary text-sm font-bold text-white">
            ERP
          </span>
          <span className="text-base font-semibold">{dict.common.appName}</span>
        </Link>
        <Link
          href={switchLocalePath(`/${locale}/login`, nextLocale)}
          className="inline-flex items-center gap-2 rounded-lg border border-erp-border bg-erp-surface px-3 py-1.5 text-sm font-medium hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
        >
          <Globe className="h-4 w-4 text-erp-muted" aria-hidden="true" />
          <span>{nextLocale === 'ar' ? dict.common.arabic : dict.common.english}</span>
        </Link>
      </header>

      <main id="erp-main-content" className="flex flex-1 items-center justify-center px-4 py-10">
        <form
          onSubmit={(e) => void handleSubmit(e)}
          noValidate
          aria-labelledby="login-title"
          className="w-full max-w-md rounded-2xl border border-erp-border bg-erp-surface p-8 shadow-sm"
        >
          <h1 id="login-title" className="text-2xl font-bold tracking-tight">
            {dict.pages.loginTitle}
          </h1>
          <p className="mt-1 text-sm text-erp-muted">{dict.pages.loginSubtitle}</p>

          {submitError ? (
            <div
              role="alert"
              className="mt-5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
            >
              {submitError}
            </div>
          ) : null}

          <div className="mt-6 space-y-4">
            <div>
              <label htmlFor="login-email" className="block text-sm font-medium text-slate-700">
                {dict.common.email}
              </label>
              <input
                id="login-email"
                name="email"
                type="email"
                autoComplete="username"
                dir="ltr"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                aria-invalid={fieldErrors.email ? true : undefined}
                aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
                className={`${inputClass} text-start`}
              />
              {fieldErrors.email ? (
                <p id="login-email-error" className="mt-1 text-xs text-rose-700">
                  {fieldErrors.email}
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="login-password" className="block text-sm font-medium text-slate-700">
                {dict.common.password}
              </label>
              <input
                id="login-password"
                name="password"
                type="password"
                autoComplete="current-password"
                dir="ltr"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={fieldErrors.password ? true : undefined}
                aria-describedby={fieldErrors.password ? 'login-password-error' : undefined}
                className={`${inputClass} text-start`}
              />
              {fieldErrors.password ? (
                <p id="login-password-error" className="mt-1 text-xs text-rose-700">
                  {fieldErrors.password}
                </p>
              ) : null}
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-erp-primary px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-erp-primary-hover disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary focus-visible:ring-offset-2"
          >
            <LogIn className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
            <span>{submitting ? dict.pages.signingIn : dict.common.login}</span>
          </button>
        </form>
      </main>
    </div>
  );
}
