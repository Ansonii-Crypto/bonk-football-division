const { get } = require("./db");

const authenticateSession = async (req) => {
    if (!req.session || !req.session.userId) {
        return "Unauthorized";
    }
    const user = await get(
        `SELECT id, username, public_username, discriminator, display_name, email, session_version, status_text,
                message_surface_pattern, message_surface_color, message_surface_color_2, message_surface_color_3,
                message_surface_color_4, message_surface_color_5, profile_surfaces
         FROM users WHERE id = ?`,
        [req.session.userId]
    );
    if (!user) {
        req.session.destroy(() => {});
        return "Unauthorized";
    }
    if (req.session.sessionVersion !== user.session_version) {
        req.session.destroy(() => {});
        return "Session expired";
    }
    req.user = user;
    return null;
};

const requireAuth = async (req, res, next) => {
    const error = await authenticateSession(req);
    if (error) {
        return res.status(401).json({ error });
    }
    return next();
};

const requirePageAuth = async (req, res, next) => {
    const error = await authenticateSession(req);
    if (error) {
        return res.set("Cache-Control", "no-store").redirect("/login.html");
    }
    return next();
};

const requireRecentAuth = (req, res, next) => {
    const until = req.session?.recentlyReauthedUntil || 0;
    if (Date.now() > until) {
        return res.status(403).json({ error: "Reauthentication required" });
    }
    return next();
};

module.exports = {
    requireAuth,
    requirePageAuth,
    requireRecentAuth
};
