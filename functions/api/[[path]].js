// Cloudflare Pages Function: optional fallback relay for the two Deriv account routes TickLab uses.
// The app calls api.derivws.com directly first (Deriv sends CORS headers); this is only used if that fails.
// It forwards only Authorization and Deriv-App-ID, stores nothing and logs nothing.

const UPSTREAM = 'https://api.derivws.com';
const ROUTES = [
  { method: 'GET', re: /^\/api\/trading\/v1\/options\/accounts$/ },
  { method: 'POST', re: /^\/api\/trading\/v1\/options\/accounts\/[A-Za-z0-9_-]{1,64}\/otp$/ },
];

function json(status, message) {
  return new Response(JSON.stringify({ errors: [{ status, code: 'ProxyRefused', message }] }), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export async function onRequest({ request }) {
  const url = new URL(request.url);
  const route = ROUTES.find((r) => r.re.test(url.pathname));
  if (!route) return json(404, 'TickLab only relays the Deriv accounts and OTP routes.');
  if (request.method !== route.method) return json(405, `Use ${route.method} for this route.`);

  const headers = new Headers();
  for (const name of ['Authorization', 'Deriv-App-ID']) {
    const v = request.headers.get(name);
    if (v) headers.set(name, v);
  }
  headers.set('Accept', 'application/json');

  let upstream;
  try {
    upstream = await fetch(UPSTREAM + url.pathname.replace(/^\/api/, ''), { method: route.method, headers });
  } catch {
    return json(502, 'Couldn’t reach Deriv from the relay. Try again in a moment.');
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'content-type': upstream.headers.get('content-type') || 'application/json',
      'cache-control': 'no-store',
    },
  });
}
