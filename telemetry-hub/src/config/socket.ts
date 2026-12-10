import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { config } from './environment.js';
import { createChildLogger } from '../utils/logger.js';

const log = createChildLogger('SocketConfig');

export function createSocketServer(httpServer: HttpServer): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: config.corsOrigins,
      methods: ['GET'],
      credentials: true
    },
    transports: ['websocket', 'polling'],
    pingInterval: 25000,
    pingTimeout: 20000
  });

  log.info({ corsOrigins: config.corsOrigins }, 'Configured Socket.IO telemetry server');
  return io;
}
