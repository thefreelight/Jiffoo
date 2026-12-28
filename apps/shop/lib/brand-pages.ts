import type { BrandLocaleProps } from './storefront-brand';
import type { ReactNode } from 'react';
import { pageClasses } from './page-classes';

type BrandContent = (props: BrandLocaleProps) => ReactNode;
type BrandPageEntry = readonly [path: string, render: BrandContent];
const segment = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const reserved = new Set([
  'api', 'availability', 'bff', 'plugin-downloads', 'r',
  ...Object.keys(pageClasses).flatMap((path) => {
    const [, first, second] = path.split('/');
    const name = first === '[locale]' ? second : first;
    return name && segment.test(name) ? [name] : [];
  }),
]);

function validPath(parts: readonly string[]) {
  return parts.length > 0 && !reserved.has(parts[0]) && parts.every(part => segment.test(part));
}

export function defineBrandPages(entries: readonly BrandPageEntry[]): ReadonlyMap<string, BrandContent> {
  const pages = new Map<string, BrandContent>();
  for (const [path, render] of entries) {
    if (!validPath(path.split('/')) || pages.has(path)) throw new Error(`Invalid or duplicate brand page: ${path}`);
    pages.set(path, render);
  }
  return pages;
}

export function resolveBrandPage(pages: ReadonlyMap<string, BrandContent> | undefined, parts: readonly string[]) {
  // Validate decoded segments before joining so an encoded slash cannot form a second route.
  return validPath(parts) ? pages?.get(parts.join('/')) : undefined;
}
