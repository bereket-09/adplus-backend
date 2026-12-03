const express = require('express');
const cors = require('cors');
const v1 = require('./routes/v1');
const { securityHeaders, noSqlSanitizer } = require('./middleware/security.middleware');
const logger = require('./utils/logger');

const app = express();

// 1. OWASP Security Headers (X-Content-Type-Options, HSTS, Frameguard, etc.)
app.use(securityHeaders);

// 2. CORS Policy
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim())
  : ['http://localhost:3000', 'http://localhost:3001', 'http://127.0.0.1:3000', 'http://127.0.0.1:3001'];

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, or server-to-server)
      if (!origin || allowedOrigins.includes(origin) || process.env.NODE_ENV !== 'production') {
        return callback(null, true);
      }
      return callback(new Error('CORS policy: Origin not allowed'), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
  })
);

// 3. Body parsers with payload bounds
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));

// 4. OWASP NoSQL Injection Sanitizer (strips query manipulation operators)
app.use(noSqlSanitizer);

// 5. Mount API Routes
app.use('/api/v1', v1);

// 6. 404 Fallback
app.use((req, res) => {
  res.status(404).json({
    status: false,
    error: `Resource not found: ${req.method} ${req.originalUrl}`,
  });
});

// 7. Global Secure Error Handler (prevents stack trace disclosure in production)
app.use((err, req, res, next) => {
  logger.error(`Unhandled Error: ${err.message}`, { stack: err.stack, path: req.path });

  const statusCode = err.statusCode || err.status || 500;
  const isProd = process.env.NODE_ENV === 'production';

  res.status(statusCode).json({
    status: false,
    error: err.isFsmError || statusCode < 500 ? err.message : isProd ? 'Internal Server Error' : err.message,
    ...(err.isFsmError ? { fsm_error: true } : {}),
  });
});

module.exports = app;
