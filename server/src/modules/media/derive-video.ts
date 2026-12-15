import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ffmpegStatic from 'ffmpeg-static'

// The package's own types describe its default export as a module, not the path it really is.
const ffmpegPath = ffmpegStatic as unknown as string | null

/**
 * Video derivatives: a WebM for the web, an MP4 for the app, an HLS rendition for hls.js, and a poster
 * frame (FR-058; feature 051, US5 and US7).
 *
 * Two progressive containers because no one file plays everywhere. The VP9 WebM is smaller and every
 * current desktop browser decodes it; iOS's AVPlayer cannot. The H.264 + AAC MP4 is hardware-decoded on
 * both phone platforms. The HLS rendition is a *remux* of that MP4 (stream copy, no second encode) into a
 * playlist plus one fragmented-MP4 file addressed by byte ranges, which is what hls.js reads.
 *
 * `ffmpeg` is spawned directly through `node:child_process`, not driven through
 * `fluent-ffmpeg`, for two reasons stated in media-pipeline.md §6: that
 * wrapper's latest release is effectively unmaintained, and a direct spawn
 * gives the explicit kill control the budget rule requires. A wrapper that
 * cannot be made to hard-kill on timeout turns a 300 s budget into a
 * suggestion.
 *
 * A subprocess also keeps a CPU-bound transcode off the event loop, so
 * `@fastify/under-pressure` does not start shedding unrelated traffic just
 * because someone uploaded a video. `libx264` (GPL) and H.264 (patent-encumbered) run only inside
 * that subprocess; the owner's acceptance of encoding H.264 is recorded in specs/051 plan.md (R-mp4).
 */

export const VIDEO_WIDTH = 1280
export const POSTER_WIDTH = 1600

/**
 * Run ffmpeg with a hard kill at the budget.
 *
 * SIGKILL rather than SIGTERM after the grace period: ffmpeg handles SIGTERM by
 * finishing the current frame and flushing, which on a stuck input is exactly
 * the thing that is not happening. The budget is a budget.
 */
function runFfmpeg(args: string[], { timeoutMs, binary = ffmpegPath }: { timeoutMs: number; binary?: string | null }): Promise<{ stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary as string, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    let killed = false

    const timer = setTimeout(() => {
      killed = true
      child.kill('SIGKILL')
    }, timeoutMs)

    child.stderr.on('data', (chunk) => {
      // Bounded: ffmpeg is chatty, and an unbounded buffer on a long transcode
      // is its own memory problem.
      if (stderr.length < 8192) stderr += chunk.toString()
    })

    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      if (killed) {
        const err = new Error(`ffmpeg exceeded its ${timeoutMs} ms budget and was killed`)
        err.code = 'FFMPEG_TIMEOUT'
        return reject(err)
      }
      if (code !== 0) {
        // The message is the last few lines, which is what a human wants; the
        // full output rides along on the error because the probe below reads
        // its answer from it. ffmpeg reports stream metadata and *then* exits
        // non-zero when given no output file, so discarding stderr on failure
        // would throw away the very thing being asked for.
        const err = new Error(`ffmpeg exited ${code}: ${stderr.trim().split('\n').slice(-3).join(' ')}`)
        err.code = 'FFMPEG_FAILED'
        err.stderr = stderr
        return reject(err)
      }
      resolve({ stderr })
    })
  })
}

/**
 * Probe a video's intrinsic dimensions and duration.
 *
 * Runs synchronously at upload (FR-055) with a short budget of its own: reading
 * a header is not transcoding, and giving it the transcode budget would let a
 * malformed file hold an upload request open for five minutes.
 */
export async function probeVideo(buffer: Buffer, { timeoutMs = 10_000, binary = ffmpegPath }: { timeoutMs?: number; binary?: string | null } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'gwc-probe-'))
  const input = path.join(dir, 'input')
  try {
    await writeFile(input, buffer)
    // ffmpeg with no output prints the stream metadata to stderr and exits
    // non-zero; that is the documented way to probe without shipping ffprobe.
    const { stderr } = await runFfmpeg(['-i', input], { timeoutMs, binary }).catch((err) => ({
      stderr: err.stderr ?? err.message ?? '',
    }))

    const size = /,\s(\d{2,5})x(\d{2,5})[\s,]/.exec(stderr)
    const duration = /Duration:\s(\d+):(\d+):(\d+\.?\d*)/.exec(stderr)

    // A phone records a portrait clip as a LANDSCAPE frame plus a rotation flag, which ffmpeg prints under
    // the video stream as `displaymatrix: rotation of 90.00 degrees` (the sign depends on the direction).
    // The `WxH` above is the frame, not what a person sees, and every later reader trusts what is stored
    // from this: swap for a quarter turn. 0 and 180 degrees change nothing. Measured 2026-12-15: a 640x360
    // clip flagged 90 probed as 640x360 here while the WebM, MP4 and poster made from it came out 360x640,
    // because ffmpeg rotates on decode and writes no flag on its output (so probing OUR files never swaps).
    const rotation = /displaymatrix: rotation of (-?\d+(?:\.\d+)?) degrees/.exec(stderr)
    const quarterTurn = rotation !== null && Math.round(Math.abs(Number(rotation[1])) / 90) % 2 === 1
    const [width, height] = size
      ? quarterTurn ? [Number(size[2]), Number(size[1])] : [Number(size[1]), Number(size[2])]
      : [null, null]

    return {
      width,
      height,
      durationMs: duration
        ? Math.round((Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])) * 1000)
        : null,
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** What one call can make. `hls` is made from an MP4, so it needs one (made now, or handed in). */
export type VideoOutput = 'webm' | 'mp4' | 'hls' | 'poster'
export const ALL_VIDEO_OUTPUTS: readonly VideoOutput[] = Object.freeze(['webm', 'mp4', 'hls', 'poster'])

export type Rendition = { buffer: Buffer; width: number; height: number; bytes: number }
export type HlsRendition = { playlist: { buffer: Buffer; bytes: number }; media: Rendition }
export type DerivedVideo = { video?: Rendition; mp4?: Rendition; hls?: HlsRendition; poster?: Rendition }

/** The name the playlist gives its one media file, and so the name the delivery URL has. */
export const HLS_MEDIA_NAME = 'video.m4s'
export const HLS_PLAYLIST_NAME = 'video.m3u8'

/**
 * The HLS playlist, checked before it is ever stored.
 *
 * A stored derivative is served immutably for a year, so a malformed or hostile playlist cannot be
 * fixed later: it must never be written. It names exactly one file, by a bare relative name, and ends.
 */
export function assertSafePlaylist(text: string) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines[0] !== '#EXTM3U') throw new Error('hls playlist does not start with #EXTM3U')
  if (!lines.includes('#EXT-X-ENDLIST')) throw new Error('hls playlist is not a complete VOD playlist')
  const references = lines.filter((l) => !l.startsWith('#'))
  if (references.length === 0) throw new Error('hls playlist names no media')
  for (const reference of references) {
    if (reference !== HLS_MEDIA_NAME) throw new Error(`hls playlist references ${JSON.stringify(reference)}, not ${HLS_MEDIA_NAME}`)
  }
  for (const line of lines.filter((l) => l.startsWith('#EXT-X-MAP'))) {
    if (!line.includes(`URI="${HLS_MEDIA_NAME}"`)) throw new Error('hls playlist map names another file')
  }
  if (/https?:|\.\./.test(text)) throw new Error('hls playlist contains a URL or a parent path')
}

/**
 * Transcode to WebM (VP9 / Opus), to an H.264 + AAC MP4, to HLS, and extract a WebP poster frame.
 *
 * @param options.timeoutMs the 300 s job budget from breakers.js: ONE deadline for every pass together.
 *        Each pass used to get the whole budget, and with a third pass the worst case (3 x 300 s) passed the
 *        queue's 600 s job expiry, so pg-boss would have handed the job to a second worker while ffmpeg
 *        still ran.
 * @param options.want which outputs to make (default all). A backfill asks only for what an asset lacks.
 * @param options.mp4 an MP4 this asset already has, for an `hls`-only request (the remux needs one).
 */
export async function deriveVideo(
  buffer: Buffer,
  { timeoutMs = 300_000, binary = ffmpegPath, width = VIDEO_WIDTH, want = ALL_VIDEO_OUTPUTS, mp4: existingMp4 }: {
    timeoutMs?: number; binary?: string | null; width?: number; want?: readonly VideoOutput[]; mp4?: Buffer
  } = {},
): Promise<DerivedVideo> {
  const wanted = new Set(want)
  const deadline = Date.now() + timeoutMs
  const remaining = () => Math.max(1_000, deadline - Date.now())
  const result: DerivedVideo = {}

  const dir = await mkdtemp(path.join(tmpdir(), 'gwc-video-'))
  const input = path.join(dir, 'input')

  try {
    await writeFile(input, buffer)

    if (wanted.has('webm')) {
      const videoOut = path.join(dir, 'out.webm')
      await runFfmpeg(
        [
          '-y', '-i', input,
          // Never upscale: `min(iw,W)` leaves a small source at its own width,
          // the same rule the image breakpoints follow (FR-056).
          '-vf', `scale='min(iw,${width})':-2`,
          '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '33',
          // Speeds up VP9 materially at a quality cost invisible at these sizes.
          '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4',
          '-c:a', 'libopus', '-b:a', '96k',
          // Metadata is stripped here too: a video carries the same location tags
          // a photograph does (FR-054).
          '-map_metadata', '-1',
          videoOut,
        ],
        { timeoutMs: remaining(), binary },
      )
      const out = await readFile(videoOut)
      const probed = await probeVideo(out, { binary })
      result.video = { buffer: out, width: probed.width ?? width, height: probed.height ?? width, bytes: out.length }
    }

    let mp4Buffer: Buffer | undefined = existingMp4
    if (wanted.has('mp4')) {
      const mp4Out = path.join(dir, 'out.mp4')
      await runFfmpeg(
        [
          '-y', '-i', input,
          // Never upscale, and an EVEN width: libx264 with yuv420p refuses an odd one, and the line above
          // leaves one for an odd small source. `-2` keeps the height even.
          '-vf', `scale='trunc(min(iw,${width})/2)*2':-2`,
          // high profile + yuv420p + AAC-LC is what both phone platforms decode in hardware; a phone clip
          // can be 10-bit or 4:2:2, which many Android decoders and iOS refuse.
          '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '23',
          // A keyframe every 2 s, so the HLS remux cuts its 4 s segments on one, and a seek or a loop lands cleanly.
          '-force_key_frames', 'expr:gte(t,n_forced*2)',
          // On a source with no audio stream this is a no-op, not an error.
          '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
          // The index goes first, so playback starts before the download ends and a range-limited player
          // does not need the tail first.
          '-movflags', '+faststart',
          '-map_metadata', '-1',
          mp4Out,
        ],
        { timeoutMs: remaining(), binary },
      )
      mp4Buffer = await readFile(mp4Out)
      const probed = await probeVideo(mp4Buffer, { binary })
      result.mp4 = { buffer: mp4Buffer, width: probed.width ?? width, height: probed.height ?? width, bytes: mp4Buffer.length }
    }

    if (wanted.has('hls')) {
      if (!mp4Buffer) throw new Error('hls needs an mp4 to remux: ask for `mp4` too, or pass one in')
      result.hls = await deriveHls(mp4Buffer, { timeoutMs: remaining(), binary })
    }

    if (wanted.has('poster')) {
      const posterOut = path.join(dir, 'poster.webp')
      await runFfmpeg(
        [
          '-y', '-i', input,
          // One second in, not frame zero: the first frame of a phone recording
          // is very often black or a blur, which makes a poor poster.
          '-ss', '1', '-frames:v', '1',
          '-vf', `scale='min(iw,${POSTER_WIDTH})':-2`,
          '-map_metadata', '-1',
          posterOut,
        ],
        { timeoutMs: Math.min(remaining(), 30_000), binary },
      )
      const posterBuffer = await readFile(posterOut)
      const sharp = (await import('sharp')).default
      const posterMeta = await sharp(posterBuffer).metadata()
      result.poster = {
        buffer: posterBuffer, width: posterMeta.width, height: posterMeta.height, bytes: posterBuffer.length,
      }
    }

    return result
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * Remux an MP4 into HLS: a VOD playlist and ONE fragmented-MP4 file the playlist addresses by byte
 * range (feature 051, US7; the command is the one proven in plan.md R-hls).
 *
 * `-c copy` means no second encode: the keyframes the MP4 pass forced every 2 s are where the 4 s
 * segments are cut. One file keeps the delivery model of one stored file per row. ffmpeg names that file
 * after `-hls_fmp4_init_filename`, so the playlist already says `video.m4s`; `assertSafePlaylist` makes
 * sure of it, because what is stored here is served as immutable.
 */
export async function deriveHls(
  mp4: Buffer,
  { timeoutMs = 60_000, binary = ffmpegPath }: { timeoutMs?: number; binary?: string | null } = {},
): Promise<HlsRendition> {
  const dir = await mkdtemp(path.join(tmpdir(), 'gwc-hls-'))
  try {
    const input = path.join(dir, 'in.mp4')
    const playlistPath = path.join(dir, HLS_PLAYLIST_NAME)
    await writeFile(input, mp4)
    await runFfmpeg(
      [
        '-y', '-i', input, '-c', 'copy',
        '-f', 'hls', '-hls_segment_type', 'fmp4', '-hls_flags', 'single_file',
        '-hls_playlist_type', 'vod', '-hls_time', '4',
        '-hls_fmp4_init_filename', HLS_MEDIA_NAME,
        playlistPath,
      ],
      { timeoutMs, binary },
    )
    const [playlist, media] = await Promise.all([readFile(playlistPath), readFile(path.join(dir, HLS_MEDIA_NAME))])
    assertSafePlaylist(playlist.toString('utf8'))
    const probed = await probeVideo(mp4, { binary })
    return {
      playlist: { buffer: playlist, bytes: playlist.length },
      media: { buffer: media, width: probed.width ?? 0, height: probed.height ?? 0, bytes: media.length },
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * What a media file actually contains, read from the same `ffmpeg -i` report `probeVideo` parses.
 * A test uses it to assert what was written instead of trusting the flags that asked for it.
 */
export async function probeStreams(
  buffer: Buffer,
  { timeoutMs = 10_000, binary = ffmpegPath }: { timeoutMs?: number; binary?: string | null } = {},
): Promise<{ videoCodec: string | null; audioCodec: string | null; pixelFormat: string | null }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'gwc-streams-'))
  try {
    const input = path.join(dir, 'input')
    await writeFile(input, buffer)
    const { stderr } = await runFfmpeg(['-i', input], { timeoutMs, binary }).catch((err) => ({
      stderr: err.stderr ?? err.message ?? '',
    }))
    const video = /Video: (\w+).*?, ([a-z0-9]+)(?:\(|,|\s)/.exec(stderr)
    const audio = /Audio: (\w+)/.exec(stderr)
    return { videoCodec: video?.[1] ?? null, pixelFormat: video?.[2] ?? null, audioCodec: audio?.[1] ?? null }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Whether a usable ffmpeg binary is present, so a suite can skip loudly. */
export const hasFfmpeg = Boolean(ffmpegPath)
