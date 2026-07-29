require('dotenv').config();
const localtunnel = require('localtunnel');

(async () => {
  const port = process.env.PORT || 3001;

  if (process.env.USE_LOCALTUNNEL === 'false') {
    if (!process.env.PUBLIC_URL) {
      console.error('USE_LOCALTUNNEL=false requires PUBLIC_URL to be set in .env or environment');
      process.exit(1);
    }
    console.log(`Using PUBLIC_URL from .env: ${process.env.PUBLIC_URL}`);
    console.log('This is the URL Instagram will use to fetch your uploaded images.');
    require('./server-ig');
    return;
  }

  let tunnel;
  try {
    tunnel = await localtunnel({ port });
  } catch (err) {
    console.error('Failed to create public tunnel:', err.message);
    process.exit(1);
  }

  process.env.PUBLIC_URL = tunnel.url;
  console.log(`Public URL: ${tunnel.url}`);
  console.log('This is the URL Instagram will use to fetch your uploaded images.');

  // Start the actual server. server-ig.js will pick up the PUBLIC_URL set above.
  require('./server-ig');

  tunnel.on('close', () => {
    console.log('Tunnel closed');
    process.exit(0);
  });

  process.on('SIGINT', () => {
    tunnel.close();
  });
})();
