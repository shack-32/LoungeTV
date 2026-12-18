package com.loungetv.app

import android.app.Application
import coil.ImageLoader
import coil.ImageLoaderFactory
import coil.decode.SvgDecoder

/**
 * Provider artwork is usually JPEG/PNG/WebP, but some M3U lists and portal
 * logos are SVG. Coil's default loader cannot decode SVG, so enable it
 * globally; otherwise those titles show only the initial placeholder.
 */
class LoungeApp : Application(), ImageLoaderFactory {
    override fun newImageLoader(): ImageLoader =
        ImageLoader.Builder(this)
            .components { add(SvgDecoder.Factory()) }
            .crossfade(true)
            .build()
}
