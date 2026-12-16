const path = require('path');
const crypto = require('crypto');
const { ROOT_DIR } = require('../config/constants');
const {
  readJsonSafe,
  writeJsonSafe,
  ensureDirectoryExists,
} = require('../utils/fileManager');

const LAB_DB_DIR = path.join(ROOT_DIR, 'database');
const LAB_LINKS_FILE = path.join(LAB_DB_DIR, 'lab_links.json');
const LAB_CAPTURES_FILE = path.join(LAB_DB_DIR, 'lab_captures.json');
const LAB_UPLOAD_DIR = path.join(ROOT_DIR, 'uploads', 'lab');

function loadLinks() {
  return readJsonSafe(LAB_LINKS_FILE, []);
}

function saveLinks(list) {
  return writeJsonSafe(LAB_LINKS_FILE, list);
}

function loadCaptures() {
  return readJsonSafe(LAB_CAPTURES_FILE, []);
}

function saveCaptures(list) {
  return writeJsonSafe(LAB_CAPTURES_FILE, list);
}

function loadLinkById(id) {
  if (!id) return null;
  return loadLinks().find((link) => link.id === id) || null;
}

function makeLinkId() {
  return crypto.randomBytes(4).toString('hex');
}

function makeCaptureId() {
  return 'cap_' + crypto.randomBytes(6).toString('hex');
}

function ensureLabUploadDir() {
  ensureDirectoryExists(LAB_UPLOAD_DIR);
  return LAB_UPLOAD_DIR;
}

function isSafeMediaFile(filename) {
  if (!filename || typeof filename !== 'string') return false;
  if (filename !== path.basename(filename)) return false;
  return /^[a-zA-Z0-9_.-]+$/.test(filename);
}

module.exports = {
  LAB_DB_DIR,
  LAB_LINKS_FILE,
  LAB_CAPTURES_FILE,
  LAB_UPLOAD_DIR,
  loadLinks,
  saveLinks,
  loadCaptures,
  saveCaptures,
  loadLinkById,
  makeLinkId,
  makeCaptureId,
  ensureLabUploadDir,
  isSafeMediaFile,
};
