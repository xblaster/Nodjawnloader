import { validateTargetUrl, SecurityError } from './ssrf-guard.js';

const DEFAULT_MAX_SIZE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB
const MAX_REDIRECTS = 10;
const SCRIPT_EXTENSIONS = new Set(['.php', '.cgi', '.asp', '.aspx', '.jsp', '.do']);

/**
 * Normalizes specialized download manager URLs (such as Eclipse download.php, Apache mirrors, etc.)
 * by adding parameters that force immediate direct HTTP redirects instead of HTML landing pages.
 *
 * @param {string} rawUrl
 * @returns {string} Normalized URL
 */
export function normalizeDownloadUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl.trim());

    // Eclipse download.php: when ?file= is present and r parameter is missing,
    // adding &r=1 causes Eclipse to immediately issue a 302 redirect to the nearest mirror.
    if (parsed.pathname.endsWith('download.php') && parsed.searchParams.has('file') && !parsed.searchParams.has('r')) {
      parsed.searchParams.set('r', '1');
      return parsed.toString();
    }

    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Extracts filename from Content-Disposition header, URL query parameters, or URL pathname.
 * Handles download scripts where the target filename is passed via query string (e.g., ?file=/path/to/app.exe).
 *
 * @param {string | null} contentDisposition
 * @param {URL} parsedUrl
 * @returns {string}
 */
export function extractFilename(contentDisposition, parsedUrl) {
  // 1. Content-Disposition header (RFC 5987 / standard)
  if (contentDisposition) {
    const utf8Match = contentDisposition.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
    if (utf8Match && utf8Match[1]) {
      return decodeURIComponent(utf8Match[1].trim());
    }

    const standardMatch = contentDisposition.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
    if (standardMatch) {
      const name = standardMatch[1] || standardMatch[2];
      if (name) return name.trim();
    }
  }

  // 2. Query parameters that commonly specify the target file in download scripts
  const fileQueryParams = ['file', 'filename', 'f', 'path', 'download', 'attachment', 'item', 'target'];
  for (const param of fileQueryParams) {
    const val = parsedUrl.searchParams.get(param);
    if (val) {
      const decoded = decodeURIComponent(val.trim());
      const segments = decoded.split(/[/\\]/).filter(Boolean);
      const last = segments.pop()?.split('?')[0];
      if (last && last.includes('.')) {
        return last;
      }
    }
  }

  // 3. Fallback to URL pathname
  const pathname = parsedUrl.pathname || '';
  const segments = pathname.split('/').filter(Boolean);
  const lastSegment = segments.pop();

  if (lastSegment && lastSegment.length > 0) {
    const decoded = decodeURIComponent(lastSegment);
    const dotIndex = decoded.lastIndexOf('.');
    const ext = dotIndex !== -1 ? decoded.slice(dotIndex).toLowerCase() : '';

    // If the pathname ends with a server script (e.g., download.php) without file query match,
    // do not name the final downloaded file "download.php"
    if (SCRIPT_EXTENSIONS.has(ext)) {
      return 'downloaded_file.bin';
    }

    return decoded;
  }

  return 'downloaded_file.bin';
}

const MAX_HTML_INSPECT_BYTES = 5 * 1024 * 1024; // 5 MB
const STATIC_ASSET_REGEX = /\.(?:css|js|ico|png|jpg|jpeg|gif|svg|webp|woff2?|ttf|eot)(?:[?#]|$)/i;

/**
 * Safely reads up to maxBytes from a response body without consuming unlimited memory.
 *
 * @param {Response} response
 * @param {number} maxBytes
 * @returns {Promise<{ text: string, bytes: Uint8Array, complete: boolean }>}
 */
async function readResponseSnippet(response, maxBytes = MAX_HTML_INSPECT_BYTES) {
  if (!response.body) {
    return { text: '', bytes: new Uint8Array(0), complete: true };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  let complete = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        break;
      }
      if (value) {
        chunks.push(value);
        totalBytes += value.length;
        if (totalBytes >= maxBytes) {
          await reader.cancel('Max HTML snippet size reached');
          break;
        }
      }
    }
  } catch {
    // Ignore stream cancellation error
  }

  const combined = new Uint8Array(totalBytes);
  let pos = 0;
  for (const chunk of chunks) {
    const toCopy = Math.min(chunk.length, totalBytes - pos);
    combined.set(chunk.subarray(0, toCopy), pos);
    pos += toCopy;
    if (pos >= totalBytes) break;
  }

  return {
    text: new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(combined),
    bytes: combined,
    complete,
  };
}

/**
 * Parses an HTML landing page to locate an automatic meta-refresh redirect or direct download link.
 * Supports vendor download services (such as JetBrains data.services.jetbrains.com) and direct installer links.
 *
 * @param {string} html
 * @param {URL | string} baseUrl
 * @param {string} [expectedFilename]
 * @param {string | { platform?: string }} [options]
 * @returns {string | null} Resolved destination URL or null
 */
export function resolveHtmlRedirect(html, baseUrl, expectedFilename = null, options = {}) {
  if (!html || typeof html !== 'string') return null;

  let targetPlatform = 'windows';
  if (typeof options === 'string') {
    targetPlatform = options.toLowerCase();
  } else if (options && typeof options.platform === 'string') {
    targetPlatform = options.platform.toLowerCase();
  }

  const base = baseUrl instanceof URL ? baseUrl : new URL(baseUrl);

  // 1. Check <meta http-equiv="refresh" content="[seconds]; url=[target]">
  const metaRefreshMatch =
    html.match(/<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["']?[^;]+;\s*url=([^"'>\s]+)["']?/i) ||
    html.match(/<meta[^>]+content=["']?[^;]+;\s*url=([^"'>\s]+)["']?[^>]*http-equiv=["']?refresh["']?/i);
  if (metaRefreshMatch && metaRefreshMatch[1]) {
    try {
      return new URL(metaRefreshMatch[1].replace(/^['"]|['"]$/g, ''), base).toString();
    } catch {}
  }

  // 2. Look for hrefs in <a> tags
  const aTagRegex = /<a\s+[^>]*href=["']([^"']+)["'][^>]*>/gi;
  let match;
  const candidates = [];

  while ((match = aTagRegex.exec(html)) !== null) {
    const href = match[1].trim();
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
    if (STATIC_ASSET_REGEX.test(href)) continue;
    candidates.push(href);
  }

  // Priority A: Direct link containing [?&]r=1 (e.g. Eclipse download mirror link)
  const r1Candidate = candidates.find((h) => /(?:[?&])r=1(?:&|$)/.test(h));
  if (r1Candidate) {
    try {
      return new URL(r1Candidate, base).toString();
    } catch {}
  }

  // Priority B: Vendor product download service links (e.g. JetBrains data.services.jetbrains.com)
  const vendorDownloadCandidates = candidates.filter(
    (h) => h.includes('data.services.jetbrains.com') || h.includes('/products/download?')
  );
  if (vendorDownloadCandidates.length > 0) {
    let platformMatch = null;
    if (targetPlatform.includes('win')) {
      platformMatch = vendorDownloadCandidates.find((h) => /platform=(?:windows|win)/i.test(h));
    } else if (targetPlatform.includes('mac') || targetPlatform.includes('darwin') || targetPlatform.includes('osx')) {
      platformMatch = vendorDownloadCandidates.find((h) => /platform=mac/i.test(h));
    } else if (targetPlatform.includes('linux')) {
      platformMatch = vendorDownloadCandidates.find((h) => /platform=linux/i.test(h));
    }

    const chosen = platformMatch || vendorDownloadCandidates[0];
    try {
      return new URL(chosen, base).toString();
    } catch {}
  }

  // Priority C: Link referencing the expected target filename (e.g. eclipse-inst-jre-win64.exe)
  if (expectedFilename && expectedFilename !== 'downloaded_file.bin') {
    const fileCandidate = candidates.find((h) => h.includes(expectedFilename));
    if (fileCandidate) {
      try {
        return new URL(fileCandidate, base).toString();
      } catch {}
    }
  }

  // Priority D: Link containing mirror_id= or mirror=
  const mirrorCandidate = candidates.find((h) => h.includes('mirror_id=') || /(?:[?&])mirror=/i.test(h));
  if (mirrorCandidate) {
    try {
      return new URL(mirrorCandidate, base).toString();
    } catch {}
  }

  // Priority E: Direct binary installer candidate matching platform
  const isBinaryInstaller = (h) => /\.(exe|msi|dmg|pkg|deb|rpm|appimage)(?:[?#]|$)/i.test(h);
  const binaryCandidates = candidates.filter(isBinaryInstaller);

  if (binaryCandidates.length > 0) {
    let platformBinary = null;
    if (targetPlatform.includes('win')) {
      platformBinary = binaryCandidates.find((h) => /\.(exe|msi)(?:[?#]|$)/i.test(h));
    } else if (targetPlatform.includes('mac') || targetPlatform.includes('darwin') || targetPlatform.includes('osx')) {
      platformBinary = binaryCandidates.find((h) => /\.(dmg|pkg)(?:[?#]|$)/i.test(h));
    } else if (targetPlatform.includes('linux')) {
      platformBinary = binaryCandidates.find((h) => /\.(deb|rpm|appimage)(?:[?#]|$)/i.test(h));
    }

    const chosen = platformBinary || binaryCandidates[0];
    try {
      return new URL(chosen, base).toString();
    } catch {}
  }

  return null;
}

/**
 * Downloads a remote URL as a stream and dispatches chunks to event handlers.
 * Follows HTTP redirects securely (validating each redirect target against SSRF).
 * Supports cancellation via AbortSignal and handles mirror/download script landing pages.
 *
 * @param {string} targetUrl - Initial download URL.
 * @param {object} options
 * @param {AbortSignal} options.signal - AbortSignal for cancellation.
 * @param {number} [options.maxSizeBytes] - Maximum allowed file size.
 * @param {(metadata: { size: number | null, name: string, mimeType: string }) => void} options.onMetadata
 * @param {(chunk: Uint8Array, offset: number) => void} options.onData
 * @param {() => void} options.onEnd
 * @param {(err: Error) => void} options.onError
 */
export async function streamDownload(targetUrl, {
  signal,
  maxSizeBytes = DEFAULT_MAX_SIZE_BYTES,
  platform = 'windows',
  onMetadata,
  onData,
  onEnd,
  onError,
}) {
  let currentUrl = normalizeDownloadUrl(targetUrl);
  let redirectsCount = 0;
  let response = null;
  let detectedFilename = null;
  let preloadedBytes = null;

  try {
    // Preserve filename hint from the initial URL if provided via query parameters (e.g., ?file=...)
    try {
      const initialParsed = new URL(targetUrl);
      detectedFilename = extractFilename(null, initialParsed);
    } catch {}

    while (redirectsCount <= MAX_REDIRECTS) {
      if (signal?.aborted) {
        throw new Error('Download aborted by client');
      }

      // Validate target URL against SSRF
      const { url: validatedUrl } = await validateTargetUrl(currentUrl);

      // Perform fetch with manual redirect handling to validate each redirect hop
      response = await fetch(validatedUrl.toString(), {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Nodjawnloader/2.0',
          Accept: '*/*',
        },
        redirect: 'manual',
        signal,
      });

      // 1. Handle HTTP redirect status codes (301, 302, 303, 307, 308)
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Received redirect status ${response.status} without Location header`);
        }

        // Resolve relative redirects
        const nextUrl = new URL(location, validatedUrl).toString();
        currentUrl = nextUrl;
        redirectsCount++;
        continue;
      }

      // 2. Handle HTML Landing / Mirror Pages (status 200 with text/html)
      const contentType = response.headers.get('content-type') || '';
      if (response.ok && contentType.includes('text/html') && redirectsCount < MAX_REDIRECTS) {
        const contentLength = parseInt(response.headers.get('content-length') || '0', 10);
        // Inspect HTML landing pages of reasonable size (< 5 MB)
        if (contentLength === 0 || contentLength < MAX_HTML_INSPECT_BYTES) {
          const { text: htmlText, bytes } = await readResponseSnippet(response, MAX_HTML_INSPECT_BYTES);
          const nextTarget = resolveHtmlRedirect(htmlText, validatedUrl, detectedFilename, platform);
          if (nextTarget && nextTarget !== currentUrl) {
            currentUrl = nextTarget;
            redirectsCount++;
            continue;
          }
          // If no redirect target found, save the read bytes for direct emission
          preloadedBytes = bytes;
        }
      }

      break;
    }

    if (redirectsCount > MAX_REDIRECTS) {
      throw new Error(`Too many redirects (exceeded limit of ${MAX_REDIRECTS})`);
    }

    if (!response.ok) {
      throw new Error(`Upstream server returned error status ${response.status}: ${response.statusText}`);
    }

    const contentLengthHeader = response.headers.get('content-length');
    const contentDisposition = response.headers.get('content-disposition');
    const contentType = response.headers.get('content-type') || 'application/octet-stream';

    let totalSize = null;
    if (preloadedBytes) {
      totalSize = preloadedBytes.length;
    } else if (contentLengthHeader) {
      const parsedSize = parseInt(contentLengthHeader, 10);
      if (!Number.isNaN(parsedSize) && parsedSize >= 0) {
        totalSize = parsedSize;
      }
    }

    if (totalSize !== null && totalSize > maxSizeBytes) {
      throw new SecurityError(
        `File size (${(totalSize / 1024 / 1024).toFixed(1)} MB) exceeds maximum allowed limit (${(maxSizeBytes / 1024 / 1024).toFixed(1)} MB)`
      );
    }

    // Determine final filename: prefer Content-Disposition, then final URL, then initial URL hint
    let filename = extractFilename(contentDisposition, new URL(currentUrl));
    if (filename === 'downloaded_file.bin' && detectedFilename && detectedFilename !== 'downloaded_file.bin') {
      filename = detectedFilename;
    }

    if (onMetadata) {
      onMetadata({
        size: totalSize,
        name: filename,
        mimeType: contentType,
      });
    }

    // If response was an HTML page without redirect, emit preloaded bytes directly
    if (preloadedBytes) {
      if (onData && preloadedBytes.length > 0) {
        onData(preloadedBytes, 0);
      }
      if (onEnd) {
        onEnd();
      }
      return;
    }

    if (!response.body) {
      throw new Error('Response body is empty or null');
    }

    let offset = 0;
    const reader = response.body.getReader();

    if (totalSize === 0) {
      try {
        await reader.cancel('Empty response');
      } catch {
        // ignore cancel error
      }
      if (onEnd) {
        onEnd();
      }
      return;
    }

    const BATCH_SIZE = 64 * 1024; // 64 KB batches for optimal network & disk I/O throughput
    let pendingChunks = [];
    let pendingBytes = 0;

    const flushPending = () => {
      if (pendingBytes === 0) return;
      let chunkToSend;
      if (pendingChunks.length === 1) {
        chunkToSend = pendingChunks[0];
      } else {
        chunkToSend = new Uint8Array(pendingBytes);
        let pos = 0;
        for (const c of pendingChunks) {
          chunkToSend.set(c, pos);
          pos += c.length;
        }
      }
      const chunkOffset = offset - pendingBytes;
      pendingChunks = [];
      pendingBytes = 0;
      if (onData) {
        onData(chunkToSend, chunkOffset);
      }
    };

    while (true) {
      if (signal?.aborted) {
        await reader.cancel('Aborted by client');
        throw new Error('Download aborted by client');
      }

      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      if (value && value.length > 0) {
        offset += value.length;

        if (maxSizeBytes && offset > maxSizeBytes) {
          await reader.cancel('Max size limit exceeded');
          throw new SecurityError(`Download exceeded maximum allowed limit of ${maxSizeBytes} bytes`);
        }

        pendingChunks.push(value);
        pendingBytes += value.length;

        if (pendingBytes >= BATCH_SIZE || (totalSize !== null && offset >= totalSize)) {
          flushPending();
        }

        if (totalSize !== null && offset >= totalSize) {
          try {
            await reader.cancel('All bytes received');
          } catch {
            // ignore cancel error
          }
          break;
        }
      }
    }

    flushPending();

    if (onEnd) {
      onEnd();
    }
  } catch (err) {
    if (onError) {
      onError(err);
    } else {
      throw err;
    }
  }
}
