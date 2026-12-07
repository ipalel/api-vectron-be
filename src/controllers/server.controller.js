const serverController = {
  // GET /ping
  ping: (req, res) => {
    res.send('pong');
  }
};

module.exports = serverController;
