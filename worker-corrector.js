// Cloudflare Worker: gspn-corrector
// Proxy AUTENTICADO entre la app GSPN y la API de Anthropic para corrección de texto por voz.
//
// Seguridad:
//  - Solo responde a usuarios autenticados: verifica el ID token de la sesión
//    (firma RS256 contra las llaves públicas de Google + claims aud/iss/exp).
//    Esto impide que terceros usen el worker como API gratuita contra la cuenta de pago.
//  - CORS acotado al dominio de la app.
//  - Límite de tamaño del texto para acotar el costo por petición.
//
// Variables de entorno requeridas:
//   ANTHROPIC_API_KEY   = API key de Anthropic
//   FIREBASE_PROJECT_ID = gspn-custodia
//
// Recomendado además: activar Rate Limiting / WAF de Cloudflare en el dashboard.

const ALLOWED_ORIGINS = ['https://racosta123.github.io', 'https://gspn-custodia.pages.dev'];
const MAX_TEXT = 2000;

// Caché en memoria (por isolate) de las llaves públicas de Google.
let JWKS_CACHE = { keys: null, exp: 0 };

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin',
  };
}

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

function decodeJson(b64url) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(b64url)));
}

async function getGoogleKeys() {
  const now = Date.now();
  if (JWKS_CACHE.keys && JWKS_CACHE.exp > now) return JWKS_CACHE.keys;
  const res = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
  const data = await res.json();
  JWKS_CACHE = { keys: data.keys || [], exp: now + 3600 * 1000 }; // 1 h
  return JWKS_CACHE.keys;
}

// Verifica un Firebase ID token. Devuelve los claims si es válido, o null.
async function verifyIdToken(token, projectId) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const header = decodeJson(parts[0]);
    const payload = decodeJson(parts[1]);

    const now = Math.floor(Date.now() / 1000);
    if (payload.aud !== projectId) return null;
    if (payload.iss !== 'https://securetoken.google.com/' + projectId) return null;
    if (!payload.exp || payload.exp < now) return null;
    if (!payload.sub) return null;

    const keys = await getGoogleKeys();
    const jwk = keys.find(k => k.kid === header.kid);
    if (!jwk) return null;

    const key = await crypto.subtle.importKey(
      'jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']
    );
    const signed = new TextEncoder().encode(parts[0] + '.' + parts[1]);
    const sig = b64urlToBytes(parts[2]);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, signed);
    return ok ? payload : null;
  } catch (e) {
    return null;
  }
}

export default {
  async fetch(request, env) {
    const headers = corsHeaders(request.headers.get('Origin') || '');
    const json = (obj, status) => new Response(JSON.stringify(obj), {
      status: status || 200, headers: { ...headers, 'Content-Type': 'application/json' }
    });

    if (request.method === 'OPTIONS') return new Response(null, { headers });
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers });

    // Autenticación: ID token de la sesión del usuario
    const authz = request.headers.get('Authorization') || '';
    const token = authz.startsWith('Bearer ') ? authz.slice(7) : '';
    const projectId = env.FIREBASE_PROJECT_ID || 'gspn-custodia';
    const claims = token ? await verifyIdToken(token, projectId) : null;
    if (!claims) return json({ corrected: null, error: 'no autorizado' }, 401);

    try {
      const body = await request.json();
      let rawText = (body && body.text) ? String(body.text) : '';
      if (rawText.length > MAX_TEXT) rawText = rawText.slice(0, MAX_TEXT);
      if (!rawText.trim()) return json({ corrected: '' });

      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: 'claude-haiku-4-5-20251001',
          max_tokens: 400,
          system: 'Eres un asistente de redacción para guardias de seguridad en México. Tu única tarea es corregir el texto dictado por voz: ortografía perfecta, mayúsculas al inicio de oraciones y nombres propios, puntuación correcta, sintaxis natural en español mexicano. Conserva todos los datos técnicos (números, placas, sellos, candados) exactamente como están. No agregues nada, no cambies el significado, no pongas comillas ni explicaciones. Devuelve únicamente el texto corregido.',
          messages: [{
            role: 'user',
            content: 'Corrige este texto dictado por voz por un guardia de seguridad: ' + rawText
          }]
        })
      });

      const data = await response.json();
      const corrected = data?.content?.[0]?.text?.trim() || rawText;
      return json({ corrected });

    } catch (e) {
      return json({ corrected: null, error: e.message }, 500);
    }
  }
};
