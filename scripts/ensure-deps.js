'use strict';

/**
 * Dijalankan lewat `prestart` sebelum `npm start`.
 *
 * Di panel Pterodactyl, startup command egg sering di-lock dan tidak bisa
 * diedit. Script ini memastikan dependency sudah terinstall kalau source
 * di-upload via SFTP/file manager (tanpa node_modules dari Windows).
 *
 * Kalau node_modules sudah lengkap, script langsung selesai tanpa efek.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const required = ['express', 'sharp', '@whiskeysockets/baileys'];

const missing = required.filter((name) => {
  const pkgJson = path.join(root, 'node_modules', ...name.split('/'), 'package.json');
  return !fs.existsSync(pkgJson);
});

if (missing.length === 0) {
  process.exit(0);
}

console.log(`[ensure-deps] node_modules belum lengkap (${missing.join(', ')}), menjalankan install...`);

const hasLock = fs.existsSync(path.join(root, 'package-lock.json'));
const npmArgs = hasLock
  ? ['ci', '--omit=dev', '--no-audit', '--no-fund']
  : ['install', '--omit=dev', '--no-audit', '--no-fund'];

const isWin = process.platform === 'win32';
const result = spawnSync(isWin ? 'npm.cmd' : 'npm', npmArgs, {
  cwd: root,
  stdio: 'inherit',
  shell: isWin,
});

if (result.error) {
  console.error('[ensure-deps] gagal menjalankan npm:', result.error.message);
  process.exit(1);
}

process.exit(typeof result.status === 'number' ? result.status : 1);
