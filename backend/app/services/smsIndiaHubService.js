import axios from "axios";
import { buildMessage, toIndianNumber } from "../utils/smsHelpers.js";

const SMS_INDIA_SUCCESS_CODE = "000";

const DEFAULT_SMS_INDIA_BASE_URL = "https://cloud.smsindiahub.in";
const SMS_INDIA_PUSH_PATH = "/vendorsms/pushsms.aspx";
const MIN_SMS_TIMEOUT_MS = 15000;

function resolveSmsIndiaUrl(rawUrl) {
  const baseUrl = String(rawUrl || "").trim() || DEFAULT_SMS_INDIA_BASE_URL;
  return new URL(SMS_INDIA_PUSH_PATH, baseUrl).toString();
}

function getSmsIndiaConfig() {
  const parsedTimeout = parseInt(
    process.env.SMS_INDIA_HUB_TIMEOUT_MS || String(MIN_SMS_TIMEOUT_MS),
    10,
  );
  return {
    apiKey: String(process.env.SMS_INDIA_HUB_API_KEY || "").trim(),
    senderId: String(process.env.SMS_INDIA_HUB_SENDER_ID || "").trim(),
    dltTemplateId: String(process.env.SMS_INDIA_HUB_DLT_TEMPLATE_ID || "").trim(),
    gatewayId: String(process.env.SMS_INDIA_HUB_GWID || "2").trim(),
    peId: String(process.env.SMS_INDIA_HUB_PE_ID || "").trim(),
    url: resolveSmsIndiaUrl(process.env.SMS_INDIA_HUB_URL),
    timeoutMs:
      Number.isFinite(parsedTimeout) && parsedTimeout >= MIN_SMS_TIMEOUT_MS
        ? parsedTimeout
        : MIN_SMS_TIMEOUT_MS,
  };
}

function normalizeProviderPayload(payload) {
  return typeof payload === "string" ? payload : JSON.stringify(payload || {});
}

function parseSmsIndiaResponse(payload) {
  const raw = normalizeProviderPayload(payload);
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();

  const directCode = trimmed.slice(0, 3);
  if (/^\d{3}$/.test(directCode)) {
    return { code: directCode, raw };
  }

  const xmlStatusMatch = trimmed.match(/<status>\s*([^<]+)\s*<\/status>/i);
  if (xmlStatusMatch) {
    const statusValue = String(xmlStatusMatch[1] || "").trim();
    if (/^\d{3}$/.test(statusValue)) {
      return { code: statusValue, raw };
    }
    if (["success", "ok", "done", "submitted"].includes(statusValue.toLowerCase())) {
      return { code: SMS_INDIA_SUCCESS_CODE, raw };
    }
  }

  const jsonStatusMatch = trimmed.match(
    /"status"\s*:\s*"?(success|ok|done|submitted|000)"?/i,
  );
  if (jsonStatusMatch) {
    return { code: SMS_INDIA_SUCCESS_CODE, raw };
  }

  const matched = trimmed.match(/\b(\d{3})\b/);
  if (matched) {
    return { code: matched[1], raw };
  }

  if (
    lower === "success" ||
    lower === "ok" ||
    lower === "done" ||
    lower.startsWith("success#") ||
    lower.startsWith("done#") ||
    lower.includes("message submitted")
  ) {
    return { code: SMS_INDIA_SUCCESS_CODE, raw };
  }

  return { code: null, raw };
}

function lastFourDigits(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.slice(-4) || "unknown";
}

function mapSmsIndiaError(code) {
  const messages = {
    "001": "SMS India HUB configuration issue",
    "006": "SMS India HUB DLT template mismatch",
    "007": "SMS India HUB API key is invalid",
    "021": "SMS India HUB credits exhausted",
  };
  const error = new Error(messages[code] || "SMS India HUB request failed");
  error.isKnownProviderCode = Boolean(messages[code]);
  error.statusCode = code === "001" || code === "006" || code === "007" ? 500 : 502;
  error.providerCode = code;
  return error;
}

export async function sendSmsIndiaHubOtp({ phone, otp, message }) {
  const config = getSmsIndiaConfig();
  const requiredConfig = {
    apiKey: config.apiKey,
    senderId: config.senderId,
    url: config.url,
  };
  const missing = Object.entries(requiredConfig)
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missing.length > 0) {
    const error = new Error(`Missing SMS India HUB config: ${missing.join(", ")}`);
    error.statusCode = 500;
    throw error;
  }

  const msisdn = toIndianNumber(phone);
  let response;
  try {
    response = await axios.get(config.url, {
      params: {
        APIKey: config.apiKey,
        msisdn,
        sid: config.senderId,
        msg: message || buildMessage(otp),
        fl: "0",
        gwid: config.gatewayId,
        ...(config.dltTemplateId
          ? {
              DLT_TE_ID: config.dltTemplateId,
              TE_ID: config.dltTemplateId,
            }
          : {}),
        ...(config.peId
          ? {
              PE_ID: config.peId,
              EntityId: config.peId,
            }
          : {}),
      },
      timeout: config.timeoutMs,
    });
  } catch (err) {
    const httpStatus = Number(err?.response?.status || 0);
    const code = err?.code || (httpStatus ? `HTTP_${httpStatus}` : "REQUEST_FAILED");
    const safeError = new Error(
      `SMS request failed: status ${httpStatus || "none"}, code ${code}, phone ****${lastFourDigits(msisdn)}`,
    );
    safeError.statusCode = 502;
    safeError.httpStatus = httpStatus || undefined;
    safeError.providerCode = String(code);
    throw safeError;
  }

  const httpStatus = Number(response?.status ?? 200);
  const body = response.data;
  const parsedObject =
    body && typeof body === "object"
      ? body
      : (() => {
          try {
            const parsed = JSON.parse(String(body || ""));
            return parsed && typeof parsed === "object" ? parsed : null;
          } catch {
            return null;
          }
        })();
  const inlineErrorCode = parsedObject ? parsedObject.ErrorCode : null;
  const { code: providerCode, raw } = parseSmsIndiaResponse(body);
  const effectiveCode =
    inlineErrorCode !== undefined && inlineErrorCode !== null
      ? String(inlineErrorCode).trim()
      : providerCode;

  if (httpStatus < 200 || httpStatus >= 300 || effectiveCode !== SMS_INDIA_SUCCESS_CODE) {
    const error = mapSmsIndiaError(effectiveCode);
    if (!error.isKnownProviderCode) {
      error.message = `SMS not accepted: HTTP ${httpStatus}, code ${effectiveCode || "none"}`;
    }
    error.httpStatus = httpStatus;
    error.providerRaw = raw;
    throw error;
  }

  return {
    provider: "sms_india_hub",
    providerCode,
    rawResponse: body,
  };
}

export const __testables = {
  getSmsIndiaConfig,
  mapSmsIndiaError,
  parseSmsIndiaResponse,
  resolveSmsIndiaUrl,
};
