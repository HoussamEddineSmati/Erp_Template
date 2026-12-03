import { NextResponse, type NextRequest } from 'next/server';
import { isLocale } from '@/lib/i18n';
import { LOCALE_COOKIE_NAME } from '@/lib/auth';

function resolvePreferredLocale(request: NextRequest): 'en' | 'ar' {
  const cookieLocale = request.cookies.get(LOCALE_COOKIE_NAME)?.value;
  if (cookieLocale && isLocale(cookieLocale)) {
    return cookieLocale;
  }
  return 'en';
}

export function middleware(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;

  if (pathname === '/') {
    const targetLocale = resolvePreferredLocale(request);
    const redirectUrl = new URL(`/${targetLocale}${search}`, request.url);
    return NextResponse.redirect(redirectUrl, 307);
  }

  const segments = pathname.split('/').filter(Boolean);
  const firstSegment = segments[0] ?? '';

  if (isLocale(firstSegment)) {
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set('x-erp-locale', firstSegment);
    return NextResponse.next({
      request: {
        headers: requestHeaders,
      },
    });
  }

  const targetLocale = resolvePreferredLocale(request);
  const redirectUrl = new URL(`/${targetLocale}${pathname}${search}`, request.url);
  return NextResponse.redirect(redirectUrl, 307);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api(?:/|$)|.*\\..*).*)'],
};
