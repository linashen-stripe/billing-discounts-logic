const express = require('express');
const path = require('path');
const { HOST, PORT, getCatalog } = require('./config');

const app = express();
const staticDir = path.join(__dirname, 'public');

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(
  express.static(staticDir, {
    etag: false,
    lastModified: false,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    },
  })
);
app.use('/api', require('./routes/api'));

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

app.listen(PORT, HOST, async () => {
  try {
    const catalog = await getCatalog();
    console.log(
      '📦 Catalog loaded:',
      Object.keys(catalog.prices || {}).length,
      'prices /',
      Object.keys(catalog.coupons || {}).length,
      'coupons'
    );
  } catch (error) {
    console.log('⚠️  Catalog not loaded at startup:', error.message);
  }

  console.log(`🚀 Server listening on http://${HOST}:${PORT}`);
});
