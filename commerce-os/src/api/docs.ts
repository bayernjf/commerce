import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { load } from 'js-yaml';

export interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; [key: string]: unknown };
  paths: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
}

const require = createRequire(import.meta.url);
/** Resolved via Node's module loader so workspace hoisting cannot break the path. */
export const SWAGGER_UI_ROOT = dirname(require.resolve('swagger-ui-dist/package.json'));

let cached: { path: string; spec: OpenApiDocument } | undefined;

/**
 * Read the checked-in OpenAPI contract. The spec is the source of truth for
 * `/openapi.json`; it is parsed once per process and never generated from
 * route introspection, so docs cannot drift from `npm run openapi:lint`.
 */
export function loadOpenApiSpec(path?: string): OpenApiDocument {
  const resolved = path ?? process.env.COMMERCE_OPENAPI_PATH ?? resolve(process.cwd(), 'openapi.yaml');
  if (cached?.path === resolved) return cached.spec;
  const parsed = load(readFileSync(resolved, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`OpenAPI document at ${resolved} is not a YAML object`);
  }
  const spec = parsed as OpenApiDocument;
  if (typeof spec.openapi !== 'string' || typeof spec.paths !== 'object' || spec.paths === null) {
    throw new Error(`OpenAPI document at ${resolved} is missing openapi or paths`);
  }
  cached = { path: resolved, spec };
  return spec;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

/**
 * Swagger UI shell. All assets are served from the local swagger-ui-dist
 * package via /swagger-ui/*; there is no CDN and no external font.
 */
export function docsHtml(title = 'commerce-os API'): string {
  const safeTitle = escapeHtml(title);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle}</title>
<link rel="stylesheet" href="/swagger-ui/swagger-ui.css">
<style>body{margin:0;background:#fafafa}</style>
</head>
<body>
<div id="swagger-ui"></div>
<script src="/swagger-ui/swagger-ui-bundle.js"></script>
<script src="/swagger-ui/swagger-ui-standalone-preset.js"></script>
<script>
window.addEventListener('load', function () {
  window.ui = SwaggerUIBundle({
    url: '/openapi.json',
    dom_id: '#swagger-ui',
    deepLinking: true,
    displayRequestDuration: true,
    filter: true,
    persistAuthorization: true,
    presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
    plugins: [SwaggerUIBundle.plugins.DownloadUrl],
    layout: 'StandaloneLayout'
  });
});
</script>
</body>
</html>`;
}
