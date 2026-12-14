const QRCode = require('qrcode');
const logger = require('../utils/logger');

const MAX_TEXT_LENGTH = 1500;

const qrController = {
  // GET /api/qr?text=...&key=...
  // Menghasilkan PNG QR Code langsung dari teks/URL.
  generate: async (req, res) => {
    const text = String(req.query.text || '').trim();

    if (!text) {
      return res.status(400).json({
        status: false,
        message: 'Text tidak boleh kosong.',
      });
    }

    if (text.length > MAX_TEXT_LENGTH) {
      return res.status(400).json({
        status: false,
        message: `Text terlalu panjang (maksimal ${MAX_TEXT_LENGTH} karakter).`,
      });
    }

    try {
      const png = await QRCode.toBuffer(text, {
        type: 'png',
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 512,
        color: {
          dark: '#000000',
          light: '#FFFFFF',
        },
      });

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', 'inline; filename="krypton_qr.png"');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.send(png);
    } catch (err) {
      logger.error('QR', `Generate gagal: ${err.message}`);
      return res.status(500).json({
        status: false,
        message: 'Gagal membuat QR Code.',
      });
    }
  },
};

module.exports = qrController;
