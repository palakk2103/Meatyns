import Admin from "../models/admin.js";
import jwt from "jsonwebtoken";
import handleResponse from "../utils/helper.js";
import { getRolePermissions } from "../constants/rbac.js";
import {
  bootstrapAdminSchema,
  loginAdminSchema,
  validateSchema,
} from "../validation/adminAuthValidation.js";
import { checkLoginOtp, createLoginOtp, LOGIN_OTP_TTL_MINUTES } from "../utils/loginOtp.js";
import { sendLoginOtpEmail } from "../services/emailService.js";

const PUBLIC_ADMIN_SIGNUP_ENABLED = () =>
  process.env.ENABLE_PUBLIC_ADMIN_SIGNUP === "true";

function sanitizeAdmin(adminDoc) {
  const admin = adminDoc?.toObject ? adminDoc.toObject() : { ...(adminDoc || {}) };
  delete admin.password;
  delete admin.__v;
  return admin;
}

const generateToken = (admin) =>
  jwt.sign(
    {
      id: admin._id,
      role: "admin",
      adminRole: admin.role || "super_admin",
      permissions: admin.permissions?.length ? admin.permissions : getRolePermissions(admin.role || "super_admin"),
    },
    process.env.JWT_SECRET,
    { expiresIn: "7d" },
  );

function readBootstrapSecret(req) {
  return String(
    req.headers["x-admin-bootstrap-secret"] ||
      req.body?.adminSecret ||
      "",
  ).trim();
}

export const bootstrapAdmin = async (req, res) => {
  try {
    const configuredSecret = String(process.env.ADMIN_BOOTSTRAP_SECRET || "").trim();
    if (!configuredSecret) {
      return handleResponse(res, 503, "Admin bootstrap is not configured");
    }

    const suppliedSecret = readBootstrapSecret(req);
    if (!suppliedSecret || suppliedSecret !== configuredSecret) {
      return handleResponse(res, 403, "Invalid admin bootstrap secret");
    }

    const existingCount = await Admin.countDocuments({});
    if (existingCount > 0) {
      return handleResponse(res, 409, "Admin bootstrap is disabled after initial setup");
    }

    const payload = validateSchema(bootstrapAdminSchema, req.body || {});
    const duplicate = await Admin.findOne({ email: payload.email }).lean();
    if (duplicate) {
      return handleResponse(res, 409, "Admin already exists");
    }

    const admin = await Admin.create({
      name: payload.name,
      email: payload.email,
      password: payload.password,
      role: "admin",
      isVerified: true,
    });

    const token = generateToken(admin);
    return handleResponse(res, 201, "Admin bootstrapped successfully", {
      token,
      admin: sanitizeAdmin(admin),
    });
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

export const signupAdmin = async (req, res) => {
  try {
    if (!PUBLIC_ADMIN_SIGNUP_ENABLED()) {
      return handleResponse(
        res,
        403,
        "Public admin signup is disabled. Use secure bootstrap flow.",
      );
    }

    const existingCount = await Admin.countDocuments({});
    if (existingCount > 0) {
      return handleResponse(res, 403, "Public admin signup is disabled after bootstrap");
    }

    const payload = validateSchema(bootstrapAdminSchema, req.body || {});
    const admin = await Admin.create({
      name: payload.name,
      email: payload.email,
      password: payload.password,
      role: "admin",
      isVerified: true,
    });

    const token = generateToken(admin);
    return handleResponse(res, 201, "Admin registered successfully", {
      token,
      admin: sanitizeAdmin(admin),
    });
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

export const loginAdmin = async (req, res) => {
  try {
    const payload = validateSchema(loginAdminSchema, req.body || {});

    const admin = await Admin.findOne({ email: payload.email }).select("+password");
    if (!admin) {
      return handleResponse(res, 401, "Invalid credentials");
    }

    const isMatch = await admin.comparePassword(payload.password);
    if (!isMatch) {
      return handleResponse(res, 401, "Invalid credentials");
    }

    if (admin.isActive === false) {
      return handleResponse(res, 403, "Account is deactivated. Please contact Super Admin.");
    }

    admin.lastLogin = new Date();
    await admin.save();

    const token = generateToken(admin);
    return handleResponse(res, 200, "Login successful", {
      token,
      admin: sanitizeAdmin(admin),
    });
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

export const sendAdminLoginOtp = async (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email) {
      return handleResponse(res, 400, "Email is required");
    }
    const normalizedEmail = String(email).trim().toLowerCase();
    const admin = await Admin.findOne({ email: normalizedEmail });
    if (!admin) {
      return handleResponse(res, 404, "Admin not found with this email");
    }
    const { otp, isTest, expiresAt } = createLoginOtp(normalizedEmail);
    admin.loginOtp = otp;
    admin.loginOtpExpiry = expiresAt;
    await admin.save();
    if (isTest) {
      return handleResponse(res, 200, "OTP sent to your email", { mockOtp: otp });
    }
    await sendLoginOtpEmail({ email: normalizedEmail, otp, expiresInMinutes: LOGIN_OTP_TTL_MINUTES });
    return handleResponse(res, 200, "OTP sent to your email", {});
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const verifyAdminLoginOtp = async (req, res) => {
  try {
    const { email, otp } = req.body || {};
    if (!email || !otp) {
      return handleResponse(res, 400, "Email and OTP are required");
    }
    const normalizedEmail = String(email).trim().toLowerCase();
    const admin = await Admin.findOne({ email: normalizedEmail }).select("+loginOtp +loginOtpExpiry");
    if (!admin) {
      return handleResponse(res, 404, "Admin not found");
    }
    const check = checkLoginOtp({
      identifier: normalizedEmail,
      submitted: otp,
      stored: admin.loginOtp,
      expiresAt: admin.loginOtpExpiry,
    });
    if (!check.ok) {
      return handleResponse(res, 400, check.message);
    }
    admin.loginOtp = undefined;
    admin.loginOtpExpiry = undefined;
    admin.lastLogin = new Date();
    await admin.save();

    const token = generateToken(admin);
    return handleResponse(res, 200, "Login successful", {
      token,
      admin: sanitizeAdmin(admin),
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

