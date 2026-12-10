import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { createAgentHub } from "../src/agents/hub.js";
import { createAuditLogger } from "../src/core/audit.js";
import { createAuthService } from "../src/core/auth.js";
import { createRuntimeConfig } from "../src/core/config.js";
import { createUiRouter } from "../src/ui/api.js";
import {
  buildImageCacheKey,
  classifyWorkspaceMedia,
  createImagePreviewCache,
  parseByteRange,
  PREVIEW_TRANSCODE_THRESHOLD_BYTES,
} from "../src/ui/media-preview.js";

const require = createRequire(import.meta.url);

async function makeLargePngBuffer(width = 2000, height = 1200) {
  const [{ default: encodePng, init: initPngEncode }] = await Promise.all([
    import("@jsquash/png/encode.js"),
  ]);
  const pngWasm = await WebAssembly.compile(
    await readFile(require.resolve("@jsquash/png/codec/pkg/squoosh_png_bg.wasm"))
  );
  await initPngEncode(pngWasm);

  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const noise = ((x * 73 + y * 139) ^ (x * y)) & 255;
      data[idx] = (x + noise) & 255;
      data[idx + 1] = (y + (noise >> 1)) & 255;
      data[idx + 2] = (x ^ y ^ noise) & 255;
      data[idx + 3] = x < width / 2 ? 96 : 255;
    }
  }
  return Buffer.from(await encodePng({ data, width, height }));
}

async function makeLargeJpegBuffer(width = 2200, height = 1400) {
  const [{ default: encodeJpeg, init: initJpegEncode }] = await Promise.all([
    import("@jsquash/jpeg/encode.js"),
  ]);
  const jpegWasm = await WebAssembly.compile(
    await readFile(require.resolve("@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm"))
  );
  await initJpegEncode(jpegWasm);

  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const noise = ((x * 97 + y * 193) ^ (x * y)) & 255;
      data[idx] = (x * 3 + noise) & 255;
      data[idx + 1] = (y * 5 + noise) & 255;
      data[idx + 2] = ((x + y) * 2 + noise) & 255;
      data[idx + 3] = 255;
    }
  }
  return Buffer.from(await encodeJpeg({ data, width, height }, { quality: 92 }));
}

async function decodeWebpBuffer(webpBuf) {
  const { default: decodeWebp, init: initWebpDecode } = await import("@jsquash/webp/decode.js");
  const webpWasm = await WebAssembly.compile(
    await readFile(require.resolve("@jsquash/webp/codec/dec/webp_dec.wasm"))
  );
  await initWebpDecode(webpWasm);
  const ab = webpBuf.buffer.slice(webpBuf.byteOffset, webpBuf.byteOffset + webpBuf.byteLength);
  return decodeWebp(ab);
}

test("parseByteRange and classifyWorkspaceMedia handle RFC 9110 ranges and media extensions", () => {
  assert.deepEqual(parseByteRange(undefined, 1000), { type: "none" });
  assert.deepEqual(parseByteRange("bytes=0-99", 1000), { type: "partial", start: 0, end: 99 });
  assert.deepEqual(parseByteRange("bytes=900-5000", 1000), { type: "partial", start: 900, end: 999 });
  assert.deepEqual(parseByteRange("bytes=250-", 1000), { type: "partial", start: 250, end: 999 });
  assert.deepEqual(parseByteRange("bytes=-128", 1000), { type: "partial", start: 872, end: 999 });
  assert.deepEqual(parseByteRange("bytes=-2000", 1000), { type: "partial", start: 0, end: 999 });
  assert.deepEqual(parseByteRange("bytes=1000-1005", 1000), { type: "unsatisfiable" });
  assert.deepEqual(parseByteRange("bytes=500-200", 1000), { type: "unsatisfiable" });
  assert.deepEqual(parseByteRange("bytes=-0", 1000), { type: "unsatisfiable" });
  assert.deepEqual(parseByteRange("bytes=0-0", 0), { type: "unsatisfiable" });
  assert.deepEqual(parseByteRange("items=0-5", 1000), { type: "ignore" });
  assert.deepEqual(parseByteRange("bytes=0-10, 20-30", 1000), { type: "ignore" });

  assert.equal(classifyWorkspaceMedia("photo.PNG").category, "image");
  assert.equal(classifyWorkspaceMedia("photo.PNG").transcodableImage, true);
  assert.equal(classifyWorkspaceMedia("anim.gif").transcodableImage, false);
  assert.equal(classifyWorkspaceMedia("vector.svg").mime, "image/svg+xml");
  assert.equal(classifyWorkspaceMedia("clip.mp4").category, "video");
  assert.equal(classifyWorkspaceMedia("clip.mov").mime, "video/quicktime");
  assert.equal(classifyWorkspaceMedia("song.flac").category, "audio");
  assert.equal(classifyWorkspaceMedia("voice.aac").mime, "audio/aac");
  assert.equal(classifyWorkspaceMedia("movie.mkv").category, "unsupported_media");
  assert.equal(classifyWorkspaceMedia("movie.avi").category, "unsupported_media");
});

test("disk LRU image preview cache enforces byte ceiling and evicts least-recently-used entries", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "localmcp-img-lru-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const cache = createImagePreviewCache({ cacheDir: dir, maxBytes: 2500 });
  const kA = buildImageCacheKey("/tmp/a.png", 1000, 500000, 1600);
  const kB = buildImageCacheKey("/tmp/b.png", 1000, 500000, 1600);
  const kC = buildImageCacheKey("/tmp/c.png", 1000, 500000, 1600);

  await cache.put(kA, Buffer.alloc(1000, 0x41), { originalType: "image/png" });
  await cache.put(kB, Buffer.alloc(1000, 0x42), { originalType: "image/png" });
  // Touch A so B becomes the least-recently-used entry
  const hitA = await cache.get(kA);
  assert.equal(hitA?.buffer?.length, 1000);

  // Inserting C (1000 B) pushes total to 3000 > 2500 -> B must be evicted while A and C remain
  await cache.put(kC, Buffer.alloc(1000, 0x43), { originalType: "image/jpeg" });
  const stats = await cache.stats();
  assert.ok(stats.totalBytes <= 2500);
  assert.equal(stats.entryCount, 2);
  assert.equal(await cache.get(kB), null);
  assert.equal((await cache.get(kA))?.buffer?.[0], 0x41);
  assert.equal((await cache.get(kC))?.buffer?.[0], 0x43);

  // Cold reload from disk preserves surviving entries
  const reloadedCache = createImagePreviewCache({ cacheDir: dir, maxBytes: 2500 });
  assert.equal((await reloadedCache.get(kA))?.buffer?.length, 1000);
  assert.equal((await reloadedCache.get(kC))?.buffer?.length, 1000);
  assert.equal(await reloadedCache.get(kB), null);
});

test("workspace media preview transcodes PNG/JPG > 120KB to WebP with alpha, caches via LRU/ETag, passes through GIF/SVG/small PNG, and streams audio/video via HTTP 206", async (t) => {
  const tempBase = await mkdtemp(path.join(os.tmpdir(), "localmcp-media-e2e-"));
  const allowedRoot = path.join(tempBase, "workspace");
  const outsideDir = path.join(tempBase, "outside");
  const homeDir = path.join(tempBase, "home");
  await Promise.all([
    writeFile(path.join(tempBase, ".keep"), "ok"),
  ]).catch(() => {});
  const { mkdir } = await import("node:fs/promises");
  await mkdir(allowedRoot, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  let router = null;
  let srv = null;
  t.after(async () => {
    if (srv) {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    }
    router?.close();
    await rm(tempBase, { recursive: true, force: true });
  });

  const [largePngBuf, largeJpgBuf] = await Promise.all([
    makeLargePngBuffer(2000, 1200),
    makeLargeJpegBuffer(2200, 1400),
  ]);
  assert.ok(largePngBuf.length > PREVIEW_TRANSCODE_THRESHOLD_BYTES);
  assert.ok(largeJpgBuf.length > PREVIEW_TRANSCODE_THRESHOLD_BYTES);

  const smallPngBuf = await makeLargePngBuffer(48, 48);
  assert.ok(smallPngBuf.length <= PREVIEW_TRANSCODE_THRESHOLD_BYTES);

  // Build a >120KB valid GIF89a header + padded comment/data block so size > 120KB triggers passthrough check
  const gifHeader = Buffer.from("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x00\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;", "latin1");
  const largeGifBuf = Buffer.concat([gifHeader.subarray(0, gifHeader.length - 1), Buffer.alloc(130 * 1024, 0x00), Buffer.from(";")]);
  const svgContent = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><script>window.__xss=1</script><rect width="120" height="80" fill="#dfb053"/></svg>';
  const corruptPngBuf = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(140 * 1024, 0xab),
  ]);
  const mediaBytes = Buffer.from(
    Array.from({ length: 4096 }, (_, i) => (i * 17 + 31) & 255)
  );

  const paths = {
    largePng: path.join(allowedRoot, "alpha-large.png"),
    largeJpg: path.join(allowedRoot, "photo-large.jpg"),
    smallPng: path.join(allowedRoot, "tiny.png"),
    largeGif: path.join(allowedRoot, "anim.gif"),
    svg: path.join(allowedRoot, "diagram.svg"),
    corruptPng: path.join(allowedRoot, "broken.png"),
    mp4: path.join(allowedRoot, "demo.mp4"),
    mp3: path.join(allowedRoot, "track.mp3"),
    mkv: path.join(allowedRoot, "cold.mkv"),
    outsideMp4: path.join(outsideDir, "secret.mp4"),
  };

  await Promise.all([
    writeFile(paths.largePng, largePngBuf),
    writeFile(paths.largeJpg, largeJpgBuf),
    writeFile(paths.smallPng, smallPngBuf),
    writeFile(paths.largeGif, largeGifBuf),
    writeFile(paths.svg, svgContent, "utf8"),
    writeFile(paths.corruptPng, corruptPngBuf),
    writeFile(paths.mp4, mediaBytes),
    writeFile(paths.mp3, mediaBytes),
    writeFile(paths.mkv, mediaBytes),
    writeFile(paths.outsideMp4, mediaBytes),
  ]);

  const config = createRuntimeConfig({
    cwd: allowedRoot,
    env: {
      SECRET_KEY: "media-preview-test-secret",
      CONNECTION_MODE: "tunnel",
      LOCAL_CONTROL_ROOTS: allowedRoot,
      ALLOW_WRITES: "0",
      ALLOW_SHELL: "0",
      ALLOW_AGENTS: "0",
    },
  });
  const auth = createAuthService({ config });
  const audit = createAuditLogger({ auditDir: config.state.auditDir });
  const hub = createAgentHub({
    baseDir: config.state.artifactDir,
    homeDir,
    defaultCwd: allowedRoot,
    getAllowedRoots: () => config.state.allowedRoots,
    resolveAllowedCwd: async (c, opts = {}) =>
      config.resolveAllowedPath(c || allowedRoot, { mustExist: opts.mustExist !== false }),
    audit: (entry) => audit.record(entry),
    providers: new Map(),
  });
  router = createUiRouter({ config, auth, audit, agentHub: hub, homeDir });

  srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const handled = await router.handle(req, res, url);
    if (!handled) res.writeHead(404).end("nope");
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${srv.address().port}`;

  // Unauthenticated access is blocked
  const unauthRes = await fetch(`${origin}/api/ui/workspace/file-raw?path=${encodeURIComponent(paths.mp4)}&mode=raw`);
  assert.equal(unauthRes.status, 401);

  const loginRes = await fetch(`${origin}/api/ui/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "media-preview-test-secret" }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers.get("set-cookie") || "").split(";")[0];

  // 1. Directory listing tags mediaKind
  const listRes = await fetch(`${origin}/api/ui/workspace/files?cwd=${encodeURIComponent(allowedRoot)}`, {
    headers: { Cookie: cookie },
  });
  const listJson = await listRes.json();
  assert.equal(listJson.ok, true);
  assert.equal(listJson.entries.find((e) => e.name === "alpha-large.png")?.mediaKind, "image");
  assert.equal(listJson.entries.find((e) => e.name === "demo.mp4")?.mediaKind, "video");
  assert.equal(listJson.entries.find((e) => e.name === "track.mp3")?.mediaKind, "audio");
  assert.equal(listJson.entries.find((e) => e.name === "cold.mkv")?.mediaKind, "unsupported_media");

  // 2. Large PNG (> 120 KB) -> WebP preview preserving alpha, then cache HIT, then 304 ETag
  const pngMetaRes = await fetch(`${origin}/api/ui/workspace/file?path=${encodeURIComponent(paths.largePng)}`, {
    headers: { Cookie: cookie },
  });
  const pngMeta = await pngMetaRes.json();
  assert.equal(pngMeta.kind, "image");
  assert.equal(pngMeta.willTranscodePreview, true);
  assert.match(pngMeta.previewUrl, /mode=preview&w=1600/);
  assert.match(pngMeta.downloadUrl, /mode=raw&download=1/);

  const pngPrev1 = await fetch(`${origin}${pngMeta.previewUrl}`, { headers: { Cookie: cookie } });
  assert.equal(pngPrev1.status, 200);
  assert.equal(pngPrev1.headers.get("content-type"), "image/webp");
  assert.equal(pngPrev1.headers.get("x-preview-format"), "webp");
  assert.equal(pngPrev1.headers.get("x-original-type"), "image/png");
  assert.equal(Number(pngPrev1.headers.get("x-original-size")), largePngBuf.length);
  assert.equal(pngPrev1.headers.get("x-cache-status"), "MISS");
  const etag1 = pngPrev1.headers.get("etag");
  assert.ok(etag1);
  const webpFromPng = Buffer.from(await pngPrev1.arrayBuffer());
  assert.ok(webpFromPng.length < largePngBuf.length);
  const decodedPngWebp = await decodeWebpBuffer(webpFromPng);
  assert.equal(decodedPngWebp.width, 1600);
  assert.equal(decodedPngWebp.height, 960);
  // Check semi-transparent alpha on left edge vs opaque on right edge
  assert.ok(decodedPngWebp.data[3] >= 80 && decodedPngWebp.data[3] <= 115);
  assert.equal(decodedPngWebp.data[1600 * 4 - 1], 255);

  const pngPrev2 = await fetch(`${origin}${pngMeta.previewUrl}`, { headers: { Cookie: cookie } });
  assert.equal(pngPrev2.status, 200);
  assert.equal(pngPrev2.headers.get("x-cache-status"), "HIT");
  assert.equal(pngPrev2.headers.get("etag"), etag1);
  assert.deepEqual(Buffer.from(await pngPrev2.arrayBuffer()), webpFromPng);

  const pngPrev304 = await fetch(`${origin}${pngMeta.previewUrl}`, {
    headers: { Cookie: cookie, "If-None-Match": etag1 },
  });
  assert.equal(pngPrev304.status, 304);

  // Raw view & lossless attachment download
  const pngRawRes = await fetch(`${origin}${pngMeta.rawUrl}`, { headers: { Cookie: cookie } });
  assert.equal(pngRawRes.status, 200);
  assert.equal(pngRawRes.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await pngRawRes.arrayBuffer()), largePngBuf);

  const pngDlRes = await fetch(`${origin}${pngMeta.downloadUrl}`, { headers: { Cookie: cookie } });
  assert.equal(pngDlRes.status, 200);
  assert.match(pngDlRes.headers.get("content-disposition") || "", /^attachment;/);
  assert.deepEqual(Buffer.from(await pngDlRes.arrayBuffer()), largePngBuf);

  // 3. Large JPG (> 120 KB) -> resized WebP preview
  const jpgPrev = await fetch(
    `${origin}/api/ui/workspace/file-raw?path=${encodeURIComponent(paths.largeJpg)}&mode=preview&w=1600`,
    { headers: { Cookie: cookie } }
  );
  assert.equal(jpgPrev.status, 200);
  assert.equal(jpgPrev.headers.get("content-type"), "image/webp");
  assert.equal(jpgPrev.headers.get("x-original-type"), "image/jpeg");
  const decodedJpgWebp = await decodeWebpBuffer(Buffer.from(await jpgPrev.arrayBuffer()));
  assert.equal(decodedJpgWebp.width, 1600);
  assert.equal(decodedJpgWebp.height, 1018);

  // 4. GIF, SVG, and <=120KB PNG passthrough + SVG sandbox CSP
  const smallPrev = await fetch(
    `${origin}/api/ui/workspace/file-raw?path=${encodeURIComponent(paths.smallPng)}&mode=preview&w=1600`,
    { headers: { Cookie: cookie } }
  );
  assert.equal(smallPrev.status, 200);
  assert.equal(smallPrev.headers.get("content-type"), "image/png");
  assert.equal(smallPrev.headers.get("x-preview-format"), "png");
  assert.deepEqual(Buffer.from(await smallPrev.arrayBuffer()), smallPngBuf);

  const gifPrev = await fetch(
    `${origin}/api/ui/workspace/file-raw?path=${encodeURIComponent(paths.largeGif)}&mode=preview&w=1600`,
    { headers: { Cookie: cookie } }
  );
  assert.equal(gifPrev.status, 200);
  assert.equal(gifPrev.headers.get("content-type"), "image/gif");
  assert.equal(gifPrev.headers.get("x-preview-format"), "gif");
  assert.deepEqual(Buffer.from(await gifPrev.arrayBuffer()), largeGifBuf);

  const svgPrev = await fetch(
    `${origin}/api/ui/workspace/file-raw?path=${encodeURIComponent(paths.svg)}&mode=preview&w=1600`,
    { headers: { Cookie: cookie } }
  );
  assert.equal(svgPrev.status, 200);
  assert.match(svgPrev.headers.get("content-type") || "", /^image\/svg\+xml/);
  assert.match(svgPrev.headers.get("content-security-policy") || "", /sandbox/);
  assert.equal(await svgPrev.text(), svgContent);

  // 5. Corrupt PNG (> 120 KB) falls back cleanly to original bytes without 500 error
  const corruptPrev = await fetch(
    `${origin}/api/ui/workspace/file-raw?path=${encodeURIComponent(paths.corruptPng)}&mode=preview&w=1600`,
    { headers: { Cookie: cookie } }
  );
  assert.equal(corruptPrev.status, 200);
  assert.equal(corruptPrev.headers.get("x-preview-fallback"), "1");
  assert.deepEqual(Buffer.from(await corruptPrev.arrayBuffer()), corruptPngBuf);

  // 6. Video, Audio, and unsupported container classification + HTTP 206 Range streaming
  const mp4Meta = await (
    await fetch(`${origin}/api/ui/workspace/file?path=${encodeURIComponent(paths.mp4)}`, {
      headers: { Cookie: cookie },
    })
  ).json();
  assert.equal(mp4Meta.kind, "video");
  assert.equal(mp4Meta.mime, "video/mp4");

  const mp3Meta = await (
    await fetch(`${origin}/api/ui/workspace/file?path=${encodeURIComponent(paths.mp3)}`, {
      headers: { Cookie: cookie },
    })
  ).json();
  assert.equal(mp3Meta.kind, "audio");
  assert.equal(mp3Meta.mime, "audio/mpeg");

  const mkvMeta = await (
    await fetch(`${origin}/api/ui/workspace/file?path=${encodeURIComponent(paths.mkv)}`, {
      headers: { Cookie: cookie },
    })
  ).json();
  assert.equal(mkvMeta.kind, "download");
  assert.equal(mkvMeta.reason, "unsupported_media");
  assert.equal(mkvMeta.mediaFormat, "MKV");

  const rangeRes1 = await fetch(`${origin}${mp4Meta.streamUrl}`, {
    headers: { Cookie: cookie, Range: "bytes=0-127" },
  });
  assert.equal(rangeRes1.status, 206);
  assert.equal(rangeRes1.headers.get("accept-ranges"), "bytes");
  assert.equal(rangeRes1.headers.get("content-type"), "video/mp4");
  assert.equal(rangeRes1.headers.get("content-range"), `bytes 0-127/${mediaBytes.length}`);
  assert.equal(rangeRes1.headers.get("content-length"), "128");
  assert.deepEqual(Buffer.from(await rangeRes1.arrayBuffer()), mediaBytes.subarray(0, 128));

  const rangeRes2 = await fetch(`${origin}${mp3Meta.streamUrl}`, {
    headers: { Cookie: cookie, Range: "bytes=1024-1535" },
  });
  assert.equal(rangeRes2.status, 206);
  assert.equal(rangeRes2.headers.get("content-type"), "audio/mpeg");
  assert.equal(rangeRes2.headers.get("content-range"), `bytes 1024-1535/${mediaBytes.length}`);
  assert.deepEqual(Buffer.from(await rangeRes2.arrayBuffer()), mediaBytes.subarray(1024, 1536));

  const suffixRangeRes = await fetch(`${origin}${mp4Meta.streamUrl}`, {
    headers: { Cookie: cookie, Range: "bytes=-64" },
  });
  assert.equal(suffixRangeRes.status, 206);
  assert.equal(
    suffixRangeRes.headers.get("content-range"),
    `bytes ${mediaBytes.length - 64}-${mediaBytes.length - 1}/${mediaBytes.length}`
  );
  assert.deepEqual(Buffer.from(await suffixRangeRes.arrayBuffer()), mediaBytes.subarray(mediaBytes.length - 64));

  const headRangeRes = await fetch(`${origin}${mp4Meta.streamUrl}`, {
    method: "HEAD",
    headers: { Cookie: cookie, Range: "bytes=0-15" },
  });
  assert.equal(headRangeRes.status, 206);
  assert.equal(headRangeRes.headers.get("content-length"), "16");
  assert.equal((await headRangeRes.arrayBuffer()).byteLength, 0);

  const oobRes = await fetch(`${origin}${mp4Meta.streamUrl}`, {
    headers: { Cookie: cookie, Range: "bytes=99999999-" },
  });
  assert.equal(oobRes.status, 416);
  assert.equal(oobRes.headers.get("content-range"), `bytes */${mediaBytes.length}`);

  const outsideRes = await fetch(
    `${origin}/api/ui/workspace/file-raw?path=${encodeURIComponent(paths.outsideMp4)}&mode=raw`,
    { headers: { Cookie: cookie } }
  );
  assert.equal(outsideRes.status, 403);
});
