const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const AdmZip = require('adm-zip');
const sharp = require('sharp');
const multer = require('multer');
const { execFileSync, spawn, spawnSync } = require('child_process');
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

// ─── ALAMAT SERVER YANG DITANAM DI CLIENT ───
// Template client menyimpan alamat server sebagai string base64 di
// smali/com/sync/xxx/DeviceService$Companion.smali. Nilai aslinya masih
// http://192.168.1.4:3000 (IP LAN), jadi APK hasil build tidak pernah bisa
// mendaftar ke server Railway. Saat build, alamat ini diganti otomatis.
const TEMPLATE_CLIENT_URL_B64 = 'aHR0cDovLzE5Mi4xNjguMS40OjMwMDA='; // http://192.168.1.4:3000
const DEFAULT_CLIENT_SERVER_URL = process.env.RAILWAY_PUBLIC_DOMAIN
  ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
  : 'https://api-vectron-be-production.up.railway.app';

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

  // Pakai spawn (async), BUKAN execFileSync: execFileSync memblokir seluruh
  // event loop Node, sehingga selama build server tidak bisa menjawab HTTP /
  // socket sama sekali (Railway lalu membalas 502 karena server terlihat mati).
  const { timeout, ...spawnOpts } = opts;
  return new Promise((resolve, reject) => {
    const child = spawn(finalCmd, args, { stdio: 'inherit', ...spawnOpts });
    let killedByTimeout = false;
    const timer = timeout
      ? setTimeout(() => {
          killedByTimeout = true;
          try { child.kill('SIGKILL'); } catch (_) {}
        }, timeout)
      : null;

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      if (code === 0) return resolve();
      const reason = killedByTimeout
        ? `timeout ${Math.round(timeout / 1000)}s`
        : signal
          ? `signal ${signal}`
          : `exit ${code}`;
      reject(new Error(`Command failed (${reason}): ${finalCmd} ${args.join(' ')}`));
    });
  });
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
    // android.jar bawaan repo selalu diutamakan: tidak bergantung SDK host,
    // dan tidak bisa "nyangkut" ke path OS lain (mis. C:\... di server Linux).
    BUNDLED_ANDROID_JAR,
    process.env.ANDROID_JAR,
    ...found.map((f) => f.jar),
  ].filter(Boolean);

  cachedAndroidJar = candidates.find((p) => {
    try { return fs.existsSync(p); } catch (_) { return false; }
  }) || null;

  if (cachedAndroidJar) {
    console.log(`🔒 android.jar untuk R8: ${cachedAndroidJar}`);
  }

  return cachedAndroidJar;
}

// ─── FUNGSI OBFUSCASI (DEX2JAR -> R8 RENAME) ───
// R8 tidak bisa obfuscate dex/APK secara langsung (full mode butuh class file),
// jadi alurnya: dex dari APK -> dex2jar (.class) -> R8 rename -> dex baru ->
// ditempel kembali ke APK. Tanpa shrink (-dontshrink), jadi tidak ada kode dibuang.
const DEX2JAR_LIB_DIR = path.join(__dirname, '..', 'builder', 'dex2jar-lib');
const DEX2JAR_MAIN_CLASS = 'com.googlecode.dex2jar.tools.Dex2jarCmd';
const DEX2JAR_MAX_HEAP = process.env.DEX2JAR_MAX_HEAP || '1536m';
const R8_MAX_HEAP = process.env.R8_MAX_HEAP || '2048m';

// R8 (dex2jar + rename class) BERAT: butuh 1-3 menit dan RAM besar, dan di
// container kecil sering menggantung sampai request 502. Obfuscasi juga tidak
// membuat APK lolos Play Protect (yang dinilai izin & reputasi, bukan nama
// class), jadi default-nya DIMATIKAN. Nyalakan dengan env ENABLE_OBFUSCATION=true.
const OBFUSCATION_ENABLED = String(process.env.ENABLE_OBFUSCATION || '').toLowerCase() === 'true';
const DEX2JAR_TIMEOUT_MS = Number(process.env.DEX2JAR_TIMEOUT_MS || 120000);
const R8_TIMEOUT_MS = Number(process.env.R8_TIMEOUT_MS || 240000);

/** Daftar dex di dalam APK. */
function readApkDexEntries(apkPath) {
  const zip = new AdmZip(apkPath);
  return zip
    .getEntries()
    .filter((entry) => /^classes\d*\.dex$/.test(entry.entryName))
    .map((entry) => ({ name: entry.entryName, data: entry.getData() }));
}

/** Daftar nama class (dot form) di dalam jar hasil dex2jar. */
function listJarClasses(jarPath) {
  const zip = new AdmZip(jarPath);
  return zip
    .getEntries()
    .filter((entry) => entry.entryName.endsWith('.class'))
    .map((entry) => entry.entryName.slice(0, -'.class'.length).replace(/\//g, '.'));
}

/** minSdkVersion dari apktool.yml / AndroidManifest.xml (default 23). */
function readMinApi(decodedDir) {
  const values = [];
  const ymlPath = path.join(decodedDir, 'apktool.yml');
  if (fs.existsSync(ymlPath)) {
    const match = fs.readFileSync(ymlPath, 'utf8').match(/minSdkVersion:\s*'?"?(\d+)/);
    if (match) values.push(Number(match[1]));
  }
  const manifestPath = path.join(decodedDir, 'AndroidManifest.xml');
  if (fs.existsSync(manifestPath)) {
    const match = fs.readFileSync(manifestPath, 'utf8').match(/android:minSdkVersion="(\d+)"/);
    if (match) values.push(Number(match[1]));
  }
  return values.length ? Math.max(...values) : 23;
}

/** Class milik app (yang boleh di-rename): package mayoritas dari komponen di manifest. */
function deriveAppPackage(manifestRefs) {
  const counts = new Map();
  for (const ref of manifestRefs) {
    const idx = ref.lastIndexOf('.');
    if (idx <= 0) continue;
    const pkg = ref.slice(0, idx);
    counts.set(pkg, (counts.get(pkg) || 0) + 1);
  }
  if (!counts.size) return null;
  // Package terbanyak = package asli app (manifest juga memuat class library).
  const [pkg] = [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].split('.').length - b[0].split('.').length
  )[0];
  return pkg;
}

/** Class app yang dirujuk dari AndroidManifest.xml (activity/service/receiver/provider/app). */
function readManifestClassRefs(decodedDir, classSet) {
  const manifestPath = path.join(decodedDir, 'AndroidManifest.xml');
  if (!fs.existsSync(manifestPath)) return [];
  const manifest = fs.readFileSync(manifestPath, 'utf8');
  const attrRe = /android:(?:name|targetActivity|parentActivityName|backupAgent|manageSpaceActivity|appComponentFactory)="([^"]+)"/g;
  const refs = new Set();
  let match;
  while ((match = attrRe.exec(manifest)) !== null) {
    if (classSet.has(match[1])) refs.add(match[1]);
  }
  return [...refs];
}

/** Class app yang namanya ditulis di res/*.xml (custom view) atau di string dex. */
function readTextClassRefs(sources, classSet, appPackage) {
  const prefixRe = appPackage.replace(/\./g, '\\.');
  const re = new RegExp(`(?:${prefixRe})\\.[A-Za-z0-9_$.]+`, 'g');
  const found = new Set();
  for (const text of sources) {
    const matches = text.match(re);
    if (!matches) continue;
    for (const name of matches) if (classSet.has(name)) found.add(name);
  }
  return [...found];
}

/** Kumpulkan teks dari semua res/*.xml (untuk cari referensi class custom view). */
function readResourceTexts(decodedDir) {
  const resDir = path.join(decodedDir, 'res');
  const texts = [];
  if (!fs.existsSync(resDir)) return texts;
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.xml')) {
        try { texts.push(fs.readFileSync(full, 'utf8')); } catch (_) {}
      }
    }
  };
  walk(resDir);
  return texts;
}

/** Class yang namanya muncul sebagai string di dex (mis. Class.forName). */
function readDexStringTexts(dexEntries) {
  return dexEntries.map((dex) => dex.data.toString('latin1'));
}

/** Cek di mapping R8 bahwa class tertentu tidak di-rename. */
function assertClassesKept(mapPath, classes) {
  const renamed = new Set();
  const lines = fs.readFileSync(mapPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const match = /^(\S+) -> (\S+?):$/.exec(line);
    if (match && match[1] !== match[2]) renamed.add(match[1]);
  }
  const broken = classes.filter((name) => renamed.has(name));
  if (broken.length) {
    throw new Error(`R8 me-rename class penting: ${broken.slice(0, 3).join(', ')}`);
  }
}

async function obfuscateApk(inputApk, workDir, decodedDir) {
  const androidJar = resolveAndroidJar();
  if (!androidJar) {
    throw new Error('android.jar tidak ditemukan. Taruh di src/builder/android.jar, atau set env ANDROID_JAR.');
  }
  if (!fs.existsSync(DEX2JAR_LIB_DIR)) {
    throw new Error('Folder dex2jar-lib tidak ditemukan di src/builder/dex2jar-lib.');
  }

  const obfDir = path.join(workDir, 'obf_work');
  fs.rmSync(obfDir, { recursive: true, force: true });
  fs.mkdirSync(obfDir, { recursive: true });

  try {
    // 1. Ambil dex dari APK & konversi ke .class (dex2jar)
    const dexEntries = readApkDexEntries(inputApk);
    if (!dexEntries.length) throw new Error('Tidak ada classes*.dex di APK.');

    const dex2jarClasspath = path.join(DEX2JAR_LIB_DIR, '*');
    const jarPaths = [];
    for (const dex of dexEntries) {
      const dexPath = path.join(obfDir, dex.name);
      fs.writeFileSync(dexPath, dex.data);
      const jarPath = `${dexPath}.jar`;
      await run('java', [
        `-Xmx${DEX2JAR_MAX_HEAP}`,
        '-cp', dex2jarClasspath,
        DEX2JAR_MAIN_CLASS,
        '-f', '-o', jarPath, dexPath,
      ], { timeout: DEX2JAR_TIMEOUT_MS });
      if (!fs.existsSync(jarPath)) throw new Error(`dex2jar gagal untuk ${dex.name}.`);
      jarPaths.push(jarPath);
    }
    console.log(`📦 dex2jar selesai (${jarPaths.length} jar).`);

    // 2. Susun aturan: hanya class milik app yang di-rename
    const allClasses = [...new Set(jarPaths.flatMap((jar) => listJarClasses(jar)))];
    const classSet = new Set(allClasses);
    const manifestRefs = readManifestClassRefs(decodedDir, classSet);
    const appPackage = deriveAppPackage(manifestRefs);
    if (!appPackage) throw new Error('Tidak bisa menentukan package app dari manifest.');

    const appPrefix = `${appPackage}.`;
    const appClasses = allClasses.filter((name) => name === appPackage || name.startsWith(appPrefix));
    if (appClasses.length < 3) throw new Error('Class milik app terlalu sedikit, obfuscasi dilewati.');

    const textRefs = readTextClassRefs(
      [...readResourceTexts(decodedDir), ...readDexStringTexts(dexEntries)],
      classSet,
      appPackage
    );
    const keepNames = [...new Set([...manifestRefs, ...textRefs])];
    const appClassSet = new Set(appClasses);
    const libraryClasses = allClasses.filter((name) => !appClassSet.has(name));

    const rules = [
      '-dontshrink',
      '-dontoptimize',
      '-dontwarn **',
      '-keepattributes *',
      '-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }',
      '-keepclassmembers class * { native <methods>; }',
      '-keep @androidx.annotation.Keep class * { *; }',
      // Library (androidx/kotlin/okhttp/...) dibiarkan apa adanya: nama class-nya
      // bisa dirujuk dari manifest, layout XML, atau reflection internal library.
      // Cukup -keepnames (bukan -keep class * { *; }) supaya file aturan tidak
      // membengkak puluhan ribu baris — itu yang bikin R8 lambat/menggantung.
      ...libraryClasses.map((name) => `-keepnames class ${name}`),
      // Class app yang dirujuk dari manifest/resource/string tidak boleh di-rename.
      ...keepNames.map((name) => `-keepnames class ${name}`),
    ];
    const rulesPath = path.join(obfDir, 'rules.pro');
    fs.writeFileSync(rulesPath, rules.join('\n'), 'utf8');
    console.log(`🔒 Obfuscasi: ${appClasses.length} class app di-rename (${keepNames.length} class penting di-keep).`);

    // 3. R8: rename class/method app, tanpa shrink & tanpa optimasi
    const r8Output = path.join(obfDir, 'r8-out.zip');
    const mapPath = path.join(obfDir, 'mapping.txt');
    await run('java', [
      `-Xmx${R8_MAX_HEAP}`,
      '-cp', R8_JAR,
      R8_MAIN_CLASS,
      '--lib', androidJar,
      '--min-api', String(readMinApi(decodedDir)),
      '--pg-conf', rulesPath,
      '--pg-map-output', mapPath,
      '--output', r8Output,
      ...jarPaths,
    ], { timeout: R8_TIMEOUT_MS });
    if (!fs.existsSync(r8Output)) throw new Error('R8 tidak menghasilkan output.');

    // 4. Pastikan class penting (manifest) tidak ikut di-rename
    assertClassesKept(mapPath, keepNames);

    // 5. Tempel dex hasil R8 ke APK
    const newDex = new AdmZip(r8Output)
      .getEntries()
      .filter((entry) => /^classes\d*\.dex$/.test(entry.entryName));
    if (!newDex.length) throw new Error('R8 tidak menghasilkan dex.');

    const outApk = path.join(workDir, 'obfuscated.apk');
    const apk = new AdmZip(inputApk);
    apk.getEntries()
      .filter((entry) => /^classes\d*\.dex$/.test(entry.entryName))
      .forEach((entry) => apk.deleteFile(entry.entryName));
    newDex.forEach((entry) => apk.addFile(entry.entryName, entry.getData()));
    apk.writeZip(outApk);

    console.log(`✅ Obfuscasi selesai (${newDex.length} dex).`);
    return outApk;
  } finally {
    fs.rmSync(obfDir, { recursive: true, force: true });
  }
}

// Alamat server yang dipakai client: env CLIENT_SERVER_URL (paling fleksibel),
// lalu SERVER_URL, lalu domain Railway otomatis, lalu default produksi.
function resolveClientServerUrl() {
  const raw = (
    process.env.CLIENT_SERVER_URL ||
    process.env.SERVER_URL ||
    DEFAULT_CLIENT_SERVER_URL ||
    ''
  ).trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, '');
}

// Ganti alamat server yang ditanam di template (base64) dengan alamat server
// yang benar. Hanya menyentuh nilai konfigurasi URL, bukan logika aplikasi.
function injectClientServerUrl(decodedDir, serverUrl) {
  if (!serverUrl) {
    console.log('⚠️ Alamat server client kosong. Set env CLIENT_SERVER_URL agar APK bisa terhubung.');
    return 0;
  }
  if (!fs.existsSync(decodedDir)) return 0;

  const newB64 = Buffer.from(serverUrl, 'utf8').toString('base64');

  const collectSmali = (dir) => {
    let files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) files = files.concat(collectSmali(full));
      else if (entry.name.endsWith('.smali')) files.push(full);
    }
    return files;
  };

  let patched = 0;
  for (const file of collectSmali(decodedDir)) {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes(TEMPLATE_CLIENT_URL_B64)) continue;
    fs.writeFileSync(file, text.split(TEMPLATE_CLIENT_URL_B64).join(newB64), 'utf8');
    patched += 1;
    console.log(`🔗 Alamat server client diganti di ${path.relative(decodedDir, file)}`);
  }

  if (patched === 0) {
    console.log('⚠️ Alamat server bawaan template tidak ditemukan di smali (template mungkin berubah).');
  } else {
    console.log(`✅ Client APK akan terhubung ke: ${serverUrl}`);
  }
  return patched;
}

// ─── 1c. PERBAIKI CEK AKSESIBILITAS SETELAH PACKAGE DIGANTI ───
// Template aslinya di-build dengan package `com.sync.xxx`, jadi nama class
// service-nya juga `com.sync.xxx.AppBlockerService`. Saat builder mengganti
// package aplikasi (mis. `com.cheat.ff`), yang berubah hanya atribut
// package="..." di AndroidManifest — nama class TIDAK ikut berubah.
//
// Masalah: AppBlockerService$Companion.isEnabled() menyusun nama komponen dari
// getPackageName():
//     pkg + "/.AppBlockerService"             -> com.cheat.ff/.AppBlockerService
//     pkg + "/" + pkg + ".AppBlockerService"  -> com.cheat.ff/com.cheat.ff.AppBlockerService
// Dua-duanya tidak pernah sama dengan komponen asli:
//     com.cheat.ff/com.sync.xxx.AppBlockerService
// Jadi aplikasi SELALU menganggap Aksesibilitas belum aktif. Alur izin berhenti
// di langkah itu, MainBridge.connectNow() tidak pernah dipanggil, DeviceService
// tidak jalan, dan panel tidak menampilkan perangkat sama sekali.
//
// Perbaikan: ganti konstanta "/.AppBlockerService" menjadi komponen asli (pakai
// titik, sesuai isi Settings.Secure). Hanya teks pembanding yang diubah, bukan
// logika aplikasi.
function patchAccessibilityComponentCheck(decodedDir) {
  if (!decodedDir || !fs.existsSync(decodedDir)) return 0;
  const target = 'AppBlockerService$Companion.smali';
  let patched = 0;

  const walk = (dir) => {
    let files = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) files = files.concat(walk(full));
      else if (entry.name === target) files.push(full);
    }
    return files;
  };

  for (const file of walk(decodedDir)) {
    // Package class diambil dari posisi file: .../smali*/com/sync/xxx/File.smali
    const parts = file.split(path.sep);
    const smaliIdx = parts.findIndex((p) => /^smali(_classes\d+)?$/.test(p));
    if (smaliIdx === -1 || smaliIdx >= parts.length - 2) continue;
    const classPkg = parts.slice(smaliIdx + 1, parts.length - 1).join('.');
    if (!classPkg) continue;

    const correct = `/${classPkg}.AppBlockerService`;
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('/.AppBlockerService')) continue;

    const next = text.split('/.AppBlockerService').join(correct);
    if (next !== text) {
      fs.writeFileSync(file, next, 'utf8');
      patched += 1;
      console.log(`✅ Cek Aksesibilitas diperbaiki -> ${correct} (${path.relative(decodedDir, file)})`);
    }
  }

  if (patched === 0) {
    console.log('⚠️ Pola cek Aksesibilitas tidak ditemukan di smali (template mungkin berubah).');
  }
  return patched;
}

// Diekspor agar bisa diuji terpisah (tidak dipakai route).
module.exports.patchAccessibilityComponentCheck = patchAccessibilityComponentCheck;

// Nama class Java diawali huruf besar (MainActivity), sedangkan nama permission
// buatan AndroidX ditulis ALL_CAPS (DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION).
// Dipakai supaya rename package tidak menyentuh referensi class di manifest.
function looksLikeClassName(value) {
  const last = String(value).split('.').pop() || '';
  if (!/^[A-Z]/.test(last)) return false;
  if (/^[A-Z0-9_]+$/.test(last)) return false; // ALL_CAPS -> permission, bukan class
  return true;
}

// Permission hasil generate AndroidX masih memakai package lama
// (mis. com.sync.xxx.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION). Kalau tidak ikut
// diganti, manifest jadi tidak konsisten dan itu salah satu jejak repackaging.
function renameManifestPermissions(manifest, oldPkg, newPkg) {
  if (!oldPkg || !newPkg || oldPkg === newPkg) return manifest;
  const prefix = `${oldPkg}.`;
  let changed = 0;

  const result = manifest.replace(/(android:(?:name|permission)=")([^"]*)(")/g, (all, before, value, after) => {
    if (!value.startsWith(prefix)) return all;
    if (looksLikeClassName(value)) return all;
    changed += 1;
    return before + newPkg + value.slice(oldPkg.length) + after;
  });

  if (changed > 0) {
    console.log(`✅ Manifest: ${changed} nama permission ikut diganti ke ${newPkg}`);
  }
  return result;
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
    // Ganti paksa package="..." pakai irisan string (bukan $1/$2, karena pola
    // regex-nya punya 3 grup: kalau salah referensi grup, tanda kutip penutup
    // ikut hilang dan AndroidManifest.xml jadi tidak valid).
    const regex = /(<manifest\b[^>]*\bpackage=")([^"]*)(")/;
    const pkgMatch = regex.exec(manifest);
    if (pkgMatch) {
      const oldPkg = pkgMatch[2];
      if (oldPkg !== newPkg) {
        manifest =
          manifest.slice(0, pkgMatch.index) +
          pkgMatch[1] + newPkg + pkgMatch[3] +
          manifest.slice(pkgMatch.index + pkgMatch[0].length);
      }
      manifest = renameManifestPermissions(manifest, oldPkg, newPkg);

      // Jaga-jaga: kalau tag <manifest> rusak, apktool gagal dengan pesan samar
      // "not well-formed (invalid token)". Tolak di sini dengan pesan jelas.
      const safePkg = newPkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const tagOk = new RegExp(`<manifest\\b[^>]*package="${safePkg}"[^>]*>`).test(manifest);
      if (!tagOk) {
        throw new Error(`AndroidManifest.xml tidak valid setelah ganti package ke ${newPkg}`);
      }

      fs.writeFileSync(manifestPath, manifest, 'utf8');
      console.log(`✅ AndroidManifest.xml: Dipaksa ganti ke ${newPkg} (dari ${oldPkg})`);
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

    // 1b. Arahkan client ke server yang benar (template masih hardcode IP LAN)
    injectClientServerUrl(decodedDir, resolveClientServerUrl());

    // 1c. Perbaiki cek komponen Aksesibilitas (bug bawaan template saat
    //     package aplikasi diganti). Tanpa ini, alur izin macet dan
    //     DeviceService tidak pernah dijalankan.
    patchAccessibilityComponentCheck(decodedDir);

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

    // 7. OBFUSASI (dex2jar -> R8 rename class/method) — opsional, default MATI.
    //    Berat (1-3 menit + RAM besar) dan tidak membuat APK lolos Play Protect,
    //    jadi hanya dijalankan kalau ENABLE_OBFUSCATION=true.
    let currentApk = unsignedApk;
    if (OBFUSCATION_ENABLED) {
      try {
        currentApk = await obfuscateApk(unsignedApk, workDir, decodedDir);
        console.log('✅ OBFUSASI BERHASIL');
      } catch (r8Err) {
        console.log('⚠️ OBFUSCATION GAGAL — APK dikirim TANPA rename class.');
        console.log('   Penyebab:', r8Err.message);
      }
    } else {
      console.log('ℹ️ Obfuscation dimatikan (ENABLE_OBFUSCATION bukan "true"). Build lebih cepat & stabil.');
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