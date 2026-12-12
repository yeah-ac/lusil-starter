/// <reference path="../.astro/types.d.ts" />

declare module '@lusil/studio/astro' {
  export default function studio(options?: { port?: number; start?: boolean }): import('astro').AstroIntegration;
}
