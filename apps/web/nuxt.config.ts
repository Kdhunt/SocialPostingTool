import { defineNuxtConfig } from 'nuxt/config';

export default defineNuxtConfig({
  compatibilityDate: '2026-01-01',
  devtools: { enabled: true },
  css: ['~/assets/css/main.css'],
  nitro: {
    preset: 'vercel',
    output: {
      dir: '../../.vercel/output',
    },
  },
  devServer: {
    port: process.env.WEB_PORT ? Number(process.env.WEB_PORT) : 3000,
  },
  typescript: {
    strict: true,
    typeCheck: false,
  },
  runtimeConfig: {
    public: {
      // Same-origin on Vercel (see vercel.json rewrites). Override for split-domain deploys.
      apiBaseUrl:
        process.env.NUXT_PUBLIC_API_BASE_URL ??
        (process.env.VERCEL ? '/api/v1' : 'http://localhost:3001'),
    },
  },
  app: {
    head: {
      // WCAG 2.2 SC 3.1.1: screen readers need the page language to pronounce it (a bulletin
      // edition in another language sets its own on its page).
      htmlAttrs: { lang: 'en' },
      title: 'Ward Communications Hub',
      meta: [{ name: 'description', content: 'Ward Communications Hub web application' }],
    },
  },
});
