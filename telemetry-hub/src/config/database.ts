import mongoose from 'mongoose';
import { config } from './environment.js';
import type { PersistenceStatus } from '../types/telemetry.types.js';
import { createChildLogger } from '../utils/logger.js';

const log = createChildLogger('DatabaseManager');

export class DatabaseManager {
  private reconnectTimer: NodeJS.Timeout | null = null;
  private isShuttingDown = false;
  private lastError: string | null = null;
  private onConnectedCallbacks: Array<() => Promise<void> | void> = [];
  private bufferStatsProvider: () => { bufferedWrites: number; droppedWrites: number } = () => ({
    bufferedWrites: 0,
    droppedWrites: 0
  });

  constructor(
    private readonly mongoUri = config.mongoUri,
    private readonly connectTimeoutMs = config.mongoConnectTimeoutMs,
    private readonly retryIntervalMs = config.mongoRetryIntervalMs
  ) {
    mongoose.connection.on('connected', () => {
      this.lastError = null;
      log.info({ mongoUri: maskMongoUri(this.mongoUri) }, 'Connected to MongoDB');
      void this.notifyConnected();
    });

    mongoose.connection.on('reconnected', () => {
      this.lastError = null;
      log.info('Reconnected to MongoDB');
      void this.notifyConnected();
    });

    mongoose.connection.on('disconnected', () => {
      if (!this.isShuttingDown) {
        log.warn('MongoDB disconnected; switching persistence to bounded buffer mode and scheduling reconnect');
        this.scheduleReconnect();
      }
    });

    mongoose.connection.on('error', (err: Error) => {
      this.lastError = err.message;
      log.error({ err: err.message }, 'MongoDB connection error');
    });
  }

  setBufferStatsProvider(provider: () => { bufferedWrites: number; droppedWrites: number }): void {
    this.bufferStatsProvider = provider;
  }

  onConnected(callback: () => Promise<void> | void): void {
    this.onConnectedCallbacks.push(callback);
  }

  async connect(): Promise<boolean> {
    if (this.isConnected()) {
      return true;
    }

    try {
      await mongoose.connect(this.mongoUri, {
        serverSelectionTimeoutMS: this.connectTimeoutMs,
        connectTimeoutMS: this.connectTimeoutMs,
        maxPoolSize: 10
      });
      this.clearReconnectTimer();
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      log.warn(
        { err: this.lastError, retryIntervalMs: this.retryIntervalMs },
        'Initial MongoDB connection unavailable; Telemetry Hub continues in degraded monitoring mode'
      );
      this.scheduleReconnect();
      return false;
    }
  }

  isConnected(): boolean {
    return mongoose.connection.readyState === 1;
  }

  getStatus(): PersistenceStatus {
    const readyState = mongoose.connection.readyState;
    const stateMap: Record<number, PersistenceStatus['state']> = {
      0: 'disconnected',
      1: 'connected',
      2: 'connecting',
      3: 'disconnecting'
    };
    const state = stateMap[readyState] ?? 'disconnected';
    const connected = readyState === 1;
    const stats = this.bufferStatsProvider();

    return {
      mongoConnected: connected,
      state,
      bufferedWrites: stats.bufferedWrites,
      droppedWrites: stats.droppedWrites,
      lastError: this.lastError,
      degradedMode: !connected
    };
  }

  async close(): Promise<void> {
    this.isShuttingDown = true;
    this.clearReconnectTimer();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
      log.info('Disconnected cleanly from MongoDB');
    }
  }

  private scheduleReconnect(): void {
    if (this.isShuttingDown || this.reconnectTimer !== null) {
      return;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.isShuttingDown && !this.isConnected()) {
        void this.connect();
      }
    }, this.retryIntervalMs);
    this.reconnectTimer.unref();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async notifyConnected(): Promise<void> {
    for (const cb of this.onConnectedCallbacks) {
      try {
        await cb();
      } catch (err) {
        log.error({ err: err instanceof Error ? err.message : String(err) }, 'Error in onConnected callback');
      }
    }
  }
}

function maskMongoUri(uri: string): string {
  return uri.replace(/\/\/([^:@/]+):([^@/]+)@/, '//$1:***@');
}
