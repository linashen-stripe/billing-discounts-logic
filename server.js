const app = require('./app');
const { HOST, PORT } = require('./config');
const { resolveRuntimeContext } = require('./lib/runtime-auth');

app.listen(PORT, HOST, async () => {
  try {
    const runtimeContext = await resolveRuntimeContext();
    const catalog = runtimeContext.catalog || { prices: {}, coupons: {} };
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
