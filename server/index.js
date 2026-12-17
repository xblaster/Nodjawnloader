import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { setupSocketHandlers } from './socket-handler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const port = process.env.PORT || 3033;

// Configure Socket.IO with WebSocket + polling fallback for proxy compatibility
const io = new SocketIOServer(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
  transports: ['websocket', 'polling'],
  maxHttpBufferSize: 1e8, // 100 MB buffer
});

// Attach socket handlers
setupSocketHandlers(io);

// Serve static frontend from dist directory if available, otherwise from src
const distPath = path.resolve(__dirname, '../dist');
const srcPath = path.resolve(__dirname, '../src');

app.use(express.static(distPath));
app.use(express.static(srcPath));

// API health endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    version: '2.0.0',
    uptime: process.uptime(),
  });
});

// Fallback to index.html for SPA routing
app.get('*', (req, res) => {
  const indexPath = path.join(distPath, 'index.html');
  res.sendFile(indexPath, (err) => {
    if (err) {
      res.sendFile(path.join(srcPath, 'index.html'));
    }
  });
});

server.listen(port, () => {
  console.log(`[Nodjawnloader v2.0] Server listening on http://localhost:${port}`);
});

export { app, server, io };
