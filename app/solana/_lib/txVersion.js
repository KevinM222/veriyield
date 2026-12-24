// Choose a transaction message version from wallet capabilities and ALT needs.
// v1 cannot use address lookup tables, so Kamino-style ALT transactions stay on v0.

export function normalizeTxVersion(value) {
  if (value === 'legacy' || value === 'LEGACY') return 'legacy';
  if (value === 0 || value === '0') return 0;
  if (value === 1 || value === '1') return 1;
  return null;
}

export function walletSupportedVersions(capabilities) {
  const listed = [
    ...(capabilities?.signAndSendTransactionVersions || []),
    ...(capabilities?.signTransactionVersions || []),
  ];
  const versions = new Set();
  for (const item of listed) {
    const version = normalizeTxVersion(item);
    if (version != null) versions.add(version);
  }
  // Wallet Standard treats a missing list as legacy and v0.
  if (versions.size === 0 && (capabilities?.signAndSendTransaction || capabilities?.signTransaction)) {
    versions.add('legacy');
    versions.add(0);
  }
  return versions;
}

export function chooseMessageVersion({ capabilities, needsLookupTables = false, preferV1 = false } = {}) {
  const supported = walletSupportedVersions(capabilities);
  if (needsLookupTables) {
    if (supported.has(0) || supported.size === 0) return { ok: true, version: 0 };
    return { ok: false, error: 'This wallet cannot sign a version-0 transaction, which is required for lookup tables.' };
  }
  if (preferV1 && supported.has(1)) return { ok: true, version: 1 };
  if (supported.has(0) || supported.size === 0) return { ok: true, version: 0 };
  if (supported.has(1)) return { ok: true, version: 1 };
  if (supported.has('legacy')) return { ok: true, version: 'legacy' };
  return { ok: false, error: 'This wallet does not advertise a supported transaction version.' };
}

export function versionSupportsLookupTables(version) {
  return normalizeTxVersion(version) === 0;
}

export function isLegacyOrV0(version) {
  const normalized = normalizeTxVersion(version);
  return normalized === 'legacy' || normalized === 0;
}

export function isV1(version) {
  return normalizeTxVersion(version) === 1;
}
