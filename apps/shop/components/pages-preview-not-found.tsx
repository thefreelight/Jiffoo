import '@/styles/globals.css';
import { GlobalNotFound } from '@/components/global-not-found';
import { PRIVATE_PAGE_METADATA } from '@/lib/seo/indexing';

export const metadata = PRIVATE_PAGE_METADATA;

export default function PagesPreviewNotFound() {
  return (
    <html lang="en">
      <body><GlobalNotFound /></body>
    </html>
  );
}
