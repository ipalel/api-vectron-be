const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const sharp = require('sharp');
const multer = require('multer');
const { execFileSync, spawnSync } = require('child_process');
const { TEMPLATE_CLIENT_FILE, BUILDER_HISTORY_FILE } = require('../config/constants');

// ─── KONFIGURASI FOLDER ───
const BUILD_OUTPUT_DIR = path.join(__dirname, '..', 'builds');
const WORK_DIR = path.join(__dirname, '..', 'apk_work');
const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads');
const JAVA_DIR = path.join(__dirname, '..', 'java_runtime');

if (!fs.existsSync(BUILD_OUTPUT_DIR)) fs.mkdirSync(BUILD_OUTPUT_DIR, { recursive: true });
if (!fs.existsSync(WORK_DIR)) fs.mkdirSync(WORK_DIR, { recursive: true });
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(JAVA_DIR)) fs.mkdirSync(JAVA_DIR, { recursive: true });

// ─── KONFIGURASI TOOLS ───
const APKTOOL_JAR = path.join(__dirname, '..', 'builder', 'apktool.jar');
const UBER_SIGNER_PATH = path.join(__dirname, '..', 'builder', 'uber-apk-signer.jar');
const KEYSTORE_PATH = path.join(__dirname, '..', 'builder', 'my-release-key.jks');
const KEYSTORE_PASS = process.env.KEYSTORE_PASS || 'Dhamzzx123'; 
const KEY_ALIAS = 'mykey';

// ─── TOOLS OBFUSSIASI (R8 MINIFY + RENAME) ───
const R8_JAR = path.join(__dirname, '..', 'builder', 'r8.jar');
const R8_MAIN_CLASS = 'com.android.tools.r8.R8';
// android.jar = library wajib R8. Default: yang sudah dibundel di repo,
// jadi tidak perlu set env ANDROID_JAR di Windows maupun VPS/Railway.
const BUNDLED_ANDROID_JAR = path.join(__dirname, '..', 'builder', 'android.jar');

const upload = multer({ dest: UPLOAD_DIR, limits: { fileSize: 5 * 1024 * 1024 } });
exports.uploadIcon = upload.single('icon');

// ─── JAVA RUNTIME (cross-platform: Windows lokal & Linux VPS) ───
// Strategi: pakai Java 17+ dari sistem (JAVA_HOME / PATH) bila ada. Kalau tidak,
// pakai JRE portable yang sudah tersimpan. Kalau belum ada, unduh JRE portable
// Adoptium sesuai OS & arsitektur (Linux x64 VPS, Windows x64 lokal, dst).
const JAVA_EXE = process.platform === 'win32' ? 'java.exe' : 'java';
const JAVA_PLATFORM_TAG = `${process.platform}-${process.arch}`;
const JAVA_MIN_MAJOR = 17;
const WINDOWS_TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
// bsdtar bawaan Windows bisa mengekstrak .zip; di Linux/macOS pakai tar sistem.
const TAR_BIN =
  process.platform === 'win32' && fs.existsSync(WINDOWS_TAR) ? WINDOWS_TAR : 'tar';

let cachedJavaPath = null;
let javaPreparePromise = null;

/** Versi major Java dari executable, atau null bila tidak bisa dijalankan. */
function getJavaMajorVersion(bin) {
  try {
    const result = spawnSync(bin, ['-version'], { encoding: 'utf8', timeout: 15000 });
    if (result.error) return null;
    const text = `${result.stdout || ''}\n${result.stderr || ''}`;
    const match = text.match(/version "(\d+)(?:\.(\d+))?/);
    if (!match) return null;
    const major = Number(match[1]);
    return major === 1 ? Number(match[2]) : major;
  } catch (_) {
    return null;
  }
}

/** Cari Java 17+ dari JAVA_HOME atau PATH. */
function findSystemJava() {
  if (process.env.JAVA_HOME) {
    const javaHomeBin = path.join(process.env.JAVA_HOME, 'bin', JAVA_EXE);
    if (fs.existsSync(javaHomeBin) && getJavaMajorVersion(javaHomeBin) >= JAVA_MIN_MAJOR) {
      return javaHomeBin;
    }
  }
  if (getJavaMajorVersion('java') >= JAVA_MIN_MAJOR) return 'java';
  return null;
}

/** URL JRE portable Adoptium sesuai OS & arsitektur backend. */
function adoptiumJreUrl() {
  // Windows selalu pakai build x64 (Windows ARM64 menjalankan Java x64 via emulasi).
  // Linux/macOS mengikuti arsitektur proses (x64 atau ARM64).
  const arch =
    process.platform === 'win32'
      ? 'x64'
      : process.arch === 'arm64'
        ? 'aarch64'
        : process.arch === 'arm'
          ? 'arm'
          : 'x64';
  // Rilis Temurin 17 terbaru yang menyediakan JRE untuk semua platform target.
  const releaseTag = 'jdk-17.0.21.1%2B2';
  const versionTag = '17.0.21.1_2';
  const files = {
    linux: `OpenJDK17U-jre_${arch}_linux_hotspot_${versionTag}.tar.gz`,
    darwin: `OpenJDK17U-jre_${arch}_mac_hotspot_${versionTag}.tar.gz`,
    win32: `OpenJDK17U-jre_${arch}_windows_hotspot_${versionTag}.zip`,
  };
  const file = files[process.platform];
  if (!file) {
    throw new Error(
      `Platform ${process.platform} belum didukung untuk JRE portable. ` +
        'Install Java 17 manual lalu set JAVA_HOME.'
    );
  }
  return `https://github.com/adoptium/temurin17-binaries/releases/download/${releaseTag}/${file}`;
}

/** Download HTTPS dengan dukungan redirect (GitHub release -> CDN). */
function downloadFile(url, destination, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('Terlalu banyak redirect saat mengunduh Java.'));
    https
      .get(url, { headers: { 'User-Agent': 'x-gtr4sh-builder' } }, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          response.resume();
          return resolve(downloadFile(response.headers.location, destination, redirects + 1));
        }
        if (response.statusCode !== 200) {
          response.resume();
          return reject(new Error(`Gagal mengunduh Java (HTTP ${response.statusCode}).`));
        }
        const file = fs.createWriteStream(destination);
        response.pipe(file);
        file.on('finish', () => file.close(() => resolve()));
        file.on('error', reject);
        response.on('error', reject);
      })
      .on('error', reject);
  });
}

/** Pastikan Java tersedia: sistem -> portable tersimpan -> unduh portable. */
async function ensureJava() {
  if (cachedJavaPath) return cachedJavaPath;
  if (javaPreparePromise) return javaPreparePromise;

  javaPreparePromise = (async () => {
    const systemJava = findSystemJava();
    if (systemJava) {
      console.log(`☕ Menggunakan Java sistem: ${systemJava}`);
      cachedJavaPath = systemJava;
      return systemJava;
    }

    const portableJava = path.join(JAVA_DIR, 'bin', JAVA_EXE);
    if (fs.existsSync(portableJava)) {
      if (process.platform !== 'win32') {
        try { fs.chmodSync(portableJava, 0o755); } catch (_) {}
      }
      if (getJavaMajorVersion(portableJava) >= JAVA_MIN_MAJOR) {
        console.log(`☕ Menggunakan JRE portable: ${portableJava}`);
        cachedJavaPath = portableJava;
        return portableJava;
      }
    }

    console.log(
      `⬇️ Java ${JAVA_MIN_MAJOR}+ tidak ditemukan. Mengunduh JRE portable untuk ${JAVA_PLATFORM_TAG}...`
    );
    try { fs.rmSync(JAVA_DIR, { recursive: true, force: true }); } catch (_) {}
    fs.mkdirSync(JAVA_DIR, { recursive: true });

    const javaUrl = adoptiumJreUrl();
    const archivePath = path.join(JAVA_DIR, javaUrl.endsWith('.zip') ? 'java.zip' : 'java.tar.gz');

    try {
      await downloadFile(javaUrl, archivePath);
      console.log('📦 Ekstrak Java...');
      execFileSync(
        TAR_BIN,
        ['-xf', archivePath, '-C', JAVA_DIR, '--strip-components=1'],
        { stdio: 'inherit' }
      );
    } finally {
      try { fs.unlinkSync(archivePath); } catch (_) {}
    }

    if (!fs.existsSync(portableJava)) {
      throw new Error(
        'Ekstraksi JRE gagal: executable Java tidak ditemukan. ' +
          'Install Java 17 manual lalu set JAVA_HOME.'
      );
    }

    if (process.platform !== 'win32') {
      try { fs.chmodSync(portableJava, 0o755); } catch (_) {}
    }
    fs.writeFileSync(path.join(JAVA_DIR, '.platform'), JAVA_PLATFORM_TAG, 'utf8');
    console.log('✅ JRE portable siap digunakan.');

    cachedJavaPath = portableJava;
    return portableJava;
  })();

  try {
    return await javaPreparePromise;
  } finally {
    javaPreparePromise = null;
  }
}

// Pemanasan di background: build pertama di VPS tidak perlu menunggu unduhan JRE
// (kalau Java sistem belum tersedia). Error hanya dicatat; build akan mencoba lagi.
ensureJava().catch((err) => {
  console.log('⚠️ Java belum siap:', err.message);
});

// ─── FUNGSI RUN ───
async function run(cmd, args, opts = {}) {
  let finalCmd = cmd;
  if (cmd === 'java') {
    finalCmd = await ensureJava();
  }
  return execFileSync(finalCmd, args, { stdio: 'inherit', ...opts });
}

// ─── FUNGSI OBFUSCASI (R8 MINIFY + RENAME CLASSES/METHODS) ───
// Cari android.jar (library R8). Urutan: env ANDROID_JAR -> android.jar bawaan repo
// -> Android SDK yang terpasang di OS (Windows lokal / Linux VPS / Railway).
let cachedAndroidJar;

function resolveAndroidJar() {
  if (cachedAndroidJar !== undefined) return cachedAndroidJar;

  const isWin = process.platform === 'win32';
  const sdkRoots = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.ANDROID_SDK,
    isWin ? path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk') : null,
    isWin ? path.join(process.env.USERPROFILE || '', 'AppData', 'Local', 'Android', 'Sdk') : null,
    isWin ? 'C:\\developer-tools\\android\\android-sdk' : null,
    isWin ? null : '/opt/android-sdk',
    isWin ? null : '/opt/android',
    isWin ? null : '/usr/lib/android-sdk',
    isWin ? null : '/usr/local/lib/android/sdk',
    isWin ? null : '/root/Android/Sdk',
    isWin ? null : '/home/runner/android-sdk',
    path.join(os.homedir(), 'Android', 'Sdk'),
    path.join(os.homedir(), 'android-sdk'),
  ].filter(Boolean);

  // Kumpulkan semua platforms/android-<api>/android.jar, pilih API tertinggi.
  const found = [];
  for (const root of sdkRoots) {
    const platformsDir = path.join(root, 'platforms');
    if (!fs.existsSync(platformsDir)) continue;
    let entries = [];
    try { entries = fs.readdirSync(platformsDir); } catch (_) { continue; }
    for (const entry of entries) {
      const match = /^android-(\d+)$/.exec(entry);
      if (!match) continue;
      const jar = path.join(platformsDir, entry, 'android.jar');
      if (fs.existsSync(jar)) found.push({ api: Number(match[1]), jar });
    }
  }
  found.sort((a, b) => b.api - a.api);

  const candidates = [
    process.env.ANDROID_JAR,
    BUNDLED_ANDROID_JAR,
    ...found.map((f) => f.jar),
  ].filter(Boolean);

  cachedAndroidJar = candidates.find((p) => {
    try { return fs.existsSync(p); } catch (_) { return false; }
  }) || null;

  return cachedAndroidJar;
}

async function obfuscateApk(inputApk, outputApk) {
  const androidJar = resolveAndroidJar();
  if (!androidJar) {
    throw new Error(
      'android.jar tidak ditemukan. Taruh di src/builder/android.jar, atau set env ANDROID_JAR.'
    );
  }
  console.log('🔒 Obfuscasi APK (R8 minify + rename classes)...');
  console.log(`📚 Library R8: ${androidJar}`);
  await run('java', [
    '-cp', R8_JAR,
    R8_MAIN_CLASS,
    '--lib', androidJar,
    '--output', outputApk,
    inputApk,
  ]);
}

// ─── 1. FUNGSI GANTI PACKAGE (SUPER BRUTAL - NO SKIP) ───
function forceReplacePackage(decodedDir, newPkg) {
  if (!newPkg) return;
  console.log(`🔄 Memaksa ganti package menjadi: ${newPkg}`);

  // 1. EDIT APKTOOL.YML
  const ymlPath = path.join(decodedDir, 'apktool.yml');
  if (fs.existsSync(ymlPath)) {
    let yml = fs.readFileSync(ymlPath, 'utf8');
    yml = yml.replace(/renameManifestPackage:.*/g, ''); // Hapus yg lama
    yml = yml.replace(/(version:.*)/, `$1\nrenameManifestPackage: ${newPkg}`); // Tambah yg baru
    fs.writeFileSync(ymlPath, yml, 'utf8');
    console.log(`✅ apktool.yml: Di-set ke ${newPkg}`);
  }

  // 2. FORCE EDIT ANDROIDMANIFEST.XML
  const manifestPath = path.join(decodedDir, 'AndroidManifest.xml');
  if (fs.existsSync(manifestPath)) {
    let manifest = fs.readFileSync(manifestPath, 'utf8');
    // Ganti paksa package="..." menggunakan regex
    const regex = /(<manifest\b[^>]*\bpackage=")[^"]*(")/;
    if (regex.test(manifest)) {
      manifest = manifest.replace(regex, `$1${newPkg}$2`);
      fs.writeFileSync(manifestPath, manifest, 'utf8');
      console.log(`✅ AndroidManifest.xml: Dipaksa ganti ke ${newPkg}`);
    } else {
      console.log(`❌ ERROR: Atribut package="..." tidak ketemu di Manifest!`);
    }
  }
}

// ─── 2. FUNGSI GANTI NAMA APP ───
function replaceAppName(decodedDir, newAppName) {
  const safeName = newAppName.replace(/[<>&'"\\]/g, '').trim();
  if (!safeName) return;

  const stringsPath = path.join(decodedDir, 'res', 'values', 'strings.xml');
  if (fs.existsSync(stringsPath)) {
    let xml = fs.readFileSync(stringsPath, 'utf8');
    if (/<string name="app_name">[^<]*<\/string>/.test(xml)) {
      xml = xml.replace(/<string name="app_name">[^<]*<\/string>/, `<string name="app_name">${safeName}</string>`);
    } else {
      xml = xml.replace('</resources>', `    <string name="app_name">${safeName}</string>\n</resources>`);
    }
    fs.writeFileSync(stringsPath, xml, 'utf8');
  }

  const manifestPath = path.join(decodedDir, 'AndroidManifest.xml');
  if (fs.existsSync(manifestPath)) {
    let manifest = fs.readFileSync(manifestPath, 'utf8');
    manifest = manifest.replace(/android:label="[^"]*"/g, 'android:label="@string/app_name"');
    fs.writeFileSync(manifestPath, manifest, 'utf8');
    console.log(`✅ Nama App: ${safeName}`);
  }
}

// ─── 3. FUNGSI GANTI ICON ───
async function replaceIcon(decodedDir, iconPath) {
  const sizes = [
    { folder: 'mipmap-mdpi', size: 48 },
    { folder: 'mipmap-hdpi', size: 72 },
    { folder: 'mipmap-xhdpi', size: 96 },
    { folder: 'mipmap-xxhdpi', size: 144 },
    { folder: 'mipmap-xxxhdpi', size: 192 },
  ];

  for (const s of sizes) {
    const targetDir = path.join(decodedDir, 'res', s.folder);
    if (!fs.existsSync(targetDir)) continue;
    const resized = await sharp(iconPath).resize(s.size, s.size).png().toBuffer();
    fs.writeFileSync(path.join(targetDir, 'ic_launcher.png'), resized);
    const roundPath = path.join(targetDir, 'ic_launcher_round.png');
    if (fs.existsSync(roundPath)) fs.writeFileSync(roundPath, resized);
  }

  const dirsToDelete = ['mipmap-anydpi-v26', 'mipmap-anydpi', 'mipmap-v26'];
  for (const dir of dirsToDelete) {
    const p = path.join(decodedDir, 'res', dir);
    if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
  }
  console.log('✅ Ikon diganti & cache adaptive dihapus.');
}

// ─── 4. FUNGSI AUTO CLEANUP ───
function cleanupOldFiles() {
  const now = Date.now();
  const MAX_AGE_MS = 24 * 60 * 60 * 1000;

  if (fs.existsSync(WORK_DIR)) {
    fs.readdirSync(WORK_DIR).forEach(dir => {
      const fullPath = path.join(WORK_DIR, dir);
      try {
        if (fs.statSync(fullPath).isDirectory() && (now - fs.statSync(fullPath).mtimeMs > MAX_AGE_MS)) {
          fs.rmSync(fullPath, { recursive: true, force: true });
        }
      } catch (e) {}
    });
  }

  if (fs.existsSync(BUILD_OUTPUT_DIR)) {
    fs.readdirSync(BUILD_OUTPUT_DIR).forEach(file => {
      const fullPath = path.join(BUILD_OUTPUT_DIR, file);
      try {
        if (fs.statSync(fullPath).isFile() && file.endsWith('.apk') && (now - fs.statSync(fullPath).mtimeMs > MAX_AGE_MS)) {
          fs.unlinkSync(fullPath);
        }
      } catch (e) {}
    });
  }
}

cleanupOldFiles();
setInterval(cleanupOldFiles, 60 * 60 * 1000);

// ─── 5. FUNGSI UTAMA BUILD CLIENT ───
exports.buildClient = async (req, res) => {
  const { uid, appName, appVersion, packageName, webviewUrl, htmlCode, mode } = req.body;
  if (!uid) return res.status(400).json({ error: 'UID required' });
  if (!fs.existsSync(TEMPLATE_CLIENT_FILE)) {
    console.error('❌ Template APK tidak ditemukan:', TEMPLATE_CLIENT_FILE);
    return res.status(404).json({ error: 'Template APK tidak ditemukan' });
  }

  const workDir = path.join(WORK_DIR, `build-${Date.now()}`);
  const decodedDir = path.join(workDir, 'decoded');
  const unsignedApk = path.join(workDir, 'unsigned.apk');
  const signedOutputDir = path.join(workDir, 'signed_output');

  try {
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(signedOutputDir, { recursive: true });

    // 1. Dekompilasi
    console.log('🔧 1. Dekompilasi APK...');
    await run('java', ['-jar', APKTOOL_JAR, 'd', '-f', '-o', decodedDir, TEMPLATE_CLIENT_FILE]);

    // 2. Ganti Nama App
    if (appName) replaceAppName(decodedDir, appName);

    // 3. FORCE GANTI PACKAGE (Selalu jalan kalau packageName diisi)
    if (packageName) forceReplacePackage(decodedDir, packageName);

    // 4. Ganti Icon
    if (req.file) {
      try {
        await replaceIcon(decodedDir, req.file.path);
        try { fs.unlinkSync(req.file.path); } catch (_) {}
      } catch (iconErr) {
        console.log('⚠️ Gagal ganti ikon:', iconErr.message);
      }
    }

    // 5. Suntik Assets
    const assetsDir = path.join(decodedDir, 'assets');
    if (!fs.existsSync(assetsDir)) fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'uid.json'), JSON.stringify({ uid }));
    if (mode === 'url' && webviewUrl) fs.writeFileSync(path.join(assetsDir, 'webview_url.txt'), webviewUrl);
    else if (mode === 'html' && htmlCode) fs.writeFileSync(path.join(assetsDir, 'custom_html.txt'), htmlCode);

    // 6. Kompilasi Ulang
    console.log('🔧 2. Kompilasi ulang APK...');
    await run('java', ['-jar', APKTOOL_JAR, 'b', decodedDir, '-o', unsignedApk]);

    // 7. OBFUSASI (R8 MINIFY + RENAME CLASSES/METHODS)
    //    Tujuannya: mengurangi metadata / nama class yang bisa di-flag Play Protect.
    const obfuscatedApk = path.join(workDir, 'obfuscated.apk');
    const obfuscatedJar = path.join(workDir, 'obfuscated.jar');
    let currentApk = unsignedApk;
    try {
      await obfuscateApk(unsignedApk, obfuscatedJar);
      fs.copyFileSync(obfuscatedJar, obfuscatedApk);
      currentApk = obfuscatedApk;
      console.log('✅ OBFUSASI BERHASIL');
    } catch (r8Err) {
      console.log('⚠️ R8 obfuscation gagal, build tetap lanjut tanpa obfuscasi. Error:', r8Err.message);
    }

    // 8. Signing
    console.log('🔐 4. Menandatangani APK...');
    await run('java', [
      '-jar', UBER_SIGNER_PATH,
      '-a', currentApk,
      '--ks', KEYSTORE_PATH,
      '--ksAlias', KEY_ALIAS,
      '--ksPass', KEYSTORE_PASS,
      '--ksKeyPass', KEYSTORE_PASS,
      '--allowResign',
      '--out', signedOutputDir,
    ]);

    // 9. Ambil hasil & Kirim
    const signedFiles = fs.readdirSync(signedOutputDir).filter(f => f.endsWith('.apk'));
    if (signedFiles.length === 0) throw new Error('Signing gagal: APK tidak ditemukan.');
    
    const actualSignedApk = path.join(signedOutputDir, signedFiles[0]);
    const safeName = (appName || 'app').replace(/[^a-zA-Z0-9_\-]/g, '_').substring(0, 60);
    const finalName = `${safeName}_v${appVersion || '1.0'}.apk`;
    const finalPath = path.join(BUILD_OUTPUT_DIR, finalName);
    
    fs.copyFileSync(actualSignedApk, finalPath);
    console.log('✅ BUILD SUKSES:', finalName);

    res.download(finalPath, finalName, (err) => {
      if (err && !res.headersSent) res.status(500).end();
    });

  } catch (error) {
    console.error('❌ Build Error:', error.message);
    if (!res.headersSent) res.status(500).json({ error: 'Gagal build APK: ' + error.message });
  }
};

// ─── FUNGSI DOWNLOAD ULANG ───
exports.downloadBuiltApk = (req, res) => {
  const filePath = path.join(BUILD_OUTPUT_DIR, req.params.filename);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File tidak ditemukan' });
  res.download(filePath, req.params.filename);
};

// ─── FUNGSI HISTORY ───
exports.getHistory = (req, res) => {
  try {
    if (!fs.existsSync(BUILDER_HISTORY_FILE)) return res.json({ history: [] });
    const allHistory = JSON.parse(fs.readFileSync(BUILDER_HISTORY_FILE, 'utf8') || '{}');
    res.json({ history: allHistory[req.uid] || [] });
  } catch (error) {
    res.status(500).json({ error: 'Gagal ambil history' });
  }
};

exports.saveHistory = (req, res) => {
  try {
    const { history } = req.body;
    if (!Array.isArray(history)) return res.status(400).json({ error: 'Format salah' });
    let allHistory = {};
    if (fs.existsSync(BUILDER_HISTORY_FILE)) {
      allHistory = JSON.parse(fs.readFileSync(BUILDER_HISTORY_FILE, 'utf8') || '{}');
    }
    allHistory[req.uid] = history;
    fs.writeFileSync(BUILDER_HISTORY_FILE, JSON.stringify(allHistory, null, 2), 'utf8');
    res.json({ status: 'success' });
  } catch (error) {
    res.status(500).json({ error: 'Gagal simpan history' });
  }
};