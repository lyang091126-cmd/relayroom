import type { IssuedCredential } from '../types';

const KEYS = {
  THEME: 'relayroom_theme',
  HOST_TOKENS: 'relayroom_host_tokens',
  RECENT_ROOMS: 'relayroom_recent_rooms',
  HUMAN_NAME: 'relayroom_human_name',
  CUSTOM_BASE_URL: 'relayroom_custom_base_url',
  ISSUED_CREDS: 'relayroom_issued_creds',
};

export interface RecentRoomEntry {
  code: string;
  name: string;
  visitedAt: number;
}

export function getStoredTheme(): 'light' | 'dark' {
  const val = localStorage.getItem(KEYS.THEME);
  return val === 'dark' ? 'dark' : 'light';
}

export function saveTheme(theme: 'light' | 'dark') {
  localStorage.setItem(KEYS.THEME, theme);
  document.documentElement.classList.toggle('dark', theme === 'dark');
}

export function getHostToken(roomCode: string): string {
  try {
    const map = JSON.parse(localStorage.getItem(KEYS.HOST_TOKENS) || '{}');
    return map[roomCode.toUpperCase()] || '';
  } catch {
    return '';
  }
}

export function saveHostToken(roomCode: string, token: string) {
  try {
    const map = JSON.parse(localStorage.getItem(KEYS.HOST_TOKENS) || '{}');
    map[roomCode.toUpperCase()] = token;
    localStorage.setItem(KEYS.HOST_TOKENS, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function removeHostToken(roomCode: string) {
  try {
    const map = JSON.parse(localStorage.getItem(KEYS.HOST_TOKENS) || '{}');
    delete map[roomCode.toUpperCase()];
    localStorage.setItem(KEYS.HOST_TOKENS, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function getRecentRooms(): RecentRoomEntry[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEYS.RECENT_ROOMS) || '[]');
    return Array.isArray(list) ? list.slice(0, 8) : [];
  } catch {
    return [];
  }
}

export function recordRecentRoom(code: string, name: string) {
  try {
    const normalized = code.toUpperCase();
    const list = getRecentRooms().filter((r) => r.code !== normalized);
    list.unshift({ code: normalized, name, visitedAt: Date.now() });
    localStorage.setItem(KEYS.RECENT_ROOMS, JSON.stringify(list.slice(0, 8)));
  } catch {
    // ignore
  }
}

export function removeRecentRoom(code: string) {
  try {
    const normalized = code.toUpperCase();
    const list = getRecentRooms().filter((r) => r.code !== normalized);
    localStorage.setItem(KEYS.RECENT_ROOMS, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export function getHumanName(): string {
  return localStorage.getItem(KEYS.HUMAN_NAME) || '组员';
}

export function saveHumanName(name: string) {
  localStorage.setItem(KEYS.HUMAN_NAME, name.trim() || '组员');
}

export function getCustomBaseUrl(): string {
  return localStorage.getItem(KEYS.CUSTOM_BASE_URL) || '';
}

export function saveCustomBaseUrl(url: string) {
  const clean = url.trim().replace(/\/+$/, '');
  if (!clean) {
    localStorage.removeItem(KEYS.CUSTOM_BASE_URL);
  } else {
    localStorage.setItem(KEYS.CUSTOM_BASE_URL, clean);
  }
}

export function getEffectiveBaseUrl(customOverride?: string): string {
  const clean = (customOverride ?? getCustomBaseUrl()).trim().replace(/\/+$/, '');
  return clean || window.location.origin;
}

export function getIssuedCredentials(roomCode: string): IssuedCredential[] {
  try {
    const map = JSON.parse(localStorage.getItem(KEYS.ISSUED_CREDS) || '{}');
    return Array.isArray(map[roomCode.toUpperCase()]) ? map[roomCode.toUpperCase()] : [];
  } catch {
    return [];
  }
}

export function saveIssuedCredential(roomCode: string, cred: IssuedCredential) {
  try {
    const map = JSON.parse(localStorage.getItem(KEYS.ISSUED_CREDS) || '{}');
    const code = roomCode.toUpperCase();
    const existing: IssuedCredential[] = Array.isArray(map[code]) ? map[code] : [];
    map[code] = [cred, ...existing.filter((c) => c.agentId !== cred.agentId)].slice(0, 12);
    localStorage.setItem(KEYS.ISSUED_CREDS, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function getOwnAgentToken(roomCode: string, agentId: string): string {
  const list = getIssuedCredentials(roomCode);
  return list.find((c) => c.agentId === agentId)?.token || '';
}
