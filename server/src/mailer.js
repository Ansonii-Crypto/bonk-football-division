const nodemailer = require("nodemailer");

const createTransport = () => {
    const host = process.env.SMTP_HOST;
    const port = parseInt(process.env.SMTP_PORT || "0", 10);
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;

    if (!host || !port || !user || !pass) {
        return null;
    }

    return nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: {
            user,
            pass
        }
    });
};

const transport = createTransport();

const isSmtpConfigured = () => Boolean(transport);

const sendOtp = async ({ email, otp }) => {
    if (!transport) {
        return;
    }

    const from = process.env.SMTP_FROM || "Omexi <no-reply@omexi.local>";

    await transport.sendMail({
        from,
        to: email,
        subject: "Your Omexi verification code",
        text: `Your verification code is ${otp}. It expires in 10 minutes.`
    });
};

const sendUsername = async ({ email, username }) => {
    if (!transport) {
        if (process.env.NODE_ENV === "development") {
            console.log(`[DEV] Username for ${email}: ${username}`);
        }
        return;
    }

    const from = process.env.SMTP_FROM || "Omexi <no-reply@omexi.local>";

    await transport.sendMail({
        from,
        to: email,
        subject: "Your Omexi handle",
        text: `Your Omexi handle is ${username}.`
    });
};

module.exports = {
    sendOtp,
    sendUsername,
    isSmtpConfigured
};
