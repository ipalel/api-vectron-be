// Pemeriksaan host untuk endpoint proksi media.
//
// Endpoint proksi hanya boleh mengambil URL publik. Host lokal/privat
// ditolak supaya endpoint tidak bisa dipakai untuk mengakses jaringan
// internal server (SSRF).

function isPrivateHost(hostname) {
  let host = String(hostname || '').trim().toLowerCase();
  host = host.replace(/^\[/, '').replace(/\]$/, '');
  host = host.replace(/\.$/, ''); // trailing dot (FQDN absolut)

  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return true;
  }

  // IPv6 literal.
  if (host.includes(':')) return true;

  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const parts = ipv4.slice(1).map(Number);
    if (parts.some((n) => n > 255)) return true;

    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }

  // Hostname tanpa titik bukan domain publik.
  return !host.includes('.');
}

function isPublicMediaHost(hostname) {
  return !isPrivateHost(hostname);
}

module.exports = { isPrivateHost, isPublicMediaHost };
