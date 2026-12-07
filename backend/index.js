import express from "express";
import dotenv from "dotenv";
import dns from "node:dns";
import http from "http";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import path from "path";
import { fileURLToPath } from "url";
import { Server } from "socket.io";
import setupRoutes from "./app/routes/index.js";
import { initSocket, getIO } from "./app/socket/socketManager.js";
import { registerOrderSocketGetter } from "./app/services/orderSocketEmitter.js";
import { registerTicketSocketGetter } from "./app/services/ticketSocketEmitter.js";
import {
  globalApiRateLimiter,
} from "./app/middleware/securityMiddlewares.js";
import { structuredRequestLogger, correlationIdMiddleware } from "./app/middleware/requestLogger.js";
import { trackInFlightRequests } from "./app/middleware/metricsMiddleware.js";
import { errorHandler, notFoundHandler } from "./app/middleware/errorMiddleware.js";
import { getProcessRole, isComponentEnabled } from "./app/core/processRole.js";
import { startup } from "./app/core/startup.js";
import {
  registerShutdownHandlers,
  registerHttpServer,
  registerSocketIO,
  registerBullQueue,
  registerSchedulerStopper,
} from "./app/core/shutdown.js";
import { registerScheduledJob, startScheduledJobs } from "./app/services/distributedScheduler.js";
import { getOrderAutoCancelJobHandler, getOrderAutoCancelJobInterval } from "./app/jobs/orderAutoCancelJob.js";
import {
  isThirdPartyDeliveryJobEnabled,
  getThirdPartyDeliveryJobHandler,
  getThirdPartyDeliveryJobInterval,
} from "./app/jobs/thirdPartyDeliveryJob.js";
import { getReturnWindowReleaseJobHandler, getReturnWindowReleaseJobInterval } from "./app/jobs/returnWindowReleaseJob.js";
import {
  getPayoutBatchJobHandler,
  getPayoutBatchJobInterval,
  isPayoutBatchJobEnabled
} from "./app/jobs/payoutBatchJob.js";
import {
  getWalletLedgerVerifierHandler,
  getWalletLedgerVerifierInterval,
  isWalletLedgerVerifierEnabled,
} from "./app/jobs/walletLedgerVerifierJob.js";
import {
  getFirebaseTrackingCleanupJobHandler,
  getFirebaseTrackingCleanupJobInterval,
  isFirebaseTrackingCleanupJobEnabled,
} from "./app/jobs/firebaseTrackingCleanupJob.js";
import {
  getAbandonedCartJobHandler,
  getAbandonedCartJobInterval,
  isAbandonedCartJobEnabled,
} from "./app/jobs/abandonedCartJob.js";
// [DISABLED - subscriptions] Feature turned off on client request (2026-12-05).
// To restore: uncomment this import and the two job lines marked below.
// import {
//   getSubscriptionOrderJobHandler,
//   getSubscriptionOrderJobInterval,
//   isSubscriptionOrderJobEnabled,
// } from "./app/jobs/subscriptionOrderJob.js";
import logger from "./app/services/logger.js";
import {
  ensureUploadsDir,
  UPLOADS_URL_PREFIX,
  ALLOWED_IMAGE_EXTENSIONS,
} from "./app/services/localImageStorage.js";
import { stopScheduledJobs } from "./app/services/distributedScheduler.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, ".env") });

const PORT = parseInt(process.env.PORT || '7000', 10);
const HEALTH_CHECK_PORT = parseInt(process.env.HEALTH_CHECK_PORT || '9090', 10);
const NODE_ENV = process.env.NODE_ENV || "development";

/**
 * Force public DNS resolvers to avoid local DNS issues (Atlas SRV lookups).
 * - Enabled by default in development when using `mongodb+srv://`
 * - Can be forced via `FORCE_PUBLIC_DNS=true` or disabled via `FORCE_PUBLIC_DNS=false`
 * - Optional override list via `PUBLIC_DNS_SERVERS=8.8.8.8,8.8.4.4,1.1.1.1`
 */
function maybeForcePublicDnsResolvers() {
  const mongoUri = process.env.MONGODB_URI || process.env.MONGO_URI || "";
  const usesSrv = mongoUri.startsWith("mongodb+srv://");

  const forceFlag = (process.env.FORCE_PUBLIC_DNS || "").toLowerCase();
  const enabled =
    usesSrv &&
    (forceFlag === "true" || (forceFlag !== "false" && NODE_ENV === "development"));

  if (!enabled) return;

  const servers = (process.env.PUBLIC_DNS_SERVERS || "8.8.8.8,8.8.4.4,1.1.1.1")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (servers.length === 0) return;

  dns.setServers(servers);
  logger.info("Using custom DNS resolvers for SRV lookups", { servers });
}

maybeForcePublicDnsResolvers();

/**
 * Parse allowed origins from environment
 */
function parseAllowedOrigins() {
  const raw =
    process.env.CORS_ALLOWED_ORIGINS ||
    process.env.FRONTEND_URL ||
    "http://localhost:5173,http://localhost:3000";
  const parsed = raw
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  const expanded = new Set(parsed);
  for (const origin of parsed) {
    try {
      const url = new URL(origin);
      if (url.hostname === "localhost") {
        expanded.add(`${url.protocol}//127.0.0.1${url.port ? `:${url.port}` : ""}`);
      } else if (url.hostname === "127.0.0.1") {
        expanded.add(`${url.protocol}//localhost${url.port ? `:${url.port}` : ""}`);
      }
    } catch {
      // Ignore invalid origin entries; startup validation handles env quality elsewhere.
    }
  }

  return [...expanded];
}

/**
 * Parse trust proxy configuration
 */
function parseTrustProxy(value) {
  if (value == null || value === "") return false;
  if (value === "true") return 1;
  if (value === "false") return false;
  const parsed = Number(value);
  if (Number.isFinite(parsed)) return parsed;
  return value;
}

/**
 * Create Express app with middleware
 */
function createApp() {
  const app = express();
  const allowedOrigins = parseAllowedOrigins();
  
  app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY));

  const corsOptions = {
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
      if (!origin) return callback(null, true);

      if (NODE_ENV !== "production") {
        return callback(null, true);
      }

      // In production, strictly match configured allowedOrigins
      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS policy violation: Origin ${origin} is not allowed`));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "Idempotency-Key",
      "X-Correlation-Id",
      "X-Request-Id",
      "X-Admin-Bootstrap-Secret",
    ],
  };

  // Middleware
  app.use(correlationIdMiddleware);
  app.use(structuredRequestLogger);
  app.use(trackInFlightRequests);
  app.use(compression({
    threshold: 1024, // only compress responses > 1KB
    filter: (req, res) => {
      if (req.headers["x-no-compression"]) return false;
      return compression.filter(req, res);
    },
  }));
  app.use(helmet());
  app.use(cors(corsOptions));

  // Locally stored images (STORAGE_PROVIDER=local). Mounted before the API rate limiter so
  // image-heavy pages don't exhaust it. Only whitelisted image extensions are served, dotfiles
  // and directory listings are denied, and files are sent with nosniff + a locked-down CSP.
  const uploadsDir = ensureUploadsDir();
  app.use(
    UPLOADS_URL_PREFIX,
    (req, res, next) => {
      const ext = path.extname(req.path).slice(1).toLowerCase();
      if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) return res.status(404).end();
      next();
    },
    express.static(uploadsDir, {
      dotfiles: "deny",
      index: false,
      redirect: false,
      fallthrough: false,
      maxAge: "365d", // filenames are unique and never rewritten
      immutable: true,
      setHeaders: (res) => {
        res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      },
    }),
  );

  app.use(globalApiRateLimiter);
  app.use(
    express.json({
      limit: process.env.API_JSON_LIMIT || "50mb",
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ limit: process.env.API_URLENCODED_LIMIT || "50mb", extended: true }));

  // Root endpoint
  app.get("/", (req, res) => {
    res.status(200).json({
      success: true,
      error: false,
      message: "Quick Commerce API",
      result: {
        version: "1.0.0",
        status: "running",
        role: getProcessRole(),
        environment: NODE_ENV,
        correlationId: req.correlationId,
      },
    });
  });

  app.get("/ready", async (req, res) => {
    try {
      const { getReadinessStatus } = await import("./app/services/healthCheck.js");
      const status = await getReadinessStatus();
      if (status.ready) {
        return res.status(200).json({ success: true, error: false, result: status });
      }
      return res.status(503).json({ success: false, error: true, result: status });
    } catch (error) {
      return res.status(503).json({
        success: false,
        error: true,
        message: "Readiness check failed",
        result: { message: error.message },
      });
    }
  });

  // Setup all routes (includes /health, /metrics, /api/*)
  setupRoutes(app);
  
  // Error handlers
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

/**
 * Start HTTP server (API role)
 */
async function startHttpServer() {
  const app = createApp();
  const server = http.createServer(app);
  
  // Initialize Socket.IO
  const allowedOrigins = parseAllowedOrigins();
  const io = new Server(server, {
    cors: {
      origin: NODE_ENV === "production" ? allowedOrigins : true,
      methods: ["GET", "POST"],
      credentials: true,
    },
  });
  
  initSocket(io);
  registerOrderSocketGetter(getIO);
  registerTicketSocketGetter(getIO);
  
  // Register for graceful shutdown
  registerHttpServer(server);
  registerSocketIO(io);
  
  // Optionally enable inline queue workers (not recommended for production)
  if (process.env.ENABLE_INLINE_QUEUE_WORKER === "true") {
    logger.warn('Inline queue worker enabled - not recommended for production');
    const { registerOrderQueueProcessors } = await import("./app/queues/orderQueueProcessors.js");
    registerOrderQueueProcessors();
  }

  // Safety net: send push notifications stuck in "pending" (e.g. when the
  // Bull worker process is not running). Safe alongside a real worker.
  const { startPendingNotificationSweeper } = await import(
    "./app/modules/notifications/notification.worker.js"
  );
  startPendingNotificationSweeper();

  return new Promise((resolve) => {
    server.listen(PORT, "0.0.0.0", () => {
      logger.info('HTTP server started', {
        port: PORT,
        environment: NODE_ENV,
        role: getProcessRole()
      });
      resolve(server);
    });
  });
}

/**
 * Start queue workers (Worker role)
 */
async function startQueueWorkers() {
  const { registerOrderQueueProcessors } = await import("./app/queues/orderQueueProcessors.js");
  const { sellerTimeoutQueue, deliveryTimeoutQueue, returnPickupTimeoutQueue } = await import("./app/queues/orderQueues.js");
  const { registerNotificationQueueProcessors } = await import(
    "./app/modules/notifications/notification.worker.js"
  );
  const { notificationQueue, notificationDeadQueue } = await import(
    "./app/modules/notifications/notification.queue.js"
  );

  registerOrderQueueProcessors();
  registerNotificationQueueProcessors();

  // Register queues for graceful shutdown
  registerBullQueue(sellerTimeoutQueue);
  registerBullQueue(deliveryTimeoutQueue);
  registerBullQueue(returnPickupTimeoutQueue);
  registerBullQueue(notificationQueue);
  registerBullQueue(notificationDeadQueue);

  logger.info('Queue workers started', {
    queues: [
      'seller-timeout',
      'delivery-timeout',
      'return-pickup-timeout',
      'notifications',
      'notifications-dead',
    ],
    role: getProcessRole()
  });
}

/**
 * Start scheduled jobs (Scheduler role)
 */
async function startScheduler() {
  // Register order auto-cancel job
  registerScheduledJob(
    'orderAutoCancelJob',
    getOrderAutoCancelJobInterval(),
    getOrderAutoCancelJobHandler()
  );

  // Register return window release job (seller payout hold release)
  registerScheduledJob(
    'returnWindowReleaseJob',
    getReturnWindowReleaseJobInterval(),
    getReturnWindowReleaseJobHandler()
  );
  
  // Register payout batch job (if enabled)
  if (isPayoutBatchJobEnabled()) {
    registerScheduledJob(
      'payoutBatchJob',
      getPayoutBatchJobInterval(),
      getPayoutBatchJobHandler()
    );
  }

  // Phase 2 P2-9: wallet ↔ ledger drift verifier. Read-only sampling job
  // — disabled by default and enabled per env (FINANCE_VERIFIER_ENABLED).
  if (isWalletLedgerVerifierEnabled()) {
    registerScheduledJob(
      'walletLedgerVerifierJob',
      getWalletLedgerVerifierInterval(),
      getWalletLedgerVerifierHandler()
    );
  }

  // Firebase RTDB tracking cleanup — safety net for rider-presence nodes
  // that escape the synchronous lifecycle hooks (force-quit, network drop).
  // Per-order tracking is cleaned by hooks; this job only sweeps stale
  // /fleet/active and /deliveries/*/current entries. Toggle via env.
  if (isFirebaseTrackingCleanupJobEnabled()) {
    registerScheduledJob(
      'firebaseTrackingCleanupJob',
      getFirebaseTrackingCleanupJobInterval(),
      getFirebaseTrackingCleanupJobHandler()
    );
  }

  // Abandoned-cart reminder automation job — scans inactive carts and sends recovery push
  if (isAbandonedCartJobEnabled()) {
    registerScheduledJob(
      'abandonedCartJob',
      getAbandonedCartJobInterval(),
      getAbandonedCartJobHandler()
    );
  }

  // Third-party delivery (Delhivery): retry failed hand-offs + poll status
  if (isThirdPartyDeliveryJobEnabled()) {
    registerScheduledJob(
      'thirdPartyDeliveryJob',
      getThirdPartyDeliveryJobInterval(),
      getThirdPartyDeliveryJobHandler()
    );
  }

  // [DISABLED - subscriptions] Phase 5 automated recurring subscription order processor
  // if (isSubscriptionOrderJobEnabled()) {
  //   registerScheduledJob(
  //     'subscriptionOrderJob',
  //     getSubscriptionOrderJobInterval(),
  //     getSubscriptionOrderJobHandler()
  //   );
  // }

  // Start all registered jobs
  await startScheduledJobs();
  registerSchedulerStopper(stopScheduledJobs);

  const scheduledJobs = ['orderAutoCancelJob', 'returnWindowReleaseJob'];
  if (isPayoutBatchJobEnabled()) scheduledJobs.push('payoutBatchJob');
  if (isWalletLedgerVerifierEnabled()) scheduledJobs.push('walletLedgerVerifierJob');
  if (isFirebaseTrackingCleanupJobEnabled()) scheduledJobs.push('firebaseTrackingCleanupJob');
  if (isAbandonedCartJobEnabled()) scheduledJobs.push('abandonedCartJob');
  // [DISABLED - subscriptions]
  // if (isSubscriptionOrderJobEnabled()) scheduledJobs.push('subscriptionOrderJob');
  if (isThirdPartyDeliveryJobEnabled()) scheduledJobs.push('thirdPartyDeliveryJob');
  logger.info('Scheduler started', {
    jobs: scheduledJobs,
    role: getProcessRole()
  });
}

/**
 * Start minimal health check server for worker/scheduler roles
 */
async function startHealthCheckServer() {
  const app = express();
  const { getHealthStatus, getReadinessStatus } = await import('./app/services/healthCheck.js');
  
  app.get('/health', async (req, res) => {
    try {
      const status = await getHealthStatus();
      res.status(200).json({ success: true, result: status });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  });
  
  app.get('/health/ready', async (req, res) => {
    try {
      const status = await getReadinessStatus();
      if (status.ready) {
        res.status(200).json({ success: true, result: status });
      } else {
        res.status(503).json({ success: false, result: status });
      }
    } catch (error) {
      res.status(503).json({ success: false, error: error.message });
    }
  });

  app.get('/ready', async (req, res) => {
    try {
      const status = await getReadinessStatus();
      if (status.ready) {
        res.status(200).json({ success: true, result: status });
      } else {
        res.status(503).json({ success: false, result: status });
      }
    } catch (error) {
      res.status(503).json({ success: false, error: error.message });
    }
  });
  
  return new Promise((resolve) => {
    const server = app.listen(HEALTH_CHECK_PORT, "0.0.0.0", () => {
      logger.info('Health check server started', {
        port: HEALTH_CHECK_PORT,
        role: getProcessRole()
      });
      resolve(server);
    });
    
    registerHttpServer(server);
  });
}

/**
 * Main application bootstrap
 */
async function main() {
  try {
    // Register shutdown handlers first
    registerShutdownHandlers();
    
    // Run startup sequence (validates dependencies, connects to DB/Redis)
    await startup();
    
    const role = getProcessRole();
    
    // Start components based on process role
    if (isComponentEnabled('http')) {
      await startHttpServer();
    }
    
    if (isComponentEnabled('worker')) {
      await startQueueWorkers();
      
      // Start health check server for worker role
      if (!isComponentEnabled('http')) {
        await startHealthCheckServer();
      }
    }
    
    if (isComponentEnabled('scheduler')) {
      await startScheduler();
      
      // Start health check server for scheduler role
      if (!isComponentEnabled('http')) {
        await startHealthCheckServer();
      }
    }
    
    logger.info('Application started successfully', {
      role,
      environment: NODE_ENV,
      components: {
        http: isComponentEnabled('http'),
        worker: isComponentEnabled('worker'),
        scheduler: isComponentEnabled('scheduler')
      }
    });
    
  } catch (error) {
    logger.error('Application startup failed', {
      error: error.message,
      stack: error.stack
    });
    process.exit(1);
  }
}

// Start the application
main();
