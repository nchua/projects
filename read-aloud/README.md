# Read Aloud

A bookmarklet that reads the story on the current web page out loud and moves
on to the next chapter by itself. Built for listening to web novels on a phone
in the car.

It runs inside the story site's own page, so it fetches the next chapter from
the same site with the reader's own session. There is no server.

## Use

1. `npm install && npm run build` writes `dist/bookmarklet.txt` and the install
   page `dist/index.html`.
2. Save the contents of `bookmarklet.txt` as the URL of a browser bookmark
   (the install page has phone steps and a copy button).
3. Open a chapter, tap the bookmark, tap Play.

## How it works

- **Text**: picks the element holding the most prose, skips hidden elements,
  navigation, comments and link-heavy blocks.
- **Next chapter**: follows `rel=next`, or a link whose text or class says
  "next". The page is fetched and parsed in the background; if the text is
  filled in by script, it is loaded in a hidden frame instead.
- **Speech**: the browser's `speechSynthesis`, one sentence-sized piece at a
  time. A screen wake lock is held while playing, because phones silence a web
  page once it is locked or in the background.
- Position, speed, voice and text size are remembered per site.

## Test

`npm test` runs the built bookmarklet in headless Chromium against the mock
site in `test/site`, with speech replaced by a recorder.
