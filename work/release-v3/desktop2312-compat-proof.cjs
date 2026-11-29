'use strict';

const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const APP_VERSION = '2.31.2';
const PROOF_FILE = `validated-capabilities-${APP_VERSION}.json`;
const COMPATIBILITY_CHECKS = [
  'backgroundSend', 'outsideCreate', 'activityRead', 'questionSameStep',
  'txtAttachment', 'pngAttachment', 'jpgAttachment', 'localFolder', 'unverifiedExcluded',
];
const DESKTOP_2321_VERSION = '2.32.1';
const DESKTOP_2321_PROOF = `validated-capabilities-${DESKTOP_2321_VERSION}.json`;
const DESKTOP_2321_EXECUTABLE = 'aeaf47c28ac1b7406f27ae610dded0e4c8e2f972f553d8840cdee7db767bf1e8';
const DESKTOP_2321_LANGUAGE_SERVER = '65cdb8d132fc61056625081be7d07d4d22f57eba485de7edf0d24d98e77c891f';
const BASELINE_LINKS_ARCHIVE = 'ea99d7533a702ccd66b77f360cf9382b96eb04ab8ac54dfdf23ece61f3b93e19';
const DESKTOP_2321_CHECKS = [
  ...COMPATIBILITY_CHECKS, 'durableEventReplay', 'receiptAfterRestart',
  'interruptedHandoff', 'linksNavigation', 'rollbackPreservesData',
];

function desktop2312CompatibilityProof(plan, acceptance, version, baselineCapabilities, read) {
  return compatibilityProof(plan, acceptance, version, baselineCapabilities, read, {
    file: acceptance.desktop2312CompatibilityReport, appVersion: APP_VERSION,
    appHash: version.DESKTOP_2312_HASH, proofFile: version.DESKTOP_2312_PROOF,
    expectedProof: PROOF_FILE, checks: COMPATIBILITY_CHECKS,
  });
}

function desktop2321CompatibilityProof(plan, acceptance, version, baselineCapabilities, read) {
  return compatibilityProof(plan, acceptance, version, baselineCapabilities, read, {
    file: acceptance.desktop2321CompatibilityReport, appVersion: DESKTOP_2321_VERSION,
    appHash: version.DESKTOP_2321_HASH, proofFile: version.DESKTOP_2321_PROOF,
    expectedProof: DESKTOP_2321_PROOF, checks: DESKTOP_2321_CHECKS, languageServerSha256: DESKTOP_2321_LANGUAGE_SERVER,
  });
}

function linksNavigationVerified(file, acceptance, plan, appHash, read) {
  if (typeof file !== 'string' || file === acceptance.desktop2321CompatibilityReport) return false;
  const background = acceptance.gates['background-chat'].evidence.find(row => row.path === file);
  const activity = acceptance.gates['live-activity'].evidence.find(row => row.path === file);
  // The release coordinator has already checked the SHA-256 of both gate references.
  if (!background || !SHA256.test(background.sha256) || activity?.sha256 !== background.sha256) return false;
  const report = read(file, null);
  const {qaDesktopFingerprints: fingerprints, navigation, bridge, links} = report ?? {};
  const receipt = navigation?.receipt;
  return report?.passed === true && report.nativeNavigationTested === true &&
    Number.isSafeInteger(report.qaDesktopPid) && report.qaDesktopPid > 0 && Number.isFinite(Date.parse(report.qaDesktopStarted)) &&
    fingerprints?.appAsarSha256 === appHash && fingerprints.languageServerSha256 === DESKTOP_2321_LANGUAGE_SERVER &&
    fingerprints.exeSha256 === DESKTOP_2321_EXECUTABLE &&
    bridge?.packageHash === plan.packageHash && bridge.version === plan.version &&
    links?.version === '0.3.9' && links.archiveSha256 === BASELINE_LINKS_ARCHIVE &&
    report.actualBridgeCalls === 1 && report.shellLaunches === 1 && report.formalConfigUnchanged === true &&
    report.productionUriUnchanged === true && report.scratchRegistryRemoved === true &&
    UUID.test(navigation?.from ?? '') && UUID.test(navigation?.to ?? '') && navigation.from !== navigation.to &&
    receipt?.ok === true && receipt.status === 'confirmed' && receipt.code === 'navigation-confirmed' &&
    /^[a-f0-9]{32}$/.test(receipt.request) && receipt.cid === navigation.to;
}

function compatibilityProof(plan, acceptance, version, baselineCapabilities, read, target) {
  const { file, appVersion, appHash, proofFile, expectedProof, checks, languageServerSha256 } = target;
  const background = acceptance.gates['background-chat'].evidence.find(row => row.path === file);
  const activity = acceptance.gates['live-activity'].evidence.find(row => row.path === file);
  const report = typeof file === 'string' && background && activity && read(file, null);
  const capabilities = version.DESKTOP_231_CAPABILITIES;
  if (version.BRIDGE_VERSION !== plan.version || proofFile !== expectedProof ||
      typeof appHash !== 'string' || !SHA256.test(appHash) ||
      !Array.isArray(capabilities) || !Array.isArray(baselineCapabilities) || !baselineCapabilities.length ||
      capabilities.length !== baselineCapabilities.length || capabilities.some((key, index) => key !== baselineCapabilities[index]) ||
      !report || !SHA256.test(background.sha256) || activity.sha256 !== background.sha256 ||
      report.schemaVersion !== 1 || report.source !== 'isolated-desktop' ||
      report.packageHash !== plan.packageHash || report.appVersion !== appVersion ||
      report.appHash !== appHash || report.bridgeVersion !== plan.version ||
      (languageServerSha256 && report.languageServerSha256 !== languageServerSha256) ||
      !checks.every(check => report.checks?.[check] === true) ||
      (appVersion === DESKTOP_2321_VERSION && !linksNavigationVerified(report.linksNavigationReport, acceptance, plan, appHash, read)))
    throw Error(`release-gate-pending:desktop-${appVersion}-compatibility`);

  return {
    apiVersion: 1,
    bridgeVersion: plan.version,
    appVersion,
    appHash,
    ...(languageServerSha256 ? { languageServerSha256 } : {}),
    packageHash: plan.packageHash,
    capabilities: [...baselineCapabilities],
  };
}

module.exports = {
  desktop2312CompatibilityProof, COMPATIBILITY_CHECKS, PROOF_FILE,
  desktop2321CompatibilityProof, DESKTOP_2321_VERSION, DESKTOP_2321_PROOF, DESKTOP_2321_CHECKS,
  DESKTOP_2321_EXECUTABLE, DESKTOP_2321_LANGUAGE_SERVER,
};
