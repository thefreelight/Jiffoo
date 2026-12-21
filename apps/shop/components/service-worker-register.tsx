'use client';

import { useEffect } from 'react';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';

/**
 * Service Worker Registration Component
 *
 * Registers the service worker emitted by the storefront PWA build.
 * Only runs on the client side in production with proper error handling.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    if (isSelfHostedShop()) return;
    // Only register service worker in production and if supported
    if (
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      process.env.NODE_ENV === 'production'
    ) {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((registration) => {
          console.info('Service Worker registered successfully:', registration.scope);

          void registration.update();

          // Check for updates periodically
          registration.addEventListener('updatefound', () => {
            const newWorker = registration.installing;
            if (newWorker) {
              newWorker.addEventListener('statechange', () => {
                if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                  console.info('New service worker available. Refresh to update.');
                }
              });
            }
          });
        })
        .catch((error) => {
          console.error('Service Worker registration failed:', error);
        });
    }
  }, []);

  // This component doesn't render anything
  return null;
}
