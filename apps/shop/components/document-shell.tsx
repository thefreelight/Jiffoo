'use client';

import { usePathname } from 'next/navigation';
import { startTransition, useEffect, useRef, useState } from 'react';
import { isShopLocale, type ShopLocale } from '@/lib/locale';

export function DocumentShell({ locale, children, darkAvailable, brand, baseBrand }: {
  locale: ShopLocale; children?: React.ReactNode; darkAvailable?: boolean; brand?: string; baseBrand?: string;
}) {
  const pathname = usePathname();
  const previousPathname = useRef(pathname);
  const [language, setLanguage] = useState(locale);
  useEffect(() => {
    if (pathname === previousPathname.current) return;
    previousPathname.current = pathname;
    const segment = pathname?.split('/')[1];
    startTransition(() => setLanguage(segment && isShopLocale(segment) ? segment : locale));
  }, [pathname, locale]);
  return <html lang={language} data-color-mode="system" data-shop-dark-available={darkAvailable === undefined ? undefined : String(darkAvailable)}
    data-storefront-brand-base={baseBrand}>
    <body data-storefront-brand={brand}>{children}</body>
  </html>;
}
