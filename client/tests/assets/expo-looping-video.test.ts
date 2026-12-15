import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

/**
 * Feature 051 (US4, SC-004): every video the app shows plays by itself, muted and looping, with no
 * controls, no time, no fullscreen and no picture-in-picture. The app has no test runner, so this
 * reads its source from here, as `expo-auth-screens.test.ts` does.
 *
 * "No VideoView has controls" is kept true structurally: there is exactly ONE `VideoView` in the app,
 * in `components/looping-video.tsx`, and that file turns every control off. A second one, written by
 * someone who did not know, is how a video comes back with a scrubber on it. What this cannot see is
 * whether the phone then actually plays the file (the delivered WebM may not decode on iOS): that is a
 * look at a device, tasks T033.
 */
const SRC = join(process.cwd(), '..', 'expo-client', 'german-world-club', 'src')
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), 'utf8')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}
const FILES = sourceFiles(SRC).map((path) => ({ file: relative(SRC, path), source: readFileSync(path, 'utf8') }))

/** Native controls on, however it is written: bare `nativeControls`, `nativeControls={true}` or `={x}`. */
const CONTROLS_NOT_OFF = /nativeControls(?!=\{false\})/

describe('the app’s one looping video', () => {
  // The walk itself is what the rest stands on: a walk that found nothing would pass all of them.
  it('walks the app’s real source (counter: it is not an empty set)', () => {
    expect(FILES.length).toBeGreaterThan(50)
    expect(FILES.map((f) => f.file)).toContain(join('components', 'looping-video.tsx'))
    expect(FILES.map((f) => f.file)).toContain(join('components', 'media-carousel.tsx'))
  })

  it('draws a VideoView in exactly one component, and it is LoopingVideo', () => {
    const using = FILES.filter((f) => /<VideoView\b/.test(f.source)).map((f) => f.file)
    expect(using).toEqual([join('components', 'looping-video.tsx')])
    // And nothing else makes a player of its own.
    const players = FILES.filter((f) => /\buseVideoPlayer\b/.test(f.source)).map((f) => f.file)
    expect(players).toEqual([join('components', 'looping-video.tsx')])
  })

  it('turns everything off, in the one place', () => {
    const source = read('components', 'looping-video.tsx')
    for (const setting of [
      'nativeControls={false}',
      'loop = true',
      'muted = true',
      'keepScreenOnWhilePlaying = false',
      'allowsPictureInPicture={false}',
      'showsTimecodes={false}',
      'enable: false',
    ]) {
      expect(source, `looping-video.tsx must contain \`${setting}\``).toContain(setting)
    }
    // Counter: the settings above are not just mentioned in a comment that says they are off.
    expect(source).toMatch(/<VideoView[\s\S]*nativeControls=\{false\}[\s\S]*\/>/)
    expect(source).toMatch(/fullscreenOptions=\{NO_FULLSCREEN\}/)
    expect(source).toMatch(/const NO_FULLSCREEN = \{ enable: false \}/)
  })

  it('has no file anywhere that turns native controls on', () => {
    const offenders = FILES.filter((f) => CONTROLS_NOT_OFF.test(f.source)).map((f) => f.file)
    expect(offenders).toEqual([])
  })

  it('the controls check can fail: it matches the very thing it forbids (counter-assertion)', () => {
    // A regex that matched nothing would pass the test above against any source at all.
    expect(CONTROLS_NOT_OFF.test('<VideoView nativeControls player={p} />')).toBe(true)
    expect(CONTROLS_NOT_OFF.test('<VideoView nativeControls={true} player={p} />')).toBe(true)
    expect(CONTROLS_NOT_OFF.test('<VideoView nativeControls={false} player={p} />')).toBe(false)
  })

  it('has no play button left in the carousel: it is LoopingVideo, with nothing to press', () => {
    const source = read('components', 'media-carousel.tsx')
    expect(source).not.toMatch(/\bPressable\b/)
    expect(source).not.toContain('▶')
    expect(source).not.toContain('playVideo')
    expect(source).toMatch(/import \{ LoopingVideo \} from '@\/components\/looping-video'/)
    expect(source).toMatch(/<LoopingVideo\b/)
    // The looping video itself has nothing to press either.
    const video = read('components', 'looping-video.tsx')
    expect(video).not.toMatch(/\b(Pressable|TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback)\b/)
    expect(video).not.toContain('▶')
  })

  it('has dropped the strings that only labelled the removed play button, in both languages', () => {
    for (const catalogue of ['de.ts', 'en.ts']) {
      expect(read('i18n', catalogue), `${catalogue} still has playVideo`).not.toContain('playVideo')
    }
  })

  it('plays the offers list card’s video and leaves the merchant’s editor on stills', () => {
    const list = read('components', 'club-offers.tsx')
    expect(list).toMatch(/<OfferPicture\b[^>]*\bplayVideo\b/)

    const editor = read('app', '(organisation)', 'my-offer', '[id].tsx')
    expect(editor).toMatch(/<OfferPicture\b/) // counter: it does draw the picture, it just does not play it
    expect(editor).not.toContain('playVideo')
  })

  // Feature 051, US5: the app is given the MP4 and asks for it by name, in one place.
  it('asks for the MP4 first, as a progressive source, and without a second cache', () => {
    const source = read('components', 'looping-video.tsx')
    expect(source).toMatch(/playableVideoOf\(item, APP_VIDEO_FORMATS\)/)
    expect(source).toContain("contentType: 'progressive'")
    // The property being set, not the word: the file's comment says why it is left out.
    expect(source).not.toMatch(/useCaching\s*:/)
    expect(/useCaching\s*:/.test('{ uri, useCaching: true }')).toBe(true) // counter: the pattern can match
    // Counter: the app is the only caller that names the app's order. The web would otherwise lose its WebM.
    const callers = FILES.filter((f) => /APP_VIDEO_FORMATS/.test(f.source)).map((f) => f.file)
    expect(callers).toEqual([join('components', 'looping-video.tsx')])
  })

  // Feature 051, User Story 10: how the picture sits in its box is the caller's decision, applied to both layers.
  it('lets the caller choose cover or contain, for the still and for the video alike', () => {
    const source = read('components', 'looping-video.tsx')
    // Two layers (the still under the video, and the video): if only one followed `fit`, the picture would jump at the first frame.
    expect(source.match(/contentFit=\{fit\}/g)).toHaveLength(2)
    expect(source).not.toMatch(/contentFit="cover"/)
    // Counter: asking for nothing is unchanged, so every caller written before `fit` existed still fills its box.
    expect(source).toMatch(/fit = 'cover'/)
    expect(source).toMatch(/fit\?: VideoFit/)
    // Counter: the pattern can match what it forbids.
    expect(/contentFit="cover"/.test('<Image contentFit="cover" />')).toBe(true)
  })

  it('never tells an image from a video by the word "webm" (it also has an mp4 now)', () => {
    const offenders = FILES.filter((f) => /format\s*[!=]==?\s*'webm'/.test(f.source)).map((f) => f.file)
    expect(offenders).toEqual([])
    for (const file of ['media-carousel.tsx', 'offer-picture.tsx']) {
      expect(read('components', file), file).toContain('imageVariantsOf(item)')
    }
  })
})

