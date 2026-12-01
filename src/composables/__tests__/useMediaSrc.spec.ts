// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

// The Android app serves from https://localhost and Chromium blocks an http
// <img> from such a page whatever the WebView's mixed-content mode — so a GM's
// shared image opened as an empty popup. These pin which URLs get fetched
// natively instead, and the blob-URL lifecycle that replaces them.

const httpGet = vi.fn()
const isNative = vi.fn(() => true)

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => isNative() },
  CapacitorHttp: { get: (options: { url: string }) => httpGet(options) }
}))

vi.mock('@/utils/utilities', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

const { useMediaSrc } = await import('@/composables/useMediaSrc')
const { webviewBlocksMedia, fetchMediaObjectUrl } = await import('@/api/nativeMedia')

declare const jsdom: { reconfigure(options: { url: string }): void }

const HTTP_IMAGE = 'http://192.168.1.20:30000/worlds/w/map.webp'
// "PNG" in base64.
const PNG_BYTES_B64 = btoa('PNG')

let created: string[]
let revoked: string[]

function okImage(contentType = 'image/webp') {
  return { status: 200, headers: { 'Content-Type': contentType }, data: PNG_BYTES_B64 }
}

async function settle() {
  for (let i = 0; i < 5; i++) await nextTick()
}

beforeEach(() => {
  // The Android app's origin.
  jsdom.reconfigure({ url: 'https://localhost/' })
  isNative.mockReturnValue(true)
  httpGet.mockReset()
  created = []
  revoked = []
  let n = 0
  // jsdom implements neither; spec files run isolated, so assigning is safe.
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:https://localhost/${++n}`
    created.push(url)
    return url
  })
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url)
  })
})

describe('webviewBlocksMedia', () => {
  it('flags an http URL from the https Android page', () => {
    expect(webviewBlocksMedia(HTTP_IMAGE)).toBe(true)
  })

  it('leaves https servers, data: URLs and relative paths alone', () => {
    expect(webviewBlocksMedia('https://forge.example/map.webp')).toBe(false)
    expect(webviewBlocksMedia('data:image/png;base64,AAAA')).toBe(false)
    expect(webviewBlocksMedia('../../worlds/w/map.webp')).toBe(false)
  })

  it('leaves the iOS app alone: capacitor:// is not an https page', () => {
    jsdom.reconfigure({ url: 'capacitor://localhost/' })
    expect(webviewBlocksMedia(HTTP_IMAGE)).toBe(false)
  })

  it('leaves the web build alone', () => {
    isNative.mockReturnValue(false)
    expect(webviewBlocksMedia(HTTP_IMAGE)).toBe(false)
  })
})

describe('fetchMediaObjectUrl', () => {
  it('decodes the native base64 body into a typed blob URL', async () => {
    httpGet.mockResolvedValue(okImage('image/png'))
    const url = await fetchMediaObjectUrl(HTTP_IMAGE)
    expect(url).toBe('blob:https://localhost/1')
    expect(httpGet).toHaveBeenCalledWith({ url: HTTP_IMAGE, responseType: 'blob' })
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob
    expect(blob.type).toBe('image/png')
    expect(new TextDecoder().decode(await blob.arrayBuffer())).toBe('PNG')
  })

  it("rejects Foundry's /join page that an expired session redirects to", async () => {
    httpGet.mockResolvedValue({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, data: '<html>' })
    await expect(fetchMediaObjectUrl(HTTP_IMAGE)).rejects.toThrow(/Non-media/)
  })

  it('rejects an error status', async () => {
    httpGet.mockResolvedValue({ status: 404, headers: {}, data: 'nope' })
    await expect(fetchMediaObjectUrl(HTTP_IMAGE)).rejects.toThrow(/404/)
  })
})

describe('useMediaSrc', () => {
  it('passes a directly loadable URL straight through, without fetching', () => {
    const scope = effectScope()
    const src = scope.run(() => useMediaSrc(() => 'https://forge.example/map.webp'))!
    expect(src.value).toBe('https://forge.example/map.webp')
    expect(httpGet).not.toHaveBeenCalled()
    scope.stop()
  })

  it('swaps a blocked http URL for a natively fetched blob URL', async () => {
    httpGet.mockResolvedValue(okImage())
    const scope = effectScope()
    const src = scope.run(() => useMediaSrc(() => HTTP_IMAGE))!
    // Nothing to show while fetching — never the URL the WebView would block.
    expect(src.value).toBeUndefined()
    await settle()
    expect(src.value).toBe('blob:https://localhost/1')
    scope.stop()
  })

  it('revokes the blob URL when the source changes and when the scope ends', async () => {
    httpGet.mockResolvedValue(okImage())
    const source = ref<string | undefined>(HTTP_IMAGE)
    const scope = effectScope()
    const src = scope.run(() => useMediaSrc(() => source.value))!
    await settle()
    expect(src.value).toBe('blob:https://localhost/1')

    source.value = HTTP_IMAGE.replace('map', 'handout')
    await settle()
    expect(revoked).toEqual(['blob:https://localhost/1'])
    expect(src.value).toBe('blob:https://localhost/2')

    // Dismissing the popup clears the source.
    source.value = undefined
    await settle()
    expect(revoked).toEqual(['blob:https://localhost/1', 'blob:https://localhost/2'])
    expect(src.value).toBeUndefined()

    source.value = HTTP_IMAGE
    await settle()
    scope.stop()
    expect(revoked).toContain('blob:https://localhost/3')
  })

  it('discards a fetch that lands after its source moved on', async () => {
    let resolveFirst!: (v: unknown) => void
    httpGet
      .mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)))
      .mockResolvedValueOnce(okImage())
    const source = ref(HTTP_IMAGE)
    const scope = effectScope()
    const src = scope.run(() => useMediaSrc(() => source.value))!

    source.value = HTTP_IMAGE.replace('map', 'handout')
    await settle()
    expect(src.value).toBe('blob:https://localhost/1')

    // The GM's first share finishes downloading only now.
    resolveFirst(okImage())
    await settle()
    expect(src.value).toBe('blob:https://localhost/1')
    expect(revoked).toEqual(['blob:https://localhost/2'])
    scope.stop()
  })

  it('falls back to the remote URL when the native fetch fails', async () => {
    httpGet.mockRejectedValue(new Error('offline'))
    const scope = effectScope()
    const src = scope.run(() => useMediaSrc(() => HTTP_IMAGE))!
    await settle()
    expect(src.value).toBe(HTTP_IMAGE)
    scope.stop()
  })
})

// Chat rows all mount when the log opens; the gate keeps an Android player from
// downloading every image and voice memo in the history at once.
describe('useMediaSrc ready gate', () => {
  it('holds a blocked URL until ready, then fetches it once', async () => {
    httpGet.mockResolvedValue(okImage())
    const visible = ref(false)
    const scope = effectScope()
    const src = scope.run(() => useMediaSrc(() => HTTP_IMAGE, { ready: () => visible.value }))!
    await settle()
    expect(httpGet).not.toHaveBeenCalled()
    expect(src.value).toBeUndefined()

    visible.value = true
    await settle()
    expect(src.value).toBe('blob:https://localhost/1')

    // Scrolled away and back: the blob URL is kept, not re-downloaded.
    visible.value = false
    await settle()
    visible.value = true
    await settle()
    expect(httpGet).toHaveBeenCalledTimes(1)
    expect(src.value).toBe('blob:https://localhost/1')
    scope.stop()
  })

  it('does not hold back a directly loadable URL', () => {
    const scope = effectScope()
    const src = scope.run(() =>
      useMediaSrc(() => 'https://forge.example/memo.webm', { ready: () => false })
    )!
    expect(src.value).toBe('https://forge.example/memo.webm')
    scope.stop()
  })

  it('applies the gate afresh to a new source', async () => {
    httpGet.mockResolvedValue(okImage())
    const visible = ref(true)
    const source = ref(HTTP_IMAGE)
    const scope = effectScope()
    const src = scope.run(() => useMediaSrc(() => source.value, { ready: () => visible.value }))!
    await settle()
    expect(httpGet).toHaveBeenCalledTimes(1)

    visible.value = false
    source.value = HTTP_IMAGE.replace('map', 'handout')
    await settle()
    expect(httpGet).toHaveBeenCalledTimes(1)
    expect(src.value).toBeUndefined()

    visible.value = true
    await settle()
    expect(httpGet).toHaveBeenCalledTimes(2)
    expect(src.value).toBe('blob:https://localhost/2')
    scope.stop()
  })
})
