const express = require("express");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs/promises");

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));

const PORT = Number(process.env.PORT || 3000);
const REQUIRED_ENV = ["YAHOO_CLIENT_ID", "YAHOO_CLIENT_SECRET", "YAHOO_REDIRECT_URI", "TOKEN_ENCRYPTION_KEY"];
const pendingStates = new Map();
const TOKEN_FILE = process.env.TOKEN_FILE || path.join(__dirname, ".data", "yahoo-token.enc");
const YAHOO_AUTH_URL = "https://api.login.yahoo.com/oauth2/request_auth";
const YAHOO_TOKEN_URL = "https://api.login.yahoo.com/oauth2/get_token";
const YAHOO_API_BASE = "https://fantasysports.yahooapis.com/fantasy/v2";

function configMissing() {
  return REQUIRED_ENV.filter((key) => !process.env[key]);
}

function encryptionKey() {
  const value = process.env.TOKEN_ENCRYPTION_KEY || "";
  if (!/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be a 64-character hexadecimal key.");
  }
  return Buffer.from(value, "hex");
}

function encryptToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(token), "utf8"), cipher.final()]);
  return JSON.stringify({
    version: 1,
    iv: iv.toString("hex"),
    tag: cipher.getAuthTag().toString("hex"),
    data: encrypted.toString("hex")
  });
}

function decryptToken(payload) {
  const saved = JSON.parse(payload);
  if (saved.version !== 1) throw new Error("Unsupported token-store version.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(saved.iv, "hex"));
  decipher.setAuthTag(Buffer.from(saved.tag, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(saved.data, "hex")),
    decipher.final()
  ]);
  return JSON.parse(decrypted.toString("utf8"));
}

async function saveToken(token) {
  await fs.mkdir(path.dirname(TOKEN_FILE), { recursive: true });
  const tempFile = TOKEN_FILE + ".tmp";
  await fs.writeFile(tempFile, encryptToken(token), { mode: 0o600 });
  await fs.rename(tempFile, TOKEN_FILE);
}

async function loadToken() {
  try {
    return decryptToken(await fs.readFile(TOKEN_FILE, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function exchangeToken(params) {
  const credentials = Buffer.from(
    process.env.YAHOO_CLIENT_ID + ":" + process.env.YAHOO_CLIENT_SECRET
  ).toString("base64");

  const response = await fetch(YAHOO_TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: "Basic " + credentials,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body: new URLSearchParams(params)
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = body.error_description || body.error || "Yahoo token request failed.";
    throw new Error(message);
  }
  return body;
}

async function getValidAccessToken() {
  const token = await loadToken();
  if (!token) return null;

  if (token.expires_at && Date.now() < token.expires_at - 60_000) {
    return token.access_token;
  }
  if (!token.refresh_token) throw new Error("Yahoo refresh token is missing. Reconnect Yahoo.");

  const refreshed = await exchangeToken({
    grant_type: "refresh_token",
    refresh_token: token.refresh_token
  });

  const updated = {
    ...token,
    ...refreshed,
    refresh_token: refreshed.refresh_token || token.refresh_token,
    expires_at: Date.now() + Number(refreshed.expires_in || 3600) * 1000
  };
  await saveToken(updated);
  return updated.access_token;
}

async function yahooGet(resourcePath) {
  const accessToken = await getValidAccessToken();
  if (!accessToken) {
    const error = new Error("Yahoo is not connected.");
    error.status = 401;
    throw error;
  }

  const url = new URL(YAHOO_API_BASE + resourcePath);
  url.searchParams.set("format", "json");
  const response = await fetch(url, {
    headers: { Authorization: "Bearer " + accessToken, Accept: "application/json" }
  });
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    const description = body?.error?.description || body?.error_description || "Yahoo Fantasy API request failed.";
    const error = new Error(description);
    error.status = response.status;
    throw error;
  }
  return body;
}

app.get("/health", (_req, res) => res.json({ ok: true, service: "fantasy-commissioner-ai" }));

app.get("/api/config-status", (_req, res) => {
  const missing = configMissing();
  res.json({
    configured: missing.length === 0,
    missing,
    redirectUri: process.env.YAHOO_REDIRECT_URI || null
  });
});

app.get("/auth/yahoo", (_req, res) => {
  const missing = configMissing();
  if (missing.length) {
    return res.status(503).send("Yahoo connection is not configured yet. Missing: " + missing.join(", "));
  }

  const state = crypto.randomBytes(24).toString("hex");
  pendingStates.set(state, Date.now());
  for (const [key, createdAt] of pendingStates) {
    if (Date.now() - createdAt > 10 * 60 * 1000) pendingStates.delete(key);
  }

  const url = new URL(YAHOO_AUTH_URL);
  url.searchParams.set("client_id", process.env.YAHOO_CLIENT_ID);
  url.searchParams.set("redirect_uri", process.env.YAHOO_REDIRECT_URI);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "fspt-r");
  url.searchParams.set("state", state);
  res.redirect(url.toString());
});

app.get("/auth/yahoo/callback", async (req, res) => {
  const { code, state, error } = req.query;
  if (error) return res.status(400).send("Yahoo authorization was not completed: " + String(error));
  const createdAt = pendingStates.get(state);
  pendingStates.delete(state);
  if (!state || !createdAt || Date.now() - createdAt > 10 * 60 * 1000) {
    return res.status(400).send("The Yahoo authorization state was invalid or expired. Please try connecting again.");
  }
  if (!code) return res.status(400).send("Yahoo did not return an authorization code.");

  try {
    const token = await exchangeToken({
      grant_type: "authorization_code",
      code: String(code),
      redirect_uri: process.env.YAHOO_REDIRECT_URI
    });
    await saveToken({
      ...token,
      expires_at: Date.now() + Number(token.expires_in || 3600) * 1000
    });
    res.redirect("/?yahoo=connected");
  } catch (err) {
    console.error("Yahoo OAuth callback failed:", err.message);
    res.status(502).send("Yahoo authorization returned an error. Check the server logs and Yahoo app access, then try again.");
  }
});

app.get("/api/status", async (_req, res) => {
  try {
    const token = await loadToken();
    res.json({ connected: Boolean(token), tokenStored: Boolean(token) });
  } catch (error) {
    console.error("Unable to read Yahoo token:", error.message);
    res.status(500).json({ error: "Unable to read the encrypted Yahoo token store." });
  }
});

app.get("/api/leagues", async (_req, res) => {
  try {
    const data = await yahooGet("/users;use_login=1/games/leagues");
    res.json({ data });
  } catch (error) {
    console.error("Yahoo league request failed:", error.message);
    res.status(error.status || 502).json({
      error: error.status === 401 ? "Connect your Yahoo account first." : error.message
    });
  }
});

app.post("/api/disconnect", async (_req, res) => {
  try {
    await fs.rm(TOKEN_FILE, { force: true });
    res.json({ connected: false });
  } catch (error) {
    console.error("Yahoo disconnect failed:", error.message);
    res.status(500).json({ error: "Unable to remove the saved Yahoo connection." });
  }
});

app.use(express.static(path.join(__dirname)));

app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/") || req.path.startsWith("/auth/")) return next();
  res.sendFile(path.join(__dirname, "index.html"));
});

app.listen(PORT, () => {
  console.log("Fantasy Commissioner AI listening on port " + PORT);
});
