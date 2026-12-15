const express = require("express");
const router = express.Router();
const authMiddleware = require("../middlewares/authMiddleware");
const animeController = require("../controllers/anime.controller");

router.get("/home", authMiddleware, animeController.home);
router.get("/search", authMiddleware, animeController.search);
router.get("/schedule", authMiddleware, animeController.schedule);
router.get("/genre", authMiddleware, animeController.genreList);
router.get("/genre/:slug", authMiddleware, animeController.genreAnime);
router.get("/anime/:slug", authMiddleware, animeController.detail);
router.get("/episode/:episodeSlug", authMiddleware, animeController.episode);
router.get("/server/:serverId", authMiddleware, animeController.server);
router.get("/player", authMiddleware, animeController.player);

module.exports = router;
