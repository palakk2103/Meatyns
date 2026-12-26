import Delivery from "../models/delivery.js";
import Order from "../models/order.js";
import handleResponse from "../utils/helper.js";
import {
    endDeliverySession,
    refreshDeliverySession,
    signDeliveryAccessToken,
    startDeliverySession,
} from "../services/deliverySessionService.js";
import { sendSmsIndiaHubOtp } from "../services/smsIndiaHubService.js";
import { generateOTP, useRealSMS, MOCK_OTP } from "../utils/otp.js";
import { checkLoginOtp, createLoginOtp, isTestOtpIdentifier, LOGIN_OTP_TTL_MINUTES } from "../utils/loginOtp.js";
import { sendLoginOtpEmail, useRealEmailOTP } from "../services/emailService.js";
import { uploadToCloudinary } from "../services/mediaService.js";
import { reuploadDeliveryDocument } from "../services/deliveryDocumentService.js";
import { clearRiderPresence } from "../services/firebaseService.js";
import { getDeliveryApprovalState } from "../utils/deliveryApproval.js";

const DEACTIVATED_MESSAGE = "Your delivery partner account is deactivated. Please contact support.";

const generateToken = signDeliveryAccessToken;

// Persist the login: HttpOnly refresh cookie + server-side session record.
// A failure here must never block an otherwise successful login.
const openSession = async (req, res, delivery) => {
    try {
        await startDeliverySession(req, res, delivery);
    } catch (error) {
        console.error("Failed to start delivery session:", error?.message);
    }
};

/* ===============================
   SIGNUP – Send OTP
================================ */
export const signupDelivery = async (req, res) => {
    try {
        const {
            name, phone, vehicleType,
            email, address, vehicleNumber,
            drivingLicenseNumber,
            accountHolder, accountNumber, ifsc,
            aadharNumber, panNumber
        } = req.body;

        if (!name || !phone) {
            return handleResponse(res, 400, "Name and phone are required");
        }

        // A mistyped account would send the rider's payout elsewhere.
        if (accountNumber && !/^\d{9,18}$/.test(String(accountNumber).trim())) {
            return handleResponse(res, 400, "Account number must be 9 to 18 digits");
        }
        if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(String(ifsc).trim())) {
            return handleResponse(res, 400, "Invalid IFSC code (e.g. HDFC0001234)");
        }

        if (aadharNumber && !/^\d{12}$/.test(String(aadharNumber).trim())) {
            return handleResponse(res, 400, "Aadhar number must be 12 digits");
        }
        if (panNumber && !/^[A-Z]{5}\d{4}[A-Z]$/i.test(String(panNumber).trim())) {
            return handleResponse(res, 400, "Invalid PAN number (e.g. ABCDE1234F)");
        }

        let delivery = await Delivery.findOne({ phone });

        if (delivery && delivery.isVerified) {
            return handleResponse(res, 400, "Delivery partner already exists");
        }

        // Registering again must not undo an admin's deactivation.
        if (delivery?.applicationStatus === "deactivated") {
            return handleResponse(res, 403, DEACTIVATED_MESSAGE);
        }

        const existingApproval = getDeliveryApprovalState(delivery);
        if (
            delivery &&
            delivery.phoneVerified &&
            existingApproval.applicationStatus === "pending"
        ) {
            return handleResponse(
                res,
                403,
                "Your registration is already submitted and under admin review.",
                {
                    approvalRequired: true,
                    requiresApproval: true,
                    applicationStatus: "pending",
                    isVerified: false,
                    rejectionReason: "",
                }
            );
        }

        let otp = generateOTP();
        if (isTestOtpIdentifier(phone)) {
            otp = MOCK_OTP;
        }

        let aadharUrl = delivery?.documents?.aadhar || "";
        let panUrl = delivery?.documents?.pan || "";
        let dlUrl = delivery?.documents?.drivingLicense || "";
        let aadharBackUrl = delivery?.documents?.aadharBack || "";
        let dlBackUrl = delivery?.documents?.drivingLicenseBack || "";
        let bankPassbookUrl = delivery?.documents?.bankPassbook || "";
        let profileImageUrl = delivery?.profileImage || "";

        // Handle File Uploads via Multer
        if (req.files && Array.isArray(req.files)) {
            for (const file of req.files) {
                if (file.fieldname === "profileImage") {
                    profileImageUrl = await uploadToCloudinary(file.buffer, "delivery/profiles");
                } else if (file.fieldname === "aadhar") {
                    aadharUrl = await uploadToCloudinary(file.buffer, "delivery/documents");
                } else if (file.fieldname === "pan") {
                    panUrl = await uploadToCloudinary(file.buffer, "delivery/documents");
                } else if (file.fieldname === "dl") {
                    dlUrl = await uploadToCloudinary(file.buffer, "delivery/documents");
                } else if (file.fieldname === "aadharBack") {
                    aadharBackUrl = await uploadToCloudinary(file.buffer, "delivery/documents");
                } else if (file.fieldname === "dlBack") {
                    dlBackUrl = await uploadToCloudinary(file.buffer, "delivery/documents");
                } else if (file.fieldname === "bankPassbook") {
                    bankPassbookUrl = await uploadToCloudinary(file.buffer, "delivery/documents");
                }
            }
        }

        const normalizedAadhar = String(req.body?.aadharUrl || req.body?.aadhar || "").trim();
        const normalizedPan = String(req.body?.panUrl || req.body?.pan || "").trim();
        const normalizedDl = String(
          req.body?.drivingLicenseUrl || req.body?.dlUrl || req.body?.dl || "",
        ).trim();
        const normalizedProfileImage = String(req.body?.profileImageUrl || req.body?.profileImage || "").trim();

        if (/^https?:\/\//i.test(normalizedAadhar)) aadharUrl = normalizedAadhar;
        if (/^https?:\/\//i.test(normalizedPan)) panUrl = normalizedPan;
        if (/^https?:\/\//i.test(normalizedDl)) dlUrl = normalizedDl;
        if (/^https?:\/\//i.test(normalizedProfileImage)) profileImageUrl = normalizedProfileImage;

        const deliveryData = {
            name,
            phone,
            vehicleType,
            email,
            address,
            vehicleNumber,
            drivingLicenseNumber,
            accountHolder,
            accountNumber,
            ifsc,
            aadharNumber,
            panNumber,
            // A fresh application starts with no per-document reviews.
            documentReviews: {},
            profileImage: profileImageUrl,
            documents: {
                aadhar: aadharUrl,
                pan: panUrl,
                drivingLicense: dlUrl,
                aadharBack: aadharBackUrl,
                drivingLicenseBack: dlBackUrl,
                bankPassbook: bankPassbookUrl,
            },
            isVerified: false,
            isOnline: false,
            phoneVerified: false,
            applicationStatus: "pending",
            rejectionReason: null,
            otp,
            otpExpiry: Date.now() + 5 * 60 * 1000,
        };

        if (!delivery) {
            delivery = await Delivery.create(deliveryData);
        } else {
            Object.assign(delivery, deliveryData);
            await delivery.save();
        }

        if (useRealSMS()) {
            await sendSmsIndiaHubOtp({ phone, otp });
        }

        const responseData = {};
        if (!useRealSMS()) {
            responseData.mockOtp = otp;
        }

        return handleResponse(res, 200, "OTP sent successfully", responseData);
    } catch (error) {
        return handleResponse(res, error.statusCode || 500, error.message);
    }
};

/* ===============================
   LOGIN – Send OTP
================================ */
export const loginDelivery = async (req, res) => {
    try {
        const { phone, email } = req.body;

        if (!phone && !email) {
            return handleResponse(res, 400, "Email or phone number is required");
        }

        let delivery;
        if (email) {
            const normalizedEmail = String(email).trim().toLowerCase();
            delivery = await Delivery.findOne({ email: normalizedEmail });
            if (!delivery && isTestOtpIdentifier(normalizedEmail)) {
                // Auto-create a delivery partner ONLY for configured test accounts
                delivery = await Delivery.create({
                    name: normalizedEmail.split('@')[0],
                    email: normalizedEmail,
                    phone: `+9198${Date.now().toString().slice(-8)}`,
                    isVerified: true,
                    phoneVerified: true,
                    applicationStatus: "approved",
                    isOnline: true,
                    vehicleType: "bike",
                });
            }
        } else {
            delivery = await Delivery.findOne({ phone });
            if (!delivery && isTestOtpIdentifier(phone)) {
                // Auto-create a delivery partner ONLY for configured test phones
                delivery = await Delivery.create({
                    name: "Test Partner",
                    phone,
                    isVerified: true,
                    phoneVerified: true,
                    applicationStatus: "approved",
                    isOnline: true,
                    vehicleType: "bike",
                });
            }
        }

        if (!delivery) {
            return handleResponse(res, 404, "Delivery partner not found");
        }

        const identifier = email ? String(email).trim().toLowerCase() : phone;
        const { otp, isTest, expiresAt } = createLoginOtp(identifier);
        delivery.otp = otp;
        delivery.otpExpiry = expiresAt;
        await delivery.save();

        if (isTest) {
            return handleResponse(res, 200, "OTP sent successfully", { mockOtp: otp });
        }

        let realDelivery = false;
        if (email) {
            await sendLoginOtpEmail({ email: identifier, otp, expiresInMinutes: LOGIN_OTP_TTL_MINUTES });
            realDelivery = useRealEmailOTP();
        } else if (useRealSMS()) {
            await sendSmsIndiaHubOtp({ phone, otp });
            realDelivery = true;
        }

        // Only expose the code when no real SMS/email channel is configured (local dev).
        return handleResponse(res, 200, "OTP sent successfully", realDelivery ? {} : { mockOtp: otp });
    } catch (error) {
        return handleResponse(res, 500, error.message);
    }
};

/* ===============================
   VERIFY OTP
================================ */
export const verifyDeliveryOTP = async (req, res) => {
    try {
        const { phone, email, otp } = req.body;

        if ((!phone && !email) || !otp) {
            return handleResponse(res, 400, "Identifier and OTP are required");
        }

        let delivery;
        if (email) {
            const normalizedEmail = String(email).trim().toLowerCase();
            delivery = await Delivery.findOne({ email: normalizedEmail }).select("+otp +otpExpiry");
        } else {
            delivery = await Delivery.findOne({ phone }).select("+otp +otpExpiry");
        }

        if (!delivery) {
            return handleResponse(res, 400, "Delivery partner not found");
        }

        const check = checkLoginOtp({
            identifier: email ? String(email).trim().toLowerCase() : phone,
            submitted: otp,
            stored: delivery.otp,
            expiresAt: delivery.otpExpiry,
        });
        if (!check.ok) {
            return handleResponse(res, 400, check.message);
        }

        if (delivery.applicationStatus === "deactivated") {
            return handleResponse(res, 403, DEACTIVATED_MESSAGE);
        }

        const wasPhoneVerified = delivery.phoneVerified === true;
        delivery.phoneVerified = true;
        delivery.otp = undefined;
        delivery.otpExpiry = undefined;

        const { applicationStatus, isApproved, rejectionReason } =
            getDeliveryApprovalState(delivery);

        if (!isApproved) {
            delivery.isOnline = false;
            await delivery.save();

            if (!wasPhoneVerified) {
                return handleResponse(
                    res,
                    200,
                    "Registration submitted! Your account is under admin review.",
                    {
                        requiresApproval: true,
                        approvalRequired: true,
                        applicationStatus,
                        isVerified: false,
                        rejectionReason,
                        delivery,
                    }
                );
            }

            const approvalMessage =
                applicationStatus === "rejected"
                    ? "Your delivery partner application was rejected. Please contact support."
                    : "Your delivery partner account is under admin review.";

            return handleResponse(res, 403, approvalMessage, {
                requiresApproval: true,
                approvalRequired: true,
                applicationStatus,
                isVerified: false,
                rejectionReason,
            });
        }

        delivery.isOnline = true; // Auto-activate approved delivery boy on login
        delivery.lastLogin = new Date();

        await delivery.save();

        const token = generateToken(delivery);
        await openSession(req, res, delivery);

        return handleResponse(res, 200, "Login successful", {
            token,
            delivery,
        });
    } catch (error) {
        return handleResponse(res, 500, error.message);
    }
};

/* ===============================
   LOGIN WITH PASSWORD
================================ */
export const loginDeliveryWithPassword = async (req, res) => {
    try {
        const { email, password } = req.body || {};

        if (!email || !password) {
            return handleResponse(res, 400, "Email and password are required");
        }

        const normalizedEmail = String(email).trim().toLowerCase();
        const delivery = await Delivery.findOne({ email: normalizedEmail }).select("+password");

        if (!delivery) {
            return handleResponse(res, 401, "Invalid email or password");
        }

        const isMatch = await delivery.comparePassword(password);
        if (!isMatch) {
            return handleResponse(res, 401, "Invalid email or password");
        }

        if (delivery.applicationStatus === "deactivated") {
            return handleResponse(res, 403, DEACTIVATED_MESSAGE);
        }

        const { applicationStatus, isApproved, rejectionReason } =
            getDeliveryApprovalState(delivery);

        if (!isApproved) {
            const approvalMessage =
                applicationStatus === "rejected"
                    ? "Your delivery partner application was rejected. Please contact support."
                    : "Your delivery partner account is under admin review.";

            return handleResponse(res, 403, approvalMessage, {
                requiresApproval: true,
                approvalRequired: true,
                applicationStatus,
                isVerified: false,
                rejectionReason,
            });
        }

        delivery.isOnline = true;
        delivery.lastLogin = new Date();
        await delivery.save();

        const token = generateToken(delivery);
        await openSession(req, res, delivery);

        return handleResponse(res, 200, "Login successful", {
            token,
            delivery,
        });
    } catch (error) {
        return handleResponse(res, 500, error.message);
    }
};

/* ===============================
   REFRESH ACCESS TOKEN
================================ */
export const refreshDeliveryToken = async (req, res) => {
    try {
        const { token, delivery } = await refreshDeliverySession(req, res);
        return handleResponse(res, 200, "Token refreshed", { token, delivery });
    } catch (error) {
        return handleResponse(res, error.statusCode || 401, error.message);
    }
};

/* ===============================
   LOGOUT – Revoke refresh session
================================ */
export const logoutDelivery = async (req, res) => {
    try {
        await endDeliverySession(req, res);
        return handleResponse(res, 200, "Logged out");
    } catch (error) {
        return handleResponse(res, 500, error.message);
    }
};

/* ===============================
   RE-UPLOAD A REJECTED DOCUMENT
================================ */
export const reuploadDocument = async (req, res) => {
    try {
        const delivery = await reuploadDeliveryDocument({
            riderId: req.user.id,
            key: req.params.key,
            file: req.file,
        });
        return handleResponse(res, 200, "Document uploaded. Waiting for admin approval.", delivery);
    } catch (error) {
        return handleResponse(res, error.statusCode || 500, error.message);
    }
};

/* ===============================
   GET PROFILE
================================ */
export const getDeliveryProfile = async (req, res) => {
    try {
        const delivery = await Delivery.findById(req.user.id);
        if (!delivery) {
            return handleResponse(res, 404, "Delivery partner not found");
        }
        return handleResponse(res, 200, "Profile fetched successfully", delivery);
    } catch (error) {
        return handleResponse(res, 500, error.message);
    }
};

/* ===============================
   UPDATE PROFILE
================================ */
export const updateDeliveryProfile = async (req, res) => {
    try {
        const { name, vehicleType, vehicleNumber, drivingLicenseNumber, currentArea, isOnline, email, address, accountHolder, accountNumber, ifsc, emergencyContacts, dob, bloodGroup } = req.body;

        const delivery = await Delivery.findById(req.user.id);
        if (!delivery) {
            return handleResponse(res, 404, "Delivery partner not found");
        }

        if (name) delivery.name = name;
        if (vehicleType) delivery.vehicleType = vehicleType;
        if (vehicleNumber) delivery.vehicleNumber = vehicleNumber;
        if (drivingLicenseNumber) delivery.drivingLicenseNumber = drivingLicenseNumber;
        if (currentArea) delivery.currentArea = currentArea;
        if (email !== undefined) delivery.email = email;
        if (address !== undefined) delivery.address = address;
        if (accountHolder !== undefined) delivery.accountHolder = accountHolder;
        if (accountNumber !== undefined) delivery.accountNumber = accountNumber;
        if (ifsc !== undefined) delivery.ifsc = ifsc;
        if (dob !== undefined) delivery.dob = dob;
        if (bloodGroup !== undefined) delivery.bloodGroup = bloodGroup;
        if (emergencyContacts !== undefined) {
            const valid =
                Array.isArray(emergencyContacts) &&
                emergencyContacts.length <= 5 &&
                emergencyContacts.every(
                    (c) => String(c?.name || "").trim() && /^\d{10}$/.test(String(c?.phone || "")),
                );
            if (!valid) {
                return handleResponse(res, 400, "Add up to 5 contacts, each with a name and 10 digit phone number");
            }
            delivery.emergencyContacts = emergencyContacts;
        }

        // Capture going-offline transition before the save so we know whether
        // to drop the rider's realtime presence nodes after the write.
        const wasOnline = delivery.isOnline === true;
        const willGoOffline =
            typeof isOnline !== 'undefined' && isOnline === false && wasOnline;
        if (typeof isOnline !== 'undefined') delivery.isOnline = isOnline;

        await delivery.save();

        // Fire-and-forget — never blocks the HTTP response. A failed cleanup
        // is also safe: the scheduled sweep job will pick it up on TTL.
        if (willGoOffline) {
            clearRiderPresence(String(delivery._id)).catch(() => {});
        }

        return handleResponse(res, 200, "Profile updated successfully", delivery);
    } catch (error) {
        return handleResponse(res, 500, error.message);
    }
};

/* ===============================
   DELETE DELIVERY ACCOUNT
================================ */
export const deleteDeliveryAccount = async (req, res) => {
    try {
        const deliveryId = req.user?.id;
        if (!deliveryId) {
            return handleResponse(res, 401, "Unauthorized");
        }

        const delivery = await Delivery.findById(deliveryId);
        if (!delivery) {
            return handleResponse(res, 404, "Delivery partner not found");
        }

        // Check for active assigned deliveries
        const activeOrder = await Order.findOne({
            deliveryBoy: deliveryId,
            status: { $in: ["Assigned", "Out For Delivery"] },
        });

        if (activeOrder) {
            return handleResponse(
                res,
                400,
                `Cannot delete delivery account while an order (#${activeOrder.orderId || activeOrder._id}) is actively in progress. Please complete delivery first.`
            );
        }

        // Clear presence in realtime tracking
        clearRiderPresence(String(deliveryId)).catch(() => {});

        // Delete delivery document
        await Delivery.findByIdAndDelete(deliveryId);

        return handleResponse(res, 200, "Delivery account deleted successfully");
    } catch (error) {
        return handleResponse(res, 500, error.message);
    }
};

