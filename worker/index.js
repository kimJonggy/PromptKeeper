/**
 * Cloudflare Worker entrypoint for PromptKeeper 2.0
 * - Serves built Vite SPA assets via Workers Static Assets (env.ASSETS)
 * - Proxies /api/github/* requests with server-side env.GITHUB_TOKEN secret
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Server-side GitHub API proxy (keeps GITHUB_TOKEN out of client bundle)
    if (url.pathname.startsWith('/api/github/')) {
      const targetPath = url.pathname.replace(/^\/api\/github/, '');
      const ghUrl = `https://api.github.com${targetPath}${url.search}`;

      const headers = new Headers({
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': 'PromptKeeper-Worker/2.0',
      });

      if (env.GITHUB_TOKEN) {
        headers.set('Authorization', `Bearer ${env.GITHUB_TOKEN}`);
      }

      const ghResponse = await fetch(ghUrl, {
        method: request.method,
        headers,
      });

      const responseHeaders = new Headers(ghResponse.headers);
      responseHeaders.set('Cache-Control', 'public, max-age=120');

      return new Response(ghResponse.body, {
        status: ghResponse.status,
        statusText: ghResponse.statusText,
        headers: responseHeaders,
      });
    }

    // Serve static assets from dist/
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};
