const os = require('os');

/**
 * Format current timestamp in Asia/Jakarta (WIB - UTC+7)
 * Output: YYYY-MM-DD HH:mm:ss.SSS WIB
 */
function getTimestamp() {
  const now = new Date();
  const options = {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  };
  const dateStr = new Intl.DateTimeFormat('sv-SE', options).format(now);
  const ms = String(now.getMilliseconds()).padStart(3, '0');
  return `${dateStr}.${ms} WIB`;
}

function formatLevel(level) {
  return `[${level.padEnd(5, ' ')}]`;
}

function formatScope(scope) {
  return `[${String(scope).toUpperCase().padEnd(8, ' ')}]`;
}

const logger = {
  getTimestamp,

  banner: (port = 2000) => {
    const divider = '='.repeat(64);
    console.log(divider);
    console.log('  X-GTR4SH CORE SERVER ENGINE');
    console.log(`  Version      : 6.5`);
    console.log(`  Timezone     : Asia/Jakarta (WIB / UTC+7)`);
    console.log(`  Port         : ${port}`);
    console.log(`  Architecture : ${process.arch} (${os.platform()}) - Node.js ${process.version}`);
    console.log(divider);
  },

  info: (scope, message) => {
    console.log(`[${getTimestamp()}] ${formatLevel('INFO')} ${formatScope(scope)} ${message}`);
  },

  warn: (scope, message) => {
    console.warn(`[${getTimestamp()}] ${formatLevel('WARN')} ${formatScope(scope)} ${message}`);
  },

  error: (scope, message) => {
    console.error(`[${getTimestamp()}] ${formatLevel('ERROR')} ${formatScope(scope)} ${message}`);
  },

  debug: (scope, message) => {
    console.log(`[${getTimestamp()}] ${formatLevel('DEBUG')} ${formatScope(scope)} ${message}`);
  },

  http: (method, path, status, ip, durationMs = null) => {
    const dur = durationMs !== null ? `(${durationMs}ms)` : '';
    const statusText = status ? `[${status}]` : '';
    console.log(`[${getTimestamp()}] ${formatLevel('HTTP')} ${statusText} ${method.toUpperCase()} ${path} - IP: ${ip} ${dur}`.trim());
  }
};

module.exports = logger;
