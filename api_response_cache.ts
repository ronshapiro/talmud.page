import * as express from "express";
import {promisify} from "util";
import * as zlib from "zlib";

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

export const GZIP_CACHE_MAX_BYTES = 50 * 1e6; // 50MB of gzipped JSON buffers
export const GZIP_COMPRESSION_LEVEL = 1;

export interface CachedJsonResponse {
  readonly gzippedJson: Buffer;
  readonly statusCode: number;
}

export async function gzipJson(value: unknown): Promise<Buffer> {
  const jsonBuffer = Buffer.from(JSON.stringify(value), "utf8");
  return gzipAsync(jsonBuffer, {level: GZIP_COMPRESSION_LEVEL});
}

export async function gunzipJsonBuffer(gzippedBuffer: Buffer): Promise<Buffer> {
  return gunzipAsync(gzippedBuffer);
}

export async function gunzipJson<T>(gzippedBuffer: Buffer): Promise<T> {
  const uncompressedBuffer = await gunzipJsonBuffer(gzippedBuffer);
  return JSON.parse(uncompressedBuffer.toString("utf8")) as T;
}

export async function sendCachedJsonResponse(
  request: express.Request,
  response: express.Response,
  cached: CachedJsonResponse,
): Promise<express.Response> {
  response.setHeader("Vary", "Accept-Encoding");
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  if (request.acceptsEncodings("gzip")) {
    response.setHeader("Content-Encoding", "gzip");
    return response.status(cached.statusCode).send(cached.gzippedJson);
  }
  const uncompressedBuffer = await gunzipJsonBuffer(cached.gzippedJson);
  return response.status(cached.statusCode).send(uncompressedBuffer);
}
