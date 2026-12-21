const { createNextConfig } = require('../../packages/shared/config/next.config.base');

/** @type {import('next').NextConfig} */
const nextConfig = createNextConfig({
  appName: 'Admin',
  port: 3002,
  apiRouteHandler: true,
  turbopack: {
    root: require('path').resolve(__dirname, '../..'),
  },
  images: {
    // Cloudflare Pages: disable _next/image optimization (limited on Workers)
    unoptimized: process.env.CF_PAGES === '1',
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
      {
        protocol: 'http',
        hostname: 'localhost',
      },
      {
        protocol: 'https',
        hostname: 'localhost',
      },
      {
        protocol: 'https',
        hostname: 'i.pravatar.cc',
      },
    ],
  },
});

module.exports = process.env.JIFFOO_DEPLOYMENT === 'self-hosted'
  ? { ...nextConfig, env: { ...nextConfig.env, NEXT_PUBLIC_JIFFOO_DEPLOYMENT: 'self-hosted' } }
  : nextConfig;
