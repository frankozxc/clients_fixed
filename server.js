// Запуск на любом сервере/Render: node server.js
import http from 'node:http';
import handler from './api/clients.js';
http.createServer((req, res) => {
  res.status = c => { res.statusCode = c; return res; };
  res.json = o => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
  res.send = b => res.end(b);
  req.query = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  handler(req, res);
}).listen(process.env.PORT || 3000);
