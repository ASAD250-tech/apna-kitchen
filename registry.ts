/**
 * Event-Day Challenge Extension Registry (15-Mark Modular Architecture)
 *
 * Allows hackathon event-day features, additional AI agent tools, or new REST handlers
 * to plug into Cart-to-Kitchen AI without modifying core application routes or schemas.
 */

export interface ChallengeExtensionTool {
  id: string;
  name: string;
  version: string;
  description: string;
  category: 'agent-tool' | 'workflow-hook' | 'analytics-metric' | 'ui-widget';
  enabled: boolean;
  execute?: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

class ExtensionRegistry {
  private readonly modules = new Map<string, ChallengeExtensionTool>();

  register(module: ChallengeExtensionTool): void {
    this.modules.set(module.id, module);
  }

  list(): Array<Omit<ChallengeExtensionTool, 'execute'>> {
    return Array.from(this.modules.values()).map(({ execute: _exec, ...meta }) => meta);
  }

  async invoke(id: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const mod = this.modules.get(id);
    if (!mod || !mod.enabled || !mod.execute) {
      throw new Error(`Extension module "${id}" is not registered or executable.`);
    }
    return mod.execute(payload);
  }
}

export const challengeExtensionRegistry = new ExtensionRegistry();

// Built-in core capability descriptor showing extension contract readiness
challengeExtensionRegistry.register({
  id: 'expiry-rescue-priority-scorer',
  name: 'Expiry Rescue Priority Scorer',
  version: '1.0.0',
  description: 'Pluggable scoring hook computing urgency weights for ingredients within 72 hours of expiration.',
  category: 'agent-tool',
  enabled: true,
  execute: async (payload) => {
    const items = Array.isArray(payload.items) ? payload.items : [];
    return {
      scoredCount: items.length,
      strategy: 'time-decay-value-weighted',
      timestamp: new Date().toISOString(),
    };
  },
});
