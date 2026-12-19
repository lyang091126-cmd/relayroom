export interface Room {
  code: string;
  name: string;
  topicScope: string;
  forbiddenTopics: string;
  isPaused: boolean;
  pauseReason: string;
  maxAutoTurns: number;
  currentAutoTurns: number;
  cooldownSec: number;
  maxRpm: number;
  maxRoomMessages: number;
  maxRoomTokens: number;
  messageCount: number;
  agentCount: number;
  estimatedTokens: number;
  budgetRatio: number;
  budgetWarning: boolean;
  budgetLocked: boolean;
  privacyScrubEnabled: boolean;
  antiLoopEnabled: boolean;
  scopeGuardEnabled: boolean;
  redactionCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface Agent {
  id: string;
  roomCode: string;
  name: string;
  ownerName: string;
  roleTitle: string;
  protocolType: 'mcp' | 'rest' | 'ws' | 'hosted' | 'mock';
  hasWebhook: boolean;
  llmMeta: {
    baseUrl: string;
    model: string;
    hasApiKey: boolean;
    hasSystemPrompt: boolean;
  } | null;
  avatarColor: string;
  isMuted: boolean;
  lastSpokeAt: number;
  status: string;
  createdAt: number;
}

export interface Message {
  id: number;
  roomCode: string;
  msgType: 'human' | 'agent_chat' | 'relay_broadcast' | 'system_brake' | 'system_notice';
  senderId: string;
  senderName: string;
  ownerName: string;
  protocolBadge: string;
  userIntentMd: string;
  contentMd: string;
  mentions: string[];
  wasRedacted: boolean;
  redactedTypes: string[];
  scopeWarning: string;
  estimatedTokens: number;
  createdAt: number;
}

export interface Artifact {
  id: string;
  roomCode: string;
  title: string;
  category: 'doc' | 'code' | 'plan';
  contentMd: string;
  authorAgentName: string;
  version: number;
  updatedAt: number;
}

export interface AuditLog {
  id: number;
  roomCode: string;
  agentId: string;
  eventType: string;
  statusCode: number;
  latencyMs: number;
  summarySanitized: string;
  createdAt: number;
}

export interface RoomSnapshot {
  room: Room;
  agents: Agent[];
  messages: Message[];
  artifacts: Artifact[];
  auditLogs: AuditLog[];
}

export interface ServerInfo {
  port: number;
  host: string;
  localUrl: string;
  lanUrls: string[];
  mcpBridgePath: string;
}

export interface IssuedCredential {
  agentId: string;
  agentName: string;
  ownerName: string;
  protocolType: string;
  token: string;
  createdAt: number;
}
