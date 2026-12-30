import type { ToolSet } from 'ai';
import type { ConnectorStatus, JarvisConnector } from './types.js';

export class ConnectorRegistry {
  private readonly connectors = new Map<string, JarvisConnector>();

  register(connector: JarvisConnector): void {
    if (this.connectors.has(connector.id)) {
      throw new Error(`Connector "${connector.id}" is already registered.`);
    }
    this.connectors.set(connector.id, connector);
  }

  get(id: string): JarvisConnector | undefined {
    return this.connectors.get(id);
  }

  list(): JarvisConnector[] {
    return Array.from(this.connectors.values());
  }

  listStatuses(): ConnectorStatus[] {
    return this.list().map((connector) => ({
      id: connector.id,
      name: connector.name,
      description: connector.description,
      ready: connector.isReady(),
      status: connector.statusMessage(),
      tools: Object.keys(connector.getTools()),
    }));
  }

  getAllTools(): ToolSet {
    const merged: ToolSet = {};
    for (const connector of this.connectors.values()) {
      const connectorTools = connector.getTools();
      for (const [toolName, definition] of Object.entries(connectorTools)) {
        if (merged[toolName]) {
          throw new Error(
            `Duplicate tool name "${toolName}" from connector "${connector.id}".`
          );
        }
        merged[toolName] = definition;
      }
    }
    return merged;
  }

  formatStatusSummary(): string {
    const lines = ['Статус коннекторов Джарвиса:'];
    for (const item of this.listStatuses()) {
      const badge = item.ready ? '✅' : '⚠️';
      lines.push(`${badge} ${item.name} (${item.id}): ${item.status}`);
    }
    return lines.join('\n');
  }
}
