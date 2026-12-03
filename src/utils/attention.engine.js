const crypto = require('crypto');
const logger = require('./logger');

/**
 * ProofOfAttentionEngine
 * Real-time biometric, sensory, and behavioral attention verification engine.
 * Detects emulators, bots, automated clickers, background tab farmers, and passive ad watchers.
 */
class ProofOfAttentionEngine {
  /**
   * Weights for attention scoring components (Sum = 100)
   */
  static WEIGHTS = {
    MOTION_JITTER: 25,
    VISIBILITY_CONTINUITY: 25,
    BIOMETRIC_INTERACTION: 20,
    AUDIO_ENGAGEMENT: 15,
    ENVIRONMENT_INTEGRITY: 15
  };

  /**
   * Minimal score required for an interaction to be marked as verified
   */
  static VERIFICATION_THRESHOLD = 60;

  /**
   * Main entry point to evaluate client telemetry
   * @param {Object} telemetry Client-side sensory and interaction telemetry
   * @param {Object} options Configuration flags (strictMode, requireAudio, requireMotion)
   * @returns {Object} { attention_score, verified, anomalies, breakdown, confidence }
   */
  static analyzeTelemetry(telemetry = {}, options = {}) {
    const anomalies = [];
    const breakdown = {
      motion_jitter: 0,
      visibility_continuity: 0,
      biometric_interaction: 0,
      audio_engagement: 0,
      environment_integrity: 0
    };

    let dataPointsCount = 0;
    const maxDataPoints = 5;

    // 1. Gyroscope & Accelerometer Micro-Jitter Analysis
    const motionResult = this.evaluateMotionMicroJitter(telemetry.motion || telemetry.sensors || telemetry);
    breakdown.motion_jitter = motionResult.score;
    anomalies.push(...motionResult.anomalies);
    if (motionResult.hasData) dataPointsCount++;

    // 2. Tab/Window Visibility State Continuity
    const visibilityResult = this.evaluateVisibilityContinuity(telemetry.visibility || telemetry);
    breakdown.visibility_continuity = visibilityResult.score;
    anomalies.push(...visibilityResult.anomalies);
    if (visibilityResult.hasData) dataPointsCount++;

    // 3. Biometric Touch Tap & Interaction Intervals
    const interactionResult = this.evaluateBiometricInteraction(telemetry.interaction || telemetry.touch || telemetry);
    breakdown.biometric_interaction = interactionResult.score;
    anomalies.push(...interactionResult.anomalies);
    if (interactionResult.hasData) dataPointsCount++;

    // 4. Audio Volume & Engagement Verification
    const audioResult = this.evaluateAudioVolume(telemetry.audio || telemetry, options);
    breakdown.audio_engagement = audioResult.score;
    anomalies.push(...audioResult.anomalies);
    if (audioResult.hasData) dataPointsCount++;

    // 5. Browser Environment, WebGL & Canvas Hash Consistency
    const envResult = this.evaluateEnvironmentAndCanvas(telemetry.environment || telemetry.fingerprint || telemetry);
    breakdown.environment_integrity = envResult.score;
    anomalies.push(...envResult.anomalies);
    if (envResult.hasData) dataPointsCount++;

    // Calculate aggregate attention score (clamped between 0 and 100)
    const rawScore = Object.values(breakdown).reduce((sum, val) => sum + val, 0);
    const attention_score = Math.min(100, Math.max(0, Math.round(rawScore)));

    // High severity anomaly check
    const hasCriticalAnomaly = anomalies.some(a => a.severity === 'high');
    const threshold = options.threshold || this.VERIFICATION_THRESHOLD;
    const verified = attention_score >= threshold && !hasCriticalAnomaly;

    const confidence = parseFloat(Math.min(1.0, (dataPointsCount / maxDataPoints) + 0.2).toFixed(2));

    logger.info(`ProofOfAttentionEngine.analyze - Score: ${attention_score}, Verified: ${verified}, Anomalies: ${anomalies.length}`);

    return {
      attention_score,
      verified,
      anomalies,
      breakdown,
      confidence,
      timestamp: new Date().toISOString()
    };
  }

  /**
   * 1. Evaluates Gyroscope / Accelerometer Micro-Jitter Variance
   * Natural humans holding mobile devices produce subtle hand tremors / micro-movements.
   * Emulators typically report variance = 0 or static coordinates.
   */
  static evaluateMotionMicroJitter(data = {}) {
    const anomalies = [];
    const maxScore = this.WEIGHTS.MOTION_JITTER;
    let score = maxScore;
    let hasData = false;

    const samples = data.gyroscope || data.accelerometer || data.motion_samples || data.pointer_samples;
    const directVariance = data.gyro_variance ?? data.accel_variance ?? data.motion_variance;

    if (Array.isArray(samples) && samples.length >= 3) {
      hasData = true;
      const xVals = samples.map(s => s.x ?? s.alpha ?? 0);
      const yVals = samples.map(s => s.y ?? s.beta ?? 0);
      const zVals = samples.map(s => s.z ?? s.gamma ?? 0);

      const varX = this.calculateVariance(xVals);
      const varY = this.calculateVariance(yVals);
      const varZ = this.calculateVariance(zVals);
      const avgVariance = (varX + varY + varZ) / 3;

      if (avgVariance === 0 || (varX === 0 && varY === 0)) {
        score = 0;
        anomalies.push({
          type: 'EMULATOR_ZERO_JITTER',
          severity: 'high',
          message: 'Zero micro-jitter variance detected across motion sensors. Characteristic of an emulator or synthetic bot.'
        });
      } else if (avgVariance < 0.00001) {
        score = Math.round(maxScore * 0.2);
        anomalies.push({
          type: 'SUB_HUMAN_MOTION_VARIANCE',
          severity: 'medium',
          message: 'Motion variance is unnaturally low compared to normal human physiological tremors.'
        });
      } else if (avgVariance > 1000) {
        score = Math.round(maxScore * 0.5);
        anomalies.push({
          type: 'UNNATURAL_TURBULENT_MOTION',
          severity: 'low',
          message: 'Unusually high motion turbulence detected.'
        });
      } else {
        // Natural human physiological tremor range
        score = maxScore;
      }
    } else if (typeof directVariance === 'number') {
      hasData = true;
      if (directVariance === 0) {
        score = 0;
        anomalies.push({
          type: 'EMULATOR_ZERO_JITTER',
          severity: 'high',
          message: 'Zero micro-jitter variance reported.'
        });
      } else if (directVariance < 0.0001) {
        score = Math.round(maxScore * 0.3);
      } else {
        score = maxScore;
      }
    } else if (data.is_desktop || data.device_type === 'desktop') {
      // Desktop fallback: mouse micro-movement check
      if (data.mouse_movements_count && data.mouse_movements_count > 0) {
        hasData = true;
        score = maxScore;
      } else {
        score = Math.round(maxScore * 0.6); // neutral desktop fallback
      }
    } else {
      // No sensor data provided - assign neutral partial baseline
      score = Math.round(maxScore * 0.5);
    }

    return { score, anomalies, hasData };
  }

  /**
   * 2. Evaluates Tab/Window Visibility Continuity
   */
  static evaluateVisibilityContinuity(data = {}) {
    const anomalies = [];
    const maxScore = this.WEIGHTS.VISIBILITY_CONTINUITY;
    let score = maxScore;
    let hasData = false;

    const visibilityRatio = typeof data.visibility_ratio === 'number'
      ? data.visibility_ratio
      : (data.is_visible === false ? 0 : 1);

    const focusLossCount = data.focus_loss_count || 0;
    const hiddenDurationMs = data.hidden_duration_ms || 0;
    const totalDurationMs = data.total_duration_ms || 1000;

    hasData = true;

    if (visibilityRatio <= 0 || (totalDurationMs > 0 && hiddenDurationMs >= totalDurationMs * 0.8)) {
      score = 0;
      anomalies.push({
        type: 'BACKGROUND_TAB_FARMING',
        severity: 'high',
        message: 'Media ran entirely or mostly in a hidden background tab.'
      });
    } else if (visibilityRatio < 0.6 || focusLossCount > 5) {
      score = Math.round(maxScore * (visibilityRatio * 0.6));
      anomalies.push({
        type: 'FREQUENT_TAB_BLUR',
        severity: 'medium',
        message: `High focus loss / tab blur detected (Ratio: ${(visibilityRatio * 100).toFixed(1)}%, Focus loss: ${focusLossCount}).`
      });
    } else if (visibilityRatio < 0.9) {
      score = Math.round(maxScore * visibilityRatio);
    } else {
      score = maxScore;
    }

    return { score, anomalies, hasData };
  }

  /**
   * 3. Evaluates Biometric Touch Tap & Interaction Intervals
   * Analyzes rhythmic regularity and coordinate entropy to detect automated autoclickers.
   */
  static evaluateBiometricInteraction(data = {}) {
    const anomalies = [];
    const maxScore = this.WEIGHTS.BIOMETRIC_INTERACTION;
    let score = maxScore;
    let hasData = false;

    const touchEvents = data.touch_events || data.taps || data.clicks || [];
    const tapIntervals = data.tap_intervals || [];

    if (Array.isArray(tapIntervals) && tapIntervals.length >= 3) {
      hasData = true;
      const intervalStdDev = this.calculateStandardDeviation(tapIntervals);
      // Autoclickers have near-zero interval standard deviation (e.g. exactly 500ms ± 2ms)
      if (intervalStdDev < 15) {
        score = 0;
        anomalies.push({
          type: 'BOT_SYNTHETIC_TAP_INTERVAL',
          severity: 'high',
          message: `Inhumanly precise tap interval regularity detected (StdDev: ${intervalStdDev.toFixed(2)}ms). Indicates autoclicker bot.`
        });
      } else if (intervalStdDev < 35) {
        score = Math.round(maxScore * 0.4);
        anomalies.push({
          type: 'SUSPICIOUS_TAP_REGULARITY',
          severity: 'medium',
          message: 'Tap intervals exhibit low variance.'
        });
      } else {
        score = maxScore;
      }
    } else if (Array.isArray(touchEvents) && touchEvents.length > 0) {
      hasData = true;
      // Check coordinate entropy
      const coords = touchEvents.map(e => ({ x: e.x || 0, y: e.y || 0 }));
      const uniqueCoords = new Set(coords.map(c => `${c.x},${c.y}`));
      
      if (touchEvents.length >= 4 && uniqueCoords.size === 1) {
        score = 0;
        anomalies.push({
          type: 'ROBOTIC_STATIC_COORDINATES',
          severity: 'high',
          message: 'Multiple interactions clicked at the exact same identical pixel coordinate.'
        });
      } else {
        score = maxScore;
      }
    } else if (data.interaction_count === 0) {
      hasData = true;
      score = Math.round(maxScore * 0.3);
      anomalies.push({
        type: 'NO_ACTIVE_INTERACTION',
        severity: 'low',
        message: 'No interactive touch or click events recorded during session.'
      });
    } else {
      score = Math.round(maxScore * 0.7);
    }

    return { score, anomalies, hasData };
  }

  /**
   * 4. Evaluates Audio Volume Level & Active Listening Engagement
   */
  static evaluateAudioVolume(data = {}, options = {}) {
    const anomalies = [];
    const maxScore = this.WEIGHTS.AUDIO_ENGAGEMENT;
    let score = maxScore;
    let hasData = false;

    const volume = typeof data.volume === 'number' ? data.volume : (data.audio_volume ?? 1.0);
    const isMuted = data.muted === true || data.is_muted === true || volume === 0;

    hasData = true;

    if (isMuted) {
      if (options.requireAudio) {
        score = 0;
        anomalies.push({
          type: 'AUDIO_MUTED_STRICT_FAIL',
          severity: 'high',
          message: 'Media volume was muted on an audio-mandatory ad campaign.'
        });
      } else {
        score = Math.round(maxScore * 0.3); // muted awards partial credit
        anomalies.push({
          type: 'AUDIO_MUTED_PASSIVE_ATTENTION',
          severity: 'low',
          message: 'Ad was watched with audio muted.'
        });
      }
    } else if (volume > 0 && volume < 0.2) {
      score = Math.round(maxScore * 0.7);
    } else {
      score = maxScore;
    }

    return { score, anomalies, hasData };
  }

  /**
   * 5. Evaluates Browser Environment, WebGL Vendor & Canvas Hash
   * Detects headless browsers (Puppeteer, Selenium, HeadlessChrome) and canvas spoofing.
   */
  static evaluateEnvironmentAndCanvas(data = {}) {
    const anomalies = [];
    const maxScore = this.WEIGHTS.ENVIRONMENT_INTEGRITY;
    let score = maxScore;
    let hasData = false;

    const canvasHash = data.canvas_hash || data.canvasHash;
    const webglVendor = (data.webgl_vendor || data.webglVendor || '').toLowerCase();
    const webglRenderer = (data.webgl_renderer || data.webglRenderer || '').toLowerCase();
    const userAgent = (data.user_agent || data.userAgent || '').toLowerCase();
    const isHeadless = data.is_headless || data.webdriver || data.headless === true;

    hasData = true;

    // Check for explicit headless signatures
    if (isHeadless || userAgent.includes('headlesschrome') || userAgent.includes('phantomjs')) {
      score = 0;
      anomalies.push({
        type: 'HEADLESS_BROWSER_SIGNATURE',
        severity: 'high',
        message: 'Headless browser automation environment detected.'
      });
      return { score, anomalies, hasData };
    }

    // Check for software WebGL renderers common in headless cloud nodes
    if (webglRenderer.includes('swiftshader') || webglRenderer.includes('llvmpipe') || webglRenderer.includes('software adapter')) {
      score = Math.round(maxScore * 0.3);
      anomalies.push({
        type: 'SOFTWARE_WEBGL_RENDERER',
        severity: 'medium',
        message: `Software-emulated GPU renderer detected (${webglRenderer}).`
      });
    }

    // Check canvas hash validity
    if (canvasHash) {
      if (canvasHash.length < 8 || canvasHash === '00000000' || canvasHash === 'data:,') {
        score = Math.round(maxScore * 0.2);
        anomalies.push({
          type: 'CANVAS_FINGERPRINT_TAMPERED',
          severity: 'medium',
          message: 'Canvas fingerprint returned invalid or blank hash.'
        });
      }
    }

    return { score, anomalies, hasData };
  }

  /**
   * Mathematical Utilities
   */
  static calculateVariance(numbers) {
    if (!numbers || numbers.length < 2) return 0;
    const mean = numbers.reduce((acc, val) => acc + val, 0) / numbers.length;
    const sumSquareDiffs = numbers.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0);
    return sumSquareDiffs / (numbers.length - 1);
  }

  static calculateStandardDeviation(numbers) {
    return Math.sqrt(this.calculateVariance(numbers));
  }
}

module.exports = ProofOfAttentionEngine;
