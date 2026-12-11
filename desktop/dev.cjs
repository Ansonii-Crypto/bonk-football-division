"use strict";

const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const { spawn } = require("node:child_process");
const { normalizeServerUrl } = require("./config.cjs");

const projectRoot = path.resolve(__dirname, "..");
const serverRoot = path.join(projectRoot, "server");
let ownedServer = null;
let electronChild = null;
let stopping = false;

function stopOwnedProcesses() {
    if (stopping) return;
    stopping = true;
    if (electronChild && electronChild.exitCode === null) electronChild.kill();
    if (ownedServer && ownedServer.exitCode === null) ownedServer.kill();
}

for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
        stopOwnedProcesses();
        process.exit(signal === "SIGINT" ? 130 : 143);
    });
}
process.once("exit", stopOwnedProcesses);

function probeServer(origin) {
    return new Promise((resolve) => {
        const target = new URL("/login.html", origin);
        const transport = target.protocol === "https:" ? https : http;
        let completed = false;
        const done = (ready) => {
            if (completed) return;
            completed = true;
            resolve(ready);
        };
        const request = transport.get(target, { timeout: 1000 }, (response) => {
            if (response.statusCode !== 200) {
                response.resume();
                done(false);
                return;
            }
            let body = "";
            response.setEncoding("utf8");
            response.on("data", (chunk) => {
                body += chunk;
                if (body.length > 128 * 1024) {
                    response.destroy();
                    done(false);
                }
            });
            response.once("end", () => done(/<title>\s*Omexi\b/i.test(body)));
            response.once("error", () => done(false));
        });
        request.once("timeout", () => { request.destroy(); done(false); });
        request.once("error", () => done(false));
    });
}

async function waitForServer(origin, getStartupError) {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
        const error = getStartupError();
        if (error) throw error;
        if (await probeServer(origin)) return;
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`The local Omexi server did not become ready at ${origin} within 20 seconds.`);
}

async function main() {
    let dotenv;
    try {
        dotenv = require(path.join(serverRoot, "node_modules", "dotenv"));
    } catch {
        throw new Error("Backend dependencies are missing. Run npm install from the server folder first.");
    }
    dotenv.config({ path: path.join(serverRoot, ".env"), quiet: true });

    const serverUrl = new URL(normalizeServerUrl(process.env.OMEXI_SERVER_URL || `http://localhost:${process.env.PORT || 3000}`));
    const origin = serverUrl.origin;
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(serverUrl.hostname);
    const environment = { ...process.env, OMEXI_SERVER_URL: origin };
    delete environment.ELECTRON_RUN_AS_NODE;

    if (local && !(await probeServer(origin))) {
        if (serverUrl.protocol !== "http:") {
            throw new Error(`Start your local HTTPS server at ${origin} before opening Omexi.`);
        }
        console.log(`Starting the local Omexi server at ${origin}...`);
        let startupError = null;
        ownedServer = spawn(process.execPath, [path.join(serverRoot, "src", "index.js")], {
            cwd: serverRoot,
            env: { ...environment, PORT: serverUrl.port || "80" },
            stdio: "inherit",
            windowsHide: true
        });
        ownedServer.once("error", (error) => { startupError = error; });
        ownedServer.once("exit", (code, signal) => {
            startupError = new Error(`The local Omexi server stopped before it was ready (${signal || code}).`);
        });
        await waitForServer(origin, () => startupError);
    } else if (local) {
        console.log(`Using the running Omexi server at ${origin}.`);
    }

    const electronExecutable = require("electron");
    console.log("Opening Omexi desktop...");
    const exitCode = await new Promise((resolve, reject) => {
        electronChild = spawn(electronExecutable, ["."], {
            cwd: projectRoot,
            env: environment,
            stdio: "inherit"
        });
        electronChild.once("error", reject);
        electronChild.once("exit", (code) => resolve(code ?? 1));
    });
    process.exitCode = exitCode;
}

main().catch((error) => {
    console.error(`Omexi could not start: ${error.message}`);
    process.exitCode = 1;
}).finally(stopOwnedProcesses);
