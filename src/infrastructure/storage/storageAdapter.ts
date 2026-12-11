import { v2 as cloudinary } from 'cloudinary';
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import crypto from 'node:crypto';
import { env } from '../../config/env';

export type StorageProvider = 'cloudinary' | 'r2';

export interface UploadedFileResult {
  provider: StorageProvider;
  url: string;
  publicId: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
}

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
  'image/svg+xml',
  'application/pdf',
]);

function matchesMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 4) return false;
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  }
  if (mimeType === 'image/gif') {
    return buffer.subarray(0, 3).toString('ascii') === 'GIF';
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (mimeType === 'image/avif') {
    return buffer.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  if (mimeType === 'application/pdf') {
    return buffer.subarray(0, 4).toString('ascii') === '%PDF';
  }
  if (mimeType === 'image/svg+xml') {
    const head = buffer.subarray(0, 256).toString('utf8').toLowerCase();
    return head.includes('<svg') && !head.includes('<script');
  }
  return false;
}

function configureCloudinary() {
  if (env.storage.cloudinary.cloudName && env.storage.cloudinary.apiKey && env.storage.cloudinary.apiSecret) {
    cloudinary.config({
      cloud_name: env.storage.cloudinary.cloudName,
      api_key: env.storage.cloudinary.apiKey,
      api_secret: env.storage.cloudinary.apiSecret,
      secure: true,
    });
    return true;
  }
  return false;
}

function getR2Client(): S3Client | null {
  const { accountId, accessKeyId, secretAccessKey, endpoint } = env.storage.r2;
  if (!accessKeyId || !secretAccessKey || (!accountId && !endpoint)) {
    return null;
  }
  return new S3Client({
    region: 'auto',
    endpoint: endpoint || `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
  });
}

export async function uploadMediaBuffer(options: {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
  folder?: string;
  preferredProvider?: StorageProvider;
}): Promise<UploadedFileResult> {
  const { buffer, originalName, mimeType, folder = 'general', preferredProvider } = options;

  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new Error(`Unsupported file type: ${mimeType}`);
  }
  if (!matchesMagicBytes(buffer, mimeType)) {
    throw new Error('File content does not match declared MIME type');
  }

  const maxBytes = env.storage.maxUploadSizeMb * 1024 * 1024;
  if (buffer.length > maxBytes) {
    throw new Error(`File exceeds maximum upload limit of ${env.storage.maxUploadSizeMb}MB`);
  }

  const provider = preferredProvider || env.storage.provider;
  const safeExt = (originalName.split('.').pop() || 'bin').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const uniqueName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${safeExt}`;

  if (provider === 'r2') {
    const r2 = getR2Client();
    if (!r2 || !env.storage.r2.bucketName) {
      throw new Error('Cloudflare R2 credentials are not configured');
    }
    const key = `${folder}/${uniqueName}`;
    await r2.send(
      new PutObjectCommand({
        Bucket: env.storage.r2.bucketName,
        Key: key,
        Body: buffer,
        ContentType: mimeType,
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );
    const base = env.storage.r2.publicBaseUrl.replace(/\/$/, '');
    return {
      provider: 'r2',
      url: base ? `${base}/${key}` : key,
      publicId: key,
      mimeType,
      sizeBytes: buffer.length,
    };
  }

  // Default: Cloudinary
  if (!configureCloudinary()) {
    throw new Error('Cloudinary credentials are not configured');
  }

  const uploaded = await new Promise<{
    secure_url: string;
    public_id: string;
    width?: number;
    height?: number;
  }>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: `${env.storage.cloudinary.folder}/${folder}`,
        resource_type: mimeType === 'application/pdf' ? 'raw' : 'image',
        use_filename: false,
        unique_filename: true,
      },
      (error, result) => {
        if (error || !result) {
          reject(error || new Error('Cloudinary upload failed'));
          return;
        }
        resolve(result);
      }
    );
    stream.end(buffer);
  });

  return {
    provider: 'cloudinary',
    url: uploaded.secure_url,
    publicId: uploaded.public_id,
    mimeType,
    sizeBytes: buffer.length,
    width: uploaded.width,
    height: uploaded.height,
  };
}

export async function deleteMediaAsset(provider: StorageProvider, publicId: string): Promise<void> {
  if (!publicId) return;
  if (provider === 'r2') {
    const r2 = getR2Client();
    if (!r2 || !env.storage.r2.bucketName) return;
    await r2.send(
      new DeleteObjectCommand({
        Bucket: env.storage.r2.bucketName,
        Key: publicId,
      })
    );
    return;
  }
  if (configureCloudinary()) {
    await cloudinary.uploader.destroy(publicId);
  }
}

export function getStorageHealth() {
  return {
    defaultProvider: env.storage.provider,
    cloudinaryConfigured: Boolean(
      env.storage.cloudinary.cloudName &&
        env.storage.cloudinary.apiKey &&
        env.storage.cloudinary.apiSecret
    ),
    r2Configured: Boolean(
      env.storage.r2.accessKeyId &&
        env.storage.r2.secretAccessKey &&
        env.storage.r2.bucketName
    ),
  };
}
