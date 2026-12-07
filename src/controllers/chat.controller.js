// Chat Controller
// Seluruh fitur chat telah dialihkan ke Full WebSocket (/ws) untuk performa maksimal dan penghematan resource VPS.

const chatController = {
  getMessages: (req, res) => {
    return res.status(200).json({
      valid: true,
      migrated: true,
      message: 'Fitur chat telah dialihkan ke Full WebSocket (/ws).',
      messages: []
    });
  },

  sendMessage: (req, res) => {
    return res.status(400).json({
      valid: false,
      migrated: true,
      message: 'Kirim pesan chat wajib melalui koneksi WebSocket (/ws).'
    });
  },

  deleteMessage: (req, res) => {
    return res.status(400).json({
      valid: false,
      migrated: true,
      message: 'Hapus pesan chat wajib melalui koneksi WebSocket (/ws).'
    });
  },

  clearMessages: (req, res) => {
    return res.status(400).json({
      valid: false,
      migrated: true,
      message: 'Pembersihan pesan wajib melalui koneksi WebSocket (/ws).'
    });
  }
};

module.exports = chatController;
