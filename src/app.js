const express = require("express");
const routes = require("./routes");
const rateLimiter = require("./middlewares/rateLimiter");
const requestLogger = require("./middlewares/requestLogger");
const logger = require("./utils/logger");
const vpsRoutes = require("./routes/vps.routes");
const ddosRoutes = require("./routes/ddos.routes");
const authMiddleware = require("./middlewares/authMiddleware");
const ratRoutes = require("./routes/rat.routes");
const builderRoutes = require("./routes/builder.routes");
const instagramRoutes = require("./routes/instagram.routes");
const tiktokRoutes = require("./routes/tiktok.routes");
const qrRoutes = require("./routes/qr.routes");
const domainRoutes = require("./routes/domain.routes");
const animeRoutes = require("./routes/anime.routes");
const labRoutes = require("./routes/lab.routes");
const labPublicRoutes = require("./routes/lab.public.routes");

const app = express();

// Aktifkan trust proxy agar req.ip dan req.protocol akurat di balik reverse proxy (Railway/Nginx/Cloudflare).
const trustProxyEnv = process.env.TRUST_PROXY;
if (trustProxyEnv === "false" || trustProxyEnv === "0") {
  app.set("trust proxy", false);
} else if (trustProxyEnv && /^\d+$/.test(trustProxyEnv)) {
  app.set("trust proxy", Number(trustProxyEnv));
} else {
  app.set("trust proxy", true);
}

// Link Lab: route publik (halaman /r/:id, capture, presence).
// Dipasang sebelum body parser global supaya payload capture bisa memakai
// limit 16mb tanpa menaikkan limit untuk seluruh API.
app.use(labPublicRoutes);

// Body Parser
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

// CORS headers
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.header(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, x-auth-token, Range",
  );
  res.header(
    "Access-Control-Expose-Headers",
    "Accept-Ranges, Content-Length, Content-Range, Content-Type",
  );
  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }
  next();
});

// Middlewares
app.use(requestLogger);
app.use(rateLimiter);

// API Routes
app.use("/", routes);
app.use("/api/ddos", ddosRoutes);
app.use("/api/vps", authMiddleware, vpsRoutes);
app.use("/", ratRoutes);
app.use("/", builderRoutes);
app.use("/api/instagram", instagramRoutes);
app.use("/api/tiktok", tiktokRoutes);
app.use("/api/qr", qrRoutes);
app.use("/api/domain", domainRoutes);
app.use("/api/anime", animeRoutes);
app.use("/api/lab", authMiddleware, labRoutes);

// 404 Handler
app.use((req, res) => {
  res.status(404).json({ error: "Endpoint not found" });
});

// Error Handler
app.use((err, req, res, next) => {
  logger.error("APP", `Unhandled Error: ${err.message}`);
  res
    .status(500)
    .json({ error: "Internal Server Error", message: err.message });
});

module.exports = app;
