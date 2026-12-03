const crypto = require('crypto');
const logger = require('./logger');

const SECRET = process.env.TOKEN_SECRET || process.env.JWT_SECRET || 'adrewards_secure_proof_of_view_secret_2026';

/**
 * Proof-of-View (PoV) Cryptographic & Telemetry Engine
 * Provides tamper-proof verification that media was legitimately watched in real-time.
 */
class ProofOfViewEngine {
  /**
   * Create an HMAC-signed session ticket for a watch session
   */
  static createSessionTicket(payload) {
    const data = {
      token: payload.token,
      sessionId: payload.sessionId || crypto.randomBytes(16).toString('hex'),
      adId: payload.adId?.toString(),
      msisdn: payload.msisdn,
      duration: payload.duration || 30,
      createdAt: Date.now(),
    };

    const serialized = Buffer.from(JSON.stringify(data)).toString('base64url');
    const signature = crypto
      .createHmac('sha256', SECRET)
      .update(serialized)
      .digest('base64url');

    return `${serialized}.${signature}`;
  }

  /**
   * Verify and decode a session ticket
   */
  static verifySessionTicket(ticket) {
    if (!ticket || typeof ticket !== 'string' || !ticket.includes('.')) {
      return { valid: false, reason: 'Malformed session ticket' };
    }

    const [serialized, signature] = ticket.split('.');
    const expectedSignature = crypto
      .createHmac('sha256', SECRET)
      .update(serialized)
      .digest('base64url');

    // Constant-time signature comparison to prevent timing attacks
    const sigBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expectedSignature);

    if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
      return { valid: false, reason: 'Invalid session signature' };
    }

    try {
      const data = JSON.parse(Buffer.from(serialized, 'base64url').toString('utf8'));
      return { valid: true, data };
    } catch (e) {
      return { valid: false, reason: 'Invalid session payload' };
    }
  }

  /**
   * Validate a playback telemetry heartbeat ping
   */
  static validateHeartbeat(watch, pingData) {
    const { position, duration, playback_rate, checkpoint_seq, is_visible } = pingData;
    const now = Date.now();
    const flags = [];

    const lastPingTime = watch.last_ping_at ? new Date(watch.last_ping_at).getTime() : new Date(watch.started_at || now).getTime();
    const elapsedSeconds = (now - lastPingTime) / 1000;
    const lastPosition = watch.last_position || 0;
    const deltaPosition = position - lastPosition;

    // 1. Fast-forward / Scrubbing detection: position advanced faster than elapsed time * max playback rate + buffer
    const maxAllowedRate = (playback_rate || 1.0) * 1.5;
    if (deltaPosition > 0 && elapsedSeconds > 0) {
      const impliedRate = deltaPosition / elapsedSeconds;
      if (impliedRate > maxAllowedRate + 2.0 && deltaPosition > 4.0) {
        flags.push({
          type: 'SEEK_FORWARD_ANOMALY',
          detail: `Position jumped ${deltaPosition.toFixed(1)}s in ${elapsedSeconds.toFixed(1)}s (rate: ${impliedRate.toFixed(1)}x)`,
          timestamp: new Date(),
        });
      }
    }

    // 2. Playback Rate Bounds check (rates > 2x flag anomaly)
    if (playback_rate && (playback_rate < 0.25 || playback_rate > 2.0)) {
      flags.push({
        type: 'UNNATURAL_SPEED',
        detail: `Playback rate: ${playback_rate}`,
        timestamp: new Date(),
      });
    }

    // 3. Tab visibility tracking
    const wasVisible = is_visible !== false;

    return {
      valid: flags.length === 0,
      flags,
      elapsedSeconds,
      wasVisible,
    };
  }

  /**
   * Evaluate whether a watch session satisfies all completion criteria for reward payout
   */
  static evaluateCompletion(watch, adDuration = 30) {
    const now = Date.now();
    const startedAt = watch.started_at ? new Date(watch.started_at).getTime() : now;
    const elapsedWallClockSec = (now - startedAt) / 1000;

    const minRequiredWatchSec = Math.max(5, (adDuration || 30) * 0.85); // 85% of ad length
    const maxReached = watch.max_position_reached || watch.last_position || 0;
    const pingCount = watch.heartbeat_count || 0;

    const reasons = [];

    // Check 1: Max position reached
    if (maxReached < (adDuration * 0.85)) {
      reasons.push(`Watched position (${maxReached.toFixed(1)}s) is below required completion (${(adDuration * 0.85).toFixed(1)}s)`);
    }

    // Check 2: Minimum wall-clock elapsed time
    if (elapsedWallClockSec < minRequiredWatchSec - 2.0) {
      reasons.push(`Elapsed time (${elapsedWallClockSec.toFixed(1)}s) is shorter than physical media length (${minRequiredWatchSec.toFixed(1)}s)`);
    }

    // Check 3: Critical fraud flags
    const hasCriticalFraud = (watch.fraud_flags || []).some(
      (f) => f.type === 'IP_MISMATCH' || f.type === 'SEEK_FORWARD_ANOMALY' || f === 'IP_MISMATCH'
    );
    if (hasCriticalFraud) {
      reasons.push('Session flagged with critical telemetry tampering');
    }

    const isLegitimate = reasons.length === 0;

    return {
      qualified: isLegitimate,
      reasons,
      metrics: {
        elapsedWallClockSec: Math.round(elapsedWallClockSec),
        maxPositionReached: Math.round(maxReached),
        adDuration,
        heartbeatsReceived: pingCount,
        completionPercent: Math.min(100, Math.round((maxReached / (adDuration || 30)) * 100)),
      },
    };
  }
}

module.exports = ProofOfViewEngine;
