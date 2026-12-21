/*
 * Read Aloud — a bookmarklet that reads the story on the current page out loud
 * and moves on to the next chapter by itself.
 *
 * It runs inside the story site's own page, so it can fetch the next chapter
 * from the same site without a server in between. Build with `node build.js`.
 */
(function () {
  'use strict';

  if (window.__readAloud) { window.__readAloud.toggle(); return; }

  var synth = window.speechSynthesis;
  var LS = 'readAloud:';
  function load(key, fallback) {
    try { var v = localStorage.getItem(LS + key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(LS + key, JSON.stringify(value)); } catch (e) { /* private mode */ }
  }

  /* ---------- Finding the story text on a page ---------- */

  var SKIP = /^(script|style|noscript|template|iframe|svg|canvas|nav|footer|aside|button|select|textarea|input|figure|video|audio|ins|menu)$/i;
  var BLOCK = /^(p|div|br|li|ul|ol|h[1-6]|blockquote|section|article|tr|table|pre|hr|dd|dt|main|td|header|form)$/i;
  var NAV_TEXT = /^\W*(prev(ious)?|next|back|index|contents|table of contents|toc)(\s+(chapter|page|part))?\W*$/i;
  var HAS_WORDS = /[A-Za-z0-9\u00C0-\uFFFF]/;

  // Class names that a page's own <style> blocks hide. A fetched page has no
  // layout, so this is how hidden filler paragraphs are told from real ones.
  function hiddenClasses(doc) {
    var set = {}, styles = doc.querySelectorAll('style'), re = /\.([\w-]+)\s*\{[^}]*display\s*:\s*none/g, m;
    for (var i = 0; i < styles.length; i++) {
      while ((m = re.exec(styles[i].textContent))) set[m[1]] = 1;
    }
    return set;
  }

  function hiddenTest(doc) {
    var view = doc.defaultView, classes = hiddenClasses(doc);
    return function (el) {
      if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.getAttribute('style') || '')) return true;
      if (view) {
        var cs = view.getComputedStyle(el);
        return !!cs && (cs.display === 'none' || cs.visibility === 'hidden');
      }
      for (var i = 0; i < el.classList.length; i++) if (classes[el.classList[i]]) return true;
      return false;
    };
  }

  function linkTextLength(el) {
    var n = 0, links = el.querySelectorAll('a');
    for (var i = 0; i < links.length; i++) n += links[i].textContent.length;
    return n;
  }

  // How much prose an element holds directly: its own text plus its paragraphs
  // and inline children. The element with the most is the chapter body.
  function proseScore(el) {
    var n = 0;
    for (var c = el.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) n += c.nodeValue.trim().length;
      else if (c.nodeType === 1 && !SKIP.test(c.tagName) && c.tagName !== 'A') {
        if (BLOCK.test(c.tagName) && c.querySelector('p,div,ul,ol,table,section,article,li')) continue;
        n += Math.max(0, c.textContent.trim().length - 2 * linkTextLength(c));
      }
    }
    return n;
  }

  function findBody(doc) {
    var best = doc.body, bestScore = 0;
    var els = doc.querySelectorAll('body,div,article,section,main,td');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.closest('[class*="comment" i],[id*="comment" i],nav,footer,aside')) continue;
      var s = proseScore(el);
      if (s > bestScore) { bestScore = s; best = el; }
    }
    return best;
  }

  function paragraphsOf(root, isHidden) {
    var out = [], buf = '';
    function flush() {
      var t = buf.replace(/\s+/g, ' ').trim();
      if (t && !NAV_TEXT.test(t)) out.push(t);
      buf = '';
    }
    (function walk(node) {
      for (var c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) { buf += c.nodeValue; continue; }
        if (c.nodeType !== 1 || SKIP.test(c.tagName) || isHidden(c)) continue;
        var block = BLOCK.test(c.tagName);
        // A block that is mostly links is navigation, not story.
        if (block && c.tagName !== 'BR' && linkTextLength(c) > 0.5 * c.textContent.trim().length) continue;
        if (block) flush();
        walk(c);
        if (block) flush();
      }
    })(root);
    flush();
    return out;
  }

  var NEXT_EXACT = /^\W*next(\s+(chapter|chap|part|page|episode|ep))?\W*$/i;
  var NEXT_PHRASE = /\bnext\s+(chapter|chap|part|episode)\b/i;
  var NEXT_ATTR = /(^|[\s_-])next([\s_-]|$)|next[_-]?(chap|page|btn|link)|(nav|btn)[_-]?next/i;
  var NEXT_OTHER = /下一[章页頁话話节節篇]|次の?[話章へ]|다음\s*(화|편|장)?$|^\W*(siguiente|suivant|próximo|weiter)\W*$/i;
  var NEXT_ARROW = /^(›|»|→|>|>>)$/;

  function findNext(doc, base) {
    var here = base.split('#')[0], best = null, bestScore = 0;
    var els = doc.querySelectorAll('a[href],link[rel~="next"][href]');
    for (var i = 0; i < els.length; i++) {
      var a = els[i], href = (a.getAttribute('href') || '').trim(), url;
      if (!href || /^(#|javascript:|mailto:)/i.test(href)) continue;
      try { url = new URL(href, base); } catch (e) { continue; }
      if (!/^https?:$/.test(url.protocol) || url.href.split('#')[0] === here) continue;
      var text = (a.textContent || '').replace(/\s+/g, ' ').trim();
      var attrs = [a.id, a.getAttribute('class'), a.getAttribute('title'), a.getAttribute('aria-label')].join(' ');
      var s = 0;
      if (/\bnext\b/i.test(a.getAttribute('rel') || '')) s = 5;
      else if (NEXT_EXACT.test(text) || (text.length < 20 && NEXT_OTHER.test(text))) s = 4;
      else if ((text.length < 40 && NEXT_PHRASE.test(text)) || NEXT_ATTR.test(attrs)) s = 3;
      else if (NEXT_ARROW.test(text)) s = 1;
      if (!s && a.firstElementChild && NEXT_EXACT.test(a.firstElementChild.textContent)) s = 4;
      if (/disabled/i.test(attrs) || a.getAttribute('aria-disabled') === 'true') s = 0;
      if (s > bestScore) { bestScore = s; best = url.href; }
    }
    return best;
  }

  function readPage(doc, url) {
    var body = findBody(doc);
    var paras = paragraphsOf(body, hiddenTest(doc));
    var heading = body.querySelector('h1,h2') || doc.querySelector('h1');
    var title = heading ? heading.textContent : (doc.title || '').split(' | ')[0];
    title = title.replace(/\s+/g, ' ').trim();
    if (paras.length && paras[0] === title) paras.shift();
    var size = 0;
    for (var i = 0; i < paras.length; i++) size += paras[i].length;
    return { url: url, title: title || 'Chapter', paras: paras, size: size, next: findNext(doc, url) };
  }

  /* ---------- Loading the next chapter ---------- */

  var MIN_TEXT = 300; // fewer characters than this is not a chapter

  function fetchPage(url) {
    return fetch(url, { credentials: 'include' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var charset = /charset=([^;]+)/i.exec(res.headers.get('content-type') || '');
      return res.arrayBuffer().then(function (buf) {
        var html;
        try { html = new TextDecoder(charset ? charset[1].trim() : 'utf-8').decode(buf); }
        catch (e) { html = new TextDecoder().decode(buf); }
        return readPage(new DOMParser().parseFromString(html, 'text/html'), res.url || url);
      });
    });
  }

  // For sites that fill the chapter in with script: load the page in a hidden
  // frame, wait for the text to show up, then read it from there.
  function framePage(url) {
    return new Promise(function (resolve, reject) {
      var frame = document.createElement('iframe'), tries = 0, timer;
      var s = frame.style;
      s.position = 'fixed'; s.left = '-9999px'; s.top = '0'; s.width = '400px'; s.height = '800px'; s.opacity = '0';
      function done(result, err) {
        clearInterval(timer);
        frame.remove();
        if (result) resolve(result); else reject(err);
      }
      frame.onload = function () {
        timer = setInterval(function () {
          var page;
          try { page = readPage(frame.contentDocument, frame.contentWindow.location.href); }
          catch (e) { return done(null, e); }
          if (page.size >= MIN_TEXT) done(page);
          else if (++tries > 16) done(null, new Error('no text'));
        }, 500);
      };
      frame.onerror = function () { done(null, new Error('frame failed')); };
      frame.src = url;
      document.documentElement.appendChild(frame);
    });
  }

  function loadChapter(url) {
    return fetchPage(url).then(function (page) {
      return page.size >= MIN_TEXT ? page : framePage(url);
    }, function () { return framePage(url); });
  }

  /* ---------- Speaking ---------- */

  var MAX_CHUNK = 240; // long utterances get cut off on some phones

  function chunksOf(text) {
    if (text.length <= MAX_CHUNK) return [text];
    var pieces = text.match(/[^.!?。！？…]+[.!?。！？…]+["'”’)\]]*\s*|[^.!?。！？…]+$/g) || [text];
    var out = [], cur = '';
    function push(piece) {
      if (cur && (cur + piece).length > MAX_CHUNK) { out.push(cur.trim()); cur = ''; }
      cur += piece;
    }
    for (var i = 0; i < pieces.length; i++) {
      var piece = pieces[i];
      while (piece.length > MAX_CHUNK) {
        var cut = piece.lastIndexOf(' ', MAX_CHUNK);
        if (cut < 40) cut = MAX_CHUNK;
        push(piece.slice(0, cut + 1));
        piece = piece.slice(cut + 1);
      }
      push(piece);
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  var chapter = null;      // { url, title, paras, next }
  var para = -1;           // -1 is the chapter title
  var chunks = [], chunkAt = 0;
  var playing = false, loading = false;
  var token = 0;           // bumps on every interruption so stale callbacks are ignored
  var utterance = null;    // kept referenced, or some browsers drop its events
  var startedAt = 0, failures = 0, startTimer = 0;
  var rate = load('rate', 1);
  var voice = null, voiceName = load('voice', '');
  var lang = (document.documentElement.lang || navigator.language || 'en');
  var wakeLock = null;

  function currentText() { return para < 0 ? chapter.title : chapter.paras[para]; }

  function goTo(index) {
    para = Math.max(-1, Math.min(index, chapter.paras.length - 1));
    chunks = chunksOf(currentText());
    chunkAt = 0;
    save('pos', { url: chapter.url, para: para });
    ui.mark(para);
  }

  function speak(interrupt) {
    clearTimeout(startTimer);
    var mine = ++token;
    if (!playing || !synth) return;
    function start() {
      if (mine !== token || !playing) return;
      var text = chunks[chunkAt];
      if (!text || !HAS_WORDS.test(text)) { advance(); return; }
      var u = new SpeechSynthesisUtterance(text);
      u.rate = rate;
      if (voice) { u.voice = voice; u.lang = voice.lang; } else { u.lang = lang; }
      u.onend = function () { if (mine === token) { failures = 0; advance(); } };
      u.onerror = function (e) {
        if (mine !== token || e.error === 'interrupted' || e.error === 'canceled') return;
        if (e.error === 'not-allowed' || ++failures >= 3) { pause(); ui.status('Speech stopped. Tap play to try again.'); }
        else startTimer = setTimeout(function () { if (mine === token) speak(true); }, 400);
      };
      utterance = u;
      startedAt = Date.now();
      synth.speak(u);
    }
    if (interrupt) {
      synth.cancel();
      startTimer = setTimeout(start, 80); // speaking straight after cancel() is dropped on iOS
    } else start();
  }

  function advance() {
    if (++chunkAt < chunks.length) { speak(false); return; }
    if (para + 1 < chapter.paras.length) { goTo(para + 1); speak(false); return; }
    nextChapter();
  }

  function show(page, startAt) {
    chapter = page;
    ui.render(page);
    goTo(startAt);
  }

  function nextChapter() {
    if (loading) return;
    token++;
    if (synth) synth.cancel();
    if (!chapter.next) {
      pause();
      ui.status('No next chapter link on this page. This is the end for now.');
      return;
    }
    var url = chapter.next;
    if (new URL(url).origin !== location.origin) { leaveFor(url); return; }
    loading = true;
    ui.status('Loading next chapter…');
    loadChapter(url).then(function (page) {
      loading = false;
      try { history.pushState(null, '', page.url); document.title = page.title; } catch (e) { /* keep reading anyway */ }
      ui.status('');
      show(page, -1);
      speak(true);
    }, function () {
      loading = false;
      pause();
      ui.status('The next chapter has no readable text. It may be locked or need a sign-in.', url);
    });
  }

  function leaveFor(url) {
    pause();
    ui.status('The next chapter is on another site. Open it, then tap the bookmark again.', url);
  }

  function play() {
    if (!synth) { ui.status('This browser cannot speak text.'); return; }
    if (!chapter || !chapter.paras.length) return;
    playing = true;
    failures = 0;
    ui.playing(true);
    ui.status('');
    keepAwake();
    speak(true);
  }

  function pause() {
    playing = false;
    token++;
    clearTimeout(startTimer);
    if (synth) synth.cancel(); // pause()/resume() is unreliable on phones; restart the sentence instead
    ui.playing(false);
    if (wakeLock) { wakeLock.release().catch(function () {}); wakeLock = null; }
  }

  function jump(index) {
    if (loading) return;
    goTo(index);
    if (playing) speak(true);
  }

  function keepAwake() {
    if (!playing || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    navigator.wakeLock.request('screen').then(function (lock) { wakeLock = lock; }, function () {});
  }
  document.addEventListener('visibilitychange', keepAwake);

  // Phones sometimes drop speech without an event (a call, a notification,
  // the tab going to the background). Pick the sentence back up.
  setInterval(function () {
    if (playing && !loading && synth && !synth.speaking && !synth.pending && Date.now() - startedAt > 4000) speak(true);
  }, 2000);

  /* ---------- Screen ---------- */

  var CSS = [
    ':host{all:initial;position:fixed;inset:0;z-index:2147483647;display:block;font:16px/1.4 -apple-system,system-ui,"Segoe UI",Roboto,sans-serif;color:#e9e4d8;-webkit-text-size-adjust:100%}',
    '*{box-sizing:border-box}',
    '.app{position:absolute;inset:0;display:flex;flex-direction:column;background:#14171c}',
    '.top{display:flex;align-items:center;gap:8px;padding:calc(10px + env(safe-area-inset-top)) 12px 10px 16px;border-bottom:1px solid #2a3038}',
    '.title{flex:1;min-width:0;font-weight:600;font-size:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.text{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:16px 20px 40vh}',
    '.text p{margin:0 0 6px;padding:8px 10px;border-radius:8px;font-size:var(--fs,20px);line-height:1.6;color:#9aa1ab;border-left:3px solid transparent;overflow-wrap:anywhere;cursor:pointer}',
    '.text p.on{color:#fff8e6;background:#232a33;border-left-color:#f0b64a}',
    '.status{padding:0 16px;font-size:15px;color:#f0b64a;text-align:center}',
    '.status:not(:empty){padding:10px 16px}',
    '.status a{color:#fff;display:block;margin-top:6px}',
    '.bar{padding:10px 12px calc(10px + env(safe-area-inset-bottom));border-top:1px solid #2a3038;background:#1a1e25;display:flex;flex-direction:column;gap:10px}',
    '.row{display:flex;gap:8px;align-items:stretch}',
    'button,select{font:inherit;color:inherit;background:#2a3038;border:0;border-radius:12px;min-height:52px;padding:0 12px;flex:1;min-width:0}',
    'button:active{background:#3a424d}',
    'button:focus-visible,select:focus-visible{outline:2px solid #f0b64a;outline-offset:2px}',
    '.play{flex:2;background:#f0b64a;color:#14171c;font-weight:700;font-size:20px}',
    '.play:active{background:#d99f35}',
    '.x{flex:none;width:48px;min-height:44px}',
    '.small{flex:none;width:52px;font-size:20px}',
    '.rate{flex:none;width:64px;display:flex;align-items:center;justify-content:center;font-variant-numeric:tabular-nums}',
    'select{flex:1;appearance:none;-webkit-appearance:none}'
  ].join('');

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(cls, text, label, onTap) {
    var b = el('button', cls, text);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.addEventListener('click', onTap);
    return b;
  }

  var ui = (function () {
    var host = el('div');
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    try {
      var sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } catch (e) {
      root.appendChild(el('style', '', CSS));
    }

    var app = el('div', 'app');
    var top = el('div', 'top');
    var title = el('div', 'title');
    var text = el('div', 'text');
    var status = el('div', 'status');
    status.setAttribute('role', 'status');
    var bar = el('div', 'bar');
    var playBtn = button('play', '▶ Play', 'Play', function () { if (playing) pause(); else play(); });
    var rateLabel = el('div', 'rate');
    var voices = el('select');
    voices.setAttribute('aria-label', 'Voice');
    var nodes = [];
    var fontSize = load('font', 20);

    function setRate(next) {
      rate = Math.round(Math.max(0.6, Math.min(2.5, next)) * 10) / 10;
      save('rate', rate);
      rateLabel.textContent = rate.toFixed(1) + '×';
      if (playing) speak(true);
    }
    function setFont(next) {
      fontSize = Math.max(14, Math.min(34, next));
      save('font', fontSize);
      text.style.setProperty('--fs', fontSize + 'px');
    }

    top.appendChild(title);
    top.appendChild(button('x', 'A−', 'Smaller text', function () { setFont(fontSize - 2); }));
    top.appendChild(button('x', 'A+', 'Larger text', function () { setFont(fontSize + 2); }));
    top.appendChild(button('x', '✕', 'Close reader', function () { api.toggle(); }));

    var row1 = el('div', 'row');
    row1.appendChild(button('', '◀ Back', 'Previous paragraph', function () { jump(para - 1); }));
    row1.appendChild(playBtn);
    row1.appendChild(button('', 'Skip ▶', 'Next paragraph', function () {
      if (para + 1 < chapter.paras.length) jump(para + 1); else nextChapter();
    }));
    var row2 = el('div', 'row');
    row2.appendChild(button('small', '−', 'Slower', function () { setRate(rate - 0.1); }));
    row2.appendChild(rateLabel);
    row2.appendChild(button('small', '+', 'Faster', function () { setRate(rate + 0.1); }));
    row2.appendChild(voices);
    row2.appendChild(button('', 'Next chapter', 'Next chapter', nextChapter));
    bar.appendChild(row1);
    bar.appendChild(row2);

    app.appendChild(top);
    app.appendChild(text);
    app.appendChild(status);
    app.appendChild(bar);
    root.appendChild(app);

    voices.addEventListener('change', function () {
      voiceName = voices.value;
      save('voice', voiceName);
      pickVoice();
      if (playing) speak(true);
    });

    function pickVoice() {
      var all = synth ? synth.getVoices() : [];
      voice = null;
      for (var i = 0; i < all.length; i++) if (all[i].name === voiceName) voice = all[i];
    }
    function listVoices() {
      var all = synth ? synth.getVoices() : [];
      if (!all.length) return;
      var prefix = lang.slice(0, 2).toLowerCase();
      var mine = all.filter(function (v) { return v.lang.slice(0, 2).toLowerCase() === prefix; });
      if (!mine.length) mine = all;
      voices.textContent = '';
      var def = el('option', '', 'Default voice');
      def.value = '';
      voices.appendChild(def);
      mine.forEach(function (v) {
        var o = el('option', '', v.name);
        o.value = v.name;
        voices.appendChild(o);
      });
      voices.value = voiceName;
      if (voices.value !== voiceName) { voices.value = ''; voiceName = ''; }
      pickVoice();
    }
    if (synth) {
      if (synth.addEventListener) synth.addEventListener('voiceschanged', listVoices);
      else synth.onvoiceschanged = listVoices;
      listVoices();
      setTimeout(listVoices, 600);
      setTimeout(listVoices, 2000);
    }
    if (!voices.options.length) {
      var only = el('option', '', 'Default voice');
      only.value = '';
      voices.appendChild(only);
    }

    setFont(fontSize);
    rateLabel.textContent = rate.toFixed(1) + '×';

    return {
      host: host,
      render: function (page) {
        title.textContent = page.title;
        text.textContent = '';
        nodes = page.paras.map(function (t, i) {
          var p = el('p', '', t);
          p.addEventListener('click', function () { jump(i); if (!playing) play(); });
          text.appendChild(p);
          return p;
        });
        text.scrollTop = 0;
      },
      mark: function (index) {
        for (var i = 0; i < nodes.length; i++) nodes[i].classList.toggle('on', i === index);
        var node = nodes[Math.max(index, 0)];
        if (node && node.scrollIntoView) node.scrollIntoView({ block: 'center', behavior: 'smooth' });
      },
      playing: function (on) {
        playBtn.textContent = on ? '❚❚ Pause' : '▶ Play';
        playBtn.setAttribute('aria-label', on ? 'Pause' : 'Play');
      },
      status: function (message, link) {
        status.textContent = message || '';
        if (link) {
          var a = el('a', '', 'Open the next chapter');
          a.href = link;
          status.appendChild(a);
        }
      }
    };
  })();

  /* ---------- Start ---------- */

  var savedOverflow = document.documentElement.style.overflow;
  var open = false;
  var api = window.__readAloud = {
    toggle: function () {
      open = !open;
      if (open) {
        document.documentElement.appendChild(ui.host);
        document.documentElement.style.overflow = 'hidden';
      } else {
        pause();
        ui.host.remove();
        document.documentElement.style.overflow = savedOverflow;
      }
    }
  };

  var first = readPage(document, location.href);
  var pos = load('pos', null);
  api.toggle();
  show(first, pos && pos.url === first.url ? pos.para : -1);
  if (!synth) ui.status('This browser cannot speak text. Try Safari or Chrome.');
  else if (first.size < MIN_TEXT) ui.status('No story text found on this page. Open a chapter, then tap the bookmark again.');
})();
