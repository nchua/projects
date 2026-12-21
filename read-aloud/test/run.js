// Runs the built bookmarklet against a mock three-chapter site in headless
// Chromium, with speech replaced by a recorder. Pass a directory to serve a
// different site, and a start path: node run.js <dir> <path>
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');

const root = path.resolve(process.argv[2] || path.join(__dirname, 'site'));
const start = process.argv[3] || '/ch1.html';
const bookmarklet = fs.readFileSync(path.join(__dirname, '..', 'dist', 'bookmarklet.txt'), 'utf8');

const server = http.createServer((req, res) => {
  let file = path.join(root, decodeURIComponent(req.url.split('?')[0]));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(file) && fs.existsSync(file + '.html')) file += '.html';
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(data);
  });
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const origin = 'http://localhost:' + server.address().port;
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.addInitScript(() => {
    window.__spoken = [];
    window.SpeechSynthesisUtterance = function (text) { this.text = text; };
    const fake = {
      speaking: false, pending: false,
      getVoices: () => [],
      cancel() { clearTimeout(this.t); this.speaking = false; },
      speak(u) {
        this.speaking = true;
        window.__spoken.push({ text: u.text, url: location.pathname });
        this.t = setTimeout(() => { this.speaking = false; u.onend && u.onend(); }, 5);
      },
    };
    Object.defineProperty(window, 'speechSynthesis', { value: fake });
  });
  page.on('pageerror', e => { console.error('PAGE ERROR', e); process.exitCode = 1; });
  await page.goto(origin + start);
  await page.evaluate(code => { (0, eval)(code); }, decodeURIComponent(bookmarklet.slice('javascript:'.length)));
  await page.getByRole('button', { name: 'Play' }).click();
  await page.getByRole('status').filter({ hasText: /end for now|no readable text/ }).waitFor({ timeout: 30000 });
  const spoken = await page.evaluate(() => window.__spoken);
  const status = await page.getByRole('status').textContent();
  await page.screenshot({ path: path.join(process.env.SHOT_DIR || require('os').tmpdir(), 'read-aloud.png') });
  await browser.close();
  server.close();

  if (process.argv[2]) {
    const by = {};
    spoken.forEach(s => { (by[s.url] = by[s.url] || []).push(s.text); });
    for (const url in by) console.log(url, by[url].length, 'utterances |', by[url].slice(0, 2).join(' | '), '| … |', by[url].slice(-3).join(' | '));
    console.log('status:', status);
    return;
  }
  const all = spoken.map(s => s.text).join('\n');
  assert.equal(spoken[0].text, 'Chapter 1 - Prologue');
  assert.ok(all.includes('Third paragraph ends chapter one.'));
  assert.ok(!/HIDDEN|COMMENT|Home|Browse|Index|=====|\*\*\*/.test(all), 'spoke something it should skip');
  assert.ok(spoken.every(s => s.text.length <= 240), 'utterance too long');
  assert.ok(all.includes('Chapter 2 - Scripted') && all.includes('Chapter two ends here.'), 'scripted chapter');
  assert.ok(all.includes('Chapter 3 - The End') && all.trim().endsWith('The end.'), 'last chapter');
  assert.equal(spoken[spoken.length - 1].url, '/ch3.html', 'address follows the chapter');
  assert.match(status, /end for now/);
  console.log('ok:', spoken.length, 'utterances across 3 chapters');
})().catch(e => { console.error(e); process.exit(1); });
