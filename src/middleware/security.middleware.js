const logger = require('../utils/logger');

/**
 * OWASP Security Middleware Suite
 * Comprehensive protections against OWASP Top 10 vulnerabilities:
 * - Injection (NoSQL / Parameter Tampering)
 * - Broken Access Control / IDOR
 * - Security Misconfiguration (Missing HTTP Security Headers)
 * - Brute Force & Denial of Service (Sliding Window Rate Limiter)
 */

/**
 * 1. HTTP Security Headers (OWASP A05: Security Misconfiguration)
 */
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  // Remove Express fingerprinting
  res.removeHeader('X-Powered-By');
  next();
}

/**
 * 2. NoSQL Injection Sanitizer (OWASP A03: Injection)
 * Recursively removes MongoDB operator keys starting with '$' or containing '.'
 */
function sanitizeNoSql(obj) {
  if (!obj || typeof obj !== 'object') return obj;

  if (Array.isArray(obj)) {
    return obj.map(sanitizeNoSql);
  }

  const clean = {};
  for (const key of Object.keys(obj)) {
    // Drop keys starting with '$' (e.g. $gt, $ne, $where)
    if (key.startsWith('$') || key.includes('.')) {
      logger.warn(`[Security:NoSQLSanitizer] Blocked suspicious key: ${key}`);
      continue;
    }
    clean[key] = sanitizeNoSql(obj[key]);
  }
  return clean;
}

function noSqlSanitizer(req, res, next) {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeNoSql(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    req.query = sanitizeNoSql(req.query);
  }
  if (req.params && typeof req.params === 'object') {
    req.params = sanitizeNoSql(req.params);
  }
  next();
}

/**
 * 3. In-Memory Sliding Window Rate Limiter (OWASP A04: Insecure Design & Rate Abuse)
 */
class SlidingRateLimiter {
  constructor(limit = 100, windowMs = 60000, name = 'global') {
    this.limit = limit;
    this.windowMs = windowMs;
    this.name = name;
    this.hits = new Map();

    // Auto cleanup expired windows every 2 minutes
    setInterval(() => this.cleanup(), 120000).unref();
  }

  cleanup() {
    const now = Date.now();
    for (const [key, timestamps] of this.hits.entries()) {
      const valid = timestamps.filter((t) => now - t < this.windowMs);
      if (valid.length === 0) this.hits.delete(key);
      else this.hits.set(key, valid);
    }
  }

  middleware() {
    return (req, res, next) => {
      const ip =
        req.headers['x-forwarded-for']?.split(',')[0].trim() ||
        req.socket?.remoteAddress ||
        'unknown';
      const now = Date.now();
      const userKey = req.user ? `${req.user.user_id || req.user.id}` : ip;
      const key = `${this.name}:${userKey}`;

      let timestamps = this.hits.get(key) || [];
      timestamps = timestamps.filter((t) => now - t < this.windowMs);

      if (timestamps.length >= this.limit) {
        logger.warn(`[Security:RateLimit] Rate limit exceeded for ${key} on ${req.method} ${req.originalUrl}`);
        res.setHeader('Retry-After', Math.ceil(this.windowMs / 1000));
        return res.status(429).json({
          status: false,
          error: 'Too many requests. Please slow down.',
          rate_limit: {
            limit: this.limit,
            window_ms: this.windowMs,
          },
        });
      }

      timestamps.push(now);
      this.hits.set(key, timestamps);
      res.setHeader('X-RateLimit-Limit', this.limit);
      res.setHeader('X-RateLimit-Remaining', Math.max(0, this.limit - timestamps.length));
      next();
    };
  }
}

/**
 * 4. IDOR / Tenant Isolation Guard (OWASP A01: Broken Access Control)
 * Verifies that a marketer only accesses their own tenant resources.
 */
function enforceTenantIsolation(paramKey = 'marketerId') {
  return (req, res, next) => {
    // Admins bypass tenant isolation
    if (req.user && req.user.role === 'admin') {
      return next();
    }

    if (req.user && req.user.role === 'marketer') {
      const targetId = req.params[paramKey] || req.body[paramKey] || req.query[paramKey];
      const authenticatedId = (req.user.user_id || req.user.id)?.toString();

      if (targetId && targetId.toString() !== authenticatedId) {
        logger.warn(
          `[Security:IDOR] Marketer ${authenticatedId} attempted unauthorized access to tenant resource ${targetId}`
        );
        return res.status(403).json({
          status: false,
          error: 'Access Denied: You do not have permission to access another tenant account',
        });
      }
    }

    next();
  };
}

module.exports = {
  securityHeaders,
  noSqlSanitizer,
  SlidingRateLimiter,
  enforceTenantIsolation,
};
