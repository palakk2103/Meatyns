import { jest } from "@jest/globals";

const mockAxiosGet = jest.fn();

jest.unstable_mockModule("axios", () => ({
  default: { get: mockAxiosGet },
}));

const { sendSmsIndiaHubOtp, __testables } = await import(
  "../app/services/smsIndiaHubService.js"
);

describe("smsIndiaHubService Cloudflare relay integration", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.SMS_INDIA_HUB_API_KEY = "test-api-key";
    process.env.SMS_INDIA_HUB_SENDER_ID = "BGADPL";
    process.env.SMS_INDIA_HUB_DLT_TEMPLATE_ID = "1234567890";
    process.env.SMS_INDIA_HUB_TEMPLATE_TEXT = "Your OTP is {{OTP}}.";
    delete process.env.SMS_INDIA_HUB_URL;
    delete process.env.SMS_INDIA_HUB_TIMEOUT_MS;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("defaults to direct https://cloud.smsindiahub.in/vendorsms/pushsms.aspx when SMS_INDIA_HUB_URL is unset", async () => {
    mockAxiosGet.mockResolvedValue({
      status: 200,
      data: JSON.stringify({ ErrorCode: "000", ErrorMessage: "Done" }),
    });

    const result = await sendSmsIndiaHubOtp({ phone: "9123456789", otp: "4567" });

    expect(result.provider).toBe("sms_india_hub");
    expect(mockAxiosGet).toHaveBeenCalledWith(
      "https://cloud.smsindiahub.in/vendorsms/pushsms.aspx",
      expect.objectContaining({
        timeout: 15000,
        params: expect.objectContaining({
          msisdn: "919123456789",
        }),
      }),
    );
  });

  it("routes requests to the Cloudflare Worker base URL + /vendorsms/pushsms.aspx", async () => {
    process.env.SMS_INDIA_HUB_URL = "https://sms-relay.meatyns01.workers.dev";
    mockAxiosGet.mockResolvedValue({
      status: 200,
      data: { ErrorCode: "000" },
    });

    await sendSmsIndiaHubOtp({ phone: "+919123456789", otp: "4567" });

    expect(mockAxiosGet).toHaveBeenCalledWith(
      "https://sms-relay.meatyns01.workers.dev/vendorsms/pushsms.aspx",
      expect.objectContaining({
        timeout: 15000,
        params: expect.objectContaining({
          msisdn: "919123456789",
        }),
      }),
    );
  });

  it("enforces at least 15000ms timeout even when env sets a smaller value", () => {
    process.env.SMS_INDIA_HUB_TIMEOUT_MS = "5000";
    expect(__testables.getSmsIndiaConfig().timeoutMs).toBe(15000);
  });

  it("rejects non-000 provider error codes", async () => {
    mockAxiosGet.mockResolvedValue({
      status: 200,
      data: JSON.stringify({ ErrorCode: "006", ErrorMessage: "Template mismatch" }),
    });

    await expect(
      sendSmsIndiaHubOtp({ phone: "9876543210", otp: "4567" }),
    ).rejects.toMatchObject({
      message: "SMS India HUB DLT template mismatch",
      providerCode: "006",
    });
  });

  it("rejects plain-text Failed# responses", async () => {
    mockAxiosGet.mockResolvedValue({
      status: 200,
      data: "Failed#Parameter Missing",
    });

    await expect(
      sendSmsIndiaHubOtp({ phone: "9876543210", otp: "4567" }),
    ).rejects.toThrow("SMS not accepted: HTTP 200, code none");
  });

  it("rejects HTTP 403 and redacts API key and OTP from error messages", async () => {
    const axiosError = new Error("Request failed with status code 403");
    axiosError.response = { status: 403 };
    axiosError.config = { params: { APIKey: "secret-key", msg: "OTP is 4567" } };
    mockAxiosGet.mockRejectedValue(axiosError);

    let caught;
    try {
      await sendSmsIndiaHubOtp({ phone: "9876543210", otp: "4567" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect(caught.message).toBe(
      "SMS request failed: status 403, code HTTP_403, phone ****3210",
    );
    expect(caught.message).not.toContain("secret-key");
    expect(caught.message).not.toContain("4567");
  });

  it("rejects timeouts without retrying", async () => {
    const timeoutError = new Error("timeout of 15000ms exceeded");
    timeoutError.code = "ECONNABORTED";
    mockAxiosGet.mockRejectedValue(timeoutError);

    await expect(
      sendSmsIndiaHubOtp({ phone: "9876543210", otp: "4567" }),
    ).rejects.toThrow(
      "SMS request failed: status none, code ECONNABORTED, phone ****3210",
    );
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
  });
});
