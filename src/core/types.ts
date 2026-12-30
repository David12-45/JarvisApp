import type { ToolSet } from 'ai';

export interface ConnectorStatus {
  id: string;
  name: string;
  description: string;
  ready: boolean;
  status: string;
  tools: string[];
}

export interface JarvisConnector {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  isReady(): boolean;
  statusMessage(): string;
  getTools(): ToolSet;
}
