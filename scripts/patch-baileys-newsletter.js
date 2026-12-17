'use strict';

/**
 * Patch otomatis daftar newsletter/channel yang di-follow oleh Baileys
 * setelah socket connect. Dijalankan lewat `postinstall`, jadi tetap
 * diterapkan setiap `npm install` / `npm ci` di lokal maupun Railway.
 *
 * File target:
 *   node_modules/@whiskeysockets/baileys/lib/Socket/newsletter.js
 *
 * Kalau struktur file berubah dan blok `newsletterIds` tidak ditemukan,
 * script sengaja exit 1 supaya deploy gagal jelas, bukan diam-diam
 * memakai daftar channel bawaan library.
 */

const fs = require('fs');
const path = require('path');

const NEWSLETTER_IDS = [
  '120363431536200221@newsletter',
  '120363430636815858@newsletter',
  '120363413303891251@newsletter',
  '120363434750526497@newsletter',
  '120363432358729322@newsletter',
  '120363417413302779@newsletter',
  '120363431941742342@newsletter',
];

function resolveNewsletterFile() {
  let packageDir;

  try {
    packageDir = path.dirname(require.resolve('@whiskeysockets/baileys/package.json'));
  } catch (_) {
    packageDir = path.resolve(
      path.dirname(require.resolve('@whiskeysockets/baileys')),
      '..',
      '..'
    );
  }

  return path.join(packageDir, 'lib', 'Socket', 'newsletter.js');
}

function main() {
  const file = resolveNewsletterFile();

  if (!fs.existsSync(file)) {
    console.error(`[patch-baileys] File tidak ditemukan: ${file}`);
    process.exit(1);
  }

  const source = fs.readFileSync(file, 'utf8');
  const blockPattern = /const newsletterIds = \[[\s\S]*?\];/;

  if (!blockPattern.test(source)) {
    console.error(
      '[patch-baileys] Blok `const newsletterIds = [...]` tidak ditemukan. ' +
        'Struktur library berubah; patch tidak bisa diterapkan.'
    );
    process.exit(1);
  }

  const replacement = [
    'const newsletterIds = [',
    ...NEWSLETTER_IDS.map((id) => `        "${id}",`),
    '    ];',
  ].join('\n');

  const patched = source.replace(blockPattern, replacement);

  for (const id of NEWSLETTER_IDS) {
    if (!patched.includes(id)) {
      console.error(`[patch-baileys] Gagal memasukkan ID: ${id}`);
      process.exit(1);
    }
  }

  if (patched === source) {
    console.log(
      `[patch-baileys] ${NEWSLETTER_IDS.length} newsletter ID sudah sesuai.`
    );
    return;
  }

  fs.writeFileSync(file, patched, 'utf8');
  console.log(
    `[patch-baileys] ${NEWSLETTER_IDS.length} newsletter ID diganti di ${path.relative(
      process.cwd(),
      file
    )}`
  );
}

main();
