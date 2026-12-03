/**
 * Generic Finite State Machine (FSM) Engine
 * Declarative state transitions with guard checks, pre/post hooks, and audit logging.
 */
class StateMachine {
  /**
   * @param {Object} config
   * @param {string} config.name - Name of the FSM (e.g., 'CampaignFSM')
   * @param {string} config.initialState - Default starting state
   * @param {string[]} config.states - All possible states
   * @param {Object.<string, string[]>} config.transitions - Map of currentState -> allowedTargetStates[]
   * @param {Object.<string, Function>} [config.guards] - Map of targetState/transition -> async (context) => boolean
   * @param {Function} [config.onTransition] - async (from, to, entity, context) => void
   */
  constructor(config) {
    this.name = config.name || 'FSM';
    this.states = new Set(config.states);
    this.transitions = config.transitions || {};
    this.guards = config.guards || {};
    this.onTransition = config.onTransition || null;
  }

  /**
   * Check if a transition is valid and allowed
   * @param {string} currentState
   * @param {string} targetState
   * @param {Object} [context]
   * @returns {Promise<{ allowed: boolean, reason?: string }>}
   */
  async canTransition(currentState, targetState, context = {}) {
    if (!this.states.has(currentState)) {
      return { allowed: false, reason: `Unknown current state: '${currentState}' in ${this.name}` };
    }

    if (!this.states.has(targetState)) {
      return { allowed: false, reason: `Unknown target state: '${targetState}' in ${this.name}` };
    }

    if (currentState === targetState) {
      return { allowed: true };
    }

    const allowedNext = this.transitions[currentState] || [];
    if (!allowedNext.includes(targetState)) {
      return {
        allowed: false,
        reason: `Invalid transition from '${currentState}' to '${targetState}'. Permitted: [${allowedNext.join(', ')}]`,
      };
    }

    // Check guard condition if defined for this transition
    const guardKey = `${currentState}->${targetState}`;
    const guardFn = this.guards[guardKey] || this.guards[targetState];
    if (guardFn && typeof guardFn === 'function') {
      try {
        const guardResult = await guardFn(context);
        if (!guardResult || guardResult.allowed === false) {
          return {
            allowed: false,
            reason: guardResult?.reason || `Guard check failed for transition to '${targetState}'`,
          };
        }
      } catch (err) {
        return { allowed: false, reason: `Guard exception: ${err.message}` };
      }
    }

    return { allowed: true };
  }

  /**
   * Execute state transition on an entity
   * @param {Object} entity - Entity with status property
   * @param {string} targetState - Target state to reach
   * @param {Object} [context] - Context data (user, reason, payload)
   * @returns {Promise<{ success: boolean, previousState: string, currentState: string, error?: string }>}
   */
  async transition(entity, targetState, context = {}) {
    const currentState = entity.status;
    const check = await this.canTransition(currentState, targetState, context);

    if (!check.allowed) {
      const error = new Error(check.reason);
      error.statusCode = 422;
      error.isFsmError = true;
      throw error;
    }

    const previousState = currentState;
    entity.status = targetState;

    if (this.onTransition && typeof this.onTransition === 'function') {
      await this.onTransition(previousState, targetState, entity, context);
    }

    return {
      success: true,
      previousState,
      currentState: targetState,
    };
  }

  /**
   * Get all currently valid next transitions from a given state
   * @param {string} currentState
   * @returns {string[]}
   */
  getAllowedTransitions(currentState) {
    return this.transitions[currentState] || [];
  }
}

module.exports = StateMachine;
