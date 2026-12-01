import { Capacitor, CapacitorHttp } from '@capacitor/core'

// Loading server media the WebView itself refuses to load.
//
// The Android build serves the app from https://localhost, so an <img> or
// <audio> pointed at a plain-http Foundry server (the usual self-hosted LAN
// setup) is mixed content — and Chromium blocks mixed images outright, whatever
// the WebView's mixed-content mode says. `android.allowMixedContent` only covers
// the blockable kind (fetch, WebSocket); images are "upgradeable", get rewritten
// to https://, and fail against a server that speaks no TLS. Verified on the
// tm-pixel emulator (WebView 133): fetch() to the server succeeds with a
// warning, the same URL as an <img> is "blocked; the content must be served
// over HTTPS".
//
// iOS serves the app from capacitor://localhost, which WebKit does not treat as
// a secure page for mixed-content purposes, so its direct loads work and stay
// direct. The web build is same-origin with Foundry and never needs this.
//
// Icons dodge the problem through the image cache, which downloads natively and
// swaps in a local file. Media that is deliberately kept out of that cache comes
// through here instead: the bytes are fetched over native HTTP, which the
// WebView's mixed-content policy does not govern, and handed back as a blob:
// URL — same-origin with the page, so nothing about it is mixed.

// Would the WebView block a direct load of this URL? Only an https page asking
// for an http resource; everything else (https servers, data:/blob: URLs,
// relative paths) loads directly as it always has.
export function webviewBlocksMedia(url: string): boolean {
  return (
    Capacitor.isNativePlatform() &&
    window.location.protocol === 'https:' &&
    /^http:/i.test(url)
  )
}

function headerValue(
  headers: Record<string, string> | undefined,
  name: string
): string | undefined {
  if (!headers) return undefined
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name)
  return key !== undefined ? headers[key] : undefined
}

// Fetch a server media file natively and return an object URL for it. The
// caller owns the URL and must revoke it (useMediaSrc does).
export async function fetchMediaObjectUrl(url: string): Promise<string> {
  const response = await CapacitorHttp.get({ url, responseType: 'blob' })
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Media fetch returned ${response.status}`)
  }
  // CapacitorHttp follows redirects, so an expired session can come back as
  // Foundry's /join page with a 200. Only an HTML declaration rejects; a missing
  // or unusual header is left for the element to sniff.
  const contentType = headerValue(response.headers, 'content-type')?.trim()
  if (contentType?.toLowerCase().startsWith('text/html')) {
    throw new Error(`Non-media response (${contentType})`)
  }
  // Non-JSON bodies come back base64-encoded for a blob request.
  const base64 = typeof response.data === 'string' ? response.data : ''
  if (!base64) throw new Error('Empty media response')
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return URL.createObjectURL(new Blob([bytes], { type: contentType ?? '' }))
}
