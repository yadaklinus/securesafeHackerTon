const http = require('node:http');

const PORT = 3980;

const server = http.createServer((request, response) => {
  const pathname = new URL(request.url || '/', 'http://localhost').pathname;

  if (request.method !== 'GET') {
    response.writeHead(405, { Allow: 'GET' });
    response.end('Method not allowed\n');
    return;
  }

  if (pathname === '/health') {
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    response.end(JSON.stringify({ status: 'OK', service: 'SecureShip test server', port: PORT }));
    return;
  }

  response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end('SecureShip test server is running on port 3980\n');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`SecureShip test server listening on http://127.0.0.1:${PORT}`);
});

server.on('error', (error) => {
  console.error('Test server failed to start:', error);
  process.exitCode = 1;
});
