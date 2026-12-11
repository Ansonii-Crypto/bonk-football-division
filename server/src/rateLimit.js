const rateLimit = require("express-rate-limit");

const createLimiter = ({ windowMs, max }) =>
    rateLimit({
        windowMs,
        max,
        standardHeaders: true,
        legacyHeaders: false
    });

const loginLimiter = createLimiter({ windowMs: 15 * 60 * 1000, max: 10 });
const registerLimiter = createLimiter({ windowMs: 15 * 60 * 1000, max: 20 });
const resetLimiter = createLimiter({ windowMs: 15 * 60 * 1000, max: 5 });

module.exports = {
    loginLimiter,
    registerLimiter,
    resetLimiter
};
