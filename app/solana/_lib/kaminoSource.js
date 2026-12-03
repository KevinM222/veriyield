import { isAddress } from './kaminoView';

// Public unauthenticated Kamino API. Documented with no credentials.
// A KAMINO_API_BASE value is accepted only when it is this host over HTTPS.
// Any other value disables the fetch instead of calling a different server.
export const KAMINO_HOST = 'api.kamino.finance';

export const MAIN_MARKET = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF';

export function resolveKaminoOrigin(envValue) {
  if (envValue == null || String(envValue).trim() === '') return `https://${KAMINO_HOST}`;
  let url;
  try {
    url = new URL(String(envValue).trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.host !== KAMINO_HOST) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  return url.origin;
}

export function catalogPaths() {
  return [
    `/kamino-market/${MAIN_MARKET}/reserves/metrics`,
    '/kvaults/vaults/batch/stats',
  ];
}

export function userPaths(wallet) {
  if (!isAddress(wallet)) return [];
  return [
    `/kvaults/users/${wallet}/positions`,
    `/kamino-market/${MAIN_MARKET}/users/${wallet}/obligations`,
  ];
}

export function depositHistoryPath(obligation, reserve, startMs) {
  if (!isAddress(obligation) || !isAddress(reserve)) return null;
  if (!Number.isInteger(startMs) || startMs < 0) return null;
  return `/v3/kamino-market/${MAIN_MARKET}/obligations/${obligation}/deposits/${reserve}/metrics/history?start=${startMs}`;
}

export function earnHistoryPath(wallet, startMs) {
  if (!isAddress(wallet) || !Number.isInteger(startMs) || startMs < 0) return null;
  return `/kvaults/users/${wallet}/metrics/history?start=${startMs}`;
}

const READ_PATH = new RegExp(
  `^(?:/kamino-market/${MAIN_MARKET}/reserves/metrics`
  + `|/kvaults/vaults/batch/stats`
  + `|/kvaults/users/[1-9A-HJ-NP-Za-km-z]{32,44}/positions`
  + `|/kamino-market/${MAIN_MARKET}/users/[1-9A-HJ-NP-Za-km-z]{32,44}/obligations`
  + `|/v3/kamino-market/${MAIN_MARKET}/obligations/[1-9A-HJ-NP-Za-km-z]{32,44}/deposits/[1-9A-HJ-NP-Za-km-z]{32,44}/metrics/history\\?start=\\d+`
  + `|/kvaults/users/[1-9A-HJ-NP-Za-km-z]{32,44}/metrics/history\\?start=\\d+`
  + `)$`,
);

export function isAllowedReadPath(pathname) {
  return typeof pathname === 'string' && READ_PATH.test(pathname) && !/transaction|instruction|sign/i.test(pathname);
}
