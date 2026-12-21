// Turns reader.js into a bookmarklet and writes the install page around it.
const fs = require('fs');
const path = require('path');
const { minify } = require('terser');

(async () => {
  const src = fs.readFileSync(path.join(__dirname, 'reader.js'), 'utf8');
  const { code } = await minify(src, { compress: true, mangle: true });
  const bookmarklet = 'javascript:' + encodeURIComponent(code);
  const dist = path.join(__dirname, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, 'bookmarklet.txt'), bookmarklet);
  const page = fs.readFileSync(path.join(__dirname, 'install.html'), 'utf8')
    .replace('{{BOOKMARKLET}}', () => bookmarklet.replace(/&/g, '&amp;').replace(/</g, '&lt;'));
  fs.writeFileSync(path.join(dist, 'index.html'), page);
  console.log(`bookmarklet: ${bookmarklet.length} characters`);
})();
