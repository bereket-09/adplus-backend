const axios = require('axios');
const crypto = require('crypto');
const EventEmitter = require('events');
const logger = require('./logger');

/**
 * Standard Outbound Webhook Event Constants
 */
const EVENTS = {
  AD_COMPLETED: 'ad.completed',
  WALLET_FUNDED: 'wallet.funded',
  REWARD_DISBURSED: 'reward.disbursed',
  FRAUD_FLAGGED: 'fraud.flagged',
  CAMPAIGN_PAUSED: 'campaign.paused',
};

/**
 * Production Exponential Backoff Retry Intervals (in milliseconds)
 * 1s, 5s, 30s, 2m, 10m -> 5 attempts total
 */
const RETRY_INTERVALS = [
  1_000,       // 1s
  5_000,       // 5s
  30_000,      // 30s
  120_000,     // 2m (120s)
  600_000,     // 10m (600s)
];

const DEFAULT_SECRET = process.env.WEBHOOK_SECRET || 'adreward_webhook_secret_production_2026';

class WebhookBus extends EventEmitter {
  constructor() {
    super();
    // Subscriptions: Map<eventName, Map<subscriberId, subscriberConfig>>
    this.subscriptions = new Map();
    // In-flight / Scheduled retry queue
    this.retryQueue = new Map();
    // Dead Letter Queue (DLQ)
    this.deadLetterQueue = [];
    // Metrics
    this.metrics = {
      published_total: 0,
      delivered_total: 0,
      retried_total: 0,
      dlq_total: 0,
    };
    // Active timers for clean shutdown / testing
    this.activeTimers = new Set();
  }

  /**
   * Generate HMAC-SHA256 signature for payload
   * Format: t={timestamp},v1={hmacHex}
   */
  generateSignature(payload, secret = DEFAULT_SECRET, timestamp = Date.now()) {
    const rawPayload = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const signaturePayload = `${timestamp}.${rawPayload}`;
    const hash = crypto
      .createHmac('sha256', secret)
      .update(signaturePayload)
      .digest('hex');

    return {
      header: `t=${timestamp},v1=${hash}`,
      timestamp,
      hash,
    };
  }

  /**
   * Verify an incoming signature header (utility for subscribers / tests)
   */
  verifySignature(payload, signatureHeader, secret = DEFAULT_SECRET, toleranceMs = 300_000) {
    if (!signatureHeader || typeof signatureHeader !== 'string') return false;

    const parts = signatureHeader.split(',');
    let timestamp = null;
    let signature = null;

    for (const part of parts) {
      const [k, v] = part.split('=');
      if (k === 't') timestamp = parseInt(v, 10);
      if (k === 'v1') signature = v;
    }

    if (!timestamp || !signature) return false;

    // Freshness check (5 minutes tolerance by default)
    if (toleranceMs > 0 && Math.abs(Date.now() - timestamp) > toleranceMs) {
      return false;
    }

    const rawPayload = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const expectedHash = crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.${rawPayload}`)
      .digest('hex');

    const sigBuf = Buffer.from(signature, 'utf8');
    const expBuf = Buffer.from(expectedHash, 'utf8');

    if (sigBuf.length !== expBuf.length) return false;
    return crypto.timingSafeEqual(sigBuf, expBuf);
  }

  /**
   * Subscribe an endpoint to an event
   */
  subscribe(event, endpoint, secret = DEFAULT_SECRET, options = {}) {
    if (!event || !endpoint) throw new Error('Event and endpoint URL are required');

    const subId = options.id || crypto.createHash('md5').update(`${event}:${endpoint}`).digest('hex');
    const sub = {
      id: subId,
      event,
      endpoint,
      secret,
      enabled: options.enabled !== false,
      created_at: new Date(),
      metadata: options.metadata || {},
    };

    if (!this.subscriptions.has(event)) {
      this.subscriptions.set(event, new Map());
    }
    this.subscriptions.get(event).set(subId, sub);

    logger.info(`WebhookBus.subscribe - Subscribed ${endpoint} to event [${event}] (id: ${subId})`);
    return sub;
  }

  /**
   * Unsubscribe an endpoint
   */
  unsubscribe(endpointOrId, event = null) {
    let removed = 0;
    if (event && this.subscriptions.has(event)) {
      const subs = this.subscriptions.get(event);
      for (const [id, sub] of subs.entries()) {
        if (id === endpointOrId || sub.endpoint === endpointOrId) {
          subs.delete(id);
          removed++;
        }
      }
    } else {
      for (const [evt, subs] of this.subscriptions.entries()) {
        for (const [id, sub] of subs.entries()) {
          if (id === endpointOrId || sub.endpoint === endpointOrId) {
            subs.delete(id);
            removed++;
          }
        }
      }
    }
    logger.info(`WebhookBus.unsubscribe - Removed ${removed} subscription(s) for ${endpointOrId}`);
    return removed > 0;
  }

  /**
   * Get all registered subscribers
   */
  getSubscribers(event = null) {
    const list = [];
    if (event) {
      const subs = this.subscriptions.get(event);
      if (subs) subs.forEach(s => list.push({ ...s }));
    } else {
      this.subscriptions.forEach(subs => subs.forEach(s => list.push({ ...s })));
    }
    return list;
  }

  /**
   * Deliver payload to an endpoint with HMAC signing
   */
  async deliver(task) {
    const timestamp = Date.now();
    const { header: signatureHeader } = this.generateSignature(task.payload, task.secret, timestamp);

    const deliveryId = task.id || `dlv_${crypto.randomBytes(12).toString('hex')}`;
    const payloadBody = {
      id: deliveryId,
      event: task.event,
      created_at: new Date(timestamp).toISOString(),
      attempt: task.attempt,
      data: task.payload,
    };

    try {
      logger.info(`WebhookBus.deliver - Dispatching [${task.event}] to ${task.endpoint} (attempt ${task.attempt}/${RETRY_INTERVALS.length})`);
      
      const response = await axios.post(task.endpoint, payloadBody, {
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'AdReward-WebhookBus/1.0',
          'X-AdReward-Event': task.event,
          'X-AdReward-Delivery': deliveryId,
          'X-AdReward-Timestamp': String(timestamp),
          'X-AdReward-Signature': signatureHeader,
          'X-AdReward-Attempt': String(task.attempt),
        },
        timeout: task.timeout || 8000,
        proxy: false,
      });

      this.metrics.delivered_total++;
      // Clean from retry queue if was queued
      this.retryQueue.delete(task.id);

      logger.info(`WebhookBus.deliver - Success [${task.event}] to ${task.endpoint} | Status: ${response.status}`);
      this.emit('delivery.success', { task, status: response.status });
      return { success: true, status: response.status };

    } catch (err) {
      const errorMessage = err.response ? `HTTP ${err.response.status} - ${err.response.statusText}` : err.message;
      logger.warn(`WebhookBus.deliver - Failed [${task.event}] to ${task.endpoint} (attempt ${task.attempt}): ${errorMessage}`);

      task.errors = task.errors || [];
      task.errors.push({
        attempt: task.attempt,
        error: errorMessage,
        timestamp: new Date(),
      });

      if (task.attempt < RETRY_INTERVALS.length) {
        // Schedule next retry with exponential backoff
        const delay = RETRY_INTERVALS[task.attempt - 1];
        task.attempt += 1;
        task.nextRetryAt = new Date(Date.now() + delay);
        this.retryQueue.set(task.id, task);
        this.metrics.retried_total++;

        logger.info(`WebhookBus - Scheduled retry ${task.attempt} for task ${task.id} in ${delay}ms`);

        const timer = setTimeout(() => {
          this.activeTimers.delete(timer);
          this.deliver(task).catch(e => logger.error(`Retry delivery unhandled error: ${e.message}`));
        }, delay);
        this.activeTimers.add(timer);

        this.emit('delivery.retry_scheduled', { task, delay, nextRetryAt: task.nextRetryAt });
        return { success: false, retry_scheduled: true, next_attempt: task.attempt, delay };
      } else {
        // Retries exhausted -> Move to Dead Letter Queue (DLQ)
        this.retryQueue.delete(task.id);
        const dlqEntry = {
          ...task,
          failedAt: new Date(),
          finalError: errorMessage,
        };
        this.deadLetterQueue.push(dlqEntry);
        this.metrics.dlq_total++;

        logger.error(`WebhookBus - Task ${task.id} moved to DLQ after ${RETRY_INTERVALS.length} failed attempts. Event: ${task.event}, Endpoint: ${task.endpoint}`);
        this.emit('delivery.dead_letter', dlqEntry);
        return { success: false, dead_letter: true, error: errorMessage };
      }
    }
  }

  /**
   * Publish an event to the bus
   * Broadcasts to all registered subscribers for this event and emits local event
   */
  async publish(event, payload, options = {}) {
    if (!event) throw new Error('Event name required');

    this.metrics.published_total++;
    // 1. Emit locally for in-process decoupled subscribers
    this.emit(event, payload);

    // 2. Resolve destinations
    const targets = [];
    const eventSubs = this.subscriptions.get(event);
    if (eventSubs) {
      eventSubs.forEach(sub => {
        if (sub.enabled) {
          targets.push({ endpoint: sub.endpoint, secret: sub.secret });
        }
      });
    }

    // Wildcard subscribers
    const wildcardSubs = this.subscriptions.get('*');
    if (wildcardSubs) {
      wildcardSubs.forEach(sub => {
        if (sub.enabled) {
          targets.push({ endpoint: sub.endpoint, secret: sub.secret });
        }
      });
    }

    // Explicit single target
    if (options.targetUrl) {
      targets.push({ endpoint: options.targetUrl, secret: options.secret || DEFAULT_SECRET });
    }

    // Environment fallback if defined
    if (process.env.DEFAULT_WEBHOOK_URL && targets.length === 0 && !options.skipEnvDefault) {
      targets.push({ endpoint: process.env.DEFAULT_WEBHOOK_URL, secret: DEFAULT_SECRET });
    }

    logger.info(`WebhookBus.publish - Event [${event}] dispatched to ${targets.length} destination(s)`);

    const deliveryPromises = targets.map(target => {
      const taskId = `task_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
      const task = {
        id: taskId,
        event,
        payload,
        endpoint: target.endpoint,
        secret: target.secret || DEFAULT_SECRET,
        attempt: 1,
        createdAt: new Date(),
        errors: [],
      };
      return this.deliver(task);
    });

    if (options.sync) {
      return Promise.all(deliveryPromises);
    }

    // Fire and forget in background
    Promise.all(deliveryPromises).catch(err => {
      logger.error(`WebhookBus.publish - Error in background deliveries: ${err.message}`);
    });

    return {
      status: true,
      event,
      dispatched_to: targets.length,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Replay failed deliveries from Dead-Letter Queue (DLQ)
   */
  async replayDeadLetters({ event = null, endpoint = null, id = null, maxItems = 50 } = {}) {
    let toReplay = [];

    this.deadLetterQueue = this.deadLetterQueue.filter(entry => {
      const matchesEvent = !event || entry.event === event;
      const matchesEndpoint = !endpoint || entry.endpoint === endpoint;
      const matchesId = !id || entry.id === id;

      if (matchesEvent && matchesEndpoint && matchesId && toReplay.length < maxItems) {
        toReplay.push(entry);
        return false; // Remove from DLQ for replay
      }
      return true; // Keep in DLQ
    });

    logger.info(`WebhookBus.replayDeadLetters - Replaying ${toReplay.length} dead letter entries`);

    const replayResults = [];
    for (const item of toReplay) {
      const resetTask = {
        id: item.id || `replayed_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`,
        event: item.event,
        payload: item.payload,
        endpoint: item.endpoint,
        secret: item.secret,
        attempt: 1,
        createdAt: new Date(),
        replayedAt: new Date(),
        errors: [],
      };

      const result = await this.deliver(resetTask);
      replayResults.push({ id: resetTask.id, event: resetTask.event, endpoint: resetTask.endpoint, result });
    }

    return {
      replayed_count: toReplay.length,
      remaining_dlq_count: this.deadLetterQueue.length,
      results: replayResults,
    };
  }

  /**
   * Get Dead-Letter Queue items
   */
  getDLQ() {
    return [...this.deadLetterQueue];
  }

  /**
   * Clear Dead-Letter Queue
   */
  clearDLQ() {
    const count = this.deadLetterQueue.length;
    this.deadLetterQueue = [];
    logger.info(`WebhookBus.clearDLQ - Cleared ${count} dead letter entries`);
    return count;
  }

  /**
   * Get Current Bus Stats
   */
  getStats() {
    return {
      metrics: { ...this.metrics },
      subscribers_count: this.getSubscribers().length,
      retry_queue_size: this.retryQueue.size,
      dlq_size: this.deadLetterQueue.length,
      retry_intervals_sec: RETRY_INTERVALS.map(ms => ms / 1000),
    };
  }

  /**
   * Clear active retry timers (useful in teardown)
   */
  destroy() {
    for (const timer of this.activeTimers) {
      clearTimeout(timer);
    }
    this.activeTimers.clear();
    this.retryQueue.clear();
  }
}

// Singleton instance
const webhookBus = new WebhookBus();
webhookBus.EVENTS = EVENTS;
webhookBus.RETRY_INTERVALS = RETRY_INTERVALS;

module.exports = webhookBus;
