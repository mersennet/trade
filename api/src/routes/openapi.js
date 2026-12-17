// GET /api/v1/openapi.json: the published description of the public read
// endpoints (api/src/openapi.json, OpenAPI 3.1). The file is the source: edit it
// when a documented route, parameter or response field changes.
// test/openapi.test.js checks that it parses and that every path in it is a
// route of this API.
const { Router } = require('express');
const fs = require('fs');
const path = require('path');

// Inside src/: the deploy copies api/src, so the file travels with the code
// (10 Dec 2026: at api/openapi.json it never reached the server and this route answered 503).
const SPEC_PATH = path.join(__dirname, '..', 'openapi.json');

// Read once. A file that cannot be read or parsed must not stop the API from
// starting: the route then answers 503.
let body = null;
try {
  body = JSON.stringify(JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8')));
} catch (e) {
  console.error('[openapi] %s cannot be served: %s', SPEC_PATH, e.message);
}

const router = Router();

router.get('/openapi.json', (_req, res) => {
  if (!body) return res.status(503).json({ error: 'API description unavailable' });
  res.set('Cache-Control', 'public, max-age=300');
  res.type('application/json').send(body);
});

module.exports = router;
module.exports.SPEC_PATH = SPEC_PATH;
