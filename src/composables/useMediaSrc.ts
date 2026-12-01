import { onScopeDispose, readonly, ref, watch, type Ref } from 'vue'
import { fetchMediaObjectUrl, webviewBlocksMedia } from '@/api/nativeMedia'
import { logger } from '@/utils/utilities'

export interface MediaSrcOptions {
  // Gate for the native fetch, e.g. "the element is on screen". A blocked URL
  // isn't downloaded until this turns true, standing in for the
  // loading="lazy" / preload="metadata" the element would have applied to a
  // direct load. Once requested, a fetch is kept even if the gate closes again.
  // Directly loadable URLs ignore it: the element does its own lazy loading.
  ready?: () => boolean
}

// A src for an <img>/<audio> that is guaranteed loadable in this runtime.
//
// `source` yields the resolved remote URL (getMediaPath). When the WebView can
// load it directly the URL passes straight through, synchronously. When it
// can't — the Android app against a plain-http server, see api/nativeMedia —
// the src is undefined while the bytes are fetched natively, then becomes a
// blob: URL. A failed fetch falls back to the remote URL, which at worst shows
// the same broken image the direct load would have.
//
// Each change of source, and disposal of the owning scope, revokes the previous
// blob URL, and a fetch that finishes after its source has moved on is
// discarded rather than shown.
export function useMediaSrc(
  source: () => string | undefined,
  options: MediaSrcOptions = {}
): Readonly<Ref<string | undefined>> {
  const src = ref<string>()
  let currentUrl: string | undefined
  let requested = false
  let objectUrl: string | undefined
  let generation = 0

  function release() {
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    objectUrl = undefined
  }

  function maybeFetch() {
    const url = currentUrl
    if (requested || !url || !webviewBlocksMedia(url)) return
    if (options.ready && !options.ready()) return
    requested = true
    const current = generation
    fetchMediaObjectUrl(url).then(
      (loaded) => {
        if (current !== generation) {
          URL.revokeObjectURL(loaded)
          return
        }
        objectUrl = loaded
        src.value = loaded
      },
      (err: unknown) => {
        if (current !== generation) return
        logger.warn('TM-WARN: native media fetch failed; loading directly', url, err)
        src.value = url
      }
    )
  }

  watch(
    source,
    (url) => {
      generation++
      release()
      currentUrl = url
      requested = false
      src.value = url && !webviewBlocksMedia(url) ? url : undefined
      maybeFetch()
    },
    { immediate: true }
  )

  if (options.ready) watch(options.ready, maybeFetch)

  onScopeDispose(() => {
    generation++
    release()
  })

  return readonly(src)
}
