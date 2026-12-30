import * as express from "express";
import {
  gunzipJson,
  gunzipJsonBuffer,
  gzipJson,
  sendCachedJsonResponse,
} from "../api_response_cache";

function createFakeResponse() {
  const headers: Record<string, string> = {};
  let statusCode: number | undefined;
  let sentBody: unknown;

  const response = {
    setHeader(name: string, value: string) {
      headers[name] = value;
      return response;
    },
    status(code: number) {
      statusCode = code;
      return response;
    },
    send(body: unknown) {
      sentBody = body;
      return response;
    },
  };

  return {
    response: response as unknown as express.Response,
    headers,
    getStatusCode: () => statusCode,
    getSentBody: () => sentBody,
  };
}

function createFakeRequest(acceptsGzip: boolean): express.Request {
  return {
    acceptsEncodings: (encoding: string) => (acceptsGzip && encoding === "gzip" ? "gzip" : false),
  } as unknown as express.Request;
}

test("gzipJson and gunzipJson round-trip compact JSON including Hebrew text", async () => {
  const payload = {
    ref: "Berakhot 2a",
    hebrew: "מאימתי קורין את שמע בערבין ".repeat(50),
    segments: [{english: "From when may one recite Shema in the evening?"}],
  };

  const gzipped = await gzipJson(payload);
  const uncompressedBuffer = await gunzipJsonBuffer(gzipped);
  expect(uncompressedBuffer.toString("utf8")).toBe(JSON.stringify(payload));
  expect(gzipped.length).toBeLessThan(uncompressedBuffer.length);
  expect(await gunzipJson(gzipped)).toEqual(payload);
});

test("sendCachedJsonResponse sends gzipped buffer directly when client accepts gzip", async () => {
  const payload = {ref: "Berakhot 2a", value: "שמע"};
  const gzippedJson = await gzipJson(payload);
  const fakeResponse = createFakeResponse();

  await sendCachedJsonResponse(
    createFakeRequest(true),
    fakeResponse.response,
    {gzippedJson, statusCode: 200},
  );

  expect(fakeResponse.getStatusCode()).toBe(200);
  expect(fakeResponse.headers["Content-Encoding"]).toBe("gzip");
  expect(fakeResponse.headers["Content-Type"]).toBe("application/json; charset=utf-8");
  expect(fakeResponse.headers.Vary).toBe("Accept-Encoding");
  expect(fakeResponse.getSentBody()).toBe(gzippedJson);
});

test("sendCachedJsonResponse gunzips buffer when client does not accept gzip", async () => {
  const payload = {ref: "Berakhot 2a", value: "שמע"};
  const gzippedJson = await gzipJson(payload);
  const fakeResponse = createFakeResponse();

  await sendCachedJsonResponse(
    createFakeRequest(false),
    fakeResponse.response,
    {gzippedJson, statusCode: 200},
  );

  expect(fakeResponse.getStatusCode()).toBe(200);
  expect(fakeResponse.headers["Content-Encoding"]).toBeUndefined();
  expect(fakeResponse.headers["Content-Type"]).toBe("application/json; charset=utf-8");
  expect(fakeResponse.headers.Vary).toBe("Accept-Encoding");
  expect((fakeResponse.getSentBody() as Buffer).toString("utf8")).toBe(JSON.stringify(payload));
});
