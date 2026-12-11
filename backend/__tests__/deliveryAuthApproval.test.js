import { jest } from "@jest/globals";

const mockDeliveryFindOne = jest.fn();
const mockDeliveryFindById = jest.fn();
const mockDeliveryCreate = jest.fn();
const mockDeliveryFindByIdAndUpdate = jest.fn();
const mockDeliveryFind = jest.fn();
const mockDeliveryCountDocuments = jest.fn();

const mockCheckLoginOtp = jest.fn();
const mockCreateLoginOtp = jest.fn();
const mockIsTestOtpIdentifier = jest.fn();

jest.unstable_mockModule("../app/models/delivery.js", () => ({
  default: {
    findOne: mockDeliveryFindOne,
    findById: mockDeliveryFindById,
    create: mockDeliveryCreate,
    findByIdAndUpdate: mockDeliveryFindByIdAndUpdate,
    find: mockDeliveryFind,
    countDocuments: mockDeliveryCountDocuments,
  },
}));

jest.unstable_mockModule("../app/models/order.js", () => ({
  default: {
    findOne: jest.fn(),
    find: jest.fn(),
    countDocuments: jest.fn(),
  },
}));

jest.unstable_mockModule("../app/models/seller.js", () => ({
  default: {
    findById: jest.fn(),
  },
}));

jest.unstable_mockModule("../app/services/smsIndiaHubService.js", () => ({
  sendSmsIndiaHubOtp: jest.fn().mockResolvedValue({}),
}));

jest.unstable_mockModule("../app/utils/otp.js", () => ({
  generateOTP: jest.fn(() => "4321"),
  useRealSMS: jest.fn(() => false),
  MOCK_OTP: "1234",
}));

jest.unstable_mockModule("../app/utils/loginOtp.js", () => ({
  checkLoginOtp: mockCheckLoginOtp,
  createLoginOtp: mockCreateLoginOtp,
  isTestOtpIdentifier: mockIsTestOtpIdentifier,
  LOGIN_OTP_TTL_MINUTES: 10,
}));

jest.unstable_mockModule("../app/services/emailService.js", () => ({
  sendLoginOtpEmail: jest.fn().mockResolvedValue({}),
  useRealEmailOTP: jest.fn(() => false),
}));

jest.unstable_mockModule("../app/services/mediaService.js", () => ({
  uploadToCloudinary: jest.fn().mockResolvedValue("https://example.com/doc.jpg"),
}));

jest.unstable_mockModule("../app/services/firebaseService.js", () => ({
  clearRiderPresence: jest.fn().mockResolvedValue(undefined),
}));

const {
  signupDelivery,
  loginDelivery,
  verifyDeliveryOTP,
  loginDeliveryWithPassword,
} = await import("../app/controller/deliveryAuthController.js");

const {
  getDeliveryPartners,
  approveDeliveryPartner,
  rejectDeliveryPartner,
} = await import("../app/controller/admin/deliveryController.js");

const { requireApprovedDelivery } = await import(
  "../app/middleware/authMiddleware.js"
);

function makeRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
}

describe("Delivery registration and admin approval flow", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = "test-jwt-secret";
    mockIsTestOtpIdentifier.mockReturnValue(false);
    mockCreateLoginOtp.mockReturnValue({
      otp: "5678",
      isTest: false,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });
    mockCheckLoginOtp.mockReturnValue({ ok: true });
  });

  it("creates unverified, offline, pending delivery partner on signup", async () => {
    mockDeliveryFindOne.mockResolvedValue(null);
    mockDeliveryCreate.mockImplementation(async (payload) => ({
      _id: "del-1",
      ...payload,
    }));

    const req = {
      body: { name: "Ravi Kumar", phone: "9876543210", vehicleType: "bike" },
      files: [],
    };
    const res = makeRes();

    await signupDelivery(req, res);

    expect(mockDeliveryCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Ravi Kumar",
        phone: "9876543210",
        isVerified: false,
        isOnline: false,
        phoneVerified: false,
        applicationStatus: "pending",
      }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("blocks duplicate signup when application is already submitted and pending", async () => {
    mockDeliveryFindOne.mockResolvedValue({
      _id: "del-1",
      phone: "9876543210",
      isVerified: false,
      phoneVerified: true,
      applicationStatus: "pending",
    });

    const req = {
      body: { name: "Ravi Kumar", phone: "9876543210" },
      files: [],
    };
    const res = makeRes();

    await signupDelivery(req, res);

    expect(mockDeliveryCreate).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        result: expect.objectContaining({
          approvalRequired: true,
          applicationStatus: "pending",
        }),
      }),
    );
  });

  it("does NOT auto-verify or issue JWT on signup OTP verification", async () => {
    const riderDoc = {
      _id: "del-1",
      phone: "9876543210",
      isVerified: false,
      phoneVerified: false,
      isOnline: false,
      applicationStatus: "pending",
      otp: "4321",
      otpExpiry: new Date(Date.now() + 60000),
      save: jest.fn().mockResolvedValue({}),
    };
    mockDeliveryFindOne.mockReturnValue({
      select: jest.fn().mockResolvedValue(riderDoc),
    });

    const req = { body: { phone: "9876543210", otp: "4321" } };
    const res = makeRes();

    await verifyDeliveryOTP(req, res);

    expect(riderDoc.phoneVerified).toBe(true);
    expect(riderDoc.isVerified).toBe(false);
    expect(riderDoc.isOnline).toBe(false);
    expect(riderDoc.save).toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);

    const payload = res.json.mock.calls[0][0];
    expect(payload.result.requiresApproval).toBe(true);
    expect(payload.result.applicationStatus).toBe("pending");
    expect(payload.result.token).toBeUndefined();
  });

  it("sends login OTP for pending rider and returns 403 under-review on verify", async () => {
    const riderDoc = {
      _id: "del-1",
      phone: "9876543210",
      isVerified: false,
      phoneVerified: true,
      isOnline: false,
      applicationStatus: "pending",
      save: jest.fn().mockResolvedValue({}),
    };

    mockDeliveryFindOne.mockResolvedValue(riderDoc);
    const loginRes = makeRes();
    await loginDelivery({ body: { phone: "9876543210" } }, loginRes);
    expect(loginRes.status).toHaveBeenCalledWith(200);

    mockDeliveryFindOne.mockReturnValue({
      select: jest.fn().mockResolvedValue(riderDoc),
    });
    const verifyRes = makeRes();
    await verifyDeliveryOTP(
      { body: { phone: "9876543210", otp: "5678" } },
      verifyRes,
    );

    expect(verifyRes.status).toHaveBeenCalledWith(403);
    const body = verifyRes.json.mock.calls[0][0];
    expect(body.result.applicationStatus).toBe("pending");
    expect(body.result.token).toBeUndefined();
  });

  it("blocks password login for unapproved rider", async () => {
    const riderDoc = {
      _id: "del-1",
      email: "rider@example.com",
      isVerified: false,
      applicationStatus: "pending",
      comparePassword: jest.fn().mockResolvedValue(true),
      save: jest.fn(),
    };
    mockDeliveryFindOne.mockReturnValue({
      select: jest.fn().mockResolvedValue(riderDoc),
    });

    const res = makeRes();
    await loginDeliveryWithPassword(
      { body: { email: "rider@example.com", password: "secret" } },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(403);
    expect(riderDoc.save).not.toHaveBeenCalled();
  });

  it("allows login with JWT only after admin approves the delivery partner", async () => {
    mockDeliveryFindByIdAndUpdate.mockResolvedValue({
      _id: "del-1",
      isVerified: true,
      applicationStatus: "approved",
    });

    const approveRes = makeRes();
    await approveDeliveryPartner(
      { params: { id: "del-1" }, user: { id: "admin-1" } },
      approveRes,
    );
    expect(approveRes.status).toHaveBeenCalledWith(200);
    expect(mockDeliveryFindByIdAndUpdate).toHaveBeenCalledWith(
      "del-1",
      {
        $set: expect.objectContaining({
          isVerified: true,
          applicationStatus: "approved",
        }),
      },
      { new: true },
    );

    const approvedRider = {
      _id: "del-1",
      phone: "9876543210",
      isVerified: true,
      phoneVerified: true,
      applicationStatus: "approved",
      isOnline: false,
      save: jest.fn().mockResolvedValue({}),
    };
    mockDeliveryFindOne.mockReturnValue({
      select: jest.fn().mockResolvedValue(approvedRider),
    });

    const verifyRes = makeRes();
    await verifyDeliveryOTP(
      { body: { phone: "9876543210", otp: "5678" } },
      verifyRes,
    );

    expect(verifyRes.status).toHaveBeenCalledWith(200);
    const body = verifyRes.json.mock.calls[0][0];
    expect(body.result.token).toEqual(expect.any(String));
    expect(approvedRider.isOnline).toBe(true);
  });

  it("marks rider rejected without deleting and excludes rejected/unverified-otp from pending list", async () => {
    mockDeliveryFindByIdAndUpdate.mockResolvedValue({
      _id: "del-1",
      isVerified: false,
      applicationStatus: "rejected",
    });

    const rejectRes = makeRes();
    await rejectDeliveryPartner(
      { params: { id: "del-1" }, user: { id: "admin-1" }, body: { reason: "Blurry DL" } },
      rejectRes,
    );
    expect(rejectRes.status).toHaveBeenCalledWith(200);
    expect(mockDeliveryFindByIdAndUpdate).toHaveBeenCalledWith(
      "del-1",
      {
        $set: expect.objectContaining({
          isVerified: false,
          isOnline: false,
          applicationStatus: "rejected",
          rejectionReason: "Blurry DL",
        }),
      },
      { new: true },
    );

    const chain = {
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue([]),
    };
    mockDeliveryFind.mockReturnValue(chain);
    mockDeliveryCountDocuments.mockResolvedValue(0);

    const listRes = makeRes();
    await getDeliveryPartners({ query: { verified: "false" } }, listRes);
    expect(mockDeliveryFind).toHaveBeenCalledWith(
      expect.objectContaining({
        isVerified: false,
        applicationStatus: { $nin: ["rejected", "deactivated"] },
        phoneVerified: { $ne: false },
      }),
    );
  });

  it("enforces requireApprovedDelivery middleware only for unapproved delivery users", async () => {
    const next = jest.fn();

    // Non-delivery role passes straight through
    await requireApprovedDelivery({ user: { id: "adm-1", role: "admin" } }, makeRes(), next);
    expect(next).toHaveBeenCalledTimes(1);

    // Unapproved delivery user is blocked with 403
    mockDeliveryFindById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: "del-1",
          isVerified: false,
          applicationStatus: "pending",
        }),
      }),
    });
    const blockedRes = makeRes();
    const blockedNext = jest.fn();
    await requireApprovedDelivery(
      { user: { id: "del-1", role: "delivery" } },
      blockedRes,
      blockedNext,
    );
    expect(blockedNext).not.toHaveBeenCalled();
    expect(blockedRes.status).toHaveBeenCalledWith(403);

    // Legacy verified delivery user without applicationStatus passes through
    mockDeliveryFindById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: "del-legacy",
          isVerified: true,
        }),
      }),
    });
    const allowedNext = jest.fn();
    await requireApprovedDelivery(
      { user: { id: "del-legacy", role: "delivery" } },
      makeRes(),
      allowedNext,
    );
    expect(allowedNext).toHaveBeenCalledTimes(1);
  });
});
