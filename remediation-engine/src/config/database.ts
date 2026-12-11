import mongoose from 'mongoose';
import { config } from './environment.js';
import { createChildLogger } from '../utils/logger.js';

const log = createChildLogger('DatabaseManager');

export class DatabaseManager {
  private reconnectTimer: NodeJS.Timeout | null = null;
  private isShuttingDown = false;
  private lastError: string | null = null;

  constructor(
    private readonly mongoUri = config.mongoUri,
    private readonly connectTimeoutMs = config.mongoConnectTimeoutMs
  ) {
    mongoose.connection.on('connected', () => {
      this.lastError = null;
      log.info('Connected to MongoDB');
    });
    mongoose.connection.on('disconnected', () => {
      if (!this.isShuttingDown) {
        log.warn('MongoDB disconnected; scheduling reconnect');
        this.scheduleReconnect();
      }
    });
    mongoose.connection.on('error', (err: Error) => {
      this.lastError = err.message;
    });
  }

  async connect(): Promise<boolean> {
    if (this.isConnected()) return true;
    try {
      await mongoose.connect(this.mongoUri, {
        serverSelectionTimeoutMS: this.connectTimeoutMs,
        connectTimeoutMS: this.connectTimeoutMs,
        maxPoolSize: 5
      });
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      log.warn({ err: this.lastError }, 'MongoDB unavailable; remediation records kept in bounded memory');
      this.scheduleReconnect();
      return false;
    }
  }

  isConnected(): boolean {
    return mongoose.connection.readyState === 1;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  async close(): Promise<void> {
    this.isShuttingDown = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.isShuttingDown || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.isShuttingDown) void this.connect();
    }, 5000);
    this.reconnectTimer.unref();
  }
}
