const express = require('express');
const path = require('path');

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

module.exports = app;
