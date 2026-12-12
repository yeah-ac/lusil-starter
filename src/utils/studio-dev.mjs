import { createServer } from 'node:net';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import studio from '@lusil/studio/astro';

const host = '127.0.0.1';

function availablePort(port) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (error) => error.code === 'EADDRINUSE' ? resolve(null) : reject(error));
    probe.listen(port, host, () => {
      const chosen = probe.address().port;
      probe.close(() => resolve(chosen));
    });
  });
}

async function studioPort(root, preferred) {
  if (!Number.isInteger(preferred) || preferred < 1 || preferred > 65535) {
    throw new Error('ADMIN_PORT must be a port number between 1 and 65535.');
  }
  if (await availablePort(preferred)) return preferred;
  // A standalone Studio for this gallery may already be running.
  try {
    const response = await fetch(`http://${host}:${preferred}/api/state`, {
      redirect: 'error', signal: AbortSignal.timeout(1500),
    });
    const state = await response.json();
    if (response.ok && state.services && realpathSync(state.root) === realpathSync(root)) return preferred;
  } catch {
    // An unrelated server owns this port. Keep the two projects separate.
  }
  return availablePort(0);
}

// Give the npm integration, Astro toolbar and gallery one development URL.
export default function galleryStudio() {
  let integration;
  return {
    name: 'gallery-studio',
    hooks: {
      async 'astro:config:setup'(context) {
        if (context.command !== 'dev' || process.env.LUSIL_STUDIO === 'off') return;
        const port = await studioPort(fileURLToPath(context.config.root), Number(process.env.ADMIN_PORT || 4322));
        integration = studio({ port });
        context.updateConfig({ vite: { define: {
          'import.meta.env.LUSIL_STUDIO_URL': JSON.stringify(`http://${host}:${port}/`),
        } } });
        return integration.hooks['astro:config:setup'](context);
      },
      'astro:server:setup': (context) => integration?.hooks['astro:server:setup'](context),
      'astro:server:done': (context) => integration?.hooks['astro:server:done'](context),
    },
  };
}
