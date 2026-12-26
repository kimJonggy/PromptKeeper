/**
 * Cloudflare Worker entrypoint for PromptKeeper 2.0
 * Serves built Vite SPA assets via Workers Static Assets (env.ASSETS).
 * No server-side GitHub proxy/token route is exposed.
 */
export default {
  async fetch(request, env) {
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not Found', { status: 404 });
  },
};
