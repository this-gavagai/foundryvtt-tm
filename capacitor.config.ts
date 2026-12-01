import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'io.github.thisgavagai.tablemate',
  appName: 'Tabula Mensa',
  webDir: 'dist',
  android: {
    // The Android WebView serves the app from https://localhost, while
    // self-hosted Foundry servers are commonly plain http on a LAN IP. This
    // admits the "blockable" mixed content — fetch, and the socket's upgrade
    // from native polling to a ws:// WebSocket. It does NOT admit images or
    // audio: Chromium blocks those regardless of this mode, which is why media
    // the image cache doesn't cover goes through api/nativeMedia instead.
    // Native requests are covered separately by usesCleartextTraffic in the
    // manifest.
    allowMixedContent: true
  }
}

export default config
