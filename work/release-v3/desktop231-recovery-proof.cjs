'use strict';

const SHA256 = /^[a-f0-9]{64}$/;
const RECOVERY_CHECKS = [
  'backgroundSend', 'outsideCreate', 'activityRead', 'questionSameStep',
  'txtAttachment', 'pngAttachment', 'jpgAttachment', 'localFolder',
  'durableEventReplay', 'receiptAfterRestart', 'interruptedHandoff',
  'scopeIsolation', 'unverifiedExcluded', 'rollbackPreservesData',
];

function desktop231RecoveryProof(plan, acceptance, version, read, verifyVideoRuntimes, target) {
  const { BRIDGE_VERSION, DESKTOP_231_HASH, DESKTOP_231_CAPABILITIES, desktop231EvidenceChecks,
    desktop231VerifiedCapabilities } = version;
  const { appVersion, appHash } = target ?? { appVersion: '2.31.0', appHash: DESKTOP_231_HASH };
  if (!SHA256.test(appHash) || plan.version && BRIDGE_VERSION !== plan.version)
    throw Error('release-gate-pending:desktop-2.31-recovery-regression');
  const bind = report => report?.schemaVersion === 1 && report.packageHash === plan.packageHash &&
    report.appVersion === appVersion && report.appHash === appHash &&
    report.bridgeVersion === BRIDGE_VERSION && report.source === 'isolated-desktop';
  const find = (gate, file) => acceptance.gates[gate].evidence.find(row => row.path === file);
  const regression = find('live-activity', acceptance.desktop231RegressionReport);
  const core = regression && read(regression.path, null);
  if (!bind(core) || !RECOVERY_CHECKS.every(check => core.checks?.[check] === true))
    throw Error('release-gate-pending:desktop-2.31-recovery-regression');

  const requested = acceptance.desktop231CapabilityReports;
  if (!Array.isArray(requested) || requested.length > 100) throw Error('invalid-desktop-2.31-capability-reports');
  const capabilityEvidence = {};
  for (const file of requested) {
    const evidence = typeof file === 'string' && find('background-chat', file);
    const report = evidence && read(evidence.path, null);
    const key = report?.capability;
    const checks = typeof key === 'string' && desktop231EvidenceChecks(key);
    if (!bind(report) || !checks || !SHA256.test(evidence.sha256) || Object.hasOwn(capabilityEvidence, key) ||
        !checks.every(check => report.checks?.[check] === true))
      throw Error('release-gate-pending:desktop-2.31-capability-evidence');
    if ((key === 'projects.apply' && (report.startCalls !== 1 || report.messageCalls !== 1 ||
        report.userInputs !== 1 || report.foregroundTransitions !== 0)) ||
        (key === 'context.browser' && report.messageCalls !== 1))
      throw Error('release-gate-pending:desktop-2.31-dispatch-counts');
    capabilityEvidence[key] = evidence.sha256;
  }
  const capabilities = [...DESKTOP_231_CAPABILITIES, ...Object.keys(capabilityEvidence).sort()];
  const video = capabilities.some(key => key === 'context.file.mp4' || key === 'context.file.webm');
  const videoRuntimes = video ? verifyVideoRuntimes?.(acceptance.desktop231VideoRuntimes) : undefined;
  if (video && !videoRuntimes) throw Error('release-gate-pending:desktop-2.31-video-runtime');
  const proof = {
    apiVersion: 1, bridgeVersion: BRIDGE_VERSION, appVersion, appHash,
    packageHash: plan.packageHash, capabilities, capabilityEvidence, ...(videoRuntimes ? { videoRuntimes } : {}),
  };
  if (desktop231VerifiedCapabilities(proof).length !== capabilities.length)
    throw Error('release-gate-pending:desktop-2.31-capability-proof');
  return proof;
}

module.exports = { desktop231RecoveryProof, RECOVERY_CHECKS };
