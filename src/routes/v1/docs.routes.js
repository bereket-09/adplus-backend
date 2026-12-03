const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');

const OPENAPI_FILE = path.join(__dirname, '../../docs/openapi.json');

/**
 * GET /api/v1/docs/openapi.json
 * Return raw OpenAPI 3.1.0 specification JSON
 */
router.get('/openapi.json', (req, res) => {
  try {
    const raw = fs.readFileSync(OPENAPI_FILE, 'utf8');
    const parsed = JSON.parse(raw);

    // Dynamically adjust servers to matching request host
    const host = req.get('host');
    const protocol = req.protocol;
    if (host) {
      parsed.servers = [
        {
          url: `${protocol}://${host}/api/v1`,
          description: 'Current Environment Server',
        },
        ...(parsed.servers || []),
      ];
    }

    res.set({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    });
    return res.json(parsed);
  } catch (err) {
    return res.status(500).json({ status: false, error: `Failed to load OpenAPI spec: ${err.message}` });
  }
});

/**
 * GET /api/v1/docs and /api/v1/docs/swagger
 * Interactive Swagger UI
 */
router.get(['/', '/swagger'], (req, res) => {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AdPlus Developer API & Programmatic Docs</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.11.0/swagger-ui.css" />
  <style>
    body { margin: 0; background: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .swagger-ui .topbar { display: none; }
    .swagger-ui { filter: invert(88%) hue-rotate(180deg); }
    .swagger-ui .btn { filter: invert(100%) hue-rotate(180deg); }
    .header-bar { background: #1e293b; padding: 18px 28px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #334155; }
    .header-title { font-size: 20px; font-weight: 700; color: #38bdf8; display: flex; align-items: center; gap: 10px; }
    .badge { background: #0284c7; color: #fff; font-size: 12px; font-weight: 600; padding: 4px 8px; border-radius: 6px; }
    .nav-links a { color: #94a3b8; text-decoration: none; font-size: 14px; margin-left: 16px; font-weight: 500; }
    .nav-links a:hover { color: #38bdf8; }
  </style>
</head>
<body>
  <div class="header-bar">
    <div class="header-title">
      <span>🚀 AdPlus Enterprise API</span>
      <span class="badge">OpenRTB 2.5/3.0 & VAST 4.2</span>
    </div>
    <div class="nav-links">
      <a href="/api/v1/docs/openapi.json" target="_blank">Raw JSON</a>
      <a href="/api/v1/docs/redoc">ReDoc View</a>
      <a href="/api/v1/health">System Health</a>
    </div>
  </div>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5.11.0/swagger-ui-bundle.js"></script>
  <script>
    window.onload = () => {
      window.ui = SwaggerUIBundle({
        url: '/api/v1/docs/openapi.json',
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [
          SwaggerUIBundle.presets.apis,
          SwaggerUIBundle.SwaggerUIStandalonePreset
        ],
        layout: "BaseLayout"
      });
    };
  </script>
</body>
</html>`;

  res.set({ 'Content-Type': 'text/html; charset=utf-8' });
  return res.status(200).send(html);
});

/**
 * GET /api/v1/docs/redoc
 * Interactive ReDoc UI
 */
router.get('/redoc', (req, res) => {
  const html = `<!DOCTYPE html>
<html>
  <head>
    <title>AdPlus API Documentation - ReDoc</title>
    <meta charset="utf-8"/>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link href="https://fonts.googleapis.com/css?family=Montserrat:300,400,700|Roboto:300,400,700" rel="stylesheet">
    <style>body { margin: 0; padding: 0; background: #0f172a; }</style>
  </head>
  <body>
    <redoc spec-url='/api/v1/docs/openapi.json'></redoc>
    <script src="https://cdn.redoc.ly/redoc/latest/bundles/redoc.standalone.js"></script>
  </body>
</html>`;

  res.set({ 'Content-Type': 'text/html; charset=utf-8' });
  return res.status(200).send(html);
});

module.exports = router;
