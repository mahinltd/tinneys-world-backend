import mongoose from 'mongoose';
import { env } from '../../config/env';

let primaryConnected = false;
let readReplicaConnection: mongoose.Connection | null = null;
let lastConnectionError: string | null = null;

export async function connectMongoDB(): Promise<void> {
  if (!env.mongodb.uri) {
    lastConnectionError = 'MONGODB_URI is not configured in environment';
    console.warn('[MongoDB] MONGODB_URI not set. Server running in unconfigured-DB mode.');
    return;
  }

  try {
    mongoose.set('strictQuery', true);

    await mongoose.connect(env.mongodb.uri, {
      maxPoolSize: env.mongodb.poolSize,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 8000,
      socketTimeoutMS: 45000,
    });

    primaryConnected = true;
    lastConnectionError = null;
    console.log('[MongoDB] Primary database connected.');

    mongoose.connection.on('disconnected', () => {
      primaryConnected = false;
      console.warn('[MongoDB] Primary connection disconnected.');
    });

    mongoose.connection.on('reconnected', () => {
      primaryConnected = true;
      lastConnectionError = null;
      console.log('[MongoDB] Primary connection reconnected.');
    });

    // Optional Read Replica connection for horizontal scaling
    if (env.mongodb.readReplicaUri) {
      readReplicaConnection = mongoose.createConnection(env.mongodb.readReplicaUri, {
        maxPoolSize: env.mongodb.poolSize,
        readPreference: 'secondaryPreferred',
      });
      readReplicaConnection.on('connected', () => {
        console.log('[MongoDB] Read replica connected.');
      });
    }
  } catch (err) {
    primaryConnected = false;
    lastConnectionError = err instanceof Error ? err.message : 'Unknown MongoDB error';
    console.error('[MongoDB] Connection failed:', lastConnectionError);
  }
}

export async function disconnectMongoDB(): Promise<void> {
  if (readReplicaConnection) {
    await readReplicaConnection.close();
    readReplicaConnection = null;
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  primaryConnected = false;
}

export function isMongoConnected(): boolean {
  return mongoose.connection.readyState === 1;
}

export function getMongoHealth() {
  return {
    connected: isMongoConnected(),
    readyState: mongoose.connection.readyState,
    readReplicaConfigured: Boolean(env.mongodb.readReplicaUri),
    readReplicaConnected: readReplicaConnection?.readyState === 1,
    configured: Boolean(env.mongodb.uri),
    lastError: lastConnectionError,
    primaryFlag: primaryConnected,
  };
}
