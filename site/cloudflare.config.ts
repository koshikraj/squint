import { defineConfig } from "cf/config";

// Squint's landing page: an assets-only Worker that serves ./public.
export default defineConfig({
  worker: {
    name: "squint",
    compatibilityDate: "2026-12-08",
    domains: ["squint.it.com", "www.squint.it.com"],
  },
});
