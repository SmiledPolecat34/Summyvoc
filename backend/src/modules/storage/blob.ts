import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../../config/env.js';
import { logger } from '../../shared/core.js';

/**
 * Stockage durable de l'audio source (Cloudflare R2, compatible S3).
 *
 * Le disque de Render est éphémère : sans cela, un redémarrage, un déploiement ou une mise en veille efface l'audio avant
 * la fin de la transcription. Une fois la transcription terminée, l'audio reste disponible (écoute/téléchargement) pendant
 * `AUDIO_RETENTION_DAYS` jours au plus (7), puis il est supprimé ; l'utilisateur peut le supprimer quand il veut, et il l'est
 * aussi avec l'enregistrement (voir `removeRecordingDir`). La règle de cycle de vie du bucket applique la même durée.
 *
 * Tout est optionnel : sans variables R2_*, rien ne change (disque local seul). Une panne de R2 n'interrompt jamais un
 * traitement : la sauvegarde est un filet de sécurité, jamais un point de passage obligé.
 */
export interface BlobStore {
  put(key: string, source: string | Buffer): Promise<void>;
  /** Télécharge l'objet dans un fichier ; `false` s'il n'existe pas. */
  get(key: string, dest: string): Promise<boolean>;
  read(key: string): Promise<Buffer | null>;
  exists(key: string): Promise<boolean>;
  list(prefix: string): Promise<string[]>;
  /** Comme `list`, avec la taille de chaque objet (mesure du stockage utilisé). */
  listSizes(prefix: string): Promise<{ key: string; size: number; modified: number }[]>;
  /** Adresse de téléchargement directe (courte durée) : le fichier ne transite pas par le serveur. */
  signedUrl(key: string, opts: { filename: string; ttlSec: number }): Promise<string>;
  removePrefix(prefix: string): Promise<void>;
}

const isMissing = (e: unknown) => {
  const x = e as { name?: string; $metadata?: { httpStatusCode?: number } };
  return x.name === 'NoSuchKey' || x.name === 'NotFound' || x.$metadata?.httpStatusCode === 404;
};

function s3Store(): BlobStore | null {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_ENDPOINT } = env;
  if (!R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET || !(R2_ENDPOINT || R2_ACCOUNT_ID)) return null;
  const client = new S3Client({
    region: 'auto',
    endpoint: R2_ENDPOINT ?? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    // R2 n'accepte pas les sommes de contrôle ajoutées par défaut par les versions récentes du SDK.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const Bucket = R2_BUCKET;
  const listSizes = async (prefix: string) => {
    const objects: { key: string; size: number; modified: number }[] = [];
    let token: string | undefined;
    do {
      const out = await client.send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }));
      for (const o of out.Contents ?? []) if (o.Key) objects.push({ key: o.Key, size: o.Size ?? 0, modified: o.LastModified?.getTime() ?? Date.now() });
      token = out.IsTruncated ? out.NextContinuationToken : undefined;
    } while (token);
    return objects;
  };
  const list = async (prefix: string) => (await listSizes(prefix)).map((o) => o.key);
  return {
    async put(key, source) {
      const Body = typeof source === 'string' ? createReadStream(source) : source;
      await new Upload({ client, params: { Bucket, Key: key, Body }, queueSize: 3, partSize: 8 * 1024 * 1024 }).done();
    },
    async get(key, dest) {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket, Key: key }));
        await mkdir(dirname(dest), { recursive: true });
        await pipeline(out.Body as Readable, createWriteStream(dest));
        return true;
      } catch (e) {
        if (isMissing(e)) return false;
        throw e;
      }
    },
    async read(key) {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket, Key: key }));
        return Buffer.from(await out.Body!.transformToByteArray());
      } catch (e) {
        if (isMissing(e)) return null;
        throw e;
      }
    },
    async exists(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket, Key: key }));
        return true;
      } catch (e) {
        if (isMissing(e)) return false;
        throw e;
      }
    },
    list,
    listSizes,
    async signedUrl(key, { filename, ttlSec }) {
      // Téléchargement direct depuis R2 : le transfert sortant de R2 est gratuit, et seule une lecture (classe B) est comptée.
      const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
      const disposition = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
      return getSignedUrl(client, new GetObjectCommand({ Bucket, Key: key, ResponseContentDisposition: disposition }), { expiresIn: ttlSec });
    },
    async removePrefix(prefix) {
      const keys = await list(prefix);
      for (let i = 0; i < keys.length; i += 1000) {
        await client.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } }));
      }
    },
  };
}

let store: BlobStore | null | undefined;
const getStore = () => (store === undefined ? (store = s3Store()) : store);
/** Remplace le stockage (tests) ; `null` le désactive. */
export const setBlobStore = (s: BlobStore | null) => { store = s; usageCache = null; };
export const blobEnabled = () => Boolean(getStore());

const safeId = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, '');
const prefixOf = (recordingId: string) => `recordings/${safeId(recordingId)}/`;
const keyOf = (recordingId: string, name: string) => `${prefixOf(recordingId)}${name}`;
const chunkKey = (recordingId: string, index: number) => keyOf(recordingId, `chunks/${String(index).padStart(8, '0')}`);

const warn = (what: string, recordingId: string, e: unknown) => logger.warn({ recordingId, err: (e as Error).message?.slice(0, 200) }, `object storage: ${what}`);

/* ------------------------------ mesure du stockage utilisé ------------------------------ */
const USAGE_TTL_MS = 30_000;
export type AudioUsage = { bytes: number; /** Date (ms) de la dernière écriture d'un objet de l'enregistrement. */ modified: number };
let usageCache: { at: number; map: Map<string, AudioUsage> } | null = null;

/**
 * Octets conservés dans le stockage durable, par enregistrement (mesure mise en cache 30 s : un listage coûte une opération R2).
 * `null` si le stockage n'est pas configuré ou injoignable.
 */
export async function cloudUsage(fresh = false): Promise<Map<string, AudioUsage> | null> {
  const s = getStore();
  if (!s) return null;
  if (!fresh && usageCache && Date.now() - usageCache.at < USAGE_TTL_MS) return usageCache.map;
  try {
    const map = new Map<string, AudioUsage>();
    for (const { key, size, modified } of await s.listSizes('recordings/')) {
      const id = key.split('/')[1];
      if (!id) continue;
      const cur = map.get(id);
      map.set(id, { bytes: (cur?.bytes ?? 0) + size, modified: Math.max(cur?.modified ?? 0, modified) });
    }
    usageCache = { at: Date.now(), map };
    return map;
  } catch (e) {
    warn('mesure du stockage impossible', '-', e);
    return null;
  }
}

/** Copie l'audio source dans le stockage durable (sans effet s'il y est déjà ou si le stockage n'est pas configuré). */
export async function backupSource(recordingId: string, sourcePath: string): Promise<void> {
  const s = getStore();
  if (!s) return;
  try {
    const key = keyOf(recordingId, basename(sourcePath));
    if (!(await s.exists(key))) {
      await s.put(key, sourcePath);
      usageCache = null;
    }
  } catch (e) {
    warn('sauvegarde de l’audio impossible', recordingId, e);
  }
}

/** Sauvegarde un segment d'un enregistrement en direct (le fichier local peut disparaître avant la fin de la séance). */
export async function backupChunk(recordingId: string, index: number, data: Buffer): Promise<void> {
  const s = getStore();
  if (!s) return;
  await s.put(chunkKey(recordingId, index), data).catch((e) => warn('sauvegarde d’un segment impossible', recordingId, e));
}

/**
 * Recrée le fichier source local depuis le stockage durable : l'objet complet s'il existe, sinon (enregistrement en direct)
 * les segments remis bout à bout. `false` s'il n'y a rien à restaurer.
 */
export async function restoreSource(recordingId: string, sourcePath: string): Promise<boolean> {
  const s = getStore();
  if (!s) return false;
  try {
    if (await s.get(keyOf(recordingId, basename(sourcePath)), sourcePath)) return true;
    const chunks = (await s.list(keyOf(recordingId, 'chunks/'))).sort();
    if (!chunks.length || basename(sourcePath) !== 'live.webm') return false;
    await mkdir(dirname(sourcePath), { recursive: true });
    await writeFile(sourcePath, '');
    for (const key of chunks) {
      const part = await s.read(key);
      if (!part) throw new Error(`segment manquant : ${key}`);
      await appendFile(sourcePath, part);
    }
    return true;
  } catch (e) {
    await rm(sourcePath, { force: true }).catch(() => undefined); // jamais de fichier restauré à moitié
    warn('restauration de l’audio impossible', recordingId, e);
    return false;
  }
}

/** L'audio peut-il être retrouvé dans le stockage durable ? */
export async function blobAvailable(recordingId: string, sourcePath: string): Promise<boolean> {
  const s = getStore();
  if (!s) return false;
  try {
    return (await s.exists(keyOf(recordingId, basename(sourcePath)))) || (basename(sourcePath) === 'live.webm' && (await s.list(keyOf(recordingId, 'chunks/'))).length > 0);
  } catch {
    return false;
  }
}

/**
 * Fin de transcription : l'audio complet est conservé (écoute, téléchargement, 7 jours au plus) ; les segments d'un
 * enregistrement en direct, devenus inutiles, sont supprimés pour ne pas stocker le son en double.
 */
export async function finishAudio(recordingId: string): Promise<void> {
  const s = getStore();
  if (!s) return;
  try {
    // On ne supprime les segments que si l'audio complet est bien à l'abri (sinon ils restent le seul filet).
    const keys = await s.list(prefixOf(recordingId));
    const chunkPrefix = keyOf(recordingId, 'chunks/');
    if (keys.some((k) => !k.startsWith(chunkPrefix))) await s.removePrefix(chunkPrefix);
  } catch (e) {
    warn('nettoyage des segments impossible', recordingId, e);
  }
  usageCache = null;
}

/** Clé de l'audio complet d'un enregistrement (hors segments), ou `null` s'il n'est pas conservé. */
async function audioKey(recordingId: string): Promise<string | null> {
  const s = getStore();
  if (!s) return null;
  const chunkPrefix = keyOf(recordingId, 'chunks/');
  return (await s.list(prefixOf(recordingId))).find((k) => !k.startsWith(chunkPrefix)) ?? null;
}

/** Adresse de téléchargement directe de l'audio conservé (valable 2 minutes), ou `null` s'il n'existe plus. */
export async function audioDownloadUrl(recordingId: string, title: string): Promise<string | null> {
  const s = getStore();
  const key = await audioKey(recordingId).catch(() => null);
  if (!s || !key) return null;
  const ext = key.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase() ?? 'audio';
  const base = title.replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 120) || 'enregistrement';
  return s.signedUrl(key, { filename: `${base}.${ext}`, ttlSec: 120 });
}

/** Supprime tout ce qui concerne l'enregistrement (fin de traitement, suppression, remplacement du fichier). */
export async function removeRecordingBlobs(recordingId: string): Promise<void> {
  const s = getStore();
  if (!s) return;
  await s.removePrefix(prefixOf(recordingId)).catch((e) => warn('suppression impossible', recordingId, e));
  usageCache = null;
}
