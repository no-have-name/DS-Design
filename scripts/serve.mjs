import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const files = new Map([
  ['/', ['../projects/demo/source/index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['../projects/demo/source/style.css', 'text/css; charset=utf-8']],
]);
createServer(async (request, response) => {
  const file = files.get(new URL(request.url, 'http://localhost').pathname);
  if (!file) { response.writeHead(404).end(); return; }
  try {
    const content = await readFile(new URL(file[0], import.meta.url));
    response.writeHead(200, { 'Content-Type': file[1] }).end(content);
  } catch { response.writeHead(500).end(); }
}).listen(4173, '127.0.0.1');
