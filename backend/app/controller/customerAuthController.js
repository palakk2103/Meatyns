import Customer from "../models/customer.js";
import Order from "../models/order.js";
import Cart from "../models/cart.js";
import Transaction from "../models/transaction.js";
import handleResponse from "../utils/helper.js";
import {
    endCustomerSession,
    refreshCustomerSession,
    signCustomerAccessToken,
    startCustomerSession,
} from "../services/customerSessionService.js";
import {
    issueCustomerOtp,
    sanitizeCustomer,
    verifyCustomerOtpCode,
} from "../services/otpAuthService.js";
import {
    sendLoginOtpSchema,
    sendSignupOtpSchema,
    validateSchema,
    verifyOtpSchema,
} from "../validation/customerAuthValidation.js";
import { checkLoginOtp, createLoginOtp, LOGIN_OTP_TTL_MINUTES } from "../utils/loginOtp.js";
import { sendLoginOtpEmail } from "../services/emailService.js";
import {
    assertPilotAllowedAccess,
    assertPilotAllowedCustomer,
    isCustomerPilotModeOn,
    PILOT_ACCESS_CODE,
    pilotAccessResponseData,
} from "../utils/customerPilotAccess.js";

const generateToken = signCustomerAccessToken;

// Error response that also carries the pilot-access code so the app can show
// the "launching soon" dialog (see utils/customerPilotAccess.js).
const respondError = (res, error) =>
    handleResponse(
        res,
        error.statusCode || 500,
        error.message,
        error.code === PILOT_ACCESS_CODE ? pilotAccessResponseData() : undefined,
    );

// Pilot mode: email OTP is only for existing accounts whose phone is allowed.
// Checked before any account is created or any email is sent.
const assertPilotEmailAccess = async (email, locationOpts = {}) => {
    if (!isCustomerPilotModeOn()) return;
    const existing = await Customer.findOne({ email }).select("phone addresses").lean();
    await assertPilotAllowedCustomer(existing, locationOpts);
};

// Email OTP: real random code sent by email; fixed test OTP only for
// configured test accounts (see utils/loginOtp.js).
const issueEmailOtpForCustomer = async (customer, email) => {
    const { otp, isTest, expiresAt } = createLoginOtp(email);
    customer.otp = otp;
    customer.otpExpiry = expiresAt;
    await customer.save();
    if (isTest) return { mockOtp: otp };
    await sendLoginOtpEmail({ email, otp, expiresInMinutes: LOGIN_OTP_TTL_MINUTES });
    return {};
};

// Persist the login: HttpOnly refresh cookie + server-side session record.
// A failure here must never block an otherwise successful login.
const openSession = async (req, res, customer) => {
    try {
        await startCustomerSession(req, res, customer);
    } catch (error) {
        console.error("Failed to start customer session:", error?.message);
    }
};

/* ===============================
   SIGNUP – Send OTP
================================ */
export const signupCustomer = async (req, res) => {
    try {
        const payload = validateSchema(sendSignupOtpSchema, req.body || {});

        if (payload.email) {
            const normalizedEmail = payload.email.trim().toLowerCase();
            await assertPilotEmailAccess(normalizedEmail, {
                lat: payload.lat,
                lng: payload.lng,
                city: payload.city,
                requireLocation: true,
            });
            let customer = await Customer.findOne({ email: normalizedEmail });
            if (!customer) {
                const placeholderPhone = payload.phone || `+9199${Date.now().toString().slice(-8)}`;
                customer = await Customer.create({
                    name: payload.name || "Customer",
                    email: normalizedEmail,
                    phone: placeholderPhone,
                    isVerified: false,
                });
            }
            const result = await issueEmailOtpForCustomer(customer, normalizedEmail);
            return handleResponse(res, 200, "OTP has been sent to your email", result);
        }

        await assertPilotAllowedAccess({
            phone: payload.phone,
            lat: payload.lat,
            lng: payload.lng,
            city: payload.city,
        });
        const otpResponse = await issueCustomerOtp({
            name: payload.name,
            rawPhone: payload.phone,
            flow: "signup",
            ipAddress: req.ip,
        });

        return handleResponse(res, 200, "If the number is eligible, OTP has been sent", otpResponse);
    } catch (error) {
        return respondError(res, error);
    }
};

/* ===============================
   LOGIN – Send OTP
================================ */
export const loginCustomer = async (req, res) => {
    try {
        const payload = validateSchema(sendLoginOtpSchema, req.body || {});

        if (payload.email) {
            const normalizedEmail = payload.email.trim().toLowerCase();
            await assertPilotEmailAccess(normalizedEmail, {
                lat: payload.lat,
                lng: payload.lng,
                city: payload.city,
                requireLocation: true,
            });
            let customer = await Customer.findOne({ email: normalizedEmail });
            if (!customer) {
                // If user doesn't exist, create customer seamlessly
                const placeholderPhone = `+9199${Date.now().toString().slice(-8)}`;
                customer = await Customer.create({
                    name: normalizedEmail.split('@')[0],
                    email: normalizedEmail,
                    phone: placeholderPhone,
                    isVerified: false,
                });
            }
            const result = await issueEmailOtpForCustomer(customer, normalizedEmail);
            return handleResponse(res, 200, "OTP has been sent to your email", result);
        }

        await assertPilotAllowedAccess({
            phone: payload.phone,
            lat: payload.lat,
            lng: payload.lng,
            city: payload.city,
        });
        const otpResponse = await issueCustomerOtp({
            rawPhone: payload.phone,
            flow: "login",
            ipAddress: req.ip,
        });

        return handleResponse(res, 200, "If the number is eligible, OTP has been sent", otpResponse);
    } catch (error) {
        return respondError(res, error);
    }
};

/* ===============================
   VERIFY OTP – Login / Signup
================================ */
export const verifyCustomerOTP = async (req, res) => {
    try {
        const payload = validateSchema(verifyOtpSchema, req.body || {});

        if (payload.email) {
            const normalizedEmail = payload.email.trim().toLowerCase();
            const customer = await Customer.findOne({ email: normalizedEmail }).select("+otp +otpExpiry");
            if (!customer) {
                return handleResponse(res, 404, "Customer account not found");
            }
            await assertPilotAllowedCustomer(customer, {
                lat: payload.lat,
                lng: payload.lng,
                city: payload.city,
                requireLocation: true,
            });
            const check = checkLoginOtp({
                identifier: normalizedEmail,
                submitted: payload.otp,
                stored: customer.otp,
                expiresAt: customer.otpExpiry,
            });
            if (!check.ok) {
                return handleResponse(res, 400, check.message);
            }

            customer.isVerified = true;
            customer.otp = undefined;
            customer.otpExpiry = undefined;
            await customer.save();

            await openSession(req, res, customer);
            const token = generateToken(customer);
            return handleResponse(res, 200, "Login successful", {
                token,
                customer: sanitizeCustomer(customer),
            });
        }

        await assertPilotAllowedAccess({
            phone: payload.phone,
            lat: payload.lat,
            lng: payload.lng,
            city: payload.city,
        });
        const customer = await verifyCustomerOtpCode({
            rawPhone: payload.phone,
            otp: payload.otp,
            ipAddress: req.ip,
            deviceId: payload.deviceId || req.headers["x-device-id"],
            fingerprint: payload.fingerprint,
            userAgent: req.headers["user-agent"],
        });
        await openSession(req, res, customer);
        const token = generateToken(customer);

        return handleResponse(
            res,
            200,
            "Login successful",
            {
                token,
                customer: sanitizeCustomer(customer),
            }
        );
    } catch (error) {
        return respondError(res, error);
    }
};

/* ===============================
   LOGIN WITH PASSWORD
================================ */
export const loginCustomerWithPassword = async (req, res) => {
    try {
        const { email, password } = req.body || {};
        if (!email || !password) {
            return handleResponse(res, 400, "Email and password are required");
        }

        const normalizedEmail = String(email).trim().toLowerCase();
        const customer = await Customer.findOne({ email: normalizedEmail }).select("+password");

        if (!customer) {
            return handleResponse(res, 401, "Invalid email or password");
        }

        const isMatch = await customer.comparePassword(password);
        if (!isMatch) {
            return handleResponse(res, 401, "Invalid email or password");
        }
        await assertPilotAllowedCustomer(customer);

        customer.lastLogin = new Date();
        await customer.save();

        await openSession(req, res, customer);
        const token = generateToken(customer);

        return handleResponse(res, 200, "Login successful", {
            token,
            customer: sanitizeCustomer(customer),
        });
    } catch (error) {
        return respondError(res, error);
    }
};

/* ===============================
   REFRESH SESSION (cookie -> new access token)
================================ */
export const refreshCustomerToken = async (req, res) => {
    try {
        const { token, customer } = await refreshCustomerSession(req, res);
        try {
            await assertPilotAllowedCustomer(customer, { allowWithoutLocation: true });
        } catch (pilotError) {
            // Not on the pilot list: end the saved session so the app logs out.
            await endCustomerSession(req, res).catch(() => {});
            return respondError(res, pilotError);
        }
        return handleResponse(res, 200, "Session refreshed", {
            token,
            customer: sanitizeCustomer(customer),
        });
    } catch (error) {
        const status = error.statusCode || 500;
        return handleResponse(res, status, status === 500 ? "Unable to refresh session" : error.message);
    }
};

/* ===============================
   LOGOUT (revoke session + clear cookie)
================================ */
export const logoutCustomer = async (req, res) => {
    try {
        await endCustomerSession(req, res);
        return handleResponse(res, 200, "Logged out");
    } catch (error) {
        return handleResponse(res, 500, "Unable to log out");
    }
};

/* ===============================
   GET PROFILE
================================ */
export const getCustomerProfile = async (req, res) => {
    try {
        const customer = await Customer.findById(req.user.id);
        if (!customer) {
            return handleResponse(res, 404, "Customer not found");
        }
        return handleResponse(res, 200, "Profile fetched successfully", customer);
    } catch (error) {
        return handleResponse(res, 500, error.message);
    }
};

/* ===============================
   UPDATE PROFILE
================================ */
export const updateCustomerProfile = async (req, res) => {
    try {
        const { name, email, addresses, profileImage } = req.body;

        const customer = await Customer.findById(req.user.id);
        if (!customer) {
            return handleResponse(res, 404, "Customer not found");
        }

        if (name) customer.name = name;
        if (email) customer.email = email;
        if (addresses) customer.addresses = addresses;
        if (profileImage !== undefined) customer.profileImage = profileImage;

        await customer.save();

        return handleResponse(res, 200, "Profile updated successfully", customer);
    } catch (error) {
        return handleResponse(res, 500, error.message);
    }
};

/* ===============================
   GET WALLET TRANSACTIONS
================================ */
export const getCustomerTransactions = async (req, res) => {
    try {
        const customerId = req.user.id;
        const { page = 1, limit = 20 } = req.query;
        const skip = (Math.max(1, parseInt(page, 10)) - 1) * Math.min(50, Math.max(1, parseInt(limit, 10)));
        const perPage = Math.min(50, Math.max(1, parseInt(limit, 10)));

        const [transactions, total] = await Promise.all([
            Transaction.find({ user: customerId, userModel: "User" })
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(perPage)
                .populate("order", "orderId")
                .lean(),
            Transaction.countDocuments({ user: customerId, userModel: "User" }),
        ]);

        const items = transactions.map((t) => ({
            _id: t._id,
            type: t.amount > 0 ? "credit" : "debit",
            title: t.type === "Refund" ? "Refund" : (t.type === "Bonus" ? "Welcome Bonus" : t.type),
            amount: Math.abs(t.amount),
            date: t.createdAt,
            reference: t.reference,
            orderId: t.order?.orderId,
        }));

        return handleResponse(res, 200, "Transactions fetched", {
            items,
            total,
            page: parseInt(page, 10),
            totalPages: Math.ceil(total / perPage) || 1,
        });
    } catch (error) {
        return handleResponse(res, 500, error.message);
    }
};

/* ===============================
   DELETE CUSTOMER ACCOUNT
================================ */
export const deleteCustomerAccount = async (req, res) => {
    try {
        const customerId = req.user?.id;
        if (!customerId) {
            return handleResponse(res, 401, "Unauthorized");
        }

        const customer = await Customer.findById(customerId);
        if (!customer) {
            return handleResponse(res, 404, "Customer not found");
        }

        // Check for active orders
        const activeOrder = await Order.findOne({
            customer: customerId,
            status: { $in: ["Placed", "Accepted", "Processing", "Packed", "Assigned", "Out For Delivery"] },
        });

        if (activeOrder) {
            return handleResponse(
                res,
                400,
                `Cannot delete account with an active order (#${activeOrder.orderId || activeOrder._id}) in progress. Please wait for delivery or cancel first.`
            );
        }

        // Clean up customer cart
        await Cart.deleteMany({ customer: customerId });

        // Delete customer account
        await Customer.findByIdAndDelete(customerId);

        return handleResponse(res, 200, "Account deleted successfully");
    } catch (error) {
        return handleResponse(res, 500, error.message);
    }
};

